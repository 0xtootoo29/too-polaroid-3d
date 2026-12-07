#!/usr/bin/env python3
"""Build a standalone 3-10 photo 3D Polaroid pack (manifest.json + orbits.json + .web.ply)."""
from __future__ import annotations

import argparse
import hashlib
import json
import math
import os
import shutil
import sys
from pathlib import Path

SCRIPT_DIR = Path(__file__).resolve().parent
sys.path.insert(0, str(SCRIPT_DIR))


def _ensure_deps() -> None:
    try:
        import numpy  # noqa: F401
        from PIL import Image  # noqa: F401
        import plyfile  # noqa: F401
        import scipy  # noqa: F401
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
        "Missing Python packages (numpy, Pillow, plyfile, scipy). Run once:\n"
        f'  python3 "{SCRIPT_DIR / "env_doctor.py"}" --install-engine'
    )


_ensure_deps()

import numpy as np  # noqa: E402
from PIL import Image, ImageOps  # noqa: E402
from plyfile import PlyData  # noqa: E402
import splat_core as ps  # noqa: E402

IMAGE_EXTS = {".jpg", ".jpeg", ".png", ".webp"}
MAX_DURATION_SEC = 600.0


def estimate_duration_sec(entries: list[dict]) -> float:
    """Mirror src/motion.ts schedule() to validate total duration before rendering."""
    fps = 60.0
    frames_per_beat = 27.0
    beat = frames_per_beat / fps
    turn = 0.18
    stop = 1.10
    intro = 1.06
    compress = 0.11
    travel = 0.20
    free = intro
    for row in entries:
        msg = row.get("backMessage")
        msg = msg if isinstance(msg, str) else ""
        count = len("".join(msg.split()))
        bh = row.get("backHold", "auto")
        if not count or bh == "skip":
            hold = 0.0
        elif isinstance(bh, (int, float)):
            hold = round(float(bh) / beat) * beat
        else:
            hold = math.ceil(min(1.2, 0.4 + 0.06 * count) / beat - 1e-8) * beat
        lead = compress + travel + (hold or 0.10) + turn / 2.0
        beat_index = math.ceil((free + lead - 1e-8) / beat)
        side = (beat_index * frames_per_beat) / fps
        t0 = side + turn / 2.0
        free = t0 + stop + 0.16
    return math.ceil(free * 60.0) / 60.0


def calibrate_pack_photo(p: dict, ply_path: Path, override: dict | None) -> dict:
    c = p["camera"]
    vertex = PlyData.read(ply_path)["vertex"].data
    xyz = np.stack([vertex[k] for k in ("x", "y", "z")], axis=1)[vertex["opacity"] > 0]
    f = np.array([c["fx"], c["fy"]])
    center = np.array([c["cx"], c["cy"]])
    size = np.array([c["width"], c["height"]])
    uv = (xyz[:, :2] / xyz[:, 2:] * f + center) / size
    if override:
        anchor = np.array(override["uv"])
        mask = np.max(np.abs(uv - anchor), axis=1) < 0.025
        if not mask.any():
            mask = np.max(np.abs(uv - anchor), axis=1) < 0.06
        depth = (
            override.get("depth")
            if override.get("depthMode") == "meters"
            else float(np.median(xyz[mask, 2]))
        )
        if not np.isfinite(depth) or depth <= 0:
            depth = float(p["pivot"][2])
        subject = np.r_[(anchor * size - center) / f * depth, depth]
    else:
        subject = np.array(p["pivot"])

    s = max(960 / size[0], 1280 / size[1]) * 1.14
    screen = (uv * size - center) * s + [480, 640]
    dist = np.min(np.c_[screen, [960, 1280] - screen], axis=1)
    edge = xyz[(dist >= 0) & (dist < 24)][::7]
    far = xyz[np.argmin(np.abs(xyz[:, 2] - p["depthMeters"]["farP90"]))]
    near = xyz[np.argmin(np.abs(xyz[:, 2] - p["depthMeters"]["frontP05"]))]
    probes = subject / subject[2] * np.array([near[2], far[2]])[:, None]

    def costs(z, angle):
        pivot = subject * z / subject[2]

        def delta(q, a):
            co, si = np.cos(a), np.sin(a)
            moved = (q - pivot) @ np.array([[co, 0, si], [0, 1, 0], [-si, 0, co]]) + pivot
            return (moved[:, :2] / moved[:, 2:] - q[:, :2] / q[:, 2:]) * f * s

        scores = []
        for a in np.deg2rad([-angle, angle]):
            lock = delta(subject[None, :], a)
            edge_cost = (
                float(np.percentile(np.linalg.norm(delta(edge, a) - lock, axis=1), 90))
                if len(edge)
                else 0.0
            )
            scores.append([edge_cost, *np.linalg.norm(delta(probes, a) - lock, axis=1)])
        return np.array(scores).mean(axis=0)

    angle = p["motion"]["maxYawDeg"]
    base = costs(subject[2], angle * 2.2)
    options = []
    for z in np.linspace(subject[2], max(subject[2], far[2]), 25):
        score = costs(z, angle * 2.2)
        if np.all(score[1:] >= base[1:] - 1e-6):
            options.append((score[0], z))
    best, z = min(options) if options else (base[0], subject[2])
    return dict(
        subject=subject.tolist(),
        depth=float(z),
        edgeBefore=float(base[0]),
        edgeAfter=float(best),
        far=float(far[2]),
    )


