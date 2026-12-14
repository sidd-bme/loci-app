# Measuring the packaged workbench

How long does a researcher wait to open an image, zoom in or find a tool?
This small macOS benchmark uses a fresh application profile and the
[credited InstanSeg fluorescence crop](../desktop/src/renderer/model-zoo/examples/instanseg-fluorescence/credit.json)
shipped in the source tree. It opens the two-channel 256 × 256 TIFF through
**Open images**. The file picker returns the example automatically. The
benchmark uses no model weights, network downloads or personal studies.

## Run the same test on two builds

Use Node 24, the locked desktop dependencies and two packaged development apps.
Run from the same source checkout for both. Each output directory must be new
and its parent must exist. Add `--concurrent` to record competing jobs.

```sh
node --test scripts/performance/workbench.test.mjs
node scripts/performance/workbench.mjs /path/to/first/Loci.app ./first-run
node scripts/performance/workbench.mjs /path/to/second/Loci.app ./second-run
```

Each `workbench.json` records the application identity, executable, archive and
worker hashes, fixture and harness hashes, hardware, display size and raw times.
The harness verifies the active source fingerprint. The zoomed frame must
change, and **Fit** must recover the original camera and all rendered RGBA
bytes. These checks concern display reproducibility within a run. Use separate
numerical tests for scientific measurements.

## First observations on 12 December 2026

Development build 98 ran on an Apple M1 with 8 GiB RAM, macOS 26.6.2,
Node 24.15.0 and Playwright 1.62.1. The image window used 1280 × 800 CSS
pixels at 2× display scale. Other work was running. The first two actions
have one sample each. The repeated actions have five additional samples each.

| Action and observed endpoint | First use | Median of repeats |
| --- | ---: | ---: |
| Launch to an enabled **Open images** button | 1,520 ms | — |
| Open the example to a prepared source view | 1,383 ms | — |
| Press `=` to increase the camera scale | 33.9 ms | 26.1 ms |
| Press ⌘K and insert `scratch` to find **Wound closure** | 49.9 ms | 33.4 ms |

Host timings include Playwright and two animation-frame callbacks after
the observed state. Hashing before launch can warm filesystem caches.
These timings do not measure physical display latency, sustained frame
rates, large-volume performance or memory use.

The first pilot read the live canvas directly several times and found a
different fit image after zoom. Removing the intermediate read restored
the exact hash. The benchmark now copies each frame at native display size
to a disposable canvas before reading it. The first and final fitted images
matched across all 1,480 × 1,268 pixels with this method.

For a performance decision, repeat with both apps in the foreground in
turn, stop competing workloads and alternate the run order. Compare the
recorded display geometry, source bytes and software identities first.

## Volume sampling and two displays

Run the worker benchmarks from a source checkout with the engine environment
and Node 24. Both Python scripts create synthetic, local OME-Zarr v2 stores in
a temporary directory and remove them on exit. The pyramid check uses macOS
or Linux and records peak resident memory for the whole Python process.

```sh
PYTHONPATH=engine/src engine/.venv/bin/python scripts/performance/volume_bricks.py
PYTHONPATH=engine/src engine/.venv/bin/python scripts/performance/volume_pyramid.py
node scripts/performance/volume-transport.mjs
```

For the packaged check, connect exactly two extended displays. Each work area
must fit the 1024 × 720 controls and, after swapping displays, two 720 × 480
image windows with an eight-point gap in at least one direction. These sizes
use device-independent pixels. Close any test helper that forces all windows
onto the same screen.
Set `LOCI_PACKAGED_APP` to the absolute path of the signed macOS app and
`LOCI_QA_OUTPUT_ROOT` to an existing evidence directory. Run
`node desktop/tests/volume-displays.qa.mjs`. For build 99 add `--baseline`.
That version uses the original Detach command and moves the window through
Electron. The candidate uses the visible controls. Each run uses a fresh
profile and the same generated, calibrated 320 × 320 × 256 uint16 TIFF.

### Why cache a single slab?

