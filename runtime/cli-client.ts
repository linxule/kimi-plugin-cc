// Subprocess client for `kimi -p --output-format stream-json`.
//
// Per-job env (`KIMI_PLUGIN_CC_CMD`) is set on this spawn so the
// PreToolUse hook can branch per command (review vs rescue vs ask). It is
// passed via the spawn `env` option, not exported to a shell, so concurrent
// jobs never share an env block.

import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { appendFile, mkdir } from "node:fs/promises";
import path from "node:path";

import { assertPromptFitsCommandLine } from "./prompt-size.js";
import { createHookEscapeMonitor, type HookEscape } from "./hook-escape.js";
import { RuntimeError, formatError } from "./errors.js";
import {
  assertNoUnsafeExperimentalSelector,
  assertExecutionPlanMatchesSpawn,
  type KimiEngine,
  type KimiExecutionPlan,
} from "./kimi-engine.js";
import { HOOK_TEST_DELAY_ENV } from "./hooks/hook-timing.js";
import { assertPrefixArgsSafe } from "./kimi-command.js";
import { backslashWorkspacePath } from "./rescue-approval.js";
import { resolveKimiHome } from "./kimi-home.js";
import { kimiReleaseHas } from "./kimi-releases.js";
import { assertNativeV2Preflight } from "./native-v2-preflight.js";
import { parseVersionLine } from "./kimi-version-probe.js";
import {
  assertScopeSupported,
  NETWORK_ENV,
  READ_ROOTS_ENV,
  READ_SCOPE_LABELS,
  readScopeEnvironment,
  SCOPE_FLAGS_WRITE_MESSAGE,
  type ReadScope,
} from "./read-scope.js";
import { sleep } from "./util.js";
import {
  BOUNDED_SWARM_POLICY, SWARM_CHILD_TIMEOUT_MS, SWARM_POLICY_ENV, SWARM_WAVE_SIZE_ENV,
  usesBoundedSwarmPolicy,
} from "./swarm-policy.js";
import {
  StreamJsonParser,
  type GoalSummaryRecord,
  type CliErrorRecord,
  type StreamJsonOutcome,
  type StreamJsonRecord,
} from "./stream-json.js";
import {
  collectDescendantIdentities,
  collectDescendantIdentitiesForRoots,
  raceValueWithTimeout,
  revalidateProcessIdentities,
  waitForProcessTreeExit,
  type ProcessIdentity,
  type ProcessIdentityReader,
} from "./process-tree.js";

/** Bytes of stderr retained for diagnostics on completion. Rolling buffer. */
const STDERR_TAIL_BYTES = 8192;
/** Hard cap on awaiting diagnostics log drain before resolving the result. */
const LOG_DRAIN_TIMEOUT_MS = 250;
/** Default 1500 ms delay between SIGTERM and SIGKILL after an abort. */
const DEFAULT_ESCALATION_MS = 1_500;
/** Maximum time spent confirming POSIX tree exit after SIGKILL dispatch. */
const POST_KILL_QUIESCENCE_MS = 500;
/** Hard bound for the one-shot descendant identity snapshot. */
const DESCENDANT_SNAPSHOT_TIMEOUT_MS = 1_000;
/** Hard bound for each batched identity revalidation pass. */
const IDENTITY_REVALIDATION_TIMEOUT_MS = 250;
/** Keep ownership evidence before a native Bash shell can exit ahead of its children. */
const BOUNDED_DESCENDANT_POLL_MS = 100;
const DESCENDANT_SNAPSHOT_TIMEOUT = Symbol("descendant-snapshot-timeout");

export interface CliClientOptions {
  /** Working directory for the kimi subprocess. */
  cwd: string;
  /** Environment block. KIMI_PLUGIN_CC_CMD is overlaid from `commandLabel`. */
  env: NodeJS.ProcessEnv;
  /** Resolved kimi binary path (or bare name if it's on PATH). */
  command: string;
  /** Immutable, pre-spawn-certified engine/command/version plan. */
  executionPlan: KimiExecutionPlan;
  /** Optional argv prefix. */
  prefixArgs?: string[];
  /** Required user-facing prompt text. */
  prompt: string;
  /**
   * Per-command label propagated to the PreToolUse hook via env.
   * Recognized values: "ask" | "review" | "challenge" | "review_gate" | "rescue" | "swarm" | "swarm-write".
   * Unset means the hook treats the call as out-of-plugin context (allows everything).
   */
  commandLabel?: string;
  /**
   * Trusted workspace root for write-capable labels, exported to the spawn as
   * KIMI_PLUGIN_CC_WORKSPACE_ROOT. The hook confines writes to THIS path instead
   * of trusting the hook payload's `cwd`,
   * removing any dependence on upstream payload-cwd semantics: the model running
   * inside kimi cannot forge an env var on the already-spawned process. Set by
   * rescue/pursue to their job cwd and swarm-write to its ephemeral worktree.
   * Ignored by read-only labels.
   */
  trustedWorkspaceRoot?: string;
  /**
   * Normal-launch cap on how many AgentSwarm subagents kimi-code runs
   * CONCURRENTLY, exported to the spawn as KIMI_CODE_AGENT_SWARM_MAX_CONCURRENCY
   * (kimi-code 0.18.0+). Reviewed sources since 2.5.3 can exceed it during
   * rate-limit recovery. A bounded-swarm release additionally uses this as the trusted wave
   * admission limit (or a direct worker at 1), with native child timeouts moved
   * beyond the whole-job budget. Older binaries ignore the unknown env var, so
   * on < 0.18 the soft --cap prompt-count hint is the only count bound. Only
   * /kimi:swarm sets this (from --max-concurrency, distinct from the soft --cap
   * total-count hint). Upstream's `resolveSwarmMaxConcurrency` THROWS on a
   * non-positive-integer value; the swarm parser rejects anything that isn't a
   * positive `Number.isInteger` (the same predicate upstream applies), so every
   * accepted --max-concurrency round-trips through `String(swarmMaxConcurrency)`
   * without throwing.
   */
  swarmMaxConcurrency?: number;
  /**
   * Per-call read scope for read-only labels. Exported as
   * KIMI_PLUGIN_CC_READ_ROOTS (workspace realpath first) and
   * KIMI_PLUGIN_CC_NETWORK; both are deleted when the scope is the default.
   */
  readScope?: ReadScope;
  /** Model override; falls through to kimi-code's default_model if omitted. */
  model?: string;
  /**
   * Override kimi's --skills-dir.
   * NOTE: kimi-code treats --skills-dir as REPLACE (not additive). Repeat the
   * flag to preserve user-configured skill paths.
   */
  skillsDirs?: string[];
  /** Resume an existing session via `kimi -r <session_id>`. */
  resumeSessionId?: string;
  /**
   * Requested, not enforced, via KIMI_MODEL_THINKING_EFFORT. Ignored silently
   * when the provider is not trait-driven or when the base level is already off.
   * An alwaysThinking model receives off unnormalized.
   * stream-json carries no thinking deltas (writeThinkingDelta() {} in the JSON
   * writer), so the plugin cannot observe whether the request was honoured.
   */
  thinkingEffort?: string;
  /** Optional absolute path for an append-only JSONL diagnostics log. */
  logPath?: string;
  /** Optional cancellation. */
  signal?: AbortSignal;
  /**
   * Internal test seam for hosts that block process-listing commands.
   * Production callers should leave this unset so cancellation uses the
   * platform process-tree collector.
   */
  descendantIdentityCollector?: (pid: number, expectedRoot?: ProcessIdentity) => Promise<ProcessIdentity[]>;
  /** Internal test seam; production shares one process snapshot across retained anchors. */
  descendantIdentityBatchCollector?: (expectedRoots: readonly ProcessIdentity[]) => Promise<ProcessIdentity[]>;
  /** Internal test seam; production uses start-time/PGID identity reads. */
  processIdentityReader?: ProcessIdentityReader;
  /** Internal test seam for proving teardown rejection cannot strand settlement. */
  cancellationTeardownHook?: () => Promise<void>;
  /**
   * Optional callback fired as each stream-json record is parsed. Useful for
   * callers that need to update SQLite phase / status mid-run without waiting
   * for the process to close. Errors thrown by this callback are caught and
   * never propagate to the kimi subprocess.
   */
  onRecord?: (record: StreamJsonRecord) => void;
  /** Called with the real child PID before stream processing; failures trigger owned teardown. */
  onSpawn?: (pid: number) => void | Promise<void>;
  /**
   * Persist bounded-swarm descendant ownership before returning or capturing a patch.
   * `root.exited` and `root.closed` are true only when the direct child had already
   * exited, and its stdout and stderr had already closed, when the pass began.
   */
  onProcessIdentities?: (
    identities: readonly ProcessIdentity[], complete: boolean, root: { exited: boolean; closed: boolean },
  ) => void | Promise<void>;
  /**
   * Milliseconds between SIGTERM and SIGKILL escalation after an abort.
   * Larger values delay SIGKILL; only `Infinity` suppresses escalation entirely.
   * Smaller values are useful for observing escalation in tests.
   */
  escalationMs?: number;
}

