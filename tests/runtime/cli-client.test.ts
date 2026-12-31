import { describe, expect, test, spyOn } from "bun:test";
import { spawn, type ChildProcess } from "node:child_process";
import * as childProcess from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";

import { buildKimiCliEnvironment, runCliPrompt, runCliPromptWithBudget, ResponseTimeoutError, requireSessionId, copyChildEnvironment } from "../../runtime/cli-client.js";
import { assertCliResultSuccess } from "../../runtime/commands/cli-helpers.js";
import { RuntimeError } from "../../runtime/errors.js";
import { classifyManagedCommandFailure, classifySetupFailure } from "../../runtime/kimi-errors.js";
import { assertNoUnsafeExperimentalSelector, isNativeV2Certified, type KimiExecutionPlan } from "../../runtime/kimi-engine.js";
import {
  collectDescendantIdentities,
  collectDescendants,
  readProcessIdentity,
  type ProcessIdentity,
  type ProcessIdentityReader,
} from "../../runtime/process-tree.js";
import type {
  AssistantRecord,
  StreamJsonRecord,
  ToolResultRecord,
} from "../../runtime/stream-json.js";
import {
  cleanupTestPath,
  createTestPluginDataRoot,
} from "../helpers/test-env.js";

const mockKimiStreamPath = path.join(
  process.cwd(),
  "tests/helpers/mock-kimi-stream.ts",
);
const termIgnoringWriterPath = path.join(
  process.cwd(),
  "tests/helpers/term-ignoring-writer.mjs",
);
const v2MarkerThenWritePath = path.join(
  process.cwd(),
  "tests/helpers/v2-marker-then-write.ts",
);

function mockOptions(overrides: {
  cwd: string;
  records: unknown[];
  sessionId?: string;
  emitAnnounce?: boolean;
  /**
   * Which channel the mock uses to announce the session id.
   *   "stderr"      — 0.1.x style stderr line (default, existing tests)
   *   "stdout-meta" — kimi 0.2.0+ stream-json meta record on stdout
   *   "both"        — emit on both channels; exercises first-announce-wins
   */
  announceVia?: "stderr" | "stdout-meta" | "both";
  exitCode?: number;
  interleave?: boolean;
  commandLabel?: string;
  swarmMaxConcurrency?: number;
    logPath?: string;
    stderrPrefix?: string;
    stderrSuffix?: string;
    prompt?: string;
    signal?: AbortSignal;
    delayMs?: number;
    descendantIdentityCollector?: (pid: number) => Promise<ProcessIdentity[]>;
    processIdentityReader?: ProcessIdentityReader;
    cancellationTeardownHook?: () => Promise<void>;
    escalationMs?: number;
  onRecord?: (r: StreamJsonRecord) => void;
}) {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    KIMI_CODE_HOME: path.join(overrides.cwd, "kimi-home"),
    KIMI_PLUGIN_CC_SKIP_VERSION_PROBE: "1",
    KIMI_MOCK_RECORDS: JSON.stringify(overrides.records),
    KIMI_MOCK_SESSION_ID:
      overrides.sessionId ?? "26242650-d95f-4805-80d9-c947d309b2c6",
    KIMI_MOCK_EMIT_ANNOUNCE: overrides.emitAnnounce === false ? "0" : "1",
    KIMI_MOCK_ANNOUNCE_VIA: overrides.announceVia ?? "stdout-meta",
    KIMI_MOCK_EXIT_CODE: String(overrides.exitCode ?? 0),
    KIMI_MOCK_INTERLEAVE_LF: overrides.interleave ? "1" : "0",
    KIMI_MOCK_DELAY_MS: String(overrides.delayMs ?? 0),
    ...(overrides.stderrPrefix !== undefined && {
      KIMI_MOCK_STDERR_PREFIX: overrides.stderrPrefix,
    }),
    ...(overrides.stderrSuffix !== undefined && {
      KIMI_MOCK_STDERR_SUFFIX: overrides.stderrSuffix,
    }),
  };
  const prefixArgs = ["run", mockKimiStreamPath];
  const executionPlan = testExecutionPlan("bun", prefixArgs);
  return {
    cwd: overrides.cwd,
    env,
    command: "bun",
    prefixArgs,
    executionPlan,
    prompt: overrides.prompt ?? "test prompt",
    commandLabel: overrides.commandLabel,
    swarmMaxConcurrency: overrides.swarmMaxConcurrency,
    logPath: overrides.logPath,
    resumeSessionId: undefined as string | undefined,
    signal: overrides.signal,
    descendantIdentityCollector: overrides.descendantIdentityCollector,
    processIdentityReader: overrides.processIdentityReader,
    cancellationTeardownHook: overrides.cancellationTeardownHook,
    escalationMs: overrides.escalationMs,
    onRecord: overrides.onRecord,
  };
}

function testExecutionPlan(
  command: string,
  prefixArgs: readonly string[] = [],
): KimiExecutionPlan {
  return {
    schemaVersion: 1,
    operationKind: "review",
    intendedEngine: "native-v2",
    command,
    prefixArgs: [...prefixArgs],
    kimiVersion: null,
    certification: "test-bypass",
    resumedFromJobId: null,
    safetyProfile: null,
  };
}

