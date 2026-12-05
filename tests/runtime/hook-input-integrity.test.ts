import { expect, test } from "bun:test";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { assertHookInputIntegrity } from "../../runtime/hook-input-integrity.js";
import { cleanupTestPath, createTestPluginDataRoot } from "../helpers/test-env.js";

test("stock hook policy checks only sources that can replace the verified input or suppress the hook", async () => {
  const home = await createTestPluginDataRoot("hook-integrity");
  try {
    const managedRoot = path.join(home, "organization");
    const plugins = path.join(home, "plugins");
    const addon = path.join(home, "addon");
    await Promise.all([managedRoot, plugins, addon].map(dir => mkdir(dir)));
    const env = { KIMI_PLUGIN_CC_HOOK_SCRIPT: path.resolve("dist/hooks/approval-hook.js") };
    const inspect = (requireSafeDefaults = false) => assertHookInputIntegrity(home, env, { managedRoot, requireSafeDefaults });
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