export interface CliClientResult {
  /** Wall-clock bounds of this spawn, ending only after owned teardown. */
  spawnedAt: number;
  settledAt: number;
  /**
   * Session id captured primarily from `session.resume_hint`, with the anchored
   * stderr announce line as a legacy-v1 fallback. First-announce-wins across
   * both channels. Undefined if no announce arrives (early exit, crash, etc.).
   * For commands that require a session id, call `requireSessionId(result, …)`.
   */
  sessionId?: string;
  records: StreamJsonRecord[];
  /**
   * Out-of-band goal-mode summary from a headless `/goal` run (kimi-code
   * 0.8.0+): goalId, terminal status, reason, turns/tokens/wallClock. Undefined
   * for ordinary (non-goal) runs. Captured first-announce-wins and filtered
   * from records[], mirroring the resume-hint meta record. /kimi:pursue
   * consumes it; goalId is distinct from the resume-hint sessionId.
   */
  goalSummary?: GoalSummaryRecord;
  /** Bounded stdout-only CLI diagnostic; never model prose or session lineage. */
  cliError?: CliErrorRecord;
  /**
   * Version reported by native-v2's `system.version` meta record. Native-v2
   * plans require this marker first and require its version to equal the probed
   * certified version; legacy-v1 plans refuse it. Captured first-announce-wins
   * and filtered from records[]. Undefined on legacy v1. A provenance mismatch
   * stops output delivery and tears down the owned process tree before the
   * caller receives an error.
   */
  systemVersion?: string;
  /** Engine established from runtime evidence; null on an early opaque exit. */
  observedEngine: KimiEngine | null;
  /** Lines that failed parsing. Diagnostics only — not load-bearing. */
  malformed: ReadonlyArray<{ line: string; reason: string }>;
  stderrTail: string;
  exitCode: number;
  /** OS signal that terminated the process, if any. */
  signal: NodeJS.Signals | null;
  /** Whether the process was terminated by an AbortSignal from this caller. */
  aborted: boolean;
  /** Hook-escape monitor findings (detection evidence, see runtime/hook-escape.ts):
   * policy-denied calls whose result was not the managed denial (`mismatch`) or
   * never arrived (`unresolved`). Logged, persisted and shown; never a failure. */
  hookEscapes?: HookEscape[];
}

function spawnErrorDetails(error: unknown): Record<string, unknown> {
  const cause = error as NodeJS.ErrnoException | undefined;
  return {
    spawn_code: cause?.code,
    spawn_errno: cause?.errno,
    spawn_message: formatError(error),
  };
}

