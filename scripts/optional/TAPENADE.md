# Shared StarDist CPU environment on Apple silicon

Tapenade StarDist3D uses the authors’ gastruloid model archive from Zenodo version 14748083. Jules Vanaret, Alice Gros, Valentin Dunsing, Agathe Rostan, Léo Guignard and Sham Leïlah Tlili released it under CC BY 4.0. StarDist and CSBDeep provide the external inference libraries. Subsequent predictions run in a separate local CPU process. [Data, weights and attribution](https://doi.org/10.5281/zenodo.14748083) · [Peer-reviewed Tapenade methods](https://doi.org/10.7554/eLife.107154.3)

Open either StarDist model in **Model Zoo**. Under **Local setup**, choose **Install StarDist setup** and review the download sizes, origins and model terms. The installer checks free space before you confirm **Download and install**. One environment serves both profiles, and each profile installs its own checkpoint. After setup, the model runs on local CPU with no network requirement. The app can also register an existing verified CPU environment and a publisher checkpoint ZIP.

## Manual installation

For this release, use the macOS arm64 CPython 3.12.13 standalone build dated 20260414, uv 0.11.7, and the pinned wheel hashes in this directory. To provision from a populated wheel cache, select an empty environment path, set `CPYTHON` to that interpreter, and run the following from the repository root.

```sh
uv venv --offline --python "$CPYTHON" "$TAPENADE_ENV"
uv pip install --offline --python "$TAPENADE_ENV/bin/python" --only-binary :all: \
  --require-hashes -r scripts/optional/tapenade-macos-arm64.txt
```

An operator who explicitly chooses to fetch missing wheels may omit the install command's `--offline`. This exact verified environment is shared by both **StarDist 3D · Tapenade** (**Analyze → 3D nuclei**) and **StarDist Versatile Fluorescence Nuclei** (**Analyze → 2D nuclei**): registering it once serves both models. Select the environment directory and then `stardist_tapenade_model.zip` (for 3D) or download/select `python_2D_versatile_fluo.zip` (for 2D) with the app's setup controls. Administrators may instead run `python -m loci_engine.tapenade_backend register-runtime "$TAPENADE_ENV"` and `python -m loci_engine.tapenade_backend install-model "$ARCHIVE"`, or `python -m loci_engine.stardist2d_backend register-runtime "$TAPENADE_ENV"` and `python -m loci_engine.stardist2d_backend install-model "$ARCHIVE"`, from a Loci engine installation using the same model store. The app verifies the interpreter, base libraries, environment contents and published model before use. It never takes a shell command from an image or study.

Choose a native ZYX region with 0.7 µm isotropic spacing. It must contain 16–64 Z planes, 32–512 pixels per spatial axis in XY and at most 6,500,000 voxels. The adapter uses global percentiles 1 and 99.8 on the selected region, linear scaling clipped to [0,1], and the published probability and NMS thresholds. Region selection changes normalization and boundary context. Preprocessing matches the atlas reference run. The model predicts candidate nuclear instance labels on the selected grid.
