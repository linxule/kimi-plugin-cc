# Stock Kimi Code 2.11.0 — plugin 3.1.10

24 December 2026. **All seven operations:** ask, review, challenge, rescue, pursue, swarm and swarm-write. [Release commit](https://github.com/MoonshotAI/kimi-code/tree/5ee2c92e37516b7cb4dbc3315d1e6de9959caee2) · [npm package](https://www.npmjs.com/package/@moonshot-ai/kimi-code/v/2.11.0) · SHA-256 of `dist/main.mjs`: `b4b085fa27eb02f8917804cf4ce614ecaac916fea847e72b04f2dbec3727f71c`. Plugin 3.1.9 certified through [2.10.1](upstream-2.10.1-certification.md), not [2.10.2](upstream-2.10.2-certification.md) or this release.

The live smoke passed on the release tree with the stock binary: 49 passed, four skipped, none failed. It has to run from a checkout outside any synced folder; the reason is the first finding below.

## What changed

- **Tool pipeline.** Upstream replaced the before-execute emitter with one executor per agent and fixed phases: `validating`, tool preparation, `starting`, `permitting`, `beforeExecute`, execute. The PreToolUse listener, where the managed hook runs, is the one `validating` implementer and the only participant that rewrites arguments; preflight already refuses any other PreToolUse handler. No later participant returns a rewrite: their return types admit only a rejection, and the scanner pins who they are. The emitter's `allow()` and `skipPermitting` no longer exist. A plan-file Write is approved inside `permitting`, after the hook, and only while plan mode is armed.
- **Auto review.** A new experimental reviewer, off by default, sends Bash and MCP calls to a model inside `permitting`. It sees only calls the hook already allowed and in print can only deny them. The plugin leaves it as you set it.
- **Background Bash.** Kimi no longer requires `TaskStop` before a Bash command can move to the background. Through 2.10.2 the plugin disabled `TaskStop` in a parallel swarm's session to keep worker commands in the foreground. That no longer has any effect, so on 2.11.0 the plugin writes no tool policy. A command that outlasts its foreground timeout keeps running, as Kimi is configured to do, and Kimi keeps that worker's run open until the command ends. The worker stays counted against `--max-concurrency` for that time. The hook still denies explicit background Bash in a parallel swarm, and `TaskStop` under every label.
- **Prompt argument.** `-p` now takes an optional value, so a prompt starting with `-` would be parsed as options. The plugin refuses such a prompt before spawn (`CLI_PROMPT_UNBOUND`). Every command's prompt starts with fixed text, so no request is refused.
- **Session preview and title.** Print now stores the prompt it was given as the session's preview and, for an untitled session, its title when the turn starts. For a plugin run that is the plugin's internal prompt. A completed run already replaced both with your request. A run that fails, times out or is cancelled now does the same, and only where the stored text is that run's own prompt. On earlier releases such a session is left exactly as Kimi wrote it.
- **Waiting on tasks.** New sessions no longer offer `WaitFor`. `TaskOutput` with a `timeout` waits instead, for up to 25 minutes. Both stay allowed under every label: neither can start or stop a task.
- **Layout.** Subagent, task, MCP, compaction and plugin code moved under `features/`. Of the 215 files pinned at 2.10.2, 101 are unchanged, 109 changed (18 at new paths) and five were deleted. With 24 files added, 234 are pinned.

## The two findings in the monitor report

The daily monitor reported two regressions in parallel swarms and advised against adopting 2.11.0.

**Kimi rejected its own session journals as stale.** This came from where the fixtures were, plus a real upstream defect. 2.11.0 identifies a journal by device, inode and its modification and change times in nanoseconds. The monitor's fixtures were under iCloud Drive, whose file provider changes a file's change time shortly after it is written. Kimi then treats its own journal as changed by another client. With the home under iCloud Drive a sampler recorded six such changes and a two-wave swarm failed with `session.stale`. The same run outside any synced folder recorded none and passed. No control below, with fixtures outside synced folders, logged a stale-journal or write-guard message. Kimi's default home is not in a synced folder. The defect is that a metadata-only change makes print drop journal records and still exit 0. Writing an extended attribute on the journal every 40 ms reproduced it: 15 of 39 records reached disk, none of the four tool calls, and the exit code was 0. It is drafted for MoonshotAI/kimi-code and has not been filed. The plugin's own live smoke met the same defect when run from a checkout in iCloud Drive, because the harness keeps its temporary Kimi homes under the checkout.

**A timed-out foreground Bash detached despite the swarm policy.** This is the Background Bash change above. The policy can no longer prevent it, and the concurrency limit holds without it.

## Evidence

**Source.** Four reviewers read the changed surfaces and two more read the changed pinned files the first four had not read in full. The lead checked each claim the certification rests on against the source or a run. The [scanner](../tests/audit/v2-tag-scan.test.ts) keeps its earlier checks for earlier tags and adds 2.11.0 checks for the executor phases, the participants at each phase, the single argument rewriter, final approvals, the experimental flag list, auto review, unconditional Bash promotion, the member-run gate, the goal prompt and the retired `WaitFor`. On a pristine checkout of the tag, 111 tests passed (1,496 assertions), including the per-release suite. On the 2.10.2 tree the same 49 checks passed as before the change (870 assertions).

**Outside review.** Kimi and Grok each read the plugin's changes; Codex was not available. Each traced the concurrency claim through the 2.11.0 source and found nothing against it. What they did find is fixed in this tree. A session is no longer looked up by its opening prompt while another job in the same repository, running the same prompt, has not recorded its own session. The display fix does nothing when Kimi never ran. A relative Kimi home resolves against the print's directory. The scanner's participant census covers every package print loads, and its check that no tool hook is paused now rests on every tool hook being registered blocking. Kimi then read those fixes. The failed-run controls, the promoted-timeout case and the seven-operation CLI control were run again afterwards.

**Stock binary with a scripted loopback provider.** Fixtures were outside any synced folder. The plugin's production release table decided the mechanics.

- All 23 bounded-swarm cases passed (138 assertions). No parallel case wrote a tool policy. With two workers each running a command past its foreground timeout, the second wave started only after both first-wave runs had ended. The rate-limit and context recovery cases took about 201 and 206 seconds under a cap of four.
- With plan mode armed, the plugin refused the session, and a plan-file Write sent straight to the stock binary reached the read-only hook and was denied on its own call ID. No plan file was written. `EnterPlanMode` did not resolve with plan mode off.
- CLI and MCP each ran all seven operations. A matching external `Stop` hook stopped parallel read and write launches before any model request.
- A session created on 2.10.1 resumed on 2.11.0 with its ID and job lineage. A config edit did not load a late hook, and the next launch refused it.
- Operator Stop settled processes and streams. Interrupted-owner recovery returned the checked patch and left the sibling job and the user tree unchanged.
- Stock 2.11.0, run directly with a provider that rejects the request, stored the prompt as preview and title and announced no session ID. After a failed ask, review, rescue and pursue, and after an ask that ran out of budget, the session showed the request and the fallback title. The failed jobs stored no session ID.
- On certified 2.10.1, eight bounded cases passed and every parallel case still wrote the `TaskStop` policy. After the same failed and timed-out jobs the sessions were as Kimi left them.

**Live smoke.** Production mode, the stock binary at the digest above, an API key with an empty seed home, run from a clone of the release tree outside any synced folder. 49 passed, four skipped and none failed (664 assertions) in 622 seconds, and Kimi printed no stale-journal or write-guard message. The four skips are the two refusal cases that apply only to a release certified without swarm, the WebSearch lane, which has no search endpoint on this route, and the installer lane. The goal lane was scripted. Read and write swarms ran real children: five targets at width four ran five children in two waves and peaked at three. A rescue started a background test run and waited nine seconds for it with `TaskOutput`; nothing was stopped.

The same smoke was first run from the checkout in iCloud Drive, where 11 of 53 failed. Eight were swarm and session-log lanes. One of them captured Kimi's own `write guard declined` and `was updated by another client`, and all eight passed from the clone. The other three were the waiting lanes, which asked for `WaitFor`; they now ask for the tool each release offers. Between the two runs only those three lanes and documentation changed.

**Repository gate.** `bun run check` passed as one command on the release tree: build, contract size, generated surfaces, typecheck, the full suite (2,486 passed, 168 skipped, none failed) and the drift gate. `bun run check:package`, `bun audit` and the consumer-security check passed.

## Not done

- A control with `auto_review` switched on.
- The WebSearch and installer lanes of the live smoke.
- The upstream report on journal loss is drafted and not filed.
