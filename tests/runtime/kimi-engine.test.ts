import { describe, expect, spyOn, test } from "bun:test";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";

import {
  assertExecutionPlanMatchesSpawn,
  classifyHistoricalEngineProvenance,
  executionPlanFromPersisted,
  persistedExecutionPlanFields,
  NATIVE_V2_CERTIFIED,
  NATIVE_V2_ANY_OPERATION_VERSIONS,
  NATIVE_V2_SAFETY_PROFILE,
  assertResumeEngineCompatible,
  assertNoUnsafeExperimentalSelector,
  isNativeV2CertifiedVersion,
  selectIntendedEngine,
  prepareKimiExecutionPlan,
  reconcileHistoricalJobProvenance,
} from "../../runtime/kimi-engine.js";
import { JobStore } from "../../runtime/job-store.js";
import { RuntimeError } from "../../runtime/errors.js";
import * as hookInstall from "../../runtime/hooks/install.js";
import { buildHookShellCommand } from "../../runtime/hooks/install-paths.js";
import { experimentalSelectorsWarning, WORKSPACE_TRUST_DISABLED_WARNING } from "../../runtime/native-v2-preflight.js";
import { KIMI_MINIMUM_CERTIFIED_VERSION } from "../../runtime/kimi-version-probe.js";
import { usesBoundedSwarmPolicy } from "../../runtime/swarm-policy.js";
import { ensurePluginPaths, resolvePluginPaths } from "../../runtime/paths.js";
import { cleanupTestPath, createTestPluginDataRoot } from "../helpers/test-env.js";

const mockCliPath = path.join(process.cwd(), "tests/helpers/mock-kimi-cli.ts");

