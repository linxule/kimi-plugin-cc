// Native-v2 pre-spawn safety preflight.
//
// Why this module exists:
//
//   kimi-code 0.42.0 removed the legacy-v1 engine. agent-core-v2's ONLY
//   chain-breaking `event.allow()` is the plan-file guard
//   (features/plan/planService.ts:110), and it fires only while plan mode is
//   ACTIVE. Plan mode can arm in a plugin-spawned `kimi -p` session in exactly
//   three ways:
//     A. `default_plan_mode = true` in <KIMI_CODE_HOME>/config.toml, read ONCE
//        inside sessions.create() (single user file; no env, argv or project
//        overlay; invalid values fall back to false upstream);
//     B. the EnterPlanMode tool (already hook-denied for every label);
//     C. resuming a session whose agent wire journal holds a durable
//        `plan_mode.enter` record (restore() folds ONLY agents/*/wire.jsonl).
//   This module closes A and C before any process is spawned and requires
//   local execution for configured and resumed sessions. The v2-only
//   experimental features (tower, subagent fork) are forced off for every
//   child by per-flag env in cli-client.ts; only an uncertified release, whose
//   flag names are unreviewed, still refuses an enabled selector here.
//   B stays in runtime/hooks/approval-policy.ts.
//
// Contract:
//   - Pure inspection: never writes, never rewrites operator config, never
//     clears saved plan state. Refusals name the setting, never dump config.
//   - Fail-closed: unparseable/unreadable/oversized inputs refuse.
//   - Strictly more conservative than upstream (a non-boolean value that
//     upstream would ignore still refuses here).
//   - Refusals here are NOT /kimi:setup-recoverable and must never be
//     described as hook drift.

import { constants as fsConstants } from "node:fs";
import { lstat, open, readdir } from "node:fs/promises";
import path from "node:path";

import { readSmallFileSafe } from "./bounded-file.js";
export { readSmallFileSafe, type SmallFileRead } from "./bounded-file.js";
import { assertHookInputIntegrity } from "./hook-input-integrity.js";
import { RuntimeError } from "./errors.js";
import { kimiCodeConfigPath } from "./kimi-home.js";
import { kimiJournalRecords, UNPARSEABLE_JOURNAL_LINE } from "./kimi-journal.js";
import { kimiCertifiedReleaseHas, kimiReleaseHas, type KimiReleaseCapability } from "./kimi-releases.js";
import { tomlErrorLocation } from "./util.js";
import { parse as parseToml } from "./vendor/smol-toml/parse.js";

/** `<kimiHome>/config.toml` is small hand-edited config, never a data file. */
const CONFIG_MAX_BYTES = 1 * 1024 * 1024;
/** A single agent's wire journal; generous but bounded so a runaway session
 * log can't turn a preflight check into an unbounded read. */
const JOURNAL_MAX_BYTES = 64 * 1024 * 1024;
/** Bounded directory enumeration so a pathological sessions/ tree refuses
 * instead of scanning forever. */
export const DIR_ENUM_CAP = 4096;

const TRUTHY_STRINGS = new Set(["1", "true", "yes", "on"]);

function isTruthySelectorValue(value: unknown): boolean {
  if (value === true) return true;
  if (typeof value === "string") return TRUTHY_STRINGS.has(value.trim().toLowerCase());
  return false;
}

type ParsedConfig =
  | { readonly kind: "ok"; readonly config: Record<string, unknown> | null }
  | { readonly kind: "unreadable"; readonly reason: string };

/** Read+parse `<kimiHome>/config.toml`. `config: null` means the file is
 * absent (upstream default applies); any read/parse failure fails closed. */
async function readParsedConfig(kimiHome: string): Promise<ParsedConfig> {
  const configPath = kimiCodeConfigPath(kimiHome);
  const read = await readSmallFileSafe(configPath, CONFIG_MAX_BYTES);
  if (read.kind === "absent") return { kind: "ok", config: null };
  if (read.kind === "unreadable") {
    return { kind: "unreadable", reason: `${configPath} could not be read safely: ${read.reason}` };
  }
  try {
    return { kind: "ok", config: parseToml(read.contents) as Record<string, unknown> };
  } catch (error) {
    return {
      kind: "unreadable",
      reason: `${configPath} could not be parsed as TOML: ${tomlErrorLocation(error)}`,
    };
  }
}

export type PlanModeConfigInspection =
  | { readonly kind: "ok"; readonly setting: "absent" | "false" }
  | {
      readonly kind: "refuse";
      readonly refusalKind: "v2-plan-mode-configured" | "v2-config-unreadable";
      readonly reason: string;
    };

/**
 * Upstream's EXACT top-level key normalization
 * (`packages/agent-core-v2/src/app/config/toml.ts::snakeToCamel`, applied to
 * every top-level key by `transformTomlData` before the config registry sees
 * it). The plan section is registered under the camelCase domain
 * `defaultPlanMode`, so the operator can spell it `default_plan_mode`,
 * `defaultPlanMode`, `default_planMode`, … and upstream reads the same
 * setting. The plugin MUST inspect the same normalized view — a literal
 * `default_plan_mode` check lets `defaultPlanMode = true` arm plan mode.
 * Pinned by tests/audit/v2-tag-scan.test.ts (toml.ts hash + regex text).
 * NOTE: the `[experimental]` section registers its own `fromToml` that keeps
 * raw keys, and its flag ids are snake_case (`subagent_fork`), so that table
 * is deliberately NOT normalized here.
 */
