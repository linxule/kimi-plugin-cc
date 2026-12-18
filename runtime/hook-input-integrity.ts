import { opendir } from "node:fs/promises";
import path from "node:path";
import { RuntimeError } from "./errors.js";
import { tryBuildExpectedHookCommand } from "./hooks/install-paths.js";
import { readSmallFileSafe } from "./bounded-file.js";
import { parse as parseToml } from "./vendor/smol-toml/parse.js";

function refuse(reason: string): never {
  throw new RuntimeError("KIMI_HOOK_POLICY_CONFLICT", reason, "native-v2.hook-policy",
    { details: { retryable_after_setup: false } });
}

async function document(file: string, format: "json" | "toml"): Promise<Record<string, unknown> | undefined> {
  const result = await readSmallFileSafe(file, 1024 * 1024);
  if (result.kind === "absent") return undefined;
  if (result.kind !== "ok") refuse("Cannot inspect the hook policy source: " + file);
  try {
    const data = format === "json" ? JSON.parse(result.contents.replace(/^\uFEFF/, "")) : parseToml(result.contents);
    if (data && typeof data === "object" && !Array.isArray(data)) return data;
  } catch { /* Never include configuration values in the diagnostic. */ }
  return refuse("Invalid hook policy document: " + file);
}

async function entries(dir: string): Promise<string[]> {
  const names: string[] = [];
  try {
    for await (const entry of await opendir(dir)) {
      if (names.length >= 4096) refuse("Too many policy sources under " + dir);
      names.push(entry.name);
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") refuse("Cannot inspect policy directory: " + dir);
  }
  return names;
}

interface HookPolicyOptions {
  managedRoot?: string;
  requireSafeDefaults: boolean;
  strictLocalContext: boolean;
  parallelSwarm: boolean;
}

// Stop has no matcher value. Upstream tests the empty string and ignores
// invalid regular expressions. A blocking result can restart a retired worker.
function matchesStop(matcher: unknown): boolean {
  if (typeof matcher !== "string") return true;
  try { return new RegExp(matcher).test(""); }
  catch { return false; }
}

function checkHooks(data: Record<string, unknown> | undefined, source: string, options: HookPolicyOptions, canonical?: string) {
  if (!data || data.hooks === undefined) return;
  if (!Array.isArray(data.hooks)) refuse("Invalid hooks list in " + source);
  for (const hook of data.hooks) {
    if (!hook || typeof hook.event !== "string") refuse("Invalid hook entry in " + source);
    if (options.parallelSwarm && hook.event === "Stop" && matchesStop(hook.matcher)) {
      refuse("A Stop hook can restart workers during the next wave and exceed the parallel swarm limit. " +
        "Use --max-concurrency 1 to keep this hook: " + source);
    }
    if (options.strictLocalContext && hook.event === "PreToolUse" && (canonical === undefined || hook.command !== canonical)) {
      refuse("Another PreToolUse hook can change arguments after the plugin checks them: " + source);
    }
  }
}

async function checkPlugin(root: string, options: HookPolicyOptions) {
  for (const manifest of ["kimi.plugin.json", ".kimi-plugin/plugin.json"]) {
    const file = path.join(root, manifest);
    const data = await document(file, "json");
    if (data) { checkHooks(data, file, options); return; }
  }
}

/** Stock 2.9 may rewrite checked input, or omit user hooks entirely under managed policy.
 * Inspect only the layers that can affect our guarantees. Never modify organization policy.
 */
export async function assertHookInputIntegrity(home: string, env: NodeJS.ProcessEnv,
  options: HookPolicyOptions): Promise<void> {
  const managedRoot = options.managedRoot ?? (process.platform === "darwin" ? "/Library/Application Support/Kimi/Code" :
    process.platform === "win32" ? "C:\\Program Files\\Kimi\\Code" : "/etc/kimi/code");
  let canonical: string | undefined;
  if (options.strictLocalContext) {
    const expected = tryBuildExpectedHookCommand(env);
    if ("error" in expected) refuse("Cannot identify the managed hook command.");
    canonical = expected.command;
  }
  const user = path.join(home, "config.toml");
  checkHooks(await document(user, "toml"), user, options, canonical);
  const registry = await document(path.join(home, "plugins/installed.json"), "json");
  if (registry) {
    if (!Array.isArray(registry.plugins) || registry.plugins.length > 4096) refuse("Invalid installed plugin registry.");
    for (const plugin of registry.plugins) {
      if (plugin?.enabled === false) continue;
      if (typeof plugin?.root !== "string" || !path.isAbsolute(plugin.root)) refuse("Invalid enabled plugin root.");
      await checkPlugin(plugin.root, options);
    }
  }

  // The earlier web rows only load user and enabled plugin hooks.
  if (!options.strictLocalContext) return;
  const policyFile = path.join(managedRoot, "policy.toml");
  const policy = await document(policyFile, "toml");
  const hookPolicy = policy?.hooks as Record<string, unknown> | undefined;
  if (hookPolicy?.allow_managed_only === true || (Array.isArray(hookPolicy?.disabled) && hookPolicy.disabled.includes("PreToolUse"))) {
    refuse("Organization policy does not load the plugin's user hook: " + policyFile);
  }
  const fragments = path.join(managedRoot, "config.d");
  const configs = [path.join(managedRoot, "config.toml"), ...(await entries(fragments))
    .filter(name => name.endsWith(".toml")).map(name => path.join(fragments, name))];
  for (const file of configs) {
    const config = await document(file, "toml");
    checkHooks(config, file, options);
    if (!options.requireSafeDefaults) continue;
    for (const [key, value] of Object.entries(config ?? {})) {
      const domain = key.replace(/_([a-z])/g, (_, c: string) => c.toUpperCase());
      if ((domain === "defaultPlanMode" && value !== false) || (domain === "environments" && value && typeof value === "object" && "default" in value)) {
        refuse("Organization configuration changes the verified session defaults: " + file);
      }
    }
  }
  const managedPlugins = path.join(managedRoot, "plugins");
  for (const name of await entries(managedPlugins)) await checkPlugin(path.join(managedPlugins, name), options);
}
