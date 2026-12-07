import { studio } from "./browser.mjs";
import { spawn } from "node:child_process";
import { existsSync, accessSync, constants } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { buildStamp } from "./video_stamp.mjs";
import {
  BGM_PRESETS,
  DEFAULT_BGM_PRESET,
  DEFAULT_EJECT_SFX,
  EJECT_SFX_PRESETS,
  MAX_DURATION_SEC,
  soundtrack,
} from "./soundtrack.mjs";
import { parseArgs } from "node:util";

// Mirror src/motion.ts schedule() for upfront duration check before browser startup
function estimateDurationSec(rows) {
  const fps = 60;
  const framesPerBeat = 27;
  const beat = framesPerBeat / fps;
  const turn = 0.18;
  const stop = 1.1;
  const intro = 1.06;
  const compress = 0.11;
  const travel = 0.2;
  let free = intro;
  for (const row of rows) {
    const msg = typeof row.backMessage === "string" ? row.backMessage : "";
    const count = Array.from(msg.replace(/\s/g, "")).length;
    const hold =
      !count || row.backHold === "skip"
        ? 0
        : typeof row.backHold === "number"
          ? Math.round(row.backHold / beat) * beat
          : Math.ceil(Math.min(1.2, 0.4 + 0.06 * count) / beat - 1e-8) * beat;
    const lead = compress + travel + (hold || 0.1) + turn / 2;
    const beatIndex = Math.ceil((free + lead - 1e-8) / beat);
    const side = (beatIndex * framesPerBeat) / fps;
    const t0 = side + turn / 2;
    free = t0 + stop + 0.16;
  }
  return Math.ceil(free * 60) / 60;
}

function encoder() {
  if (process.env.FFMPEG_PATH) return process.env.FFMPEG_PATH;
  const exe = process.platform === "win32" ? "ffmpeg.exe" : "ffmpeg";
  for (const dir of (process.env.PATH || "").split(path.delimiter)) {
    const bin = path.join(dir, exe);
    try {
      accessSync(bin, constants.X_OK);
      return bin;
    } catch {}
  }
  if (process.platform === "darwin" && existsSync("/opt/homebrew/bin/ffmpeg")) {
    return "/opt/homebrew/bin/ffmpeg";
  }
  return exe;
}

const { values } = parseArgs({
  options: {
    "pack-dir": { type: "string" },
    "assets-dir": { type: "string" },
    out: { type: "string" },
    theme: { type: "string", default: "glass" },
    bgm: { type: "string" },
    "bgm-preset": { type: "string" },
    "no-bgm": { type: "boolean" },
    "eject-sfx": { type: "string", default: DEFAULT_EJECT_SFX },
    "bgm-gain": { type: "string", default: "0.85" },
    "sfx-gain": { type: "string", default: "1" },
    fps: { type: "string", default: "60" },
    "edge-strategy": { type: "string", default: "S4" },
    ids: { type: "string" },
    config: { type: "string" },
    "allow-short": { type: "boolean" },
    "require-hw-webgl": { type: "boolean" },
  },
});

if (!values["pack-dir"]) throw new Error("Missing required --pack-dir");
if (!values["assets-dir"]) throw new Error("Missing required --assets-dir");
if (!values.out) throw new Error("Missing required --out");

const packDir = path.resolve(values["pack-dir"]);
const assetsDir = path.resolve(values["assets-dir"]);
const outFile = path.resolve(values.out);

const bgmGain = Number(values["bgm-gain"]);
const sfxGain = Number(values["sfx-gain"]);
if (![bgmGain, sfxGain].every((n) => Number.isFinite(n) && n >= 0)) {
  throw new Error("Gains must be finite and nonnegative");
}
const hasExternal = values.bgm !== undefined;
const hasNoBgm = Boolean(values["no-bgm"]);
const hasPreset = values["bgm-preset"] !== undefined;
if ([hasExternal, hasNoBgm, hasPreset].filter(Boolean).length > 1) {
  throw new Error("Choose at most one of --bgm, --no-bgm, or --bgm-preset");
}
const bgmPreset = values["bgm-preset"] ?? DEFAULT_BGM_PRESET;
if (!(bgmPreset in BGM_PRESETS)) {
  throw new Error(`Unknown --bgm-preset "${bgmPreset}". Valid: ${Object.keys(BGM_PRESETS).join(", ")}`);
}
const ejectSfx = values["eject-sfx"] ?? DEFAULT_EJECT_SFX;
if (!(ejectSfx in EJECT_SFX_PRESETS)) {
  throw new Error(`Unknown --eject-sfx "${ejectSfx}". Valid: ${Object.keys(EJECT_SFX_PRESETS).join(", ")}`);
}
if (hasExternal) {
  if (!values.bgm.trim()) throw new Error("--bgm path must be non-empty");
  accessSync(values.bgm, constants.R_OK);
}
const fps = Number(values.fps);
if (![30, 60].includes(fps)) throw new Error("--fps must be 30 or 60");
const validThemes = ["glass", "classic", "noel", "rouge"];
const theme = values.theme || "glass";
if (!validThemes.includes(theme)) {
  throw new Error(`Unknown --theme "${theme}". Valid: ${validThemes.join(", ")}`);
}