def load_entries(photos_json: Path | None, images_dir: Path) -> list[dict]:
    if photos_json:
        raw = json.loads(photos_json.read_text(encoding="utf-8"))
        entries = raw["photos"] if isinstance(raw, dict) and "photos" in raw else raw
    else:
        imgs = sorted(
            p for p in images_dir.iterdir() if p.is_file() and p.suffix.lower() in IMAGE_EXTS
        )
        entries = [
            {
                "id": f"P{i:02d}",
                "filename": img.name,
                "frontCaption": f"MOMENT {i:02d}",
                "backMessage": "",
                "backHold": "auto",
            }
            for i, img in enumerate(imgs, 1)
        ]

    normalized = []
    for i, entry in enumerate(entries, 1):
        norm = dict(entry)
        norm.setdefault("id", f"P{i:02d}")
        if not norm.get("filename"):
            raise SystemExit(f"Photo entry #{i} missing 'filename'")
        norm["backMessage"] = norm["backMessage"] if isinstance(norm.get("backMessage"), str) else ""
        norm.setdefault("backHold", "auto")
        norm.setdefault("frontCaption", "")
        normalized.append(norm)
    return normalized


def build_pack(
    *,
    pack_name: str,
    images_dir: Path,
    splats_dir: Path,
    out_dir: Path,
    photos_json: Path | None,
    intro_backdrop: Path | None,
    allow_short: bool,
    force: bool = False,
) -> None:
    entries = load_entries(photos_json, images_dir)
    min_cards = 1 if allow_short else 3
    if not (min_cards <= len(entries) <= 10):
        raise SystemExit(
            f"Photo count must be {min_cards}-10 (got {len(entries)}). Exceeding 10 causes visual fatigue."
        )

    est_sec = estimate_duration_sec(entries)
    if est_sec > MAX_DURATION_SEC:
        excess = math.ceil(est_sec - MAX_DURATION_SEC)
        raise SystemExit(
            f"Estimated duration {est_sec:.2f}s exceeds {MAX_DURATION_SEC:.0f}s limit. "
            f"Shorten backHold by at least {excess}s."
        )

    # Validate ALL inputs BEFORE touching out_dir
    for entry in entries:
        filename = entry["filename"]
        stem = Path(filename).stem
        image_src = images_dir / filename
        raw_ply = splats_dir / f"{stem}.ply"
        if not image_src.is_file():
            raise SystemExit(f"Image not found: {image_src}")
        if not raw_ply.is_file():
            raise SystemExit(f"Raw SHARP PLY not found: {raw_ply}")
    if intro_backdrop and not intro_backdrop.is_file():
        raise SystemExit(f"Intro backdrop not found: {intro_backdrop}")

    # Safety guard: refuse to wipe unrelated non-empty directories unless --force
    if out_dir in (Path("/"), Path.home().resolve()):
        raise SystemExit(f"Refusing to write pack into protected path: {out_dir}")
    if out_dir.exists():
        has_contents = any(out_dir.iterdir())
        if has_contents and not force:
            raise SystemExit(
                f"Output directory is not empty: {out_dir}\n"
                "Choose a fresh --out-dir or pass --force to overwrite an existing pack directory."
            )
        if has_contents:
            shutil.rmtree(out_dir)

    (out_dir / "images").mkdir(parents=True, exist_ok=True)
    (out_dir / "splats").mkdir(parents=True, exist_ok=True)
    (out_dir / "thumbs").mkdir(parents=True, exist_ok=True)

    photos = []
    orbits = {}
    for entry in entries:
        photo_id = entry["id"]
        filename = entry["filename"]
        stem = Path(filename).stem
        image_src = images_dir / filename
        raw_ply = splats_dir / f"{stem}.ply"
        if not image_src.is_file():
            raise SystemExit(f"Image not found: {image_src}")
        if not raw_ply.is_file():
            raise SystemExit(f"Raw SHARP PLY not found: {raw_ply}")

        image_dst = out_dir / "images" / filename
        shutil.copy2(image_src, image_dst)

        raw, metadata, camera, color_space = ps.read_sharp(raw_ply)
        clean_vertices, positions, alpha, cleanup, faint = ps.clean(raw, camera, photo_id)
        uv = ps.project(positions, camera)
        window = tuple(entry.get("subjectWindow", (0.25, 0.25, 0.75, 0.65)))
        ps.SUBJECT_WINDOWS[photo_id] = window
        gradient, background, calibration = ps.image_features(image_dst, camera, window)
        pivot, depths = ps.scene_metrics(positions, uv, alpha, window, camera)
        motion = ps.camera_motion(positions, uv, alpha, pivot, camera, background, depths, photo_id)
        selected, probability, growth, retention = ps.sample(
            positions, uv, alpha, gradient, photo_id, depths
        )

        web_vertices = np.concatenate((clean_vertices[selected], faint))
        web_path = out_dir / "splats" / f"{stem}.web.ply"
        ps.write_web(
            web_path, web_vertices, np.r_[growth, np.ones(len(faint))], color_space, ()
        )

        thumb_path = out_dir / "thumbs" / f"{photo_id}.jpg"
        with Image.open(image_dst) as im:
            im = ImageOps.exif_transpose(im).convert("RGB")
            im.resize((240, round(240 * im.height / im.width)), Image.Resampling.LANCZOS).save(
                thumb_path, quality=85, optimize=True
            )

        photo_obj = {
            **entry,
            "thumbPath": f"thumbs/{photo_id}.jpg",
            "imagePath": f"images/{filename}",
            "splatPath": f"splats/{web_path.name}",
            "camera": {**camera, "focalLengthSource": calibration},
            "pivot": pivot,
            "depthMeters": depths,
            "background": background,
            "motion": motion,
            "webPly": {
                "sha256": hashlib.sha256(web_path.read_bytes()).hexdigest(),
                "points": len(web_vertices),
                "bytes": web_path.stat().st_size,
            },
        }
        photos.append(photo_obj)
        orbits[photo_id] = calibrate_pack_photo(photo_obj, web_path, entry.get("pivotOverride"))
        print(
            f"{photo_id}: {len(raw):,} -> {len(web_vertices):,} splats | "
            f"maxYaw={motion['maxYawDeg']:.2f}deg | subjectZ={orbits[photo_id]['subject'][2]:.2f}m"
        )

    manifest = {
        "schemaVersion": 1,
        "pack": pack_name,
        "pathBase": "relative to manifest.json",
        "estimatedDurationSec": est_sec,
        "photos": photos,
    }
    if intro_backdrop:
        if not intro_backdrop.is_file():
            raise SystemExit(f"Intro backdrop not found: {intro_backdrop}")
        bd_name = f"backdrop_intro{intro_backdrop.suffix.lower() or '.jpg'}"
        shutil.copy2(intro_backdrop, out_dir / "images" / bd_name)
        manifest["introBackdrop"] = f"images/{bd_name}"

    (out_dir / "manifest.json").write_text(
        json.dumps(manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
    )
    (out_dir / "orbits.json").write_text(
        json.dumps(orbits, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
    )
    print(f"Built pack '{pack_name}' ({len(photos)} photos, ~{est_sec:.2f}s) -> {out_dir}")


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--images-dir", type=Path, required=True, help="Cleaned 3:4 photo directory")
    parser.add_argument("--splats-dir", type=Path, required=True, help="Raw SHARP .ply directory")
    parser.add_argument("--out-dir", type=Path, required=True, help="Output pack directory")
    parser.add_argument("--photos-json", type=Path, help="Optional photos.json with captions/backMessage/backStamp")
    parser.add_argument("--intro-backdrop", type=Path, help="Optional dedicated poster image for intro frosted glass")
    parser.add_argument("--pack-name", default="album", help="Logical pack name")
    parser.add_argument("--allow-short", action="store_true", help="Allow 1-2 photos for single-card debugging")
    parser.add_argument("--force", action="store_true", help="Overwrite an existing non-empty --out-dir")
    args = parser.parse_args()

    build_pack(
        pack_name=args.pack_name,
        images_dir=args.images_dir.resolve(),
        splats_dir=args.splats_dir.resolve(),
        out_dir=args.out_dir.resolve(),
        photos_json=args.photos_json.resolve() if args.photos_json else None,
        intro_backdrop=args.intro_backdrop.resolve() if args.intro_backdrop else None,
        allow_short=args.allow_short,
        force=args.force,
    )


if __name__ == "__main__":
    main()
