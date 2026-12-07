---
name: too-polaroid-3d
description: >-
  把 3–10 张普通照片（含小红书/抖音/IG 截屏、带黑边角标水印或横竖混排）一键做成
  1080x1920 60fps 3D 空间拍立得吐纸短视频（含真机机械音效、锁拍/自传 BGM、动态毛玻璃与
  10 层扇形堆叠，支持 Apple Silicon/NVIDIA 与零显卡免费 Colab --import-plys）。
  当用户要求制作 3D 拍立得视频、空间照片短视频、CP/情侣回忆片、拍立得吐纸动画，或直接把带水印截图转成
  3D Polaroid reel 时使用；不用于静态 2D 拍立得白边框、SVG 转换或超过 10 张的长相册。
---

# too-polaroid-3d：3D 空间拍立得短视频制作引擎

把 3–10 张普通照片（哪怕是刚从小红书/抖音/IG 截的脏图、带黑边或角标水印、横竖混排）一键做成 1080×1920 60fps「3D 空间拍立得吐纸 + 不倒翁视差晃动 + 扇形大展开堆叠 + 真机机械音效 + 锁拍 BGM + 动态毛玻璃」竖屏短视频。

## 关键不变量与边界

- **照片上限 3–10 张**：超过 10 张会造成视觉疲劳与扇形堆叠过密，直接提醒用户精选 3–10 张，不做超长相册。
- **三层目录解耦**：本 Skill 目录保持只读轻量（约 7 MB）；引擎依赖（`node_modules` / Chromium）、Python `venv` 与 2.6 GB `ml-sharp` 权重一律落在用户缓存目录（macOS/Linux `~/.cache/too-polaroid-3d/`，Windows `%LOCALAPPDATA%\too-polaroid-3d\`，可用 `TOO_POLAROID_3D_HOME` 覆盖）；成片输出到用户当前工作目录 `./polaroid-output/<album>/`（或 `--out` 指定路径）。
- **彻底解绑外部生图 API**：横图 3:4 上下外扩与压主体去水印优先调用当前宿主原生图像编辑能力并强制看图验脸；宿主无原生生图能力时自动降级为离线柔焦上下补边，绝不硬切人脸。
- **非商用权重提示**：代码可自由使用，但 Apple `ml-sharp` 预训练模型权重仅限非商用研究/个人创作，不得将本 Skill 直接封装为按张收费的商用云端 API。
- **明确不做**：不做静态 2D 拍立得加白边、不做普通幻灯片拼接、不绕过平台登录墙抓取私密原图。

## 按需参考文档

- 环境装机与跨硬件排障：[references/install-matrix.md](references/install-matrix.md)
- `google-colab-cli` 自动推跑指南：[references/colab-cli.md](references/colab-cli.md)
- 脏图清洗、去水印与横图上下外扩标准：[references/photo-prep.md](references/photo-prep.md)
- 5 款出纸音效、4 首锁拍 BGM 与毛玻璃主题参数：[references/audio-and-themes.md](references/audio-and-themes.md)

## 执行流程（6 步）

### Step 1：硬件与环境体检（只读先检，授权再装）

先运行只读体检，确认硬件路由与依赖状态：

```bash
python3 scripts/env_doctor.py --check
```

按结果路由：
- `engine_ready == false`：告知用户将在 `~/.cache/too-polaroid-3d/` 初始化 Node 渲染依赖（仅 1 个包 `playwright-core`）与轻量 Python 依赖（`numpy/Pillow/plyfile/scipy`，不污染 Skill 目录），经确认后运行：
  `python3 scripts/env_doctor.py --install-engine`
- **空间照片算力路由**：
  1. **Apple Silicon (MPS) 或 NVIDIA (CUDA)**：`sharp_bin` 缺失时经确认运行 `python3 scripts/env_doctor.py --install-sharp`。
  2. **Intel Mac / 无独显笔记本**：优先引导使用 [colab/sharp_3d_colab.ipynb](colab/sharp_3d_colab.ipynb) 在用户自己的 Google 免费 T4 上跑 1 分钟（带 Google Drive 2.6 GB 权重缓存防重下），下载 `polaroid_plys.zip` 后用 `--import-plys` 导回本机；若检测到 `colab_cli`，也可按 [references/colab-cli.md](references/colab-cli.md) 用 `scripts/colab_sharp.sh` 自动推跑。仅在用户明确拒绝 Colab 时，提前告知纯 CPU 推理耗时（单张数分钟）再加 `--allow-cpu`。

### Step 2：脏图清洗与边角去水印（确定性脚本优先）

先把用户原始照片过离线脚本，剥掉手机截图黑边、App UI 与边缘安全带角标水印（零像素幻觉）：

```bash
python3 scripts/clean_photos.py --input-dir <raw_dir> --out-dir <work>/clean
```

读取 `<work>/clean/clean_report.json`：
- 仅当水印压在人物/画面中心导致无法安全边裁时，才转 Step 3 处理或提醒换图。

### Step 3：横图 3:4 防切脸（上下纵向外扩）

3:2 / 16:9 横图直接进 3:4 拍立得竖框会切掉左右双脸，**必须做上下（顶和底）外扩**而非横向扩图。按 [references/photo-prep.md](references/photo-prep.md) 三档自适应：
1. **宿主具备原生图像编辑工具（首选）**：对 `needsVerticalOutpaint` 里的图做 3:4 上下外扩（忠实保留原人物五官与穿搭），**跑完必须亲自读图验脸**，五官变形立刻重做。
2. **宿主无原生改图能力（零 API 离线降级）**：直接重跑 `clean_photos.py --fallback-blur-pad` 做电影感柔焦上下补边，或列出横图文件名请用户换竖图。

### Step 4：生成或导入空间照片（`.ply`）

- **本机 GPU 推理**：
  `python3 scripts/run_sharp.py --images-dir <work>/clean --out-dir <work>/raw_splats`
- **Colab 导回或已有 `.ply` / `.zip`**：
  `python3 scripts/run_sharp.py --images-dir <work>/clean --out-dir <work>/raw_splats --import-plys <ply_dir_or_zip>`

每张 `.ply` 都会自动校验二进制格式与非空；任一张损坏立即中止报错。

### Step 5：一次合并交互确认 & 打包 3D 作品包

若用户未说“全部默认直接出片”，在打包前**合并为一次轻量确认**（不拆多轮打扰）：
1. **拍立得机械音效**：默认 `03`（Spirit 600 温润平衡），或从 `01`–`05` 五款真机实录中自选（可提供 `assets/sfx/eject/ALL_5_COMPARE.wav` 试听）。
2. **背景音乐（BGM）**：默认内置锁拍重鼓 `trap_stomp`（也可换 `dark_bell` / `holiday` / `poptrap`），或由用户提供本地音乐/配音文件（`--bgm`），或纯拍立得机械声（`--no-bgm`）。
3. **背景主题与文案**：默认 `glass`（前景动态毛玻璃，片头可指定海报或第一张图；可选 `classic` / `noel` / `rouge`），确认每张卡的 `frontCaption`、第 1 张（或指定卡）`backMessage` 与邮戳 `backStamp`。

确认后生成 `<work>/photos.json` 并打包 3D 作品包（内置 528k 保点压缩、3D 轴心安全摆角防露白边、以及总时长 ≤ 600s 前置校验）：

```bash
python3 scripts/build_pack.py \
  --images-dir <work>/clean \
  --splats-dir <work>/raw_splats \
  --photos-json <work>/photos.json \
  --out-dir <work>/pack \
  --pack-name <album_name>