const manifest = JSON.parse(await readFile(path.join(packDir, "manifest.json"), "utf8"));
let cards;
if (values.config) {
  const cfg = JSON.parse(await readFile(path.resolve(values.config), "utf8"));
  cards = Array.isArray(cfg) ? cfg : cfg.cards;
} else if (values.ids) {
  const byId = new Map(manifest.photos.map((p) => [p.id, p]));
  cards = values.ids.split(",").map((rawId) => {
    const id = rawId.trim();
    const p = byId.get(id);
    if (!p) throw new Error(`Unknown photo id "${id}" in manifest`);
    return { id: p.id, backMessage: p.backMessage ?? "", backHold: p.backHold ?? "auto" };
  });
} else {
  cards = manifest.photos.map((p) => ({
    id: p.id,
    backMessage: typeof p.backMessage === "string" ? p.backMessage : "",
    backHold: p.backHold ?? "auto",
  }));
}

const minCards = values["allow-short"] ? 1 : 3;
if (!Array.isArray(cards) || cards.length < minCards || cards.length > 10) {
  throw new Error(
    `Photo count must be ${minCards}-10 (got ${cards?.length ?? 0}). Exceeding 10 causes visual clutter.`,
  );
}

const estSec = estimateDurationSec(cards);
if (!Number.isFinite(estSec) || estSec <= 0 || estSec > MAX_DURATION_SEC) {
  const excess = Math.ceil(estSec - MAX_DURATION_SEC);
  throw new Error(
    `Estimated reel duration ${estSec.toFixed(2)}s exceeds ${MAX_DURATION_SEC}s limit. Shorten backHold by at least ${Math.max(1, excess)}s.`,
  );
}

await mkdir(path.dirname(outFile), { recursive: true });
// Keep temporary directory on the SAME filesystem as --out to avoid EXDEV on rename
const work = await mkdtemp(path.join(path.dirname(outFile), ".too-polaroid-tmp-"));
const ffmpegBin = encoder();

