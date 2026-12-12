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
