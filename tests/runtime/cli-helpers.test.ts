import { describe, expect, test } from "bun:test";

import { mkdir, readFile, realpath, writeFile } from "node:fs/promises";
import path from "node:path";

import {
  assertCliResultSuccess,
  reassembleProseFromRecords,
  restoreSessionPreview,
  warnIfSessionIdMissing,
  type UnfinishedRun,
} from "../../runtime/commands/cli-helpers.js";
import { RuntimeError } from "../../runtime/errors.js";
import { ResponseTimeoutError, type CliClientResult } from "../../runtime/cli-client.js";
import { promptMetadataText } from "../../runtime/session-title.js";
import type { StreamJsonRecord } from "../../runtime/stream-json.js";
import { cleanupTestPath, createTestPluginDataRoot } from "../helpers/test-env.js";

// Minimal stderr stub that captures writes — avoids spinning up real
// process.stderr in tests and lets us assert on the message bytes.
function createStderrStub(): { written: string[]; stream: NodeJS.WriteStream } {
  const written: string[] = [];
  const stream = {
    write: (chunk: string | Uint8Array) => {
      written.push(typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8"));
      return true;
    },
  } as unknown as NodeJS.WriteStream;
  return { written, stream };
}

describe("reassembleProseFromRecords", () => {
  test("concatenates assistant content in order", () => {
    const records: StreamJsonRecord[] = [
      { role: "assistant", content: "Hello, " },
      { role: "assistant", content: "world." },
    ];
    expect(reassembleProseFromRecords(records)).toBe("Hello, world.");
  });

  test("skips tool result records", () => {
    const records: StreamJsonRecord[] = [
      { role: "assistant", content: "Reading file. " },
      { role: "tool", tool_call_id: "abc", content: "<file contents>" },
      { role: "assistant", content: "Done." },
    ];
    expect(reassembleProseFromRecords(records)).toBe("Reading file. Done.");
  });

  test("skips assistant records that are tool_calls without content", () => {
    const records: StreamJsonRecord[] = [
      { role: "assistant", content: "Checking. " },
      {
        role: "assistant",
        tool_calls: [
          { type: "function", id: "x", function: { name: "Read", arguments: "{}" } },
        ],
      },
      { role: "assistant", content: "Done." },
    ];
    expect(reassembleProseFromRecords(records)).toBe("Checking. Done.");
  });

  test("returns empty string for empty input", () => {
    expect(reassembleProseFromRecords([])).toBe("");
  });

  test("preserves whitespace within content fragments", () => {
    const records: StreamJsonRecord[] = [
      { role: "assistant", content: "Line one\n" },
      { role: "assistant", content: "Line two\n\n" },
      { role: "assistant", content: "  indented" },
    ];
    expect(reassembleProseFromRecords(records)).toBe("Line one\nLine two\n\n  indented");
  });

  test("fragmented JSON across multiple assistant records reassembles to parseable JSON", () => {
    // review_gate parses the concatenated finalText as JSON. If kimi
    // streams the JSON across multiple records (token-by-token), the
    // helper must concatenate them WITHOUT introducing separators so
    // the resulting string is still valid JSON. Regression test for
    // the Codex finding (reports/18-pr2-codex-adversarial.md).
    const records: StreamJsonRecord[] = [
      { role: "assistant", content: '{"decision":"' },
      { role: "assistant", content: 'BLOCK","confidence":"high",' },
      { role: "assistant", content: '"summary":"reassembled across fragments",' },
      { role: "assistant", content: '"issues":[]}' },
    ];
    const reassembled = reassembleProseFromRecords(records);
    expect(() => JSON.parse(reassembled)).not.toThrow();
    const parsed = JSON.parse(reassembled) as { decision: string; summary: string };
    expect(parsed.decision).toBe("BLOCK");
    expect(parsed.summary).toBe("reassembled across fragments");
  });
});

describe("assertCliResultSuccess", () => {
  function makeResult(overrides: Partial<CliClientResult>): CliClientResult {
    return {
      sessionId: undefined,
      spawnedAt: 0, settledAt: 1,
      records: [],
      malformed: [],
      stderrTail: "",
      exitCode: 0,
      signal: null,
      aborted: false,
      observedEngine: "native-v2",
      ...overrides,
    };
  }

  test("returns normally on exit 0, non-aborted", () => {
    expect(() => assertCliResultSuccess(makeResult({}), "ask.runtime")).not.toThrow();
  });

  test("throws CLI_ABORTED when aborted", () => {
    try {
      assertCliResultSuccess(makeResult({ aborted: true, exitCode: 143, signal: "SIGTERM" }), "ask.runtime");
      throw new Error("should have thrown");
    } catch (err) {
      expect(err).toBeInstanceOf(RuntimeError);
      const re = err as RuntimeError;
      expect(re.code).toBe("CLI_ABORTED");
      expect(re.stage).toBe("ask.runtime");
      expect(re.details.signal).toBe("SIGTERM");
    }
  });

  test("throws CLI_NONZERO_EXIT on non-zero exit code", () => {
    try {
      assertCliResultSuccess(makeResult({ exitCode: 1, stderrTail: "Error: kimi failed" }), "review.runtime");
      throw new Error("should have thrown");
    } catch (err) {
      expect(err).toBeInstanceOf(RuntimeError);
      const re = err as RuntimeError;
      expect(re.code).toBe("CLI_NONZERO_EXIT");
      expect(re.stage).toBe("review.runtime");
      expect(re.message).toContain("exited with code 1");
      expect(re.message).toContain("Error: kimi failed");
    }
  });

  test("CLI_NONZERO_EXIT message handles empty stderr gracefully", () => {
    try {
      assertCliResultSuccess(makeResult({ exitCode: 2 }), "challenge.runtime");
      throw new Error("should have thrown");
    } catch (err) {
      const re = err as RuntimeError;
      expect(re.message).toContain("exited with code 2");
      expect(re.message.endsWith(".")).toBe(true);
    }
  });

  test("CLI_NONZERO_EXIT details capture record/malformed counts", () => {
    const result = makeResult({
      exitCode: 1,
      records: [{ role: "assistant", content: "partial" }],
      malformed: [{ line: "bad", reason: "json parse" }],
    });
    try {
      assertCliResultSuccess(result, "ask.runtime");
      throw new Error("should have thrown");
    } catch (err) {
      const re = err as RuntimeError;
      expect(re.details.record_count).toBe(1);
      expect(re.details.malformed_count).toBe(1);
    }
  });

  test("aborted check beats non-zero exit check (cancellation surfaced first)", () => {
    try {
      assertCliResultSuccess(makeResult({ aborted: true, exitCode: 143 }), "ask.runtime");
      throw new Error("should have thrown");
    } catch (err) {
      expect((err as RuntimeError).code).toBe("CLI_ABORTED");
    }
  });
});

describe("warnIfSessionIdMissing", () => {
  function makeResult(overrides: Partial<CliClientResult>): CliClientResult {
    return {
      sessionId: undefined,
      spawnedAt: 0, settledAt: 1,
      records: [],
      malformed: [],
      stderrTail: "",
      exitCode: 0,
      signal: null,
      aborted: false,
      observedEngine: "native-v2",
      ...overrides,
    };
  }

  test("emits no stderr when sessionId is a non-empty UUID", () => {
    const stub = createStderrStub();
    warnIfSessionIdMissing(
      makeResult({ sessionId: "session_38462d24-786a-474c-a813-5ad8d89e305e" }),
      "review",
      "job-uuid-123",
      stub.stream,
    );
    expect(stub.written).toEqual([]);
  });

  test("writes a loud warning when sessionId is undefined", () => {
    const stub = createStderrStub();
    warnIfSessionIdMissing(makeResult({ sessionId: undefined }), "ask", "job-uuid-456", stub.stream);
    expect(stub.written.length).toBe(1);
    const msg = stub.written[0]!;
    expect(msg).toContain("[ask]");
    expect(msg).toContain("job-uuid-456");
    expect(msg).toContain("Resume will not work for this job");
    expect(msg).toContain("Replay from the stored stream log is unaffected");
    expect(msg).toContain("session.resume_hint");
    expect(msg).not.toContain("Resume and replay will not work");
  });

  test("writes a loud warning when sessionId is the empty string (alpha.4 finding #3 lock)", () => {
    // Empty-string capture is the case Kimi Round 1 #3 flagged — the
    // helper's length check must catch it independent of the outer
    // SQLite-update gate in the call sites.
    const stub = createStderrStub();
    warnIfSessionIdMissing(makeResult({ sessionId: "" }), "rescue", "job-uuid-789", stub.stream);
    expect(stub.written.length).toBe(1);
    expect(stub.written[0]).toContain("[rescue]");
    expect(stub.written[0]).toContain("job-uuid-789");
  });

  test("commandLabel propagates verbatim — review / challenge / ask / rescue all carry through", () => {
    for (const label of ["review", "challenge", "ask", "rescue"] as const) {
      const stub = createStderrStub();
      warnIfSessionIdMissing(makeResult({ sessionId: undefined }), label, "job-id", stub.stream);
      expect(stub.written[0]).toContain(`[${label}]`);
    }
  });
});

describe("restoreSessionPreview", () => {
  const submitted = "Answer directly in free-form prose.\n\nUser question:\n\nWhere are sessions stored?";
  const raw = "Where are sessions stored?";
  const title = "Kimi Ask: Where are sessions stored?";
  const id = "session_11111111-2222-4333-8444-555555555555";
  const stored = promptMetadataText(submitted)!;

  // A session as Kimi 2.11.0 print leaves it once its turn has started.
  async function fixture(run: (context: {
    home: string; statePath: string;
    restore: (overrides?: Partial<UnfinishedRun>, rowSessionId?: string | null, preview?: { env: NodeJS.ProcessEnv; cwd: string }) => Promise<void>;
  }) => Promise<void>) {
    const home = await createTestPluginDataRoot("restore-session-preview");
    try {
      const cwd = await realpath(home);
      const sessionDir = path.join(home, "sessions", "wd_fixture", id);
      await mkdir(path.join(sessionDir, "agents", "main"), { recursive: true });
      const spawnedAt = Date.now() - 1_000;
      const statePath = path.join(sessionDir, "state.json");
      await writeFile(statePath, JSON.stringify({ id, version: 2, cwd, createdAt: spawnedAt + 100,
        title: stored.slice(0, 200), titleKind: "replaceable", lastPrompt: stored }));
      await writeFile(path.join(sessionDir, "agents", "main", "wire.jsonl"),
        `${JSON.stringify({ type: "context.append_message", message: { role: "user", content: [{ type: "text", text: submitted }] } })}\n`);
      await writeFile(path.join(home, "session_index.jsonl"), `${JSON.stringify({ sessionId: id, sessionDir, workDir: cwd })}\n`);
      const job = { job_id: "job-restore", cwd, kimi_session_id: null } as unknown as UnfinishedRun["job"];
      const settled = { spawnedAt, settledAt: Date.now() + 1_000, exitCode: 1, records: [] } as unknown as CliClientResult;
      const restore = (overrides: Partial<UnfinishedRun> = {}, rowSessionId: string | null = null,
        preview: { env: NodeJS.ProcessEnv; cwd: string } = { env: { KIMI_CODE_HOME: home }, cwd }) =>
        restoreSessionPreview(
          { ...preview, promptText: raw, title },
          { submitted, job, settled, failure: new RuntimeError("CLI_NONZERO_EXIT", "exit 1", "ask.runtime"),
            store: { getJob: () => ({ ...job, kimi_session_id: rowSessionId }), hasSessionId: () => false, hasUnboundTwin: () => false } as unknown as UnfinishedRun["store"],
            ...overrides });
      await run({ home, statePath, restore });
    } finally { await cleanupTestPath(home); }
  }
  const read = async (statePath: string) => JSON.parse(await readFile(statePath, "utf8")) as Record<string, unknown>;
  const restored = { lastPrompt: raw, title, titleKind: "replaceable" };
  const untouched = { lastPrompt: stored, title: stored.slice(0, 200) };

  test("finds a fresh session print never announced by the prompt its journal opens with", async () => {
    await fixture(async ({ statePath, restore }) => {
      await restore();
      expect(await read(statePath)).toMatchObject(restored);
    });
  });

  test("uses the timeout's partial result when the client returned none", async () => {
    await fixture(async ({ statePath, restore }) => {
      const partial = { spawnedAt: Date.now() - 1_000, settledAt: Date.now() + 1_000, records: [] } as unknown as CliClientResult;
      await restore({ settled: undefined, failure: new ResponseTimeoutError(1_000, "ask.prompt", "ask", partial) });
      expect(await read(statePath)).toMatchObject(restored);
    });
  });

  test("uses the job row's session without a lookup", async () => {
    await fixture(async ({ statePath, restore }) => {
      await restore({ settled: { spawnedAt: 0, settledAt: 0, records: [] } as unknown as CliClientResult }, id);
      expect(await read(statePath)).toMatchObject(restored);
    });
  });

  test("a run whose print returned no result changes nothing, whatever session its job row names", async () => {
    await fixture(async ({ statePath, restore }) => {
      await restore({ settled: undefined }, id);
      expect(await read(statePath)).toMatchObject(untouched);
    });
  });

  test("another job with the same prompt and no recorded session stops the lookup", async () => {
    await fixture(async ({ statePath, restore }) => {
      await restore({ store: { getJob: () => null, hasSessionId: () => false, hasUnboundTwin: () => true } as unknown as UnfinishedRun["store"] });
      expect(await read(statePath)).toMatchObject(untouched);
    });
  });

  test("resolves a relative Kimi home against the print's working directory, not the job's", async () => {
    await fixture(async ({ home, statePath, restore }) => {
      const job = { job_id: "job-restore", cwd: path.dirname(home), kimi_session_id: null } as unknown as UnfinishedRun["job"];
      await restore({ job }, null, { env: { KIMI_CODE_HOME: "." }, cwd: home });
      expect(await read(statePath)).toMatchObject(restored);
    });
  });

  test("a run that submitted a different prompt, or whose window the session predates, changes nothing", async () => {
    await fixture(async ({ statePath, restore }) => {
      await restore({ submitted: "Another run's prompt, long enough that only an exact journal match could bind it." });
      await restore({ settled: { spawnedAt: Date.now() + 60_000, settledAt: Date.now() + 120_000 } as unknown as CliClientResult });
      await restore({ settled: undefined });
      expect(await read(statePath)).toMatchObject(untouched);
    });
  });

  test.each([
    ["a cancellation teardown failure", new RuntimeError("CLI_CANCELLATION_TEARDOWN_FAILED", "teardown", "cli-client.cancellation")],
    ["an unsettled bounded swarm", new RuntimeError("CLI_PROCESS_SETTLEMENT_FAILED", "settlement", "cli-client.settlement")],
    ["a budget expiry wrapping an unverified cleanup", new ResponseTimeoutError(1_000, "swarm.prompt", "swarm", undefined,
      new RuntimeError("OTHER", "cleanup", "cli-client.teardown", { details: { process_cleanup_unverified: true } }))],
  ])("leaves the session to a Kimi process that may still be alive: %s", async (_label, failure) => {
    await fixture(async ({ statePath, restore }) => {
      await restore({ failure }, id);
      expect(await read(statePath)).toMatchObject(untouched);
    });
  });

  test("never throws into the failure path", async () => {
    await fixture(async ({ statePath, restore }) => {
      await restore({ store: { getJob: () => { throw new Error("store closed"); } } as unknown as UnfinishedRun["store"] });
      expect(await read(statePath)).toMatchObject(untouched);
    });
  });
});