```

### Step 6：60fps 确定性导出与硬验收

导出成片（默认落到 `./polaroid-output/<album_name>/reel.mp4`，临时文件与成片同盘防 `EXDEV`；低配无独显本机检测到软件 WebGL 会自动放行并提示耗时较长）：

```bash
node scripts/export_video.mjs \
  --pack-dir <work>/pack \
  --out ./polaroid-output/<album_name>/reel.mp4 \
  --theme glass \
  --eject-sfx 03 \
  --bgm-preset trap_stomp
```

交付前**必须**运行硬验收脚本（检查 1080×1920、60fps、完整无损解码与音频零削波）：

```bash
python3 scripts/qa_reel.py ./polaroid-output/<album_name>/reel.mp4
```

验收返回 `"status": "PASS"` 后，向用户汇报成片绝对路径、时长、所选音效/BGM 与关键参数。

## 真实用例

- **输入**：用户提供 6 张《我的有罪之人》小红书截图（含黑边、水印、3 张横图），要求做成毛玻璃 3D 拍立得短视频，第 1 张背面加剧里台词，其余默认。
- **执行**：`env_doctor.py --check` → `clean_photos.py` 剥壳去角标 → 3 张横图上下扩图验脸 → `run_sharp.py` → 合并确认默认 `03` 音效 + `trap_stomp` + `glass` → `build_pack.py` → `export_video.mjs` → `qa_reel.py`。
- **输出**：`./polaroid-output/my-album/reel.mp4`（1080×1920，60fps，约 15–18s，音画双轨无报错，音频峰值 < -0.5 dBFS）。

## 停止条件

- 用户照片超过 10 张且尚未精简；
- 缺少必需本地依赖安装授权，或无 GPU 机器尚未选定 Colab / CPU 路线；
- `qa_reel.py` 任一硬指标未通过（须定位修复后重验，禁止交付未通过校验的成片）。
