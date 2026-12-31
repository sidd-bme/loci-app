#!/usr/bin/env bash
set -euo pipefail

script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
project_root="$(cd "$script_dir/.." && pwd)"
engine_root="$project_root/engine"

cd "$engine_root"

profile="${LOCI_ENGINE_PROFILE-full}"
if [[ "$profile" != "full" && "$profile" != "core" ]]; then
  echo "LOCI_ENGINE_PROFILE must be full or core" >&2
  exit 2
fi

if command -v node >/dev/null 2>&1; then
  node "$script_dir/mac-storage-preflight.mjs" \
    --workflow build-engine \
    --profile "$profile" \
    --target "$engine_root" \
    --temp "${TMPDIR:-/tmp}"
else
  preflight_mode="$(printf '%s' "${LOCI_DISK_PREFLIGHT-}" | tr '[:upper:]' '[:lower:]')"
  case "$preflight_mode" in
    off|0|false)
      ;;
    enforce|1|true)
      echo "ERROR: node is required to run LOCI_DISK_PREFLIGHT=enforce before build-engine.sh." >&2
      exit 1
      ;;
    *)
      if [[ "$(uname -s)" == "Darwin" && "${CI-}" == "" && "${GITHUB_ACTIONS-}" == "" ]]; then
        echo "WARNING: Skipping macOS free-space preflight because node is not available in PATH." >&2
      fi
      ;;
  esac
fi

qa_root="$(mktemp -d "${TMPDIR:-/tmp}/loci-frozen-qa.XXXXXX")"
trap 'rm -rf -- "$qa_root"' EXIT

# Keep the developer verification tools available after a local bundle build.
case "$profile" in
  full)
    uv sync --python 3.12 --frozen --extra dev --extra bundle --extra cellpose --extra onnx --extra livecell --extra cytometry
    uv_run=(uv run --frozen --extra dev --extra bundle --extra cellpose --extra onnx --extra livecell --extra cytometry)
    profile_args=(
      --collect-all bioimage_cpp --copy-metadata bioimage-cpp
      --copy-metadata cellpose --copy-metadata segment-anything
      --copy-metadata torchvision --copy-metadata torch
    )
    ;;
  core)
    # PyInstaller can collect distribution metadata even for excluded modules.
    # Keep the developer environment intact and freeze an isolated core instead.
    export UV_PROJECT_ENVIRONMENT="$qa_root/venv"
    uv sync --python 3.12 --frozen --extra dev --extra bundle --extra onnx
    uv_run=(uv run --frozen --no-sync)
    profile_args=(
      --exclude-module torch --exclude-module torchgen --exclude-module functorch
      --exclude-module torchvision --exclude-module cellpose
      --exclude-module segment_anything --exclude-module bioimage_cpp
      --exclude-module fastremap --exclude-module fill_voids
      --exclude-module sympy --exclude-module mpmath
      --exclude-module natsort --exclude-module tqdm
    )
    ;;
  *)
    echo "LOCI_ENGINE_PROFILE must be full or core" >&2
    exit 2
    ;;
esac
"${uv_run[@]}" python -c 'import sys; assert sys.version_info[:2] == (3, 12), sys.version'
"${uv_run[@]}" python -c 'import cv2, SimpleITK, mcp, numcodecs, onnx, onnxruntime, openslide, roifile, yaml, zarr'
onnxruntime_root="$("${uv_run[@]}" python -c 'from importlib.util import find_spec; spec = find_spec("onnxruntime"); assert spec and spec.submodule_search_locations; print(next(iter(spec.submodule_search_locations)))')"
# Generate outside the source tree. Freeze the matching pure-Python wheel and
# reviewed dependency index, never platform wheels, credentials or a live venv.
uv build --offline --wheel --out-dir "$qa_root/compute-engine"
"${uv_run[@]}" python "$script_dir/embed_compute_catalog.py" \
  --wheel "$qa_root"/compute-engine/loci_engine-*.whl \
  --output "$qa_root/_loci_compute_catalog.py"