export async function runCliPrompt(opts: CliClientOptions): Promise<CliClientResult> {
  // Pre-aborted signal: refuse to spawn at all.
  if (opts.signal?.aborted === true) {
    throw new RuntimeError(
      "CLI_ABORTED",
      "kimi subprocess request cancelled before spawn",
      "cli-client.pre-spawn",
      { details: { command: opts.command } },
    );
  }

  assertExecutionPlanMatchesSpawn(
    opts.executionPlan,
    opts.command,
    opts.prefixArgs ?? [],
    opts.env,
  );

  if (
    (opts.commandLabel === "rescue" || opts.commandLabel === "swarm-write") &&
    !opts.trustedWorkspaceRoot
  ) {
    throw new RuntimeError(
      "CLI_TRUSTED_WORKSPACE_ROOT_MISSING",
      `Refusing ${opts.commandLabel}: write-capable plugin launches require a plugin-owned trusted workspace root.`,
      "cli-client.pre-spawn",
      { details: { command_label: opts.commandLabel } },
    );
  }

  if (opts.commandLabel === "rescue" || opts.commandLabel === "swarm-write") {
    assertWorkspaceSpellable(opts.commandLabel, [opts.cwd, opts.trustedWorkspaceRoot], "cli-client.pre-spawn");
  }

  // The master experimental flag enables v2-only features outside the
  // reviewed profile. A legacy-v1 plan refuses it at the final boundary too;
  // native-v2 children never get it.
  assertNoUnsafeExperimentalSelector(opts.env, "cli-client.pre-spawn", opts.executionPlan);

  // Validate the ACTUAL prefix argv used for this spawn — not only the
  // env-resolved value — so a forged/corrupt persisted plan cannot smuggle a
  // reserved kimi flag (e.g. `-r <session>`, which would resume a session the
  // v2 preflight never scanned for plan taint).
  assertPrefixArgsSafe(opts.prefixArgs ?? []);

  if (opts.executionPlan.intendedEngine === "native-v2") {
    // Re-run the cheap no-plan preconditions at the final boundary: the
    // operator's config.toml and the resume journal are mutable between plan
    // creation (possibly in another process) and this spawn.
    await assertNativeV2Preflight({
      kimiHome: resolveKimiHome(opts.env, opts.cwd),
      env: opts.env,
      resumeSessionId: opts.resumeSessionId,
      expectedExecutionRoot: opts.trustedWorkspaceRoot ?? opts.cwd,
      stage: "cli-client.spawn",
      swarmMaxConcurrency: opts.swarmMaxConcurrency,
      release: opts.executionPlan,
    });
  }

  const args = buildArgs(opts);
  assertPromptFitsCommandLine(opts.command, args);
  const env = buildKimiCliEnvironment(opts);
  const boundedSwarm = usesBoundedSwarmPolicy(opts.executionPlan);

  if (opts.logPath !== undefined) {
    await mkdir(path.dirname(opts.logPath), { recursive: true, mode: 0o700 }).catch(() => {
      // Best-effort; if mkdir fails the appendFile below will error and be
      // swallowed by the log chain (diagnostics are non-blocking).
    });
  }

  let child: ChildProcessWithoutNullStreams;
  let spawnedAt: number;
  try {
    spawnedAt = Date.now();
    child = spawn(opts.command, args, {
      cwd: opts.cwd,
      env,
      stdio: "pipe",
      // POSIX gets a fresh process group so cancellation reaches kimi's
      // descendants; Windows has no negative-pid process-group signaling.
      detached: process.platform !== "win32",
    });
  } catch (err) {
    throw new RuntimeError(
      "CLI_SPAWN_FAILED",
      `Failed to spawn kimi: ${formatError(err)}`,
      "cli-client.spawn",
      err instanceof Error
        ? { cause: err, details: { command: opts.command, args, ...spawnErrorDetails(err) } }
        : { details: { command: opts.command, args, ...spawnErrorDetails(err) } },
    );
  }

  // Pre-attach an 'error' listener immediately. Bun (and Node) can emit
  // 'error' asynchronously between spawn returning and our Promise body
  // attaching the real listener — without a handler in place, EventEmitter
  // crashes the process. Capture into an array (not a single slot) so two
  // back-to-back errors don't lose the first; we replay the first one when
  // the real handler installs. The replacement is atomic across two
  // synchronous statements (flag-flip + .on attach), so no async work can
  // interleave between them.
  const earlyErrors: Error[] = [];
  let earlyErrorHandled = false;
  child.on("error", function earlyErrorListener(err: Error) {
    if (earlyErrorHandled) return;
    earlyErrors.push(err);
  });

  const parser = new StreamJsonParser();
  const records: StreamJsonRecord[] = [];
  const malformed: Array<{ line: string; reason: string }> = [];
  // Rolling stderr tail — keep only the trailing STDERR_TAIL_BYTES so a
  // long-running kimi process emitting megabytes of stderr (tool.updated
  // output/status, thinking deltas) doesn't grow our RSS unboundedly.
  let stderrTail = "";
  let announcedSessionId: string | undefined;
  let announcedGoalSummary: GoalSummaryRecord | undefined;
  let announcedCliError: CliErrorRecord | undefined;
  let announcedSystemVersion: string | undefined;
  const hookMonitor = createHookEscapeMonitor({ commandLabel: opts.commandLabel,
    operationKind: opts.executionPlan.operationKind, trustedWorkspaceRoot: opts.trustedWorkspaceRoot, cwd: opts.cwd,
    swarmPolicy: env[SWARM_POLICY_ENV], swarmWaveSize: env[SWARM_WAVE_SIZE_ENV],
    readRoots: env[READ_ROOTS_ENV], network: env[NETWORK_ENV], kimiVersion: opts.executionPlan.kimiVersion });
  const hookEscapes: HookEscape[] = [];
  const noteHookEscape = (escape: HookEscape) => {
    hookEscapes.push(escape);
    appendLogLine({ event: "hook_escape", ...escape, command_label: opts.commandLabel,
      operation_kind: opts.executionPlan.operationKind });
  };
  let engineMismatchDetected = false;
  let handleEngineMismatch: ((mismatch: EngineMismatch) => void) | undefined;
  const plannedEngine = opts.executionPlan.intendedEngine;
  const plannedVersion =
    opts.executionPlan.kimiVersion === null
      ? null
      : (parseVersionLine(opts.executionPlan.kimiVersion)?.raw ?? opts.executionPlan.kimiVersion);
  let logChain: Promise<void> = Promise.resolve();

  const appendLogLine = (payload: Record<string, unknown>) => {
    if (opts.logPath === undefined) return;
    const line = `${JSON.stringify({ ts: new Date().toISOString(), ...payload })}\n`;
    logChain = logChain.then(() =>
      appendFile(opts.logPath!, line, { encoding: "utf8", mode: 0o600 }).catch(() => {
        // Diagnostics best-effort; never crash on log failure.
      }),
    );
  };

  appendLogLine({
    event: "spawn",
    command: opts.command,
    args,
    cwd: opts.cwd,
    command_label: opts.commandLabel ?? null,
    operation_kind: opts.executionPlan.operationKind,
    intended_engine: opts.executionPlan.intendedEngine,
    kimi_version: opts.executionPlan.kimiVersion,
    plan_certification: opts.executionPlan.certification,
    safety_profile: opts.executionPlan.safetyProfile,
    swarm_max_concurrency: opts.swarmMaxConcurrency ?? null,
  });

  const invokeOnRecord = (record: StreamJsonRecord) => {
    if (opts.onRecord === undefined) return;
    try {
      opts.onRecord(record);
    } catch {
      // Caller-supplied callback must never destabilize the parse loop.
    }
  };

  // A native-v2 plan must see agent-core-v2's pre-tool system.version marker
  // before any consumer-facing output. Generic test-bypass plans without an
  // explicit safety profile let mock scripts omit the marker line.
  const bypassMarkerCheck =
    opts.executionPlan.certification === "test-bypass" && opts.executionPlan.safetyProfile === null;
  const requireMarkerBeforeOutput = (what: string): boolean => {
    if (bypassMarkerCheck || plannedEngine !== "native-v2" || announcedSystemVersion !== undefined) return false;
    handleEngineMismatch?.({
      observedEngine: null,
      systemVersion: undefined,
      reason: `${what} arrived before the native-v2 system.version marker; the engine that started cannot be established.`,
    });
    return true;
  };

  const consumeOutcomes = (outcomes: StreamJsonOutcome[]) => {
    for (const outcome of outcomes) {
      if (engineMismatchDetected) return;
      if (outcome.cliError !== undefined) {
        if (requireMarkerBeforeOutput("a CLI error record")) return;
        announcedCliError ??= outcome.cliError;
        appendLogLine({ event: "cli_error", ...outcome.cliError });
        continue;
      }
      if (outcome.unknownRecord !== undefined) {
        // Unknown roles are diagnostic-only and excluded from consumer records;
        // native-v2 still refuses any output before its marker.
        if (requireMarkerBeforeOutput(`an unknown-role (${outcome.unknownRecord.role}) record`)) {
          return;
        }
        appendLogLine({
          event: "unknown_record",
          role: outcome.unknownRecord.role,
        });
        continue;
      }
      if (outcome.goalSummary !== undefined) {
        if (requireMarkerBeforeOutput("goal.summary")) return;
        // Out-of-band metadata; first-announce-wins, excluded from consumer records.
        if (announcedGoalSummary === undefined) {
          announcedGoalSummary = outcome.goalSummary;
          appendLogLine({
            event: "goal_summary",
            goal_id: outcome.goalSummary.goalId,
            status: outcome.goalSummary.status,
            turns_used: outcome.goalSummary.turnsUsed,
            tokens_used: outcome.goalSummary.tokensUsed,
            wall_clock_ms: outcome.goalSummary.wallClockMs,
          });
        }
        continue;
      }
      if (outcome.record !== undefined) {
        // Meta records are out-of-band wrapper metadata, never consumer-facing
        // assistant/tool records. Capture session.resume_hint (first-announce
        // wins, mirroring the stderr capture below for kimi 0.1.x), and skip
        // every recognized meta type, including 0.23.5's turn.step.retrying and
        // agent-core-v2's system.version. This keeps records[] and onRecord
        // stable while preserving the resume hint as the primary session-id
        // source under kimi 0.2.0+.
        if (outcome.record.role === "meta") {
          // Contract: on a native-v2 plan the system.version marker is the
          // FIRST stream-json line. Any other meta (e.g. session.resume_hint)
          // arriving before it violates the ordering and means the started
          // engine cannot be established — refuse before pinning a session id.
          if (
            outcome.record.type !== "system.version" &&
            requireMarkerBeforeOutput(`a ${outcome.record.type} record`)
          ) {
            return;
          }
          if (
            outcome.record.type === "session.resume_hint" &&
            announcedSessionId === undefined
          ) {
            announcedSessionId = outcome.record.sessionId;
            appendLogLine({
              event: "session_announce",
              source: "stream-json.meta",
              session_id: outcome.record.sessionId,
            });
          } else if (
            outcome.record.type === "system.version" &&
            announcedSystemVersion === undefined
          ) {
            announcedSystemVersion = outcome.record.version;
            appendLogLine({
              event: "system_version",
              source: "stream-json.meta",
              version: outcome.record.version,
            });
            if (plannedEngine !== "native-v2") {
              handleEngineMismatch?.({
                observedEngine: "native-v2",
                systemVersion: outcome.record.version,
                reason: `the pre-tool system.version marker proves native-v2 ${outcome.record.version} started.`,
              });
              return;
            }
            // The marker's `version` is a structured field, not a CLI banner:
            // require a single well-formed semver token. A multi-line or
            // otherwise decorated value must not be normalized into a certified
            // one by taking its first line.
            const observedVersion = parseExactVersionToken(outcome.record.version);
            if (observedVersion === undefined) {
              handleEngineMismatch?.({
                observedEngine: "native-v2",
                systemVersion: outcome.record.version,
                reason: `the system.version marker carries a malformed version value ${JSON.stringify(outcome.record.version)}; the started engine's version cannot be established.`,
              });
              return;
            }
            if (plannedVersion !== null && observedVersion !== plannedVersion) {
              handleEngineMismatch?.({
                observedEngine: "native-v2",
                systemVersion: outcome.record.version,
                reason: `the system.version marker reports ${outcome.record.version}, but the plan certified ${plannedVersion}.`,
              });
              return;
            }
          }
          continue;
        }
        if (requireMarkerBeforeOutput(`a ${outcome.record.role} record`)) return;
        const escape = hookMonitor.observe(outcome.record);
        if (escape) noteHookEscape(escape);
        records.push(outcome.record);
        appendLogLine({ event: "record", record: outcome.record });
        invokeOnRecord(outcome.record);
      } else if (outcome.malformedLine !== undefined) {
        // Diagnostics-only in general, but on a native-v2 plan a line that is
        // not the marker arriving first still violates marker-first: the
        // engine that produced it cannot be established.
        if (requireMarkerBeforeOutput("a malformed stream-json line")) return;
        const entry = {
          line: truncateChars(outcome.malformedLine, 200),
          reason: outcome.malformedReason ?? "unknown",
        };
        malformed.push(entry);
        appendLogLine({ event: "malformed", ...entry });
      }
    }
  };

  const errorDetails = (): Record<string, unknown> => ({
    command: opts.command,
    args,
    command_label: opts.commandLabel ?? null,
  });

  return await new Promise<CliClientResult>(async (resolve, reject) => {
    let aborted = false;
    type TeardownOutcome = { ok: true } | { ok: false; error: unknown };
    let cancellationTeardown: Promise<TeardownOutcome> | undefined;
    let processCleanupUnverified = false;
    let settlementStarted = false;
    const settle = (
      kind: "resolve" | "reject",
      payload: CliClientResult | RuntimeError,
    ) => {
      if (settlementStarted) return;
      if (boundedSwarm) beginTeardown();
      // Denied calls still without a result (a cancel/budget race, an abnormal
      // exit, or a turn that ended without the denial the hook owes) are reported
      // alongside the real outcome, never instead of it.
      for (const escape of hookMonitor.settle()) noteHookEscape(escape);
      if (kind === "resolve" && hookEscapes.length > 0) payload = { ...(payload as CliClientResult), hookEscapes: [...hookEscapes] };
      settlementStarted = true;
      opts.signal?.removeEventListener("abort", onAbort);
      // Abort teardown can outlive the direct child's close event while a
      // detached descendant is still being enumerated or escalated. Never
      // expose a result/error until that one owned teardown path completes.
      void (cancellationTeardown ?? Promise.resolve<TeardownOutcome>({ ok: true })).then(
        (teardown) => {
          if (!teardown.ok) {
            const details = {
              ...errorDetails(),
              ...(boundedSwarm || processCleanupUnverified ? { process_cleanup_unverified: true } : {}),
              ...(boundedSwarm && kind === "resolve" ? {
                process_exit_code: (payload as CliClientResult).exitCode,
                process_signal: (payload as CliClientResult).signal,
              } : {}),
            };
            appendLogLine({
              event: "cancellation_teardown_error",
              message: formatError(teardown.error),
            });
            reject(
              new RuntimeError(
                boundedSwarm ? "CLI_PROCESS_SETTLEMENT_FAILED" : "CLI_CANCELLATION_TEARDOWN_FAILED",
                `kimi ${boundedSwarm ? "process settlement" : "cancellation teardown"} failed: ${formatError(teardown.error)}`,
                boundedSwarm ? "cli-client.settlement" : "cli-client.cancellation",
                teardown.error instanceof Error
                  ? { cause: teardown.error, details }
                  : { details },
              ),
            );
            return;
          }
          if (kind === "resolve") resolve({ ...payload as CliClientResult, settledAt: Date.now() });
          else reject(payload as RuntimeError);
        },
      );
    };

    const escalationMs = opts.escalationMs ?? DEFAULT_ESCALATION_MS;
    const identityReader = opts.processIdentityReader;
    let processExited = false;
    let processClosed = false;
    child.once("close", () => { processClosed = true; });
    child.once("exit", () => {
      processExited = true;
      // A descendant may still hold stdout open. Start cleanup on exit rather
      // than waiting for close, which cannot arrive until that tail is gone.
      if (boundedSwarm) beginTeardown();
    });

    const captureProcessIdentities = async (
      collect: () => Promise<ProcessIdentity[]>,
      excludedPid: number | undefined,
      onFailure?: (error: unknown) => void,
    ): Promise<ProcessIdentity[]> => {
      let snapshot: ProcessIdentity[];
      try {
        const collected = await raceValueWithTimeout(
          collect(),
          DESCENDANT_SNAPSHOT_TIMEOUT_MS,
          DESCENDANT_SNAPSHOT_TIMEOUT,
        );
        if (collected === DESCENDANT_SNAPSHOT_TIMEOUT) {
          appendLogLine({
            event: "descendant_collection_timeout",
            timeout_ms: DESCENDANT_SNAPSHOT_TIMEOUT_MS,
          });
          onFailure?.(new Error("descendant ownership snapshot timed out"));
          return [];
        }
        snapshot = collected;
      } catch (err) {
        appendLogLine({
          event: "descendant_collection_error",
          message: formatError(err),
        });
        onFailure?.(err);
        return [];
      }

      const identities: ProcessIdentity[] = [];
      const seen = new Set<string>();
      for (const identity of snapshot) {
        const key = `${identity.pid}:${identity.startToken}:${identity.processGroupId}`;
        if (
          Number.isInteger(identity.pid) &&
          identity.pid > 0 &&
          identity.pid !== excludedPid &&
          Number.isInteger(identity.processGroupId) &&
          identity.processGroupId > 0 &&
          identity.startToken.length > 0 &&
          !seen.has(key)
        ) {
          seen.add(key);
          identities.push({ ...identity });
        }
      }
      return identities;
    };
    const captureDescendantIdentities = (childPid: number, expectedRoot?: ProcessIdentity, onFailure?: (error: unknown) => void) =>
      captureProcessIdentities(
        () => (opts.descendantIdentityCollector ?? collectDescendantIdentities)(childPid, expectedRoot),
        childPid, onFailure,
      );

    const trySignalPid = (pid: number, signal: NodeJS.Signals) => {
      try {
        process.kill(pid, signal);
      } catch {
        // ESRCH/EPERM and every other failure: best-effort signaling.
      }
    };

    const signalCapturedTree = async (
      childPid: number,
      identities: readonly ProcessIdentity[],
      signal: NodeJS.Signals,
    ) => {
      // The live ChildProcess anchors its detached group. Signal the group
      // before the direct child can exit and make that numeric PGID stale.
      if (!processExited) {
        trySignalPid(-childPid, signal);
        try {
          child.kill(signal);
        } catch {
          // Best-effort direct-child signaling; ChildProcess owns this pid.
        }
      }

      // One bounded pass replaces up to 512 sequential ps calls. A pid whose
      // start token or PGID changed belongs to another process and is skipped.
      const pidValidation = await revalidateProcessIdentities(identities, {
        identityReader,
        timeoutMs: IDENTITY_REVALIDATION_TIMEOUT_MS,
      });
      for (const current of pidValidation.identities) {
        trySignalPid(current.pid, signal);
      }

      // Revalidate again immediately before signaling non-root groups. Never
      // send to an unanchored numeric PGID left over from collection.
      const groupValidation = await revalidateProcessIdentities(identities, {
        identityReader,
        timeoutMs: IDENTITY_REVALIDATION_TIMEOUT_MS,
      });
      const activeGroupIds = new Set(
        groupValidation.identities.map((identity) => identity.processGroupId),
      );
      activeGroupIds.delete(childPid);
      for (const processGroupId of activeGroupIds) {
        trySignalPid(-processGroupId, signal);
      }
    };

    const trackedIdentities = new Map<string, ProcessIdentity>();
    const identityKey = (identity: ProcessIdentity) => `${identity.pid}:${identity.startToken}`;
    let trackerTimer: ReturnType<typeof setInterval> | undefined;
    let trackerPass: Promise<void> | undefined;
    let publishedIdentities = "";
    let spawnRecorded = opts.onSpawn === undefined;
    let observationError: unknown;
    let checkpointError: unknown;
    let lastPassComplete = false;
    let lastPassCheckpointed = false;
    const retainIdentities = (identities: readonly ProcessIdentity[]) => {
      for (const identity of identities) {
        // A changed PGID is not a new ownership grant. Keep the first identity
        // so revalidation refuses to signal a process that moved groups.
        if (!trackedIdentities.has(identityKey(identity))) {
          trackedIdentities.set(identityKey(identity), identity);
        }
      }
    };
    const refreshTrackedIdentities = (): Promise<void> => {
      if (trackerPass) return trackerPass;
      trackerPass = (async () => {
        lastPassComplete = false;
        lastPassCheckpointed = false;
        let passError: unknown;
        const noteFailure = (error: unknown) => { passError ??= error; };
        const childPid = child.pid;
        if (childPid === undefined || process.platform === "win32") return;
        // Read once: the checkpoint below reports whether the whole pass ran
        // after the direct child's exit and pipe close, not whether they
        // happened meanwhile.
        const rootExited = processExited;
        const rootClosed = processClosed;
        const reachable = !rootExited ? await captureDescendantIdentities(childPid, undefined, noteFailure) : [];
        retainIdentities(reachable);
        const reachableKeys = new Set(reachable.map(identityKey));
        const validation = await revalidateProcessIdentities([...trackedIdentities.values()], {
          identityReader, timeoutMs: IDENTITY_REVALIDATION_TIMEOUT_MS,
        });
        if (!validation.complete) {
          noteFailure(new Error("descendant ownership could not be revalidated"));
        }
        // Once a shell exits its surviving children are no longer under the
        // print root. Reuse their pinned identities as anchors, never bare PIDs.
        // Dead anchors provide no discovery evidence. Incomplete validation
        // retains earlier identities without multiplying full-table probes.
        const orphanedAnchors = validation.complete
          ? validation.identities.filter((identity) => !reachableKeys.has(identityKey(identity)))
          : [];
        const additional = orphanedAnchors.length === 0 ? [] : await captureProcessIdentities(
          () => (opts.descendantIdentityBatchCollector ?? collectDescendantIdentitiesForRoots)(orphanedAnchors),
          childPid, noteFailure,
        );
        retainIdentities(additional);
        if (passError === undefined) {
          const liveKeys = new Set([
            ...validation.identities, ...(validation.groupChanged ?? []), ...additional,
          ].map(identityKey));
          for (const key of trackedIdentities.keys()) {
            if (!liveKeys.has(key)) trackedIdentities.delete(key);
          }
        }
        // Observation failures describe this pass. A later complete pass can
        // recover; incomplete passes retain every earlier ownership identity.
        observationError = passError;
        lastPassComplete = passError === undefined;
        const current = [...trackedIdentities.values()];
        const signature = JSON.stringify([current.map((identity) => [identity.pid, identity.startToken, identity.processGroupId]), lastPassComplete, rootExited, rootClosed]);
        // Recovery stores the print root first. Capture starts immediately,
        // but descendant publication waits for that durable root checkpoint.
        if (spawnRecorded) {
          if (signature === publishedIdentities && checkpointError === undefined) {
            lastPassCheckpointed = true;
          } else {
            try {
              await opts.onProcessIdentities?.(current, lastPassComplete, { exited: rootExited, closed: rootClosed });
              publishedIdentities = signature;
              checkpointError = undefined;
              lastPassCheckpointed = true;
            } catch (error) {
              checkpointError = error;
            }
          }
        }
      })().catch((error: unknown) => {
        observationError = error;
        lastPassComplete = false;
      }).finally(() => {
        trackerPass = undefined;
      });
      return trackerPass;
    };
    const waitForTrackedExit = async (timeoutMs: number): Promise<boolean> => {
      const deadline = Date.now() + Math.max(0, timeoutMs);
      while (true) {
        await refreshTrackedIdentities();
        if (processExited && trackedIdentities.size === 0 && lastPassComplete && lastPassCheckpointed) return true;
        if (Date.now() >= deadline) return false;
        await sleep(Math.min(BOUNDED_DESCENDANT_POLL_MS, deadline - Date.now()));
      }
    };
    const teardownBoundedTree = async () => {
      const childPid = child.pid;
      try {
        await opts.cancellationTeardownHook?.();
        if (childPid === undefined) return;
        await refreshTrackedIdentities();
        await signalCapturedTree(childPid, [...trackedIdentities.values()], "SIGTERM");
        let quiescent = await waitForTrackedExit(escalationMs);
        if (!quiescent && Number.isFinite(escalationMs)) {
          await signalCapturedTree(childPid, [...trackedIdentities.values()], "SIGKILL");
          quiescent = await waitForTrackedExit(POST_KILL_QUIESCENCE_MS);
        }
        if (!quiescent) throw checkpointError ?? observationError ?? new Error("owned descendants did not reach verified quiescence");
      } finally {
        if (trackerTimer) clearInterval(trackerTimer);
        await trackerPass;
      }
    };

    const teardownChildTree = async () => {
      if (boundedSwarm && process.platform !== "win32") return teardownBoundedTree();
      await opts.cancellationTeardownHook?.();
      const childPid = child.pid;
      if (childPid === undefined || processExited) return;

      const finiteEscalation = Number.isFinite(escalationMs);

      if (process.platform === "win32") {
        // Preserve the documented win32 behavior: only the direct child is
        // managed; descendant enumeration/reaping remains unsupported.
        try {
          child.kill("SIGTERM");
        } catch {
          // Best-effort.
        }
        const exited = await waitForProcessTreeExit([], escalationMs, {
          isRootAlive: () => !processExited,
        });
        if (!exited && finiteEscalation) {
          try {
            child.kill("SIGKILL");
          } catch {
            // Best-effort.
          }
        }
        return;
      }

      let snapshotFailure: { error: unknown } | undefined;
      const identities = await captureDescendantIdentities(childPid, undefined, (error) => {
        snapshotFailure ??= { error };
        processCleanupUnverified = true;
      });
      await signalCapturedTree(childPid, identities, "SIGTERM");

      // The grace interval starts only after SIGTERM has reached every
      // revalidated target. Slow process enumeration never consumes the grace.
      const exited = await waitForProcessTreeExit(identities, escalationMs, {
        identityReader,
        isRootAlive: () => !processExited,
      });
      if (!exited && finiteEscalation) {
        await signalCapturedTree(childPid, identities, "SIGKILL");
        const quiescent = await waitForProcessTreeExit(
          identities,
          POST_KILL_QUIESCENCE_MS,
          {
            identityReader,
            isRootAlive: () => !processExited,
          },
        );
        if (!quiescent) {
          appendLogLine({
            event: "post_kill_quiescence_timeout",
            timeout_ms: POST_KILL_QUIESCENCE_MS,
            descendant_count: identities.length,
          });
        }
      }
      // An unreadable snapshot is not evidence of an empty descendant tree.
      // Finish the owned-root cleanup before exposing the original failure.
      if (snapshotFailure !== undefined) throw snapshotFailure.error;
    };

    const beginTeardown = () => {
      // Assign the shared promise before invoking callbacks that can abort.
      cancellationTeardown ??= Promise.resolve().then(teardownChildTree).then<TeardownOutcome, TeardownOutcome>(
        () => ({ ok: true }), (error: unknown) => ({ ok: false, error }),
      );
      void cancellationTeardown.then((outcome) => {
        if (outcome.ok) return;
        // Failure cannot strand the live owned root or wait forever for a
        // descendant that still holds its pipes. Surface uncertainty instead.
        const childPid = child.pid;
        if (childPid !== undefined && !processExited) {
          if (process.platform !== "win32") trySignalPid(-childPid, "SIGKILL");
          try { child.kill("SIGKILL"); } catch { /* Best effort. */ }
        }
        if (boundedSwarm || processCleanupUnverified) {
          // An unverified tail may still hold inherited pipes. Release our
          // handles so reporting failure does not wait on that tail.
          for (const stream of [child.stdin, child.stdout, child.stderr]) {
            try { stream.destroy(); } catch { /* Preserve the settlement error. */ }
          }
          try { child.unref(); } catch { /* Preserve the settlement error. */ }
        }
        settle("reject", new RuntimeError(
          boundedSwarm ? "CLI_PROCESS_SETTLEMENT_FAILED" : "CLI_CANCELLATION_TEARDOWN_FAILED",
          "kimi owned process teardown failed",
          boundedSwarm ? "cli-client.settlement" : "cli-client.cancellation",
        ));
      });
    };

    handleEngineMismatch = (mismatch: EngineMismatch) => {
      if (engineMismatchDetected) return;
      engineMismatchDetected = true; // Stops all further consumer output.
      const engineMismatchError = new RuntimeError(
        "CLI_ENGINE_PROVENANCE_MISMATCH",
        `Refusing kimi output: execution plan required ${plannedEngine}, but ${mismatch.reason}`,
        "cli-client.engine-provenance",
        {
          details: {
            operation_kind: opts.executionPlan.operationKind,
            intended_engine: plannedEngine,
            observed_engine: mismatch.observedEngine,
            planned_kimi_version: opts.executionPlan.kimiVersion,
            system_version: mismatch.systemVersion ?? null,
          },
        },
      );
      appendLogLine({
        event: "engine_provenance_mismatch",
        intended_engine: plannedEngine,
        observed_engine: mismatch.observedEngine,
        system_version: mismatch.systemVersion ?? null,
        reason: mismatch.reason,
      });
      beginTeardown();
      settle("reject", engineMismatchError);
    };

    const onAbort = () => {
      if (aborted) return;
      aborted = true;
      beginTeardown();
    };
    if (boundedSwarm && process.platform !== "win32" && child.pid !== undefined) {
      void refreshTrackedIdentities();
      trackerTimer = setInterval(() => { void refreshTrackedIdentities(); }, BOUNDED_DESCENDANT_POLL_MS);
      trackerTimer.unref();
    }
    opts.signal?.addEventListener("abort", onAbort, { once: true });
    // Abort may occur during any pre-spawn await, and addEventListener does not
    // replay an already-aborted signal. Re-check after attaching the listener so
    // the spawned child cannot escape cancellation teardown.
    if (opts.signal?.aborted === true) {
      onAbort();
    }

    // Attach stdout/stderr buffering, close capture, and stdin.end() BEFORE
    // awaiting opts.onSpawn so a fast child cannot emit data or close while an
    // async onSpawn (e.g., process-identity lookup) is pending. Buffer chunks
    // until onSpawn succeeds so onSpawn still completes before any onRecord or
    // settlement, and an onSpawn failure tears down without delivering output.
    let streamListenersReady = false;
    const earlyStdout: string[] = [];
    let earlyStderrTail = "";
    let earlyClose: { exitCode: number | null; signal: NodeJS.Signals | null } | undefined;
    let earlyStreamSetupError: unknown;
    let handleClose: ((exitCode: number | null, signal: NodeJS.Signals | null) => Promise<void>) | undefined;

    child.on("close", (exitCode, signal) => {
      if (streamListenersReady && handleClose) {
        void handleClose(exitCode, signal);
      } else {
        earlyClose = { exitCode, signal };
      }
    });

    // Stdin: kimi -p reads from argv, not stdin. End it immediately so the
    // child never blocks. Stream method calls on a failed-spawn child can
    // throw synchronously — capture and surface after early error handling.
    try {
      child.stdout.setEncoding("utf8");
      child.stderr.setEncoding("utf8");
      child.stdout.on("data", (chunk: string) => {
        if (streamListenersReady) {
          consumeOutcomes(parser.push(chunk));
        } else {
          earlyStdout.push(chunk);
        }
      });
      child.stderr.on("data", (chunk: string) => {
        if (streamListenersReady) {
          stderrTail = appendToTail(stderrTail, chunk, STDERR_TAIL_BYTES);
        } else {
          earlyStderrTail = appendToTail(earlyStderrTail, chunk, STDERR_TAIL_BYTES);
        }
      });
      child.stdin.on("error", () => {
        // Ignore EPIPE/ENOENT on stdin; child 'error' or 'close' reports the cause.
      });
      child.stdin.end();
    } catch (err) {
      earlyStreamSetupError = err;
    }

    if (child.pid !== undefined && opts.onSpawn) {
      try {
        await opts.onSpawn(child.pid);
        spawnRecorded = true;
      } catch (error) {
        const spawnError = new RuntimeError(
          "CLI_SPAWN_CALLBACK_FAILED",
          `Failed to record the spawned kimi process: ${formatError(error)}`,
          "cli-client.spawn",
          error instanceof Error ? { cause: error, details: errorDetails() } : { details: errorDetails() },
        );
        if (boundedSwarm) checkpointError = spawnError;
        onAbort();
        settle("reject", spawnError);
        return;
      }
    }

    const processError = (prefix: string, stage: string, err: unknown) => {
      const details = { ...errorDetails(), ...spawnErrorDetails(err) };
      return new RuntimeError("CLI_PROCESS_ERROR", `${prefix}: ${formatError(err)}`, stage, err instanceof Error ? { cause: err, details } : { details });
    };
    earlyErrorHandled = true;
    child.on("error", (err) => {
      appendLogLine({ event: "process_error", message: formatError(err) });
      settle("reject", processError("kimi subprocess error", "cli-client.process", err));
    });
    if (earlyErrors.length > 0) {
      const captured = earlyErrors[0]!;
      queueMicrotask(() => {
        appendLogLine({
          event: "process_error",
          message: formatError(captured),
          early: true,
          additional_count: earlyErrors.length - 1,
        });
        settle("reject", processError("kimi subprocess error", "cli-client.process", captured));
      });
      return;
    }
    if (earlyStreamSetupError !== undefined) {
      settle("reject", processError("kimi subprocess stream setup failed", "cli-client.streams", earlyStreamSetupError));
      return;
    }

    handleClose = async (exitCode, signal) => {
      consumeOutcomes(parser.flush());
      if (
        !engineMismatchDetected &&
        exitCode === 0 &&
        !aborted &&
        requireMarkerBeforeOutput("a clean exit")
      ) {
        return;
      }
      const sessionId = announcedSessionId;
      appendLogLine({
        event: "exit",
        exit_code: exitCode,
        signal,
        session_id: sessionId,
        malformed_count: malformed.length,
        record_count: records.length,
        aborted,
      });
      // Cap the log drain wait so a wedged disk can't block result delivery.
      // The result itself is in memory; diagnostics are best-effort.
      await raceWithTimeout(logChain, LOG_DRAIN_TIMEOUT_MS);
      settle("resolve", {
        spawnedAt,
        settledAt: 0,
        sessionId,
        goalSummary: announcedGoalSummary,
        cliError: announcedCliError,
        systemVersion: announcedSystemVersion,
        observedEngine: announcedSystemVersion !== undefined ? "native-v2" : null,
        records,
        malformed,
        stderrTail,
        exitCode: exitCode ?? -1,
        signal,
        aborted,
      });
    };

    streamListenersReady = true;
    if (earlyStderrTail.length > 0) {
      stderrTail = appendToTail(stderrTail, earlyStderrTail, STDERR_TAIL_BYTES);
      earlyStderrTail = "";
    }
    if (earlyStdout.length > 0) {
      for (const chunk of earlyStdout) {
        consumeOutcomes(parser.push(chunk));
      }
      earlyStdout.length = 0;
    }
    if (earlyClose !== undefined && !settlementStarted) {
      void handleClose(earlyClose.exitCode, earlyClose.signal);
    }
  });
}

