# Stock Kimi Code 2.9.0 — plugin 3.1.4

5 December 2026. Exact scope: ask, review, challenge, rescue, pursue, swarm and swarm-write. This record covers the [stock release tag](https://github.com/MoonshotAI/kimi-code/tree/914549ff404ade6c8ff5d55ad23c8d9c4fbf3e58) and [npm package](https://www.npmjs.com/package/@moonshot-ai/kimi-code/v/2.9.0). SHA-256 of dist/main.mjs: `eaafdaec8630b4fdaf7e7c4ca65a36f9a2957680c3b3ab9c106790e6f4ed84e8`.

## What the plugin relies on

- The external PreToolUse hook runs before the plan guard. Fresh print cancels a default plan before work. Resume still requires a clean journal, exact session identity and a matching local root, including project placement when the binding is implicit. Fresh local print passes the execution cwd explicitly.
- Stock can apply other hooks' input changes after a check. Preflight inspects user, enabled-plugin and managed configuration, refusing competing PreToolUse handlers and policies that suppress the installed hook. A one-text-block result is evidence only for the matching tool call and exact denial. Credential and personal configuration files are not test fixtures.
- Parallel jobs create an idle native swarm using stdio ACP, not the 2.8 web lifecycle. Only the preparer requests swarm mode. It selects the model, closes and settles; the plugin verifies the local session, manual mode and absence of work, restricts native backgrounding and binds policy before resuming print. Single-worker behavior, wave limits and allowlists are unchanged.
- Stop must end owned work; it need not clear the saved swarm mode. Capture waits for verified process settlement. Recovery must refuse a conflicting owner or workspace, preserve sibling jobs and return the same captured patch on retry. See [recovery](swarm-recovery.md). Unlisted releases may inherit stricter local checks, not swarm, write, network or result-format certification.

## Evidence

- Exact source: `KIMI_CODE_SOURCE_TAG_DIR=<checkout> bun test tests/audit`, [pinned files](../tests/audit/pins-2.9.0.json), 69 passes / 876 assertions. Both 2.8 control tags: 68 / 849 each.
- Exact binary, scripted loopback, empty homes, installed managed hook and production admission: seven CLI and seven MCP operations; model selection; armed plan-file Write denied, plan-off entry refused, wrong-root resume rejected. Bounded worker matrix: 23 passes / 138 assertions. Stop, suspended-owner Stop, owner SIGKILL and terminal-job MCP Stop settled the worker groups and streams, with no sibling or user-worktree changes. Recovery retained a repeatable partial patch.
- Harness corrections: share the installation data root with each launch; observe the real hook's stdin for WaitFor without registering another hook. Prefer host ripgrep to an npm shim for the Grep/Glob fixture. The denial and real filename assertions remain mandatory.
- Live candidate on the stock binary: 49 passes / 4 skips / 0 failures, 660 assertions. Unrelated jobs started after its idle preflight, so the candidate is not proof of exclusivity.
- Live production on the same stock bundle, no candidate override: 49 passes / 4 skips / 0 failures, 660 assertions. Completed 2026-12-05 13:44 UTC in a disposable home. An earlier production run was interrupted by the concurrency watcher; only the completed run counts. The operator permitted independent jobs to overlap for this release only.
- Both live matrices skipped the two inapplicable narrowed-scope refusals, WebSearch (not offered by the empty seed) and opt-in binary installation. FetchURL and the separate package and installer tests passed. No claim of live WebSearch, live installation or host-cache validation.
- Full offline check: 2,435 passes / 127 skips / 0 failures. Dependency audit, packaged host integrations and installed-consumer security checks passed.
