import { RuntimeError } from "../errors.js";
import { ResponseTimeoutError, type CliClientResult } from "../cli-client.js";
import { observedExecutionFields, reconcileHistoricalJobProvenance, type KimiOperationKind } from "../kimi-engine.js";
import type { CreateJobInput, JobRecord, JobStore } from "../job-store.js";
import { digestPrompt } from "../jobs.js";
import { capitalize, type PartialJobOutput } from "../render.js";
import type { StreamJsonRecord } from "../stream-json.js";
import { resolveKimiHome } from "../kimi-home.js";
import { syncKimiSessionTitle, type SyncKimiSessionTitleOptions } from "../session-title.js";
import { recoverSessionIdFromStore } from "../session-recovery.js";
import { effectiveReadRoots, parseJobReadScope, rootsWithin } from "../read-scope.js";
import { hookGateRefusal, verifyHookInstalled } from "../hooks/install.js";
import type { CommandContext } from "../types.js";
import { formatBudgetDuration } from "../render.js";

/**
 * Reassemble prose final text from cli-client records.
 *
 * The v0.4 wire client returned a single `finalText` field as the
 * canonical assistant prose. Stream-json instead emits a sequence of
 * records, three of which can carry assistant prose:
 *
 *   - `{role:"assistant", content:"..."}`           — text token
 *   - `{role:"assistant", tool_calls:[...]}`        — no text
 *   - `{role:"tool", tool_call_id:"...", content}`  — tool output, ignore
 *
 * We concatenate every assistant `content` field in arrival order. The
 * order is preserved by stream-json's NDJSON contract — kimi-code emits
 * one record per line, parser preserves emission order, runtime
 * pushes to `records[]` in the same order.
 *
 * Two correctness notes:
 *
 *   1. Empty assistant records (assistant tool_calls without prose)
 *      contribute zero characters but still appear in `records`. We
 *      skip them without inserting a separator, otherwise back-to-back
 *      tool calls would inject blank lines.
 *
 *   2. We do NOT trim individual content fragments. kimi-code emits
 *      tokens that may include leading/trailing whitespace as part of
 *      the model's intended formatting. Only the final concatenated
 *      string is whitespace-managed by the caller's render layer.
 */
export function reassembleProseFromRecords(records: ReadonlyArray<StreamJsonRecord>): string {
  let out = "";
  for (const record of records) {
    if (record.role !== "assistant") continue;
    if (typeof record.content !== "string") continue;
    out += record.content;
  }
  return out;
}

/**
 * Warn when kimi finishes without announcing a session ID. The job keeps
 * `kimi_session_id` NULL, so resume is unavailable.
 *
 * This warning belongs on human stderr; load-bearing state remains in SQLite.
 * Review-gate intentionally skips it because a Stop hook has no resume
 * semantics and should not warn on every assistant turn.
 */
export function warnIfSessionIdMissing(
  result: CliClientResult,
  commandLabel: string,
  jobId: string,
  stderr: NodeJS.WriteStream,
): void {
  if (result.sessionId !== undefined && result.sessionId.length > 0) {
    return;
  }
  stderr.write(
    `[${commandLabel}] kimi did not announce a session id for job ${jobId}. ` +
      `Resume will not work for this job. Replay from the stored stream log is unaffected. ` +
      `If this happens repeatedly, check kimi-code's session.resume_hint record (and the legacy stderr resume announcement) and report upstream.\n`,
  );
}

/**
 * Translate a cli-client `CliClientResult` into the kind of error
 * surface ask/review/rescue commands have always thrown when the
 * underlying transport reported a failure.
 *
 * Order matters: a non-zero exit code may carry no records (process
 * died early) or may carry partial records (model started but kimi
 * crashed). Either way, we surface the exit-code failure first because
 * trying to render a half-stream as `finalText` produces confusing
 * downstream errors.
 *
 * `stage` is used as both the RuntimeError stage and a prefix-free
 * label for code namespacing — callers should pass values like
 * "ask.runtime" / "review.runtime" / "review_gate.runtime".
 */
