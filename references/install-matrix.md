# 跨硬件装机与排障矩阵

## 1. 三层目录落点（避免重装丢失缓存）

| 层级 | 默认位置 | 说明 |
| :--- | :--- | :--- |
| **Skill 本体** | `~/.agents/skills/too-polaroid-3d/` 或 `~/.claude/skills/too-polaroid-3d/` | 只读约 7 MB（脚本、文档、音效、压缩 BGM、轻量前端源码） |
| **运行时缓存** | macOS/Linux `~/.cache/too-polaroid-3d/`；Windows `%LOCALAPPDATA%\too-polaroid-3d\` | 存放 `engine/`（`node_modules` + Chromium）、`venv/`（`ml-sharp`）与 `models/`（2.6 GB 权重）。可通过 `TOO_POLAROID_3D_HOME` 改路径 |
| **作品输出** | 用户当前目录 `./polaroid-output/<album>/` | 最终 60fps MP4 成片 |

## 2. 硬件与系统支持表

| 设备类型 | 空间照片推理 | 本地 60fps 导出 | 推荐命令 |
| :--- | :--- | :--- | :--- |
| **Apple Silicon Mac**（M1–M4，≥16GB） | 本机 MPS 直跑（单张 ~5–15s） | 硬件 Metal WebGL 极速导出 | `env_doctor.py --install-engine --install-sharp` |
| **Win/Linux + NVIDIA GPU**（≥8GB VRAM） | 本机 CUDA 直跑（单张 ~3–8s） | 硬件 GPU WebGL 极速导出 | `env_doctor.py --install-engine --install-sharp` |
| **Intel Mac / 无独显轻薄本 / 8GB 内存** | 推荐用 [colab/sharp_3d_colab.ipynb](../colab/sharp_3d_colab.ipynb) 免费 T4 跑 1 分钟拿 `.ply.zip` | 自动允许软件 WebGL（SwiftShader）兜底导出（速度较慢，可顺利出片） | 只需 `--install-engine`，再走 `--import-plys` |

## 3. 基础依赖（Node / Python / FFmpeg）

- **macOS**：`brew install node ffmpeg python`
- **Windows**：`winget install OpenJS.NodeJS.LTS Gyan.FFmpeg Python.Python.3.12`
- **Ubuntu/Debian**：`sudo apt install nodejs npm ffmpeg python3 python3-venv`

## 4. 常见报错速查

1. **未安装引擎依赖**：执行 `python3 scripts/env_doctor.py --install-engine`。
2. **首次跑 `ml-sharp` 下载 2.6 GB 权重慢**：可配置代理环境变量 `HTTPS_PROXY`，权重落盘到 `~/.cache/too-polaroid-3d/models/` 后永久复用。
3. **无独显本机看到 `[warn] Software WebGL detected`**：这是正常兜底，无需中断；若需要强制硬加速报错则传 `--require-hw-webgl`。
4. **未找到系统 Chrome**：`env_doctor.py --install-engine` 会自动安装 Playwright Chromium，也可设 `CHROME_PATH` 指向现有浏览器。