describe("kimi execution plan (>= 2.8.0 floor)", () => {
  test("refuses explicit legacy-v1 plans in 3.1.0+", async () => {
    const cwd = await createTestPluginDataRoot("kimi-engine-legacy-refused");
    try {
      await expect(
        prepareKimiExecutionPlan({
          operationKind: "rescue",
          cwd,
          env: {
            ...process.env,
            KIMI_PLUGIN_CC_KIMI_BIN: "bun",
            KIMI_PLUGIN_CC_SKIP_HOOK_CHECK: "1",
            KIMI_PLUGIN_CC_KIMI_PREFIX_ARGS: JSON.stringify(["run", mockCliPath]),
            KIMI_PLUGIN_CC_MOCK_VERSION: "0.39.0",
          },
          intendedEngine: "legacy-v1",
        }),
      ).rejects.toMatchObject({
        code: "KIMI_CAPABILITY_NOT_CERTIFIED",
        details: {
          refusal_kind: "legacy-v1-unsupported",
          retryable_after_setup: false,
          minimum_version: KIMI_MINIMUM_CERTIFIED_VERSION,
        },
      });
    } finally {
      await cleanupTestPath(cwd);
    }
  });

  test("every certified swarm version requires the bounded execution policy", () => {
    for (const operationKind of ["swarm", "swarm-write"] as const) {
      const versions = NATIVE_V2_CERTIFIED.get(operationKind)!;
      expect(versions.length).toBeGreaterThan(0);
      for (const kimiVersion of versions) {
        expect(usesBoundedSwarmPolicy({
          operationKind, intendedEngine: "native-v2", kimiVersion,
        }), `${operationKind} ${kimiVersion} must use the bounded execution policy`).toBe(true);
      }
    }
  });

  test("native-v2 certifies only the exact >= 2.8.0 per-operation set under the no-plan profile", async () => {
    expect(NATIVE_V2_ANY_OPERATION_VERSIONS).toEqual(["2.8.0", "2.8.1", "2.9.0", "2.9.1", "2.10.0", "2.10.1", "2.10.2", "2.11.0", "2.11.1", "2.12.0"]);
    for (const operationKind of ["swarm", "swarm-write"] as const) {
      expect(NATIVE_V2_CERTIFIED.get(operationKind)).toEqual(["2.8.0", "2.8.1", "2.9.0", "2.9.1", "2.10.0", "2.10.1", "2.10.2", "2.11.0", "2.11.1", "2.12.0"]);
    }
    expect([...NATIVE_V2_CERTIFIED.keys()].sort()).toEqual(
      ["ask", "challenge", "pursue", "rescue", "review", "swarm", "swarm-write"],
    );
    const cwd = await createTestPluginDataRoot("kimi-engine-v2-plan");
    const kimiHome = path.join(cwd, "kimi-home");
    const env = {
      ...process.env,
      KIMI_PLUGIN_CC_KIMI_BIN: "bun",
      KIMI_PLUGIN_CC_SKIP_HOOK_CHECK: "1",
      KIMI_PLUGIN_CC_KIMI_PREFIX_ARGS: JSON.stringify(["run", mockCliPath]),
      KIMI_CODE_HOME: kimiHome,
      KIMI_CODE_EXPERIMENTAL_FLAG: "",
      KIMI_CODE_EXPERIMENTAL_TOWER: "",
      KIMI_CODE_EXPERIMENTAL_SUBAGENT_FORK: "",
    };
    try {
      for (const operationKind of NATIVE_V2_CERTIFIED.keys()) {
        const plan = await prepareKimiExecutionPlan({
          operationKind,
          cwd,
          env: { ...env, KIMI_PLUGIN_CC_MOCK_VERSION: "2.8.0" },
        });
        expect(plan).toMatchObject({
          operationKind,
          intendedEngine: "native-v2",
          kimiVersion: "2.8.0",
          certification: "certified",
          safetyProfile: NATIVE_V2_SAFETY_PROFILE,
        });
        expect(() => assertExecutionPlanMatchesSpawn(plan, plan.command, plan.prefixArgs)).not.toThrow();
      }

      // A "v" prefix normalizes to the same exact version.
      await expect(
        prepareKimiExecutionPlan({
          operationKind: "ask",
          cwd,
          env: { ...env, KIMI_PLUGIN_CC_MOCK_VERSION: "v2.8.0" },
        }),
      ).resolves.toMatchObject({ intendedEngine: "native-v2", kimiVersion: "2.8.0", certification: "certified" });

      // Pre-2.8.0 versions, pre-release/build suffixes, and non-2.x versions refuse all operations.
      // Unlisted plain 2.x > 2.8.0 runs read-only operations uncertified (G1 below) and refuses write/swarm.
      const uncertifiedReadOnly = new Set(["ask", "review", "challenge"]);
      const belowFloor = new Set(["0.39.0", "0.41.0", "0.42.0", "2.0.0", "2.5.3", "2.6.0", "2.6.2", "2.7.2", "2.7.3", "2.7.4"]);
      for (const version of [
        "0.39.0", "0.41.0", "0.42.0", "2.0.0", "2.5.3", "2.6.0", "2.6.2", "2.7.2", "2.7.3", "2.7.4",
        "2.8.0-rc.1", "2.8.0+unreviewed", "2.8.1-rc.1", "2.8.2", "3.0.0",
      ]) {
        const borrowable = /^2\.\d+\.\d+$/.test(version) && version.localeCompare("2.8.0", "en", { numeric: true }) > 0;
        const expectedRefusalKind = belowFloor.has(version) ? "legacy-v1-unsupported" : "v2-version-not-certified";
        for (const operationKind of NATIVE_V2_CERTIFIED.keys()) {
          if (borrowable && uncertifiedReadOnly.has(operationKind)) continue;
          await expect(
            prepareKimiExecutionPlan({
              operationKind,
              cwd,
              env: { ...env, KIMI_PLUGIN_CC_MOCK_VERSION: version },
            }),
          ).rejects.toMatchObject({
            code: "KIMI_CAPABILITY_NOT_CERTIFIED",
            details: {
              refusal_kind: expectedRefusalKind,
              intended_engine: "native-v2",
              kimi_version: version,
              retryable_after_setup: false,
            },
          });
        }
      }
    } finally {
      await cleanupTestPath(cwd);
    }
  }, 30_000);

  test("G4: fresh certified non-swarm plans accept environments.default; swarm and uncertified still refuse", async () => {
    const cwd = await createTestPluginDataRoot("kimi-engine-g4");
    const kimiHome = path.join(cwd, "kimi-home");
    await mkdir(kimiHome, { recursive: true });
    await writeFile(path.join(kimiHome, "config.toml"), '[environments]\ndefault = "build"\n');
    const env = {
      ...process.env,
      KIMI_PLUGIN_CC_KIMI_BIN: "bun",
      KIMI_PLUGIN_CC_SKIP_HOOK_CHECK: "1",
      KIMI_PLUGIN_CC_KIMI_PREFIX_ARGS: JSON.stringify(["run", mockCliPath]),
      KIMI_PLUGIN_CC_DATA: path.join(cwd, "plugin-data"),
      KIMI_CODE_HOME: kimiHome,
      KIMI_PLUGIN_CC_MOCK_VERSION: "2.8.0",
    };
    const stderr = { write: () => true } as unknown as NodeJS.WritableStream;
    try {
      for (const operationKind of ["ask", "rescue"] as const) {
        await expect(prepareKimiExecutionPlan({ operationKind, cwd, env, stderr }))
          .resolves.toMatchObject({ certification: "certified", kimiVersion: "2.8.0" });
      }
      for (const [operationKind, version] of [["swarm", "2.8.0"], ["ask", "2.99.0"]] as const) {
        await expect(prepareKimiExecutionPlan({
          operationKind, cwd, env: { ...env, KIMI_PLUGIN_CC_MOCK_VERSION: version }, stderr,
        })).rejects.toMatchObject({ code: "CLI_V2_ENVIRONMENT_UNSAFE" });
      }
    } finally {
      await cleanupTestPath(cwd);
    }
  });

  test("G5: disabled workspace trust reaches the plan warnings and stderr", async () => {
    const cwd = await createTestPluginDataRoot("kimi-engine-g5");
    const kimiHome = path.join(cwd, "kimi-home");
    await mkdir(kimiHome, { recursive: true });
    await writeFile(path.join(kimiHome, "config.toml"), "[workspace]\nrequire_trust = false\n");
    const chunks: string[] = [];
    const stderr = { write: (chunk: string) => { chunks.push(chunk); return true; } } as unknown as NodeJS.WritableStream;
    try {
      const plan = await prepareKimiExecutionPlan({
        operationKind: "ask",
        cwd,
        env: {
          ...process.env,
          KIMI_PLUGIN_CC_KIMI_BIN: "bun",
          KIMI_PLUGIN_CC_SKIP_HOOK_CHECK: "1",
          KIMI_PLUGIN_CC_KIMI_PREFIX_ARGS: JSON.stringify(["run", mockCliPath]),
          KIMI_CODE_HOME: kimiHome,
          KIMI_PLUGIN_CC_MOCK_VERSION: "2.8.0",
        },
        stderr,
      });
      expect(plan.warnings).toEqual([WORKSPACE_TRUST_DISABLED_WARNING]);
      expect(JSON.parse(persistedExecutionPlanFields(plan).warnings!)).toEqual([WORKSPACE_TRUST_DISABLED_WARNING]);
      expect(chunks.join("")).toContain(WORKSPACE_TRUST_DISABLED_WARNING);
    } finally {
      await cleanupTestPath(cwd);
    }
  });

  test("G6: the job plan records the marker-repair warning of a tolerated hook", async () => {
    const cwd = await createTestPluginDataRoot("kimi-engine-g6");
    const kimiHome = path.join(cwd, "kimi-home");
    const hookPath = path.join(cwd, "dist", "hooks", "approval-hook.js");
    await mkdir(kimiHome, { recursive: true });
    await mkdir(path.dirname(hookPath), { recursive: true });
    await writeFile(hookPath, "// hook\n");
    const env = {
      ...process.env,
      KIMI_PLUGIN_CC_KIMI_BIN: "bun",
      KIMI_PLUGIN_CC_KIMI_PREFIX_ARGS: JSON.stringify(["run", mockCliPath]),
      KIMI_CODE_HOME: kimiHome,
      KIMI_PLUGIN_CC_HOOK_SCRIPT: hookPath,
      KIMI_PLUGIN_CC_SKIP_HOOK_CHECK: "",
      KIMI_PLUGIN_CC_MOCK_VERSION: "2.8.0",
    };
    const block = [
      "# === BEGIN kimi-plugin-cc-managed (v3.1.0) ===", "[[hooks]]", 'event = "PreToolUse"',
      `command = ${JSON.stringify(buildHookShellCommand(hookPath, env))}`, "timeout = 15", "# === END kimi-plugin-cc-managed ===",
    ];
    const stderr = { write: () => true } as unknown as NodeJS.WritableStream;
    try {
      await writeFile(path.join(kimiHome, "config.toml"), [...block, ...block].join("\n"));
      const plan = await prepareKimiExecutionPlan({ operationKind: "ask", cwd, env, stderr });
      expect(plan.warnings).toHaveLength(1);
      expect(plan.warnings![0]).toContain("duplicate managed blocks");
      await writeFile(path.join(kimiHome, "config.toml"), block.join("\n"));
      const clean = await prepareKimiExecutionPlan({ operationKind: "ask", cwd, env, stderr });
      expect("warnings" in clean).toBe(false);
    } finally {
      await cleanupTestPath(cwd);
    }
  });

  test("G2: fresh certified non-swarm plans on cancelling rows accept default_plan_mode; swarm and uncertified refuse", async () => {
    const cwd = await createTestPluginDataRoot("kimi-engine-g2");
    const kimiHome = path.join(cwd, "kimi-home");
    await mkdir(kimiHome, { recursive: true });
    await writeFile(path.join(kimiHome, "config.toml"), "default_plan_mode = true\n");
    const env = {
      ...process.env,
      KIMI_PLUGIN_CC_KIMI_BIN: "bun",
      KIMI_PLUGIN_CC_SKIP_HOOK_CHECK: "1",
      KIMI_PLUGIN_CC_KIMI_PREFIX_ARGS: JSON.stringify(["run", mockCliPath]),
      KIMI_PLUGIN_CC_DATA: path.join(cwd, "plugin-data"),
      KIMI_CODE_HOME: kimiHome,
    };
    const stderr = { write: () => true } as unknown as NodeJS.WritableStream;
    try {
      for (const operationKind of ["ask", "rescue", "pursue"] as const) {
        await expect(prepareKimiExecutionPlan({
          operationKind, cwd, env: { ...env, KIMI_PLUGIN_CC_MOCK_VERSION: "2.8.0" }, stderr,
        })).resolves.toMatchObject({ certification: "certified" });
      }
      for (const [operationKind, version] of [["swarm", "2.8.0"], ["ask", "2.99.0"]] as const) {
        await expect(prepareKimiExecutionPlan({
          operationKind, cwd, env: { ...env, KIMI_PLUGIN_CC_MOCK_VERSION: version }, stderr,
        })).rejects.toMatchObject({
          code: "CLI_V2_PLAN_MODE_CONFIGURED",
          stage: "kimi-engine.plan",
          details: { refusal_kind: "v2-plan-mode-configured", retryable_after_setup: false },
        });
      }
    } finally {
      await cleanupTestPath(cwd);
    }
  });

  test("selectIntendedEngine always routes to native-v2 in 3.1.0+", () => {
    expect(selectIntendedEngine("review", { version: "2.8.0" })).toBe("native-v2");
    expect(selectIntendedEngine("swarm-write", { version: "v2.8.0" })).toBe("native-v2");
    expect(selectIntendedEngine("rescue", { version: "2.99.0" })).toBe("native-v2");
    expect(selectIntendedEngine("review", { version: "2.7.3" })).toBe("native-v2");
    expect(selectIntendedEngine("review", { version: "0.41.0" })).toBe("native-v2");
  });

  test("G1: an unlisted 2.x above 2.8.0 runs read-only operations uncertified with a warning", async () => {
    const cwd = await createTestPluginDataRoot("kimi-engine-g1");
    const env = {
      ...process.env,
      KIMI_PLUGIN_CC_KIMI_BIN: "bun",
      KIMI_PLUGIN_CC_SKIP_HOOK_CHECK: "1",
      KIMI_PLUGIN_CC_KIMI_PREFIX_ARGS: JSON.stringify(["run", mockCliPath]),
      KIMI_PLUGIN_CC_DATA: path.join(cwd, "plugin-data"),
      KIMI_CODE_HOME: path.join(cwd, "kimi-home"),
      KIMI_PLUGIN_CC_STRICT_VERSIONS: "",
      KIMI_PLUGIN_CC_MOCK_VERSION: "2.99.0",
    };
    const stderrChunks: string[] = [];
    const stderr = { write: (chunk: string) => { stderrChunks.push(chunk); return true; } } as unknown as NodeJS.WritableStream;
    try {
      for (const operationKind of ["ask", "review", "challenge"] as const) {
        const plan = await prepareKimiExecutionPlan({ operationKind, cwd, env, stderr });
        const warning = `kimi-code 2.99.0 is not certified by this plugin release; running ${operationKind} read-only with 2.12.0 mechanics.`;
        expect(plan).toMatchObject({
          operationKind, intendedEngine: "native-v2", kimiVersion: "2.99.0",
          certification: "uncertified", safetyProfile: NATIVE_V2_SAFETY_PROFILE, warnings: [warning],
        });
        expect(stderrChunks.at(-1)).toContain(warning);
        expect(() => assertExecutionPlanMatchesSpawn(plan, plan.command, plan.prefixArgs, env)).not.toThrow();
        const restored = executionPlanFromPersisted(persistedExecutionPlanFields(plan));
        expect(restored.certification).toBe("uncertified");
        expect(() => assertExecutionPlanMatchesSpawn(restored, plan.command, plan.prefixArgs, env)).not.toThrow();
        expect(() => assertExecutionPlanMatchesSpawn(restored, plan.command, plan.prefixArgs, {
          ...env, KIMI_PLUGIN_CC_STRICT_VERSIONS: "1",
        })).toThrowError(expect.objectContaining({ code: "KIMI_CAPABILITY_NOT_CERTIFIED" }));
        expect(() => assertExecutionPlanMatchesSpawn({ ...plan, certification: "certified" }, plan.command, plan.prefixArgs, env))
          .toThrowError(expect.objectContaining({ code: "KIMI_CAPABILITY_NOT_CERTIFIED" }));
      }

      const nextPatch = await prepareKimiExecutionPlan({
        operationKind: "ask", cwd, env: { ...env, KIMI_PLUGIN_CC_MOCK_VERSION: "2.8.2" }, stderr,
      });
      expect(nextPatch.warnings).toEqual([
        "kimi-code 2.8.2 is not certified by this plugin release; running ask read-only with 2.8.1 mechanics.",
      ]);

      for (const operationKind of ["rescue", "pursue", "swarm", "swarm-write"] as const) {
        await expect(prepareKimiExecutionPlan({ operationKind, cwd, env, stderr })).rejects.toMatchObject({
          code: "KIMI_CAPABILITY_NOT_CERTIFIED",
          message: expect.stringContaining("write and swarm operations need an exact certified release"),
          details: { refusal_kind: "v2-version-not-certified", intended_engine: "native-v2", kimi_version: "2.99.0" },
        });
        const forged = {
          schemaVersion: 1 as const, operationKind, intendedEngine: "native-v2" as const, command: process.execPath,
          prefixArgs: [], kimiVersion: "2.99.0", certification: "uncertified" as const, resumedFromJobId: null,
          safetyProfile: NATIVE_V2_SAFETY_PROFILE,
        };
        expect(() => assertExecutionPlanMatchesSpawn(forged, process.execPath, [], env))
          .toThrowError(expect.objectContaining({ code: "KIMI_CAPABILITY_NOT_CERTIFIED" }));
      }

      await expect(prepareKimiExecutionPlan({
        operationKind: "ask", cwd, env: { ...env, KIMI_PLUGIN_CC_STRICT_VERSIONS: "1" }, stderr,
      })).rejects.toMatchObject({
        code: "KIMI_CAPABILITY_NOT_CERTIFIED",
        message: expect.stringContaining("KIMI_PLUGIN_CC_STRICT_VERSIONS=1 is set"),
        details: { refusal_kind: "v2-version-not-certified" },
      });

      // Suffixed, other-major, and below-2.8.0 versions never borrow.
      for (const [version, expectedRefusalKind] of [
        ["2.99.0-rc.1", "v2-version-not-certified"],
        ["2.99.0+build", "v2-version-not-certified"],
        ["3.0.0", "v2-version-not-certified"],
        ["1.9.0", "legacy-v1-unsupported"],
        ["2.7.3", "legacy-v1-unsupported"],
        ["2.7.4", "legacy-v1-unsupported"],
      ] as const) {
        await expect(prepareKimiExecutionPlan({
          operationKind: "ask", cwd, env: { ...env, KIMI_PLUGIN_CC_MOCK_VERSION: version }, stderr,
        })).rejects.toMatchObject({ code: "KIMI_CAPABILITY_NOT_CERTIFIED", details: { refusal_kind: expectedRefusalKind } });
      }

      const exactPlan = await prepareKimiExecutionPlan({
        operationKind: "ask", cwd, env: { ...env, KIMI_PLUGIN_CC_MOCK_VERSION: "2.8.0" }, stderr,
      });
      expect(() => assertExecutionPlanMatchesSpawn({ ...exactPlan, certification: "uncertified" }, exactPlan.command, exactPlan.prefixArgs, env))
        .toThrowError(expect.objectContaining({ code: "KIMI_EXECUTION_PLAN_INVALID" }));
      expect(exactPlan.certification).toBe("certified");
      expect("warnings" in exactPlan).toBe(false);
    } finally {
      await cleanupTestPath(cwd);
    }
  });

  test("isNativeV2CertifiedVersion recognizes exactly the certified >= 2.8.0 versions", () => {
    expect(isNativeV2CertifiedVersion("2.8.0")).toBe(true);
    expect(isNativeV2CertifiedVersion("v2.8.0")).toBe(true);
    expect(isNativeV2CertifiedVersion("2.8.1")).toBe(true);
    expect(isNativeV2CertifiedVersion("v2.8.1")).toBe(true);
    expect(isNativeV2CertifiedVersion("2.8.2")).toBe(false);
    expect(isNativeV2CertifiedVersion("2.7.3")).toBe(false);
    expect(isNativeV2CertifiedVersion("2.6.0")).toBe(false);
    expect(isNativeV2CertifiedVersion("0.42.0")).toBe(false);
    expect(isNativeV2CertifiedVersion("0.41.0")).toBe(false);
    expect(isNativeV2CertifiedVersion("garbage")).toBe(false);
  });

  test("native-v2 test-bypass plans carry the safety profile when explicitly requested and require the env seam at spawn", async () => {
    const cwd = await createTestPluginDataRoot("kimi-engine-v2-bypass");
    const kimiHome = path.join(cwd, "kimi-home");
    const env = {
      ...process.env,
      KIMI_PLUGIN_CC_KIMI_BIN: "bun",
      KIMI_PLUGIN_CC_SKIP_HOOK_CHECK: "1",
      KIMI_PLUGIN_CC_KIMI_PREFIX_ARGS: JSON.stringify(["run", mockCliPath]),
      KIMI_PLUGIN_CC_SKIP_VERSION_PROBE: "1",
      KIMI_CODE_HOME: kimiHome,
    };
    try {
      const plan = await prepareKimiExecutionPlan({
        operationKind: "review",
        cwd,
        env,
        intendedEngine: "native-v2",
      });
      expect(plan).toMatchObject({
        intendedEngine: "native-v2",
        certification: "test-bypass",
        kimiVersion: null,
        safetyProfile: NATIVE_V2_SAFETY_PROFILE,
      });
      expect(() =>
        assertExecutionPlanMatchesSpawn(plan, plan.command, ["run", mockCliPath], {}),
      ).toThrowError(expect.objectContaining({ code: "KIMI_EXECUTION_PLAN_INVALID" }));
      expect(() =>
        assertExecutionPlanMatchesSpawn(plan, plan.command, ["run", mockCliPath], env),
      ).not.toThrow();
    } finally {
      await cleanupTestPath(cwd);
    }
  });

  test("resume lineage: unknown rows refuse native-v2 and proven engines never cross", () => {
    const base = {
      job_id: "job-1",
      kimi_session_id: "session_abc",
    } as unknown as import("../../runtime/job-store.js").JobRecord;
    const unknown = { ...base, observed_engine: null };
    expect(() => assertResumeEngineCompatible(unknown, "native-v2", "rescue")).toThrowError(
      expect.objectContaining({
        code: "KIMI_SESSION_LINEAGE_UNKNOWN",
        details: expect.objectContaining({
          refusal_kind: "session-lineage-unknown",
          retryable_after_setup: false,
          source_job_id: "job-1",
          target_engine: "native-v2",
        }),
      }),
    );
    const v1 = { ...base, observed_engine: "legacy-v1" as const };
    expect(() => assertResumeEngineCompatible(v1, "native-v2", "ask")).toThrowError(
      expect.objectContaining({ code: "KIMI_SESSION_ENGINE_MISMATCH" }),
    );
    const v2 = { ...base, observed_engine: "native-v2" as const };
    expect(() => assertResumeEngineCompatible(v2, "native-v2", "ask")).not.toThrow();
    expect(() => assertResumeEngineCompatible(v2, "legacy-v1", "ask")).toThrowError(
      expect.objectContaining({ code: "KIMI_SESSION_ENGINE_MISMATCH" }),
    );
  });

  test("G3b: the master flag refuses legacy-v1 and plan-less launches; native-v2 strips it and uncertified warns", async () => {
    const env = { KIMI_CODE_EXPERIMENTAL_FLAG: "on" };
    const refused = { code: "CLI_V2_HOOK_ORDER_UNSAFE", details: { refusal_kind: "v2-hook-order-unsafe" } };
    expect(() => assertNoUnsafeExperimentalSelector(env, "t", { intendedEngine: "native-v2" })).not.toThrow();
    for (const plan of [{ intendedEngine: "legacy-v1" as const }, undefined]) {
      expect(() => assertNoUnsafeExperimentalSelector(env, "t", plan)).toThrowError(expect.objectContaining({ code: refused.code }));
    }

    const cwd = await createTestPluginDataRoot("kimi-engine-g3b");
    const base = {
      ...process.env,
      KIMI_PLUGIN_CC_KIMI_BIN: "bun",
      KIMI_PLUGIN_CC_SKIP_HOOK_CHECK: "1",
      KIMI_PLUGIN_CC_KIMI_PREFIX_ARGS: JSON.stringify(["run", mockCliPath]),
      KIMI_PLUGIN_CC_DATA: path.join(cwd, "plugin-data"),
      KIMI_CODE_HOME: path.join(cwd, "kimi-home"),
      KIMI_PLUGIN_CC_STRICT_VERSIONS: "",
      KIMI_PLUGIN_CC_SKIP_VERSION_PROBE: "",
      KIMI_CODE_EXPERIMENTAL_FLAG: "1",
    };
    const stderr = { write: () => true } as unknown as NodeJS.WritableStream;
    try {
      await expect(prepareKimiExecutionPlan({
        operationKind: "ask", cwd, env: { ...base, KIMI_PLUGIN_CC_MOCK_VERSION: "2.8.0" }, stderr,
      })).resolves.toMatchObject({ intendedEngine: "native-v2", certification: "certified" });
      await expect(prepareKimiExecutionPlan({
        operationKind: "ask", cwd, env: { ...base, KIMI_PLUGIN_CC_SKIP_VERSION_PROBE: "1" }, stderr,
      })).resolves.toMatchObject({ intendedEngine: "native-v2", certification: "test-bypass" });
      const uncertified = await prepareKimiExecutionPlan({
        operationKind: "ask", cwd, env: { ...base, KIMI_PLUGIN_CC_MOCK_VERSION: "2.99.0" }, stderr,
      });
      expect(uncertified).toMatchObject({ intendedEngine: "native-v2", certification: "uncertified" });
      expect(uncertified.warnings).toContain(experimentalSelectorsWarning(["env:KIMI_CODE_EXPERIMENTAL_FLAG"]));
    } finally {
      await cleanupTestPath(cwd);
    }
  });

  test("refuses command drift from a certified plan", async () => {
    const cwd = await createTestPluginDataRoot("kimi-engine-drift");
    try {
      const plan = await prepareKimiExecutionPlan({
        operationKind: "ask",
        cwd,
        env: {
          ...process.env,
          KIMI_PLUGIN_CC_KIMI_BIN: "bun",
          KIMI_PLUGIN_CC_SKIP_HOOK_CHECK: "1",
          KIMI_PLUGIN_CC_KIMI_PREFIX_ARGS: JSON.stringify(["run", mockCliPath]),
          KIMI_CODE_HOME: path.join(cwd, "kimi-home"),
          KIMI_PLUGIN_CC_MOCK_VERSION: "2.8.0",
        },
      });
      expect(() => assertExecutionPlanMatchesSpawn(plan, plan.command, ["run", "/other.ts"]))
        .toThrowError(expect.objectContaining({ code: "KIMI_EXECUTION_PLAN_MISMATCH" }));
    } finally {
      await cleanupTestPath(cwd);
    }
  });

  test("revalidates deserialized certification at the subprocess boundary", () => {
    expect(() =>
      assertExecutionPlanMatchesSpawn(
        {
          schemaVersion: 1,
          operationKind: "review",
          intendedEngine: "legacy-v1",
          command: process.execPath,
          prefixArgs: [],
          kimiVersion: "0.41.0",
          certification: "certified",
          resumedFromJobId: null,
          safetyProfile: null,
        },
        process.execPath,
        [],
      ),
    ).toThrowError(expect.objectContaining({ code: "KIMI_EXECUTION_PLAN_INVALID" }));

    const v2Plan = {
      schemaVersion: 1 as const,
      operationKind: "review" as const,
      intendedEngine: "native-v2" as const,
      command: process.execPath,
      prefixArgs: [],
      kimiVersion: "2.8.0",
      certification: "certified" as const,
      resumedFromJobId: null,
      safetyProfile: NATIVE_V2_SAFETY_PROFILE,
    };
    expect(() => assertExecutionPlanMatchesSpawn(v2Plan, process.execPath, [])).not.toThrow();
    expect(() =>
      assertExecutionPlanMatchesSpawn({ ...v2Plan, safetyProfile: null }, process.execPath, []),
    ).toThrowError(expect.objectContaining({ code: "KIMI_EXECUTION_PLAN_INVALID" }));
    expect(() =>
      assertExecutionPlanMatchesSpawn({ ...v2Plan, kimiVersion: "2.7.3" }, process.execPath, []),
    ).toThrowError(expect.objectContaining({ code: "KIMI_CAPABILITY_NOT_CERTIFIED" }));
    expect(() =>
      assertExecutionPlanMatchesSpawn(
        { ...v2Plan, intendedEngine: "legacy-v1", kimiVersion: "0.39.0" },
        process.execPath,
        [],
      ),
    ).toThrowError(expect.objectContaining({ code: "KIMI_EXECUTION_PLAN_INVALID" }));
  });

  test("persisted v2 plans round-trip the safety profile and reject an unknown one", () => {
    const persisted = {
      operation_kind: "ask" as const,
      intended_engine: "native-v2" as const,
      kimi_version: "2.8.0",
      kimi_command: process.execPath,
      kimi_prefix_args: "[]",
      plan_certification: "certified" as const,
      resumed_from_job_id: null,
      safety_profile: NATIVE_V2_SAFETY_PROFILE,
    };
    expect(executionPlanFromPersisted(persisted).safetyProfile).toBe(NATIVE_V2_SAFETY_PROFILE);
    expect(() =>
      executionPlanFromPersisted({ ...persisted, safety_profile: "native-v2-yolo/9" as never }),
    ).toThrowError(expect.objectContaining({ code: "KIMI_EXECUTION_PLAN_INVALID" }));
    const { safety_profile: _dropped, ...historical } = persisted;
    const plan = executionPlanFromPersisted(historical);
    expect(plan.safetyProfile).toBeNull();
    expect(() => assertExecutionPlanMatchesSpawn(plan, process.execPath, [])).toThrowError(
      expect.objectContaining({ code: "KIMI_EXECUTION_PLAN_INVALID" }),
    );
  });

  test("rejects malformed persisted plan enums and bypass/version conflicts", () => {
    const persisted = {
      operation_kind: "review" as const,
      intended_engine: "native-v2" as const,
      kimi_version: "2.8.0",
      kimi_command: process.execPath,
      kimi_prefix_args: "[]",
      plan_certification: "certified" as const,
      resumed_from_job_id: null,
      safety_profile: null,
    };

    expect(() =>
      executionPlanFromPersisted({ ...persisted, operation_kind: "tower" as never }),
    ).toThrowError(expect.objectContaining({ code: "KIMI_EXECUTION_PLAN_INVALID" }));

    const bypassWithVersion = executionPlanFromPersisted({
      ...persisted,
      plan_certification: "test-bypass",
    });
    expect(() =>
      assertExecutionPlanMatchesSpawn(bypassWithVersion, process.execPath, []),
    ).toThrowError(expect.objectContaining({ code: "KIMI_EXECUTION_PLAN_INVALID" }));

    const validBypass = executionPlanFromPersisted({
      ...persisted,
      kimi_version: null,
      plan_certification: "test-bypass",
    });
    expect(() =>
      assertExecutionPlanMatchesSpawn(validBypass, process.execPath, []),
    ).toThrowError(expect.objectContaining({ code: "KIMI_EXECUTION_PLAN_INVALID" }));
    expect(() =>
      assertExecutionPlanMatchesSpawn(validBypass, process.execPath, [], {
        KIMI_PLUGIN_CC_SKIP_VERSION_PROBE: "1",
      }),
    ).not.toThrow();
  });
});