export function assertCliResultSuccess(result: CliClientResult, stage: string): void {
  if (result.aborted) {
    // Aborted-by-our-signal is a cancellation, not a failure. The
    // caller's outer handler checks `handlers.cancelling` and wraps
    // into the canonical *_CANCELLED RuntimeError; we just need to
    // bail without claiming the records are a complete response.
    throw new RuntimeError(
      "CLI_ABORTED",
      "kimi subprocess was cancelled before completing the response",
      stage,
      {
        details: {
          exit_code: result.exitCode,
          signal: result.signal,
          record_count: result.records.length,
          stderr_tail_len: result.stderrTail.length,
        },
      },
    );
  }

  if (result.exitCode !== 0) {
    const tail = result.cliError?.message ?? result.stderrTail.trim();
    throw new RuntimeError(
      "CLI_NONZERO_EXIT",
      [
        `kimi subprocess exited with code ${result.exitCode}`,
        result.signal ? ` (signal ${result.signal})` : "",
        tail.length > 0 ? `:\n${tail}` : ".",
      ].join(""),
      stage,
      {
        details: {
          exit_code: result.exitCode,
          signal: result.signal,
          record_count: result.records.length,
          malformed_count: result.malformed.length,
          ...(result.cliError !== undefined && { cli_error: result.cliError }),
          stderr_tail_len: result.stderrTail.length,
        },
      },
    );
  }
}

/** Timeout-only capture. Cancellation takes precedence, including while the
 * asynchronous store scan is in flight. No title sync on failure. */
/** The raw request and fallback title a command shows for its session. `cwd`
 * is the print's working directory, which a relative Kimi home resolves against. */
export type SessionPreview = Pick<SyncKimiSessionTitleOptions, "env" | "cwd" | "promptText" | "title" | "stderr">;

/** A run that did not complete, as its command's failure path sees it. */
export interface UnfinishedRun {
  /** The text Kimi recorded as this run's prompt. */
  readonly submitted: string;
  readonly store: JobStore;
  readonly job: JobRecord;
  /** The print result, when the client returned one before the failure. */
  readonly settled: CliClientResult | undefined;
  readonly failure: unknown;
}

/**
 * After a run that did not complete: where the session's preview or title is
 * the prompt the run submitted, put the raw request back. Print announces a
 * fresh session's id only when its turn ends, so an unannounced session is
 * found by the prompt its journal opens with. Skipped while the Kimi process
 * may still own the session, and when print returned no result: it then never
 * reached a turn that could store the prompt. Display metadata only: the id
 * is not stored, and this never throws.
 */
export async function restoreSessionPreview(preview: SessionPreview, run: UnfinishedRun): Promise<void> {
  if (teardownUnproven(run.failure)) return;
  try {
    const result = run.settled ?? timeoutPartialResult(run.failure);
    if (result === undefined) return;
    let sessionId = run.store.getJob(run.job.job_id)?.kimi_session_id ?? result.sessionId;
    if (!sessionId) {
      const cwd = preview.cwd ?? run.job.cwd;
      sessionId = (await recoverSessionIdFromStore({
        kimiHome: resolveKimiHome(preview.env, cwd), cwd,
        spawnedAt: result.spawnedAt, settledAt: result.settledAt, promptDigest: digestPrompt(run.submitted),
        store: run.store, jobId: run.job.job_id,
      })).sessionId;
    }
    await syncKimiSessionTitle({ ...preview, sessionId, ownPrompts: [run.submitted], ownOnly: true });
  } catch {
    // The caller reports the run's own failure.
  }
}

function timeoutPartialResult(error: unknown): CliClientResult | undefined {
  const seen = new Set<unknown>();
  while (error instanceof Error && !seen.has(error)) {
    seen.add(error);
    if (error instanceof ResponseTimeoutError && error.partialResult) return error.partialResult;
    error = error.cause;
  }
  return undefined;
}

function teardownUnproven(error: unknown): boolean {
  const seen = new Set<unknown>();
  while (error instanceof Error && !seen.has(error)) {
    seen.add(error);
    if (error instanceof RuntimeError && (
      error.code === "CLI_PROCESS_SETTLEMENT_FAILED" || error.code === "CLI_CANCELLATION_TEARDOWN_FAILED" ||
      error.details.process_cleanup_unverified === true
    )) return true;
    error = error.cause;
  }
  return false;
}

