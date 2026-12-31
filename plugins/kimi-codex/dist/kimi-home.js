import os from "node:os";
import path from "node:path";
export function resolveKimiHome(env, baseCwd = process.cwd()) {
    const override = env.KIMI_CODE_HOME?.trim();
    if (override) {
        return path.resolve(baseCwd, override);
    }
    return path.join(os.homedir(), ".kimi-code");
}
export function kimiCodeConfigPath(kimiHome) {
    return path.join(kimiHome, "config.toml");
}
export function resolveKimiCodeConfigPath(env, baseCwd = process.cwd()) {
    return kimiCodeConfigPath(resolveKimiHome(env, baseCwd));
}
/**
 * Windows environment names are case-insensitive, so `kimi_code_experimental_flag`
 * reaches a child exactly like the upper-case name. Re-key every KIMI_* name to
 * upper case, so the exact-name deletes and overrides below decide it. Where
 * both spellings exist the upper-case one wins, as it does in Windows itself.
 */
export function copyChildEnvironment(source, platform = process.platform) {
    const env = { ...source };
    if (platform !== "win32")
        return env;
    for (const key of Object.keys(env)) {
        const upper = key.toUpperCase();
        if (upper === key || !upper.startsWith("KIMI_"))
            continue;
        if (env[upper] === undefined)
            env[upper] = env[key];
        delete env[key];
    }
    return env;
}
// Kimi 2.12 starts and prunes a compile cache even on the version path.
// Its ambient cache override may resolve inside the caller's checkout.
// Keep managed launches on a dedicated absolute path under the trusted home.
export function kimiChildEnvironment(source, cwd) {
    const env = copyChildEnvironment(source);
    env.KIMI_CODE_CACHE_DIR = path.join(resolveKimiHome(env, cwd), "cache", "plugin-cli");
    return env;
}
