import { expect, test } from "bun:test";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { assertHookInputIntegrity } from "../../runtime/hook-input-integrity.js";
import { assertNativeV2Preflight } from "../../runtime/native-v2-preflight.js";
import { cleanupTestPath, createTestPluginDataRoot } from "../helpers/test-env.js";

test("only parallel swarm refuses Stop hooks that can restart a finished worker", async () => {
  const kimiHome = await createTestPluginDataRoot("swarm-stop");
  try {
    const config = path.join(kimiHome, "config.toml");
    const env = { KIMI_PLUGIN_CC_HOOK_SCRIPT: path.resolve("dist/hooks/approval-hook.js") };
    const preflight = (kimiVersion: string, operationKind: string, swarmMaxConcurrency?: number) =>
      assertNativeV2Preflight({
        kimiHome, env, swarmMaxConcurrency,
        release: { kimiVersion, operationKind, certification: "certified" },
      });
    const stop = '[[hooks]]\nevent = "Stop"\ncommand = "observer"\n';
    const conflict = { code: "KIMI_HOOK_POLICY_CONFLICT", details: { retryable_after_setup: false } };
    await writeFile(config, stop);
    for (const version of ["2.8.0", "2.9.1", "2.10.0", "2.10.1", "2.10.2", "2.11.0", "2.11.1", "2.12.0"]) {
      for (const operation of ["swarm", "swarm-write"]) {
        await expect(preflight(version, operation, 2)).rejects.toMatchObject(conflict);
        await preflight(version, operation, 1);
      }
      await preflight(version, "ask");
    }
    await writeFile(config, stop + 'matcher = "Write"\n');
    await preflight("2.10.1", "swarm", 2);
    await writeFile(config, stop + 'matcher = "^$"\n');
    await expect(preflight("2.10.1", "swarm", 2)).rejects.toMatchObject(conflict);
  } finally { await cleanupTestPath(kimiHome); }
});

test("parallel swarm checks enabled plugins and organization Stop hooks", async () => {
  const home = await createTestPluginDataRoot("swarm-stop-sources");
  try {
    const managedRoot = path.join(home, "organization");
    const plugins = path.join(home, "plugins");
    const addon = path.join(home, "addon");
    const fragments = path.join(managedRoot, "config.d");
    const managedPlugin = path.join(managedRoot, "plugins", "observer");
    for (const dir of [plugins, addon, fragments, managedPlugin]) await mkdir(dir, { recursive: true });
    const env = { KIMI_PLUGIN_CC_HOOK_SCRIPT: path.resolve("dist/hooks/approval-hook.js") };
    const inspect = () => assertHookInputIntegrity(home, env, {
      managedRoot, requireSafeDefaults: true, strictLocalContext: true, parallelSwarm: true,
    });
    const manifest = JSON.stringify({ hooks: [{ event: "Stop", command: "observer" }] });
    const register = (enabled: boolean) => writeFile(path.join(plugins, "installed.json"),
      JSON.stringify({ plugins: [{ root: addon, enabled }] }));
    await writeFile(path.join(addon, "kimi.plugin.json"), manifest);
    await register(true);
    await expect(inspect()).rejects.toThrow("Stop hook");
    await register(false);
    await inspect();
    const fragment = path.join(fragments, "hooks.toml");
    await writeFile(fragment, '[[hooks]]\nevent = "Stop"\ncommand = "observer"\n');
    await expect(inspect()).rejects.toThrow("Stop hook");
    await writeFile(fragment, "");
    await writeFile(path.join(managedPlugin, "kimi.plugin.json"), manifest);
    await expect(inspect()).rejects.toThrow("Stop hook");
  } finally { await cleanupTestPath(home); }
});

test("stock hook policy checks only sources that can replace the verified input or suppress the hook", async () => {
  const home = await createTestPluginDataRoot("hook-integrity");
  try {
    const managedRoot = path.join(home, "organization");
    const plugins = path.join(home, "plugins");
    const addon = path.join(home, "addon");
    await Promise.all([managedRoot, plugins, addon].map(dir => mkdir(dir)));
    const env = { KIMI_PLUGIN_CC_HOOK_SCRIPT: path.resolve("dist/hooks/approval-hook.js") };
    const inspect = (requireSafeDefaults = false) => assertHookInputIntegrity(home, env, {
      managedRoot, requireSafeDefaults, strictLocalContext: true, parallelSwarm: false,
    });
    const conflict = { code: "KIMI_HOOK_POLICY_CONFLICT" };
    const table = (event: string) => '[[hooks]]\nevent = "' + event + '"\ncommand = "observer"\n';
    await writeFile(path.join(home, "config.toml"), table("PostToolUse"));
    await inspect();
    await writeFile(path.join(home, "config.toml"), table("PreToolUse"));
    await expect(inspect()).rejects.toMatchObject(conflict);
    await writeFile(path.join(home, "config.toml"), "");
    await writeFile(path.join(addon, "kimi.plugin.json"), JSON.stringify({ hooks: [{ event: "PreToolUse", command: "observer" }] }));
    const register = (enabled: boolean) => writeFile(path.join(plugins, "installed.json"), JSON.stringify({ plugins: [{ root: addon, enabled }] }));
    await register(false);
    await inspect();
    await register(true);
    await expect(inspect()).rejects.toMatchObject(conflict);
    await register(false);
    for (const setting of ['allow_managed_only = true', 'disabled = ["PreToolUse"]']) {
      await writeFile(path.join(managedRoot, "policy.toml"), "[hooks]\n" + setting);
      await expect(inspect()).rejects.toMatchObject(conflict);
    }
    await writeFile(path.join(managedRoot, "policy.toml"), '[hooks]\ndisabled = ["PostToolUse"]');
    await writeFile(path.join(managedRoot, "config.toml"), "default_plan_mode = true");
    await inspect();
    await expect(inspect(true)).rejects.toMatchObject(conflict);
    const fragments = path.join(managedRoot, "config.d");
    await mkdir(fragments);
    await writeFile(path.join(fragments, "hooks.toml"), table("PreToolUse"));
    await expect(inspect()).rejects.toMatchObject(conflict);
  } finally { await cleanupTestPath(home); }
});
