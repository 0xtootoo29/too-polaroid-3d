# 使用 `google-colab-cli` 自动推跑 Apple SHARP（进阶极客模式）

借鉴 `ninehills/colab-unlimited-svg` 的无干扰批处理思路：如果你本机已经装好并授权了 `google-colab-cli`，Agent 可以直接把本地洗好的照片推送到你预建的 Colab GPU 会话跑完 `ml-sharp`，自动把 2.6 GB 权重缓存进你的 Google Drive，然后把 `.ply` 拉回本机渲染成片——全程不用切浏览器手动上传下载。

> 如果你不想折腾本地 CLI，直接打开 [colab/sharp_3d_colab.ipynb](../colab/sharp_3d_colab.ipynb) 在浏览器点 3 下即可。

## 前置条件

1. 本地已安装 `google-colab-cli`（如 `uv tool install google-colab-cli`）并完成 `colab --auth=oauth2 whoami` 登录。
2. 已人工预建一个 Colab GPU 会话（如 `t4` 或 `l4`）并挂载好 `/content/drive/MyDrive`（剩余空间 ≥ 4 GB）。
3. 已按 [google-colab-cli SSH 文档](https://github.com/googlecolab/google-colab-cli/blob/main/docs/06_ssh_access.md) 在 `~/.ssh/config` 配好隔离别名（例如）：

```sshconfig
Host *-isolated
  User root
  ProxyCommand colab --auth=oauth2 ssh-proxy %n
  ControlMaster no
  ControlPath none
```

## 执行步骤

### 1. 先做干跑预检（不发起 SSH）

```bash
bash scripts/colab_sharp.sh \
  --session <你的会话名> \
  --images-dir <work>/clean \
  --out-dir <work>/raw_splats \
  --dry-run
```

### 2. 单次隔离 SSH 批处理推跑并拉回 `.ply`

```bash
bash scripts/colab_sharp.sh \
  --session <你的会话名> \
  --images-dir <work>/clean \
  --out-dir <work>/raw_splats
```

脚本行为红线：
- 使用隔离 SSH（`ControlMaster=no`、`ControlPath=none`、`root@<session>-isolated`）单次批量执行，避免并发 SSH 触发 HTTP `429`。
- 首次执行后会自动把 `ml-sharp` 权重备份到 `/content/drive/MyDrive/too-polaroid-3d/models/`；Colab 会话 12–24 小时到期重建后，再次运行直接从 Drive 几秒恢复，不重复下载。
- 只做批处理推理，不拉起任何常驻 Web 服务、公网隧道或后台保活。

### 3. 接回本地打包与导出

拉回 `.ply` 后，直接校验导入并继续 Step 5/6：

```bash
python3 scripts/run_sharp.py \
  --images-dir <work>/clean \
  --out-dir <work>/raw_splats \
  --import-plys <work>/raw_splats
```
