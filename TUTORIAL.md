# too-polaroid-3d 从零出片教程（小白 5 分钟看懂 · Agent 也能照做）

这份教程既写给第一次折腾的新手看，也写成 **AI Agent 可以一步步照着执行的标准操作流**。

---

## 第 0 步：挑 3–10 张照片

- **最佳张数**：**5–8 张**节奏最舒服（最少 3 张，最多 10 张；超过 10 张会视觉疲劳、画面堆叠太满）。
- **不用提前修图**：手机截的小红书/抖音/Instagram 带黑边、带角落水印的图可以直接丢进去，横图也会自动处理。
- 建议在**仓库外部**新建一个独立工作目录（例如 `mkdir my-reel && cd my-reel`），把挑好的照片放进 `./my-photos/`，避免把私人照片误放入 Skill 仓库。

---

## 第 1 步：一键体检环境并安装引擎（只需做一次）

打开终端（或把这一步直接交给 Agent 执行）：

```bash
# 1. 只读体检：自动识别你的电脑是 Apple Silicon / N卡 / Intel Mac
python3 <SKILL_DIR>/scripts/env_doctor.py --check

# 2. 初始化 3D 渲染引擎与轻量 Python 依赖（numpy/Pillow/plyfile/scipy）到缓存目录
#    （不污染 Skill 目录；后续 clean_photos.py 和 build_pack.py 会自动复用该缓存 venv）
#    Windows PowerShell 把 python3 换成 python 即可
python3 <SKILL_DIR>/scripts/env_doctor.py --install-engine
```

根据你的硬件选一条空间照片路线：
- **你是 M1–M4 Mac 或带 NVIDIA 独显电脑**：再运行一次 `python3 <SKILL_DIR>/scripts/env_doctor.py --install-sharp`，后面全程本机离线跑完。
- **你是 Intel Mac 或无独显轻薄本**：**不用装 `ml-sharp`**，跳到第 3 步用免费 Google Colab 1 分钟生成 `.ply.zip`。

---

## 第 2 步：自动洗脏图、去角标水印、处理横图

```bash
python3 <SKILL_DIR>/scripts/clean_photos.py \
  --input-dir ./my-photos \
  --out-dir ./work/clean
```

脚本会自动剥离黑边/App 界面并裁掉底部边角水印，同时生成 `./work/clean/clean_report.json`：
- 如果 `needsVerticalOutpaint` 为空：直接进入第 3 步！
- 如果里面列出了横图：
  - **用支持生图的 AI Agent（推荐）**：让 Agent 把这几张横图**上下纵向外扩成 3:4**（保住中间原人物不切脸）并亲自看图核对五官；
  - **不想用任何生图工具（纯离线免费）**：直接加一个参数重跑，自动做电影感柔焦上下补边：
    ```bash
    python3 <SKILL_DIR>/scripts/clean_photos.py \
      --input-dir ./my-photos \
      --out-dir ./work/clean \
      --fallback-blur-pad
    ```

---

## 第 3 步：生成 3D 空间照片（本机 GPU 或免费 Colab 二选一）

### 路线 A：本机 GPU（Apple Silicon / NVIDIA）

```bash
python3 <SKILL_DIR>/scripts/run_sharp.py \
  --images-dir ./work/clean \
  --out-dir ./work/raw_splats
```

### 路线 B：无独显 / Intel Mac（免费 Google Colab 1 分钟搞定）

1. 直接点开一键直达链接进入免费 Colab：[Open `sharp_3d_colab.ipynb` in Google Colab](https://colab.research.google.com/github/0xtootoo29/too-polaroid-3d/blob/main/colab/sharp_3d_colab.ipynb)（或手动上传仓库里的 [colab/sharp_3d_colab.ipynb](./colab/sharp_3d_colab.ipynb)）。
2. 菜单栏点 `代码执行程序` → `更改运行时类型` → 选 **T4 GPU**。
3. 依次点运行 3 个单元格：挂载 Google Drive（存一次 2.6 GB 权重以后秒开）→ 上传 `./work/clean/` 里的 JPG → 自动下载 `polaroid_plys.zip`。
4. 回到本机，一行命令导入并校验：
   ```bash
   python3 <SKILL_DIR>/scripts/run_sharp.py \
     --images-dir ./work/clean \
     --out-dir ./work/raw_splats \
     --import-plys ~/Downloads/polaroid_plys.zip
   ```

> 极客加餐：如果你装了 `google-colab-cli`，还可以参考 [references/colab-cli.md](./references/colab-cli.md) 用 `scripts/colab_sharp.sh` 全自动推图拉回，不用切浏览器。

---

## 第 4 步：写配文、挑音效和 BGM，打包 3D 作品

在 `./work/photos.json` 写上每张照片的拍立得正面短文案（6–14 字最有电影感）和第 1 张背面寄语（其他张留空 `""` 就是原版黑背）：

```json
[
  {
    "id": "P01",
    "filename": "01_photo.jpg",
    "frontCaption": "2026.11 和你约会",
    "backMessage": "我们一辈子心动吧。",
    "backStamp": "NOV · 2026",
    "backHold": "auto"
  },
  {
    "id": "P02",
    "filename": "02_photo.jpg",
    "frontCaption": "2026.10 上班第一天",
    "backMessage": "",
    "backHold": "skip"
  }
]
```

打包 3D 作品（自动压缩点云并标定防露白边安全摆角）：

```bash
python3 <SKILL_DIR>/scripts/build_pack.py \
  --images-dir ./work/clean \
  --splats-dir ./work/raw_splats \
  --photos-json ./work/photos.json \
  --out-dir ./work/pack \
  --pack-name my-album
```

想换拍立得吐纸声音？先打开 `<SKILL_DIR>/assets/sfx/eject/ALL_5_COMPARE.wav` 听一遍 5 连试听，记住喜欢的编号 `01`–`05`（默认 `03`）。

---

## 第 5 步：一键导出 60fps 成片并硬验收

```bash
# 默认：动态毛玻璃 + 03 Spirit 600 吐纸声 + trap_stomp 锁拍重鼓
node <SKILL_DIR>/scripts/export_video.mjs \
  --pack-dir ./work/pack \
  --out ./polaroid-output/my-album/reel.mp4 \
  --theme glass \
  --eject-sfx 03 \
  --bgm-preset trap_stomp

# 想换自己的歌？把 --bgm-preset 换成 --bgm /path/to/your-song.mp3
# 想要纯拍立得机械声？把 --bgm-preset 换成 --no-bgm
```

最后跑一行硬验收（检查 1080×1920、60fps、全片零坏帧、零破音）：

```bash
python3 <SKILL_DIR>/scripts/qa_reel.py ./polaroid-output/my-album/reel.mp4
```

看到 `"status": "PASS"`，直接去 `./polaroid-output/my-album/reel.mp4` 拿成片发小红书/抖音！