function sleepMs(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isErrnoException(err: unknown, code: string): boolean {
  return typeof err === "object" && err !== null && "code" in err && err.code === code;
}

function expectPidMissing(pid: number): void {
  try {
    process.kill(pid, 0);
  } catch (err) {
    expect(isErrnoException(err, "ESRCH")).toBe(true);
    return;
  }
  throw new Error(`pid ${pid} is still alive`);
}

async function waitForPidFile(pidFile: string, timeoutMs: number): Promise<number> {
  const deadline = Date.now() + timeoutMs;
  let lastError: unknown;
  while (Date.now() < deadline) {
    try {
      const text = await readFile(pidFile, "utf8");
      const match = text.match(/GRANDCHILD_PID=(\d+)/);
      if (match !== null) return Number.parseInt(match[1]!, 10);
    } catch (err) {
      lastError = err;
    }
    await sleepMs(25);
  }
  throw new Error(`grandchild pid file not readable after ${timeoutMs}ms: ${String(lastError)}`);
}

async function waitForReadableFile(filePath: string, timeoutMs: number): Promise<string> {
  const deadline = Date.now() + timeoutMs;
  let lastError: unknown;
  while (Date.now() < deadline) {
    try {
      return await readFile(filePath, "utf8");
    } catch (err) {
      lastError = err;
    }
    await sleepMs(10);
  }
  throw new Error(`file not readable after ${timeoutMs}ms: ${filePath}: ${String(lastError)}`);
}

async function requiredProcessIdentity(pid: number): Promise<ProcessIdentity> {
  const identity = await readProcessIdentity(pid);
  if (identity === undefined) throw new Error(`process identity unavailable for pid ${pid}`);
  return identity;
}

function killPidAndGroup(pid: number): void {
  if (process.platform !== "win32") {
    try {
      process.kill(-pid, "SIGKILL");
    } catch {
      // Already gone or not a process-group leader.
    }
  }
  try {
    process.kill(pid, "SIGKILL");
  } catch {
    // Already gone.
  }
}

async function stopDetachedTestProcess(child: ChildProcess | undefined): Promise<void> {
  if (child?.pid === undefined) return;
  const exited =
    child.exitCode !== null || child.signalCode !== null
      ? Promise.resolve()
      : new Promise<void>((resolve) => child.once("exit", () => resolve()));
  killPidAndGroup(child.pid);
  await Promise.race([exited, sleepMs(1_000)]);
}

describe("runCliPrompt", () => {
  test("captures assistant + tool records and parses the session id from stdout meta", async () => {
    const root = await createTestPluginDataRoot("cli-client-basic");
    try {
      const records = [
        {
          role: "assistant",
          content: "Looking at the file",
          tool_calls: [
            {
              type: "function",
              id: "call_1",
              function: {
                name: "Read",
                arguments: '{"file_path":"/x"}',
              },
            },
          ],
        },
        { role: "tool", tool_call_id: "call_1", content: "file contents" },
        { role: "assistant", content: "Here's the answer." },
      ];
      const result = await runCliPrompt(
        mockOptions({ cwd: root, records }),
      );
      expect(result.exitCode).toBe(0);
      expect(result.sessionId).toBe("26242650-d95f-4805-80d9-c947d309b2c6");
      expect(result.records).toHaveLength(3);
      expect(result.malformed).toEqual([]);
      const first = result.records[0] as AssistantRecord;
      expect(first.role).toBe("assistant");
      expect(first.tool_calls?.[0]?.function.name).toBe("Read");
      const tool = result.records[1] as ToolResultRecord;
      expect(tool.content).toBe("file contents");
    } finally {
      await cleanupTestPath(root);
    }
  });

  test("refuses an attached session selector in the launch prefix before spawn", async () => {
    const root = await createTestPluginDataRoot("cli-client-attached-session");
    const spawnSpy = spyOn(childProcess, "spawn");
    try {
      const opts = mockOptions({ cwd: root, records: [] });
      const prefixArgs = [...opts.prefixArgs, "-Sother_session"];
      await expect(runCliPrompt({
        ...opts, prefixArgs, resumeSessionId: "checked_session",
        executionPlan: testExecutionPlan(opts.command, prefixArgs),
      })).rejects.toMatchObject({
        code: "INVALID_ENV", details: { reserved_flag: "-S" },
      });
      expect(spawnSpy).not.toHaveBeenCalled();
    } finally {
      spawnSpy.mockRestore();
      await cleanupTestPath(root);
    }
  });

  test("refuses a prompt that kimi would parse as options, before spawning", async () => {
    const root = await createTestPluginDataRoot("cli-client-dash-prompt");
    const spawnSpy = spyOn(childProcess, "spawn");
    try {
      for (const prompt of ["-C", "-Cp continue the work", "--file=/etc/hosts", "- a bullet"]) {
        await expect(runCliPrompt(mockOptions({ cwd: root, records: [], prompt }))).rejects.toMatchObject({
          code: "CLI_PROMPT_UNBOUND", stage: "cli-client.pre-spawn",
        });
      }
      expect(spawnSpy).not.toHaveBeenCalled();
    } finally {
      spawnSpy.mockRestore();
      await cleanupTestPath(root);
    }
  });

  test.each(["2.8.0", "2.8.1"])("pins the local environment on exact %s candidate and currently certified production spawns", async (version) => {
    const root = await createTestPluginDataRoot("cli-client-local-environment");
    const originalSpawn = childProcess.spawn;
    let capturedArgs: string[] | undefined;
    const spawnSpy = spyOn(childProcess, "spawn").mockImplementation(((...args: Parameters<typeof spawn>) => {
      capturedArgs = [...(args[1] ?? [])];
      return originalSpawn(...args);
    }) as typeof spawn);
    try {
      const options = mockOptions({
        cwd: root,
        records: [{ role: "meta", type: "system.version", version }],
      });
      options.executionPlan = {
        ...options.executionPlan,
        intendedEngine: "native-v2",
        kimiVersion: null,
        certification: "test-bypass",
        safetyProfile: "native-v2-no-plan/1",
      };
      options.env.KIMI_PLUGIN_CC_SKIP_VERSION_PROBE = "1";
      options.env.KIMI_PLUGIN_CC_SMOKE = "1";
      options.env.KIMI_PLUGIN_CC_SMOKE_V2_CANDIDATE = version;
      await runCliPrompt(options);
      expect(capturedArgs).toEqual([
        "run", mockKimiStreamPath,
        "--output-format", "stream-json",
        "--environment", "local",
        "-p", "test prompt",
      ]);

      options.executionPlan = {
        ...options.executionPlan,
        certification: "certified",
        kimiVersion: version,
      };
      delete options.env.KIMI_PLUGIN_CC_SMOKE;
      delete options.env.KIMI_PLUGIN_CC_SMOKE_V2_CANDIDATE;
      if (!isNativeV2Certified("review", version)) {
        const spawnCount = spawnSpy.mock.calls.length;
        await expect(runCliPrompt(options)).rejects.toMatchObject({ code: "KIMI_CAPABILITY_NOT_CERTIFIED" });
        expect(spawnSpy).toHaveBeenCalledTimes(spawnCount);
        return;
      }
      await runCliPrompt(options);
      expect(capturedArgs).toEqual([
        "run", mockKimiStreamPath,
        "--output-format", "stream-json",
        "--environment", "local",
        "-p", "test prompt",
      ]);
    } finally {
      spawnSpy.mockRestore();
      await cleanupTestPath(root);
    }
  });

  test("does not select the local flag on resume or non-borrowing candidate versions", async () => {
    const root = await createTestPluginDataRoot("cli-client-local-environment-resume");
    const originalSpawn = childProcess.spawn;
    let capturedArgs: string[] | undefined;
    const spawnSpy = spyOn(childProcess, "spawn").mockImplementation(((...args: Parameters<typeof spawn>) => {
      capturedArgs = [...(args[1] ?? [])];
      return originalSpawn(...args);
    }) as typeof spawn);
    try {
      const options = mockOptions({
        cwd: root,
        records: [{ role: "meta", type: "system.version", version: "2.8.0" }],
      });
      options.executionPlan = {
        ...options.executionPlan,
        intendedEngine: "native-v2",
        kimiVersion: null,
        certification: "test-bypass",
        safetyProfile: "native-v2-no-plan/1",
      };
      options.env.KIMI_PLUGIN_CC_SKIP_VERSION_PROBE = "1";
      options.env.KIMI_PLUGIN_CC_SMOKE = "1";
      const home = path.join(root, "kimi-home");
      options.env.KIMI_CODE_HOME = home;
      const sessionId = "26242650-d95f-4805-80d9-c947d309b2c6";
      const agentDir = path.join(home, "sessions", "wd_test", sessionId, "agents", "main");
      await mkdir(agentDir, { recursive: true });
      await writeFile(path.join(agentDir, "wire.jsonl"), `${JSON.stringify({ type: "environment.set_binding", environmentId: "local", cwd: root })}\n`);
      await writeFile(path.join(agentDir, "..", "..", "state.json"), JSON.stringify({ id: sessionId, cwd: root, environmentCwd: root }));
      options.resumeSessionId = sessionId;
      for (const candidate of ["2.8.0", "2.8.1", "2.9.0", "2.9.1", "2.10.0", "2.10.1", "2.10.2", "2.11.0", "2.11.1", "2.12.0"]) {
        options.env.KIMI_PLUGIN_CC_SMOKE_V2_CANDIDATE = candidate;
        await runCliPrompt(options);
        expect(capturedArgs).toEqual([
          "run", mockKimiStreamPath,
          "--output-format", "stream-json",
          "-r", sessionId,
          "-p", "test prompt",
        ]);
      }

      options.resumeSessionId = undefined;
      for (const candidate of ["2.7.3", "2.8.0-rc.1", "3.0.0"]) {
        options.env.KIMI_PLUGIN_CC_SMOKE_V2_CANDIDATE = candidate;
        await runCliPrompt(options);
        expect(capturedArgs).toEqual([
          "run", mockKimiStreamPath,
          "--output-format", "stream-json",
          "-p", "test prompt",
        ]);
      }
      // An unlisted plain 2.x >= 2.8.0 borrows the fresh-print argv of the row below it (G1).
      for (const candidate of ["2.8.2", "2.9.0", "2.9.2", "2.10.3"]) {
        options.env.KIMI_PLUGIN_CC_SMOKE_V2_CANDIDATE = candidate;
        await runCliPrompt(options);
        expect(capturedArgs).toEqual([
          "run", mockKimiStreamPath,
          "--output-format", "stream-json",
          "--environment", "local",
          ...(candidate !== "2.8.2" ? ["--environment-cwd", root] : []),
          "-p", "test prompt",
        ]);
      }
    } finally {
      spawnSpy.mockRestore();
      await cleanupTestPath(root);
    }
  });

  test("captures the session id from a kimi 0.2.0 stdout meta record (no stderr announce)", async () => {
    // kimi 0.2.0 (PR #47) moved the resume hint from stderr to a
    // stream-json meta record on stdout, with token shape `session_<uuid>`.
    // The cli-client must consume the meta record and NOT include it in
    // the consumer-facing records[] surface (the meta record is wrapper
    // plumbing, not assistant prose).
    const root = await createTestPluginDataRoot("cli-client-meta-only");
    try {
      const sessionId = "session_233450b2-f558-499b-b133-bd4d5650d583";
      const result = await runCliPrompt(
        mockOptions({
          cwd: root,
          records: [{ role: "assistant", content: "Two plus two is four." }],
          sessionId,
          announceVia: "stdout-meta",
        }),
      );
      expect(result.exitCode).toBe(0);
      expect(result.sessionId).toBe(sessionId);
      // Meta record filtered from consumer-facing records[]:
      expect(result.records).toHaveLength(1);
      expect((result.records[0] as AssistantRecord).content).toBe(
        "Two plus two is four.",
      );
      expect(result.malformed).toEqual([]);
    } finally {
      await cleanupTestPath(root);
    }
  });

  test("first-announce-wins when both stdout meta and stderr line are emitted", async () => {
    // Mixed-version environments or paranoid kimi-code releases might
    // emit both. The order in our mock is meta-first; the cli-client
    // should pin to whichever arrives first via the data handler — meta
    // on stdout typically beats the stderr line.
    const root = await createTestPluginDataRoot("cli-client-meta-both");
    try {
      const sessionId = "session_aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
      const result = await runCliPrompt(
        mockOptions({
          cwd: root,
          records: [{ role: "assistant", content: "Hi." }],
          sessionId,
          announceVia: "both",
        }),
      );
      expect(result.sessionId).toBe(sessionId);
    } finally {
      await cleanupTestPath(root);
    }
  });

  test("keeps the stdout-pinned session id when a later stderr line announces a different one", async () => {
    // Regression for a last-announce-wins bug: once announceVia="stdout-meta"
    // pins a session id from the stream-json meta record, a SECOND, DIFFERENT
    // stderr line matching "To resume this session: ..." (e.g. a mixed-version
    // double-emit, or a nested `kimi -r` leaking into shared stderr) must NOT
    // overwrite it. First-announce-wins has to hold across BOTH channels, not
    // just within stdout.
    const root = await createTestPluginDataRoot("cli-client-meta-then-stderr-diff");
    try {
      const pinnedSessionId = "session_11111111-1111-1111-1111-111111111111";
      const laterStderrSessionId = "22222222-2222-2222-2222-222222222222";
      const result = await runCliPrompt(
        mockOptions({
          cwd: root,
          records: [{ role: "assistant", content: "Hi." }],
          sessionId: pinnedSessionId,
          announceVia: "stdout-meta",
          stderrSuffix: `To resume this session: kimi -r ${laterStderrSessionId}`,
        }),
      );
      expect(result.sessionId).toBe(pinnedSessionId);
    } finally {
      await cleanupTestPath(root);
    }
  });

  test("invokes onRecord for assistant/tool records but NOT for the meta record", async () => {
    // The meta record is wrapper plumbing — callers wiring up record
    // streaming (e.g., for live UI updates) should never see it.
    const root = await createTestPluginDataRoot("cli-client-meta-onrecord");
    try {
      const seen: StreamJsonRecord[] = [];
      await runCliPrompt(
        mockOptions({
          cwd: root,
          records: [
            { role: "assistant", content: "before" },
            { role: "assistant", content: "after" },
          ],
          announceVia: "stdout-meta",
          onRecord: (r) => seen.push(r),
        }),
      );
      expect(seen).toHaveLength(2);
      for (const r of seen) {
        expect(r.role).toBe("assistant");
      }
    } finally {
      await cleanupTestPath(root);
    }
  });

  test("filters the kimi 0.23.5 retry meta record without malformed diagnostics or resume-hint drift", async () => {
    const root = await createTestPluginDataRoot("cli-client-retrying-meta");
    try {
      const seen: StreamJsonRecord[] = [];
      const sessionId = "session_12345678-1234-1234-1234-123456789abc";
      const result = await runCliPrompt(
        mockOptions({
          cwd: root,
          records: [
            {
              // Exact PromptJsonRetryMetaMessage fixture from upstream's
              // @moonshot-ai/kimi-code@0.23.5 run-prompt test.
              role: "meta",
              type: "turn.step.retrying",
              failed_attempt: 1,
              next_attempt: 2,
              max_attempts: 3,
              delay_ms: 300,
              error_name: "APIProviderRateLimitError",
              error_message: "llmproxy/openai/responses/resp_abc.json status_code=429",
              status_code: 429,
            },
            { role: "assistant", content: "final answer" },
          ],
          sessionId,
          announceVia: "stdout-meta",
          onRecord: (record) => seen.push(record),
        }),
      );
      expect(result.malformed).toEqual([]);
      expect(result.records).toEqual([{ role: "assistant", content: "final answer" }]);
      expect(seen).toEqual([{ role: "assistant", content: "final answer" }]);
      expect(result.sessionId).toBe(sessionId);
    } finally {
      await cleanupTestPath(root);
    }
  });

  test("captures a goal.summary out-of-band: sets result.goalSummary, keeps it out of records[] and onRecord, still captures the session id", async () => {
    // Goal mode (kimi-code 0.8.0+) emits a role-less {type:"goal.summary"} line
    // before the resume hint. cli-client must surface it on result.goalSummary,
    // filter it from records[]/onRecord (out-of-band, like the meta record), and
    // still capture the session id from the following resume hint.
    const root = await createTestPluginDataRoot("cli-client-goal-summary");
    try {
      const seen: StreamJsonRecord[] = [];
      const sessionId = "session_99999999-8888-7777-6666-555555555555";
      const result = await runCliPrompt(
        mockOptions({
          cwd: root,
          records: [
            { role: "assistant", content: "working on the goal" },
            {
              type: "goal.summary",
              goalId: "goal_42",
              status: "complete",
              reason: null,
              turnsUsed: 3,
              tokensUsed: 850,
              wallClockMs: 41000,
            },
          ],
          sessionId,
          announceVia: "stdout-meta",
          onRecord: (r) => seen.push(r),
        }),
      );
      expect(result.goalSummary).toEqual({
        type: "goal.summary",
        goalId: "goal_42",
        status: "complete",
        reason: null,
        turnsUsed: 3,
        tokensUsed: 850,
        wallClockMs: 41000,
      });
      // Filtered from the consumer-facing record surfaces.
      expect(result.records).toHaveLength(1);
      expect(result.records[0]!.role).toBe("assistant");
      expect(seen).toHaveLength(1);
      // Session id (from the resume hint emitted after the goal.summary) still captured.
      expect(result.sessionId).toBe(sessionId);
    } finally {
      await cleanupTestPath(root);
    }
  });

  test("H3: an unknown-role record is tolerated out-of-band — kept out of records[]/onRecord, not malformed, assistant still captured", async () => {
    // A future kimi-code role we don't model. cli-client must not crash, must
    // keep it out of the consumer-facing record surfaces, and must NOT count it
    // as malformed (it's forward-compat, not a broken line).
    const root = await createTestPluginDataRoot("cli-client-unknown-role");
    try {
      const seen: StreamJsonRecord[] = [];
      const result = await runCliPrompt(
        mockOptions({
          cwd: root,
          records: [
            { role: "assistant", content: "hello" },
            { role: "future_role", content: "from a newer kimi-code" },
          ],
          announceVia: "stdout-meta",
          onRecord: (r) => seen.push(r),
        }),
      );
      // Unknown-role record filtered from records[] and onRecord.
      expect(result.records).toHaveLength(1);
      expect(result.records[0]!.role).toBe("assistant");
      expect(seen).toHaveLength(1);
      expect(seen[0]!.role).toBe("assistant");
      // It is NOT routed to the malformed channel (forward-compat, not broken).
      expect(result.malformed).toHaveLength(0);
    } finally {
      await cleanupTestPath(root);
    }
  });

  test("survives chunk-boundary splits in stream-json output", async () => {
    const root = await createTestPluginDataRoot("cli-client-chunks");
    try {
      const records = [
        { role: "assistant", content: "chunk one" },
        { role: "assistant", content: "chunk two" },
      ];
      const result = await runCliPrompt(
        mockOptions({ cwd: root, records, interleave: true }),
      );
      expect(result.exitCode).toBe(0);
      expect(result.records).toHaveLength(2);
      expect((result.records[0] as AssistantRecord).content).toBe("chunk one");
      expect((result.records[1] as AssistantRecord).content).toBe("chunk two");
    } finally {
      await cleanupTestPath(root);
    }
  });

  test("returns undefined sessionId when the kimi process exits before announce", async () => {
    const root = await createTestPluginDataRoot("cli-client-no-announce");
    try {
      const result = await runCliPrompt(
        mockOptions({
          cwd: root,
          records: [{ role: "assistant", content: "partial" }],
          emitAnnounce: false,
          exitCode: 1,
        }),
      );
      expect(result.exitCode).toBe(1);
      expect(result.sessionId).toBeUndefined();
      expect(result.records).toHaveLength(1);
    } finally {
      await cleanupTestPath(root);
    }
  });

  test("propagates KIMI_PLUGIN_CC_CMD label to the subprocess env", async () => {
    const root = await createTestPluginDataRoot("cli-client-label");
    try {
      // The mock doesn't read this var, but it shouldn't error from the
      // overlay. We assert behavior indirectly: the run completes cleanly and
      // the spawn block in the diagnostics log captured the label.
      const logPath = path.join(root, "diag.jsonl");
      const result = await runCliPrompt(
        mockOptions({
          cwd: root,
          records: [{ role: "assistant", content: "ok" }],
          commandLabel: "review",
          logPath,
        }),
      );
      expect(result.exitCode).toBe(0);
      const log = await readFile(logPath, "utf8");
      const spawnLine = log
        .split("\n")
        .filter((l) => l.length > 0)
        .map((l) => JSON.parse(l) as Record<string, unknown>)
        .find((entry) => entry["event"] === "spawn");
      expect(spawnLine).toBeDefined();
      expect(spawnLine!["command_label"]).toBe("review");
    } finally {
      await cleanupTestPath(root);
    }
  });

  test.each(["pursue", "rescue", "review", "swarm"] as const)(
    "exports immutable operation %s over ambient provenance in fresh and resumed children",
    async (operationKind) => {
      const root = await createTestPluginDataRoot("cli-client-operation");
      try {
        const opts = mockOptions({ cwd: root, records: [], commandLabel: operationKind === "pursue" ? "rescue" : operationKind });
        opts.executionPlan = { ...opts.executionPlan, operationKind };
        opts.env.KIMI_PLUGIN_CC_OPERATION = operationKind === "pursue" ? "review" : "pursue";
        opts.env.KIMI_MOCK_ECHO_ENV = "KIMI_PLUGIN_CC_OPERATION";
        const resumeDir = path.join(opts.env.KIMI_CODE_HOME!, "sessions", "wd_test", "session_existing_operation", "agents", "main");
        await mkdir(resumeDir, { recursive: true });
        await writeFile(
          path.join(resumeDir, "wire.jsonl"),
          `${JSON.stringify({ type: "environment.set_binding", environmentId: "local", cwd: root })}\n`,
        );
        for (const resumeSessionId of [undefined, "session_existing_operation"]) {
          const result = await runCliPrompt({ ...opts, resumeSessionId, trustedWorkspaceRoot: root });
          expect(result.exitCode).toBe(0);
          expect(result.records).toContainEqual({ role: "assistant", content: `KIMI_PLUGIN_CC_OPERATION=${operationKind}` });
        }
      } finally {
        await cleanupTestPath(root);
      }
    },
  );

  test("exports swarmMaxConcurrency as KIMI_CODE_AGENT_SWARM_MAX_CONCURRENCY to the child", async () => {
    const root = await createTestPluginDataRoot("cli-client-swarm-concurrency");
    try {
      const logPath = path.join(root, "diag.jsonl");
      const opts = mockOptions({
        cwd: root,
        records: [],
        commandLabel: "swarm",
        swarmMaxConcurrency: 3,
        logPath,
      });
      // Ask the child to echo the env var so we prove buildKimiCliEnvironment set it on the
      // spawn, not merely that the option threaded into the diagnostics log.
      opts.env.KIMI_MOCK_ECHO_ENV = "KIMI_CODE_AGENT_SWARM_MAX_CONCURRENCY";
      const result = await runCliPrompt(opts);
      expect(result.exitCode).toBe(0);

      const echoed = result.records.find(
        (r) => r.role === "assistant" && typeof r.content === "string",
      );
      expect(echoed).toBeDefined();
      expect((echoed as { content: string }).content).toBe(
        "KIMI_CODE_AGENT_SWARM_MAX_CONCURRENCY=3",
      );

      const spawnLine = (await readFile(logPath, "utf8"))
        .split("\n")
        .filter((l) => l.length > 0)
        .map((l) => JSON.parse(l) as Record<string, unknown>)
        .find((entry) => entry["event"] === "spawn");
      expect(spawnLine!["swarm_max_concurrency"]).toBe(3);
    } finally {
      await cleanupTestPath(root);
    }
  });

  test("canonicalizes relative KIMI_CODE_HOME against the spawned cwd", async () => {
    const root = await createTestPluginDataRoot("cli-kimi-home-relative");
    try {
      const result = await runCliPrompt({
        cwd: root,
        env: {
          ...process.env,
          KIMI_CODE_HOME: "relative-kimi-home",
          KIMI_PLUGIN_CC_SKIP_VERSION_PROBE: "1",
          KIMI_MOCK_RECORDS: "[]",
          KIMI_MOCK_ECHO_ENV: "KIMI_CODE_HOME",
          KIMI_MOCK_EMIT_ANNOUNCE: "1",
          KIMI_MOCK_ANNOUNCE_VIA: "stdout-meta",
          KIMI_MOCK_EXIT_CODE: "0",
        },
        command: "bun",
        prefixArgs: ["run", mockKimiStreamPath],
        executionPlan: testExecutionPlan("bun", ["run", mockKimiStreamPath]),
        prompt: "test prompt",
      });

      expect(result.records).toContainEqual({
        role: "assistant",
        content: `KIMI_CODE_HOME=${path.join(root, "relative-kimi-home")}`,
      });
    } finally {
      await cleanupTestPath(root);
    }
  });

  test("leaves KIMI_CODE_AGENT_SWARM_MAX_CONCURRENCY unset when swarmMaxConcurrency is omitted", async () => {
    const root = await createTestPluginDataRoot("cli-client-no-swarm-concurrency");
    try {
      const logPath = path.join(root, "diag.jsonl");
      const opts = mockOptions({
        cwd: root,
        records: [],
        commandLabel: "review",
        logPath,
      });
      // The parent env must not already carry it, or the "unset" claim is moot.
      delete opts.env.KIMI_CODE_AGENT_SWARM_MAX_CONCURRENCY;
      opts.env.KIMI_MOCK_ECHO_ENV = "KIMI_CODE_AGENT_SWARM_MAX_CONCURRENCY";
      const result = await runCliPrompt(opts);
      expect(result.exitCode).toBe(0);

      const echoed = result.records.find(
        (r) => r.role === "assistant" && typeof r.content === "string",
      );
      expect((echoed as { content: string }).content).toBe(
        "KIMI_CODE_AGENT_SWARM_MAX_CONCURRENCY=UNSET",
      );

      const spawnLine = (await readFile(logPath, "utf8"))
        .split("\n")
        .filter((l) => l.length > 0)
        .map((l) => JSON.parse(l) as Record<string, unknown>)
        .find((entry) => entry["event"] === "spawn");
      expect(spawnLine!["swarm_max_concurrency"]).toBeNull();
    } finally {
      await cleanupTestPath(root);
    }
  });

  test("writes one JSONL line per record to logPath", async () => {
    const root = await createTestPluginDataRoot("cli-client-log");
    try {
      const logPath = path.join(root, "logs", "trace.jsonl");
      const records = [
        { role: "assistant", content: "hi" },
        { role: "tool", tool_call_id: "c", content: "out" },
      ];
      const result = await runCliPrompt(
        mockOptions({ cwd: root, records, logPath }),
      );
      expect(result.exitCode).toBe(0);
      const log = await readFile(logPath, "utf8");
      const events = log
        .split("\n")
        .filter((l) => l.length > 0)
        .map((l) => JSON.parse(l) as Record<string, unknown>);
      // Events: spawn, record x2, session_announce, exit (order intentional)
      const kinds = events.map((e) => e["event"]);
      expect(kinds).toEqual(["spawn", "record", "record", "session_announce", "exit"]);
      const exit = events[events.length - 1]!;
      expect(exit["exit_code"]).toBe(0);
      expect(exit["session_id"]).toBe("26242650-d95f-4805-80d9-c947d309b2c6");
      expect(exit["record_count"]).toBe(2);
      expect(exit["malformed_count"]).toBe(0);
    } finally {
      await cleanupTestPath(root);
    }
  });

  test("captures malformed lines without crashing", async () => {
    const root = await createTestPluginDataRoot("cli-client-malformed");
    try {
      // KIMI_MOCK_RECORDS is JSON-parsed, so we can't inject a syntactically
      // malformed line through it. Use a record the PARSER rejects as malformed:
      // a role-less object that isn't a recognized role-less type (goal.summary).
      // NB: since H3, an unknown *string* role is forward-compat (unknownRecord),
      // NOT malformed — so the malformed proxy must be the role-less shape.
      const records = [
        { content: "no role here — malformed" },
        { role: "assistant", content: "still here" },
      ];
      const result = await runCliPrompt(
        mockOptions({ cwd: root, records }),
      );
      expect(result.exitCode).toBe(0);
      expect(result.malformed).toHaveLength(1);
      expect(result.malformed[0]!.reason).toContain("unknown role");
      expect(result.records).toHaveLength(1);
    } finally {
      await cleanupTestPath(root);
    }
  });

  test("respects AbortSignal by sending SIGTERM to a live subprocess", async () => {
    const root = await createTestPluginDataRoot("cli-client-abort");
    try {
      // Force the mock to sleep so abort fires while kimi is still alive.
      // Without the delay this test is tautological — the mock finishes
      // before the abort can land.
      const controller = new AbortController();
      setTimeout(() => controller.abort(), 20);
      const result = await runCliPrompt(
        mockOptions({
          cwd: root,
          records: [{ role: "assistant", content: "fast" }],
          delayMs: 2000,
          signal: controller.signal,
        }),
      );
      expect(result.aborted).toBe(true);
      expect(result.signal).toBe("SIGTERM");
      // The mock got far enough to emit its records before the sleep, so we
      // can still see them in the buffer. The session announce comes AFTER
      // the sleep, so sessionId should be undefined.
      expect(result.sessionId).toBeUndefined();
    } finally {
      await cleanupTestPath(root);
    }
  });

  test("does not settle while abort teardown is still collecting descendants", async () => {
    const root = await createTestPluginDataRoot("cli-client-abort-collector-gate");
    let releaseCollector = () => {};
    let runPromise: Promise<Awaited<ReturnType<typeof runCliPrompt>>> | undefined;
    try {
      const controller = new AbortController();
      let markCollectorStarted!: () => void;
      const collectorStarted = new Promise<void>((resolve) => {
        markCollectorStarted = resolve;
      });
      const collectorGate = new Promise<void>((resolve) => {
        releaseCollector = resolve;
      });

      runPromise = runCliPrompt(
        mockOptions({
          cwd: root,
          records: [{ role: "assistant", content: "abort now" }],
          signal: controller.signal,
          onRecord: () => controller.abort(),
          descendantIdentityCollector: async () => {
            markCollectorStarted();
            await collectorGate;
            return [];
          },
          escalationMs: 25,
        }),
      );
      let settled = false;
      void runPromise.then(
        () => {
          settled = true;
        },
        () => {
          settled = true;
        },
      );

      await collectorStarted;
      // The mock exits immediately after its record. Old behavior resolved on
      // close while the async collector was still blocked here.
      await sleepMs(100);
      expect(settled).toBe(false);

      const releasedAt = Date.now();
      releaseCollector();
      const result = await runPromise;
      expect(result.aborted).toBe(true);
      expect(result.settledAt).toBeGreaterThanOrEqual(releasedAt);
      expect(result.spawnedAt).toBeLessThanOrEqual(releasedAt);
    } finally {
      releaseCollector();
      await runPromise?.catch(() => undefined);
      await cleanupTestPath(root);
    }
  });

  test("rejects promptly if cancellation teardown unexpectedly rejects", async () => {
    const root = await createTestPluginDataRoot("cli-client-teardown-rejection");
    try {
      const controller = new AbortController();
      const startedAt = Date.now();
      await expect(
        runCliPrompt(
          mockOptions({
            cwd: root,
            records: [{ role: "assistant", content: "abort now" }],
            delayMs: 5_000,
            signal: controller.signal,
            onRecord: () => controller.abort(),
            cancellationTeardownHook: async () => {
              throw new Error("forced teardown rejection");
            },
          }),
        ),
      ).rejects.toMatchObject({
        code: "CLI_CANCELLATION_TEARDOWN_FAILED",
        stage: "cli-client.cancellation",
      });
      expect(Date.now() - startedAt).toBeLessThan(1_000);
    } finally {
      await cleanupTestPath(root);
    }
  });

  test("aborts the child if abort fires during the pre-spawn mkdir window (Codex H1 race)", async () => {
    // Audit finding (report 28 Codex H1): `await mkdir` is a yield
    // point between the pre-spawn aborted check and the
    // addEventListener call. If abort fires during the mkdir await,
    // the signal is already in an aborted state by the time
    // addEventListener runs — but addEventListener doesn't re-fire
    // for already-aborted signals. Without the post-attach
    // `if (signal.aborted) onAbort()` recovery, the child is orphaned.
    //
    // We reproduce the race by passing a logPath that forces mkdir
    // and aborting on the next microtask after spawn launches.
    const root = await createTestPluginDataRoot("cli-client-mkdir-abort-race");
    try {
      const controller = new AbortController();
      // Abort on the immediately-next microtask. By the time the cli-client
      // adds its abort listener (after mkdir resolves), the signal will
      // already be in aborted state.
      Promise.resolve().then(() => {
        controller.abort();
      });
      const result = await runCliPrompt(
        mockOptions({
          cwd: root,
          records: [{ role: "assistant", content: "should be killed" }],
          delayMs: 5_000,
          signal: controller.signal,
          logPath: path.join(root, "nested", "deeper", "log.jsonl"),
        }),
      );
      // The recovery path called onAbort() → SIGTERM was sent → result.aborted=true.
      expect(result.aborted).toBe(true);
    } finally {
      await cleanupTestPath(root);
    }
  });

  test("rejects with CLI_ABORTED when the signal is already aborted at entry", async () => {
    const root = await createTestPluginDataRoot("cli-client-pre-aborted");
    try {
      const controller = new AbortController();
      controller.abort();
      await expect(
        runCliPrompt(
          mockOptions({
            cwd: root,
            records: [{ role: "assistant", content: "should not run" }],
            signal: controller.signal,
          }),
        ),
      ).rejects.toMatchObject({ code: "CLI_ABORTED" });
    } finally {
      await cleanupTestPath(root);
    }
  });

  test("refuses explicit legacy-v1 execution plans before spawning kimi", async () => {
    const root = await createTestPluginDataRoot("cli-client-legacy-v1-refused");
    try {
      const opts = mockOptions({ cwd: root, records: [] });
      opts.env.KIMI_PLUGIN_CC_SKIP_HOOK_CHECK = "1";
      await expect(
        runCliPrompt({
          ...opts,
          executionPlan: {
            ...opts.executionPlan,
            intendedEngine: "legacy-v1",
            kimiVersion: "0.39.0",
            certification: "certified",
          },
        }),
      ).rejects.toMatchObject({
        code: "KIMI_EXECUTION_PLAN_INVALID",
      });
    } finally {
      await cleanupTestPath(root);
    }
  });

  test("kills a certified native-v2 child on a mismatched pre-tool marker before any post-marker write", async () => {
    const root = await createTestPluginDataRoot("cli-engine-marker-mismatch");
    const sentinel = path.join(root, "post-marker-write.txt");
    let recordCount = 0;
    try {
      await expect(
        runCliPrompt({
          cwd: root,
          env: {
            ...process.env,
            KIMI_CODE_HOME: path.join(root, "kimi-home"),
            KIMI_MOCK_POST_MARKER_WRITE: sentinel,
          },
          command: "bun",
          prefixArgs: ["run", v2MarkerThenWritePath],
          executionPlan: {
            schemaVersion: 1,
            operationKind: "review",
            intendedEngine: "native-v2",
            command: "bun",
            prefixArgs: ["run", v2MarkerThenWritePath],
            kimiVersion: "2.8.0",
            certification: "certified",
            resumedFromJobId: null,
            safetyProfile: "native-v2-no-plan/1",
          },
          prompt: "must never reach a tool",
          commandLabel: "review",
          onRecord: () => {
            recordCount += 1;
          },
          escalationMs: 50,
        }),
      ).rejects.toMatchObject({
        code: "CLI_ENGINE_PROVENANCE_MISMATCH",
        details: {
          intended_engine: "native-v2",
          observed_engine: "native-v2",
          planned_kimi_version: "2.8.0",
          system_version: "0.39.0",
        },
      });

      await sleepMs(400);
      expect(recordCount).toBe(0);
      expect(existsSync(sentinel)).toBe(false);
    } finally {
      await cleanupTestPath(root);
    }
  });

  test("onRecord fires per record before the run completes", async () => {
    const root = await createTestPluginDataRoot("cli-client-onrecord");
    try {
      const observed: StreamJsonRecord[] = [];
      const records = [
        { role: "assistant", content: "one" },
        { role: "tool", tool_call_id: "c1", content: "ok" },
        { role: "assistant", content: "two" },
      ];
      const result = await runCliPrompt(
        mockOptions({
          cwd: root,
          records,
          onRecord: (r) => {
            observed.push(r);
          },
        }),
      );
      expect(result.exitCode).toBe(0);
      expect(observed).toHaveLength(3);
      expect((observed[0] as AssistantRecord).content).toBe("one");
      expect((observed[1] as ToolResultRecord).tool_call_id).toBe("c1");
    } finally {
      await cleanupTestPath(root);
    }
  });

  test("onRecord throws are swallowed and do not destabilize the run", async () => {
    const root = await createTestPluginDataRoot("cli-client-onrecord-throws");
    try {
      const result = await runCliPrompt(
        mockOptions({
          cwd: root,
          records: [
            { role: "assistant", content: "a" },
            { role: "assistant", content: "b" },
          ],
          onRecord: () => {
            throw new Error("callback panic");
          },
        }),
      );
      expect(result.exitCode).toBe(0);
      expect(result.records).toHaveLength(2);
    } finally {
      await cleanupTestPath(root);
    }
  });

  test("requireSessionId throws CLI_NO_SESSION_ID when the result lacks an id", async () => {
    const root = await createTestPluginDataRoot("cli-client-require-sid");
    try {
      const result = await runCliPrompt(
        mockOptions({
          cwd: root,
          records: [{ role: "assistant", content: "x" }],
          emitAnnounce: false,
        }),
      );
      expect(result.sessionId).toBeUndefined();
      expect(() =>
        requireSessionId(result, { commandLabel: "review" }),
      ).toThrow(
        expect.objectContaining({
          code: "CLI_NO_SESSION_ID",
        }) as Error,
      );
    } finally {
      await cleanupTestPath(root);
    }
  });

  test("requireSessionId returns the id when present", async () => {
    const root = await createTestPluginDataRoot("cli-client-require-sid-ok");
    try {
      const result = await runCliPrompt(
        mockOptions({
          cwd: root,
          records: [{ role: "assistant", content: "x" }],
          sessionId: "abcdef01-2345-6789-abcd-ef0123456789",
        }),
      );
      expect(
        requireSessionId(result, { commandLabel: "review" }),
      ).toBe("abcdef01-2345-6789-abcd-ef0123456789");
    } finally {
      await cleanupTestPath(root);
    }
  });

  test("stderr tail is bounded by the rolling buffer even with large output", async () => {
    const root = await createTestPluginDataRoot("cli-client-stderr-bound");
    try {
      // Emit a stderrPrefix significantly larger than STDERR_TAIL_BYTES (8KB).
      const noise = "x".repeat(20_000);
      const result = await runCliPrompt(
        mockOptions({
          cwd: root,
          records: [{ role: "assistant", content: "ok" }],
          stderrPrefix: noise,
        }),
      );
      // The 8KB cap accounts for the announce line at the end too; just
      // verify we don't retain the full 20KB+.
      expect(result.stderrTail.length).toBeLessThanOrEqual(8192);
      expect(result.sessionId).toBe("26242650-d95f-4805-80d9-c947d309b2c6");
    } finally {
      await cleanupTestPath(root);
    }
  });

  test("session id is captured when announce arrives before stderr overflows", async () => {
    const root = await createTestPluginDataRoot("cli-client-session-before-overflow");
    try {
      const sessionId = "33333333-3333-3333-3333-333333333333";
      const result = await runCliPrompt(
        mockOptions({
          cwd: root,
          records: [{ role: "assistant", content: "ok" }],
          sessionId,
          stderrSuffix: "j".repeat(9000),
        }),
      );
      expect(result.exitCode).toBe(0);
      expect(result.sessionId).toBe(sessionId);
      expect(result.stderrTail.length).toBeLessThanOrEqual(8192);
      expect(result.stderrTail).not.toContain(sessionId);
    } finally {
      await cleanupTestPath(root);
    }
  });

  test("captures the session id incrementally before stderr tail truncation", async () => {
    const root = await createTestPluginDataRoot("cli-client-session-before-large-tail");
    try {
      const sessionId = "40000000-0000-0000-0000-000000000000";
      const result = await runCliPrompt(
        mockOptions({
          cwd: root,
          records: [{ role: "assistant", content: "ok" }],
          sessionId,
          stderrSuffix: "x".repeat(20_000),
        }),
      );
      expect(result.stderrTail.length).toBeLessThanOrEqual(8192);
      expect(result.stderrTail).not.toContain(sessionId);
      expect(result.sessionId).toBe(sessionId);
    } finally {
      await cleanupTestPath(root);
    }
  });

  for (const timing of ["sync", "early", "event", "streams"]) {
    test.each(["E2BIG", "ENOMEM"])(`classifies cli-client ${timing} spawn cause %s as a review startup failure`, async (code) => {
      const root = await createTestPluginDataRoot("cli-client-spawn-cause");
      const cause = Object.assign(new Error("system launch failure"), { code, errno: -7 });
      const originalSpawn = childProcess.spawn;
      let closed: Promise<void> | undefined;
      const spawnSpy = spyOn(childProcess, "spawn").mockImplementation(((...args: Parameters<typeof spawn>) => {
        if (timing === "sync") throw cause;
        const child = originalSpawn(...args);
        closed = new Promise((resolve) => child.once("close", () => resolve()));
        if (timing === "streams") child.stdout!.setEncoding = () => { throw cause; };
        else if (timing === "early") queueMicrotask(() => child.emit("error", cause));
        else setImmediate(() => child.emit("error", cause));
        return child;
      }) as typeof spawn);
      try {
        const error = await runCliPrompt({
          ...mockOptions({ cwd: root, records: [] }),
          onSpawn: timing === "early" ? () => new Promise<void>((resolve) => setImmediate(resolve)) : undefined,
        }).catch((error: unknown) => error);
        if (timing !== "sync") {
          expect(error).toBeInstanceOf(RuntimeError);
          const processError = error as RuntimeError;
          expect(processError.code).toBe("CLI_PROCESS_ERROR");
          expect(processError.message).toBe(`${timing === "streams" ? "kimi subprocess stream setup failed" : "kimi subprocess error"}: system launch failure`);
          expect(processError.stage).toBe(timing === "streams" ? "cli-client.streams" : "cli-client.process");
          expect(processError.cause).toBe(cause);
        }
        const classification = classifySetupFailure(error);
        expect(classification?.kind).toBe("startup_failed");
        expect(classification?.nextStep).toBe("Check the underlying process error; shorten the prompt or environment if an argument-size limit was exceeded, then retry.");
        const result = classifyManagedCommandFailure(error, "review", "job-spawn") as RuntimeError;
        expect(result.code).toBe("REVIEW_KIMI_STARTUP_FAILED");
        expect(result.details).toMatchObject({ spawn_code: code, spawn_errno: -7, spawn_message: "system launch failure" });
      } finally {
        spawnSpy.mockRestore();
        await closed;
        await cleanupTestPath(root);
      }
    });
  }

  test("classifies a short-prompt missing executable with the review install remedy", async () => {
    const root = await createTestPluginDataRoot("cli-client-no-bin");
    try {
      // node's spawn raises ENOENT asynchronously via the 'error' event for
      // bare names not found on PATH, surfacing as CLI_PROCESS_ERROR. An
      // absolute non-existent path also routes through the same listener.
      const error = await runCliPrompt({
        cwd: root,
        env: { ...process.env, KIMI_CODE_HOME: path.join(root, "kimi-home"), KIMI_PLUGIN_CC_SKIP_VERSION_PROBE: "1" },
        command: "/nonexistent/path/to/kimi-binary-does-not-exist",
        executionPlan: testExecutionPlan("/nonexistent/path/to/kimi-binary-does-not-exist"),
        prompt: "x",
      }).catch((error: unknown) => error);
      const result = classifyManagedCommandFailure(error, "review", "job-no-bin") as RuntimeError;
      expect(result.code).toBe("REVIEW_KIMI_BINARY_UNAVAILABLE");
      expect(result.details.spawn_code).toBe("ENOENT");
      expect(classifySetupFailure(error)?.nextStep).toBe("Run `/kimi:setup` to verify the install, then expose `kimi` on PATH and retry.");
    } finally {
      await cleanupTestPath(root);
    }
  });
});

describe("native-v2 provenance", () => {
  const V2_MARKER = { role: "meta", type: "system.version", version: "2.8.0" };

  function v2Plan(prefixArgs: readonly string[], kimiVersion: string | null = "2.8.0"): KimiExecutionPlan {
    return {
      ...testExecutionPlan("bun", prefixArgs),
      intendedEngine: "native-v2",
      kimiVersion,
      certification: kimiVersion === null ? "test-bypass" : "certified",
      safetyProfile: "native-v2-no-plan/1",
    };
  }

  function v2Options(
    root: string,
    overrides: Parameters<typeof mockOptions>[0] & { kimiHome?: string },
  ) {
    const base = mockOptions(overrides);
    const env: NodeJS.ProcessEnv = {
      ...base.env,
      // Empty home → no config.toml → default_plan_mode absent → preflight passes.
      KIMI_CODE_HOME: overrides.kimiHome ?? path.join(root, "kimi-home"),
      KIMI_CODE_EXPERIMENTAL_FLAG: "",
      KIMI_CODE_EXPERIMENTAL_TOWER: "",
      KIMI_CODE_EXPERIMENTAL_SUBAGENT_FORK: "",
    };
    delete env.KIMI_CODE_LEGACY_FLAG;
    delete env.KIMI_CODE_NO_AUTO_UPDATE;
    return { ...base, env, executionPlan: v2Plan(base.prefixArgs) };
  }

  test("on Windows, KIMI_* names in any letter case are re-keyed so exact-name deletes and overrides decide them", () => {
    const source = {
      kimi_code_experimental_flag: "1", Kimi_Code_Experimental_Tower: "1", KIMI_CODE_HOME: "/upper", kimi_code_home: "/lower",
      Path: "C:\\bin", other_tool: "x",
    };
    expect(copyChildEnvironment(source, "win32")).toEqual({
      KIMI_CODE_EXPERIMENTAL_FLAG: "1", KIMI_CODE_EXPERIMENTAL_TOWER: "1", KIMI_CODE_HOME: "/upper", Path: "C:\\bin", other_tool: "x",
    });
    expect(copyChildEnvironment(source, "darwin")).toEqual(source);
    expect(copyChildEnvironment(source, "darwin")).not.toBe(source);
    // The companion re-keys once at entry, so the legacy master-flag guard sees a mixed-case name too.
    expect(() => assertNoUnsafeExperimentalSelector(copyChildEnvironment({ Kimi_Code_Experimental_Flag: "1" }, "win32")))
      .toThrow(expect.objectContaining({ code: "CLI_V2_HOOK_ORDER_UNSAFE" }));
    expect(() => assertNoUnsafeExperimentalSelector({ Kimi_Code_Experimental_Flag: "1" })).not.toThrow();
  });

  test("managed launches keep the compile cache under Kimi home and disable detached task retention", () => {
    const cwd = process.cwd();
    const options = v2Options(cwd, { cwd, records: [V2_MARKER] });
    const env = { ...options.env, KIMI_CODE_CACHE_DIR: "checkout", KIMI_CODE_BACKGROUND_KEEP_ALIVE_ON_EXIT: "1" };
    const child = buildKimiCliEnvironment({ ...options, env });
    expect(child.KIMI_CODE_CACHE_DIR).toBe(path.join(cwd, "kimi-home", "cache", "plugin-cli"));
    expect(child.KIMI_CODE_BACKGROUND_KEEP_ALIVE_ON_EXIT).toBe("0");
    expect(env.KIMI_CODE_CACHE_DIR).toBe("checkout");
    expect(env.KIMI_CODE_BACKGROUND_KEEP_ALIVE_ON_EXIT).toBe("1");
  });

  test("G3b: every native-v2 child runs without the master experimental flag, certified or not", async () => {
    const root = await createTestPluginDataRoot("cli-v2-master-flag");
    const originalSpawn = childProcess.spawn;
    let capturedEnv: NodeJS.ProcessEnv | undefined;
    const spawnSpy = spyOn(childProcess, "spawn").mockImplementation(((...args: Parameters<typeof spawn>) => {
      capturedEnv = (args[2] as { env?: NodeJS.ProcessEnv } | undefined)?.env;
      return originalSpawn(...args);
    }) as typeof spawn);
    try {
      const certified = v2Options(root, { cwd: root, records: [V2_MARKER, { role: "assistant", content: "ok" }] });
      const bypass = {
        ...certified,
        env: { ...certified.env, KIMI_PLUGIN_CC_SKIP_VERSION_PROBE: "1" },
        executionPlan: { ...certified.executionPlan, kimiVersion: null, certification: "test-bypass" as const },
      };
      const uncertifiedBase = v2Options(root, {
        cwd: root, records: [{ ...V2_MARKER, version: "2.99.0" }, { role: "assistant", content: "ok" }],
      });
      const uncertified = {
        ...uncertifiedBase,
        env: { ...uncertifiedBase.env, KIMI_PLUGIN_CC_DATA: path.join(root, "plugin-data") },
        executionPlan: { ...uncertifiedBase.executionPlan, operationKind: "ask" as const, kimiVersion: "2.99.0", certification: "uncertified" as const },
        commandLabel: "ask",
      };
      for (const options of [certified, bypass, uncertified]) {
        capturedEnv = undefined;
        const result = await runCliPrompt({ ...options, env: { ...options.env, KIMI_CODE_EXPERIMENTAL_FLAG: "1" } });
        expect(result.exitCode).toBe(0);
        expect(capturedEnv).toBeDefined();
        expect("KIMI_CODE_EXPERIMENTAL_FLAG" in capturedEnv!).toBe(false);
        expect(capturedEnv!.KIMI_CODE_EXPERIMENTAL_TOWER).toBe("0");
        expect(capturedEnv!.KIMI_CODE_EXPERIMENTAL_SUBAGENT_FORK).toBe("0");
      }

      // An explicit legacy-v1 plan refuses before spawning.
      const legacy = mockOptions({ cwd: root, records: [{ role: "assistant", content: "ok" }] });
      const spawnCount = spawnSpy.mock.calls.length;
      await expect(runCliPrompt({
        ...legacy,
        executionPlan: { ...legacy.executionPlan, intendedEngine: "legacy-v1", kimiVersion: "0.39.0", certification: "certified" },
        env: { ...legacy.env, KIMI_CODE_EXPERIMENTAL_FLAG: "1" },
      })).rejects.toMatchObject({
        code: "KIMI_EXECUTION_PLAN_INVALID",
      });
      expect(spawnSpy).toHaveBeenCalledTimes(spawnCount);
    } finally {
      spawnSpy.mockRestore();
      await cleanupTestPath(root);
    }
  });

  test("stdout-only occupied refusal is structured, not prose, and still requires provenance", async () => {
    const root = await createTestPluginDataRoot("cli-v2-occupied");
    const refusal = { type: "error", code: "session.occupied", message: "Session is in use",
      details: { sessionId: "not-lineage", holder: { token: "private-token" } } };
    try {
      const seen: StreamJsonRecord[] = [];
      const result = await runCliPrompt(v2Options(root, { cwd: root,
        records: [V2_MARKER, refusal, { ...refusal, message: "second" }],
        exitCode: 4, emitAnnounce: false, onRecord: (record) => seen.push(record) }));
      expect(result.exitCode).toBe(4);
      expect(result.cliError).toEqual({ type: "error", code: "session.occupied", message: "Session is in use" });
      expect(result.malformed).toEqual([]);
      expect(result.records).toEqual([]);
      expect(seen).toEqual([]);
      expect(result.sessionId).toBeUndefined();
      try {
        assertCliResultSuccess(result, "ask.runtime");
        throw new Error("expected nonzero failure");
      } catch (error) {
        expect(error).toMatchObject({ code: "CLI_NONZERO_EXIT", details: {
          exit_code: 4, cli_error: result.cliError } });
        expect((error as Error).message).toContain("Session is in use");
        expect(JSON.stringify(error)).not.toContain("private-token");
      }
      await expect(runCliPrompt(v2Options(root, { cwd: root,
        records: [refusal, V2_MARKER], exitCode: 4, emitAnnounce: false })))
        .rejects.toMatchObject({ code: "CLI_ENGINE_PROVENANCE_MISMATCH" });
    } finally {
      await cleanupTestPath(root);
    }
  });

  test("accepts a leading system.version marker that matches the certified version", async () => {
    const root = await createTestPluginDataRoot("cli-v2-marker-ok");
    try {
      const result = await runCliPrompt(
        v2Options(root, {
          cwd: root,
          records: [V2_MARKER, { role: "assistant", content: "hello from v2" }],
          announceVia: "stdout-meta",
        }),
      );
      expect(result.observedEngine).toBe("native-v2");
      expect(result.systemVersion).toBe("2.8.0");
      expect(result.records).toHaveLength(1);
      expect(result.sessionId).toBe("26242650-d95f-4805-80d9-c947d309b2c6");
    } finally {
      await cleanupTestPath(root);
    }
  });

  test("refuses a marker whose version disagrees with the certified plan", async () => {
    const root = await createTestPluginDataRoot("cli-v2-marker-disagree");
    try {
      await expect(
        runCliPrompt(
          v2Options(root, {
            cwd: root,
            records: [{ ...V2_MARKER, version: "2.7.3" }, { role: "assistant", content: "x" }],
            escalationMs: 50,
          }),
        ),
      ).rejects.toMatchObject({
        code: "CLI_ENGINE_PROVENANCE_MISMATCH",
        details: {
          intended_engine: "native-v2",
          observed_engine: "native-v2",
          planned_kimi_version: "2.8.0",
          system_version: "2.7.3",
        },
      });
    } finally {
      await cleanupTestPath(root);
    }
  });

  test("refuses consumer output that arrives before the marker and delivers no records", async () => {
    const root = await createTestPluginDataRoot("cli-v2-marker-absent");
    let recordCount = 0;
    try {
      await expect(
        runCliPrompt(
          v2Options(root, {
            cwd: root,
            records: [{ role: "assistant", content: "unmarked" }, V2_MARKER],
            escalationMs: 50,
            onRecord: () => {
              recordCount += 1;
            },
          }),
        ),
      ).rejects.toMatchObject({
        code: "CLI_ENGINE_PROVENANCE_MISMATCH",
        details: { intended_engine: "native-v2", observed_engine: null, system_version: null },
      });
      expect(recordCount).toBe(0);
    } finally {
      await cleanupTestPath(root);
    }
  });

  // Codex review P2.5: a session.resume_hint arriving before the system.version
  // marker must not pin a session id — the marker must be the first stream line.
  test("refuses a session.resume_hint that arrives before the marker", async () => {
    const root = await createTestPluginDataRoot("cli-v2-hint-before-marker");
    try {
      const result = await runCliPrompt(
        v2Options(root, {
          cwd: root,
          emitAnnounce: false,
          records: [
            {
              role: "meta",
              type: "session.resume_hint",
              session_id: "session_11111111-1111-4111-8111-111111111111",
              command: "kimi -r session_11111111-1111-4111-8111-111111111111",
              content: "To resume this session: kimi -r session_11111111-1111-4111-8111-111111111111",
            },
            V2_MARKER,
            { role: "assistant", content: "x" },
          ],
          escalationMs: 50,
        }),
      ).then(
        () => {
          throw new Error("expected a provenance mismatch");
        },
        (err) => err,
      );
      expect(result).toMatchObject({
        code: "CLI_ENGINE_PROVENANCE_MISMATCH",
        details: { intended_engine: "native-v2", observed_engine: null },
      });
    } finally {
      await cleanupTestPath(root);
    }
  });

  // Codex second-round F5: the marker-first rule must apply to EVERY line,
  // including roles the parser does not model and lines it cannot parse.
  test("refuses an unknown-role record that arrives before the marker", async () => {
    const root = await createTestPluginDataRoot("cli-v2-unknown-before-marker");
    try {
      await expect(
        runCliPrompt(
          v2Options(root, {
            cwd: root,
            emitAnnounce: false,
            records: [{ role: "future-role", content: "?" }, V2_MARKER, { role: "assistant", content: "x" }],
            escalationMs: 50,
          }),
        ),
      ).rejects.toMatchObject({
        code: "CLI_ENGINE_PROVENANCE_MISMATCH",
        details: { intended_engine: "native-v2", observed_engine: null },
      });
    } finally {
      await cleanupTestPath(root);
    }
  });

  test("refuses a malformed line that arrives before the marker", async () => {
    const root = await createTestPluginDataRoot("cli-v2-malformed-before-marker");
    try {
      await expect(
        runCliPrompt(
          v2Options(root, {
            cwd: root,
            emitAnnounce: false,
            records: ["not a record", V2_MARKER, { role: "assistant", content: "x" }],
            escalationMs: 50,
          }),
        ),
      ).rejects.toMatchObject({
        code: "CLI_ENGINE_PROVENANCE_MISMATCH",
        details: { intended_engine: "native-v2", observed_engine: null },
      });
    } finally {
      await cleanupTestPath(root);
    }
  });

  // Codex second-round F6: the stderr resume-hint channel is a legacy-v1
  // (kimi 0.1.x) fallback; on a native-v2 plan it must never pin a session id.
  test("ignores a stderr resume hint on a native-v2 plan (stdout meta is the only source)", async () => {
    const root = await createTestPluginDataRoot("cli-v2-stderr-hint-ignored");
    try {
      const result = await runCliPrompt(
        v2Options(root, {
          cwd: root,
          records: [V2_MARKER, { role: "assistant", content: "x" }],
          announceVia: "stderr",
          sessionId: "44444444-4444-4444-4444-444444444444",
        }),
      );
      expect(result.observedEngine).toBe("native-v2");
      expect(result.sessionId).toBeUndefined();
      expect(result.stderrTail).toContain("44444444-4444-4444-4444-444444444444");
    } finally {
      await cleanupTestPath(root);
    }
  });

  // Codex second-round F7: the marker's version is a structured field; a
  // multi-line value must not be normalized into the certified version by
  // taking its first line.
  test("refuses a multi-line marker version that would first-line-normalize to the certified one", async () => {
    const root = await createTestPluginDataRoot("cli-v2-multiline-version");
    try {
      await expect(
        runCliPrompt(
          v2Options(root, {
            cwd: root,
            emitAnnounce: false,
            records: [{ ...V2_MARKER, version: "2.8.0\n2.8.1" }, { role: "assistant", content: "x" }],
            escalationMs: 50,
          }),
        ),
      ).rejects.toMatchObject({
        code: "CLI_ENGINE_PROVENANCE_MISMATCH",
        details: { intended_engine: "native-v2", observed_engine: "native-v2", system_version: "2.8.0\n2.8.1" },
      });
    } finally {
      await cleanupTestPath(root);
    }
  });

  test("refuses a clean exit with no marker, but reports an early failure exit as unknown engine", async () => {
    const root = await createTestPluginDataRoot("cli-v2-marker-exit");
    try {
      await expect(
        runCliPrompt(v2Options(root, { cwd: root, records: [], emitAnnounce: false })),
      ).rejects.toMatchObject({
        code: "CLI_ENGINE_PROVENANCE_MISMATCH",
        details: { observed_engine: null },
      });

      const failed = await runCliPrompt(
        v2Options(root, { cwd: root, records: [], emitAnnounce: false, exitCode: 3 }),
      );
      expect(failed.exitCode).toBe(3);
      expect(failed.observedEngine).toBeNull();
      expect(failed.systemVersion).toBeUndefined();
    } finally {
      await cleanupTestPath(root);
    }
  });

  test("a test-bypass v2 plan accepts any marker version", async () => {
    const root = await createTestPluginDataRoot("cli-v2-bypass");
    try {
      const opts = v2Options(root, {
        cwd: root,
        records: [{ ...V2_MARKER, version: "0.99.0" }, { role: "assistant", content: "x" }],
      });
      const result = await runCliPrompt({
        ...opts,
        env: { ...opts.env, KIMI_PLUGIN_CC_SKIP_VERSION_PROBE: "1" },
        executionPlan: { ...opts.executionPlan, kimiVersion: null, certification: "test-bypass" },
      });
      expect(result.observedEngine).toBe("native-v2");
      expect(result.systemVersion).toBe("0.99.0");
    } finally {
      await cleanupTestPath(root);
    }
  });

  test("records the v2 safety profile and no legacy pin on the spawn log line", async () => {
    // The mock's env-echo record precedes the marker, which a v2 plan refuses,
    // so the legacy pin is asserted through the spawn log entry instead.
    const root2 = await createTestPluginDataRoot("cli-v2-env-log");
    const logPath = path.join(root2, "log.jsonl");
    try {
      const opts = v2Options(root2, { cwd: root2, records: [V2_MARKER], logPath });
      await runCliPrompt(opts);
      const spawnLine = (await readFile(logPath, "utf8"))
        .split("\n")
        .filter((line) => line.length > 0)
        .map((line) => JSON.parse(line) as Record<string, unknown>)
        .find((entry) => entry.event === "spawn");
      expect(spawnLine).toMatchObject({
        intended_engine: "native-v2",
        safety_profile: "native-v2-no-plan/1",
      });
    } finally {
      await cleanupTestPath(root2);
    }
  });

  const posixOnly = process.platform === "win32" ? test.skip : test;
  posixOnly.each(["rescue", "swarm-write"])("refuses a %s launch whose cwd or trusted root contains a backslash", async (commandLabel) => {
    const root = await createTestPluginDataRoot("cli-backslash-root");
    try {
      const slashed = path.join(root, "a\\b");
      await mkdir(slashed);
      await mkdir(path.join(root, "plain"));
      await writeFile(path.join(root, "plain", "marker"), "x");
      const spawnSpy = spyOn(childProcess, "spawn");
      const before = spawnSpy.mock.calls.length;
      try {
        for (const [cwd, trustedWorkspaceRoot] of [[slashed, slashed], [path.join(root, "plain"), slashed], [slashed, path.join(root, "plain")]]) {
          const opts = mockOptions({ cwd: cwd!, records: [], commandLabel });
          await expect(runCliPrompt({ ...opts, trustedWorkspaceRoot })).rejects.toMatchObject({
            code: "CLI_TRUSTED_WORKSPACE_ROOT_INVALID",
            message: expect.stringContaining("contains a backslash, which kimi-code reads as a path separator"),
          });
        }
        expect(spawnSpy.mock.calls.length).toBe(before);
      } finally {
        spawnSpy.mockRestore();
      }
      const ask = mockOptions({ cwd: slashed, records: [], commandLabel: "ask" });
      await expect(runCliPrompt(ask)).resolves.toBeDefined();
    } finally {
      await cleanupTestPath(root);
    }
  });

  test.each(["ask", "review", "challenge", "rescue", "swarm", "swarm-write"])("never inherits KIMI_CODE_TRUST_WORKSPACE for %s", async (commandLabel) => {
    const root = await createTestPluginDataRoot("cli-no-ambient-trust");
    try {
      const opts = mockOptions({ cwd: root, records: [], commandLabel });
      const env = { ...opts.env, KIMI_CODE_TRUST_WORKSPACE: "1", KIMI_MOCK_ECHO_ENV: "KIMI_CODE_TRUST_WORKSPACE" };
      const result = await runCliPrompt({ ...opts, env, trustedWorkspaceRoot: root });
      expect((result.records[0] as AssistantRecord).content).toBe("KIMI_CODE_TRUST_WORKSPACE=UNSET");
      expect(env.KIMI_CODE_TRUST_WORKSPACE).toBe("1");
    } finally {
      await cleanupTestPath(root);
    }
  });

  test("exports KIMI_CODE_NO_AUTO_UPDATE=1 to every spawn", async () => {
    const root = await createTestPluginDataRoot("cli-v2-no-auto-update");
    try {
      const opts = mockOptions({ cwd: root, records: [] });
      const env: NodeJS.ProcessEnv = { ...opts.env, KIMI_MOCK_ECHO_ENV: "KIMI_CODE_NO_AUTO_UPDATE" };
      delete env.KIMI_CODE_NO_AUTO_UPDATE;
      const result = await runCliPrompt({ ...opts, env });
      expect((result.records[0] as AssistantRecord).content).toBe("KIMI_CODE_NO_AUTO_UPDATE=1");
    } finally {
      await cleanupTestPath(root);
    }
  });

  test("re-runs the no-plan preflight at the spawn boundary and refuses before any process", async () => {
    const root = await createTestPluginDataRoot("cli-v2-spawn-preflight");
    const kimiHome = path.join(root, "kimi-home");
    const sentinel = path.join(root, "spawned.txt");
    await mkdir(kimiHome, { recursive: true });
    await writeFile(path.join(kimiHome, "config.toml"), "default_plan_mode = true\n");
    try {
      const base = v2Options(root, { cwd: root, records: [V2_MARKER], kimiHome, commandLabel: "swarm", swarmMaxConcurrency: 2 });
      await expect(
        runCliPrompt({
          ...base,
          executionPlan: { ...base.executionPlan, operationKind: "swarm" },
          env: {
            ...base.env,
            KIMI_MOCK_POST_MARKER_WRITE: sentinel,
          },
        }),
      ).rejects.toMatchObject({
        code: "CLI_V2_PLAN_MODE_CONFIGURED",
        stage: "cli-client.spawn",
        details: { refusal_kind: "v2-plan-mode-configured" },
      });
      expect(existsSync(sentinel)).toBe(false);
    } finally {
      await cleanupTestPath(root);
    }
  });
});

describe("SIGKILL escalation", () => {
  // Helper that spawns a stub which traps SIGTERM (writes a record
  // then ignores SIGTERM forever). cli-client must escalate to
  // SIGKILL when the abort signal fires; without the escalation we'd
  // hang or leak the process.
  const stubKimiPath = path.join(process.cwd(), "tests/helpers/sigterm-trap.ts");

  test("escalates to SIGKILL when the child traps SIGTERM", async () => {
    const root = await createTestPluginDataRoot("cli-sigkill-escalate");
    try {
      const controller = new AbortController();
      const start = Date.now();
      // Fire abort 100ms into the run; child traps SIGTERM, so cli-client
      // must escalate to SIGKILL after the escalationMs window (50ms).
      setTimeout(() => controller.abort(), 100).unref();

      const result = await runCliPrompt({
        cwd: root,
        env: {
          ...process.env,
          KIMI_CODE_HOME: path.join(root, "kimi-home"),
          KIMI_PLUGIN_CC_SKIP_VERSION_PROBE: "1",
          KIMI_MOCK_RECORDS: JSON.stringify([{ role: "assistant", content: "x" }]),
          KIMI_MOCK_SESSION_ID: "10000000-0000-0000-0000-000000000000",
        },
        command: "bun",
        prefixArgs: ["run", stubKimiPath],
        executionPlan: testExecutionPlan("bun", ["run", stubKimiPath]),
        prompt: "x",
        signal: controller.signal,
        escalationMs: 50,
      });

      const elapsed = Date.now() - start;
      expect(result.aborted).toBe(true);
      expect(result.signal).toBe("SIGKILL");
      // Must escalate within abort + escalationMs + slack; hard-fail
      // long enough above that to catch a regression where the timer
      // never fires.
      expect(elapsed).toBeLessThan(2_000);
    } finally {
      await cleanupTestPath(root);
    }
  });

  test("starts the escalation grace after descendant collection and SIGTERM dispatch", async () => {
    if (process.platform === "win32") {
      return;
    }

    const root = await createTestPluginDataRoot("cli-sigkill-post-term-grace");
    const readyPath = path.join(root, "writer.ready");
    const writesPath = path.join(root, "writer.log");
    const termSignalPath = path.join(root, "writer.term");
    let writerPid: number | undefined;
    try {
      const controller = new AbortController();
      let collectorFinishedAt = 0;
      const runPromise = runCliPrompt({
        cwd: root,
        env: {
          ...process.env,
          KIMI_CODE_HOME: path.join(root, "kimi-home"),
          KIMI_PLUGIN_CC_SKIP_VERSION_PROBE: "1",
          KIMI_MOCK_GRANDCHILD_READY_FILE: readyPath,
          KIMI_MOCK_GRANDCHILD_WRITE_FILE: writesPath,
          KIMI_MOCK_TERM_SIGNAL_FILE: termSignalPath,
        },
        command: process.execPath,
        prefixArgs: [termIgnoringWriterPath],
        executionPlan: testExecutionPlan(process.execPath, [termIgnoringWriterPath]),
        prompt: "x",
        signal: controller.signal,
        descendantIdentityCollector: async () => {
          await sleepMs(125);
          collectorFinishedAt = Date.now();
          return [];
        },
        escalationMs: 100,
      });

      const ready = await waitForReadableFile(readyPath, 1_000);
      writerPid = Number.parseInt(ready.match(/READY_PID=(\d+)/)![1]!, 10);
      controller.abort();
      const result = await runPromise;
      const termAt = Number.parseInt(
        (await readFile(termSignalPath, "utf8")).trim().split("\n")[0]!,
        10,
      );
      const returnedAt = Date.now();

      expect(result.aborted).toBe(true);
      expect(result.signal).toBe("SIGKILL");
      expect(termAt).toBeGreaterThanOrEqual(collectorFinishedAt);
      // The old deadline started before the 125ms collector delay, leaving no
      // grace after TERM. The TERM-observing child must now receive ~100ms.
      expect(returnedAt - termAt).toBeGreaterThanOrEqual(75);
    } finally {
      if (writerPid !== undefined) killPidAndGroup(writerPid);
      await cleanupTestPath(root);
    }
  });

  test("escalationMs: Infinity opts out of SIGKILL", async () => {
    const root = await createTestPluginDataRoot("cli-sigkill-optout");
    try {
      const controller = new AbortController();

      // Abort the instant the child emits its first record — proof it is
      // alive — rather than on a wall-clock timer. The stub self-exits at
      // 500ms (below); a nominal-100ms abort timer competes with that
      // 500ms timer across two processes, and under heavy parallel-suite
      // load the test runner's event loop can be starved enough to delay
      // the 100ms abort past the stub's self-exit. The stub then exits
      // cleanly before onAbort ever runs, so `aborted` stays false and
      // this test flakes. Tying the abort to the first record makes the
      // ordering causal (record → abort, always before the 500ms exit),
      // not a timer race. invokeOnRecord fires only from the stdout data
      // handler, which is attached after the abort listener, so the abort
      // reliably triggers onAbort.
      //
      // Stub eventually exits cleanly on its own (after ~500ms). With
      // escalation disabled, cli-client only sends SIGTERM, which the
      // stub ignores; the stub's own self-exit ends the call.
      const result = await runCliPrompt({
        cwd: root,
        env: {
          ...process.env,
          KIMI_CODE_HOME: path.join(root, "kimi-home"),
          KIMI_PLUGIN_CC_SKIP_VERSION_PROBE: "1",
          KIMI_MOCK_RECORDS: JSON.stringify([{ role: "assistant", content: "x" }]),
          KIMI_MOCK_SESSION_ID: "20000000-0000-0000-0000-000000000000",
          SIGTERM_TRAP_SELF_EXIT_MS: "500",
        },
        command: "bun",
        prefixArgs: ["run", stubKimiPath],
        executionPlan: testExecutionPlan("bun", ["run", stubKimiPath]),
        prompt: "x",
        signal: controller.signal,
        onRecord: () => controller.abort(),
        escalationMs: Number.POSITIVE_INFINITY,
      });

      expect(result.aborted).toBe(true);
      // SIGKILL must NOT have been delivered — the stub self-exited.
      expect(result.signal).not.toBe("SIGKILL");
    } finally {
      await cleanupTestPath(root);
    }
  });

});

describe("descendant reaping", () => {
  const processGroupGrandchildPath = path.join(
    process.cwd(),
    "tests/helpers/process-group-grandchild.ts",
  );

  test("captures descendant ancestry with identity while preserving the PID collector export", async () => {
    if (process.platform === "win32") {
      return;
    }

    const root = await createTestPluginDataRoot("cli-process-identity-snapshot");
    const grandchildPidFile = path.join(root, "grandchild.pid");
    let parent: ChildProcess | undefined;
    let grandchildPid: number | undefined;
    try {
      parent = spawn("bun", ["run", processGroupGrandchildPath], {
        cwd: root,
        detached: true,
        stdio: "ignore",
        env: {
          ...process.env,
          KIMI_MOCK_GRANDCHILD_PID_FILE: grandchildPidFile,
        },
      });
      const parentPid = parent.pid!;
      grandchildPid = await waitForPidFile(grandchildPidFile, 1_000);

      const identities = await collectDescendantIdentities(parentPid);
      const captured = identities.find((identity) => identity.pid === grandchildPid);
      expect(captured).toBeDefined();
      expect(captured?.startToken.length).toBeGreaterThan(0);
      expect(captured?.processGroupId).toBe(grandchildPid);

      const numericPids = await collectDescendants(parentPid);
      expect(numericPids).toContain(grandchildPid);
    } finally {
      if (grandchildPid !== undefined) killPidAndGroup(grandchildPid);
      await stopDetachedTestProcess(parent);
      await cleanupTestPath(root);
    }
  });

  test("kills a live grandchild in a separate pgrp on abort", async () => {
    if (process.platform === "win32") {
      return;
    }

    const root = await createTestPluginDataRoot("cli-process-group-grandchild");
    const grandchildPidFile = path.join(root, "grandchild.pid");
    let grandchildPid: number | undefined;
    try {
      const controller = new AbortController();
      setTimeout(() => controller.abort(), 100).unref();

      const result = await runCliPrompt({
        cwd: root,
        env: {
          ...process.env,
          KIMI_CODE_HOME: path.join(root, "kimi-home"),
          KIMI_PLUGIN_CC_SKIP_VERSION_PROBE: "1",
          KIMI_MOCK_GRANDCHILD_PID_FILE: grandchildPidFile,
        },
        command: "bun",
        prefixArgs: ["run", processGroupGrandchildPath],
        executionPlan: testExecutionPlan("bun", ["run", processGroupGrandchildPath]),
        prompt: "x",
        signal: controller.signal,
        descendantIdentityCollector: async () => {
          const pid = await waitForPidFile(grandchildPidFile, 1_000);
          return [await requiredProcessIdentity(pid)];
        },
      });

      const malformedStdout = result.malformed.map((entry) => entry.line).join("\n");
      const match = malformedStdout.match(/GRANDCHILD_PID=(\d+)/);
      expect(match).not.toBeNull();
      grandchildPid = Number.parseInt(match![1]!, 10);
      expect(result.aborted).toBe(true);
      await sleepMs(2_500);
      expectPidMissing(grandchildPid);
    } finally {
      if (grandchildPid !== undefined) {
        try {
          process.kill(grandchildPid, "SIGKILL");
        } catch {
          // Already gone.
        }
      }
      await cleanupTestPath(root);
    }
  });

  test("does not signal a descendant pid or PGID after its identity changes", async () => {
    if (process.platform === "win32") {
      return;
    }

    const root = await createTestPluginDataRoot("cli-process-identity-reuse");
    const readyPath = path.join(root, "replacement.ready");
    const writesPath = path.join(root, "replacement.log");
    const termSignalPath = path.join(root, "replacement.term");
    let replacement: ChildProcess | undefined;
    try {
      replacement = spawn(process.execPath, [termIgnoringWriterPath], {
        detached: true,
        stdio: "ignore",
        env: {
          ...process.env,
          KIMI_MOCK_GRANDCHILD_READY_FILE: readyPath,
          KIMI_MOCK_GRANDCHILD_WRITE_FILE: writesPath,
          KIMI_MOCK_TERM_SIGNAL_FILE: termSignalPath,
        },
      });
      const replacementPid = replacement.pid!;
      await waitForReadableFile(readyPath, 1_000);

      const captured: ProcessIdentity = {
        pid: replacementPid,
        processGroupId: replacementPid,
        startToken: "test:original",
        state: "S",
      };
      let reads = 0;
      const controller = new AbortController();
      const result = await runCliPrompt(
        mockOptions({
          cwd: root,
          records: [{ role: "assistant", content: "abort" }],
          delayMs: 5_000,
          signal: controller.signal,
          onRecord: () => controller.abort(),
          descendantIdentityCollector: async () => [captured],
          processIdentityReader: async (pid) => {
            if (pid !== replacementPid) return undefined;
            reads += 1;
            if (reads === 1) {
              return { ...captured, startToken: "test:reused" };
            }
            return { ...captured, processGroupId: replacementPid + 1 };
          },
          escalationMs: 50,
        }),
      );

      expect(result.aborted).toBe(true);
      expect(reads).toBeGreaterThanOrEqual(2);
      await sleepMs(50);
      // Raw-pid signaling would deliver TERM to this unrelated replacement.
      await expect(readFile(termSignalPath, "utf8")).rejects.toMatchObject({ code: "ENOENT" });
      process.kill(replacementPid, 0);
    } finally {
      await stopDetachedTestProcess(replacement);
      await cleanupTestPath(root);
    }
  });

  test("revalidates the maximum descendant set concurrently under a fixed bound", async () => {
    if (process.platform === "win32") {
      return;
    }

    const root = await createTestPluginDataRoot("cli-process-identity-batch-bound");
    try {
      const identities = Array.from({ length: 512 }, (_, index): ProcessIdentity => ({
        pid: 10_000_000 + index,
        processGroupId: 20_000_000 + index,
        startToken: `test:captured:${index}`,
        state: "S",
      }));
      const byPid = new Map(identities.map((identity) => [identity.pid, identity]));
      let activeReaders = 0;
      let maxActiveReaders = 0;
      let totalReads = 0;
      const controller = new AbortController();
      const startedAt = Date.now();

      const result = await runCliPrompt(
        mockOptions({
          cwd: root,
          records: [{ role: "assistant", content: "abort" }],
          delayMs: 5_000,
          signal: controller.signal,
          onRecord: () => controller.abort(),
          descendantIdentityCollector: async () => identities,
          processIdentityReader: async (pid) => {
            const captured = byPid.get(pid);
            if (captured === undefined) return undefined;
            totalReads += 1;
            activeReaders += 1;
            maxActiveReaders = Math.max(maxActiveReaders, activeReaders);
            await sleepMs(25);
            activeReaders -= 1;
            return { ...captured, startToken: `${captured.startToken}:reused` };
          },
          escalationMs: 50,
        }),
      );

      expect(result.aborted).toBe(true);
      expect(totalReads).toBeGreaterThanOrEqual(1_024);
      expect(maxActiveReaders).toBe(512);
      // Serial 250ms ps fallbacks could consume ~128s before TERM/KILL. Two
      // full validation passes here remain bounded by probe latency, not N.
      expect(Date.now() - startedAt).toBeLessThan(1_000);
    } finally {
      await cleanupTestPath(root);
    }
  });

  test("waits for escalation after the direct child exits before a SIGTERM-ignoring descendant", async () => {
    if (process.platform === "win32") {
      return;
    }

    const root = await createTestPluginDataRoot("cli-process-tree-quiescence");
    const grandchildPidFile = path.join(root, "grandchild.pid");
    const grandchildReadyFile = path.join(root, "grandchild.ready");
    const grandchildWrites = path.join(root, "grandchild-writes.log");
    let grandchildPid: number | undefined;
    try {
      const controller = new AbortController();
      setTimeout(() => controller.abort(), 100).unref();

      const result = await runCliPrompt({
        cwd: root,
        env: {
          ...process.env,
          KIMI_CODE_HOME: path.join(root, "kimi-home"),
          KIMI_PLUGIN_CC_SKIP_VERSION_PROBE: "1",
          KIMI_MOCK_GRANDCHILD_PID_FILE: grandchildPidFile,
          KIMI_MOCK_GRANDCHILD_READY_FILE: grandchildReadyFile,
          KIMI_MOCK_GRANDCHILD_WRITE_FILE: grandchildWrites,
        },
        command: "bun",
        prefixArgs: ["run", processGroupGrandchildPath],
        executionPlan: testExecutionPlan("bun", ["run", processGroupGrandchildPath]),
        prompt: "x",
        signal: controller.signal,
        descendantIdentityCollector: async () => {
          grandchildPid = await waitForPidFile(grandchildPidFile, 1_000);
          await waitForReadableFile(grandchildReadyFile, 1_000);
          return [await requiredProcessIdentity(grandchildPid)];
        },
        escalationMs: 75,
      });

      expect(result.aborted).toBe(true);
      expect(grandchildPid).toBeDefined();
      const writesAtReturn = await readFile(grandchildWrites, "utf8");
      await sleepMs(100);
      // Old behavior cleared escalation on the direct child's close, returned,
      // and let this detached writer continue mutating after caller resumption.
      expect(await readFile(grandchildWrites, "utf8")).toBe(writesAtReturn);
      expectPidMissing(grandchildPid!);
    } finally {
      if (grandchildPid !== undefined) {
        try {
          process.kill(-grandchildPid, "SIGKILL");
        } catch {
          // Already gone.
        }
        try {
          process.kill(grandchildPid, "SIGKILL");
        } catch {
          // Already gone.
        }
      }
      await cleanupTestPath(root);
    }
  });

  test("bounds post-SIGKILL exit confirmation before settling", async () => {
    if (process.platform === "win32") {
      return;
    }

    const root = await createTestPluginDataRoot("cli-post-kill-quiescence-bound");
    const grandchildPidFile = path.join(root, "grandchild.pid");
    const grandchildReadyFile = path.join(root, "grandchild.ready");
    const grandchildWrites = path.join(root, "grandchild-writes.log");
    let grandchildPid: number | undefined;
    let reportedIdentity: ProcessIdentity | undefined;
    let reportAliveUntil = 0;
    try {
      const controller = new AbortController();
      const runPromise = runCliPrompt({
        cwd: root,
        env: {
          ...process.env,
          KIMI_CODE_HOME: path.join(root, "kimi-home"),
          KIMI_PLUGIN_CC_SKIP_VERSION_PROBE: "1",
          KIMI_MOCK_GRANDCHILD_PID_FILE: grandchildPidFile,
          KIMI_MOCK_GRANDCHILD_READY_FILE: grandchildReadyFile,
          KIMI_MOCK_GRANDCHILD_WRITE_FILE: grandchildWrites,
        },
        command: "bun",
        prefixArgs: ["run", processGroupGrandchildPath],
        executionPlan: testExecutionPlan("bun", ["run", processGroupGrandchildPath]),
        prompt: "x",
        signal: controller.signal,
        descendantIdentityCollector: async () => {
          grandchildPid = await waitForPidFile(grandchildPidFile, 1_000);
          await waitForReadableFile(grandchildReadyFile, 1_000);
          if (reportedIdentity === undefined) throw new Error("missing reported identity");
          return [reportedIdentity];
        },
        processIdentityReader: async (pid) => {
          if (reportedIdentity?.pid !== pid || Date.now() >= reportAliveUntil) return undefined;
          return reportedIdentity;
        },
        escalationMs: 50,
      });

      grandchildPid = await waitForPidFile(grandchildPidFile, 1_000);
      await waitForReadableFile(grandchildReadyFile, 1_000);
      reportedIdentity = {
        pid: grandchildPid,
        processGroupId: grandchildPid,
        startToken: "test:sticky-after-kill",
        state: "S",
      };
      reportAliveUntil = Date.now() + 3_000;
      const abortedAt = Date.now();
      controller.abort();
      const result = await runPromise;
      const elapsed = Date.now() - abortedAt;

      expect(result.aborted).toBe(true);
      // The caller still waits through the 50ms grace + 500ms observation,
      // but cannot be held until the fake reader clears at 3 seconds.
      expect(elapsed).toBeGreaterThanOrEqual(450);
      expect(elapsed).toBeLessThan(2_000);
    } finally {
      if (grandchildPid !== undefined) killPidAndGroup(grandchildPid);
      await cleanupTestPath(root);
    }
  });
});

describe("runCliPromptWithBudget", () => {
  test("returns the result when kimi finishes inside the budget", async () => {
    const root = await createTestPluginDataRoot("cli-budget-ok");
    try {
      const result = await runCliPromptWithBudget(
        mockOptions({
          cwd: root,
          records: [{ role: "assistant", content: "ok" }],
        }),
        2_000,
        "test.budget-ok",
      );
      expect(result.exitCode).toBe(0);
      expect(result.records).toHaveLength(1);
      expect(result.aborted).toBe(false);
    } finally {
      await cleanupTestPath(root);
    }
  });

  test.each([0, 9])("same-tick settlement preserves non-aborted exit %i", async (exitCode) => {
    const root = await createTestPluginDataRoot("cli-budget-same-tick");
    const budgetMs = 1_234_567;
    const realSetTimeout = globalThis.setTimeout;
    const realRemoveListener = AbortSignal.prototype.removeEventListener;
    let fireBudget: (() => void) | undefined;
    let fired = false;
    const timers = spyOn(globalThis, "setTimeout").mockImplementation(((callback: (...args: any[]) => void, ms?: number, ...args: any[]) => {
      if (ms === budgetMs) fireBudget = () => callback(...args);
      return realSetTimeout(callback, ms, ...args);
    }) as typeof setTimeout);
    // Deliver the budget callback after runCliPrompt removes its abort listener
    // at settlement, but before its promise resolves. No timing lottery or mock result.
    const listeners = spyOn(AbortSignal.prototype, "removeEventListener").mockImplementation(function (this: AbortSignal, ...args: Parameters<AbortSignal["removeEventListener"]>) {
      realRemoveListener.call(this, ...args);
      if (args[0] === "abort" && !fired && fireBudget) { fired = true; fireBudget(); }
    });
    try {
      const outcome = await runCliPromptWithBudget(mockOptions({
        cwd: root, records: [{ role: "assistant", content: "finished at boundary" }], exitCode,
      }), budgetMs, "test.same-tick").catch((error: unknown) => error);
      expect(fired).toBe(true);
      if (exitCode === 0) {
        expect(outcome).toMatchObject({ exitCode: 0, aborted: false, records: [{ role: "assistant", content: "finished at boundary" }] });
        expect(outcome).not.toBeInstanceOf(ResponseTimeoutError);
      } else {
        expect(outcome).toBeInstanceOf(ResponseTimeoutError);
        expect((outcome as ResponseTimeoutError).details.settled_post_abort).toBe(true);
        expect((outcome as ResponseTimeoutError).details.aborted).toBe(false);
        expect((outcome as ResponseTimeoutError).partialResult).toMatchObject({ exitCode, aborted: false });
      }
    } finally {
      listeners.mockRestore();
      timers.mockRestore();
      await cleanupTestPath(root);
    }
  });

  test("aborts the subprocess when the budget expires", async () => {
    const root = await createTestPluginDataRoot("cli-budget-timeout");
    try {
      // Mock holds for 5s; budget is 300ms — we should observe a
      // RESPONSE_TIMEOUT and the subprocess should be SIGTERMed.
      const start = Date.now();
      const error = await runCliPromptWithBudget(
        mockOptions({
          cwd: root,
          records: [{ role: "assistant", content: "late" }],
          delayMs: 5_000,
        }),
        300,
        "test.budget-timeout",
      ).catch((error: unknown) => error);
      expect(error).toBeInstanceOf(ResponseTimeoutError);
      const timeout = error as ResponseTimeoutError;
      expect(timeout.partialResult!.settledAt).toBeGreaterThanOrEqual(timeout.partialResult!.spawnedAt);
      expect(timeout.message).not.toContain("race");
      expect(timeout.partialResult?.records).toEqual([{ role: "assistant", content: "late" }]);
      expect(timeout.partialResult?.aborted).toBe(true);
      expect(timeout.details).toMatchObject({ budget_ms: 300, record_count: 1, partial_output_chars: 4, aborted: true, settled_post_abort: true });
      expect(JSON.stringify(timeout)).not.toContain("partialResult");
      expect(JSON.stringify(timeout.details)).not.toContain("late");
      expect(timeout).toMatchObject({
        code: "RESPONSE_TIMEOUT",
        stage: "test.budget-timeout",
      });
      const elapsed = Date.now() - start;
      // We must NOT wait for the full 5s delay — the controller must
      // have killed the subprocess. Allow generous slack for CI but
      // hard-bound at 2.5s so a regression where the timeout doesn't
      // kill the child surfaces obviously.
      expect(elapsed).toBeLessThan(2_500);
    } finally {
      await cleanupTestPath(root);
    }
  });

  test("does not surface RESPONSE_TIMEOUT until abort teardown is quiescent", async () => {
    const root = await createTestPluginDataRoot("cli-budget-quiescence-gate");
    let releaseCollector = () => {};
    let timedRun: ReturnType<typeof runCliPromptWithBudget> | undefined;
    try {
      let markCollectorStarted!: () => void;
      const collectorStarted = new Promise<void>((resolve) => {
        markCollectorStarted = resolve;
      });
      const collectorGate = new Promise<void>((resolve) => {
        releaseCollector = resolve;
      });

      timedRun = runCliPromptWithBudget(
        mockOptions({
          cwd: root,
          records: [{ role: "assistant", content: "late" }],
          delayMs: 5_000,
          descendantIdentityCollector: async () => {
            markCollectorStarted();
            await collectorGate;
            return [];
          },
          escalationMs: 25,
        }),
        25,
        "test.budget-quiescence",
      );
      let callerResumed = false;
      void timedRun.then(
        () => {
          callerResumed = true;
        },
        () => {
          callerResumed = true;
        },
      );

      await collectorStarted;
      await sleepMs(75);
      // This is the write-swarm boundary: its catch/patch capture must not run
      // while descendant collection or escalation is still outstanding.
      expect(callerResumed).toBe(false);

      releaseCollector();
      await expect(timedRun).rejects.toMatchObject({
        code: "RESPONSE_TIMEOUT",
        stage: "test.budget-quiescence",
      });
      expect(callerResumed).toBe(true);
    } finally {
      releaseCollector();
      await timedRun?.catch(() => undefined);
      await cleanupTestPath(root);
    }
  });

  test("timeout carries no partial result when owned teardown rejects", async () => {
    const root = await createTestPluginDataRoot("cli-budget-teardown-error");
    try {
      const error = await runCliPromptWithBudget(mockOptions({
        cwd: root,
        records: [{ role: "assistant", content: "not safe to publish" }],
        delayMs: 5_000,
        cancellationTeardownHook: async () => { throw new Error("forced teardown rejection"); },
      }), 300, "test.budget-teardown-error").catch((error: unknown) => error);
      expect(error).toBeInstanceOf(ResponseTimeoutError);
      const timeout = error as ResponseTimeoutError;
      expect(timeout.partialResult).toBeUndefined();
      expect(timeout.cause).toMatchObject({ code: "CLI_CANCELLATION_TEARDOWN_FAILED" });
      expect(timeout.details).toMatchObject({ budget_ms: 300, record_count: 0, partial_output_chars: 0, aborted: true });
    } finally {
      await cleanupTestPath(root);
    }
  });

  test("respects a caller-supplied pre-aborted signal", async () => {
    const root = await createTestPluginDataRoot("cli-budget-preabort");
    try {
      const controller = new AbortController();
      controller.abort();
      await expect(
        runCliPromptWithBudget(
          mockOptions({
            cwd: root,
            records: [{ role: "assistant", content: "x" }],
            signal: controller.signal,
          }),
          2_000,
          "test.budget-preabort",
        ),
      ).rejects.toMatchObject({ code: "CLI_ABORTED" });
    } finally {
      await cleanupTestPath(root);
    }
  });
});

test.each(["2.10.0", "2.10.1", "2.10.2", "2.11.0", "2.11.1", "2.12.0"])("managed %s children ignore ambient config watching without changing the host", (kimiVersion) => {
  const env = { KIMI_CODE_WATCH: "1" };
  const child = buildKimiCliEnvironment({
    cwd: process.cwd(), env,
    executionPlan: { ...testExecutionPlan("kimi"), kimiVersion },
    commandLabel: "review",
  });
  expect(child.KIMI_CODE_WATCH).toBe("0");
  expect(env.KIMI_CODE_WATCH).toBe("1");
});

describe("child environment names no launching host", () => {
  test("every hook enforces: the spawn exports no job-host identity", () => {
    const env = buildKimiCliEnvironment({
      cwd: process.cwd(),
      env: { KIMI_PLUGIN_CC_HOOK_SCRIPT: "/opt/kimi-plugin-cc/dist/hooks/approval-hook.js" },
      executionPlan: testExecutionPlan("kimi"),
      commandLabel: "review",
    });
    expect("KIMI_PLUGIN_CC_JOB_HOST" in env).toBe(false);
    expect("KIMI_PLUGIN_CC_JOB_HOOK" in env).toBe(false);
  });
});

describe("test-only hook delay never reaches a job's hook", () => {
  test("the spawn deletes an ambient KIMI_PLUGIN_CC_HOOK_TEST_DELAY_MS", () => {
    const env = buildKimiCliEnvironment({
      cwd: process.cwd(),
      env: { KIMI_PLUGIN_CC_HOOK_TEST_DELAY_MS: "60000" },
      executionPlan: testExecutionPlan("kimi"),
      commandLabel: "review",
    });
    expect("KIMI_PLUGIN_CC_HOOK_TEST_DELAY_MS" in env).toBe(false);
  });
});