/**
 * Helper for callers that require a session id (replay-capable commands).
 * Throws CLI_NO_SESSION_ID if the result lacks one, embedding the command
 * label and exit code in details so the failure is actionable in logs.
 *
 * Use this AT the call site rather than baking the requirement into
 * runCliPrompt — some callers (setup probes, smoke tests) are fine with
 * an undefined sessionId.
 */
/**
 * Write confinement compares Node paths with kimi-code's `pathe` paths; a
 * literal backslash in the run directory or trusted root is a separator to
 * pathe only, so the two would name different directories.
 */
export function assertWorkspaceSpellable(
  commandLabel: string,
  paths: readonly (string | undefined)[],
  stage: string,
): void {
  const slashed = backslashWorkspacePath(paths);
  if (slashed === undefined) return;
  throw new RuntimeError(
    "CLI_TRUSTED_WORKSPACE_ROOT_INVALID",
    `Refusing ${commandLabel}: write confinement cannot use ${slashed}: it contains a backslash, which kimi-code reads as a path separator. Run from a directory whose path has no backslash.`,
    stage,
    { details: { command_label: commandLabel, path: slashed } },
  );
}

export function requireSessionId(
  result: CliClientResult,
  context: { commandLabel?: string },
): string {
  if (result.sessionId !== undefined && result.sessionId.length > 0) {
    return result.sessionId;
  }
  throw new RuntimeError(
    "CLI_NO_SESSION_ID",
    "kimi subprocess completed without announcing a session id; replay and resume will be unavailable",
    "cli-client.session-id",
    {
      details: {
        command_label: context.commandLabel ?? null,
        exit_code: result.exitCode,
        signal: result.signal,
        aborted: result.aborted,
        stderr_tail_len: result.stderrTail.length,
      },
    },
  );
}