describe("historical engine provenance", () => {
  test("leaves a log without positive engine evidence unknown", () => {
    const result = classifyHistoricalEngineProvenance(
      `${JSON.stringify({ direction: "meta", message: { commandType: "ask" } })}\n`,
    );
    expect(result).toEqual({
      observedEngine: null,
      kimiVersion: null,
      operationKind: "ask",
      evidence: [],
      conflict: false,
    });
  });

  test("classifies historical forced-v1 and native-v2 stream evidence", () => {
    const legacy = classifyHistoricalEngineProvenance(
      [
        JSON.stringify({ event: "spawn", command_label: "swarm", legacy_v1_forced: true }),
        JSON.stringify({ event: "exit", exit_code: 0 }),
      ].join("\n"),
    );
    expect(legacy.observedEngine).toBe("legacy-v1");
    expect(legacy.operationKind).toBe("swarm");

    const native = classifyHistoricalEngineProvenance(
      `${JSON.stringify({ event: "system_version", version: "2.8.0" })}\n`,
    );
    expect(native.observedEngine).toBe("native-v2");
    expect(native.kimiVersion).toBe("2.8.0");
  });

  test("uses explicit operation evidence and leaves an old ambiguous rescue label unknown", () => {
    const explicitPursue = classifyHistoricalEngineProvenance(
      [
        JSON.stringify({
          event: "spawn",
          command_label: "rescue",
          operation_kind: "pursue",
          legacy_v1_forced: true,
        }),
        JSON.stringify({ event: "exit", exit_code: 0 }),
      ].join("\n"),
    );
    expect(explicitPursue.operationKind).toBe("pursue");

    const oldAmbiguous = classifyHistoricalEngineProvenance(
      [
        JSON.stringify({ event: "spawn", command_label: "rescue", legacy_v1_forced: true }),
        JSON.stringify({ event: "exit", exit_code: 0 }),
      ].join("\n"),
    );
    expect(oldAmbiguous.operationKind).toBeNull();
    expect(oldAmbiguous.observedEngine).toBe("legacy-v1");
  });

  test("uses old wire protocol evidence and refuses conflicting inference", () => {
    const legacy = classifyHistoricalEngineProvenance(
      `${JSON.stringify({ type: "metadata", protocol_version: "1.4", created_at: 1 })}\n`,
    );
    expect(legacy.observedEngine).toBe("legacy-v1");

    const unrelatedRpcProtocol = classifyHistoricalEngineProvenance(
      `${JSON.stringify({ direction: "in", message: { result: { protocol_version: "1.10" } } })}\n`,
    );
    expect(unrelatedRpcProtocol.observedEngine).toBeNull();

    const conflict = classifyHistoricalEngineProvenance(
      [
        JSON.stringify({ event: "spawn", legacy_v1_forced: true }),
        JSON.stringify({ event: "record", record: { role: "assistant", content: "x" } }),
        JSON.stringify({ event: "system_version", version: "2.8.0" }),
      ].join("\n"),
    );
    expect(conflict.conflict).toBe(true);
    expect(conflict.observedEngine).toBeNull();
  });

  test("persists positive forensic evidence without reordering the old job", async () => {
    const pluginDataRoot = await createTestPluginDataRoot("kimi-engine-forensic-persist");
    const paths = resolvePluginPaths({ ...process.env, KIMI_PLUGIN_CC_DATA: pluginDataRoot });
    await ensurePluginPaths(paths);
    const logPath = path.join(paths.logsDir, "old-ask.jsonl");
    await writeFile(
      logPath,
      [
        JSON.stringify({ direction: "meta", message: { commandType: "ask" } }),
        JSON.stringify({ event: "spawn", command_label: "ask", legacy_v1_forced: true }),
        JSON.stringify({ event: "exit", exit_code: 0 }),
      ].join("\n"),
      "utf8",
    );

    const store = new JobStore(paths);
    try {
      const old = store.createJob({
        job_id: "old-ask",
        repo_id: "repo",
        command_type: "ask",
        cwd: process.cwd(),
        model: null,
        thinking: null,
        background: false,
        pid: null,
        kimi_pid: null,
        status: "completed",
        kimi_session_id: "session-old",
        agent_profile: "<historical>",
        prompt_digest: "digest",
        summary: "old",
        final_output_path: null,
        stream_log_path: logPath,
        error: null,
      });
      const reconciled = await reconcileHistoricalJobProvenance(store, old);
      expect(reconciled).toMatchObject({
        operation_kind: "ask",
        observed_engine: "legacy-v1",
        intended_engine: null,
        kimi_version: null,
      });
      expect(reconciled.updated_at).toBe(old.updated_at);
    } finally {
      store.close();
      await cleanupTestPath(pluginDataRoot);
    }
  });
});

