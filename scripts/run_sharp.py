#!/usr/bin/env python3
"""Run Apple SHARP locally or import pre-generated spatial PLYs (--import-plys)."""
from __future__ import annotations

import argparse
import os
import shutil
import subprocess
import sys
import zipfile
from pathlib import Path

from env_doctor import default_cache_dir, detect_gpu, find_sharp_bin

IMAGE_EXTS = {".jpg", ".jpeg", ".png", ".webp"}


def validate_ply(path: Path) -> None:
    if not path.is_file() or path.stat().st_size < 1024:
        raise ValueError(f"Invalid or empty PLY file: {path}")
    with path.open("rb") as f:
        head = f.read(64)
    if not head.startswith(b"ply\nformat binary_little_endian 1.0"):
        raise ValueError(f"Unsupported PLY format (expected binary_little_endian 1.0): {path}")


def import_plys(source: Path, images_dir: Path, out_dir: Path) -> list[Path]:
    out_dir.mkdir(parents=True, exist_ok=True)
    candidates: list[Path] = []
    temp_extract: Path | None = None

    if source.is_file() and source.suffix.lower() == ".zip":
        temp_extract = out_dir / ".import_unzip"
        if temp_extract.exists():
            shutil.rmtree(temp_extract)
        with zipfile.ZipFile(source, "r") as zf:
            zf.extractall(temp_extract)
        candidates = sorted(p for p in temp_extract.rglob("*.ply") if not p.name.startswith("._"))
    elif source.is_dir():
        candidates = sorted(p for p in source.glob("*.ply") if not p.name.startswith("._"))
    else:
        raise SystemExit(f"--import-plys must be a .zip file or directory of .ply files: {source}")

    if not candidates:
        raise SystemExit(f"No .ply files found in {source}")

    images = sorted(
        p for p in images_dir.iterdir() if p.is_file() and p.suffix.lower() in IMAGE_EXTS
    )
    if not images:
        raise SystemExit(f"No images found in {images_dir}")

    by_stem = {p.stem: p for p in candidates}
    imported: list[Path] = []
    for idx, img in enumerate(images):
        match = by_stem.get(img.stem)
        if match is None and len(candidates) == len(images):
            # Fallback to sorted positional match when user renamed files in Colab
            match = candidates[idx]
        if match is None:
            raise SystemExit(
                f"Missing .ply for image '{img.name}'. Available PLYs: {[p.name for p in candidates]}"
            )
        validate_ply(match)
        dst = out_dir / f"{img.stem}.ply"
        if match.resolve() != dst.resolve():
            shutil.copy2(match, dst)
        imported.append(dst)

    if temp_extract and temp_extract.exists():
        shutil.rmtree(temp_extract)

    print(f"Imported & verified {len(imported)} spatial PLY files -> {out_dir}")
    return imported


def run_local_sharp(images_dir: Path, out_dir: Path, cache_dir: Path, allow_cpu: bool) -> None:
    gpu = detect_gpu()
    if not gpu["local_sharp_ok"] and not allow_cpu:
        raise SystemExit(
            "No MPS/CUDA GPU detected. Recommended: run colab/sharp_3d_colab.ipynb on free Google Colab T4 "
            "and import with --import-plys. To force slow local CPU inference, pass --allow-cpu."
        )
    sharp_bin = find_sharp_bin(cache_dir)
    if not sharp_bin:
        raise SystemExit(
            "ml-sharp CLI not found. Run `python3 scripts/env_doctor.py --install-sharp`, "
            "or generate PLYs on Colab and pass --import-plys."
        )
    out_dir.mkdir(parents=True, exist_ok=True)
    models_dir = cache_dir / "models"
    models_dir.mkdir(parents=True, exist_ok=True)

    env = os.environ.copy()
    env.setdefault("TORCH_HOME", str(models_dir))
    env.setdefault("HF_HOME", str(models_dir))

    cmd = [sharp_bin, "predict", "-i", str(images_dir), "-o", str(out_dir)]
    print(f"[run_sharp] Running on {gpu['backend'].upper()}: {' '.join(cmd)}")
    subprocess.run(cmd, env=env, check=True)

    plys = sorted(out_dir.glob("*.ply"))
    if not plys:
        raise SystemExit(f"ml-sharp completed but produced no .ply files in {out_dir}")
    for p in plys:
        validate_ply(p)
    print(f"[run_sharp] Verified {len(plys)} local PLY files -> {out_dir}")


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--images-dir", type=Path, required=True, help="Directory of cleaned 3:4 photos")
    parser.add_argument("--out-dir", type=Path, required=True, help="Output directory for raw .ply files")
    parser.add_argument("--import-plys", type=Path, help="Import pre-built .ply dir or Colab .zip instead of running local inference")
    parser.add_argument("--cache-dir", type=Path, default=default_cache_dir())
    parser.add_argument("--allow-cpu", action="store_true", help="Allow slow CPU-only inference if no GPU is present")
    args = parser.parse_args()

    if args.import_plys:
        import_plys(args.import_plys.expanduser().resolve(), args.images_dir.resolve(), args.out_dir.resolve())
    else:
        run_local_sharp(args.images_dir.resolve(), args.out_dir.resolve(), args.cache_dir.expanduser().resolve(), args.allow_cpu)


if __name__ == "__main__":
    main()
