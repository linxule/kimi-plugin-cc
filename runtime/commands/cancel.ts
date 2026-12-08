import { runRecoverSwarm } from "./recover-swarm.js";
import { RuntimeError } from "../errors.js";
import { resolveRepoIdentity } from "../git.js";
import { isPidAlive, killPid, lineagePhase, markJobCancelled, sweepStaleJobs } from "../jobs.js";
import { JobStore, withJobStore } from "../job-store.js";
import { ensurePluginPaths, resolvePluginPaths } from "../paths.js";
import { parseJobLookupArgs } from "../parsing.js";
import { revalidateProcessIdentities, type ProcessIdentity } from "../process-tree.js";
import { getManagedCommandConfig } from "./registry.js";
import type { CommandContext } from "../types.js";
import { sleep } from "../util.js";

export async function runCancel(argv: string[], context: CommandContext): Promise<string> {
  const parsed = parseJobLookupArgs(argv);
  const paths = resolvePluginPaths(context.env);
  await ensurePluginPaths(paths);
  const repoIdentity = await resolveRepoIdentity(context.cwd);
  const store = new JobStore(paths);

  try {
    const isMcpCancel =
      context.mcpCompanionIdentity !== undefined || context.mcpKimiIdentity !== undefined ||
      context.bindMcpKimiIdentity !== undefined;
    await sweepStaleJobs(
      store,
      paths,
      isMcpCancel ? { repoId: repoIdentity.repoId, workspaceCwd: context.cwd } : undefined,
    );

    const job = parsed.jobId
      ? store.getJob(parsed.jobId)
      : store.findLatestJob({
          repoId: repoIdentity.repoId,
          commandType: parsed.type,
          runningOnly: true,
        });

    if (!job) {
      throw new RuntimeError("JOB_NOT_FOUND", "No running job was found to cancel.", "cancel.lookup");
    }

    const recovery = store.getSwarmRecovery(job.job_id)?.record;
    if (job.status !== "running" && !(recovery?.settlementOnly && !recovery.complete)) {
      return `${JSON.stringify(
        {
          job_id: job.job_id,
          status: job.status,
          message: "cancel is a no-op for terminal jobs.",
        },
        null,
        2,
      )}\n`;
    }

    // Bound against this row: a Kimi PID published after an earlier MCP
    // snapshot would otherwise meet that snapshot's null identity and refuse.
    const mcpKimiIdentity = context.bindMcpKimiIdentity
      ? await context.bindMcpKimiIdentity(store, job)
      : context.mcpKimiIdentity;
    if (store.getMcpTask(job.job_id) &&
      (context.mcpCompanionIdentity === undefined || mcpKimiIdentity === undefined)) {
      throw new RuntimeError(
        "MCP_CANCEL_REQUIRES_BINDING",
        `MCP job ${job.job_id} requires MCP job-control cancellation with recorded identities; use tasks/cancel or kimi_job (action: "cancel").`,
        "mcp.cancel",
      );
    }

    const settleStoppedSwarm = async () => {
      if (!recovery?.owner) throw new RuntimeError("SWARM_RECOVERY_REQUIRED", "No verified swarm owner.", "cancel.settlement");
      const deadline = Date.now() + 4000;
      while (true) {
        const current = store.getSwarmRecovery(job.job_id)?.record;
        if (current?.complete && store.getJob(job.job_id)?.status !== "running") break;
        const live = await revalidateProcessIdentities([recovery.owner]);
        if (!live.complete || live.groupChanged?.length) throw new RuntimeError("SWARM_RECOVERY_REQUIRED", "Cannot verify swarm owner identity.", "cancel.settlement");
        if (!live.identities.length) {
          if (!current?.owner) throw new RuntimeError("SWARM_RECOVERY_REQUIRED", "No current swarm recovery owner.", "cancel.settlement");
          const owner = current.owner;
          if (store.getMcpTask(job.job_id)) {
            const boundOwner = context.mcpCompanionIdentity;
            if (!boundOwner || boundOwner.pid !== owner.pid || boundOwner.startToken !== owner.startToken ||
                boundOwner.processGroupId !== owner.processGroupId) {
              throw new RuntimeError("MCP_PROCESS_IDENTITY_MISMATCH", "The MCP task does not identify this swarm's recorded owner.", "cancel.settlement");
            }
            // Validate the captured worker against the durable identities even when the owner is gone.
            const boundKimi = mcpKimiIdentity;
            if (!boundKimi && current.launches.some(launch => launch.kind === "print" && !launch.quiescent && launch.identities.length > 0)) {
              throw new RuntimeError("CANCEL_NOT_SUPPORTED", "The MCP task has no captured identity for the unsettled print process.", "cancel.settlement");
            }
            if (boundKimi && !current.launches.some(launch => launch.kind === "print" && launch.identities.some(id =>
              id.pid === boundKimi.pid && id.processGroupId === boundKimi.processGroupId && id.startToken === boundKimi.startToken))) {
              throw new RuntimeError("MCP_PROCESS_IDENTITY_MISMATCH", "The MCP task does not identify this swarm's recorded print process.", "cancel.settlement");
            }
          }
          await runRecoverSwarm([job.job_id, "--apply"], context, true);
          break;
        }
        if (Date.now() >= deadline) throw new RuntimeError("SWARM_RECOVERY_REQUIRED", "Swarm owner has not settled; cancellation is not confirmed.", "cancel.settlement");
        await sleep(50);
      }
      return JSON.stringify({ job_id: job.job_id, status: store.getJob(job.job_id)?.status, message: "Swarm processes settled." }) + "\n";
    };
    if (recovery?.settlementOnly && job.status !== "running") return await settleStoppedSwarm();
    if (recovery) {
      const identity = recovery.owner;
      const verified = identity && identity.pid === job.pid ? await revalidateProcessIdentities([identity]) : undefined;
      if (recovery.settlementOnly && verified?.complete && !verified.groupChanged?.length && verified.identities.length === 0) return await settleStoppedSwarm();
      if (!verified?.complete || verified.groupChanged?.length || verified.identities.length !== 1) {
        throw new RuntimeError("SWARM_RECOVERY_REQUIRED", `Recorded swarm ownership is no longer live or verifiable. Preview companion.sh recover-swarm ${job.job_id}; no process was signalled.`, "cancel.identity");
      }
    }

    if (job.pid === null && job.kimi_pid === null) {
      throw new RuntimeError(
        "CANCEL_NOT_SUPPORTED",
        `Job ${job.job_id} does not have a recorded process id to cancel.`,
        "cancel.runtime",
      );
    }

    if (job.command_type === ("review_gate" as string)) {
      let preMarkError: unknown;
      try {
        await withJobStore(paths, async (preMarkStore) => {
          await markJobCancelled(
            preMarkStore,
            paths,
            job,
            "review_gate cancelled by user request.",
            new RuntimeError(
              "REVIEW_GATE_CANCELLED",
              "review_gate cancelled by user request.",
              "cancel.runtime",
            ),
          );
        });
      } catch (error) {
        preMarkError = error;
      }

      await assertMcpCompanionIdentity(job, context.mcpCompanionIdentity);
      signalJobProcesses(job, "SIGTERM");
      await sleep(1_000);
      if (hasLiveRecordedProcess(job)) {
        signalJobProcesses(job, "SIGKILL");
      }

      if (preMarkError) {
        throw preMarkError;
      }

      return `${JSON.stringify(
        {
          job_id: job.job_id,
          status: "cancelled",
          message: "review_gate cancelled; SIGTERM→SIGKILL escalation completed.",
        },
        null,
        2,
      )}\n`;
    }

    await assertMcpCompanionIdentity(job, context.mcpCompanionIdentity);
    await assertMcpKimiIdentity(job, mcpKimiIdentity);
    if (recovery) await assertMcpCompanionIdentity(job, recovery.owner);
    // The live swarm owner owns child teardown, including web phases after print exit.
    signalJobProcesses(job, "SIGTERM", { companion: true, kimi: !recovery });

    const cancelled = await waitForCancellation(paths, job.job_id);
    if (cancelled) {
      if (recovery?.settlementOnly) return await settleStoppedSwarm();
      return `${JSON.stringify(
        {
          job_id: cancelled.job_id,
          status: cancelled.status,
          message: "Cancellation completed.",
        },
        null,
        2,
      )}\n`;
    }

    const companionMatches = await assertMcpCompanionIdentity(job, recovery ? recovery.owner : context.mcpCompanionIdentity, true);
    const kimiMatches = await assertMcpKimiIdentity(job, mcpKimiIdentity, true);
    if (companionMatches || kimiMatches) {
      signalJobProcesses(job, "SIGKILL", { companion: companionMatches, kimi: !recovery && kimiMatches });
    }

    if (recovery?.settlementOnly) return await settleStoppedSwarm();
    await withJobStore(paths, async (forcedStore) => {
      const current = forcedStore.getJob(job.job_id);
      if (current?.status === "running") {
        await markJobCancelled(
          forcedStore,
          paths,
          current,
          "Job was force-cancelled after recorded process termination.",
          undefined,
          lineagePhase(current, "cancelled"),
        );
      }
    });

    return `${JSON.stringify(
      {
        job_id: job.job_id,
        status: "cancelled",
        message: "Cancellation escalated to worker termination.",
      },
      null,
      2,
    )}\n`;
  } finally {
    store.close();
  }
}