/** Settled timeout data; stream records are deliberately non-serializable.
 * Without a partial result (teardown rejection), aborted means abort was issued,
 * not that the process was observed aborting. */
export class ResponseTimeoutError extends RuntimeError {
  declare readonly partialResult: CliClientResult | undefined;

  constructor(budgetMs: number, stage: string, commandLabel?: string, partialResult?: CliClientResult, cause?: unknown) {
    super("RESPONSE_TIMEOUT", `${stage} timed out after ${budgetMs}ms.`, stage, {
      ...(cause instanceof Error ? { cause } : {}),
      details: {
        budget_ms: budgetMs,
        command_label: commandLabel ?? null,
        record_count: partialResult?.records.length ?? 0,
        partial_output_chars: partialResult?.records.reduce((count, record) =>
          count + (record.role === "assistant" && typeof record.content === "string" ? record.content.length : 0), 0) ?? 0,
        aborted: partialResult?.aborted ?? true,
        ...(partialResult ? { settled_post_abort: true } : {}),
        ...(partialResult?.hookEscapes?.length ? { hook_escapes: partialResult.hookEscapes } : {}),
      },
    });
    this.name = "ResponseTimeoutError";
    // Never serialize stream records into job error details or error envelopes.
    Object.defineProperty(this, "partialResult", { value: partialResult, enumerable: false });
  }
}