export function upstreamSnakeToCamel(key: string): string {
  return key.replace(/_([a-z])/g, (_match, ch: string) => ch.toUpperCase());
}

const DEFAULT_PLAN_MODE_DOMAIN = "defaultPlanMode";

/**
 * Inspect `<kimiHome>/config.toml` for the upstream default-plan-mode setting
 * under EVERY spelling upstream normalizes to the `defaultPlanMode` domain.
 * ENOENT → ok:"absent" (upstream default is false; the missing hook is caught
 * separately). Any other read error, a symlinked file (open with O_NOFOLLOW),
 * an oversized file, or a TOML parse failure → refuse "v2-config-unreadable".
 * Every matching key holding literal boolean `false` → ok:"false". ANY matching
 * key with any other value (true, string, number, table, array) → refuse
 * "v2-plan-mode-configured", naming the raw key(s) found.
 */
export async function inspectPlanModeConfig(
  kimiHome: string,
): Promise<PlanModeConfigInspection> {
  const parsed = await readParsedConfig(kimiHome);
  if (parsed.kind === "unreadable") {
    return { kind: "refuse", refusalKind: "v2-config-unreadable", reason: parsed.reason };
  }
  if (parsed.config === null) return { kind: "ok", setting: "absent" };
  const matching = Object.entries(parsed.config).filter(
    ([rawKey]) => upstreamSnakeToCamel(rawKey) === DEFAULT_PLAN_MODE_DOMAIN,
  );
  if (matching.length === 0) return { kind: "ok", setting: "absent" };
  const offending = matching.filter(([, value]) => value !== false).map(([rawKey]) => rawKey);
  if (offending.length === 0) return { kind: "ok", setting: "false" };
  const configPath = kimiCodeConfigPath(kimiHome);
  return {
    kind: "refuse",
    refusalKind: "v2-plan-mode-configured",
    reason: `\`${offending.join("`, `")}\` (upstream setting \`default_plan_mode\`) is set in ${configPath} and is not \`false\`.`,
  };
}

export type EnvironmentConfigInspection =
  /** `trustDisabled`: `[workspace] require_trust = false`, surfaced as a W warning. */
  | { readonly kind: "ok"; readonly trustDisabled?: true }
  | {
      readonly kind: "refuse";
      readonly refusalKind: "v2-environment-configured" | "v2-workspace-trust-disabled" | "v2-config-unreadable";
      readonly reason: string;
    };

/**
 * `allowDefaultEnvironment`: upstream reads `environments.default` only in
 * sessionManagerService.openCreation, i.e. when a session is created. A fresh
 * print on a certified row passes `--environment local`, which skips the
 * declarations; a resume goes through doResume, which applies the session's
 * stored binding (state.json) and never consults the default (2.5.0-2.8.0).
 * The stored binding is checked separately by scanSessionJournalsForPlan, so
 * that one key stops refusing. A non-table section still refuses.
 */
export async function inspectEnvironmentConfig(
  kimiHome: string,
  options: { readonly allowDefaultEnvironment?: boolean } = {},
): Promise<EnvironmentConfigInspection> {
  const parsed = await readParsedConfig(kimiHome);
  if (parsed.kind === "unreadable") {
    return { kind: "refuse", refusalKind: "v2-config-unreadable", reason: parsed.reason };
  }
  const section = parsed.config?.["environments"];
  if (section !== undefined) {
    if (section === null || typeof section !== "object" || Array.isArray(section)) {
      return {
        kind: "refuse",
        refusalKind: "v2-environment-configured",
        reason: "The [environments] section is not a table, so the execution environment cannot be verified as local.",
      };
    }
    if (options.allowDefaultEnvironment !== true && (section as Record<string, unknown>)["default"] !== undefined) {
      return {
        kind: "refuse",
        refusalKind: "v2-environment-configured",
        reason: "A default remote execution environment is configured in [environments]; plugin-managed jobs require the local environment.",
      };
    }
  }

  const workspace = parsed.config?.["workspace"];
  if (workspace !== undefined) {
    if (workspace === null || typeof workspace !== "object" || Array.isArray(workspace)) {
      return {
        kind: "refuse",
        refusalKind: "v2-workspace-trust-disabled",
        reason: "The [workspace] section is not a table, so project trust requirements cannot be verified.",
      };
    }
    const trustValues = Object.entries(workspace as Record<string, unknown>)
      .filter(([key]) => upstreamSnakeToCamel(key) === "requireTrust")
      .map(([, value]) => value);
    // Literal false is the user's own choice and becomes a warning; any other
    // non-true value is malformed and still refuses.
    if (trustValues.some((value) => value !== true && value !== false)) {
      return {
        kind: "refuse",
        refusalKind: "v2-workspace-trust-disabled",
        reason: "[workspace] require_trust is not a boolean, so project trust requirements cannot be verified.",
      };
    }
    if (trustValues.includes(false)) return { kind: "ok", trustDisabled: true };
  }
  return { kind: "ok" };
}

export const WORKSPACE_TRUST_DISABLED_WARNING =
  "Workspace trust is disabled in kimi-code's config: MCP servers configured by this repository can start outside the plugin's hook.";