export async function captureTimeoutPartialOutput(
  classified: Error,
  store: JobStore,
  job: JobRecord,
  env: NodeJS.ProcessEnv,
  cancellationSignal?: AbortSignal,
): Promise<PartialJobOutput | undefined> {
  if (cancellationSignal?.aborted) return undefined;
  const timeout = classified.cause;
  if (!(timeout instanceof ResponseTimeoutError) || !timeout.partialResult) return undefined;
  const result = timeout.partialResult;
  let sessionId = result.sessionId;
  let source: JobRecord["kimi_session_id_source"] = sessionId
    ? sessionId === job.kimi_session_id
      ? job.kimi_session_id_source
      : "announced"
    : null;
  const details = classified instanceof RuntimeError ? classified.details : timeout.details;
  details.kimi_session_id_source = job.kimi_session_id_source;
  // The persisted plan is plugin-owned. Recovery never runs on cancellation,
  // v1, successful turns, teardown rejection, or an already-known resume id.
  if (!sessionId && !job.kimi_session_id && job.intended_engine === "native-v2") {
    // Without the system.version marker the row has no proven engine, and
    // resume would refuse the id as lineage-unknown; do not advertise one.
    if (result.observedEngine === null) {
      details.session_recovery = "engine_unobserved";
    } else {
      const recovered = await recoverSessionIdFromStore({
        kimiHome: resolveKimiHome(env, job.cwd), cwd: job.cwd,
        spawnedAt: result.spawnedAt, settledAt: result.settledAt, promptDigest: job.prompt_digest,
        store, jobId: job.job_id,
      });
      sessionId = recovered.sessionId;
      if (sessionId) source = "recovered_session_dir";
      else details.session_recovery = recovered.reason;
    }
  }
  if (cancellationSignal?.aborted) return undefined;
  // Best-effort metadata only. The row is still `running`, and a session id
  // written here can collide with `jobs_running_session_idx` when a resume of
  // the same session was started while this job ran. A store error must never
  // prevent markJobFailed from running — the partial artifact matters more
  // than the metadata, so swallow and fall through.
  try {
    store.updateRunningJob(job.job_id, observedExecutionFields(result));
    if (sessionId) {
      const updated = source === "recovered_session_dir"
        ? store.claimRecoveredSessionId(job.job_id, sessionId)
        : store.updateRunningJob(job.job_id, { kimi_session_id: sessionId, kimi_session_id_source: source });
      if (updated?.kimi_session_id === sessionId && updated.kimi_session_id_source === source) {
        details.kimi_session_id = sessionId;
        details.kimi_session_id_source = source;
      } else details[source === "recovered_session_dir" ? "session_recovery" : "session_id_persistence"] = "persistence_failed";
    }
  } catch {
    // `session_recovery` describes only the recovery branch; an announced id or
    // the provenance update failing is a different fact.
    details[source === "recovered_session_dir" ? "session_recovery" : "session_id_persistence"] = "persistence_failed";
    // Diagnostics stay in the stream log; the failure transition proceeds.
  }
  return {
    text: reassembleProseFromRecords(result.records),
    toolCalls: result.records.some((record) =>
      record.role === "tool" ||
      (record.role === "assistant" && Array.isArray((record as { tool_calls?: unknown[] }).tool_calls) &&
        ((record as { tool_calls?: unknown[] }).tool_calls as unknown[]).length > 0)),
    recordCount: result.records.length,
    budgetMs: timeout.details.budget_ms as number,
  };
}

/** One-line human summary of hook-escape findings, or undefined when none. */
export function describeHookEscapes(result: Pick<CliClientResult, "hookEscapes">): string | undefined {
  const escapes = result.hookEscapes ?? [];
  if (escapes.length === 0) return undefined;
  const first = escapes[0]!;
  return `safety hook notice: ${escapes.length} policy-denied tool call(s) did not come back as the managed hook's denial (first: ${first.tool_name} ${first.kind}). Detection evidence only — the call may have been rejected upstream before the hook ran, blocked by another hook, or executed because the hook drifted. Run /kimi:setup --check; details in \`result <jobId> --json\` (hook_escapes).`;
}

export function warnHookEscapes(result: Pick<CliClientResult, "hookEscapes">, commandType: string, stderr: NodeJS.WriteStream): void {
  const note = describeHookEscapes(result);
  if (note !== undefined) stderr.write(`[${commandType}] ${note}\n`);
}

export function warnInheritedBudget(job: JobRecord, stderr: NodeJS.WriteStream): void {
  if (job.budget_source === "inherited" && job.budget_ms !== null) {
    stderr.write(`[${job.command_type}] budget ${formatBudgetDuration(job.budget_ms)} inherited from job ${job.resumed_from_job_id}; pass --budget to override\n`);
  }
}

export interface SessionResolution {
  /** Prior kimi session id to resume; null means start a fresh session. */
  kimiSessionId: string | null;
  reusedSession: boolean;
  resumedFromJobId: string | null;
  /** Reconciled source job of a resume; its lineage is checked against the selected engine. */
  sourceJob: JobRecord | null;
}

