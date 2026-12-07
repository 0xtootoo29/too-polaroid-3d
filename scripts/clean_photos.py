#!/usr/bin/env python3
"""Clean screenshots (strip black bars/UI, trim safe corner watermarks) & inspect 3:4 portrait readiness."""
from __future__ import annotations

import argparse
import json
import os
import sys
from pathlib import Path

SCRIPT_DIR = Path(__file__).resolve().parent
sys.path.insert(0, str(SCRIPT_DIR))


def _ensure_deps() -> None:
    try:
        import numpy  # noqa: F401
        from PIL import Image  # noqa: F401
        return
    except ModuleNotFoundError:
        pass
    from env_doctor import default_cache_dir, find_venv_python

    venv_py = find_venv_python(default_cache_dir())
    if venv_py and os.environ.get("TOO_POLAROID_REEXEC") != "1":
        env = os.environ.copy()
        env["TOO_POLAROID_REEXEC"] = "1"
        os.execve(venv_py, [venv_py, *sys.argv], env)
    raise SystemExit(
        "Missing Python packages (numpy, Pillow). Run once:\n"
        f'  python3 "{SCRIPT_DIR / "env_doctor.py"}" --install-engine'
    )


_ensure_deps()

import numpy as np  # noqa: E402
from PIL import Image, ImageFilter, ImageOps  # noqa: E402

IMAGE_EXTS = {".jpg", ".jpeg", ".png", ".webp", ".bmp"}
TARGET_RATIO = 3.0 / 4.0  # 0.75 Polaroid vertical inner frame


def detect_content_box(rgb: np.ndarray) -> tuple[int, int, int, int]:
    """Trim uniform black/white screenshot bars and phone status/comment chrome."""
    h, w, _ = rgb.shape
    gray = rgb.mean(axis=2)
    row_std = gray.std(axis=1)
    row_mean = gray.mean(axis=1)
    col_std = gray.std(axis=0)
    col_mean = gray.mean(axis=0)

    def is_bar(mean_arr: np.ndarray, std_arr: np.ndarray) -> np.ndarray:
        return ((mean_arr < 18) | (mean_arr > 246)) & (std_arr < 12)

    r_bar = is_bar(row_mean, row_std)
    c_bar = is_bar(col_mean, col_std)

    top, bottom = 0, h
    while top < h // 3 and r_bar[top]:
        top += 1
    while bottom > (2 * h) // 3 and r_bar[bottom - 1]:
        bottom -= 1

    left, right = 0, w
    while left < w // 4 and c_bar[left]:
        left += 1
    while right > (3 * w) // 4 and c_bar[right - 1]:
        right -= 1

    # Detect Instagram / Xiaohongshu white caption footer below a dark/colored photo
    # Look for a solid white band starting in the lower 45% of the frame.
    if bottom - top > 200:
        sub_mean = row_mean[top:bottom]
        sub_std = row_std[top:bottom]
        sh = bottom - top
        white_rows = (sub_mean > 242) & (sub_std < 18)
        # Find longest solid-white gap near bottom half indicating app feed caption area
        for y in range(int(sh * 0.55), sh - 20):
            if white_rows[y : min(sh, y + 24)].all():
                # Ensure above this cut is mostly photographic content
                if not white_rows[max(0, y - 40) : y].all():
                    bottom = top + y
                    break

    # Trim dark top phone status/viewer bar (e.g. X / 1/1 header on black background)
    if bottom - top > 200:
        sub_mean = row_mean[top:bottom]
        sub_std = row_std[top:bottom]
        sh = bottom - top
        dark_rows = (sub_mean < 20) & (sub_std < 16)
        for y in range(int(sh * 0.25), 10, -1):
            if dark_rows[max(0, y - 24) : y].all():
                top = top + y
                break

    # Safety: never over-crop below 35% of original size
    if (bottom - top) < h * 0.35 or (right - left) < w * 0.35:
        return (0, 0, w, h)
    return (left, top, right, bottom)