/**
 * Run `kimi -p` under a budget that also tells the subprocess to die
 * when the budget expires.
 *
 * Why this exists separately from `withTimeout`:
 *
 *   The generic `withTimeout` (runtime/kimi-timeouts.ts) only rejects
 *   the outer Promise — it has no handle on the kimi child process.
 *
 * Behavior:
 *
 *   - Owns an internal AbortController. If the caller passes
 *     `opts.signal`, both signals are linked — abort on either side
 *     aborts the internal controller.
 *   - When the budget expires, abort the internal controller, await the
 *     subprocess/tree teardown, then reject with
 *     `RuntimeError("RESPONSE_TIMEOUT", …)` matching the legacy
 *     `withTimeout` code shape.
 *   - A clean non-aborted exit-0 result wins same-tick budget expiry.
 *     Otherwise a settled result on timeout is carried as partial output.
 */
export async function runCliPromptWithBudget(
  opts: CliClientOptions,
  budgetMs: number,
  stage: string,
): Promise<CliClientResult> {
  const controller = new AbortController();
  if (opts.signal?.aborted === true) {
    controller.abort();
  }
  const onParentAbort = () => controller.abort();
  opts.signal?.addEventListener("abort", onParentAbort, { once: true });

  let timeoutFired = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  timer = setTimeout(() => {
    timeoutFired = true;
    controller.abort();
  }, budgetMs);
  timer.unref();

  const timeoutError = (partialResult?: CliClientResult, cause?: unknown) =>
    new ResponseTimeoutError(budgetMs, stage, opts.commandLabel, partialResult, cause);

  try {
    let result: CliClientResult;
    try {
      // Deliberately do not race this promise against an early timeout
      // rejection. The timer aborts it, and runCliPrompt owns the complete
      // child/descendant teardown before it can settle.
      result = await runCliPrompt({ ...opts, signal: controller.signal });
    } catch (error) {
      if (timeoutFired) throw timeoutError(undefined, error);
      throw error;
    }
    if (timeoutFired && (result.aborted || result.exitCode !== 0)) {
      // A clean, non-aborted result won the settle/timeout boundary and is success.
      // Budget aborts normally resolve with records, after owned teardown settles.
      throw timeoutError(result);
    }
    return result;
  } finally {
    if (timer !== undefined) clearTimeout(timer);
    opts.signal?.removeEventListener("abort", onParentAbort);
  }
}