/** Launch warning for an uncertified release with experimental selectors switched on. */
export function experimentalSelectorsWarning(selectors: readonly string[]): string {
  return `kimi-code experimental features are switched on (${selectors.join(", ")}) and this kimi-code release is not certified by the plugin. The plugin starts Kimi with KIMI_CODE_EXPERIMENTAL_TOWER=0 and without KIMI_CODE_EXPERIMENTAL_FLAG; how this release reads them has not been reviewed.`;
}

export type ExperimentalSelectorInspection =
  | { readonly kind: "ok" }
  | {
      readonly kind: "refuse";
      /** e.g. ["config:[experimental].tower", "env:KIMI_CODE_EXPERIMENTAL_SUBAGENT_FORK"] */
      readonly selectors: readonly string[];
      readonly reason: string;
    };

/**
 * Find v2-only experimental features this plugin runs its tasks without.
 * A plan-less launch refuses on them; an uncertified release only warns.
 * Sources (upstream resolves a flag from its own env variable first, then
 * its release stage, config and default): the `[experimental]` table keys `tower` and
 * `subagent_fork` in `<kimiHome>/config.toml`, and the per-flag env vars
 * `KIMI_CODE_EXPERIMENTAL_TOWER` / `KIMI_CODE_EXPERIMENTAL_SUBAGENT_FORK`.
 * Truthy = boolean true, or a string in {"1","true","yes","on"} (trimmed,
 * case-insensitive). The master `KIMI_CODE_EXPERIMENTAL_FLAG` is handled by
 * kimi-engine.ts::assertNoUnsafeExperimentalSelector, not here.
 * Config read errors follow inspectPlanModeConfig's fail-closed rules.
 */
export async function inspectExperimentalSelectors(
  kimiHome: string,
  env: Readonly<NodeJS.ProcessEnv>,
): Promise<ExperimentalSelectorInspection> {
  return (await inspectExperimentalConfig(kimiHome, env)).inspection;
}

/**
 * One read of the config for both answers: the two selectors a plan-less
 * launch refuses on, and every selector the user switched on (truthy
 * `[experimental]` keys and truthy `KIMI_CODE_EXPERIMENTAL_*` variables, the
 * master flag included). An uncertified release's flag set is unreviewed, so
 * its warning names them all, not only the two the plugin forces off.
 */
async function inspectExperimentalConfig(
  kimiHome: string,
  env: Readonly<NodeJS.ProcessEnv>,
): Promise<{ inspection: ExperimentalSelectorInspection; switchedOn: readonly string[] }> {
  const parsed = await readParsedConfig(kimiHome);
  if (parsed.kind === "unreadable") {
    return { inspection: { kind: "refuse", selectors: [], reason: parsed.reason }, switchedOn: [] };
  }

  const selectors: string[] = [];
  const switchedOn: string[] = [];
  const experimental = parsed.config?.["experimental"];
  if (experimental !== null && typeof experimental === "object" && !Array.isArray(experimental)) {
    const table = experimental as Record<string, unknown>;
    if (isTruthySelectorValue(table["tower"])) selectors.push("config:[experimental].tower");
    if (isTruthySelectorValue(table["subagent_fork"])) {
      selectors.push("config:[experimental].subagent_fork");
    }
    for (const [key, value] of Object.entries(table)) {
      if (isTruthySelectorValue(value)) switchedOn.push(`config:[experimental].${key}`);
    }
  }
  if (isTruthySelectorValue(env.KIMI_CODE_EXPERIMENTAL_TOWER)) {
    selectors.push("env:KIMI_CODE_EXPERIMENTAL_TOWER");
  }
  if (isTruthySelectorValue(env.KIMI_CODE_EXPERIMENTAL_SUBAGENT_FORK)) {
    selectors.push("env:KIMI_CODE_EXPERIMENTAL_SUBAGENT_FORK");
  }
  // Environment names are case-sensitive except on Windows, where Kimi reads any spelling.
  const selectorName = (name: string): string => (process.platform === "win32" ? name.toUpperCase() : name);
  for (const [name, value] of Object.entries(env)) {
    if (selectorName(name).startsWith("KIMI_CODE_EXPERIMENTAL_") && isTruthySelectorValue(value)) switchedOn.push(`env:${name}`);
  }

  if (selectors.length === 0) return { inspection: { kind: "ok" }, switchedOn };
  return {
    inspection: {
      kind: "refuse",
      selectors,
      reason: `Refusing v2-only experimental feature(s) not certified by kimi-plugin-cc: ${selectors.join(", ")}.`,
    },
    switchedOn,
  };
}

/** Device and inode of a directory, without following a final link; undefined when it cannot be read. */
async function directoryIdentity(directory: string): Promise<string | undefined> {
  try {
    const info = await lstat(directory, { bigint: true });
    return info.isDirectory() ? `${info.dev}:${info.ino}` : undefined;
  } catch {
    return undefined;
  }
}

export type BoundedReaddir =
  | { readonly kind: "ok"; readonly entries: readonly import("node:fs").Dirent[] }
  | { readonly kind: "absent" }
  | { readonly kind: "cap-exceeded" }
  | { readonly kind: "unreadable"; readonly reason: string };