def blur_pad_to_3x4(im: Image.Image) -> Image.Image:
    """Offline fallback: expand landscape image vertically with cinematic soft-blur fill to 3:4."""
    w, h = im.size
    target_h = max(h, int(round(w / TARGET_RATIO)))
    if target_h <= h:
        return im
    bg = im.resize((w, target_h), Image.Resampling.BICUBIC).filter(
        ImageFilter.GaussianBlur(radius=max(18, int(w * 0.035)))
    )
    # Slight darkening on extended backdrop so foreground photo reads cleanly
    bg_arr = (np.asarray(bg, dtype=np.float32) * 0.82).clip(0, 255).astype(np.uint8)
    canvas = Image.fromarray(bg_arr)
    y0 = (target_h - h) // 2

    # Feather top/bottom 18px seam of the pasted photo for seamless transition
    fg = im.convert("RGBA")
    alpha = np.full((h, w), 255, dtype=np.uint8)
    feather = min(20, h // 12)
    if feather > 1:
        ramp = np.linspace(0, 255, feather, dtype=np.uint8)
        alpha[:feather, :] = ramp[:, None]
        alpha[-feather:, :] = ramp[::-1, None]
    fg.putalpha(Image.fromarray(alpha))
    canvas.paste(fg, (0, y0), fg)
    return canvas.convert("RGB")


def process_image(
    src: Path,
    dst: Path,
    *,
    trim_corner_pct: float,
    fallback_blur_pad: bool,
) -> dict:
    with Image.open(src) as raw:
        im = ImageOps.exif_transpose(raw).convert("RGB")
    orig_w, orig_h = im.size
    box = detect_content_box(np.asarray(im))
    cropped = im.crop(box)
    cw, ch = cropped.size
    trimmed_bars = box != (0, 0, orig_w, orig_h)

    corner_trimmed = False
    if trim_corner_pct > 0:
        cut_h = int(round(ch * trim_corner_pct))
        if ch - cut_h >= 240:
            cropped = cropped.crop((0, 0, cw, ch - cut_h))
            cw, ch = cropped.size
            corner_trimmed = True

    ratio = cw / ch
    # Portrait or near-square (ratio <= 0.92) enters 3:4 Polaroid cleanly without slicing faces
    if ratio > 0.95:
        orientation = "landscape"
        if fallback_blur_pad:
            cropped = blur_pad_to_3x4(cropped)
            cw, ch = cropped.size
            status = "padded_3x4_offline"
            action = "Applied offline soft-blur vertical pad to 3:4."
        else:
            status = "needs_vertical_outpaint"
            action = (
                "Landscape photo detected. Vertically outpaint (top & bottom) to 3:4 "
                "using host native image editor and verify faces, or re-run with --fallback-blur-pad."
            )
    else:
        orientation = "portrait"
        status = "ready"
        action = "Ready for 3D spatial generation."

    # Normalize max side to 2048px to keep sharp detail without bloating memory
    max_side = max(cw, ch)
    if max_side > 2048:
        scale = 2048 / max_side
        cropped = cropped.resize((round(cw * scale), round(ch * scale)), Image.Resampling.LANCZOS)
        cw, ch = cropped.size

    dst.parent.mkdir(parents=True, exist_ok=True)
    cropped.save(dst, format="JPEG", quality=94, optimize=True)
    return {
        "source": str(src),
        "output": str(dst),
        "origSize": [orig_w, orig_h],
        "cleanSize": [cw, ch],
        "aspectRatio": round(cw / ch, 3),
        "trimmedBarsOrUI": trimmed_bars,
        "trimmedBottomCornerWatermark": corner_trimmed,
        "orientation": orientation,
        "status": status,
        "recommendedAction": action,
    }


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--input-dir", type=Path, required=True, help="Directory with raw user photos")
    parser.add_argument("--out-dir", type=Path, required=True, help="Directory for cleaned JPG outputs")
    parser.add_argument(
        "--trim-corner-pct",
        type=float,
        default=0.075,
        help="Trim bottom N fraction to remove Xiaohongshu/TV corner watermarks cleanly (0 to disable, default 0.075)",
    )
    parser.add_argument(
        "--fallback-blur-pad",
        action="store_true",
        help="Automatically vertical-pad landscape photos to 3:4 with soft blur (zero-API offline fallback)",
    )
    args = parser.parse_args()

    inputs = sorted(
        p for p in args.input_dir.iterdir() if p.is_file() and p.suffix.lower() in IMAGE_EXTS
    )
    if not inputs:
        raise SystemExit(f"No supported images found in {args.input_dir}")
    if len(inputs) > 10:
        raise SystemExit(
            f"Found {len(inputs)} images, exceeding the 10-photo limit. Please select 3-10 photos."
        )

    args.out_dir.mkdir(parents=True, exist_ok=True)
    results = []
    for idx, src in enumerate(inputs, 1):
        dst = args.out_dir / f"{idx:02d}_{src.stem}.jpg"
        res = process_image(
            src,
            dst,
            trim_corner_pct=args.trim_corner_pct,
            fallback_blur_pad=args.fallback_blur_pad,
        )
        results.append(res)

    report = {
        "count": len(results),
        "ready": sum(1 for r in results if r["status"] in ("ready", "padded_3x4_offline")),
        "needsVerticalOutpaint": [r["output"] for r in results if r["status"] == "needs_vertical_outpaint"],
        "items": results,
    }
    report_path = args.out_dir / "clean_report.json"
    report_path.write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(json.dumps(report, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
