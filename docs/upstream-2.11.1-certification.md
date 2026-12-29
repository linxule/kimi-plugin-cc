# Stock Kimi Code 2.11.1 — plugin 3.1.12

29 December 2026. **Certified for all seven operations:** ask, review, challenge, rescue, pursue, swarm and swarm-write.

- [Upstream tag](https://github.com/MoonshotAI/kimi-code/releases/tag/%40moonshot-ai%2Fkimi-code%402.11.1) at [`bb7aaadbc5bc666ec0753274acc8097ed8203462`](https://github.com/MoonshotAI/kimi-code/tree/bb7aaadbc5bc666ec0753274acc8097ed8203462).
- [npm package](https://registry.npmjs.org/@moonshot-ai/kimi-code/2.11.1) published 27 December at 08:08:13 UTC. The cached `dist/main.mjs` matched the file in the integrity-checked npm archive. SHA-256: `bbb02168aadb468d9021451514de22f756431fc29dbc7de024ce88b4679d4f16`.

## What changed

[Upstream PR 7334](https://github.com/MoonshotAI/kimi-code/pull/7334) moved instructions about when to delegate out of two stock templates. The main agent now adds the paragraphs to the system prompt and the singular `Agent` tool description when the resolved model name is `k3.1-pro` or `k3.1-pro-highspeed`. Each insertion needs its own text anchor and skips an existing copy. The resolver does not strip instructions from a saved profile. This may change what a model attempts. It does not change the tools available, their schemas or the hook's authority.

Four independent source reviews covered hooks, stream records, CLI options and counterexamples. Only `agent/loop/loopService.ts` changed among the 234 previous pins. The [237 current pins](../tests/audit/pins-2.11.1.json) also cover the resolver and both templates, including the moved `features/subagent/tools/agent/agent.md` missed by the old audit paths. The [source scan](../tests/audit/v2-tag-scan.test.ts) passed 127 tests with 1,778 assertions against the exact tag, including checks that read earlier certified tags.

**The launcher needed a fix.** With two disposable sessions in one directory, stock print resumed the ID given to `-r` alone. With an attached `-S<other-id>` before it, stock print resumed the other session. The old plugin accepted that prefix, so the session it checked could differ from the one Kimi opened. This was an existing custom launcher issue, not a change to prompt parsing in 2.11.1. The [shared prefix check](../runtime/kimi-command.ts) now rejects attached reserved options, prompt sources and worktree selectors. Tests cover JSON and plain prefixes, the final pre-spawn check and an ordinary Node shim.

## Stock binary, scripted provider

These controls used disposable homes and repositories outside synced folders, a loopback provider and the actual managed hook. [Upstream issue 7117](https://github.com/MoonshotAI/kimi-code/issues/7117) concerns metadata changes to journals. Passing on local storage does not establish a fix for that issue.

- Captured requests for four fresh model configurations. Both guidance paragraphs appeared once for each named model and neither appeared for `fixture` or `kimi-for-coding`. All four requests had the same 23 tool names and schemas. Each forced `Agent` call got the hook's denial on its own ID. No child journal appeared.
- The compiled plugin preflight rejected an ACP session with an active plan. Direct stock print on that session sent the plan-file Write to the hook, which denied it. With plan off, a normal Write was denied and `EnterPlanMode` was unavailable before the hook. Neither control wrote a plan or workspace file. The same preflight rejected a mismatched root without changing session metadata.
- A malformed Read got a parse rejection, a valid Read returned the fixture text, Glob returned the actual filename and a read-only Write got a managed denial. The checks matched tool results by call ID.
- CLI and MCP each ran all seven operations under strict admission, without candidate registration. The job rows recorded certified plans, session IDs and matching 2.11.1 versions. Rescue wrote inside the fixture. The write swarm returned a patch without applying it.
- A 2.11.0 session resumed on 2.11.1 with the same ID and job lineage. Replacing the sole hook definition mid-turn had no effect on the managed process and the next launch refused it. Direct stock print with watching enabled loaded the change. Failed ask, review, rescue and pursue turns and a timed-out ask retained readable previews.
- The plugin rejected a matching external Stop hook declaration before creating a parallel read or write job, opening a session or contacting the provider. Operator cancellation settled the print process, worker and streams. Recovery after an owner interruption refused a live owner and another repository, then recovered the target patch repeatably, leaving the sibling job and fixture checkout unchanged. The saved session still had manual swarm mode; no owned work remained.

## Bounded swarm and task ownership

All 26 [stock swarm controls](../tests/runtime/swarm-bounded-real.test.ts) passed (156 assertions). The tests used the same binary digest and certified plans. All 26 streams reported 2.11.1. The four deliberate budget expirations failed their jobs as intended, before a settled result could populate the database's observed-version field.

- At width one, a direct worker ran without delegation. Parallel read and write waves had real child journals. Nested delegation stayed off even for a custom profile exposing `AgentSwarm`. The two recovery tests ran past the 180-second interval after a 429 and a context error. Neither exceeded width four.
- With a native three-second child timeout, two held retries timed out. Both turns and HTTP requests ended before the next wave. In a separate retry running a test command, the turn ended but the subprocess ignored the stop signal. It was still running during both next-wave requests and for about 12 seconds after print exited. With the plugin's timeout override, neither held case reached the next wave. The whole-job budget ended the run and the checks found no held response or live tracked process before provider teardown.
- The plugin wrote no native tool policy. When a foreground Bash task moved to the background, the worker held its slot while the task was pending. A write worker could stop its own command, not its sibling's. In the stop control a process ignored the signal and kept writing during the next wave. The patch included those late writes. The limit counts Kimi child turns, not operating-system processes.
- With Auto Review enabled, the reviewer received the two Bash calls the hook allowed. One ran and the reviewer denied the other. The hook-denied call never reached the reviewer.

## Live smoke and release checks

The authorized wrapper ran once in candidate mode on an isolated copy with the proposed exact row already present. All 497 input paths matched the reviewed candidate. Registering an existing row did not add a release; the separate strict CLI and MCP checks above exercised admission without the test map.

The smoke finished with **52 passed, two skipped and zero failed** (696 assertions, exit 0). All 17 harness tests and 35 enabled cases passed. The two skips test refusals on a release certified without swarm. These are test counts, not a count of provider requests. The process watcher found no independent Kimi job in 2,288 samples, with no sampling errors.

- At width two, the hook denied one three-entry call before any child started. Two subsequent waves each ran two children. With the normal prompt, three children handled five targets in one wave (peak three, limit four). Every target had a single child author and appeared in the patch. The coordinator edited none. Both width-one cases had no children. The write-swarm check left the user fixture unchanged and removed its worktree.
- WebSearch returned a result with `--network` and got a managed denial without it. Glob had to return the target filename. Grep could return that filename or the matching fixture text. The installer downloaded 2.11.1 into its own temporary data root and an ask job ran that binary.
- The read-only, rescue, pursue, resume, root and session-scope checks passed. The repeated goal-denial test used a scripted provider; its high turn count does not measure live-model activity.

The frozen install and `bun run check` passed (2,524 tests passed, 188 skipped, none failed). The source, stock and live checks above ran separately. The real Linux descendant test did not run on this Mac. The dependency audit, isolated consumer check and package checks passed, including the root and Codex distributions, MCP and the DSH host. The release changes the plugin version and distribution metadata, not the tested CLI admission, execution or hook logic. Updating the plugin does not change an existing CLI pin.
