# too-polaroid-3d

> **把 3–10 张普通照片，一键做成 60fps 3D 空间拍立得吐纸短视频（含真实拍立得机械音效、锁拍卡点 BGM、动态毛玻璃背景与免费 Google Colab 算力支持）。**

不用懂剪辑、不用自己找无水印高清竖图、也不一定要顶配显卡——直接把手机里刚截的小红书/抖音/相册照片交给你的 AI Agent，几分钟自动出片发小红书/抖音。

## 核心亮点

- **脏图直接丢进来（附赠清洗 + 去水印）**：自动剥掉手机截屏的上下黑边、状态栏、评论区 UI，无损裁掉常见边角水印；遇到 3:2 / 16:9 横图不会硬切人脸，自动上下延展补全 3:4 竖框。
- **真实 3D 空间视差 + 物理扇形堆叠**：基于 Apple SHARP 单图 3D Gaussian Splatting，支持 3–10 张照片依次吐纸、背面展示寄语、翻正后触发两层不倒翁 3D 晃动，旧照在画框内逐层扇形大展开，不漏白边、不裁头。
- **全硬件覆盖（没好显卡也能免费跑）**：
  - Apple Silicon Mac（M1–M4）：本机 MPS 加速直跑；
  - Windows / Linux + NVIDIA 独显：本机 CUDA 加速直跑；
  - **Intel Mac / 无独显轻薄本**：自带免费一键 [Google Colab Notebook](https://colab.research.google.com/github/0xtootoo29/too-polaroid-3d/blob/main/colab/sharp_3d_colab.ipynb)（点开即用你自己的免费 T4 GPU + 自动把 2.6 GB 权重存到你的 Google Drive 防重下），1 分钟拿 `.ply.zip` 导回本机直接渲染！
- **5 款真机拍立得音效 + 4 首锁拍 BGM 自选**：全套 Freesound CC0 真机吐纸实录（默认温润 Spirit 600，附 5 连听样音自由挑）+ 尼康快门 + 清脆翻卡咔哒；内置 4 首毫秒级锁拍 BGM，也支持随时上传你自己的歌或导出纯机械 ASMR 版。

## 一键安装（给你的 AI Agent 装上）

支持 Claude Code、Codex、Antigravity 等支持 Agent Skills 的客户端：

```bash
# 方式 1：通过 skills CLI 一键安装
npx -y skills add 0xtootoo29/too-polaroid-3d

# 方式 2：本地克隆直接放入你的 skills 目录
git clone https://github.com/0xtootoo29/too-polaroid-3d.git ~/.agents/skills/too-polaroid-3d
```

装好后，直接在对话框里发给 Agent：
> 「用 `too-polaroid-3d` 把这 6 张照片做成 3D 拍立得短视频，第 1 张背面写“我们一辈子心动吧”，毛玻璃背景。」

更详细的零基础图文步骤请看配套教程：**[TUTORIAL.md](./TUTORIAL.md)**。

## 装完后文件落在哪里？（清爽不污染）

很多工具一装就会把几 GB 依赖塞进你的配置目录，`too-polaroid-3d` 采用**三层解耦**：

1. **Skill 本体（仅 ~7 MB）**：留在你的 skills 目录，随时可更新重装，不产生垃圾文件。
2. **模型与渲染缓存（持久复用）**：首次运行自动装到 `~/.cache/too-polaroid-3d/`（Windows 在 `%LOCALAPPDATA%\too-polaroid-3d\`），更新 Skill 不用重下 2.6 GB 模型。
3. **成片输出**：落在你当前工作目录的 `./polaroid-output/<相册名>/reel.mp4`。

## 文档导航

- 小白 5 分钟上手 & Agent 可照做的完整教程：[TUTORIAL.md](./TUTORIAL.md)
- 给 AI Agent 读的执行协议：[SKILL.md](./SKILL.md)
- 免费 T4 空间照片生成器：[![Open In Colab](https://colab.research.google.com/assets/colab-badge.svg)](https://colab.research.google.com/github/0xtootoo29/too-polaroid-3d/blob/main/colab/sharp_3d_colab.ipynb)（本地源码：[colab/sharp_3d_colab.ipynb](./colab/sharp_3d_colab.ipynb)）
- 跨硬件装机与排障：[references/install-matrix.md](./references/install-matrix.md)

## 协议与免责提示

- 本仓库代码、脚本与内置原创 BGM 采用 MIT License（见 [LICENSE](./LICENSE)）。
- 空间照片模型 **Apple `ml-sharp`** 预训练权重由用户在本地或自己的 Colab 运行时按需下载，遵守 Apple 模型非商用研究许可，**请勿将 `ml-sharp` 权重封装为对外收费的商业 API**。
