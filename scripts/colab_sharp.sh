#!/usr/bin/env bash
# Optional batch Apple SHARP inference on a pre-existing Google Colab GPU session
# via google-colab-cli (inspired by ninehills/colab-unlimited-svg).
set -euo pipefail

SESSION=""
IMAGES_DIR=""
OUT_DIR=""
DRIVE_MODEL_DIR="/content/drive/MyDrive/too-polaroid-3d/models"
DRY_RUN=0

usage() {
  cat <<'EOF'
Usage: colab_sharp.sh --session <name> --images-dir <dir> --out-dir <dir> [--drive-model-dir <path>] [--dry-run]

Runs Apple ml-sharp on an existing Google Colab GPU session (with Google Drive weight caching)
and downloads the generated .ply files back to --out-dir for local 3D Polaroid rendering.
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --session) SESSION="${2:-}"; shift 2 ;;
    --images-dir) IMAGES_DIR="${2:-}"; shift 2 ;;
    --out-dir) OUT_DIR="${2:-}"; shift 2 ;;
    --drive-model-dir) DRIVE_MODEL_DIR="${2:-}"; shift 2 ;;
    --dry-run) DRY_RUN=1; shift ;;
    -h|--help) usage; exit 0 ;;
    *) echo "Unknown arg: $1" >&2; usage; exit 1 ;;
  esac
done

if [[ -z "${SESSION}" || -z "${IMAGES_DIR}" || -z "${OUT_DIR}" ]]; then
  usage >&2
  exit 1
fi
if [[ ! -d "${IMAGES_DIR}" ]]; then
  echo "Images dir not found: ${IMAGES_DIR}" >&2
  exit 1
fi

REMOTE_WORK="/content/too_polaroid_job"
LOCAL_ZIP="$(mktemp -t too_polaroid_imgs.XXXXXX).zip"
REMOTE_OUT_ZIP="/content/too_polaroid_plys.zip"
trap 'rm -f "${LOCAL_ZIP}"' EXIT

if [[ "${DRY_RUN}" -eq 1 ]]; then
  echo "[dry-run] session=${SESSION}"
  echo "[dry-run] images_dir=${IMAGES_DIR}"
  echo "[dry-run] out_dir=${OUT_DIR}"
  echo "[dry-run] drive_model_dir=${DRIVE_MODEL_DIR}"
  echo "[dry-run] checks: colab --auth=oauth2 sessions | isolated SSH batch | Drive weight cache -> ${REMOTE_WORK}"
  exit 0
fi

if ! command -v colab >/dev/null 2>&1; then
  echo "google-colab-cli ('colab') not found. Install via: uv tool install google-colab-cli" >&2
  echo "Or use the zero-CLI browser notebook: colab/sharp_3d_colab.ipynb" >&2
  exit 1
fi

mkdir -p "${OUT_DIR}"
(cd "${IMAGES_DIR}" && zip -q -r "${LOCAL_ZIP}" . -i '*.jpg' '*.jpeg' '*.png' '*.webp')

SSH_OPTS=(-o ControlMaster=no -o ControlPath=none -o StrictHostKeyChecking=no -o BatchMode=yes)
HOST="root@${SESSION}-isolated"

echo "[colab_sharp] Uploading cleaned photos to ${SESSION}..."
scp "${SSH_OPTS[@]}" "${LOCAL_ZIP}" "${HOST}:/content/too_polaroid_imgs.zip"

echo "[colab_sharp] Running single-batch ml-sharp inference with Google Drive weight cache..."
ssh "${SSH_OPTS[@]}" "${HOST}" bash -s -- "${DRIVE_MODEL_DIR}" "${REMOTE_WORK}" "${REMOTE_OUT_ZIP}" <<'REMOTE_EOF'
set -euo pipefail
DRIVE_MODEL_DIR="$1"
REMOTE_WORK="$2"
REMOTE_OUT_ZIP="$3"

rm -rf "${REMOTE_WORK}" "${REMOTE_OUT_ZIP}"
mkdir -p "${REMOTE_WORK}/in" "${REMOTE_WORK}/out" /content/sharp_cache
unzip -q -o /content/too_polaroid_imgs.zip -d "${REMOTE_WORK}/in"

if ! command -v sharp >/dev/null 2>&1; then
  pip install -q git+https://github.com/apple/ml-sharp.git
fi

export TORCH_HOME="/content/sharp_cache"
export HF_HOME="/content/sharp_cache"

if [[ -d "${DRIVE_MODEL_DIR}" ]] && [[ -n "$(ls -A "${DRIVE_MODEL_DIR}" 2>/dev/null || true)" ]]; then
  echo "[remote] Restoring cached ml-sharp weights from Google Drive..."
  cp -rn "${DRIVE_MODEL_DIR}/." /content/sharp_cache/ || true
fi

sharp predict -i "${REMOTE_WORK}/in" -o "${REMOTE_WORK}/out"

if [[ -d "/content/drive/MyDrive" ]]; then
  mkdir -p "${DRIVE_MODEL_DIR}"
  cp -rn /content/sharp_cache/. "${DRIVE_MODEL_DIR}/" || true
fi

(cd "${REMOTE_WORK}/out" && zip -q -r "${REMOTE_OUT_ZIP}" *.ply)
echo "[remote] Packed $(ls "${REMOTE_WORK}/out"/*.ply | wc -l) PLY files."
REMOTE_EOF

echo "[colab_sharp] Downloading spatial PLY bundle -> ${OUT_DIR}..."
scp "${SSH_OPTS[@]}" "${HOST}:${REMOTE_OUT_ZIP}" "${OUT_DIR}/colab_plys.zip"
unzip -q -o "${OUT_DIR}/colab_plys.zip" -d "${OUT_DIR}"
rm -f "${OUT_DIR}/colab_plys.zip"
echo "[colab_sharp] Done: $(ls "${OUT_DIR}"/*.ply | wc -l) PLY files ready in ${OUT_DIR}"