let ctx;
let ff;
let done;
try {
  const distDir = path.resolve("dist");
  if (!existsSync(path.join(distDir, "index.html"))) {
    throw new Error(`Missing prebuilt frontend dist at ${distDir}`);
  }

  ctx = await studio({ width: 1080, height: 1920 }, "?clean=1&mode=reel&export=1", {
    outDir: distDir,
    packDir,
  });
  const { page, errors } = ctx;
  const gpu = await page.evaluate(() => window.__polaroidStage.gpu());
  console.log(`WebGL renderer: ${gpu}`);
  if (/swiftshader|llvmpipe|software/i.test(gpu)) {
    if (values["require-hw-webgl"]) {
      throw new Error(`Hardware WebGL required (--require-hw-webgl), got: ${gpu}`);
    }
    console.warn(
      `[warn] Software WebGL detected (${gpu}). Proceeding with fallback software rendering (slower than GPU).`,
    );
  }

  const duration = await page.evaluate(
    ([list, skin, settings]) => window.__polaroidStage.loadReel(list, skin, settings),
    [cards, theme, { edgeStrategy: values["edge-strategy"] || "S4" }],
  );
  const seconds = Math.round(duration * fps) / fps;
  if (!Number.isFinite(seconds) || seconds <= 0 || seconds > MAX_DURATION_SEC) {
    throw new Error(`Reel duration ${seconds}s out of supported range (0, ${MAX_DURATION_SEC}]`);
  }

  const external = values.bgm ? path.resolve(values.bgm) : null;
  const audioMode = hasNoBgm
    ? "no-bgm"
    : external
      ? `external:${path.basename(external)}`
      : `preset:${bgmPreset}`;

  const soundPath = path.join(work, "sound.wav");
  await writeFile(
    soundPath,
    soundtrack(seconds, await page.evaluate(() => window.__polaroidStage.schedule()), {
      assetsDir,
      ffmpegBin,
      bgmGain: external || hasNoBgm ? 0 : bgmGain,
      sfxGain,
      bgmPreset,
      ejectSfx,
    }),
  );

  const mixArgs = external
    ? [
        "-i",
        external,
        "-filter_complex",
        `[2:a:0]aresample=48000,aformat=channel_layouts=stereo,atrim=duration=${seconds},areverse,afade=t=in:d=0.25,areverse,volume=${bgmGain}[music];[1:a][music]amix=inputs=2:duration=first:normalize=0,alimiter=limit=0.95:latency=1[mix]`,
        "-map",
        "0:v",
        "-map",
        "[mix]",
      ]
    : ["-map", "0:v", "-map", "1:a"];

  const stamp = await buildStamp({
    packDir,
    meta: { audioMode, ejectSfx, theme, fps, cards: cards.map((c) => c.id) },
  });
  const tmpMp4 = path.join(work, "film.mp4");

  ff = spawn(
    ffmpegBin,
    [
      "-hide_banner",
      "-loglevel",
      "error",
      "-f",
      "image2pipe",
      "-framerate",
      String(fps),
      "-vcodec",
      "png",
      "-i",
      "pipe:0",
      "-i",
      soundPath,
      ...mixArgs,
      "-vf",
      "scale=out_color_matrix=bt709",
      "-c:v",
      "libx264",
      "-preset",
      "slow",
      "-crf",
      "14",
      "-pix_fmt",
      "yuv420p",
      "-colorspace",
      "bt709",
      "-color_primaries",
      "bt709",
      "-color_trc",
      "bt709",
      "-c:a",
      "aac",
      "-b:a",
      "256k",
      "-metadata",
      `comment=${stamp};audio=${audioMode};eject=${ejectSfx};theme=${theme};cards=${cards.map((c) => c.id).join(",")}`,
      "-movflags",
      "+faststart",
      tmpMp4,
    ],
    { stdio: ["pipe", "inherit", "inherit"] },
  );

  let spawnError;
  ff.once("error", (err) => {
    spawnError = err;
  });
  done = new Promise((resolve) =>
    ff.once("close", (code, signal) => resolve({ code, signal, error: spawnError })),
  );
  await Promise.race([
    new Promise((resolve) => ff.once("spawn", resolve)),
    done.then((res) => {
      throw res.error || new Error("ffmpeg closed before startup");
    }),
  ]);
  ff.stdin.on("error", () => {});

  const cdp = await page.context().newCDPSession(page);
  const totalFrames = Math.round(duration * fps);
  for (let i = 0; i < totalFrames; i++) {
    if (ff.exitCode !== null || ff.signalCode) throw new Error("ffmpeg stopped early");
    await page.evaluate((t) => window.__polaroidStage.seek(t), i / fps);
    const { data } = await cdp.send("Page.captureScreenshot", {
      format: "png",
      optimizeForSpeed: true,
      fromSurface: true,
      captureBeyondViewport: true,
      clip: { x: 0, y: 0, width: 1080, height: 1920, scale: 1 },
    });
    await new Promise((resolve, reject) =>
      ff.stdin.write(Buffer.from(data, "base64"), (e) => (e ? reject(e) : resolve())),
    );
    if (errors.length) throw new Error(errors.join("\n"));
    if (i % 90 === 0 || i === totalFrames - 1) {
      console.log(`frame ${i + 1}/${totalFrames}`);
    }
  }

  ff.stdin.end();
  const { code } = await done;
  if (code !== 0) throw new Error(`ffmpeg exited with code ${code}`);
  await rename(tmpMp4, outFile);
  console.log(`Exported: ${outFile}`);
} finally {
  try {
    ff?.stdin.destroy();
    if (ff?.pid && ff.exitCode === null && !ff.signalCode) ff.kill("SIGKILL");
    await done;
  } finally {
    try {
      await ctx?.close();
    } finally {
      await rm(work, { recursive: true, force: true });
    }
  }
}