export async function boundedReaddir(dirPath: string, cap: number): Promise<BoundedReaddir> {
  let entries;
  try {
    entries = await readdir(dirPath, { withFileTypes: true });
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR") return { kind: "absent" };
    // Any other enumeration failure (EACCES, EIO, ELOOP, …) must land in the
    // classified `unavailable` refusal, not escape as an untyped fs error.
    return { kind: "unreadable", reason: `${dirPath}: ${(error as Error).message}` };
  }
  if (entries.length > cap) return { kind: "cap-exceeded" };
  return { kind: "ok", entries };
}

export type JournalOpen =
  | { readonly kind: "ok"; readonly handle: import("node:fs/promises").FileHandle }
  | { readonly kind: "unavailable"; readonly reason: string };

/** `maxBytes` omitted: no size cap (the caller never reads the content). */
export async function openJournalSafely(journalPath: string, maxBytes?: number): Promise<JournalOpen> {
  let handle;
  try {
    // O_NONBLOCK so a FIFO planted at the journal path (no writer) does not
    // block the open() indefinitely — the regular-file check below then
    // refuses it. O_NOFOLLOW refuses a symlinked final component.
    handle = await open(
      journalPath,
      fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW ?? 0) | (fsConstants.O_NONBLOCK ?? 0),
    );
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT") return { kind: "unavailable", reason: "journal not found" };
    if (code === "ELOOP") return { kind: "unavailable", reason: "journal path is a symbolic link" };
    return { kind: "unavailable", reason: (error as Error).message };
  }
  const stats = await handle.stat({ bigint: true });
  if (!stats.isFile()) {
    await handle.close().catch(() => undefined);
    return { kind: "unavailable", reason: "journal is not a regular file" };
  }
  if (maxBytes !== undefined && stats.size > BigInt(maxBytes)) {
    await handle.close().catch(() => undefined);
    return { kind: "unavailable", reason: `journal exceeds ${maxBytes} byte cap` };
  }
  return { kind: "ok", handle };
}

type JournalScanFinding =
  | { readonly kind: "tainted"; readonly recordType: string }
  | { readonly kind: "environment"; readonly recordType: string }
  | { readonly kind: "tower" };

/** Records that mean the session already did work: a turn, prompt, tool, model or delegated task. */
const ACTIVITY_RECORD = /^(turn\.|prompt\.|tool\.|llm\.|shell\.|subagent\.|task\.|assistant\.|context\.append_message$|context\.append_loop_event$)/;
/**
 * Records kimi may write between the create-time `plan_mode.enter` and print's
 * `plan_mode.cancel` without doing work. These are kimi's three durable MCP
 * events (2.8.0): its MCP service writes them on its own clock while servers
 * connect, and each folds only into MCP discovery or failure state. Discovery
 * was observed there on 2.8.0. Anything else between the two taints.
 */
export const PLAN_PAIR_BOOKKEEPING: ReadonlySet<string> = new Set([
  "mcp.tools_discovered", "mcp.server_failed", "mcp.server_failure_resolved",
]);
/** Records that make replay non-linear (branch switch or undo), so a fold could differ. */
const REWIND_RECORD = /^(agent\.switched$|context\.undo$|context\.undone$)/;

async function scanJournalLines(
  handle: import("node:fs/promises").FileHandle,
  expectedExecutionRoot: string | undefined,
  tolerateCancelledDefaultEnter = false,
  main = false,
): Promise<JournalScanFinding | null> {
  // G2: a print-created session's main journal holds the create-time
  // `default_plan_mode` enter followed by print's id-less cancel, before any
  // work. On a linear journal that pair folds to inactive, so it alone is
  // tolerated; every other plan record, or that pair anywhere else, still
  // taints. Bookkeeping records may sit between the two (2.8.0 journals MCP
  // discovery there); work, a rewind or another plan record may not.
  // Replay stops at the first corrupt line, so records after it may add
  // taints (seeing more is conservative) but never start or complete a fold.
  let sawActivity = false;
  let sawRewind = false;
  let sawCorrupt = false;
  let pendingEnter: { readonly id: unknown } | null = null;
  let toleratedPair = false;
  // Restoring a session left in tower mode lets kimi adopt the workspace's
  // `.tower` state without a tool call, whatever the tower flag says. Kimi
  // folds tower state from the main journal only, takes a record with no
  // agentId as the journal's own, ignores another agent's, and stops at the
  // first corrupt line: an exit it will not replay must not clear the state.
  let towerActive = false;
  const taintEnter = { kind: "tainted", recordType: "plan_mode.enter" } as const;
  for await (const framed of kimiJournalRecords(handle.createReadStream())) {
    const { line, parsed } = framed;
    if (parsed === UNPARSEABLE_JOURNAL_LINE) {
      const firstCorrupt = framed.terminated && !sawCorrupt;
      if (framed.terminated) sawCorrupt = true;
      if (pendingEnter !== null) return taintEnter;
      if (line.includes('"plan_mode.') || line.includes('"plan.')) {
        return { kind: "tainted", recordType: "<unparseable>" };
      }
      if (line.includes('"environment.set_binding')) {
        return { kind: "environment", recordType: "<unparseable-environment-binding>" };
      }
      // Kimi drops a torn final line and stops replaying at the first complete
      // corrupt one; that one line is read conservatively as an enter.
      if (main && firstCorrupt && line.includes('"tower_mode.')) towerActive = true;
      continue;
    }
    const record = parsed as Record<string, unknown> | null;
    const type = record?.["type"];
    // Kimi stops replaying at the first complete corrupt line, so nothing after it changes tower state.
    if (main && !sawCorrupt && (record?.["agentId"] === undefined || record["agentId"] === "main")) {
      if (type === "tower_mode.enter") towerActive = true;
      else if (type === "tower_mode.exit") towerActive = false;
    }
    const isPlanRecord = typeof type === "string" && (type.startsWith("plan_mode.") || type.startsWith("plan."));
    const isRewind = typeof type === "string" && REWIND_RECORD.test(type);
    const isActivity = typeof type === "string" && ACTIVITY_RECORD.test(type);
    if (pendingEnter !== null) {
      const cancelId = record?.["id"];
      const cancels = type === "plan_mode.cancel" && record?.["agentId"] === "main" &&
        (cancelId === undefined || cancelId === pendingEnter.id);
      if (cancels) {
        pendingEnter = null;
        toleratedPair = true;
        continue;
      }
      if (typeof type !== "string" || !PLAN_PAIR_BOOKKEEPING.has(type)) return taintEnter;
    }
    if (isRewind) {
      if (toleratedPair) return taintEnter;
      sawRewind = true;
    }
    if (isActivity) sawActivity = true;
    if (isPlanRecord) {
      if (
        tolerateCancelledDefaultEnter && type === "plan_mode.enter" && !toleratedPair &&
        !sawActivity && !sawRewind && !sawCorrupt && record?.["agentId"] === "main" && typeof record?.["id"] === "string"
      ) {
        pendingEnter = { id: record["id"] };
        continue;
      }
      return { kind: "tainted", recordType: type };
    }
    if (type === "environment.set_binding") {
      if (record?.["environmentId"] !== "local") {
        return { kind: "environment", recordType: type };
      }
      const cwd = record?.["cwd"];
      if (expectedExecutionRoot !== undefined && cwd !== undefined && cwd !== expectedExecutionRoot) {
        return { kind: "environment", recordType: "environment.set_binding.cwd" };
      }
    }
  }
  // An enter as the last record was never cancelled.
  if (pendingEnter !== null) return taintEnter;
  return towerActive ? { kind: "tower" } : null;
}

