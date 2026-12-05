import { opendir } from "node:fs/promises";
import path from "node:path";
import { RuntimeError } from "./errors.js";
import { tryBuildExpectedHookCommand } from "./hooks/install-paths.js";
import { readSmallFileSafe } from "./bounded-file.js";
import { parse as parseToml } from "./vendor/smol-toml/parse.js";
function refuse(reason) {
    throw new RuntimeError("KIMI_HOOK_POLICY_CONFLICT", reason, "native-v2.hook-policy", { details: { retryable_after_setup: false } });
}
async function document(file, format) {
    const result = await readSmallFileSafe(file, 1024 * 1024);
    if (result.kind === "absent")
        return undefined;
    if (result.kind !== "ok")
        refuse("Cannot inspect the hook policy source: " + file);
    try {
        const data = format === "json" ? JSON.parse(result.contents.replace(/^\uFEFF/, "")) : parseToml(result.contents);
        if (data && typeof data === "object" && !Array.isArray(data))
            return data;
    }
    catch { /* Never include configuration values in the diagnostic. */ }
    return refuse("Invalid hook policy document: " + file);
}
async function entries(dir) {
    const names = [];
    try {
        for await (const entry of await opendir(dir)) {
            if (names.length >= 4096)
                refuse("Too many policy sources under " + dir);
            names.push(entry.name);
        }
    }
    catch (error) {
        if (error.code !== "ENOENT")
            refuse("Cannot inspect policy directory: " + dir);
    }
    return names;
}
function checkHooks(data, source, canonical) {
    if (!data || data.hooks === undefined)
        return;
    if (!Array.isArray(data.hooks))
        refuse("Invalid hooks list in " + source);
    for (const hook of data.hooks) {
        if (!hook || typeof hook.event !== "string")
            refuse("Invalid hook entry in " + source);
        if (hook.event === "PreToolUse" && (canonical === undefined || hook.command !== canonical)) {
            refuse("Another PreToolUse hook can change arguments after the plugin checks them: " + source);
        }
    }
}
async function checkPlugin(root) {
    for (const manifest of ["kimi.plugin.json", ".kimi-plugin/plugin.json"]) {
        const file = path.join(root, manifest);
        const data = await document(file, "json");
        if (data) {
            checkHooks(data, file);
            return;
        }
    }
}
/** Stock 2.9 may rewrite checked input, or omit user hooks entirely under managed policy.
 * Inspect only the layers that can affect our guarantees. Never modify organization policy.
 */
export async function assertHookInputIntegrity(home, env, options) {
    const managedRoot = options.managedRoot ?? (process.platform === "darwin" ? "/Library/Application Support/Kimi/Code" :
        process.platform === "win32" ? "C:\\Program Files\\Kimi\\Code" : "/etc/kimi/code");
    const expected = tryBuildExpectedHookCommand(env);
    if ("error" in expected)
        refuse("Cannot identify the managed hook command.");
    const user = path.join(home, "config.toml");
    checkHooks(await document(user, "toml"), user, expected.command);
    const registry = await document(path.join(home, "plugins/installed.json"), "json");
    if (registry) {
        if (!Array.isArray(registry.plugins) || registry.plugins.length > 4096)
            refuse("Invalid installed plugin registry.");
        for (const plugin of registry.plugins) {
            if (plugin?.enabled === false)
                continue;
            if (typeof plugin?.root !== "string" || !path.isAbsolute(plugin.root))
                refuse("Invalid enabled plugin root.");
            await checkPlugin(plugin.root);
        }
    }
    const policyFile = path.join(managedRoot, "policy.toml");
    const policy = await document(policyFile, "toml");
    const hookPolicy = policy?.hooks;
    if (hookPolicy?.allow_managed_only === true || (Array.isArray(hookPolicy?.disabled) && hookPolicy.disabled.includes("PreToolUse"))) {
        refuse("Organization policy does not load the plugin's user hook: " + policyFile);
    }
    const fragments = path.join(managedRoot, "config.d");
    const configs = [path.join(managedRoot, "config.toml"), ...(await entries(fragments))
            .filter(name => name.endsWith(".toml")).map(name => path.join(fragments, name))];
    for (const file of configs) {
        const config = await document(file, "toml");
        checkHooks(config, file);
        if (!options.requireSafeDefaults)
            continue;
        for (const [key, value] of Object.entries(config ?? {})) {
            const domain = key.replace(/_([a-z])/g, (_, c) => c.toUpperCase());
            if ((domain === "defaultPlanMode" && value !== false) || (domain === "environments" && value && typeof value === "object" && "default" in value)) {
                refuse("Organization configuration changes the verified session defaults: " + file);
            }
        }
    }
    const managedPlugins = path.join(managedRoot, "plugins");
    for (const name of await entries(managedPlugins))
        await checkPlugin(path.join(managedPlugins, name));
}