interface EngineMismatch {
  readonly observedEngine: KimiEngine | null;
  readonly systemVersion: string | undefined;
  readonly reason: string;
}

/**
 * Parse a structured version FIELD (the system.version marker), not a CLI
 * banner: the whole value must be one semver token (optional leading `v`,
 * optional pre-release/build suffix) with no surrounding whitespace or extra
 * lines. Returns the normalized `raw` form, or undefined when malformed.
 */
function parseExactVersionToken(value: string): string | undefined {
  if (/\s/.test(value) || value.length === 0) return undefined;
  return parseVersionLine(value)?.raw;
}

function buildArgs(opts: CliClientOptions): string[] {
  const args: string[] = [...(opts.prefixArgs ?? [])];
  args.push("--output-format", "stream-json");
  const smokeCandidate = opts.executionPlan.certification === "test-bypass" && opts.env.KIMI_PLUGIN_CC_SMOKE === "1"
    ? opts.env.KIMI_PLUGIN_CC_SMOKE_V2_CANDIDATE
    : undefined;
  if (
    opts.resumeSessionId === undefined &&
    kimiReleaseHas(opts.executionPlan.kimiVersion ?? smokeCandidate, "local-environment")
  ) {
    args.push("--environment", "local");
    if (kimiReleaseHas(opts.executionPlan.kimiVersion ?? smokeCandidate, "strict-local-context")) args.push("--environment-cwd", opts.cwd);
  }
  if (opts.resumeSessionId !== undefined) {
    args.push("-r", opts.resumeSessionId);
  }
  if (opts.model !== undefined) {
    args.push("-m", opts.model);
  }
  if (opts.skillsDirs !== undefined) {
    for (const dir of opts.skillsDirs) {
      args.push("--skills-dir", dir);
    }
  }

  // The prompt is the value of -p in its own argv entry. Since 2.11.0 that
  // value is optional upstream, so an entry starting with "-" would be parsed
  // as options (`-C` continues a session this run never scanned).
  if (opts.prompt.startsWith("-")) {
    throw new RuntimeError(
      "CLI_PROMPT_UNBOUND",
      "Refusing to spawn: a print prompt that starts with \"-\" is not bound to -p.",
      "cli-client.pre-spawn",
    );
  }
  args.push("-p", opts.prompt);
  return args;
}

