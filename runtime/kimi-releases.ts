/**
 * Exact kimi-code releases certified under the >= 2.8.0 rolling compatibility window.
 *
 * Certifying a release adds one row here (plus its evidence document and its
 * tag-scan row). Every version-gated branch in the runtime asks this table
 * through `resolveKimiRelease` (directly or via `kimiReleaseHas`); none spells
 * a version list of its own.
 *
 * Rolling Compatibility Window:
 * - Certified floor is exact Kimi Code 2.8.0. Releases below 2.8.0 (legacy-v1
 *   and pre-2.8.0 v2 releases) are unsupported and refuse before spawn.
 * - Unlisted plain 2.y.z releases strictly above 2.8.0 borrow the argv
 *   mechanics of the highest certified row below them (`local-environment`) for
 *   read-only operations (`ask`, `review`, `challenge`) with a warning; write
 *   and swarm operations require an exact certified row.
 *
 * This module imports nothing. The per-tool-call hook and config verifier
 * load it, and neither may pull in the engine.
 */

/** Which operations a release is certified for. */
export type KimiReleaseScope = "all" | "non-swarm";

/**
 * Upstream behaviours the runtime branches on. Each is a separate upstream
 * fact, re-proven per release.
 */
export type KimiReleaseCapability =
  /** Reviewed major-2 hook schema for version-sensitive events. Not an execution certification. */
  | "hook-schema"
  /** Loopback `kimi web` preactivation lifecycle for swarm. */
  | "web-preactivation"
  /** Stock stdio ACP creates an idle swarm session without starting the web server. */
  | "acp-preparation"
  /** Bind the print root explicitly and check all input-rewriting hook layers. */
  | "strict-local-context"
  /** File watchers can replace the verified hook set during an active turn. */
  | "hook-config-watch"
  /** A tool result can be one structured text block instead of a plain string. */
  | "text-block-result"
  /** `--environment local` on a fresh print, and the local binding on a web session. */
  | "local-environment"
  /** Swarm status read from WebSocket agent state instead of REST `/status`. */
  | "agent-state"
  /** Direct WebSocket subscribe, without the legacy hello/subscribe control. */
  | "modern-ws-control"
  /** Plugin-owned bounded waves, or one direct worker at concurrency 1. */
  | "bounded-swarm"
  /** `kimi web --json` ready line and authenticated meta check. */
  | "web-json-ready"
  /**
   * A fresh `kimi -p` cancels a create-time `default_plan_mode` enter before
   * any turn (run-v2-print.ts), and the plan fold is linear enter→cancel.
   */
  | "print-cancels-plan"
  /**
   * Malformed or non-object tool arguments stream as `{}` and fail at the
   * executor's parse stage, before the PreToolUse hook, with upstream's
   * invalid-arguments text (`llm/tool-arguments.ts`, `tool/args.ts`).
   */
  | "parse-rejects-invalid-arguments"
  /**
   * Bash moves to the background, explicitly or at its foreground timeout,
   * only while `TaskStop` is active (`bashTool.ts` `allowBackground`). On these
   * rows a parallel swarm disables `TaskStop` in session tool policy.
   */
  | "taskstop-gates-detach";

export interface KimiRelease {
  readonly version: string;
  /** Upstream commit the certification was made against. */
  readonly commit: string;
  readonly scope: KimiReleaseScope;
  readonly capabilities: readonly KimiReleaseCapability[];
}

const BASELINE: readonly KimiReleaseCapability[] = Object.freeze([
  "hook-schema",
  "web-preactivation",
  "print-cancels-plan",
  "local-environment",
  "agent-state",
  "modern-ws-control",
  "bounded-swarm",
  "web-json-ready",
  "taskstop-gates-detach",
]);

const STOCK_29: readonly KimiReleaseCapability[] = Object.freeze([
  "hook-schema",
  "acp-preparation",
  "strict-local-context",
  "text-block-result",
  "print-cancels-plan",
  "local-environment",
  "bounded-swarm",
  "taskstop-gates-detach",
]);

const STOCK_291: readonly KimiReleaseCapability[] = Object.freeze([
  ...STOCK_29,
  "parse-rejects-invalid-arguments",
]);

const STOCK_2100: readonly KimiReleaseCapability[] = Object.freeze([
  ...STOCK_291,
  "hook-config-watch",
]);

/** A timed-out Bash moves to the background whatever the tool policy says (`bashTool.ts`). */
const STOCK_2110: readonly KimiReleaseCapability[] = Object.freeze(
  STOCK_2100.filter((capability) => capability !== "taskstop-gates-detach"),
);

/** Ascending. Order is visible in error messages and in the exported version arrays. */
export const KIMI_V2_RELEASES: readonly KimiRelease[] = Object.freeze([
  { version: "2.8.0", commit: "46d9085f", scope: "all", capabilities: BASELINE },
  { version: "2.8.1", commit: "62402f17", scope: "all", capabilities: BASELINE },
  { version: "2.9.0", commit: "914549ff", scope: "all", capabilities: STOCK_29 },
  { version: "2.9.1", commit: "7216a4ce", scope: "all", capabilities: STOCK_291 },
  { version: "2.10.0", commit: "1597e9c3", scope: "all", capabilities: STOCK_2100 },
  { version: "2.10.1", commit: "a0315bca", scope: "all", capabilities: STOCK_2100 },
  { version: "2.10.2", commit: "817e5b32", scope: "all", capabilities: STOCK_2100 },
  { version: "2.11.0", commit: "5ee2c92e", scope: "all", capabilities: STOCK_2110 },
  { version: "2.11.1", commit: "bb7aaadb", scope: "all", capabilities: STOCK_2110 },
  { version: "2.12.0", commit: "e5169a94", scope: "all", capabilities: STOCK_2110 },
] satisfies KimiRelease[]);

