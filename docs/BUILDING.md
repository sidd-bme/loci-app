# Building Loci

## Build identity and verification

The [published downloads](RELEASE_STATUS.md) include Apple silicon previews, a Windows Store link and earlier standalone downloads. The Mac apps are ad-hoc signed and unnotarized. The standalone Windows installer is unsigned. A build from the current source can include features beyond those downloads.

Record the source
commit/tree, working-tree changes, Node/Python versions, lockfile identities,
selected extras, platform, architecture and signing mode for each build.

Use `npm run package:mac:local` from `desktop/`. It uses the existing Forge API,
configuration, signing hooks and resource checks. Its candidate directory is
`.loci/builds/staging/` inside the repository. It refuses occupied staging and a
concurrent packaging lock. Serialize builds that share `engine/dist` and desktop
output directories, and preserve bundles that are in use.

For the exact app tested, record SHA-256 hashes of `Contents/MacOS/Loci`,
`Contents/Resources/app.asar` and `Contents/Resources/loci-engine/loci-engine`,
signature and frozen-bundle verification results, packaged journey receipts,
fixture identities, and failed or skipped gates. App names, timestamps and
version numbers alone do not establish source identity.

Run supported `desktop/tests/*.qa.mjs` journeys with `LOCI_PACKAGED_APP` pointing
at that exact app and `LOCI_QA_OUTPUT_ROOT` at an output directory. Select journeys
for the changed behavior and inspect their fixture requirements. Complete heavy
signature scans before timing UI interactions. A successful build does not
establish a passing workflow or authorize release. Keep logs, images and bundles
out of source Git; include portable identities, results and limitations in the
review or release evidence.

The combined source and five core packaged journeys can be run sequentially:

```bash
node scripts/run-core-regressions.mjs --mode=source
node scripts/run-core-regressions.mjs --mode=packaged --app=/absolute/path/to/Loci.app
```

For the exploration, folder-browser and provisional review-package workflows,
run `desktop/tests/exploration-groups.qa.mjs`,
`desktop/tests/folder-browser-workflow.qa.mjs` and
`desktop/tests/review-package-workflow.qa.mjs` against that same app. The latter
journeys require an explicitly created evidence directory on the internal home
volume, because their synthetic study publication uses atomic directory rename.
Keep all heavy source/build checks sequential with native UI timing checks.

## Development

The desktop shell and analysis worker are separate processes.

On macOS, use uv-managed Python for engine tests. Some framework Python
launchers are group-writable or cannot isolate the offline worker environment.
Run `export UV_MANAGED_PYTHON=true` before creating the test environment to
match CI. Keep the permissions on the system interpreter unchanged.

```bash
cd engine
uv sync --frozen --extra dev
uv run --frozen --extra dev pytest

# Add the locked ONNX inspection and inference runtime when needed.
uv sync --frozen --extra dev --extra onnx

# Add the exact optional Cellpose development runtime when needed.
uv sync --frozen --extra dev --extra cellpose

cd ../desktop
npm ci
npm start
```

These minimal development profiles can remove other optional extras from a shared
virtual environment. For the full Apple silicon macOS worker, run
`uv sync --python 3.12 --frozen --extra dev --extra bundle --extra cellpose --extra onnx --extra livecell`
from `engine/`. Windows uses the separate profile in [build-engine.ps1](../scripts/build-engine.ps1).
For each platform, retain the same extras on subsequent `uv run` commands. Coordinate environment
changes with the other editor. On the shared 8 GB Mac, set `VITEST_MAX_WORKERS=1`
for desktop checks and keep heavy suites and packaged QA sequential.

Node 24 and Python 3.11-3.13 are supported development baselines. The checked-in
`engine/.python-version` pins reproducible engine and bundle work to Python 3.12. Source
images are opened through the native picker and are never copied into the
repository.

## Modular development build

The default build still includes the full worker. To test an Apple silicon core app and an optional local Torch worker, use a clean checkout, Node 24 and the normal Mac build prerequisites. Use a fresh private scratch directory on a local filesystem that supports Unix modes and symbolic links. The two worker builds share one output directory. Run them sequentially. Keep any existing staged app safe before starting.

```bash
set -e
scratch="$(mktemp -d)"
LOCI_ENGINE_PROFILE=full ./scripts/build-engine.sh
mv engine/dist/loci-engine "$scratch/loci-engine"
node desktop/scripts/pack-runtime.mjs --worker "$scratch/loci-engine" --output "$scratch/distribution"
LOCI_ENGINE_PROFILE=core ./scripts/build-engine.sh
(cd desktop && LOCI_RUNTIME_CATALOG_DIR="$scratch/distribution" npm run package:mac:local)
app="$PWD/.loci/builds/staging/Loci-darwin-arm64/Loci.app"
codesign --verify --strict --deep "$app"
desktop/scripts/setup-mac/test.sh
desktop/scripts/setup-mac/build.sh --app "$app" --output "$scratch/installer"
```

The local Mac setup app targets arm64 on macOS 13 and newer. It checks the included app, its signature and the chosen destination. It refuses to replace a different installation. Its default is the user's Applications folder. The standalone core app supports the same skippable first-run flow. Test the native installer in a new account or with an empty private destination. Keep the generated `local-torch.locipack` beside the installer for offline selection. Do not modify the signed app. For Windows, the PowerShell worker builder accepts the same `LOCI_ENGINE_PROFILE` selection. Build separate Windows artifacts on Windows.

The packer compresses bounded frames with a manifest of paths, lengths, modes, link targets and SHA-256 digests. It creates a one-use Ed25519 development key in memory and places a trust root and signed catalog beside the pack. Only the root and catalog enter the app. Never copy them from a user-selected archive. They pin a particular catalog, platform, architecture, worker protocol and build. The default catalog has no network URL. The optional `--url` must point to the exact pack on HTTPS. This development flow has no production key service, automatic pack updates or publishing step. Apple distribution signing, notices, licensing, notarization and release approval are separate requirements.

Loci verifies an installed tree and probes its inventory before selecting the executable at startup. Installation stages a complete worker alongside core, checks the archive and expanded files, and saves the selection only after the probe. No running job changes workers. Reuse of a complete verified cache supports repair. Cancelled transfers restart from the beginning. Expiry blocks fresh installs and repairs. Old, pinned or unrecognized trees are never automatically deleted to free space. A CLI invocation describes the executable it actually launches. An independently installed command can report different modules from the desktop.

For matched worker checks, run the [comparison driver](../scripts/qa/compare_worker_profiles.py) from the Python 3.12 bundle environment. Use only trusted local build outputs. The driver compares compiled application code, a synthetic two-channel OME-TIFF, raw measurements, pixel labels and first-tile RGB. Its size projection uses a replacement worker. Measure both signed bundles separately for actual installed sizes. Health and first-tile timing use separate processes. These timings do not measure interactive latency.

The [packaged setup journey](../desktop/tests/modular-setup.qa.mjs) uses an isolated output directory and a matching local pack. On Mac, name the secondary iPad display. See the script for the Windows display requirements and environment variables. The test simulates native pickers, blocks network requests and verifies skip and setup independently.

On both platforms, the test moves the optional executable out of a disposable profile while Loci is closed. It checks fallback to core, cancels a repair, retries from cache and verifies the replacement after restart. It then disables and removes that worker, clears the cache and reopens the imported model. The original damaged folder must survive these actions. Other packaged journeys use disposable profiles with `LOCI_QA_SKIP_SETUP=1` to begin at the launcher. This option never persists a choice.

### Cell training and guided Compute

**Runtime privacy.** Loci sets `ORT_DISABLE_TELEMETRY=1` before loading ONNX Runtime and also calls its event opt-out API. The environment setting prevents the native 1DS uploader from starting on supported builds. Windows event tracing follows the operating system's diagnostic policy. If embedding Loci in a Python process which already uses ONNX Runtime, set the variable before starting Python. An existing native runtime may already have initialized. See [ONNX Runtime privacy](https://github.com/microsoft/onnxruntime/blob/main/docs/Privacy.md#disabling-telemetry).

Both builders run the [supervised entry check](../scripts/qa/verify_training_worker.py). In the full profile the frozen executable optimizes a generated 64 × 64 example. The verifier reads the committed optimizer and network back, checks nonzero moments and compares all selected tensors. The core profile must report the missing optional runtime through the worker contract and publish no model or checkpoint. This check catches a frozen launcher rejecting the training child command even when the source path succeeds.

