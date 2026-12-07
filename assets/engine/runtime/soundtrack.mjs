import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

export const SR = 48000;
export const DROP_TIME = 14.4; // Bar 8 beat 0 (32 * 0.45s) in tempo-locked 133.333 BPM BGM masters
export const BAR_SEC = 1.8;
export const INTRO_LOOP_LEN_SEC = 4 * BAR_SEC; // 7.2s
export const BODY_LOOP_LEN_SEC = 16 * BAR_SEC; // 28.8s
export const CROSSFADE_SEC = 0.03;
export const MAX_DURATION_SEC = 600;
export const PEAK_CEILING = 0.89125; // -1.0 dBFS headroom prevents hard clipping

export const BGM_PRESETS = Object.freeze({
  trap_stomp: "bgm/trap_stomp_133bpm.m4a",
  dark_bell: "bgm/dark_bell_133bpm.m4a",
  holiday: "bgm/holiday_133bpm.m4a",
  poptrap: "bgm/poptrap_133bpm.m4a",
});
export const DEFAULT_BGM_PRESET = "trap_stomp";

export const EJECT_SFX_PRESETS = Object.freeze({
  "01": { file: "sfx/eject/01_warm_polaroid.wav", label: "Warm Polaroid (低沉温润)" },
  "02": { file: "sfx/eject/02_classic_600.wav", label: "Classic 600 (经典 600)" },
  "03": { file: "sfx/eject/03_spirit_600.wav", label: "Spirit 600 (推荐默认，温润平衡)" },
  "04": { file: "sfx/eject/04_soft_paper.wav", label: "Soft Paper (轻柔纸感)" },
  "05": { file: "sfx/eject/05_snappy_winder.wav", label: "Snappy Winder (清脆卷片)" },
});
export const DEFAULT_EJECT_SFX = "03";

const audioCache = new Map();

export function parseWavBuffer(buf, label = "buffer") {
  if (!Buffer.isBuffer(buf) || buf.length < 44) {
    throw new Error(`Invalid WAV (${label}): file too short`);
  }
  if (buf.toString("ascii", 0, 4) !== "RIFF" || buf.toString("ascii", 8, 12) !== "WAVE") {
    throw new Error(`Invalid WAV (${label}): missing RIFF/WAVE header`);
  }
  // ffmpeg pipe WAV may set riffSize or dataSize to 0xFFFFFFFF; clamp to buffer length
  const rawRiffSize = buf.readUInt32LE(4);
  const riffEnd =
    rawRiffSize === 0xffffffff || rawRiffSize + 8 > buf.length
      ? buf.length
      : rawRiffSize + 8;

  let hasFmt = false;
  let audioFormat = 0;
  let channels = 0;
  let sampleRate = 0;
  let blockAlign = 0;
  let bitsPerSample = 0;
  let dataStart = -1;
  let dataSize = 0;

  let offset = 12;
  while (offset + 8 <= riffEnd) {
    const id = buf.toString("ascii", offset, offset + 4);
    const size = buf.readUInt32LE(offset + 4);
    const body = offset + 8;
    if (id === "fmt ") {
      if (size < 16 || body + size > riffEnd) {
        throw new Error(`Invalid WAV (${label}): bad fmt chunk`);
      }
      audioFormat = buf.readUInt16LE(body);
      channels = buf.readUInt16LE(body + 2);
      sampleRate = buf.readUInt32LE(body + 4);
      blockAlign = buf.readUInt16LE(body + 12);
      bitsPerSample = buf.readUInt16LE(body + 14);
      hasFmt = true;
    } else if (id === "data") {
      dataStart = body;
      dataSize =
        size === 0xffffffff || body + size > buf.length
          ? buf.length - body
          : size;
      break;
    }
    if (size === 0xffffffff || body + size > riffEnd) break;
    offset = body + size + (size & 1);
  }

  if (!hasFmt) throw new Error(`Invalid WAV (${label}): missing fmt chunk`);
  if (dataStart < 0) throw new Error(`Invalid WAV (${label}): missing data chunk`);
  if (audioFormat !== 1) {
    throw new Error(`Unsupported WAV (${label}): format ${audioFormat} is not PCM`);
  }
  if (sampleRate !== SR || bitsPerSample !== 16 || (channels !== 1 && channels !== 2)) {
    throw new Error(
      `Unsupported WAV (${label}): expected ${SR}Hz 16-bit 1-2ch, got ${sampleRate}Hz ${bitsPerSample}-bit ${channels}ch`,
    );
  }
  if (blockAlign !== channels * 2) {
    throw new Error(`Invalid WAV (${label}): blockAlign ${blockAlign} != ${channels * 2}`);
  }
  const alignedSize = dataSize - (dataSize % blockAlign);
  if (alignedSize <= 0) {
    throw new Error(`Invalid WAV (${label}): empty data chunk`);
  }

  const frames = alignedSize / blockAlign;
  const left = new Float32Array(frames);
  const right = channels === 2 ? new Float32Array(frames) : left;
  for (let i = 0; i < frames; i++) {
    const p = dataStart + i * blockAlign;
    left[i] = buf.readInt16LE(p) / 32768;
    if (channels === 2) right[i] = buf.readInt16LE(p + 2) / 32768;
  }
  return { frames, channels, left, right };
}