export type SessionJournalPlanScan =
  | { readonly kind: "clean"; readonly journals: readonly string[] }
  | { readonly kind: "tainted"; readonly journal: string; readonly recordType: string }
  | { readonly kind: "environment"; readonly journal: string; readonly recordType: string }
  | { readonly kind: "tower"; readonly journal: string }
  | { readonly kind: "unavailable"; readonly reason: string };

async function inspectSessionMetadataEnvironment(
  statePath: string,
  expectedExecutionRoot: string | undefined,
  registry?: { home: string; workspace: string },
): Promise<SessionJournalPlanScan | null> {
  const read = await readSmallFileSafe(statePath, CONFIG_MAX_BYTES);
  if (read.kind === "absent") return registry ? { kind: "unavailable", reason: "missing exact session metadata" } : null;
  if (read.kind === "unreadable") {
    return { kind: "unavailable", reason: `${statePath}: ${read.reason}` };
  }
  let metadata: unknown;
  try {
    metadata = JSON.parse(read.contents);
  } catch {
    return { kind: "unavailable", reason: `${statePath}: malformed session metadata` };
  }
  if (metadata === null || typeof metadata !== "object" || Array.isArray(metadata)) {
    return { kind: "unavailable", reason: `${statePath}: invalid session metadata` };
  }
  const record = metadata as Record<string, unknown>;
  if (registry) {
    if (!expectedExecutionRoot || record.id !== path.basename(path.dirname(statePath)) || record.cwd !== expectedExecutionRoot) {
      return { kind: "environment", journal: statePath, recordType: "session.metadata.executionRoot" };
    }
    // A local, unpinned 2.9 session follows its project's *current* primary root.
    if (record.environmentCwd === undefined) {
      let file = path.join(registry.home, "projects.json");
      let source = await readSmallFileSafe(file, CONFIG_MAX_BYTES);
      const legacy = source.kind === "absent";
      if (legacy) {
        // On first use of 2.9 the CLI migrates this catalog, preserving each valid root.
        file = path.join(registry.home, "workspaces.json");
        source = await readSmallFileSafe(file, CONFIG_MAX_BYTES);
      }
      if (source.kind !== "ok") return { kind: "unavailable", reason: "cannot verify the saved project's primary root" };
      try {
        const index = JSON.parse(source.contents);
        const entry = legacy ? index?.workspaces?.[registry.workspace] : index?.projects?.[registry.workspace];
        const recognized = legacy
          ? [entry?.name, entry?.created_at, entry?.last_opened_at].every(value => typeof value === "string")
          : index?.schema_version === 1 || index?.schema_version === 2;
        if (!recognized || entry?.root !== expectedExecutionRoot) {
          return { kind: "environment", journal: file, recordType: "project.primaryRoot" };
        }
      } catch { return { kind: "unavailable", reason: "malformed project root registry" }; }
    }
  }
  const environmentId = record["environmentId"];
  if (environmentId !== undefined && environmentId !== "local") {
    return { kind: "environment", journal: statePath, recordType: "session.metadata.environmentId" };
  }
  const environmentCwd = record["environmentCwd"];
  if (
    (environmentId === undefined || environmentId === "local") &&
    expectedExecutionRoot !== undefined &&
    environmentCwd !== undefined &&
    environmentCwd !== expectedExecutionRoot
  ) {
    return { kind: "environment", journal: statePath, recordType: "session.metadata.environmentCwd" };
  }
  return null;
}

