# Stock Kimi Code 2.10.2 — plugin 3.1.10

22 December 2026. **All seven operations:** ask, review, challenge, rescue, pursue, swarm and swarm-write. [Release commit](https://github.com/MoonshotAI/kimi-code/tree/817e5b32b960ccadee1bf0bbd5aea499bd9f4fed) · [npm package](https://www.npmjs.com/package/@moonshot-ai/kimi-code/v/2.10.2) · SHA-256 of `dist/main.mjs`: `144765010c1b7dd46060cbd1a0516439cf0de55bc750a13542d07aeca59e4ca8`. Plugin 3.1.9 certified through [2.10.1](upstream-2.10.1-certification.md), not this patch.

## What changed

- **First turn.** Print subscribes to events and waits for loop readiness before submitting. A child checks cancellation again after that wait, before retrying or submitting. A fresh main agent without persisted state or an explicit binding can now pick up the default model. Activation still precedes dispatch. The managed hook, local root checks, plan refusal on resume and parallel swarm limits are unchanged.
- **Overflow.** With measured usage and fewer than 1,000 tokens left, an empty or thinking-only length stop can trigger compaction instead of another ordinary retry. This does not change the stream format. The Anthropic adapter also preserves marked redacted thinking blocks on replay. That conclusion comes from source review, not a live Anthropic test.
- **Tool discovery.** A description-only update no longer triggers the same tool reminder. No change to tool execution policy was needed. Of 215 pinned files, seven changed. Comparing the complete lists caught changes in tool selection, main-agent binding and child startup outside the prior audit paths.

## Evidence

**Source.** The old scanner had no 2.10.2 pins and chose older checks for three contracts. Both 2.10.1 and 2.10.2 use the composed session policy, local ACP binding and outbox shutdown paths. Earlier tags retain their checks. The [scanner](../tests/audit/v2-tag-scan.test.ts) now checks the new dispatch order too. With the production row, 104 tests passed (1,283 assertions).

**Stock binary with a scripted loopback provider.**

- A server ready after 700 ms was listed before the first request. With a 16.5-second startup delay, the first request arrived after about six seconds, before discovery finished, on both 2.10.1 and 2.10.2. The two-second loop barrier is not an end-to-end deadline. A separate 1.2-second server timeout also allowed the turn to proceed. Each completed turn produced one denied Write on its own call ID and no file. Cancellation during startup made no model request and left no MCP child.
- At 999 tokens remaining, both empty and thinking-only length stops caused one compaction before the denied Write. At 1,000 both retried without compaction. Persistent overflow stopped after three compactions without a Write.
- All 23 bounded-swarm cases passed. The rate-limit and context recovery cases each took about 198 seconds and peaked at four children under a cap of four. A matching external Stop hook still prevented parallel read and write launches before model work.
- Strict CLI and MCP each exercised all seven operations using the rebuilt production table. The plugin refused an active plan and a mismatched root. Resuming from 2.10.1 retained the session ID and job lineage. A config edit did not load a late hook; the next launch refused it. Operator Stop settled processes and streams. Repeated interrupted-owner recovery returned the same checked patch and preserved the sibling job and user tree.

**Candidate smoke.** The exclusive run on the same CLI digest recorded 49 passes, four skips and no failures (665 assertions). No independent Kimi job appeared in 1,961 process samples including preflight. The two restricted-scope refusal cases, WebSearch and installer were skipped. The goal lane was scripted. The only production runtime change is the exact release row, including its bundled copies. The production checks above used local fixtures, not a second live run. No existing CLI pin changes automatically.