On macOS the app also carries a reviewed local wheel and a pinned dependency catalog for the [Linux worker setup](TRAIN_AND_ADAPT.md#prepare-a-linux-worker). The build uses the locked engine environment and a local wheel build. Preparing a remote environment and downloading the optional worker are separate, explicit user actions.

For the following desktop journeys, set `LOCI_PACKAGED_APP` to a clean Mac bundle, `LOCI_QA_SOURCE_COMMIT` to its full source revision, `LOCI_QA_SECONDARY_DISPLAY` to the test display name and `LOCI_QA_OUTPUT_ROOT` to a new private directory on each run. Use the Node secondary display loader. Retain the screenshots as private evidence when the application displays unpublished work.

- [Train and adapt](../desktop/tests/train-and-adapt.qa.mjs) requires `LOCI_QA_RUNTIME_PACK` for the matching full worker, `LOCI_QA_FIELDS_COPY` for a disposable study with three training fields and one validation field with machine labels, and `LOCI_QA_CANDIDATES_COPY` for a separate disposable one-plane study with two existing whole-field predictions, including a compact model. Set `LOCI_QA_DISPOSABLE=1` **only for those copies**. The test installs the pack in an isolated user profile, freezes another set, runs training and parent adaptation, saves a new prediction and checks exact revisions after reopening. It exercises review controls and gives no human validation to any model.
- **Adaptation from the original checkpoint.** Use the same runtime pack and a fresh disposable four-field copy for this separate journey. Supply `LOCI_QA_ADAPT_ORIGINAL` as the absolute path to an authorized April 2025 Cellpose-SAM original. The driver copies it into the test profile, checks the profile location and verifies the file in Loci. Omit `LOCI_QA_CANDIDATES_COPY` in this mode. The check fits the readout, compares against the original with the same decoder, inspects native detail, saves one private result and verifies it after a cold reopen. Keep the profile, example images, weights and screenshots private. No download occurs.
- [Guided setup](../desktop/tests/compute-setup.qa.mjs) requires an authorized SSH alias in `LOCI_SETUP_QA_ALIAS` and PBS Pro queue in `LOCI_SETUP_QA_QUEUE`. Use `LOCI_SETUP_QA_DOWNLOAD=cpu` for an explicit network test of pause, resume and local cleanup. To use an existing bundle set `LOCI_SETUP_QA_BUNDLE` and `LOCI_SETUP_QA_SHA256` instead. The driver inspects the host and checks setup grant recovery without installing the worker or submitting a job.

```sh
node --import ./scripts/qa/secondary-display-loader.mjs desktop/tests/train-and-adapt.qa.mjs
# Use a fresh output root and set the required host options before this separate test.
node --import ./scripts/qa/secondary-display-loader.mjs desktop/tests/compute-setup.qa.mjs
```

## Proportionate verification

During a repair, run the affected test files and lint checks first. Run the
applicable full suites once the integrated change is ready; repeat them when a
later change or failure invalidates that evidence. Documentation-only changes
need content, link and diff checks. A change to scientific state, permissions,
persistence or exports still needs its numerical/integration checks and affected
packaged journey. Renderer, worker, native-picker and actual agent-host checks
exercise different boundaries and are not interchangeable.

The source regression runner defaults to both desktop and engine checks. For an
explicitly scoped iteration, select one with
`node scripts/run-core-regressions.mjs --mode=source --checks=desktop-checks`
or `--checks=engine-checks`. A successful subset is recorded as partial, with
omitted checks listed as not run; it is not full regression qualification.
The runner defaults to one Vitest worker, preserves an explicit
`VITEST_MAX_WORKERS` override, and records the effective value and command times.
Pytest reports its slowest checks to guide targeted optimization. Use those
measurements before removing tests or introducing shared fixtures or caches.
The runner reuses the prepared Python environment with `uv run --frozen
--no-sync`; it never installs dependencies or removes optional runtime extras.
Provision the intended locked environment separately before running checks.

## Local macOS package

Build and smoke-test the isolated worker, then bundle the Apple-silicon app.
The current profile freezes the locked core runtime, ONNX runtime, and exact
Cellpose 4.2.1.1 runtime but never bundles or downloads the `cpsam` or
`cpsam_v2` checkpoint:

```bash
./scripts/build-engine.sh
cd desktop
npm run package:mac:local
```

### Local macOS free-space preflight

Before heavy writes, `./scripts/build-engine.sh`, `npm run package:mac:local`
(`desktop/scripts/package-local.mjs`), `node scripts/run-core-regressions.mjs --mode=packaged`
and the standalone Model Zoo QA download helper run the shared
[mac-storage-preflight.mjs](../scripts/mac-storage-preflight.mjs) check.
It inspects immediately available space via `statfs` (without relying on
speculative purgeable reclamation), resolves symlinks and missing directories
to the nearest existing ancestor, and groups paths sharing a filesystem device
so target and temporary peak demand are summed on the same volume rather than
double-counted. It never deletes files, changes retention, or uses the network.

Default expected additional peak budgets:

- `build-engine`: `full` 12 GiB target / 2 GiB temp; `core` 4 GiB target / 4 GiB temp
- `package-local`: 6 GiB target / 3 GiB temp
- `core-regressions-packaged`: 4 GiB target / 2 GiB temp
- `model-zoo-qa` checks the test profile’s drive before each download. A fresh runtime budgets 5 GiB there and 2 GiB for temporary files. A checkpoint alone budgets 2 GiB and 1 GiB respectively. The app also checks model-specific requirements during setup.

Default capacity-aware thresholds on projected free space (`available - expectedPeak`):

- Large volumes (`>= 500 GiB`): 50 GiB reserve floor, warn below 100 GiB
- Medium volumes (`100–500 GiB`): 20 GiB reserve / 40 GiB warn for target (15 GiB / 30 GiB for separate temp)
- Smaller volumes (`< 100 GiB`): 15% reserve capped at 10 GiB / 30% warn capped at 20 GiB for target (10% capped at 8 GiB / 25% capped at 16 GiB for separate temp)

Controls:

- `LOCI_DISK_PREFLIGHT`: `warn` (default on local non-CI macOS — reports shortfalls without blocking), `enforce` / `1` / `true` (opt-in hard stop before writes, also fails closed when free space cannot be verified), or `off` / `0` / `false` (skip). Skipped automatically on non-macOS and when `CI` or `GITHUB_ACTIONS` is set, unless explicitly opted in.
- `LOCI_DISK_RESERVE_GIB` / `LOCI_DISK_WARN_GIB`: optional non-negative GiB overrides for target volume thresholds (`warn` must be `>= reserve` when both are set).

If a run is blocked or warns, free space manually (for example old build outputs,
caches, or unused worktrees) or redirect `TMPDIR` / `--output-root` to a volume
with more headroom.

If `node` is not installed when running `./scripts/build-engine.sh`, the
preflight warns and continues unless `LOCI_DISK_PREFLIGHT=enforce` is set, in
which case it fails closed.

### Frozen worker checks

`build-engine.sh` resolves the checked-in lock with Python 3.12, verifies the
required imports, and creates a temporary synthetic modern-IMS fixture. The
frozen checks cover the real `--cli discover` path, health, LZW TIFF, modern IMS
overview, both Cellpose profile imports and isolated missing-checkpoint
behavior, classical segmentation, required native-library presence, exact
locked distribution metadata and notices, and clean EOF shutdown before
packaging can begin.

The output under `.loci/builds/staging/` has a fail-closed ad-hoc signature
for local integrity and packaged-app QA. Verify it with:

```bash
codesign --verify --deep --strict --verbose=2 \
  ../.loci/builds/staging/Loci-darwin-arm64/Loci.app
```

The packaged runtime exposes two independently provisioned profiles. Download or import the
original official `cpsam` artifact through **Cellpose-SAM · Website compatible**
for the website-compatible default, or download/import the genuine official `cpsam_v2`
artifact through **Cellpose-SAM v2** for the separate updated, unvalidated
profile. The original default is a compatibility choice, not an accuracy
recommendation. Each
profile verifies its own exact size and SHA-256 identity and rejects the other
checkpoint. The explicit native download control uses pinned upstream artifacts
and the same atomic importer. Building the application never retrieves either artifact.

Every `package` and `make` command resolves `engine/dist/loci-engine` by
default, verifies that the platform worker executable exists (and is executable
on macOS/Linux), copies it into the bundle, and verifies the copied worker
before signing. Packaging stops with an actionable error if any of those checks
fails; macOS packaging also rejects a worker that lacks the requested binary
architecture. `LOCI_ENGINE_RESOURCE=/absolute/path/to/alternate-worker-directory` may
be used for an intentional alternate worker build; packaging stages it under
the canonical `Resources/loci-engine` name expected by the desktop runtime.

The unsuffixed `package`, `make`, `package:mac`, and `make:mac` commands are not
public-release shortcuts on macOS: they fail closed while Developer ID signing
and notarization are unavailable. Direct Windows packaging also fails closed
unless the explicit `:windows:local` lifecycle or
`LOCI_WINDOWS_PACKAGE_MODE=unsigned-local` is selected. Use only the explicit
local commands for the qualification artifacts described here.

The local signature uses repository-owned, per-process entitlements. Loci has
no camera, microphone, Bluetooth, location, USB, or printing entitlement; the
main and Chromium helper processes receive only the JIT permission required by
V8, the standard plugin helper receives its two executable-memory permissions,
and other binaries—including the Python worker—receive an empty entitlement
profile. The packaging hook also removes Electron's inherited device-use text
and arbitrary-network-load exception from the final `Info.plist` before it is
signed.

Inspect those guarantees after packaging with:

```bash
APP=../.loci/builds/staging/Loci-darwin-arm64/Loci.app
plutil -p "$APP/Contents/Info.plist"
codesign -d --entitlements :- "$APP" 2>/dev/null
codesign -d --entitlements :- \
  "$APP/Contents/Resources/loci-engine/loci-engine" 2>/dev/null
```

This is not a distributable trust signature: it has no Apple Developer team,
trusted timestamp, notarization ticket, or Gatekeeper assurance on another
Mac. Public distribution requires a separate release configuration with an
Apple Developer ID, hardened runtime, secure timestamping, notarization,
stapling, installer QA, and an explicit product licence.

The packaged app contains Loci's Apache-2.0 `LICENSE` and `NOTICE`, the
third-party notice summary, and Electron and Chromium licence texts under
`Contents/Resources/notices/`. Before any public binary release, run the
deterministic [release supply-chain workflow](RELEASE_EVIDENCE.md#generate-the-sboms-and-licence-archive)
against the final app. It generates strict CycloneDX 1.6 SBOMs and the
manifest-bound licence archive for the exact packaged runtime. The notice
summary is not a substitute for those artifacts, and mechanical evidence is
not a substitute for human licence review.

## Local Windows x64 qualification package

Use a Windows x64 host with PowerShell, Node 24, and `uv` 0.11.7 or a compatible
version. The builder resolves the checked-in lock with CPython 3.12, rejects a
non-x64 interpreter, freezes the same runtime as macOS, and runs the same
structural, CLI, and synthetic-fixture worker checks:

```powershell
./scripts/build-engine.ps1
Set-Location desktop
npm ci
npm run make:windows:local
```

The explicit local command creates an unpacked app under
`desktop/out/local-unsigned/Loci-win32-x64/`, a Squirrel.Windows Setup executable,
full NuGet package, and `RELEASES` file under
`desktop/out/local-unsigned/make/squirrel.windows/x64/`, and a portable archive under
`desktop/out/local-unsigned/make/zip/win32/x64/`. [Squirrel.Windows](https://www.electronforge.io/config/makers/squirrel.windows)
is the maintained Electron Forge installer route and does not require
administrator installation. The
portable ZIP is a qualification and troubleshooting companion, not a separate
update protocol.

The packager checks that both the source and copied worker are AMD64 PE files.
The unpacked Windows app carries the same seven top-level notice files under
`resources/notices/` as the macOS app. Its frozen worker also retains the exact
locked distribution metadata and licence payloads for SimpleITK, OpenSlide
Python and binaries, Zarr, numcodecs, MCP, ONNX, ONNX Runtime, PyYAML, and
`roifile==2026.2.10`, plus the required native libraries. Cellpose code is
present, but both official checkpoints remain separately provisioned and are
never retrieved by the build.

These Windows artifacts are unsigned. The workflow creates test builds and
does not publish a GitHub Release. For direct distribution, the owner chose an
unsigned installer. Test installation, upgrade, uninstall and the application
journeys on the exact release candidate. Publish the SHA-256, evidence, rollback
instructions and **unsigned publisher** notice beside the download. Windows may
warn or block installation. A checksum verifies the file against the published
digest and cannot establish publisher trust. Keep Windows protections enabled.

A future [certified Microsoft Store MSIX](https://learn.microsoft.com/en-us/windows/apps/package-and-deploy/code-signing-options)
can receive Microsoft's signature after publisher registration and certification.
That signature does not cover a separate GitHub Setup EXE. A qualifying open
source project can also apply to the [SignPath Foundation](https://signpath.org/terms)
for free signing of its release builds.

OpenSlide 4.0.1.2 and its Python binding are LGPL-2.1. Their exact wheel licence
files are included, but [OpenSlide's official Windows guidance](https://openslide.org/docs/windows/)
also requires a binary distributor to provide corresponding source for OpenSlide and applicable
dependencies. The [4.0.1.2 release](https://github.com/openslide/openslide-bin/releases/tag/v4.0.1.2)
provides `openslide-bin-4.0.1.2.tar.gz` with its `bintool` build program,
Windows cross file and dependency source trees. Match its SHA-256 to the
`openslide-bin` source distribution in `engine/uv.lock`, and the bundled
OpenSlide DLL to the locked `win_amd64` wheel. Include that source archive in
the release assets and verify the shared library can be replaced. The source
archive identity is also recorded in [the notices](../THIRD_PARTY_NOTICES.md).

The Windows CI jobs run native TIFF, IMS and NTFS publication tests, freeze the
worker, and exercise its Job Object resource limits. The installer journey
checks the installed desktop and worker against the staged binaries, opens a
calibrated CC0 phase image, samples the painted image, reviews the segmentation,
and independently checks the exported labels and object measurements. It then
reopens the study in a fresh profile and uninstalls the tested copy. The
installer, ZIP and test receipts are retained as Actions artifacts for seven days.

To run the same journey on a physical PC, build the package as above. In a
non-elevated PowerShell 7 session, run the following from `desktop`, using a new
directory on a local drive outside the checkout. Setup uses the current Windows
account. The driver checks for an existing installation and conflicting shortcuts
before running. Fixtures, study, export and reports go in the chosen directory.

```powershell
$run = Join-Path $env:LOCALAPPDATA "Loci-QA\run-01"
./tests/windows-installed-journey.ps1 -QualificationRoot $run -RunCoreRegressions
```

The report records the display adapter and driver, Electron graphics status and
the compute devices visible to the installed Cellpose runtime. The standard
Windows package contains PyTorch `2.13.0+cpu`. Electron can use the graphics
driver for viewing images. The installed checks use classical connected
components, a synthetic ONNX model on the CPU and, with `-RunCoreRegressions`,
all five Workbench journeys. Check the [optional NVIDIA runtime](MODEL_LIBRARY.md#nvidia-setup-on-windows-x64)
separately on a compatible PC. Record the device used by the model.

For an offline SSH check, run `node tests/windows-compute-alias.qa.mjs` from
`desktop` with `LOCI_PACKAGED_APP` set to the unpacked or installed version
directory, `LOCI_QA_OUTPUT_ROOT` to an absent local folder and
`LOCI_QA_SOURCE_COMMIT` to the exact 40-character revision. It uses Windows
OpenSSH and a disposable configuration. It checks the fingerprint in Settings
and imports the alias again with the key revoked. It never connects or submits
work. A site-specific scheduler test still needs an authorized target.

Use a fixed local NTFS drive on Windows for the study and output folders.
Test full-resolution conversion, reviewed results, scientific data bundles,
statistics figures, DynaCell output and µSAM handoff with new destinations.
Keep the source files and verify the published data after reopening. Windows
publication checks directory identity and rejects junctions and existing outputs.

## Verification

```bash
cd engine && uv run ruff check . && uv run pytest
cd ../desktop && npm audit && npm run check
```

For the core, agent and compute packaged QA scripts, `LOCI_QA_BACKGROUND=1`
makes the owned test window non-focusable and hides it after launch. Use it when
other desktop input interferes with automated fields. The real packaged renderer, native IPC,
UI assertions and screenshots remain in use; the receipt records this mode.
This does not replace a researcher walkthrough.

Always test the packaged artifact as well as development mode. In particular,
verify worker startup, file pickers, export permissions, Retina rendering,
minimum window size, fullscreen restore, and offline behavior.

With explicitly authorized fixtures:

```bash
cd desktop
LOCI_QA_IMAGE=/absolute/path/to/image.tif npm run qa:packaged:mac
LOCI_QA_FOLDER=/absolute/path/to/image-folder npm run qa:folder-import:mac
```

Run the real-fixture 3D entry journey from the repository root against a selected
macOS package. Supply the independently recorded file SHA-256 or OME-Zarr
manifest fingerprint and the native XYZ dimensions. The journey uses trusted
clicks and substitutes only the native file picker. It records whether a 2D
tile loaded, the time to four rendered panes, process-tree RSS, screenshots,
and native focus extent and payload size. Use `--route both` to compare direct
entry with ordinary image import followed by **3D volume**, or `--cases` for a
JSON array of fixtures. Optional `--center` values are zero-based native XYZ
indices. Use `--span wide` for a 256 × 256 × 64 focus or `--span 64` for the
64-voxel setting. Screenshot signal checks exercise the display. Numerical
voxel fidelity requires separate comparison with the source.

For large multiscale OME-Zarr images, `--expect-preview` exercises the temporary
volume and XY controls and records time to first preview separately from time to
the verified workspace. Set `--min-focus-width` for a known tissue-filled crop
to check its framing and save the native XY and maximum-intensity views.
`--repeat-open N` measures subsequent File-menu opens in the same study and
processes. It waits for a newly mounted verified volume after each selection.
For a diagnostic run, set `LOCI_QA_VOLUME_TIMING=1` to write request handling,
JSON encoding and stdout transfer times to the worker's local stderr for import,
display defaults and volume reads. Records contain the operation and timings
only. Collect ordinary benchmark samples with the variable unset.

Add `--navigate` (or `"navigate": true` per fixture with `--cases`) to
exercise sustained orbit, pan and native XY slice changes in the four-pane
focus view. Select a center with visible structure over several adjacent Z
slices. The report records renderer animation-frame intervals during input,
pixel changes, 2D request counts, and return to the same source, native
focus, XY backing pixels and slice settings after induced WebGL context loss.
Animation-frame intervals describe renderer scheduling. They do not measure
presentation rate.

```bash
node desktop/tests/volume-entry.qa.mjs --app "$APP" --out "$QA_OUTPUT" \
  --source "$IMAGE" --sha256 "$IMAGE_SHA256" --dimensions "$IMAGE_XYZ" --route both
```

Run the detached Display inspector packaged journey against a signed Apple-silicon candidate with the pinned public CC0 kidney stack (`83f9df040b58d0d4ee175730e3087216bb313cb4d450c59ac5d612525c6c9564`). The script verifies `codesign`, clean build identity, isolated profiles, main-canvas mount/usability during detachment into `Loci — Display`, displayed Z `12 / 16` (source index 11), channel opacity and visibility edits, distinct main-frame pixels, narrow/wide layout bounds, docking via `Dock Display` and native close with focus return, independent `study.sqlite3` `source_view` verification, cold study reopen, and unchanged raw source files:

```bash
node desktop/tests/detached-display-inspector.qa.mjs \
  --app "$APP" --out "$QA_OUTPUT" \
  --source "$PUBLIC_KIDNEY_OME_TIFF" \
  --source-commit "$(git rev-parse HEAD)"
```

Optionally pass `--secondary-source /abs/path/second.ome.tif --secondary-sha256 <64-hex-sha>` (for example, the pinned public CellSeg3D `source.ome.tif`) to also exercise source-switch isolation and verify the kidney's persisted `source_view` remains untouched. The journey tests ordinary single-source 2D `Display` detachment; the raw 3D docked instrument and physical display hot-unplug remain outside its scope.

The journey checks the docked workbench at 1280 × 800 and 1440 × 900 when the display can accommodate them. Its report records the actual window dimensions. Pass `--input drag` to check that a panel opens where it was released, including at screen edges. Add `--drag-image --drag-agent` to cover the viewer and Agent workspace.

The detached Preprocess journey uses the same kidney stack. It checks the source, plane, crop and calibrated geometry, then compares the preview from each order of two subtraction steps with a separate NumPy calculation. Set `LOCI_QA_PYTHON` to the verification environment with NumPy, tifffile and Pillow.

```bash
LOCI_PACKAGED_APP="$APP" LOCI_QA_BIO_IMAGE="$PUBLIC_KIDNEY_OME_TIFF" \
  LOCI_QA_SOURCE_COMMIT="$(git rev-parse HEAD)" LOCI_QA_OUTPUT_ROOT="$QA_OUTPUT" \
  LOCI_QA_BIO_IMAGE_SHA256=83f9df040b58d0d4ee175730e3087216bb313cb4d450c59ac5d612525c6c9564 \
  node desktop/tests/imaging-tools.qa.mjs --detached-preprocess
```

An optional Cellpose packaged journey can provision one official checkpoint
through the real UI and assert both profile provenance and a locked expected
count. Replace the illustrative fixture, checkpoint, and count with authorized
QA values:

```bash
LOCI_QA_IMAGE=/absolute/path/to/authorized-fixture.png \
LOCI_QA_CELLPOSE_CHECKPOINT=/absolute/path/to/official-cpsam \
LOCI_QA_EXPECTED_PROFILE=cellpose-sam \
LOCI_QA_EXPECTED_COUNT=1234 \
npm run qa:packaged:mac
```

The expected count is fixture- and profile-specific; it is a regression
assertion, not biological ground truth. Cellpose packaged QA currently allows
up to 420 seconds for an analysis, but observed cold MPS runs can vary widely
and have sometimes exceeded that limit. Treat a passing run as functional
evidence, not resolution of the performance limit.

The perinuclear regression creates an explicit synthetic two-channel source and
uses visible packaged controls for segmentation, raw-signal rings, QC, simulated
review, native export and a fresh-profile cold reopen. Its independent reader
checks raw integer sums, geometric masks and saved/exported values:

```bash
LOCI_PACKAGED_APP=/absolute/path/to/Loci.app \
LOCI_QA_OUTPUT_ROOT=/absolute/path/to/ignored-evidence \
node desktop/tests/perinuclear-workflow.qa.mjs
```

Run from the repository root. The default candidate pins identify development
build 6; a later candidate requires `LOCI_QA_CANDIDATE_IDENTITY` pointing to a JSON
file with `source_commit`, `executable_sha256`, `asar_sha256` and `worker_sha256`.
This is automated synthetic software QA, including a simulated GUI review gate,
and does not supply human scientific approval or biological qualification.

## Check a public instrument study

Use a fresh output folder outside Git. Supply local, unmodified public files
in one folder under these exact names. The test checks every SHA-256 before
opening the app. Obtain the files separately under their upstream terms.

| File | Source |
| --- | --- |
| `spectra.tsv` | [Tromsø DNA, spectral blocks](https://raw.githubusercontent.com/lukaseamus/kelps-vs-urchins/d6d416b2fc38e1a334ba4bcbda2c9b490413915e/Microbes/DNA/Archive/NanodropOne_AZY2331910/Troms%C3%B8%20DNA.tsv) |
| `summary.tsv` | [Matching concentration report](https://raw.githubusercontent.com/lukaseamus/kelps-vs-urchins/d6d416b2fc38e1a334ba4bcbda2c9b490413915e/Microbes/DNA/Archive/NanodropOne_AZY2331910/Concentration.tsv) |
| `condensed.csv` | [Minute-only concentration report](https://raw.githubusercontent.com/lukaseamus/kelps-vs-urchins/d6d416b2fc38e1a334ba4bcbda2c9b490413915e/Microbes/DNA/Concentration.csv) |
| `example.tsv` | [nanodRop reference export](https://raw.githubusercontent.com/beabock/nanodRop/d50885831edf949e23e605ef304f84b242d26362/inst/extdata/nanodrop_example.tsv) |

Use the [BBBC039](https://bbbc.broadinstitute.org/BBBC039) field
`IXMtest_A18_s1_w1BFDF1C94-9C1F-4F5F-BBC1-05196333B1BF.tif` as
`FIELD`. It is an unrelated specimen used to check the transition to
an image workspace. No sample association is inferred.

```sh
LOCI_PACKAGED_APP="$APP" LOCI_QA_SOURCE_COMMIT="$APP_COMMIT" \
LOCI_QA_SPECTRA="$EXPORTS" LOCI_QA_AGENT_FIELD="$FIELD" \
LOCI_QA_OUTPUT_ROOT="$RUN" LOCI_QA_SKIP_SETUP=1 \
node desktop/tests/instrument.qa.mjs
```

The walkthrough exercises the summary, a long single export, a rejected
ambiguous pair, an exact 21-reading pair, table and plot selection, zoom,
study recovery, changed-file rejection and relink on disposable copies.
It checks both the original and a deliberately altered comparison, confirms
that replay leaves the newer selection intact and cross-checks the ZIP with
the packaged CLI. The application runs locally. Only the file pickers are
substituted. Inspect the saved window captures and `receipt.json`.

For an independent numerical check, read the raw TSVs without using Loci.
At 260 nm, spectrum lines 95 and 372 hold 0.052 and 0.050. On the first
reading the exported 280 nm absorbance is 0.019, giving 0.052 / 0.019.
The reported A260/A280 is 2.673. Keep both values. A visible value in the
instrument report can differ from a ratio of already rounded readings.

## Check a public plate study

Place the following unmodified Allotropy examples in `PLATES`. The harness
checks each file digest and works on disposable copies. These examples
exercise reader compatibility. Sample origin and assay performance are
unverified.

| File | Public example |
| --- | --- |
| `kinetic.txt` | [Gen5 kinetic absorbance](https://raw.githubusercontent.com/Benchling-Open-Source/allotropy/c33d5d0fb92c5198e80baa14877bb47245a7b679/tests/parsers/agilent_gen5/testdata/absorbance/Kinetic_Analysis_Mean_Slope_and_Standard_Curve_tab.txt) |
| `absorbance.csv` | [Kaleido 450 nm](https://raw.githubusercontent.com/Benchling-Open-Source/allotropy/c33d5d0fb92c5198e80baa14877bb47245a7b679/tests/parsers/revvity_kaleido/testdata/absorbance/absorbance_endpoint_single_plate_example_01.csv) |
| `fluorescence.csv` | [EnSight 485/535 nm](https://raw.githubusercontent.com/Benchling-Open-Source/allotropy/c33d5d0fb92c5198e80baa14877bb47245a7b679/tests/parsers/revvity_kaleido/testdata/fluorescence/fluorescence_endpoint_single_plate_example_01.csv) |

Use a new output directory outside the checkout. Run from the project root.

```sh
LOCI_PACKAGED_APP="$APP" LOCI_QA_SOURCE_COMMIT="$APP_COMMIT" \
LOCI_QA_PLATES="$PLATES" LOCI_QA_OUTPUT_ROOT="$RUN" LOCI_QA_SKIP_SETUP=1 \
node desktop/tests/plate-reader.qa.mjs
python3 scripts/qa/plate_readback.py "$RUN"
python3 -m scripts.qa.well_group_readback "$RUN" --differences
python3 -m scripts.qa.plate_snapshot_readback "$RUN"
```

Check B3 and A3 at 150 seconds against line 50, columns 17 and 5.
The printed values are 0.144 and 0.135. There are 13 recorded rounds
at 150-second intervals. The protocol specifies 61 at 30-second intervals.
Check H12 against line 14, column 13 on the 96-well endpoint and P24
against line 26, column 25 on the 384-well endpoint. The latter has
a reversed dimension declaration.

The independent reader uses the original delimited values and the ZIPs
from both desktop and CLI. It checks every measurement, source locator,
plate SVG and the 384 displayed well colours. The moved kinetic source
advances the saved revision. Check reproduction of the original archive
against its receipt and the new export against the new revision.

The group check recreates every summary from the printed values using
decimal arithmetic. It checks A3, B3 and C3 alongside A3 and B3 alone,
then A4 and B4 as a second group. At 150 s the first three values are
0.135, 0.144 and 0.143. Leaving C3 out moves the mean from 0.140666…
to 0.1395. The second group mean is 0.14. Subtracting it gives 1/1500
for all wells and −0.0005 for the kept set. Check both directions, including
the sign change at the 384-well endpoint. These are test selections without
a biological interpretation. Reopen the saved views and earlier archives.
Check that the source values, all 45 summary rows and 30 difference rows
match independent calculations. Desktop and CLI archives must match.

## Check interval measurements

Use the same `PLATES` directory and a fresh `RUN` for the Gen5 file.

```sh
LOCI_PACKAGED_APP="$APP" LOCI_QA_SOURCE_COMMIT="$APP_COMMIT" \
LOCI_QA_PLATES="$PLATES" LOCI_QA_OUTPUT_ROOT="$RUN" LOCI_QA_SKIP_SETUP=1 \
node desktop/tests/plate-interval.qa.mjs
python3 -B -m scripts.qa.plate_interval_readback "$RUN"
```

The [interval journey](USING_LOCI.md#measure-a-plate-interval) checks
that zooming beyond the measured rounds leaves the interval fixed.
At 900 s, follow A3 (0.568) to line 55, column 5. Check both sort
directions in unit tests and both leading wells in the packaged app.
After a cold reopen and replay, independently verify all 96 wells
against 576 original cells using elapsed-time weights and exact rational
arithmetic. Compare the entire archive with the packaged CLI export.

The numerical rule follows [Matthews et al., Appendix II](https://www.medcalc.org/download/pdf/Matthews_et_al_BMJ_1990.pdf#page=6).
The [missing-data examples](https://pmc.ncbi.nlm.nih.gov/articles/PMC2835452/)
concern inference on repeated observations. Withholding the integrated
results for incomplete wells is a conservative product choice. This
workflow describes one plate and makes no statistical comparison.

## Check a multi-signal plate

Use the [FlopR Spark example](https://github.com/ucl-cssb/flopr/tree/83d7b92c50a5e12ed692459e5d57d65d08c11665/examples/plate_reader/tecan_spark/)
at `83d7b92c`. Put `191219_calibration_membrane.csv`,
`191219_calibration_membrane_parsed.csv` and `calibration_plate_layout.csv`
in `SPARK`. The test pins all three files by SHA-256. Use a fresh output
directory outside the checkout and a Python executable with the MCP SDK.
Keep the local study and temporary access folder private.

```sh
LOCI_PACKAGED_APP="$APP" LOCI_QA_SOURCE_COMMIT="$APP_COMMIT" \
LOCI_QA_SPARK="$SPARK" LOCI_QA_PYTHON="$PYTHON" \
LOCI_QA_OUTPUT_ROOT="$RUN" LOCI_QA_SKIP_SETUP=1 \
node desktop/tests/spark-signals.qa.mjs
python3 scripts/qa/spark_readback.py "$RUN"
```

Verify all 1,056 displayed readings against the original and the authors'
table. The original distinguishes 104 overflows from 47 numeric zeros.
At gain 60 the mean of A1 through D1 minus the mean of A12 through D12
is 37420.25. The four overflows at gain 70 leave the difference undefined.
The independent check reads both ZIPs, compares the source times, settings,
values, SVG identity, signed results and hashes, and checks for identical
CLI exports. Verify that saving signal 6 revokes access to A1 and A12 on
signal 5. This is a reader and replay check using a cell-free calibrant.

## Check paired RDES traces

Put both unmodified [RDES examples](https://rdml.org/rdes.html) and the
[RDML 1.3 example](https://rdml.org/rdml_v_1_3.html) in `TRACES`. The check
pins the published names and SHA-256 identities. Set `RUN` to a fresh local
directory outside the checkout and `PYTHON` to a Python with the MCP SDK.
Keep the study and temporary assistant configuration private.

```sh
LOCI_PACKAGED_APP="$APP" LOCI_QA_SOURCE_COMMIT="$APP_COMMIT" \
LOCI_QA_RDES="$TRACES" LOCI_QA_PYTHON="$PYTHON" \
LOCI_QA_OUTPUT_ROOT="$RUN" LOCI_QA_SKIP_SETUP=1 \
node desktop/tests/rdes.qa.mjs
python3 scripts/qa/rdes_readback.py "$TRACES" "$RUN"
```

Check the sparse layout, two reactions, failed Cq, missing Tm, exact
positions, cold reopen, scoped read, revocation and earlier ZIP replay.
The readback compares every exported CSV field and SVG data vertex, checks
the PNG header and requires byte-identical app and CLI archives. All 3,420
cycle readings and 7,380 temperature readings in the public TSVs match the
RDML example by position and value. The Cq fields disagree in all 90
reactions, including 35 failed calls in RDES. Preserve each source's own
calls. This checks interoperability, without assigning accuracy or a reason
for the discrepancy. The consortium attributes the RDML example to
[Hoebeeck et al.](https://doi.org/10.1038/labinvest.3700209).

For the [original RDML run](USING_LOCI.md#compare-reported-calls-with-the-original-run)
choose a second fresh `RUN` and set `LOCI_QA_RDML=1` on the same Node
command. Verify it with
`python3 scripts/qa/rdes_readback.py --rdml "$TRACES" "$RUN"`.
Check opening RDML alone, refusal of a changed companion, comparison of
F5 with excluded B6, three archives, cold reopen, local assistant scope
and revocation. The check parses the independently pinned XML and TSVs,
including nine exclusions and the original call locations.
The [RDML 1.3 schema](https://rdml.org/files/rdml/RDML_v1_3_REC.xsd)
defines an exclusion by the presence of the element, including an empty
one. Only a reaction-level melting result can supply its reported Tm.

## Check assistant access to instrument readings

Use the pinned Gen5 and Kaleido fluorescence files in `PLATES`, the
paired summary and spectrum in `EXPORTS` from the instrument checks above,
and an absolute Python executable with the MCP SDK. Choose a fresh output
directory outside the checkout. This journey uses a temporary local
connection. Keep the study and access folders private.

```sh
LOCI_PACKAGED_APP="$APP" LOCI_QA_SOURCE_COMMIT="$APP_COMMIT" \
LOCI_QA_SPECTRA="$EXPORTS" LOCI_QA_PLATES="$PLATES" LOCI_QA_PYTHON="$PYTHON" \
LOCI_QA_OUTPUT_ROOT="$RUN" LOCI_QA_SKIP_SETUP=1 \
node desktop/tests/instrument-access.qa.mjs
```

Check refusal and consent, reported versus recorded timing, 384-well
orientation, all 522 spectral points against the source lines, and the
reported and recalculated ratios. Check that the selected-well grant
keeps groups private. For the separate group grant, verify the 150 s
round, the reversal when C3 is omitted, line 50 column 29, and equality
with the CLI. Reject paging and requests for other evidence. Saving a
change to the time, omissions or direction of subtraction must stop reads.
A private study copy must preserve history without changing access
in the original. Reopen the original and revoke the grant. The last step
creates a fresh grant from the CLI and revokes it in the idle desktop.
This tests the local SDK and packaged worker. No provider receives data.

## Check spot measurements on a public stack

Use the original `*_Cy3.tif` and `*_metadataXML.txt` under
`SpotMAX_gt_dataset/Yeast_smFISH/SUT509_gene/Position_1/Images` from the
[BioImage Archive](https://doi.org/10.6019/S-BIAD3750). Keep the originals
untouched. The fixture script checks both hashes and writes a new OME-TIFF
using the sidecar calibration. It checks all voxel values, then computes a
reference with explicit one-dimensional kernels. Use two absent folders
outside the repository for the fixture and the app run.

```sh
engine/.venv/bin/python scripts/fixtures/stack_spots.py "$CY3_TIFF" "$METADATA_XML" "$FIXTURE"
LOCI_QA_SKIP_SETUP=1 LOCI_QA_STACK_REFERENCE="$FIXTURE/oracle.json" \
LOCI_PACKAGED_APP="$APP" LOCI_QA_SOURCE_COMMIT="$APP_COMMIT" \
LOCI_QA_OUTPUT_ROOT="$RUN" node desktop/tests/stack-spots.qa.mjs
```

This journey exercises an exploratory sigma of 0.12 µm on a single field.
Check the 29, 11 and 9 peaks above 200, 250 and 300 respectively. The
driver compares the 11 retained voxel locations and raw readings exactly
and the responses to within 10⁻⁹. It uses simulated review in a fresh
study, verifies the cold reopen and checks the bundle file hashes. It
does not measure biological accuracy or require a trained model.

The comparison repeats detection at 0.17 µm with response above 250.
It checks a radius of zero, a crowded case and a nearby pair through
the original Z planes. Replay with the packaged CLI against the reopened
study. The example uses `jq` to extract the exact requests.

```sh
ENGINE="$APP/Contents/Resources/loci-engine/loci-engine"
STUDY="$RUN/Spots.loci-study"
unzip -p "$RUN/comparison.zip" manifest.json | jq '.request' > "$RUN/export.json"
jq 'del(.comparison_sha256)' "$RUN/export.json" > "$RUN/view.json"
"$ENGINE" --cli execute --project "$STUDY" stack_spots_compare --request "@$RUN/view.json" > "$RUN/cli-view.json"
"$ENGINE" --cli export-spot-comparison --project "$STUDY" --request "@$RUN/export.json" --destination "$RUN/cli.zip"
engine/.venv/bin/python -m scripts.qa.spot_readback "$RUN" "$FIXTURE/oracle.json"
```

On this field at a 0.25 µm radius the independent check expects 9 identical
voxel locations, 1 nearby pair, 1 peak unique to A and 4 unique to B. The
chosen scales and radius exercise the software only.

### Check object counts on the same stack

For a separate run, also use the Position 1 `*_segm.npz` and
`*_yagya_gt_manual.csv` from the same archive. Use a new `$OBJECTS` folder
and a fresh `$RUN`. Set the following variable before running the stack
journey above.

```sh
engine/.venv/bin/python scripts/fixtures/spot_objects.py "$FIXTURE" "$SEGM_NPZ" "$MANUAL_CSV" "$OBJECTS"
export LOCI_QA_SPOT_OBJECTS="$OBJECTS"
```

The first check uses the published XY footprints at all depths. The second
uses six-connected components above 3,600 in the raw stack to exercise exact
voxel membership. These components have no assigned biological meaning.
After the journey, set `ENGINE` and `STUDY` as above. Replay both exports.

```sh
for mode in footprint volume; do
  unzip -p "$RUN/$mode.zip" manifest.json | jq '.request' > "$RUN/$mode-export.json"
  jq 'del(.counts_sha256)' "$RUN/$mode-export.json" > "$RUN/$mode-count.json"
  "$ENGINE" --cli execute --project "$STUDY" stack_spots_count --request "@$RUN/$mode-count.json" > "$RUN/cli-$mode.json"
  "$ENGINE" --cli export-spot-counts --project "$STUDY" --request "@$RUN/$mode-export.json" --destination "$RUN/cli-$mode.zip"
done
engine/.venv/bin/python -m scripts.qa.spot_object_readback "$RUN" "$FIXTURE/oracle.json" "$OBJECTS"
```

The independent reader checks every native position, assignment, object total,
review chain and archive against the TIFFs and the CLI. Expect six peaks in
three of twelve footprints, five outside. The test volume has eight peaks in
three of forty objects, three outside. The manual CSV is checked separately.
Agreement in per-object totals cannot establish a match between individual
detections and annotations. See [the SpotMAX methods](https://pmc.ncbi.nlm.nih.gov/articles/PMC13524050/)
and [the smiFISH projection example](https://academic.oup.com/nar/article/44/22/e165/2691336)
for context on spot detection and depth.

## Check the Mac Model Zoo

Use a clean Apple silicon app. Set absolute paths for `LOCI_PACKAGED_APP` and `LOCI_QA_PYTHON` (the engine interpreter) and set `LOCI_QA_SOURCE_COMMIT` to the expected desktop revision. Unset `ELECTRON_RUN_AS_NODE`. Use a new absolute `LOCI_QA_OUTPUT_ROOT` under `.loci/evidence/` **for each command**. Each harness starts Loci with its own profile.

- `node desktop/tests/model-zoo-welcome.qa.mjs` checks setup actions, every same-field checkpoint comparison, layout and empty storage without opening a study or pressing a download button.
- `node desktop/tests/model-zoo-private.qa.mjs` imports a synthetic ONNX directory, reuses its study copy and checks the saved object areas and raw sums against an independent calculation. Add `--direct` for the workbench import route.

For a local µSAM comparison, point `LOCI_QA_MICROSAM_REFERENCE` at a directory with the three pinned checkpoints (`vit_t.pt`, `vit_b.pt` and `vit_l.pt`). Run `LOCI_QA_MICROSAM_COMPARE=1 node desktop/tests/microsam-native-run.qa.mjs --model base`. The test checks the displayed masks against the full-plane reference digests on a public DAPI section, saves Base with Large visible and reopens the study offline. Run `--model tiny --cancel-first` and `--model large` separately without the comparison flag for direct saves.

The following commands require explicit consent to download the publisher files and CPU runtimes. Run them separately from other intensive checks.

- Set `LOCI_QA_STARDIST2D_SOURCE` to the absolute path of `desktop/src/renderer/model-zoo/examples/stardist-2d-paper-dsb2018/source.png`. Run `node desktop/tests/stardist2d-native-run.qa.mjs --managed-install --paper` to check background setup, storage, pilot, plane, review and cold reopen.
- Set `LOCI_QA_SPOTIFLOW_SOURCE` to the published [Spotiflow](https://doi.org/10.5281/zenodo.14914082) `datasets/telomeres/test/img_001.tif`. Run `node desktop/tests/spotiflow-zoo.qa.mjs --download` to check three checkpoints that share a runtime. The harness compares each point table to independent CPU reference hashes and checks all three again after reopening with an empty profile.

To exercise a download across a study change, run `LOCI_QA_ZOO_DOWNLOAD=1 LOCI_QA_ZOO_BACKGROUND_OPEN=1 node desktop/tests/microsam-native-run.qa.mjs --model base --download`. On the welcome screen this starts the 375 MB Base download. The test then opens the bundled DAPI section, returns to the same checkpoint through the header, checks storage, runs a box prompt, saves the mask and reopens it in an empty profile.

## Verify a Model Zoo installation on fluorescence microscopy

Run `node desktop/tests/bioimageio-nuclei-install.qa.mjs` against the packaged app.
Set `LOCI_PACKAGED_APP`, a new `LOCI_QA_OUTPUT_ROOT`, `LOCI_QA_MODEL_SOURCE`
(the BBBC039 A06 site 6 OME-TIFF), `LOCI_QA_MODEL_MASK` (its manual instance
mask), `LOCI_QA_MODEL_PACKAGE` (the independent gallery R2 reference directory)
and `LOCI_QA_PYTHON` (the engine environment). Use absolute paths.
The first launch downloads the pinned publisher files when the test clicks
**Install for this study**. Subsequent launches check inference, review, a label
correction, export and cold reopen. The verifier compares the exported probabilities
with ONNX Runtime and reconstructs object measurements from the original pixels.
For process-wide offline testing, point `LOCI_QA_OFFLINE_EXECUTABLE` to a
network-restricted launcher for the same app that permits local Playwright traffic.
The receipt records which network restrictions were used. [BBBC039 reference data](https://bbbc.broadinstitute.org/BBBC039)

## Verify virtual nuclear staining on a paired iPSC field

Run `node desktop/tests/dynacell-workbench.qa.mjs` with absolute paths in
`LOCI_PACKAGED_APP`, `LOCI_QA_OUTPUT_ROOT` (a new directory), `LOCI_QA_PYTHON`,
`LOCI_QA_MODEL_SOURCE` (the calibrated 40 × 512 × 512 Phase3D and Nuclei pair)
and `LOCI_QA_EXPECTED_PREDICTION` (independent upstream float32 ZYX NPY).
Set `LOCI_QA_SOURCE_COMMIT` to the packaged revision. The journey installs
from Biohub through Model Zoo. To exercise offline checkpoint import, also
set `LOCI_QA_DYNACELL_CHECKPOINT` to the verified local file. Both routes
check the full prediction, the unchanged phase channel, and reopening the saved
result in a fresh profile without weights. [iPSC microscopy archive](https://biohub.github.io/dynacell/)

## Verify desktop recipe replay and standalone μSAM interchange

From the repository root at the clean commit used to package the app, run
the two journeys in sequence. They use the packaged desktop and bundled CLI,
a synthetic microscopy study and the locked Python environment in
`engine/.venv`. Set `LOCI_QA_PYTHON` if you installed that environment elsewhere.

```sh
export LOCI_PACKAGED_APP="$PWD/.loci/builds/staging/Loci-darwin-arm64/Loci.app"
export LOCI_QA_SOURCE_COMMIT="$(git rev-parse HEAD)"
export LOCI_QA_OUTPUT_ROOT="$(pwd -P)/.loci/evidence/replay-and-handoff"
node desktop/tests/cli-recipe.qa.mjs
node desktop/tests/microsam-handoff.qa.mjs
```

Each run writes a receipt and a screenshot. The handoff test uses known
instance labels to check native pixels, object IDs and measurements. Running
a segmentation model is a separate step in the researcher's μSAM environment.

## Agent-session and palette TIFF packaged journeys

Run these serially against an explicitly selected macOS candidate. Use Node 24
and the Python environment installed from this checkout's locked engine profile.
The source commit must match the package's embedded build identity.

```sh
LOCI_PACKAGED_APP=/absolute/path/to/Loci.app \
LOCI_QA_SOURCE_COMMIT='<packaged-source-commit>' \
LOCI_QA_PYTHON=/absolute/path/to/engine/.venv/bin/python \
LOCI_QA_OUTPUT_ROOT=/absolute/path/to/ignored-agent-evidence \
node desktop/tests/agent-sessions.qa.mjs

LOCI_PACKAGED_APP=/absolute/path/to/Loci.app \
LOCI_QA_SOURCE_COMMIT='<packaged-source-commit>' \
LOCI_QA_REFERENCE_PYTHON=/absolute/path/to/engine/.venv/bin/python \
LOCI_QA_OUTPUT_ROOT=/absolute/path/to/ignored-palette-evidence \
node desktop/tests/palette-tiff.qa.mjs
```

The agent journey uses a real MCP SDK stdio client, deferred initialization,
exact approvals, live permission controls, safe result following, disconnect and
reconnect. Its receipt lists scenarios not exercised by that packaged journey.
The palette journey creates a synthetic C/Z stack and checks actual canvas pixels,
histograms, native uint16 export values, scalar-analysis refusal, and cold reopening.
An optional real-source run requires both `LOCI_PALETTE_SOURCE` and its exact
`LOCI_PALETTE_SOURCE_SHA256`; use only an explicitly authorized red/green palette
stack with a populated central plane. Original source bytes are verified unchanged.
These journeys substitute native dialog responses in isolated profiles and are
software regressions, not ordinary manual GUI review or scientific validation.


### Verify a single saved Cells table

Use the `images` directory from the public
[BBBC039](https://bbbc.broadinstitute.org/BBBC039) v1 `images.zip`. The
[reader](../scripts/qa/experiment_observations_oracle.py) verifies the exact
publisher TIFFs for A06 s6 and A15 s5, then checks the source pixels, labels
and measurements in the original and corrected tables. The separately pinned
historical OME pair also works in its own directory. Mixing versions fails.
Use a new evidence directory for each run.

```sh
LOCI_PACKAGED_APP=/absolute/path/to/Loci.app \
LOCI_QA_SOURCE_COMMIT='<full-packaged-source-commit>' \
LOCI_QA_BBBC039_TRAINING=/absolute/path/to/images \
LOCI_QA_REFERENCE_PYTHON=/absolute/path/to/engine/.venv/bin/python \
LOCI_QA_OUTPUT_ROOT=/absolute/path/to/ignored-table-evidence \
node desktop/tests/experiment-observations.qa.mjs --check-table-only
```

The driver selects **Saved Cells table only** after a cold reopen. It issues a
single v10 grant, compares the displayed digest with the saved snapshot and
connects through the generated Codex configuration using the MCP SDK. It checks
the exact three tools, empty resource lists, every saved row, duplicate labels
across fields, denied operations and a denied read after revocation. It does not
start an external model client.

For the separate source-based workflow, replace `--check-table-only` with
`--check-assistant`. That journey checks an unselected table first and then
issues a v9 grant. The two switches are mutually exclusive.

### Shared workflow and recovery checks

Three packaged macOS journeys exercise study recovery on the primary display. Set
`LOCI_PACKAGED_APP` and `LOCI_QA_SOURCE_COMMIT` to the signed candidate and
its full commit. Give each command a fresh `LOCI_QA_OUTPUT_ROOT` with an
existing parent directory. Use Node 24 and the repository's engine QA Python.

- `node desktop/tests/study-recovery.qa.mjs` generates a five-field Cells study, interrupts its worker during a comparison write, retries the save, then terminates and reopens the test app during an unsaved preview. The source and result fingerprints and both committed comparisons are checked after restart.
- `node desktop/tests/managed-registry-recovery.qa.mjs` denies access to a disposable profile's Recent work record, retries from Welcome, and restores a missing test database. Run as a regular user so filesystem access checks apply.
- `node desktop/tests/study-disk-full.qa.mjs` needs `LOCI_QA_PAIRED_ORACLE` pointing to the five-field fixture's `oracle.json` (the first journey generates one in its `seed` directory). It creates its own 32 MiB disk image, fills that volume, retries Save As after freeing space, and verifies all eight measurements. The driver records the image identity and unmounts the test volume when finished.

The shared researcher/agent journey compares generated-source measurements and
arrays across visible workflow controls, frozen CLI and an actual MCP SDK client.
It exercises selected-source batch execution, retained image previews and pinned
comparison, corrections, native summaries, review/export, cold reopen, exact
worker loss and reconnect. Enable the explicit synthetic stress fixture to test
cancellation while a workflow is running:

```sh
LOCI_PACKAGED_APP=/absolute/path/to/Loci.app \
LOCI_QA_SOURCE_COMMIT='<packaged-source-commit>' \
LOCI_QA_PYTHON=/absolute/path/to/engine/.venv/bin/python \
LOCI_QA_OUTPUT_ROOT=/absolute/path/to/ignored-shared-workflow-evidence \
LOCI_QA_INTERRUPT_STRESS=1 \
node desktop/tests/shared-researcher-agent.qa.mjs
```

A separate SDK check waits for the real 900-second approval deadline in a newly
generated study, without changing timestamps or the application database. Create
a new empty evidence directory and run the helper with its exact path. This
wait-only client can remain active while serial foreground journeys use separate
synthetic studies; it owns no foreground app or inference worker.

```sh
engine/.venv/bin/python scripts/qa/shared-researcher-agent-client.py \
  approval-expiry /absolute/path/to/Loci.app/Contents/Resources/loci-engine/loci-engine \
  /absolute/path/to/new-empty-expiry-evidence
```

These tests establish only the named client and source/candidate identities in
their receipts. They do not establish equivalence of other agent hosts, biological
accuracy, or learned-model support in the classical saved-workflow contract.


For the shared learned-result check, the resource journey generates its own
phantom, imports an explicitly supplied existing original `cpsam` checkpoint
through the UI, and records an adopted result from a 1024 × 1024 region. This
region fits the existing 2048px MCP image bound. It records the actual object
count and resolved device, without treating either as an accuracy claim:

```sh
LOCI_PACKAGED_APP=/absolute/path/to/Loci.app \
LOCI_QA_OUTPUT_ROOT=/absolute/path/to/ignored-model-evidence \
LOCI_QA_CELLPOSE_CHECKPOINT=/absolute/path/to/existing-official-cpsam \
LOCI_QA_CELLPOSE_MAX_EDGE=256 \
node desktop/tests/segmentation-resources.qa.mjs

engine/.venv/bin/python scripts/qa/shared-model-result-client.py \
  --worker /absolute/path/to/Loci.app/Contents/Resources/loci-engine/loci-engine \
  --report /absolute/path/to/generated-run/report.json
```

The helper validates the exact generated source, region, worker and adopted
arrays before creating a scoped policy. It compares CLI/MCP results and PNGs,
records an agent review and verifies every exported artifact. It submits no
inference job. The new shared-summary action's refusal of heterogeneous learned
provenance is explicit; this is not learned-model saved-workflow support.

## Windows Store packaging test

The Store can [sign a certified MSIX](https://learn.microsoft.com/en-us/windows/apps/package-and-deploy/code-signing-options)
and [deliver updates](https://learn.microsoft.com/en-us/windows/apps/package-and-deploy/choose-distribution-path).
Loci has no Store listing in this release. The test package uses
`Loci.Workbench.Qualification` and `CN=Loci Test Only`. These values do
not identify a verified publisher. The public Windows alpha remains a
separate Squirrel installation.

On Windows x64, install the Windows 10 or 11 SDK including
[MakeAppx](https://learn.microsoft.com/en-us/windows/msix/package/create-app-package-with-makeappx-tool).
Use a clean checkout, follow the local Windows build above with the default
development identity, then run from the repository root in PowerShell.

```powershell
./engine/.venv/Scripts/python.exe scripts/qa_windows_msix.py
```

The check binds the existing unpacked Forge build to the current commit,
tree, app version and build number. It prepares a full-trust desktop manifest
and icons, packs the app, checks every mapped file by size and SHA-256,
verifies the [update block map](https://learn.microsoft.com/en-us/windows/msix/desktop/managing-your-msix-deployment-update)
against the original 64 KiB chunks and prints an unsigned package receipt.
It removes its temporary files on
exit. No certificate is created, trusted or imported. It never installs or
publishes a package. The Windows CI packaging job runs this same check.
The test [package version](https://learn.microsoft.com/en-us/windows/apps/publish/publish-your-app/package-version-numbering)
is `1.0.B.0`, where B is the increasing Loci build number. The last component
is reserved for the Store.

Electron reports package identity for MSIX, including sideloaded builds.
Loci ignores direct-download preferences in this mode. Only an explicit
user action opens the [Store updates page](https://learn.microsoft.com/en-us/windows/apps/develop/launch/launch-store-app).
Opening that page does not confirm installation, Store enrollment or update
availability. The Store controls delivery for installs acquired through it.

Before a Store release, the publisher must complete Partner Center verification,
reserve the app and bind the production package to that exact identity.
Review the full-trust capability, model provisioning, licences, corresponding
source and OpenSlide relinking under read-only WindowsApps. Qualify two
successive signed builds through a private Store flight on a clean Windows
host. Check migration from the standalone installer, running jobs and drafts,
study reopen, MCP and worker paths after upgrade, failed update recovery
and uninstall. Record the exact package hashes and approval separately.
The packaging check establishes none of these outcomes.

## Maintaining update channels

For direct downloads, build 102 introduces manual and opt-in update checks. The app reads
[`desktop/update-channels.json`](../desktop/update-channels.json) from the
public repository’s `main` branch over HTTPS. The feed contains no installer
URLs or executable instructions. The app constructs links only to the
matching GitHub release in `sidd-bme/loci-app`. The checksum and download
share a publisher. Check publisher signatures separately.

1. Build from reviewed public source with a new, increasing build number.
   Keep the same build number for packages of one tagged release. Complete
   the applicable release, licensing and platform review before publication.
2. Publish the approved asset and checksums first. Use `vX.Y.Z` for Stable,
   `vX.Y.Z-beta.N`, `-alpha.N` or `-rc.N` for Preview, and
   `vX.Y.Z-nightly.B` for Nightly, where B is the build number. Each Nightly
   gets its own tag. Use `Loci-<version>-darwin-arm64.zip` or
   `Loci-<version>-win32-x64-Setup.exe` without the leading v.
   Prerelease Windows installers can also end in `-win32-x64-alpha-Setup.exe`.
3. Update just the released platform and channel entries in a reviewed
   source change. Record the tag, build number from the tagged source,
   asset filename, exact bytes and lowercase SHA-256. Compare these with the
   published asset and the release evidence. Remove a withdrawn entry.
   Missing slots remain empty. Do not copy a preview into Stable.
4. From `desktop/`, run `npm run check`. The feed tests check every
   channel and platform. Run `node tests/update-channels.qa.mjs` on the
   packaged Mac with the normal QA variables. It uses an isolated profile,
   a simulated feed, browser and picker, and a small local file before
   and after a one-byte change. It never installs an update.
5. After merging the feed change, check the public file and use **Settings →
   Updates** on an older compatible installation. Confirm the release
   identity and verify the actual downloaded asset before installing.

Automatic replacement of direct downloads needs a trusted update service,
a signed Mac app, the Windows installer’s update artifacts, and tested
save, restart, rollback and recovery behavior. See the
[Electron updater requirements](https://www.electronjs.org/docs/latest/api/auto-updater)
and [release evidence](RELEASE_EVIDENCE.md). No release is published by a
channel change or a routine source merge.