function loadAudio(absPath, ffmpegBin) {
  const key = `${absPath}|${ffmpegBin}`;
  if (audioCache.has(key)) return audioCache.get(key);
  if (!existsSync(absPath)) {
    throw new Error(`Audio asset not found: ${absPath}`);
  }
  let buf;
  if (path.extname(absPath).toLowerCase() === ".wav") {
    buf = readFileSync(absPath);
  } else {
    buf = execFileSync(
      ffmpegBin,
      [
        "-v",
        "error",
        "-i",
        absPath,
        "-f",
        "wav",
        "-acodec",
        "pcm_s16le",
        "-ar",
        String(SR),
        "-ac",
        "2",
        "pipe:1",
      ],
      { maxBuffer: 128 * 1024 * 1024 },
    );
  }
  const asset = parseWavBuffer(buf, path.basename(absPath));
  audioCache.set(key, asset);
  return asset;
}

function extractMotorSlice(asset, sliceSec = 0.22) {
  const sliceFrames = Math.min(asset.frames, Math.round(sliceSec * SR));
  if (asset.frames <= sliceFrames) return asset;
  // Find peak energy window to extract a clean short mechanical whirr
  let bestStart = 0;
  let bestEnergy = -1;
  const step = Math.max(1, Math.round(0.01 * SR));
  for (let s = 0; s + sliceFrames <= asset.frames; s += step) {
    let e = 0;
    for (let j = 0; j < sliceFrames; j += 16) {
      const v = asset.left[s + j];
      e += v * v;
    }
    if (e > bestEnergy) {
      bestEnergy = e;
      bestStart = s;
    }
  }
  const left = asset.left.slice(bestStart, bestStart + sliceFrames);
  const right =
    asset.channels === 2
      ? asset.right.slice(bestStart, bestStart + sliceFrames)
      : left;
  // Smooth 10ms fade-in/out on the extracted slice
  const fade = Math.min(Math.round(0.01 * SR), Math.floor(sliceFrames / 4));
  for (let i = 0; i < fade; i++) {
    const w = i / fade;
    left[i] *= w;
    left[sliceFrames - 1 - i] *= w;
    if (right !== left) {
      right[i] *= w;
      right[sliceFrames - 1 - i] *= w;
    }
  }
  return { frames: sliceFrames, channels: asset.channels, left, right };
}