/**
 * Scan saved session metadata and every agent wire journal for plan-mode records
 * and nonlocal environment bindings. Layout at 0.42.0:
 * `<kimiHome>/sessions/<workspaceId>/<sessionId>/agents/<agentId>/wire.jsonl`
 * (workspaceId is unknown to the plugin → enumerate `sessions/*` with bounded
 * readdir). Raw-line scan of EVERY agent journal: a JSON line whose `type`
 * starts with `plan_mode.` or `plan.` → tainted; `environment.set_binding` must
 * name `environmentId:"local"`. No session dir, no journal, unreadable metadata,
 * or any single journal above the size cap → unavailable. Never modifies files.
 */
export async function scanSessionJournalsForPlan(
  kimiHome: string,
  sessionId: string,
  expectedExecutionRoot?: string,
  options: { readonly tolerateCancelledDefaultEnter?: boolean; readonly requireExactMetadata?: boolean } = {},
): Promise<SessionJournalPlanScan> {
  const sessionsDir = path.join(kimiHome, "sessions");
  const workspaceEntries = await boundedReaddir(sessionsDir, DIR_ENUM_CAP);
  if (workspaceEntries.kind === "absent") {
    return { kind: "unavailable", reason: `no sessions directory at ${sessionsDir}` };
  }
  if (workspaceEntries.kind === "cap-exceeded") {
    return { kind: "unavailable", reason: `too many entries under ${sessionsDir} to scan safely` };
  }
  if (workspaceEntries.kind === "unreadable") {
    return { kind: "unavailable", reason: `could not enumerate the session tree: ${workspaceEntries.reason}` };
  }

  const journalPaths: { readonly path: string; readonly main: boolean }[] = [];
  let foundSession = false;
  for (const workspaceEntry of workspaceEntries.entries) {
    // A symlinked entry in the session tree is refused, not skipped: a
    // symlinked agent (or workspace) directory has isDirectory() === false, so
    // skipping it would drop its journal from the scan and let an active-plan
    // journal hide behind the symlink while a sibling reads clean. Fail closed.
    if (workspaceEntry.isSymbolicLink()) {
      return {
        kind: "unavailable",
        reason: `symlinked entry in the session tree: ${path.join(sessionsDir, workspaceEntry.name)}`,
      };
    }
    if (!workspaceEntry.isDirectory()) continue;
    const sessionDir = path.join(sessionsDir, workspaceEntry.name, sessionId);
    const agentsDir = path.join(sessionDir, "agents");
    if (options.requireExactMetadata) {
      try {
        const sessionEntry = await lstat(sessionDir);
        if (!sessionEntry.isDirectory() || foundSession) return { kind: "unavailable", reason: "invalid or ambiguous session directory" };
        foundSession = true;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
        return { kind: "unavailable", reason: "cannot inspect session directory" };
      }
      if (!await directoryIdentity(agentsDir)) return { kind: "unavailable", reason: "invalid or missing agents directory" };
    }
    const agentEntries = await boundedReaddir(agentsDir, DIR_ENUM_CAP);
    const metadataFinding = await inspectSessionMetadataEnvironment(
      path.join(sessionDir, "state.json"), expectedExecutionRoot,
      options.requireExactMetadata ? { home: kimiHome, workspace: workspaceEntry.name } : undefined,
    );
    if (metadataFinding !== null) return metadataFinding;
    if (agentEntries.kind === "absent") continue;
    if (agentEntries.kind === "cap-exceeded") {
      return { kind: "unavailable", reason: `too many agent entries under ${agentsDir} to scan safely` };
    }
    if (agentEntries.kind === "unreadable") {
      return { kind: "unavailable", reason: `could not enumerate agent journals: ${agentEntries.reason}` };
    }
    // Kimi opens `agents/main` by that spelling. On a case-insensitive volume
    // a directory stored as `Main` answers to it, so the main journal is
    // identified by what that lookup reaches, not by the stored name.
    const mainIdentity = await directoryIdentity(path.join(agentsDir, "main"));
    if (options.requireExactMetadata && mainIdentity === undefined) return { kind: "unavailable", reason: "missing main agent" };
    for (const agentEntry of agentEntries.entries) {
      if (agentEntry.isSymbolicLink()) {
        return {
          kind: "unavailable",
          reason: `symlinked agent entry in the session tree: ${path.join(agentsDir, agentEntry.name)}`,
        };
      }
      if (!agentEntry.isDirectory()) continue;
      const agentDir = path.join(agentsDir, agentEntry.name);
      const main = agentEntry.name === "main" ||
        (mainIdentity !== undefined && (await directoryIdentity(agentDir)) === mainIdentity);
      journalPaths.push({ path: path.join(agentDir, "wire.jsonl"), main });
    }
  }

  if (journalPaths.length === 0) {
    return { kind: "unavailable", reason: `no agent wire journals found for session ${sessionId}` };
  }

  for (const { path: journalPath, main } of journalPaths) {
    const opened = await openJournalSafely(journalPath, JOURNAL_MAX_BYTES);
    if (opened.kind === "unavailable") {
      return { kind: "unavailable", reason: `${journalPath}: ${opened.reason}` };
    }
    try {
      const finding = await scanJournalLines(
        opened.handle,
        expectedExecutionRoot,
        main && options.tolerateCancelledDefaultEnter === true,
        main,
      );
      if (finding?.kind === "tainted") {
        return { kind: "tainted", journal: journalPath, recordType: finding.recordType };
      }
      if (finding?.kind === "environment") {
        return { kind: "environment", journal: journalPath, recordType: finding.recordType };
      }
      if (finding?.kind === "tower") return { kind: "tower", journal: journalPath };
    } finally {
      await opened.handle.close().catch(() => undefined);
    }
  }

  return { kind: "clean", journals: journalPaths.map((journal) => journal.path) };
}

