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