[Moore et al., 2023](https://doi.org/10.1007/s00418-023-02209-1) describe
individually compressed multidimensional chunks and multiresolution access.
[BigDataViewer](https://doi.org/10.1038/nmeth.3392) provides a precedent for
[block caching during interactive viewing](https://isg.nist.gov/BII_2015/webPages/pages/2015_BII_program/PDFs/Day_2/Posters/Abstract_Pietzsch_Tobias.pdf).
In this reader, successive planes often revisit the same chunks. Loci keeps
up to 256 chunks from one Z slab during a verified volume read. A chunk is
retained only when it fits in the plane budget after reserving the complete
uncached read. The absolute cap is 8 MiB. A cache hit still checks the file
identity. A changed inventory fails the transaction. Each new transaction
starts empty.

### What the measurements cover

On the development M1 with 8 GiB RAM the 50 MiB synthetic OME-Zarr benchmark
used 8 × 80 × 80 chunks in Z, Y, X order, a 160 × 160 × 128 display grid in
X, Y, Z order and a 32 MiB budget. Five alternating pairs followed one warm-up
pair. The median worker time covered verified reads, display defaults,
hashing and base64 encoding with an already open store. Other work was running.

| Path | Chunk decodes | Median | Estimated aggregate bytes |
| --- | ---: | ---: | ---: |
| Ordinary plane reader | 2,048 | 607.53 ms | 28,945,216 |
| Reuse across sampled planes | 512 | 245.98 ms | 30,583,616 |

Both paths matched the independent grid for every voxel. A separate synthetic
pyramid contained a complete 1 GiB native level and two coarser XY levels.
The 128 and 160 overview targets read only levels 2 and 1 respectively.
A 96 × 80 × 64 full-resolution focus required 36 distinct level-zero chunks.
The check reconstructs the expected bytes, level offsets and physical spacing
directly from the fixture coordinates. Its highly compressible pattern limits
what can be inferred about other datasets.

In the packaged TIFF check, the first detached viewer reached a verified
160 × 160 × 128 grid in both builds. By the end of a 2.5-second idle
observation, build 99 had returned that grid five times and the development
build had returned it once. A second viewer loaded independently. Reversing the displays and
tiling the same viewers in columns and rows preserved their different render
modes, target pin and request counts. The harness checks returned byte digests
against an independent TIFF read. It does not measure physical display latency.

The separate transport experiment uses the same 6,553,600 voxel bytes and
reduced metadata. Across ten alternating samples per encoding after warm-up,
median Python-to-Node time was 36.19 ms with JSON and base64 and 9.88 ms with a
length-prefixed header and raw bytes. This includes both hashes, pipe transfer
and Node decoding. The production protocol remains unchanged. Electron IPC,
end-to-end memory, cancellation and GPU rendering need separate measurements.

## PlantSeg on fixed test crops

**Coverage was three of six stacks.** Loci predicted boundaries on all six.
The unchanged Multicut decoder declined N511, N593 and N441 because its
exterior-background check failed. Those crops have no instance scores. The
other three crops contain truncated labels. All 39 visible reference IDs
touch a crop face. The measurements describe a difficult local crop task.
They cannot establish whole-ovule accuracy, generalisation to other labs
or human editing time.

| Stack | Reference IDs | Predicted IDs | Matches | Missed | Extra | Object F1 | Mean face distance (µm) | Ignored voxels | Disagreeing voxels |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| N522 | 21 | 22 | 17 | 4 | 5 | 0.791 | 0.0716 | 1,256 | 11,978 |
| N294 | 7 | 6 | 6 | 1 | 0 | 0.923 | 0.1588 | 0 | 1,368 |
| N435 | 11 | 19 | 10 | 1 | 9 | 0.667 | 0.0913 | 1,274 | 6,920 |

### Inputs and sampling

[Wolny et al., eLife, 2020](https://doi.org/10.7554/eLife.57613) describe
curated confocal Arabidopsis ovule labels and a 39 training, 2 validation,
7 test split. We used all six remaining stacks from the [ds2 test node](https://osf.io/8jz7e/)
after excluding N590, already used in the [model guide](MODEL_LIBRARY.md).
Stack identities were distinct from the supplied training and validation
lists. Different stacks do not establish independently sampled donor plants.
No images, masks or weights are redistributed here.

We fixed the crop rule before scoring. Use the floor-centred 64 × 112 × 112
ZYX region from `raw`, then discard eight voxels per face to score 48 × 96 × 96
native voxels. The working spacing of 0.235 × 0.150 × 0.150 µm follows the paper
and the [Figure 3 downsampling data](https://cdn.elifesciences.org/articles/57613/elife-57613-fig3-data1-v2.zip).
This is a derived calibration. Do not interpret the HDF5 unit grid as a
measurement. Use the [ds1x weights](https://zenodo.org/records/7772553)
and the registered Loci decoder unchanged. The CPU run used Torch 2.13.0,
two threads, python-elf 0.9.3, bioimage-cpp 0.10.0 and scikit-image 0.26.0.
No failed crops were shifted or replaced.

### Scoring and replay

Exclude `-1` from `label_with_ignore`. Zero is background. Include every
positive ID with valid voxels, including fragments on crop faces. Maximise
the number of one-to-one matches with IoU ≥ 0.50, using total IoU to break
ties. Object F1 equals twice the matches divided by the sum of reference
and prediction counts. Disagreements count all valid voxels outside shared
background and matched-ID intersections. Editing time and human corrections
were not measured.

Following the [Metrics Reloaded recommendations](https://pmc.ncbi.nlm.nih.gov/articles/PMC11182665/),
we report a separate boundary measure. For each internal six-neighbour label
transition with two valid voxels, take its physical face centre and area.
Pool nearest-face-centre distances in both directions, weighted by physical
face area. This digital-grid measure includes cell-to-cell and background
interfaces, excludes outside crop faces and does not require a matched
instance. It differs from the interpolated surfaces used by
[Nikolov et al.](https://www.jmir.org/2021/7/e26151/). A short distance can
coexist with oversegmentation. N435 illustrates this with nine extra IDs.

Use a local test file, the original checkpoint and an already configured
decoder. Run from the repository root with the engine environment active.
The [offline runner](../scripts/qa/plantseg_test_stacks.py) checks filenames
and SHA-256 before opening the HDF5 file. It writes a new JSON receipt per
stack. Use a separate output filename for each of the six listed inputs.
No automatic downloads occur.

```sh
PYTHONPATH=engine/src python scripts/qa/plantseg_test_stacks.py \
  --stack /path/to/N_522_final_crop_ds2.h5 \
  --weights /path/to/ds1x.pytorch --output /path/to/N522.json
```

## Larger-than-memory navigation and result lookup

Use the same local multiscale OME-Zarr store, its verified Loci manifest SHA-256, the same display and the same test driver for both runs. Use a separate, absent output directory per run. This macOS journey requires a store with an initial reduced level and a native 1:1 view that can pan horizontally.

```sh
LOCI_PACKAGED_APP="/path/to/Loci.app" \
LOCI_QA_SOURCE_COMMIT="<full clean revision of that app>" \
LOCI_QA_ZARR="/path/to/image.ome.zarr" \
LOCI_QA_ZARR_SHA256="<64-character content manifest digest>" \
LOCI_QA_OUTPUT_ROOT="/path/to/new/output" \
node desktop/tests/large-store-navigation.qa.mjs
```

The [driver](../desktop/tests/large-store-navigation.qa.mjs) records separate first-draw and settled times, distinct decoded images drawn again, process-tree RSS and profile bytes. It checks the canvas on three return pans, a return to Fit and a second 1:1 view. The picker response is simulated. First draw can reuse cached pixels while finer detail is loading. Settled time includes input handling, the level transition and confirmation frames. Neither is a measurement of physical display latency. Summed RSS can include shared pages more than once. A fresh profile does not flush the operating system's file cache.

To exercise [catalog search](../engine/tests/benchmark_result_search.py) independently of the renderer, run this command with the engine environment active at the repository root.

```sh
PYTHONPATH=engine/src python -B engine/tests/benchmark_result_search.py
```

The benchmark creates a disposable study with four synthetic fields. It saves ten records through Loci and replicates 9,990 more with distinct IDs and recomputed revision hashes. Replicas share stored artifacts. It removes the generated source files before seeking through the records, cancels a scan, rejects an incorrect relink and verifies the original measurements and labels after an exact relink and cold reopen. A sparse query can still scan the full catalog. Each search response is capped at 50 records and 96 KiB. Other workbench tools still use the study-wide navigation summary. These timings do not represent opening 10,000 independent acquisitions.

For a packaged search and recovery run, use [prepare-result-history.py](../scripts/qa/prepare-result-history.py) with `--count 1000` in a new test folder. Give [the journey](../scripts/qa/packaged-result-history-journey.mjs) the absolute `LOCI_QA_HISTORY_FIXTURE` path to its `fixture.json`, an existing output root, and the same app and commit variables. Set `LOCI_QA_SKIP_SETUP=1` to start in the workbench. Set `LOCI_QA_DISPOSABLE=1` only on a fresh generated fixture. That additional step clears the working list, restores one revision and checks Undo. It leaves the test study with the results cleared.