export interface NativeV2PreflightOptions {
  readonly kimiHome: string;
  readonly swarmMaxConcurrency?: number;
  readonly env: Readonly<NodeJS.ProcessEnv>;
  /** Present only when the plan will resume an existing kimi session. */
  readonly resumeSessionId?: string;
  /** Required local cwd for resumed binding records when the caller knows it. */
  readonly expectedExecutionRoot?: string;
  /** RuntimeError stage label, e.g. "kimi-engine.plan" or "cli-client.spawn". */
  readonly stage?: string;
  /**
   * The plan being launched. Relaxations that rest on a reviewed release
   * apply only when it names one; omitted, every check keeps its strictest
   * form, including the experimental-selector inspection.
   */
  readonly release?: NativeV2PreflightRelease;
}

export interface NativeV2PreflightRelease {
  readonly operationKind: string;
  readonly kimiVersion: string | null;
  readonly certification: "certified" | "uncertified" | "test-bypass";
}

/**
 * Run every inspection and throw a RuntimeError on the first refusal:
 *   CLI_V2_PLAN_MODE_CONFIGURED   details.refusal_kind = "v2-plan-mode-configured"
 *   CLI_V2_CONFIG_UNREADABLE      details.refusal_kind = "v2-config-unreadable"
 *   CLI_V2_EXPERIMENTAL_UNSAFE    details.refusal_kind = "v2-experimental-unsafe", details.selectors
 *                                 (launches with no plan only)
 *   CLI_V2_ENVIRONMENT_UNSAFE / CLI_V2_WORKSPACE_TRUST_UNSAFE for unsafe config
 *   KIMI_SESSION_ENVIRONMENT_UNSAFE details.refusal_kind = "session-environment-unsafe"
 *   KIMI_SESSION_PLAN_TAINTED     details.refusal_kind = "session-plan-tainted", details.record_type
 *   KIMI_SESSION_TOWER_ACTIVE     details.refusal_kind = "session-tower-active"
 *   KIMI_SESSION_JOURNAL_UNAVAILABLE details.refusal_kind = "session-journal-unavailable"
 * Every message carries a truthful remedy (edit the named setting / start a
 * fresh session) and MUST NOT mention /kimi:setup or hook drift.
 * Every details object also carries `retryable_after_setup: false`.
 */
export interface NativeV2PreflightResult {
  /** Conditions that do not refuse but that the calling model must see (channel W). */
  readonly warnings: readonly string[];
}

/** A non-swarm launch of an exactly certified row that has the capability. */
function certifiedPrintLaunchHas(
  options: NativeV2PreflightOptions,
  capability: KimiReleaseCapability,
): boolean {
  const release = options.release;
  return release !== undefined &&
    release.certification === "certified" &&
    release.operationKind !== "swarm" &&
    release.operationKind !== "swarm-write" &&
    kimiCertifiedReleaseHas(release.kimiVersion, capability);
}

