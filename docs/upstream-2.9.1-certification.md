# Stock Kimi Code 2.9.1 — plugin 3.1.5

8 December 2026. Exact scope: ask, review, challenge, rescue, pursue, swarm and swarm-write. This record covers the [stock release tag](https://github.com/MoonshotAI/kimi-code/tree/7216a4ce554d24dc36c6584ff3a763d11369764c) and [npm package](https://www.npmjs.com/package/@moonshot-ai/kimi-code/v/2.9.1). SHA-256 of dist/main.mjs: `0161c51fdc97182ef956798ba042a264a0db16f9b4ef0d1803b2533a0a8ac8a7`.

Everything in the [2.9.0 record](upstream-2.9.0-certification.md) still holds: hook order, preflight, ACP preparation, Stop and recovery. This record covers only what 2.9.1 changes.

## What changed upstream

Five commits. Two scoped source surfaces changed: the tool executor and the loop/core layer. CLI print, hooks, plan and restore, bootstrap, fan-out, ACP and web activation, OS/remote/DI and journal framing are byte-identical.

- **Invalid tool arguments.** These are no longer retried inside the provider request. A malformed or non-object payload is rewritten to `{}` and carries `argumentsError`. The executor rejects it at `parse`, before the `validate` stage that runs the managed PreToolUse hook, and before execution. The result is a failed tool result on the original call ID. A valid object that fails its tool schema still reaches the hook at `validate`, and is then rejected in `prepare`, before `resolve` and execution. Retries now always use Retry-After or backoff.
- **Result content.** A settled result's text-only content is joined into a plain string. Before, it was a one-text-block array. A denial carries the same text. The escape monitor accepts both shapes.
- **Journal records.** `tool.call` records gain the optional `argumentsError` and `passthrough` fields. The resume plan-taint scan keys only on plan-record prefixes.
- **Other changes.** OpenAI-compatible passthrough fields now persist across follow-up requests. Tool parameter schemas without a `type` are normalized to an object. The hook still receives the parsed call arguments.

No new execution route or hook bypass. A malformed call can now appear in the stream as a failed result. Under a read-only label, the escape monitor may record it as a `mismatch`. That record is detection evidence and never fails a job.

## Evidence

- **Exact source.** Run `KIMI_CODE_SOURCE_TAG_DIR=<checkout> bun test tests/audit` against the [pinned files](../tests/audit/pins-2.9.1.json): 78 passes, 954 assertions. Of 183 files pinned at 2.9.0, 11 changed, and each was read. `core/src/llm/tool-arguments.ts` is newly pinned. A new premise test covers the malformed-call order, and the retry premise now branches on the audited invalid-argument retry tags. Controls at the current table: 2.9.0 has 77 passes / 935 assertions, and 2.8.1 and 2.8.0 have 76 passes / 908 assertions each. As a negative control, treating 2.9.0 as a no-retry release fails both new branches.
- **Exact binary.** Scripted loopback, empty homes, installed managed hook and production admission. All seven CLI and seven MCP operations recorded `kimi_version` 2.9.1, and model selection passed. Preflight refused an active plan, and the stock binary's plan-file Write reached the real read-only hook. The exact managed denial came back on that Write's own call ID, with no plan file written. Plan-off `EnterPlanMode` could not enter, and a wrong worktree was refused before any turn. Stop, suspended-owner Stop, interrupted-owner recovery and terminal-job MCP Stop settled the worker groups and streams, leaving no sibling or user-worktree changes. Recovery retained the patch. Bounded worker matrix: 23 passes, 138 assertions.
- **Argument control** (monitor, 2026-12-08). A malformed Read got the argument error on its own ID. A corrected Read ran on a new ID, and the extension field was retained.
- **Live candidate** (monitor, 2026-12-08): 49 passes, 4 skips, 0 failures, 660 assertions. No unrelated Kimi process was seen across the run.
- **Live production** on the same stock bundle with no candidate override: 49 passes, 4 skips, 0 failures, 660 assertions. Ran 12:20–12:31 UTC in a disposable home, using the read-only API credential. A 2-second process sampler saw only the smoke's own processes and a standing loopback browser bridge, with no unrelated Kimi session.
- **Full offline check:** 2,436 passes, 135 skips, 0 failures, 20,950 assertions. The generated-output drift gate is clean once outputs are staged, and a rebuild is byte-identical. Dependency audit, packaged host integrations (3.1.5 tarball, DSH boot and a live MCP tool call) and installed-consumer security checks passed.
- **Review.** Independent Codex and Kimi reviews of the upstream diff and of this change found no route to execution without the hook. Their accepted findings were tightened here: the plan-control assertion, the call-ID premise and the wording. A reviewer also reproduced two upstream behaviors in memory, not against a live provider. First, OpenAI-compatible extension fields that arrive after a tool call's naming chunk are dropped. Second, a response carrying only metadata can bypass the empty-response retry. The plugin then reports `ASK_EMPTY_OUTPUT`. Neither affects hook enforcement.
- The live matrices skip the same four checks as on 2.9.0: two narrowed-scope refusals that don't apply, WebSearch and the opt-in installer. These results make no claim about live WebSearch or live installation.
