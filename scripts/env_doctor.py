#!/usr/bin/env python3
"""Cross-platform environment doctor & cache initializer for too-polaroid-3d."""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import platform
import shutil
import subprocess
import sys
from pathlib import Path

SKILL_ROOT = Path(__file__).resolve().parents[1]


def default_cache_dir() -> Path:
    env = os.environ.get("TOO_POLAROID_3D_HOME")
    if env:
        return Path(env).expanduser().resolve()
    if sys.platform == "win32":
        base = Path(os.environ.get("LOCALAPPDATA", Path.home() / "AppData" / "Local"))
        return base / "too-polaroid-3d"
    xdg = os.environ.get("XDG_CACHE_HOME")
    base = Path(xdg).expanduser() if xdg else (Path.home() / ".cache")
    return base / "too-polaroid-3d"


def detect_gpu() -> dict:
    sys_name = platform.system()
    machine = platform.machine().lower()
    if sys_name == "Darwin" and machine in ("arm64", "aarch64"):
        return {"backend": "mps", "detail": "Apple Silicon (MPS)", "local_sharp_ok": True}
    nvsmi = shutil.which("nvidia-smi")
    if nvsmi:
        try:
            out = subprocess.check_output(
                [nvsmi, "--query-gpu=name,memory.total", "--format=csv,noheader"],
                text=True,
                stderr=subprocess.DEVNULL,
                timeout=5,
            ).strip()
            if out:
                return {"backend": "cuda", "detail": out.splitlines()[0], "local_sharp_ok": True}
        except Exception:
            pass
    return {
        "backend": "cpu",
        "detail": f"{sys_name} {machine} (no MPS/CUDA GPU detected)",
        "local_sharp_ok": False,
    }


def find_bin(name: str, extra: list[str] | None = None) -> str | None:
    found = shutil.which(name)
    if found:
        return found
    for p in extra or []:
        if Path(p).is_file() and os.access(p, os.X_OK):
            return p
    return None


def find_sharp_bin(cache_dir: Path) -> str | None:
    if os.environ.get("SHARP_BIN") and Path(os.environ["SHARP_BIN"]).is_file():
        return os.environ["SHARP_BIN"]
    venv_bin = cache_dir / "venv" / ("Scripts/sharp.exe" if sys.platform == "win32" else "bin/sharp")
    if venv_bin.is_file():
        return str(venv_bin)
    return shutil.which("sharp")


def find_venv_python(cache_dir: Path) -> str | None:
    venv_py = cache_dir / "venv" / ("Scripts/python.exe" if sys.platform == "win32" else "bin/python")
    return str(venv_py) if venv_py.is_file() else None


def find_chrome() -> str | None:
    if os.environ.get("CHROME_PATH") and Path(os.environ["CHROME_PATH"]).is_file():
        return os.environ["CHROME_PATH"]
    candidates = {
        "Darwin": [
            "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
            "/Applications/Chromium.app/Contents/MacOS/Chromium",
        ],
        "Windows": [
            r"C:\Program Files\Google\Chrome\Application\chrome.exe",
            r"C:\Program Files (x86)\Google\Chrome\Application\chrome.exe",
            r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe",
        ],
    }.get(platform.system(), ["/usr/bin/google-chrome", "/usr/bin/chromium", "/usr/bin/chromium-browser"])
    for p in candidates:
        if Path(p).is_file():
            return p
    return None


def engine_fingerprint(engine_src: Path) -> str:
    h = hashlib.sha256()
    for p in sorted(engine_src.rglob("*")):
        if p.is_file() and "node_modules" not in p.parts:
            h.update(str(p.relative_to(engine_src)).encode())
            h.update(p.read_bytes())
    return h.hexdigest()[:16]


def ensure_pack_venv(cache_dir: Path) -> Path:
    """Create isolated Python venv with lightweight image/pack deps (numpy, pillow, plyfile, scipy)."""
    venv_dir = cache_dir / "venv"
    py = sys.executable
    if not venv_dir.exists():
        print(f"[env_doctor] Creating Python venv at {venv_dir} ...")
        subprocess.run([py, "-m", "venv", str(venv_dir)], check=True)
    venv_pip = venv_dir / ("Scripts/pip.exe" if sys.platform == "win32" else "bin/pip")
    venv_py = venv_dir / ("Scripts/python.exe" if sys.platform == "win32" else "bin/python")
    probe = subprocess.run(
        [str(venv_py), "-c", "import numpy, PIL, plyfile, scipy"],
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )
    if probe.returncode != 0:
        print("[env_doctor] Installing lightweight Python deps (numpy, pillow, plyfile, scipy) ...")
        subprocess.run([str(venv_pip), "install", "-q", "numpy", "pillow", "plyfile", "scipy"], check=True)
    return venv_py