function addSample(
  outL,
  outR,
  asset,
  startSec,
  gain,
  { pan = 0, maxSec = Infinity, fadeOutSec = 0 } = {},
) {
  const i0 = Math.round(startSec * SR);
  const maxFrames = Number.isFinite(maxSec)
    ? Math.min(asset.frames, Math.round(maxSec * SR))
    : asset.frames;
  const fadeFrames = Math.max(0, Math.round(fadeOutSec * SR));
  const gL = gain * Math.cos(((pan + 1) * Math.PI) / 4) * Math.SQRT2;
  const gR = gain * Math.sin(((pan + 1) * Math.PI) / 4) * Math.SQRT2;
  for (let j = 0; j < maxFrames; j++) {
    const idx = i0 + j;
    if (idx < 0 || idx >= outL.length) continue;
    let env = 1;
    if (fadeFrames > 0 && j >= maxFrames - fadeFrames) {
      env = (maxFrames - j) / fadeFrames;
    }
    outL[idx] += asset.left[j] * gL * env;
    outR[idx] += asset.right[j] * gR * env;
  }
}

export function sampleBgmAt(bgm, i, firstSideFrame, outPair) {
  const dropFrame = Math.round(DROP_TIME * SR);
  const introLoopFrames = Math.round(INTRO_LOOP_LEN_SEC * SR);
  const bodyLoopFrames = Math.round(BODY_LOOP_LEN_SEC * SR);
  const xfade = Math.round(CROSSFADE_SEC * SR);

  const rel = i - firstSideFrame;
  if (rel < 0) {
    const rawPos = dropFrame + rel;
    if (rawPos >= 0) {
      if (firstSideFrame > dropFrame && rawPos < xfade) {
        const prevIdx = introLoopFrames + rawPos;
        const t = rawPos / xfade;
        const wIn = Math.sin(t * Math.PI * 0.5);
        const wOut = Math.cos(t * Math.PI * 0.5);
        outPair[0] = bgm.left[prevIdx] * wOut + bgm.left[rawPos] * wIn;
        outPair[1] = bgm.right[prevIdx] * wOut + bgm.right[rawPos] * wIn;
        return;
      }
      outPair[0] = bgm.left[rawPos];
      outPair[1] = bgm.right[rawPos];
      return;
    }
    const wrapped = ((rawPos % introLoopFrames) + introLoopFrames) % introLoopFrames;
    if (wrapped < xfade && rawPos < -introLoopFrames + xfade) {
      const prevIdx = introLoopFrames + wrapped;
      const t = wrapped / xfade;
      const wIn = Math.sin(t * Math.PI * 0.5);
      const wOut = Math.cos(t * Math.PI * 0.5);
      outPair[0] = bgm.left[prevIdx] * wOut + bgm.left[wrapped] * wIn;
      outPair[1] = bgm.right[prevIdx] * wOut + bgm.right[wrapped] * wIn;
      return;
    }
    outPair[0] = bgm.left[wrapped];
    outPair[1] = bgm.right[wrapped];
    return;
  }

  if (rel < bodyLoopFrames) {
    const idx = dropFrame + rel;
    outPair[0] = bgm.left[idx];
    outPair[1] = bgm.right[idx];
    return;
  }
  const inLoop = rel % bodyLoopFrames;
  const currIdx = dropFrame + inLoop;
  if (inLoop < xfade) {
    const tailIdx = dropFrame + bodyLoopFrames + inLoop;
    const t = inLoop / xfade;
    const wIn = Math.sin(t * Math.PI * 0.5);
    const wOut = Math.cos(t * Math.PI * 0.5);
    outPair[0] = bgm.left[tailIdx] * wOut + bgm.left[currIdx] * wIn;
    outPair[1] = bgm.right[tailIdx] * wOut + bgm.right[currIdx] * wIn;
    return;
  }
  outPair[0] = bgm.left[currIdx];
  outPair[1] = bgm.right[currIdx];
}

export function validateBgmMaster(bgm, label) {
  const dropFrame = Math.round(DROP_TIME * SR);
  const introLoopFrames = Math.round(INTRO_LOOP_LEN_SEC * SR);
  const bodyLoopFrames = Math.round(BODY_LOOP_LEN_SEC * SR);
  const xfade = Math.round(CROSSFADE_SEC * SR);
  const minFrames = dropFrame + bodyLoopFrames + xfade;
  if (bgm.frames < minFrames || dropFrame < introLoopFrames + xfade) {
    throw new Error(
      `BGM master (${label}) too short: ${bgm.frames} frames < required ${minFrames}`,
    );
  }
}