async function assertMcpCompanionIdentity(
  job: { pid: number | null },
  expected: ProcessIdentity | null | undefined,
  allowMissing = false,
): Promise<boolean> {
  return assertMcpProcessIdentity(job.pid, expected, "companion", allowMissing);
}

async function assertMcpKimiIdentity(
  job: { kimi_pid: number | null },
  expected: ProcessIdentity | null | undefined,
  allowMissing = false,
): Promise<boolean> {
  return assertMcpProcessIdentity(job.kimi_pid, expected, "Kimi", allowMissing);
}

async function assertMcpProcessIdentity(
  actualPid: number | null,
  expected: ProcessIdentity | null | undefined,
  label: string,
  allowMissing: boolean,
): Promise<boolean> {
  if (expected === undefined) return true;
  if (expected === null) {
    if (actualPid === null) return false;
    throw new RuntimeError(
      "CANCEL_NOT_SUPPORTED",
      `MCP job ${actualPid} has no verified ${label} identity; refusing PID-only cancellation.`,
      "mcp.cancel",
    );
  }
  if (actualPid !== expected.pid) {
    throw new RuntimeError(
      "MCP_PROCESS_IDENTITY_MISMATCH",
      `The recorded ${label} process identity no longer matches; no signal was sent.`,
      "mcp.cancel",
    );
  }
  const validation = await revalidateProcessIdentities([expected]);
  if (!validation.complete) {
    throw new RuntimeError(
      "MCP_PROCESS_IDENTITY_UNAVAILABLE",
      `The ${label} identity probe was inconclusive; no further signal was sent and the job was not changed.`,
      "mcp.cancel",
    );
  }
  const matches = validation.identities.length > 0;
  if (!matches && !allowMissing) {
    throw new RuntimeError(
      "MCP_PROCESS_IDENTITY_MISMATCH",
      `The recorded ${label} process identity no longer matches; no signal was sent.`,
      "mcp.cancel",
    );
  }
  return matches;
}

function signalJobProcesses(
  job: { pid: number | null; kimi_pid: number | null },
  signal: NodeJS.Signals,
  include: { companion: boolean; kimi: boolean } = { companion: true, kimi: true },
): void {
  const pids = new Set<number>();
  if (include.companion && job.pid !== null) pids.add(job.pid);
  if (include.kimi && job.kimi_pid !== null) pids.add(job.kimi_pid);

  for (const pid of pids) killPid(pid, signal);
}

async function waitForCancellation(paths: ReturnType<typeof resolvePluginPaths>, jobId: string) {
  const deadline = Date.now() + 4_000;

  while (Date.now() < deadline) {
    const store = new JobStore(paths);
    try {
      const current = store.getJob(jobId);
      if (current && current.status !== "running") {
        return current;
      }
      if (current && !hasLiveRecordedProcess(current)) {
        return null;
      }
    } finally {
      store.close();
    }

    await sleep(200);
  }

  return null;
}

function hasLiveRecordedProcess(job: { pid: number | null; kimi_pid: number | null }): boolean {
  return (job.pid !== null && isPidAlive(job.pid)) || (job.kimi_pid !== null && job.kimi_pid !== job.pid && isPidAlive(job.kimi_pid));
}