def sync_engine(cache_dir: Path, install_deps: bool) -> Path:
    src = SKILL_ROOT / "assets" / "engine"
    dst = cache_dir / "engine"
    dst.mkdir(parents=True, exist_ok=True)
    for item in src.rglob("*"):
        if item.is_dir():
            continue
        rel = item.relative_to(src)
        target = dst / rel
        target.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(item, target)
    fp = engine_fingerprint(src)
    (dst / ".engine-version").write_text(fp + "\n", encoding="utf-8")

    if install_deps:
        ensure_pack_venv(cache_dir)
        npm = find_bin("npm", ["/opt/homebrew/bin/npm", "/usr/local/bin/npm"])
        if not npm:
            raise SystemExit("npm not found. Please install Node.js >= 20 first.")
        print(f"[env_doctor] Installing runtime dependency (playwright-core) into {dst} ...")
        subprocess.run([npm, "install", "--omit=dev", "--no-audit", "--no-fund"], cwd=dst, check=True)
        if not find_chrome():
            print("[env_doctor] No system Chrome/Edge detected; installing Playwright Chromium ...")
            npx = find_bin("npx", ["/opt/homebrew/bin/npx", "/usr/local/bin/npx"])
            if npx:
                subprocess.run([npx, "playwright-core", "install", "chromium"], cwd=dst, check=True)
    return dst


def install_sharp(cache_dir: Path) -> None:
    ensure_pack_venv(cache_dir)
    venv_dir = cache_dir / "venv"
    venv_pip = venv_dir / ("Scripts/pip.exe" if sys.platform == "win32" else "bin/pip")
    print("[env_doctor] Installing Apple ml-sharp from GitHub ...")
    subprocess.run(
        [str(venv_pip), "install", "-q", "git+https://github.com/apple/ml-sharp.git"],
        check=True,
    )
    print(f"[env_doctor] Done. Models will cache under {cache_dir / 'models'} on first run.")


def check_report(cache_dir: Path) -> dict:
    gpu = detect_gpu()
    node = find_bin("node", ["/opt/homebrew/bin/node", "/usr/local/bin/node"])
    npm = find_bin("npm", ["/opt/homebrew/bin/npm", "/usr/local/bin/npm"])
    ffmpeg = find_bin("ffmpeg", ["/opt/homebrew/bin/ffmpeg", "/usr/local/bin/ffmpeg"])
    colab_cli = find_bin("colab")
    chrome = find_chrome()
    engine_dir = cache_dir / "engine"
    engine_ready = (
        (engine_dir / "node_modules" / "playwright-core").exists()
        and (engine_dir / "dist" / "index.html").is_file()
        and (engine_dir / "runtime" / "export_video.mjs").is_file()
    )
    sharp_bin = find_sharp_bin(cache_dir)
    venv_py = find_venv_python(cache_dir)

    if gpu["local_sharp_ok"]:
        route = "local_gpu"
    elif colab_cli:
        route = "colab_cli_or_notebook"
    else:
        route = "colab_notebook_free_t4"

    return {
        "skill_root": str(SKILL_ROOT),
        "cache_dir": str(cache_dir),
        "platform": platform.system(),
        "arch": platform.machine(),
        "gpu": gpu,
        "node": node,
        "npm": npm,
        "ffmpeg": ffmpeg,
        "chrome": chrome,
        "colab_cli": colab_cli,
        "engine_dir": str(engine_dir),
        "engine_ready": engine_ready,
        "sharp_bin": sharp_bin,
        "venv_python": venv_py,
        "recommended_sharp_route": route,
    }


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--cache-dir", type=Path, default=default_cache_dir())
    parser.add_argument("--check", action="store_true", help="Print read-only environment JSON report")
    parser.add_argument("--sync-engine", action="store_true", help="Copy engine sources into cache dir without npm install")
    parser.add_argument("--install-engine", action="store_true", help="Sync engine sources and install Node/Playwright deps")
    parser.add_argument("--install-sharp", action="store_true", help="Create cache venv and install ml-sharp + pack deps")
    args = parser.parse_args()

    cache_dir = args.cache_dir.expanduser().resolve()
    if args.sync_engine:
        dst = sync_engine(cache_dir, install_deps=False)
        print(f"Synced engine -> {dst}")
    if args.install_engine:
        dst = sync_engine(cache_dir, install_deps=True)
        print(f"Installed engine -> {dst}")
    if args.install_sharp:
        install_sharp(cache_dir)
    if args.check or not (args.sync_engine or args.install_engine or args.install_sharp):
        print(json.dumps(check_report(cache_dir), ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