export type CliClientEnvironmentOptions = Pick<
  CliClientOptions,
  "cwd" | "env" | "executionPlan" | "thinkingEffort" | "commandLabel" | "swarmMaxConcurrency" | "trustedWorkspaceRoot" | "readScope"
>;

/**
 * Windows environment names are case-insensitive, so `kimi_code_experimental_flag`
 * reaches a child exactly like the upper-case name. Re-key every KIMI_* name to
 * upper case, so the exact-name deletes and overrides below decide it. Where
 * both spellings exist the upper-case one wins, as it does in Windows itself.
 */
export function copyChildEnvironment(source: Readonly<NodeJS.ProcessEnv>, platform: NodeJS.Platform = process.platform): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...source };
  if (platform !== "win32") return env;
  for (const key of Object.keys(env)) {
    const upper = key.toUpperCase();
    if (upper === key || !upper.startsWith("KIMI_")) continue;
    if (env[upper] === undefined) env[upper] = env[key];
    delete env[key];
  }
  return env;
}

export function buildKimiCliEnvironment(opts: CliClientEnvironmentOptions): NodeJS.ProcessEnv {
  const env = copyChildEnvironment(opts.env);
  // A previous host/job cannot opt another operation into a swarm policy or
  // choose its bound. Only this immutable execution plan grants the policy.
  delete env[SWARM_POLICY_ENV];
  delete env[SWARM_WAVE_SIZE_ENV];
  if (usesBoundedSwarmPolicy(opts.executionPlan)) {
    if (opts.commandLabel !== opts.executionPlan.operationKind ||
      !Number.isSafeInteger(opts.swarmMaxConcurrency) || (opts.swarmMaxConcurrency ?? 0) < 1) {
      throw new RuntimeError(
        "SWARM_POLICY_INVALID",
        "Bounded swarm requires its exact operation label and a positive safe-integer concurrency limit.",
        "cli-client.environment",
      );
    }
    env[SWARM_POLICY_ENV] = BOUNDED_SWARM_POLICY;
    env[SWARM_WAVE_SIZE_ENV] = String(opts.swarmMaxConcurrency);
    env.KIMI_CODE_SWARM_TIMEOUT_MS = String(SWARM_CHILD_TIMEOUT_MS);
  }
  if (opts.thinkingEffort !== undefined) env.KIMI_MODEL_THINKING_EFFORT = opts.thinkingEffort;
  // Ambient workspace trust starts project MCP stdio servers outside PreToolUse.
  delete env.KIMI_CODE_TRUST_WORKSPACE;
  // Suppress passive update checks on the `-p` path. Manually staged native
  // swaps remain an upstream exception, so the exact probe and first-line
  // version marker must still prove the spawned artifact's identity.
  env.KIMI_CODE_NO_AUTO_UPDATE = "1";
  // Keep the verified hook set for this turn. A watched reload can introduce
  // an input-rewriting hook after preflight. The next launch checks fresh config.
  if (kimiReleaseHas(opts.executionPlan.kimiVersion, "hook-config-watch")) env.KIMI_CODE_WATCH = "0";
  // Plugin-owned web lifecycles must not inherit ambient idle-session reclamation.
  env.KIMI_CODE_SESSION_IDLE_RECLAIM_MS = "0";
  // Plugin tasks run without tower and subagent fork. A per-flag env value
  // outranks [experimental] config and the master flag upstream
  // (0.42.0-2.8.0), and "0" parses as false there, so these force both off
  // for print and web. 2.8.0 removed subagent fork and ignores its variable.
  // Only the ACP session creator opts into native swarm; never inherit it on fresh turns.
  env.KIMI_CODE_SWARM = "0";
  env.KIMI_CODE_EXPERIMENTAL_TOWER = "0";
  env.KIMI_CODE_EXPERIMENTAL_SUBAGENT_FORK = "0";
  // The master flag is read only from the child's own environment, so a
  // native-v2 child simply never receives it.
  if (opts.executionPlan.intendedEngine === "native-v2") delete env.KIMI_CODE_EXPERIMENTAL_FLAG;
  // Rescue and pursue share the write label. Only the immutable execution
  // plan can grant pursue's narrow goal-metadata access; never trust ambient
  // state inherited from another plugin job.
  env.KIMI_PLUGIN_CC_OPERATION = opts.executionPlan.operationKind;
  env.KIMI_CODE_HOME = resolveKimiHome(opts.env, opts.cwd);
  if (opts.commandLabel !== undefined) {
    env.KIMI_PLUGIN_CC_CMD = opts.commandLabel;
  }
  if (opts.swarmMaxConcurrency !== undefined) {
    env.KIMI_CODE_AGENT_SWARM_MAX_CONCURRENCY = String(opts.swarmMaxConcurrency);
  }
  if (opts.trustedWorkspaceRoot !== undefined) {
    // Trusted allowlist root for write-capable PreToolUse cases. Forge-proof
    // (env on the spawned process; the model cannot alter it). See field doc.
    env.KIMI_PLUGIN_CC_WORKSPACE_ROOT = opts.trustedWorkspaceRoot;
  }
  // Test-only hook delay: never reaches a job's hook.
  delete env[HOOK_TEST_DELAY_ENV];
  // Scope comes only from this call: an ambient value must never widen it.
  delete env[READ_ROOTS_ENV];
  delete env[NETWORK_ENV];
  const scopeEnv = readScopeEnvironment(opts.readScope, opts.cwd);
  if (Object.keys(scopeEnv).length > 0) {
    if (opts.commandLabel === undefined || !READ_SCOPE_LABELS.has(opts.commandLabel)) {
      throw new RuntimeError("READ_SCOPE_INVALID", SCOPE_FLAGS_WRITE_MESSAGE, "cli-client.environment");
    }
    assertScopeSupported(opts.readScope, opts.executionPlan.certification, "READ_SCOPE_INVALID", "cli-client.environment");
    Object.assign(env, scopeEnv);
  }
  return env;
}

function appendToTail(tail: string, chunk: string, maxBytes: number): string {
  const combined = tail + chunk;
  if (combined.length <= maxBytes) return combined;
  return combined.slice(combined.length - maxBytes);
}

function truncateChars(value: string, maxChars: number): string {
  return value.length <= maxChars ? value : value.slice(0, maxChars);
}

function raceWithTimeout(promise: Promise<unknown>, timeoutMs: number): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeoutPromise = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, timeoutMs);
  });
  return Promise.race([
    promise.then(() => {}, () => {}),
    timeoutPromise,
  ]).finally(() => {
    if (timer !== undefined) clearTimeout(timer);
  });
}
