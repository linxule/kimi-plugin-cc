import os from "node:os";
import path from "node:path";

export function resolveKimiHome(env: NodeJS.ProcessEnv, baseCwd = process.cwd()): string {
  const override = env.KIMI_CODE_HOME?.trim();
  if (override) {
    return path.resolve(baseCwd, override);
  }
  return path.join(os.homedir(), ".kimi-code");
}

export function kimiCodeConfigPath(kimiHome: string): string {
  return path.join(kimiHome, "config.toml");
}

export function resolveKimiCodeConfigPath(env: NodeJS.ProcessEnv, baseCwd = process.cwd()): string {
  return kimiCodeConfigPath(resolveKimiHome(env, baseCwd));
}

/**
 * Windows environment names are case-insensitive, so `kimi_code_experimental_flag`
 * reaches a child exactly like the upper-case name. Re-key every KIMI_* name to
 * upper case, so the exact-name deletes and overrides below decide it. Where
 * both spellings exist the upper-case one wins, as it does in Windows itself.
 */
export function copyChildEnvironment(source: Readonly<NodeJS.ProcessEnv>, platform: NodeJS.Platform = process.platform): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...source };
  if (platform !== "win32") return env;
  for (const key of Object.keys(env)) {
    const upper = key.toUpperCase();
    if (upper === key || !upper.startsWith("KIMI_")) continue;
    if (env[upper] === undefined) env[upper] = env[key];
    delete env[key];
  }
  return env;
}

// Kimi 2.12 starts and prunes a compile cache even on the version path.
// Its ambient cache override may resolve inside the caller's checkout.
// Keep managed launches on a dedicated absolute path under the trusted home.
export function kimiChildEnvironment(source: Readonly<NodeJS.ProcessEnv>, cwd?: string): NodeJS.ProcessEnv {
  const env = copyChildEnvironment(source);
  env.KIMI_CODE_CACHE_DIR = path.join(resolveKimiHome(env, cwd), "cache", "plugin-cli");
  return env;
}