/** Resolve `--resume <job-or-session>` or `-r` for ask and rescue; fresh otherwise. */
export async function resolveResumeSession(
  store: JobStore,
  kind: "ask" | "rescue",
  repoId: string,
  options: { fresh: boolean; resume: boolean; resumeTarget?: string },
): Promise<SessionResolution> {
  if (options.fresh || (!options.resumeTarget && !options.resume)) {
    return { kimiSessionId: null, reusedSession: false, resumedFromJobId: null, sourceJob: null };
  }

  const stem = kind.toUpperCase();
  let candidate: JobRecord | null;
  let notFoundMessage: string;
  if (options.resumeTarget) {
    const byJob = store.getJob(options.resumeTarget);
    const scoped = byJob?.repo_id === repoId && byJob.command_type === kind ? byJob : null;
    candidate = scoped ?? (kind === "ask"
      ? store.findAskJobBySession(repoId, options.resumeTarget)
      : store.findRescueJobBySession(repoId, options.resumeTarget));
    notFoundMessage = `No ${kind} job or session matched ${options.resumeTarget}.`;
  } else {
    candidate = store.findLatestJob({ repoId, commandType: kind });
    notFoundMessage = `No prior ${kind} session exists for this repository.`;
  }
  if (!candidate) {
    throw new RuntimeError(`${stem}_RESUME_NOT_FOUND`, notFoundMessage, `${kind}.resume`);
  }
  // Report ALREADY_RUNNING before a missing session id: a running row can
  // still have kimi_session_id = NULL because kimi-code assigns it later.
  const source = await reconcileHistoricalJobProvenance(store, candidate);
  if (source.status === "running") {
    throw new RuntimeError(
      `${stem}_ALREADY_RUNNING`,
      `${capitalize(kind)} session ${source.kimi_session_id ?? "<unknown>"} is already active under job ${source.job_id}.`,
      `${kind}.resume`,
    );
  }
  if (!source.kimi_session_id) {
    throw new RuntimeError(`${stem}_RESUME_NOT_FOUND`, notFoundMessage, `${kind}.resume`);
  }
  return {
    kimiSessionId: source.kimi_session_id,
    reusedSession: true,
    resumedFromJobId: source.job_id,
    sourceJob: source,
  };
}

/**
 * --network on a resumed session must not send out what an earlier turn
 * read. Every job recorded for the session, and every job on the source's
 * resume chain, must have run confined to roots inside `currentRoots`.
 * No recorded history, a broken chain or an unreadable scope counts as
 * unconfined.
 */
export function assertNetworkResumeConfined(
  store: JobStore,
  kind: "ask",
  resolution: SessionResolution,
  currentRoots: readonly string[],
): void {
  if (!resolution.reusedSession) return;
  const sessionId = resolution.kimiSessionId;
  // Each earlier turn's reads stay in the conversation, so each earlier
  // turn's roots must lie inside this call's roots.
  const confinedWithin = (job: JobRecord | null): boolean => {
    if (job === null || job.read_scope == null) return false;
    try {
      const scope = parseJobReadScope(job.read_scope);
      return scope !== undefined && rootsWithin(effectiveReadRoots(scope, job.cwd), currentRoots);
    } catch {
      return false;
    }
  };
  const history = sessionId ? store.listJobsBySessionId(sessionId) : [];
  let confined = history.length > 0 && history.every(confinedWithin);
  const seen = new Set<string>();
  for (let jobId: string | null | undefined = resolution.sourceJob?.job_id; confined && jobId; ) {
    if (seen.has(jobId)) break;
    seen.add(jobId);
    const job = store.getJob(jobId);
    confined = confinedWithin(job);
    jobId = job?.resumed_from_job_id;
  }
  if (!confined) {
    throw new RuntimeError(
      "INVALID_ARGS",
      `${kind} --network cannot resume session ${sessionId ?? "<unknown>"}: an earlier turn in it ran without confined reads, or could read outside this call's workspace, --read-root directories and referenced sessions (or its history is not recorded), so those reads could be sent out. ` +
        `Start a fresh session instead: ${kind} --fresh --network [--read-root <dir>] <prompt>.`,
      `${kind}.resume`,
    );
  }
}

/** An explicit budget wins; otherwise a resume inherits its same-operation source's budget. */
export function resumeBudget(
  kind: "ask" | "rescue",
  explicitMs: number | undefined,
  source: JobRecord | null,
): Pick<CreateJobInput, "budget_ms" | "budget_source"> {
  const inherited = source?.operation_kind === kind ? source.budget_ms : null;
  return {
    budget_ms: explicitMs ?? inherited ?? null,
    budget_source: explicitMs !== undefined ? "explicit" : inherited !== null ? "inherited" : "default",
  };
}

export { READ_ONLY_HOOK_REPAIR, WRITE_HOOK_REPAIR } from "../hooks/install.js";

/**
 * Verify the managed PreToolUse hook. Returns null when it is installed;
 * otherwise warns once on stderr and returns `operation`'s gate refusal.
 */
export async function hookRefusal(
  context: CommandContext,
  operation: KimiOperationKind,
): Promise<RuntimeError | null> {
  const installStatus = await verifyHookInstalled(context.env);
  if (installStatus.installed) return null;
  return hookGateRefusal(operation, installStatus, context.env, context.stderr);
}