export async function assertNativeV2Preflight(
  options: NativeV2PreflightOptions,
): Promise<NativeV2PreflightResult> {
  const warnings: string[] = [];
  const stage = options.stage ?? "native-v2.preflight";
  const configPath = kimiCodeConfigPath(options.kimiHome);
  const strictLocalContext = kimiReleaseHas(options.release?.kimiVersion, "strict-local-context");
  const parallelSwarm = (options.swarmMaxConcurrency ?? 0) > 1 &&
    (options.release?.operationKind === "swarm" || options.release?.operationKind === "swarm-write");
  if (strictLocalContext || parallelSwarm) await assertHookInputIntegrity(options.kimiHome, options.env, {
    strictLocalContext,
    parallelSwarm,
    requireSafeDefaults: !certifiedPrintLaunchHas(options, "local-environment"),
  });

  // On a print-cancels-plan row the setting is read only inside
  // sessionLifecycleService.create(): a fresh print cancels that enter before
  // any turn (run-v2-print.ts), and `-r` on an existing session goes through
  // doResume, which never consults it (a missing id fails, never creates).
  // So the setting no longer refuses there; for a resume the journal scan
  // below remains the gate. An unreadable config still refuses.
  const planMode = await inspectPlanModeConfig(options.kimiHome);
  const printCancelsPlan = planMode.kind === "refuse" &&
    planMode.refusalKind === "v2-plan-mode-configured" &&
    certifiedPrintLaunchHas(options, "print-cancels-plan");
  if (planMode.kind === "refuse" && !printCancelsPlan) {
    const code =
      planMode.refusalKind === "v2-plan-mode-configured"
        ? "CLI_V2_PLAN_MODE_CONFIGURED"
        : "CLI_V2_CONFIG_UNREADABLE";
    const remedy =
      planMode.refusalKind === "v2-plan-mode-configured"
        ? `Set \`default_plan_mode = false\` (or remove it) in ${configPath}.`
        : `Fix or remove the unreadable file at ${configPath} so plan mode can be verified off.`;
    throw new RuntimeError(code, `${planMode.reason} ${remedy}`, stage, {
      details: { refusal_kind: planMode.refusalKind, retryable_after_setup: false },
    });
  }

  const environment = await inspectEnvironmentConfig(options.kimiHome, {
    allowDefaultEnvironment: certifiedPrintLaunchHas(options, "local-environment"),
  });
  if (environment.kind === "refuse") {
    const code = environment.refusalKind === "v2-environment-configured"
      ? "CLI_V2_ENVIRONMENT_UNSAFE"
      : environment.refusalKind === "v2-workspace-trust-disabled"
        ? "CLI_V2_WORKSPACE_TRUST_UNSAFE"
        : "CLI_V2_CONFIG_UNREADABLE";
    const remedy = environment.refusalKind === "v2-environment-configured"
      ? `Remove \`environments.default\` in ${configPath} so plugin-managed sessions stay local.`
      : environment.refusalKind === "v2-workspace-trust-disabled"
        ? `Set \`workspace.require_trust = true\` (or remove it) in ${configPath}.`
        : `Fix or remove the unreadable file at ${configPath} so the execution environment can be verified as local.`;
    throw new RuntimeError(code, `${environment.reason} ${remedy}`, stage, {
      details: { refusal_kind: environment.refusalKind, retryable_after_setup: false },
    });
  }
  if (environment.trustDisabled === true) warnings.push(WORKSPACE_TRUST_DISABLED_WARNING);

  // Every native-v2 child runs with tower and subagent fork forced off by
  // per-flag env and without the master flag. On a reviewed release that is
  // proven to win; an uncertified release's flag handling is unreviewed, so
  // the caller is told what is switched on. Only a launch with no plan refuses.
  const uncertified = options.release?.certification === "uncertified";
  const experimentalConfig = options.release === undefined || uncertified
    ? await inspectExperimentalConfig(options.kimiHome, options.env)
    : { inspection: { kind: "ok" as const }, switchedOn: [] };
  const experimental: ExperimentalSelectorInspection = experimentalConfig.inspection;
  if (experimental.kind === "refuse" && !(uncertified && experimental.selectors.length > 0)) {
    throw new RuntimeError(
      "CLI_V2_EXPERIMENTAL_UNSAFE",
      `${experimental.reason} Unset the listed selector(s) before retrying.`,
      stage,
      {
        details: {
          refusal_kind: "v2-experimental-unsafe",
          selectors: experimental.selectors,
          retryable_after_setup: false,
        },
      },
    );
  }
  if (uncertified && experimentalConfig.switchedOn.length > 0) {
    warnings.push(experimentalSelectorsWarning(experimentalConfig.switchedOn));
  }

  if (options.resumeSessionId !== undefined) {
    const journalScan = await scanSessionJournalsForPlan(
      options.kimiHome,
      options.resumeSessionId,
      options.expectedExecutionRoot,
      { tolerateCancelledDefaultEnter: certifiedPrintLaunchHas(options, "print-cancels-plan"), requireExactMetadata: strictLocalContext },
    );
    if (journalScan.kind === "environment") {
      throw new RuntimeError(
        "KIMI_SESSION_ENVIRONMENT_UNSAFE",
        `Saved session ${options.resumeSessionId} has an unsafe execution environment binding (${journalScan.recordType} in ${journalScan.journal}). Start a fresh local session; saved session state was not modified.`,
        stage,
        {
          details: {
            refusal_kind: "session-environment-unsafe",
            record_type: journalScan.recordType,
            retryable_after_setup: false,
          },
        },
      );
    }
    if (journalScan.kind === "tainted") {
      throw new RuntimeError(
        "KIMI_SESSION_PLAN_TAINTED",
        `Saved session ${options.resumeSessionId} previously entered plan mode (record type "${journalScan.recordType}" in ${journalScan.journal}). Start a fresh session; saved session state was not modified.`,
        stage,
        {
          details: {
            refusal_kind: "session-plan-tainted",
            record_type: journalScan.recordType,
            retryable_after_setup: false,
          },
        },
      );
    }
    if (journalScan.kind === "tower") {
      throw new RuntimeError(
        "KIMI_SESSION_TOWER_ACTIVE",
        `Saved session ${options.resumeSessionId} is in tower mode (${journalScan.journal}). Resuming it lets Kimi update this workspace's .tower state outside the plugin's hook. Turn tower mode off in that session with /tower, or start a fresh session; saved session state was not modified.`,
        stage,
        { details: { refusal_kind: "session-tower-active", retryable_after_setup: false } },
      );
    }
    if (journalScan.kind === "unavailable") {
      throw new RuntimeError(
        "KIMI_SESSION_JOURNAL_UNAVAILABLE",
        `Could not verify saved session ${options.resumeSessionId} is free of plan-mode state (${journalScan.reason}). Start a fresh session; saved session state was not modified.`,
        stage,
        {
          details: {
            refusal_kind: "session-journal-unavailable",
            retryable_after_setup: false,
          },
        },
      );
    }
  }
  return { warnings };
}
