#!/usr/bin/env node
/**
 * Zero-dependency wrapper inside the read-only Skill directory.
 * Resolves the persistent cache engine (~/.cache/too-polaroid-3d/engine),
 * keeps engine sources synced, and delegates to runtime/export_video.mjs
 * so Node ESM always resolves vite & playwright-core cleanly.
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const SKILL_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const ASSETS_DIR = path.join(SKILL_ROOT, "assets");
const ENGINE_SRC = path.join(ASSETS_DIR, "engine");

function defaultCacheDir() {
  if (process.env.TOO_POLAROID_3D_HOME) {
    return path.resolve(process.env.TOO_POLAROID_3D_HOME);
  }
  if (process.platform === "win32") {
    const base = process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local");
    return path.join(base, "too-polaroid-3d");
  }
  const base = process.env.XDG_CACHE_HOME || path.join(os.homedir(), ".cache");
  return path.join(base, "too-polaroid-3d");
}

function fingerprintDir(dir) {
  const hash = createHash("sha256");
  const walk = (cur) => {
    for (const name of readdirSync(cur).sort()) {
      if (name === "node_modules") continue;
      const full = path.join(cur, name);
      const st = statSync(full);
      if (st.isDirectory()) {
        walk(full);
      } else {
        hash.update(path.relative(dir, full));
        hash.update(readFileSync(full));
      }
    }
  };
  walk(dir);
  return hash.digest("hex").slice(0, 16);
}

const cacheDir = defaultCacheDir();
const engineDir = path.join(cacheDir, "engine");

if (!existsSync(path.join(engineDir, "node_modules", "playwright-core"))) {
  console.error(
    `[too-polaroid-3d] Engine dependencies are not initialized in ${engineDir}.\n` +
      `Run once:\n  python3 "${path.join(SKILL_ROOT, "scripts", "env_doctor.py")}" --install-engine`,
  );
  process.exit(1);
}

// Keep cached engine source files automatically up to date when Skill updates
const desiredFp = fingerprintDir(ENGINE_SRC);
const stampPath = path.join(engineDir, ".engine-version");
const currentFp = existsSync(stampPath) ? readFileSync(stampPath, "utf8").trim() : "";
if (desiredFp !== currentFp) {
  mkdirSync(engineDir, { recursive: true });
  cpSync(ENGINE_SRC, engineDir, { recursive: true, force: true });
  writeFileSync(stampPath, desiredFp + "\n", "utf8");
}

// Normalize user-supplied relative paths against original cwd before chdir to engineDir
const userCwd = process.cwd();
const pathFlags = new Set(["--pack-dir", "--out", "--bgm", "--config", "--assets-dir"]);
const rawArgs = process.argv.slice(2);
const forwarded = [];
let hasAssetsDir = false;

for (let i = 0; i < rawArgs.length; i++) {
  const arg = rawArgs[i];
  if (arg === "--assets-dir") hasAssetsDir = true;
  forwarded.push(arg);
  if (pathFlags.has(arg) && i + 1 < rawArgs.length) {
    forwarded.push(path.resolve(userCwd, rawArgs[i + 1]));
    i++;
  }
}
if (!hasAssetsDir) {
  forwarded.push("--assets-dir", ASSETS_DIR);
}

const runner = path.join(engineDir, "runtime", "export_video.mjs");
const res = spawnSync(process.execPath, [runner, ...forwarded], {
  cwd: engineDir,
  stdio: "inherit",
});
process.exit(res.status ?? 1);