# imagecodecs discovers codec extension modules lazily at decode time. PyInstaller's
# static import analysis otherwise keeps only _shared, which makes compressed TIFFs
# fail in the packaged app (for example, LZW requires imagecodecs._imcd).
# ONNX and ONNX Runtime are statically imported by the bounded model-package
# path. Their normal PyInstaller analysis (plus the contributed ONNX Runtime
# binary hook) keeps the runtime modules and provider libraries. Avoid
# `--collect-all` here: it treats thousands of upstream backend conformance
# fixtures and unrelated conversion tools as runtime data, bloating the signed
# macOS bundle without supporting Loci inference.
"${uv_run[@]}" python -m PyInstaller \
  --noconfirm \
  --clean \
  --onedir \
  --name loci-engine \
  --paths "$engine_root/src" \
  --paths "$qa_root" --hidden-import _loci_compute_catalog \
  --distpath "$engine_root/dist" \
  --workpath "$engine_root/build/pyinstaller" \
  --specpath "$engine_root/build/pyinstaller" \
  --additional-hooks-dir "$script_dir/pyinstaller_hooks" \
  "${profile_args[@]}" \
  --collect-all imagecodecs \
  --collect-all SimpleITK \
  --collect-all openslide \
  --collect-all openslide_bin \
  --add-data "$engine_root/src/loci_engine/model_guide.json:loci_engine" \
  --add-data "$engine_root/src/loci_engine/workbench_guide.json:loci_engine" \
  --add-data "$engine_root/src/loci_engine/puma-conversion-receipt.json:loci_engine" \
  --add-data "$engine_root/src/loci_engine/spotiflow-macos-arm64.txt:loci_engine" \
  --add-data "$engine_root/src/loci_engine/stardist-macos-arm64.txt:loci_engine" \
  --add-data "$engine_root/src/loci_engine/plantseg-macos-arm64.txt:loci_engine" \
  --add-data "$engine_root/src/loci_engine/plantseg_decoder_worker.py:loci_engine" \
  --collect-all zarr \
  --collect-all numcodecs \
  --hidden-import onnx \
  --hidden-import onnxruntime \
  --add-data "$onnxruntime_root/LICENSE:onnxruntime" \
  --add-data "$onnxruntime_root/ThirdPartyNotices.txt:onnxruntime" \
  --collect-all yaml \
  --collect-all roifile \
  --copy-metadata flowio --copy-metadata flowutils \
  --copy-metadata scipy \
  --copy-metadata scikit-image \
  --copy-metadata h5py \
  --copy-metadata SimpleITK \
  --copy-metadata openslide-python \
  --copy-metadata openslide-bin \
  --copy-metadata zarr \
  --copy-metadata numcodecs \
  --copy-metadata roifile \
  --copy-metadata onnx \
  --copy-metadata onnxruntime \
  --copy-metadata PyYAML \
  --copy-metadata mcp \
  --exclude-module PIL.ImageMath --exclude-module PIL._imagingmath \
  --exclude-module matplotlib \
  --exclude-module pandas \
  --exclude-module tkinter \
  "$engine_root/loci_engine_entry.py"

# Finder can create metadata files anywhere it browses, including inside the
# virtual environment that PyInstaller collects. They are not runtime inputs and
# must never become part of the frozen worker or the signed application bundle.
find "$engine_root/dist/loci-engine" -type f -name .DS_Store -delete

ims_fixture="$qa_root/modern-overview.ims"
"${uv_run[@]}" python "$script_dir/create-ims-qa-fixture.py" "$ims_fixture"
"${uv_run[@]}" python "$script_dir/verify_frozen_engine_bundle.py" \
  --bundle "$engine_root/dist/loci-engine" \
  --profile "$profile" \
  --lock "$engine_root/uv.lock" \
  --platform darwin \
  --arch arm64
"${uv_run[@]}" python "$script_dir/qa-frozen-engine.py" \
  --profile "$profile" \
  "$engine_root/dist/loci-engine/loci-engine" \
  "$ims_fixture"
"${uv_run[@]}" python "$script_dir/qa/verify_training_worker.py" \
  --profile "$profile" "$engine_root/dist/loci-engine/loci-engine"

# QA may cause Finder to revisit an open build directory. Sanitize once more at
# the handoff boundary; the desktop packager performs the same check on its copy.
find "$engine_root/dist/loci-engine" -type f -name .DS_Store -delete
