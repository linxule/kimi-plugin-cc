# Stock Kimi Code 2.12.0 — plugin 3.1.13

31 December 2026. **Certified for all seven operations:** ask, review, challenge, rescue, pursue, swarm and swarm-write. The [release table](../runtime/kimi-releases.ts) admits the exact version, not later patches or prereleases.

## Identity and source review

[Upstream source](https://github.com/MoonshotAI/kimi-code/tree/e5169a94aaa857c4c0267cef7597ba9b494e8586) at `e5169a94aaa857c4c0267cef7597ba9b494e8586`; [npm package](https://registry.npmjs.org/@moonshot-ai/kimi-code/2.12.0) published 30 December at 11:10:30 UTC. The npm launcher now imports a separate application. The integrity-checked archive and both executable components have these SHA-256 digests:

| File | SHA-256 |
| --- | --- |
| npm archive | `fbe99ca4097f0559e803e1b8d8a2ce302a4d2a221285e804f26e3d9bc988ffb7` |
| `dist/main.mjs` | `68b2fc1a09d2e7dccc552de3ea55907b73c0a8a304dc8af1f3b44dd22a8f599f` |
| `dist/app.mjs` | `6042b350dde24a92798e4e3359ebd645d3b545fbf2b522c3cee3de66a60a5139` |

The previous source checks reported twelve failing tests, including the missing release pins. Four independent reviews traced hooks and permissions, CLI startup, session and wire behavior, and swarm scheduling. The revised [scan](../tests/audit/v2-tag-scan.test.ts) verified [281 files](../tests/audit/pins-2.12.0.json) and passed 140 tests (2,035 assertions) against this tag. The 2.11.1 baseline passed 136 tests.

- The local executor still sends executable calls through the managed PreToolUse hook before the plan guard. JS hook registration and the virtual executor for external agents require separate KAP routes; neither is selected by managed print or idle ACP preparation. The plugin does not admit the new hook event names.
- With a relative `KIMI_CODE_CACHE_DIR`, even stock `--version` wrote into the checkout. Managed probes and jobs put this versioned cache under the selected Kimi home instead. This also keeps upstream pruning away from the inherited directory.
- Stock Bash can leave a detached output-file-backed command running when a session closes. The plugin sets `KIMI_CODE_BACKGROUND_KEEP_ALIVE_ON_EXIT=0` for jobs. This overrides ordinary user settings for both task sections, not organization policy. The bounded process settlement checks remain in force.
- Print now checks for unflushed journal writes on exit. In a paired metadata-change control, 2.12.0 restored all four records and 2.11.1 restored none. This is evidence for the tested case of [issue 7117](https://github.com/MoonshotAI/kimi-code/issues/7117), not a claim about every synced filesystem.

## Scripted controls on the stock binary

These runs used local disposable homes and workspaces, a loopback provider and one managed hook. They are separate from live model smoke.

- The plugin refused an active plan and a wrong-root resume. Stock print sent the active plan-file Write to the managed hook, which denied it. With the plan off, a Write was denied and EnterPlanMode was unavailable. No plan or workspace file was created. Malformed Read, a successful Read, Glob returning the actual fixture filename and a denied Write were checked on the corresponding tool-call IDs.
- The CLI and MCP each ran seven operations under strict admission, with no candidate override. Both recorded certified 2.12.0 plans and matching version markers. Rescue wrote to the fixture; write swarm returned a patch without applying it. Neither created the requested relative cache in the fixture.
- A 2.11.1 session resumed with its original ID and lineage. A mid-turn hook replacement did not load, and the next launch refused it. Watch-enabled stock print loaded the same replacement.
- When the provider rejected the goal, print exited 6 without announcing a session. The print job settled, but the goal was paused, not complete. The plugin restored only a uniquely matched own-prompt preview and left the session ID unset. Failed ask, review and rescue and an ask timeout also retained readable previews. Exit 6 can also mean an active goal at the print wait ceiling; the summary status takes precedence.
- A conflicting Stop hook blocked parallel read and write swarms before job creation or provider contact. Operator cancellation settled print, the worker and streams. After owner interruption, recovery refused a live owner and a different repository, then recovered the target patch repeatably without touching the sibling or applying the patch. A saved manual swarm mode did not imply live work.

## Bounded swarm

This release waits for the leader’s first output, completion or a ten-second warmup before starting siblings. It can return a final 429 without retrying every member. The contract is a cap on simultaneous child turns and settlement before return, not a fixed sequence of retries. Short overlap controls stream a token before holding the reply. The long controls hold the first three members silent and fail the fourth, measuring the gap on that member’s journal rather than total job time.

All 26 [stock cases](../tests/runtime/swarm-bounded-real.test.ts) passed on unchanged compiled code. Both recovery cases reached four simultaneous child turns. The failed member retried after 180,020 ms for rate limiting and 180,025 ms for context failure. The HTTP retry stayed open past the native three-second timeout until job teardown; a separate retry ran a SIGTERM-resistant test. Neither launched another wave. All four deliberate budget failures had the exact version marker in their streams, even though their job rows lacked a settled version.

Width one used a direct worker. Parallel tests covered oversized, mixed and nested requests, explicit background denial, promoted commands, TaskStop ownership, Auto Review and cancellation. The plugin did not write a TaskStop policy. The promoted commands finished inside their member runs and their writes appeared in the patch. In a separate rescue run with keep-alive requested in the environment and both config sections and print set to exit, a foreground timeout promoted a held command. The process received SIGTERM and was gone before the job returned. Its event log did not grow afterward.

## Integration checks

The default check passed 2,528 tests, skipped 197 and failed none. The source and opt-in stock runs above were separate. Packaging checks passed for the root and Codex distributions and the patched DSH host. The isolated npm consumer security check passed. The stock process controls ran on macOS, not Windows or Linux.

The authorized live wrapper ran once in candidate mode. All 499 input files matched the reviewed checkout. Both bundle digests matched before and after the run. **52 passed, two skipped, zero failed; 696 assertions, exit 0.** All 17 harness tests and 35 enabled cases matched the expected names. The two skips check a reduced certification scope that excludes swarm. The totals include scripted controls and do not count API calls.

The directed width-two test denied a three-entry call, then completed two waves with four children. With an ordinary prompt, two children covered five targets at width four. Live checks also covered session scope, read and write policies, TaskStop, TaskOutput, WebSearch with and without network permission, and installation into a disposable data root. No independent Kimi CLI was observed in 2,216 process samples. These results apply to the release candidate built from plugin 3.1.12 before the 3.1.13 version bump. They do not verify any installed host.