/** Which row's engine mechanics apply to a version, and whether that version is the row itself. */
export interface KimiReleaseResolution {
  readonly release: KimiRelease;
  /** True only for an exact row. A borrowed row never certifies anything. */
  readonly certified: boolean;
}

/**
 * Mechanics an uncertified release borrows from its row: the stricter local-context checks and fresh-print
 * argv (`--environment local`, which can only narrow where it runs).
 * Everything else (hook schema, swarm, web lifecycle, and every per-release
 * relaxation) stays exact, because each rests on behaviour proven for that
 * release only.
 */
const BORROWABLE_CAPABILITIES: ReadonlySet<KimiReleaseCapability> = new Set<KimiReleaseCapability>([
  "local-environment",
  "strict-local-context",
]);

const PLAIN_VERSION = /^(\d+)\.(\d+)\.(\d+)$/;

let smokeCandidateRelease: KimiRelease | undefined;

function versionTriple(version: string): readonly [number, number, number] | null {
  const match = PLAIN_VERSION.exec(version);
  return match === null ? null : [Number(match[1]), Number(match[2]), Number(match[3])];
}

function compareTriples(left: readonly number[], right: readonly number[]): number {
  for (let index = 0; index < 3; index += 1) {
    if (left[index] !== right[index]) return left[index]! - right[index]!;
  }
  return 0;
}

/**
 * Test-process-only registration for candidate smoke runs against an unreleased
 * or pre-certification `2.y.z` binary strictly above the floor. Never mutates
 * `KIMI_V2_RELEASES` and reads no environment variables.
 */
export function registerSmokeCandidateReleaseForTests(version: string): () => void {
  const triple = versionTriple(version);
  const floor = versionTriple(KIMI_V2_RELEASES[0]!.version);
  if (triple === null || triple[0] !== 2 || floor === null || compareTriples(triple, floor) < 0) {
    throw new Error(`Invalid smoke candidate release version: ${version}`);
  }
  if (KIMI_V2_RELEASES.some((release) => release.version === version)) {
    return () => {};
  }
  const registered: KimiRelease = Object.freeze({
    version,
    commit: "00000000",
    scope: "all",
    capabilities: resolveKimiRelease(version)!.release.capabilities,
  });
  smokeCandidateRelease = registered;
  return () => {
    if (smokeCandidateRelease === registered) smokeCandidateRelease = undefined;
  };
}

/**
 * The single answer to "which row's mechanics apply, and is it certified".
 * An exact row resolves to itself. Otherwise only a plain `2.y.z` (or `>= 2.8.0`
 * rolling-window major 2 release) strictly newer than the floor (`2.8.0`)
 * borrows the highest row at or below it; releases below the floor, pre-release
 * and build-suffixed versions, other majors, and `strict` resolve to null.
 */
export function resolveKimiRelease(
  version: string | null | undefined,
  options: { readonly strict?: boolean } = {},
): KimiReleaseResolution | null {
  if (typeof version !== "string") return null;
  const exact = KIMI_V2_RELEASES.find((release) => release.version === version);
  if (exact !== undefined) return { release: exact, certified: true };
  if (smokeCandidateRelease !== undefined && smokeCandidateRelease.version === version) {
    return { release: smokeCandidateRelease, certified: true };
  }
  if (options.strict === true) return null;
  const triple = versionTriple(version);
  if (triple === null || triple[0] !== 2) return null;
  let borrowed: KimiRelease | undefined;
  let lowest: readonly number[] | undefined;
  for (const release of KIMI_V2_RELEASES) {
    const row = versionTriple(release.version);
    if (row === null || row[0] !== 2) continue;
    if (lowest === undefined || compareTriples(row, lowest) < 0) lowest = row;
    if (compareTriples(row, triple) <= 0 &&
      (borrowed === undefined || compareTriples(row, versionTriple(borrowed.version)!) > 0)) {
      borrowed = release;
    }
  }
  if (lowest === undefined || borrowed === undefined || compareTriples(triple, lowest) <= 0) return null;
  return { release: borrowed, certified: false };
}

/**
 * True when the version's resolved row has the capability: exact rows report
 * their own list; an uncertified version only the borrowable mechanics.
 */
export function kimiReleaseHas(
  version: string | null | undefined,
  capability: KimiReleaseCapability,
): boolean {
  const resolved = resolveKimiRelease(version);
  if (resolved === null) return false;
  if (!resolved.certified && !BORROWABLE_CAPABILITIES.has(capability)) return false;
  return resolved.release.capabilities.includes(capability);
}

/** True only when this exact certified row has the capability; borrowed rows never qualify. */
export function kimiCertifiedReleaseHas(
  version: string | null | undefined,
  capability: KimiReleaseCapability,
): boolean {
  const resolved = resolveKimiRelease(version);
  return resolved !== null && resolved.certified && resolved.release.capabilities.includes(capability);
}

/** Exact versions with the capability, ascending. */
export function kimiVersionsWith(capability: KimiReleaseCapability): readonly string[] {
  return KIMI_V2_RELEASES
    .filter((release) => release.capabilities.includes(capability))
    .map((release) => release.version);
}

/** Exact versions certified with the scope, ascending. */
export function kimiVersionsInScope(scope: KimiReleaseScope): readonly string[] {
  return KIMI_V2_RELEASES.filter((release) => release.scope === scope).map((release) => release.version);
}

/** "a, b, c or d": the wording refusal and setup messages use to offer a choice of versions. */
export function formatVersionChoice(versions: readonly string[]): string {
  if (versions.length <= 1) return versions.join("");
  return `${versions.slice(0, -1).join(", ")} or ${versions.at(-1)}`;
}