describe("H-4: the job-time hook check refuses on a definite negative", () => {
  const mockEnv = (kimiHome: string, extra: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv => ({
    ...process.env,
    KIMI_PLUGIN_CC_DATA: path.join(kimiHome, "..", "plugin-data"),
    KIMI_PLUGIN_CC_KIMI_BIN: "bun",
    KIMI_PLUGIN_CC_KIMI_PREFIX_ARGS: JSON.stringify(["run", mockCliPath]),
    KIMI_CODE_HOME: kimiHome,
    KIMI_PLUGIN_CC_MOCK_VERSION: "2.8.0",
    ...extra,
  });
  const quiet = { write: () => true } as unknown as NodeJS.WritableStream;

  test.each([
    ["ask", "ASK_HOOK_NOT_INSTALLED", "ask.hook-check", "ask refuses to run without the canonical kimi-plugin-cc PreToolUse hook."],
    ["review", "REVIEW_HOOK_NOT_INSTALLED", "review.hook-check", "review refuses to run without the canonical kimi-plugin-cc PreToolUse hook."],
    ["rescue", "RESCUE_HOOK_NOT_INSTALLED", "rescue.hook-check", "rescue refuses to run without the kimi-plugin-cc PreToolUse hook."],
    ["pursue", "PURSUE_HOOK_NOT_INSTALLED", "pursue.hook-check", "pursue refuses to run without the kimi-plugin-cc PreToolUse hook."],
    ["swarm-write", "SWARM_HOOK_NOT_INSTALLED", "swarm.hook-check", "swarm refuses to run without the kimi-plugin-cc PreToolUse hook."],
  ] as const)("%s refuses with its command gate's error", async (operationKind, code, stage, intro) => {
    const cwd = await createTestPluginDataRoot(`kimi-engine-h4-${operationKind}`);
    const kimiHome = path.join(cwd, "kimi-home");
    await mkdir(kimiHome, { recursive: true });
    try {
      const error = await prepareKimiExecutionPlan({ operationKind, cwd, env: mockEnv(kimiHome), stderr: quiet })
        .then(() => undefined, (err: unknown) => err as RuntimeError);
      expect(error).toBeInstanceOf(RuntimeError);
      expect(error!.code).toBe(code);
      expect(error!.stage).toBe(stage);
      expect(error!.message.startsWith(intro)).toBe(true);
      expect(error!.message).toContain("Hook check failed: kimi-code config file does not exist.");
      expect(error!.details).toMatchObject({ config_path: path.join(kimiHome, "config.toml") });
    } finally {
      await cleanupTestPath(cwd);
    }
  });

  test("the test-bypass plan refuses too unless the hook check is skipped", async () => {
    const cwd = await createTestPluginDataRoot("kimi-engine-h4-bypass");
    const kimiHome = path.join(cwd, "kimi-home");
    await mkdir(kimiHome, { recursive: true });
    try {
      const env = mockEnv(kimiHome, { KIMI_PLUGIN_CC_SKIP_VERSION_PROBE: "1" });
      await expect(prepareKimiExecutionPlan({ operationKind: "ask", cwd, env, stderr: quiet }))
        .rejects.toMatchObject({ code: "ASK_HOOK_NOT_INSTALLED" });
      const plan = await prepareKimiExecutionPlan({
        operationKind: "ask", cwd, env: { ...env, KIMI_PLUGIN_CC_SKIP_HOOK_CHECK: "1" }, stderr: quiet,
      });
      expect(plan.certification).toBe("test-bypass");
    } finally {
      await cleanupTestPath(cwd);
    }
  });

  test("KIMI_PLUGIN_CC_SKIP_HOOK_CHECK=1 skips the job-time check like the command gates", async () => {
    const cwd = await createTestPluginDataRoot("kimi-engine-h4-skip");
    const kimiHome = path.join(cwd, "kimi-home");
    await mkdir(kimiHome, { recursive: true });
    try {
      const plan = await prepareKimiExecutionPlan({
        operationKind: "rescue", cwd, env: mockEnv(kimiHome, { KIMI_PLUGIN_CC_SKIP_HOOK_CHECK: "1" }), stderr: quiet,
      });
      expect(plan.operationKind).toBe("rescue");
    } finally {
      await cleanupTestPath(cwd);
    }
  });

  test("an unverifiable (thrown) check keeps launching without warnings", async () => {
    const cwd = await createTestPluginDataRoot("kimi-engine-h4-throw");
    const kimiHome = path.join(cwd, "kimi-home");
    await mkdir(kimiHome, { recursive: true });
    const spy = spyOn(hookInstall, "verifyHookInstalled").mockImplementation(async () => {
      throw new Error("unexpected verifier failure");
    });
    try {
      const plan = await prepareKimiExecutionPlan({ operationKind: "ask", cwd, env: mockEnv(kimiHome), stderr: quiet });
      expect("warnings" in plan).toBe(false);
    } finally {
      spy.mockRestore();
      await cleanupTestPath(cwd);
    }
  });
});
