# Recovering an interrupted swarm

To stop a running swarm normally, run `scripts/companion.sh job cancel <job-id>` in your terminal or call `kimi_job({ action: "cancel", job_id: "..." })` over MCP. The compatibility alias `scripts/companion.sh cancel <job-id>` also works. Normal cancellation stops the active processes without starting a new cleanup server, while a hard `SIGKILL` skips cleanup entirely.

For certified `2.8.0` and newer swarms, job status includes a durable `swarm_recovery` record. This record stores the resolved home and workspace, companion identity, launch intent, verified process identities, and session identity. It never stores web tokens, credentials, prompts, or config contents, and on 2.8 it commits the session ID before enabling swarm mode. When `--max-concurrency` is `1`, the plugin runs one direct worker without swarm activation. Its record tracks that worker's processes and has no session to deactivate.

Certified versions with [`acp-preparation`](../runtime/kimi-releases.ts) record ACP preparation intent before spawning the preparer. Recovery settles only the recorded job; it never starts a web server to turn off a saved session. A saved session may still be a swarm after Stop. A stopped job must have no owned work running. If the owner does not respond to Stop, cancellation uses the same identity-checked recovery path; if the owner died independently, recovery reports an interrupted job rather than successful completion.

A worker can exit before the plugin reads its process identity. Once such a launch settles, the record shows it with `rootUnidentified: true` and no identities, and the job keeps the worker's own result. On macOS and Linux, the plugin settles it only when 4 things hold: its own child handle reported the exit, it saw the worker's output pipes close, no process it had seen is still alive, and the operating system reports no process left in the worker's own process group. Until then each check is refused and retried. The teardown deadline bounds the retries; if none succeeds, settlement fails as before, the launch stays pending, and a write swarm captures no patch. Recovery finishes a settled launch of this kind without signalling anything, and refuses one that never settled.

Parallel sessions on `2.8.0` through `2.10.2` keep their `TaskStop`-disabled policy after completion or recovery. Recovery does not remove that policy. On `2.11.0`, `2.11.1` and `2.12.0` the plugin writes no such policy. Certification covers the managed job lifecycle rather than interactive resumption of historical swarm sessions in another client.

Recovery resolves the real path of `record.cwd` only when deactivating a session through symlinked parent directories. Ownership, workspace, and patch checks still enforce the original recorded path alias.

## Preview and apply recovery

Run recovery from the original repository using the same plugin data root and Kimi home:

```sh
scripts/companion.sh job recover-swarm <job-id>
scripts/companion.sh job recover-swarm <job-id> --apply
```

Over MCP, call `kimi_job({ action: "recover_swarm", job_id: "..." })` to preview, then add `apply: true` to execute recovery. The CLI compatibility alias `scripts/companion.sh recover-swarm <job-id> [--apply]` also works.

Preview mode never signals processes, edits sessions, or captures patches. When you pass `--apply` or `apply: true`, recovery follows 4 steps in order.

1. It confirms that the original companion process has exited and acquires an atomic, identity-checked recovery claim. A second recovery cannot race an active one, and a later recovery replaces a crashed owner through compare-and-swap.
2. It revalidates recorded processes and process groups, stopping only verified identities and never signaling a guessed PID or unverified group. If it finds an unknown surviving group member, a changed group, an incomplete probe, or an unrecorded launch, it refuses recovery.
3. If 2.8.x session deactivation is pending, it verifies the exact certified CLI and managed PreToolUse hook, then starts one bounded `kimi web --json` lifecycle. It sets `swarm_mode: false`, verifies the WebSocket subscription state, local environment binding, and `swarm_mode.exit` journal entry, and confirms process quiescence. It never resumes a prompt, calls a model, installs hooks, or retries failed cleanup automatically.
4. For a retained write-swarm worktree, it captures an untruncated binary patch without applying the patch or deleting the worktree. The recovery output prints both the patch path and worktree path so you can inspect them.

Each recovery run uses a 30-second cancellation timeout with bounded identity probes and normal teardown. Interrupting recovery preserves its recovery journal, and running recovery again on an already recovered job succeeds as a no-op. Terminal job outcomes (`failed`, `cancelled`, or `completed`) never change, while an abandoned `running` job moves to `failed`. The plugin tracks recovery status separately from job success.

## Limits and manual inspection

Keep 5 boundaries in mind when inspecting or recovering an interrupted swarm:

- a hard kill between process spawn and identity capture leaves an unrecorded launch that `--apply` refuses to guess
- jobs that failed or stopped before saving a recovery record cannot use automatic recovery
- Windows supports preview mode only and refuses `--apply` because it lacks durable process-identity verification
- a changed Kimi home, missing worktree or uncertain process identity causes recovery to refuse and preserve evidence
- the plugin never deletes abandoned worktrees by age, so you can inspect and recover them before removing them manually

Only a pending web deactivation requires another Kimi launch and revalidates the hook and CLI. ACP settlement does not relaunch Kimi. For web deactivation, if `setup --install-kimi` or `KIMI_PLUGIN_CC_KIMI_BIN` changes the selected Kimi binary after launch, select the job's recorded binary again before running `--apply`. Never bypass the hook or kill processes by name to force recovery.

Recovery relies on the same local, host-owned SQLite database used for execution plans. It does not protect against an untrusted local database, and Git patch capture retains the repository trust boundary in [the safety guide](safety.md).
