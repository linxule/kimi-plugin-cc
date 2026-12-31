# A practical guide to native Kimi Code

[Install the official skill](../README.md#start-with-the-official-skill) · [Read Moonshot's skill](https://code.kimi.ai/kimi-code/skills/use-kimi-code.md) · [Remove the plugin](#remove-the-plugin)

The examples below use **Kimi Code 2.12.0**. For other versions, check `kimi --help` and the [current upstream documentation](https://github.com/MoonshotAI/kimi-code/tree/main/docs/en). You can run the terminal recipes without installing any skill.

## What the official skill supports

Moonshot's [`use-kimi-code` skill](https://code.kimi.ai/kimi-code/skills/use-kimi-code.md) is a short set of instructions for the **calling agent**. It teaches the host when to invoke print mode, how to find Desktop or a local web server, and where to read that server's live interfaces. It is not a background service, a model subscription or a separate permissions system.

- **One answer:** ask the host to call Kimi once and compare its answer with the evidence. Use the [reader example](#review-a-diff-without-shell-or-edit-tools) for a constrained review.
- **Ongoing collaboration:** hand off a brief, return to a named session, queue a follow-up, or steer an active turn. Say whether you want a new perspective or the original session.
- **Session management:** ask for a list of sessions in the current workspace, including titles and IDs. For example: “Find my three design discussions, suggest clearer titles and show the proposed changes before renaming anything.”
- **Parallel or long-running work:** the host can inspect progress through KAP. Swarm and Tower are features of Kimi Code itself, not extra commands installed by the skill.

**If nothing happens:** start a new host conversation and ask it to confirm it can see `use-kimi-code` and run `kimi --version`. For KAP, check that Desktop and the host use the same local Kimi home and project. A remote or sandboxed host may not see your desktop server. If your editor supports [ACP](https://github.com/MoonshotAI/kimi-code/blob/main/docs/en/reference/kimi-acp.md), use its Kimi integration for editor-driven work instead.

## What changes for existing integrations

| Plugin workflow | Native starting point | What you still own |
| --- | --- | --- |
| `kimi_read` · ask, review, challenge | Print with a fresh agent profile, or discuss in a KAP session | Choose the exact input or diff. An agent profile limits tools, not file paths. |
| `kimi_read` · swarm | Enable Swarm and ask Kimi to partition independent items | Check child access, concurrency, failures and missing outputs. |
| `kimi_write` · rescue, pursue | Interactive Kimi in a separate checkout; [goal mode](https://github.com/MoonshotAI/kimi-code/blob/main/docs/en/guides/interaction.md#goal-mode) for a longer objective | Pick the allowed changes, stopping point, tests and Git workflow. The plugin's write restrictions don't transfer. |
| `kimi_write` · swarm patch | Use a separate worktree and inspect the resulting diff | No equivalent managed guarantee of an unapplied patch on cancellation. Tower can commit and merge. |
| `kimi_job` | KAP sessions, task IDs and task output | Save IDs, final results and recovery information. A completed turn is not proof that a task succeeded. |
| `kimi_setup` | [Kimi Code setup](https://github.com/MoonshotAI/kimi-code/blob/main/docs/en/guides/getting-started.md), `kimi --version` and `kimi doctor` | Choose the installation, provider and model. This does not install or validate the old hook. |

A client that can **only** call stdio MCP tools cannot switch by installing a Markdown skill. Keep the [last release](https://github.com/linxule/kimi-plugin-cc/releases/tag/v3.1.13) for that integration or move the workflow to a host with CLI or local API access.

If you keep the plugin, keep track of **both versions**. v3.1.13 was certified through Kimi Code 2.12.0. On unlisted plain 2.x versions above 2.8.0, ask/review/challenge may run with a warning. Writes, swarms and `--network` require an exact certification. Strict mode rejects all unlisted versions. See the [compatibility table](migration.md).

## One-off questions and batches

Use [print mode](https://github.com/MoonshotAI/kimi-code/blob/main/docs/en/reference/kimi-command.md#print-mode) when you need one answer and no mid-run intervention. It runs unattended and can automatically execute shell commands and edit files.

```sh
kimi -p "Explain the difference between a queue and a stack in two sentences."
```

For a script, redirect the final answer to a file. Use `--output-format stream-json` if you need structured events instead. Keep diagnostics separate from the answer. Save the session ID if you may want to continue. Don't publish raw logs.

For batches, use a fresh invocation per input, without `--continue`. Stage just the relevant material, run the restricted profile below and keep one output file per item. Your runner now owns time limits, parallelism and retries. Compare the number of usable outputs with the number of inputs. Don't count an interrupted or empty item as a completed review.

## Review a diff without shell or edit tools

The host can generate the diff, so Kimi does not need shell access. Save [reader.md](../examples/reader.md) ([raw file](https://raw.githubusercontent.com/linxule/kimi-plugin-cc/main/examples/reader.md)) outside your project. Its entire tool allowlist is `Read`, `Grep` and `Glob`.

From the repository you want to review, set `reader` to the absolute path of the saved file. This example reviews **staged changes only**:

```sh
reader=/absolute/path/to/reader.md
(
  set -e
  input=$(mktemp -d)
  git diff --cached --no-ext-diff --no-textconv > "$input/change.diff"
  if [ ! -s "$input/change.diff" ]; then
    echo "Nothing staged. Stage a change or use git diff HEAD for tracked changes."
    exit 1
  fi
  printf 'Review input: %s\n' "$input"
  cd "$input"
  kimi --agent-file "$reader" -p "Read change.diff. Report concrete regressions with file and line evidence. If none, say so."
)
```

Use `git diff HEAD` instead of `git diff --cached` to include unstaged tracked changes. Neither includes untracked files. Remove the temporary diff when finished. To review a document, run the same `kimi --agent-file` command from its directory and name the document instead.

**What the profile does:** in an isolated 2.12.0 print run with scripted model responses, the default agent read a file, wrote another and ran a shell command. With this profile, the same read succeeded and both the write and shell calls were rejected by Kimi's tool policy.

**What it doesn't do:** the temporary directory is not a sandbox. The reader can access other readable paths. This example does not reproduce `--read-root`, network policy or a swarm's child restrictions. A profile starts a new session; you cannot add `--agent-file` to a resume command to retrofit restrictions. See [custom agents](https://github.com/MoonshotAI/kimi-code/blob/main/docs/en/customization/agents.md#agent-file-format).

## Hand off and return

Use [Kimi Agent Protocol (KAP)](https://github.com/MoonshotAI/kimi-code/blob/main/docs/en/customization/other-agents.md) when you want another agent to work with the same Kimi conversation. Open Desktop first for a visible handoff. Otherwise the skill can discover an existing local server or start a temporary `kimi web` server.

Give your host three things: the **workspace**, the **question** and what to **bring back**. Here are prompts to adapt.

**Hand off a project.**

> Use `use-kimi-code` to start a Kimi Desktop session in this repository. Pass the original objective, the files changed and the failed test. Ask for two plausible causes and one check that separates them. Give me the session ID, project path and answer. Don't start implementation.

**Return after working in Desktop.**

> Read Kimi session `<session_id>` in this project. Summarize only what's new since `<last_turn_id>`. Check whether anything is still running or waiting for my input. Don't send another prompt yet.

**Test an idea over several turns.**

> Use that same session. Ask Kimi to challenge the proposed fix. Give it the failing example and ask what evidence would change its view. Stop after two exchanges or when the disagreement is resolved. Report the evidence and any remaining disagreement.

**Ask for fresh eyes.**

> Start a separate session with the original question and the same input files. Don't include the previous answer. Compare the two reviews only after the new review comes back.

For a simple CLI follow-up, set `session_id` to the native ID and use `kimi --session "$session_id"` in the same Kimi home. A plugin job ID is not a Kimi session ID. Check the original job status for its associated session. A hidden CLI session may not appear in Desktop's list. Check the workspace and ID before creating a duplicate. Avoid sending concurrent prompts from two hosts.

### Watching a background task

> Use `use-kimi-code` to check `<session_id>` and task `<task_id>`. Show the last output and whether it is running, waiting, stopped, failed or complete. Don't rerun it. Verify the expected result file before reporting success.

A shell command can outlive the turn that launched it. Save the **task ID** while the task is visible. An empty active list doesn't tell you how it ended. In a 2.12.0 test, a known ID recovered retained output after a clean server restart. Don't rely on indefinite retention. Keep the server running during background work and stop only processes you started.

If your host is implementing a client, follow the [official discovery steps](https://github.com/MoonshotAI/kimi-code/blob/main/skills/use-kimi-code/SKILL.md) and read the running server's `/api/v1/kap.md`, `/openapi.json` and `/asyncapi.json`. Keep the local token out of prompts and logs. Use the installed server's API rather than copying requests from another release.

## Parallel work

**Swarm: many independent items.** In Kimi Code, use `/swarm` to enable it. Ask Kimi to use [AgentSwarm](https://github.com/MoonshotAI/kimi-code/blob/e5169a94aaa857c4c0267cef7597ba9b494e8586/docs/en/reference/tools.md#L117-L139). The Kimi agent dispatches workers. KAP lets a host coordinate the session and inspect child histories; the skill itself isn't the scheduler.

> Review the three API proposals independently, one worker per proposal. For each, return a failure case and a test. Keep the proposal IDs in the results. List incomplete workers separately and return their IDs so we can follow up.

**Tower: coordinated Git work.** [Tower is experimental](https://github.com/MoonshotAI/kimi-code/blob/main/docs/en/guides/tower.md). In 2.12.0, `KIMI_CODE_EXPERIMENTAL_TOWER=1 kimi` enables the experiment for that process. In an existing session, use `/tower on` and `/tower status`. Start in a disposable repository if you're exploring. A survey is informational; build missions use branches, worktrees, commits, reviews and merges. Workers can run without individual prompts. Turning off Tower does not stop existing workers or clean up worktrees.

If you need a patch **without merging**, use a separate worktree instead. Inspect `git status --short` there and review `git diff --binary HEAD` before exporting it. That diff omits untracked files and changes already committed on the branch. Check those separately. Keep the worktree until you have verified the patch.

## Remove the plugin

You don't have to remove anything to try the official skill. When you're ready:

1. **Finish or recover existing jobs.** From the original project, use the installed companion's `job list`, `job status <job-id>` and `job result <job-id>`. Save results and patches. For interrupted swarms, [preview recovery](swarm-recovery.md) before applying it. The native skill doesn't import the plugin database.
2. **Check for other hosts.** If another client still uses this plugin with the same Kimi home, keep the shared hook and its installation. Remove only the unwanted host entry. Check whether a shared registration serves multiple agents.
3. **When the last host is finished**, remove the managed hook **before** uninstalling the package. Use the same Kimi home and plugin data location as setup. Run **one** of these, not both:

   ```sh
   # From the plugin directory:
   ./scripts/companion.sh setup --uninstall

   # Or, for the npm CLI on PATH:
   kimi-companion setup --uninstall
   ```

   If you used the old npm guide's dedicated prefix, the executable is `~/.local/share/kimi-plugin-cc-pkg/node_modules/.bin/kimi-companion`. Hook removal is a CLI action, not a `kimi_setup` MCP action. It doesn't uninstall native Kimi Code.
4. **Remove the host integration** using the matching entry below. Reload the host, confirm the old tools are gone and try the official skill in a new conversation.

| Installed through | Remove the matching registration |
| --- | --- |
| Claude Code | `claude plugin uninstall kimi@kimi-marketplace --keep-data` (use the original scope). For a direct `--plugin-dir` launch, omit that option instead. |
| Codex | `codex plugin remove kimi@kimi-marketplace` |
| Antigravity | Remove the plugin link or copy you added under `~/.gemini/config/plugins/kimi`, not the source directory it points to. |
| DeepSeek Harness | `dsh plugin --profile web remove kimi-plugin-cc`, replacing `web` with the installed profile. |
| Magpie / other MCP clients | For the original Magpie registration use `magpie library mcp rm kimi` only if that entry belongs to this plugin. Otherwise remove the matching `companion.sh mcp` entry in your client. |
| npm | Unregister the host first. For the original prefix, run `npm uninstall --prefix ~/.local/share/kimi-plugin-cc-pkg kimi-plugin-cc`. |

If the host already removed the companion, use the matching [published release](https://github.com/linxule/kimi-plugin-cc/releases/tag/v3.1.13) to access the uninstall command. Don't delete your Kimi home or plugin data directory to remove a hook. They can contain sessions, results and job records.

[Back to the migration overview](../README.md) · [Original multilingual manual](https://github.com/linxule/kimi-plugin-cc/blob/v3.1.13/README.md)
