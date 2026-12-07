#!/usr/bin/env python3
"""Hard QA verifier for exported 3D Polaroid MP4 reels."""
from __future__ import annotations

import argparse
import json
import re
import shutil
import subprocess
import sys
from pathlib import Path


def find_tool(name: str) -> str:
    found = shutil.which(name)
    if found:
        return found
    mac_bin = Path("/opt/homebrew/bin") / name
    if mac_bin.is_file():
        return str(mac_bin)
    raise SystemExit(f"Required tool not found: {name}")


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("video", type=Path, help="Path to exported .mp4 reel")
    parser.add_argument("--expected-fps", type=int, default=60)
    parser.add_argument("--min-sec", type=float, default=4.0)
    parser.add_argument("--max-sec", type=float, default=600.0)
    args = parser.parse_args()

    video = args.video.resolve()
    if not video.is_file() or video.stat().st_size < 100_000:
        raise SystemExit(f"FAIL: video missing or too small: {video}")

    ffprobe = find_tool("ffprobe")
    ffmpeg = find_tool("ffmpeg")

    probe = json.loads(
        subprocess.check_output(
            [
                ffprobe,
                "-v",
                "error",
                "-show_format",
                "-show_streams",
                "-of",
                "json",
                str(video),
            ],
            text=True,
        )
    )
    streams = probe.get("streams", [])
    vstreams = [s for s in streams if s.get("codec_type") == "video"]
    astreams = [s for s in streams if s.get("codec_type") == "audio"]
    if not vstreams or not astreams:
        raise SystemExit(f"FAIL: expected both video and audio streams in {video}")

    vs = vstreams[0]
    w, h = int(vs["width"]), int(vs["height"])
    if (w, h) != (1080, 1920):
        raise SystemExit(f"FAIL: expected 1080x1920, got {w}x{h}")

    num, den = (int(x) for x in vs["r_frame_rate"].split("/"))
    fps = num / den
    if abs(fps - args.expected_fps) > 0.2:
        raise SystemExit(f"FAIL: expected {args.expected_fps} fps, got {fps:.2f}")

    dur = float(probe["format"]["duration"])
    if not (args.min_sec <= dur <= args.max_sec):
        raise SystemExit(f"FAIL: duration {dur:.2f}s out of [{args.min_sec}, {args.max_sec}]")

    # Full decode integrity check (catches corrupt frames/packets)
    subprocess.run(
        [ffmpeg, "-v", "error", "-xerror", "-i", str(video), "-f", "null", "-"],
        check=True,
    )

    # Peak loudness check (confirm no hard 0.0 dBFS clipping)
    vol = subprocess.run(
        [ffmpeg, "-hide_banner", "-i", str(video), "-af", "volumedetect", "-f", "null", "-"],
        capture_output=True,
        text=True,
        check=True,
    )
    m = re.search(r"max_volume:\s*([-\d.]+)\s*dB", vol.stderr)
    max_db = float(m.group(1)) if m else None
    if max_db is not None and max_db >= -0.05:
        raise SystemExit(f"FAIL: audio peaks at {max_db:.2f} dB (hard clipping risk)")

    summary = {
        "status": "PASS",
        "video": str(video),
        "bytes": video.stat().st_size,
        "resolution": f"{w}x{h}",
        "fps": round(fps, 2),
        "durationSec": round(dur, 2),
        "audioMaxDb": max_db,
        "comment": probe.get("format", {}).get("tags", {}).get("comment", ""),
    }
    print(json.dumps(summary, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