export function soundtrack(
  duration,
  timeline,
  {
    assetsDir,
    ffmpegBin = "ffmpeg",
    bgmGain = 0.85,
    sfxGain = 1,
    bgmPreset = DEFAULT_BGM_PRESET,
    ejectSfx = DEFAULT_EJECT_SFX,
  } = {},
) {
  if (!assetsDir || !existsSync(assetsDir)) {
    throw new Error(`Assets directory not found: ${assetsDir}`);
  }
  if (!Number.isFinite(duration) || duration <= 0 || duration > MAX_DURATION_SEC) {
    throw new Error(
      `Invalid soundtrack duration ${duration}s (must be in (0, ${MAX_DURATION_SEC}])`,
    );
  }
  if (!Number.isFinite(bgmGain) || bgmGain < 0 || !Number.isFinite(sfxGain) || sfxGain < 0) {
    throw new Error(`Invalid soundtrack gains (bgmGain=${bgmGain}, sfxGain=${sfxGain})`);
  }
  if (!(bgmPreset in BGM_PRESETS)) {
    throw new Error(
      `Unknown bgmPreset "${bgmPreset}". Valid: ${Object.keys(BGM_PRESETS).join(", ")}`,
    );
  }
  if (!(ejectSfx in EJECT_SFX_PRESETS)) {
    throw new Error(
      `Unknown ejectSfx "${ejectSfx}". Valid: ${Object.keys(EJECT_SFX_PRESETS).join(", ")}`,
    );
  }

  const slots = Array.isArray(timeline?.slots) ? timeline.slots : [];
  for (let i = 0; i < slots.length; i++) {
    const e = slots[i];
    if (!Number.isFinite(e?.slide) || !Number.isFinite(e?.side)) {
      throw new Error(`Invalid timeline slot #${i}: slide and side must be finite numbers`);
    }
  }

  const n = Math.round(duration * SR);
  const channels = 2;
  const dataBytes = n * channels * 2;
  if (!Number.isSafeInteger(dataBytes) || 36 + dataBytes > 0xffffffff) {
    throw new Error(`WAV size exceeds RIFF 32-bit limit (${dataBytes} bytes)`);
  }

  const mixL = new Float32Array(n);
  const mixR = new Float32Array(n);
  const duckQ = new Uint8Array(n);
  duckQ.fill(255);

  const introMech = loadAudio(path.join(assetsDir, "sfx/camera_intro_mech.wav"), ffmpegBin);
  const shutterClick = loadAudio(path.join(assetsDir, "sfx/shutter_click.wav"), ffmpegBin);
  const polaroidLong = loadAudio(
    path.join(assetsDir, EJECT_SFX_PRESETS[ejectSfx].file),
    ffmpegBin,
  );
  const motorEject =
    ejectSfx === "03" && existsSync(path.join(assetsDir, "sfx/motor_eject.wav"))
      ? loadAudio(path.join(assetsDir, "sfx/motor_eject.wav"), ffmpegBin)
      : extractMotorSlice(polaroidLong, 0.22);
  const cardFlipClick = loadAudio(path.join(assetsDir, "sfx/card_flip_snap.wav"), ffmpegBin);

  const markDuck = (t0, t1, depth) => {
    const q = Math.max(0, Math.min(255, Math.round(depth * 255)));
    const a = Math.max(0, Math.floor(t0 * SR));
    const b = Math.min(n, Math.ceil(t1 * SR));
    for (let i = a; i < b; i++) {
      if (q < duckQ[i]) duckQ[i] = q;
    }
  };

  if (sfxGain > 0) {
    addSample(mixL, mixR, introMech, 0, 0.72 * sfxGain, { pan: 0 });
    markDuck(0.84, 1.06, 0.72);

    for (let idx = 0; idx < slots.length; idx++) {
      const e = slots[idx];
      const ejectStart = e.slide - 0.2;
      const shutterStart = e.slide - 0.27;
      const pan = idx % 2 === 0 ? -0.06 : 0.06;
      const holdSpace = Number.isFinite(e.flip) ? e.flip - e.slide : 0;

      if (idx === 0 && holdSpace >= 0.9) {
        const longCap = Math.min(polaroidLong.frames / SR, holdSpace + 0.14);
        addSample(mixL, mixR, polaroidLong, ejectStart - 0.04, 0.96 * sfxGain, {
          pan: 0,
          maxSec: longCap,
          fadeOutSec: 0.04,
        });
        markDuck(ejectStart - 0.04, ejectStart + longCap, 0.78);
      } else {
        addSample(mixL, mixR, shutterClick, shutterStart, 0.96 * sfxGain, { pan: 0 });
        markDuck(shutterStart, shutterStart + 0.11, 0.72);

        addSample(mixL, mixR, motorEject, ejectStart, 0.98 * sfxGain, {
          pan: 0,
          maxSec: 0.2,
          fadeOutSec: 0.015,
        });
        markDuck(ejectStart, e.slide, 0.78);
      }

      addSample(mixL, mixR, cardFlipClick, e.side - 0.012, 0.95 * sfxGain, { pan });
      markDuck(e.side - 0.015, e.side + 0.06, 0.78);
    }
  }

  if (bgmGain > 0) {
    const presetRel = BGM_PRESETS[bgmPreset];
    const bgmAbs = path.join(assetsDir, presetRel);
    const bgm = loadAudio(bgmAbs, ffmpegBin);
    validateBgmMaster(bgm, presetRel);
    const firstSide = slots[0]?.side ?? 3.15;
    const firstSideFrame = Math.round(firstSide * SR);

    const atkCoeff = 1 - Math.exp(-1 / (0.006 * SR));
    const relCoeff = 1 - Math.exp(-1 / (0.085 * SR));
    let duck = 1;
    const pair = [0, 0];
    for (let i = 0; i < n; i++) {
      const target = duckQ[i] / 255;
      duck += (target < duck ? atkCoeff : relCoeff) * (target - duck);
      sampleBgmAt(bgm, i, firstSideFrame, pair);
      const g = bgmGain * 0.84 * duck;
      mixL[i] += pair[0] * g;
      mixR[i] += pair[1] * g;
    }
  }

  // Soft-saturate then apply global peak normalization to -1.0 dBFS to guarantee 0 clipped frames
  const fadeInSamples = Math.round(0.015 * SR);
  const fadeOutSamples = Math.round(0.32 * SR);
  const norm = Math.tanh(0.96);
  let peak = 0;
  for (let i = 0; i < n; i++) {
    let env = 1;
    if (i < fadeInSamples) env = i / fadeInSamples;
    const rem = n - 1 - i;
    if (rem < fadeOutSamples) env = Math.min(env, rem / fadeOutSamples);
    const l = (Math.tanh(mixL[i] * 0.96) / norm) * env;
    const r = (Math.tanh(mixR[i] * 0.96) / norm) * env;
    mixL[i] = l;
    mixR[i] = r;
    const a = Math.max(Math.abs(l), Math.abs(r));
    if (a > peak) peak = a;
  }
  const scale = peak > PEAK_CEILING ? PEAK_CEILING / peak : 1;

  const buf = Buffer.alloc(44 + dataBytes);
  buf.write("RIFF", 0);
  buf.writeUInt32LE(36 + dataBytes, 4);
  buf.write("WAVEfmt ", 8);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(channels, 22);
  buf.writeUInt32LE(SR, 24);
  buf.writeUInt32LE(SR * channels * 2, 28);
  buf.writeUInt16LE(channels * 2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write("data", 36);
  buf.writeUInt32LE(dataBytes, 40);

  for (let i = 0; i < n; i++) {
    const p = 44 + i * 4;
    buf.writeInt16LE(
      Math.max(-32768, Math.min(32767, Math.round(mixL[i] * scale * 32767))),
      p,
    );
    buf.writeInt16LE(
      Math.max(-32768, Math.min(32767, Math.round(mixR[i] * scale * 32767))),
      p + 2,
    );
  }
  return buf;
}
