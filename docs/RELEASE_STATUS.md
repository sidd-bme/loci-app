# Loci development beta

Use the [installation guide](INSTALLATION.md) to choose a release. The
[capability matrix](CAPABILITY_MATRIX.md) separates its features from changes in
the current source. For a study in progress, record the version, build, operating
system and model checkpoint before updating.

**Mac Preview** is an optional, versioned prerelease for trying newer workflows
on a copy of a study. A preview requires its own public source revision, package
checks, dependency notices and checksums. It can use an ad-hoc Mac signature
with explicit disclosure and maintainer approval. That signature provides no
Apple notarization or independent publisher verification. The
[trusted release checks](RELEASE_EVIDENCE.md#fail-closed-public-gate) remain
separate. Only listed downloads are available. A source update does not replace
an installer.

## Mac Preview · build 177

[Version v0.2.0-beta.6](https://github.com/sidd-bme/loci-app/releases/tag/v0.2.0-beta.6) · 31 December 2026 · Apple silicon, macOS 14 or later.

This is the newest Mac download. It is ad hoc signed and unnotarized. Apple has not verified the publisher. Use [the installation guide](INSTALLATION.md#mac-preview-build-177) and try it on a copy of your study. The separate trusted distribution checks remain unmet.

| Preview artifact | Identity |
| --- | --- |
| [Mac ZIP](https://github.com/sidd-bme/loci-app/releases/download/v0.2.0-beta.6/Loci-0.2.0-beta.6-darwin-arm64.zip) | `Loci-0.2.0-beta.6-darwin-arm64.zip`, 492,229,249 bytes |
| SHA-256 | `7f6a4e2af36bfdaddc337fdfb8f33759e0cf8c039272cee222fbb0e15f1be853` |
| Build source | [`f6c52ca`](https://github.com/sidd-bme/loci-app/commit/f6c52ca3f1531054447d4fa8811aee1b109f07a1) |
| Verification | [Checksums](https://github.com/sidd-bme/loci-app/releases/download/v0.2.0-beta.6/SHA256SUMS.txt), [packaged workflows](https://github.com/sidd-bme/loci-app/releases/download/v0.2.0-beta.6/development-verification.json), [integrity and signing](https://github.com/sidd-bme/loci-app/releases/download/v0.2.0-beta.6/macos-release-evidence.json) |
| Dependencies | [Desktop inventory](https://github.com/sidd-bme/loci-app/releases/download/v0.2.0-beta.6/desktop.cdx.json), [engine inventory](https://github.com/sidd-bme/loci-app/releases/download/v0.2.0-beta.6/engine.cdx.json), [licences](https://github.com/sidd-bme/loci-app/releases/download/v0.2.0-beta.6/dependency-licences.zip) |
| OpenSlide source | [Binary distribution 4.0.1.2](https://github.com/sidd-bme/loci-app/releases/download/v0.2.0-beta.6/openslide_bin-4.0.1.2.tar.gz), [Python binding 1.4.6](https://github.com/sidd-bme/loci-app/releases/download/v0.2.0-beta.6/openslide_python-1.4.6.tar.gz) |

Select individual fields in supported Leica LIF and Zeiss CZI files, compare emission spectra on supported Leica scans, follow motion over time and export calibrated figures. The [Model Zoo](MODEL_LIBRARY.md) lists 91 choices in 45 groups. Weights are separate. Some workflows require external results or study-specific setup. Experimental Loci model weights are outside this release.

On the build Mac, five packaged workflows passed after extracting the ZIP. Additional checks covered real LIF and CZI acquisitions, detached display and preprocessing with a kidney image, the Model Zoo and a custom ONNX model. These checks cover specific fixtures. They do not establish segmentation accuracy or a clean-Mac install. The minimum OS reflects the embedded native libraries.

The full Python development environment still triggers the [Pillow ImageMath advisory](https://github.com/advisories/GHSA-rr9w-vmjp-9cg9). This Mac package excludes both ImageMath and its native extension. The build checks the embedded Python archive and the files on disk. The source audit remains active until a fixed Pillow release is available.

## Microsoft Store · build 177

[Loci Imaging 1.0.177.0](https://apps.microsoft.com/detail/9N9HLLK187WN) · 29 December 2026 · Windows x64. Microsoft handles signing and updates for this channel. [Store installation](INSTALLATION.md#windows-x64-microsoft-store-101770) and [standalone Setup](INSTALLATION.md#windows-x64-beta-5-unsigned) are separate downloads. The standalone installer stays at build 116.

## Windows x64 beta 5 · build 116

[Install the Windows beta](INSTALLATION.md#windows-x64-beta-5-unsigned) using the per-user installer. It is unsigned. The [beta 5 release](https://github.com/sidd-bme/loci-app/releases/tag/v0.2.0-beta.5) updates Windows only. Start with a copy of a study and keep the original images and your earlier version available.

| Windows artifact | Identity |
| --- | --- |
| [Setup](https://github.com/sidd-bme/loci-app/releases/download/v0.2.0-beta.5/Loci-0.2.0-beta.5-win32-x64-Setup.exe) | `Loci-0.2.0-beta.5-win32-x64-Setup.exe`, 505,633,792 bytes |
| SHA-256 | `e7592c468f98eb0c02632e7ad7ecacd0e44a8488104f23ede4da3cb6c0d6770c` |
| Build source | [`f90f8973`](https://github.com/sidd-bme/loci-app/commit/f90f8973c84dd8a054bf6c0a0ab3d9501bdeb478) · [Build and installation checks](https://github.com/sidd-bme/loci-app/actions/runs/50318339748) |
| Verification | [Checksums](https://github.com/sidd-bme/loci-app/releases/download/v0.2.0-beta.5/SHA256SUMS.txt) · [Windows checks](https://github.com/sidd-bme/loci-app/releases/download/v0.2.0-beta.5/windows-qualification.json) |
| Dependencies | [Desktop inventory](https://github.com/sidd-bme/loci-app/releases/download/v0.2.0-beta.5/desktop.cdx.json) · [Engine inventory](https://github.com/sidd-bme/loci-app/releases/download/v0.2.0-beta.5/engine.cdx.json) · [Licence texts](https://github.com/sidd-bme/loci-app/releases/download/v0.2.0-beta.5/dependency-licences.zip) |
| Source archives | [OpenSlide binary distribution](https://github.com/sidd-bme/loci-app/releases/download/v0.2.0-beta.5/openslide_bin-4.0.1.2.tar.gz) · [Python binding](https://github.com/sidd-bme/loci-app/releases/download/v0.2.0-beta.5/openslide_python-1.4.6.tar.gz) · [Additional sources](https://github.com/sidd-bme/loci-app/releases/download/v0.2.0-beta.5/additional-sources.zip) |

The hosted Windows runner verified the installed files, image display, export, reopen, CPU ONNX inference and uninstall. A Windows 11 laptop also ran the installed workflows at 200% display scaling. See the verification record for the exact checks. Earlier development builds exercised [model workflows](MODEL_LIBRARY.md#workflow-and-platform-coverage) with public inputs. Those checks do not establish accuracy in a new study.

## Mac Preview · build 99

[Version v0.2.0-beta.4](https://github.com/sidd-bme/loci-app/releases/tag/v0.2.0-beta.4) is an optional Apple silicon Preview for macOS 14 and later. This earlier release remains available for reproducibility. The Preview is ad-hoc signed and unnotarized. [Try it on a copy of a study](INSTALLATION.md#mac-preview-build-99).

| Preview artifact | Identity |
| --- | --- |
| [Mac ZIP](https://github.com/sidd-bme/loci-app/releases/download/v0.2.0-beta.4/Loci-0.2.0-beta.4-darwin-arm64.zip) | `Loci-0.2.0-beta.4-darwin-arm64.zip`, 468,417,758 bytes |
| SHA-256 | `66e4412c318e6b5c1c55997687eba78bb0a1e4421b733876f48149b4843cc08d` |
| Build source | [`362ba68`](https://github.com/sidd-bme/loci-app/commit/362ba68c2d6ea02331caa7fe8e5b23061598b945) |
| Verification | [Checksums](https://github.com/sidd-bme/loci-app/releases/download/v0.2.0-beta.4/SHA256SUMS.txt), [packaged workflows](https://github.com/sidd-bme/loci-app/releases/download/v0.2.0-beta.4/development-verification.json), [integrity and signing](https://github.com/sidd-bme/loci-app/releases/download/v0.2.0-beta.4/macos-release-evidence.json) |
| Dependencies | [Desktop inventory](https://github.com/sidd-bme/loci-app/releases/download/v0.2.0-beta.4/desktop.cdx.json), [engine inventory](https://github.com/sidd-bme/loci-app/releases/download/v0.2.0-beta.4/engine.cdx.json), [licences](https://github.com/sidd-bme/loci-app/releases/download/v0.2.0-beta.4/dependency-licences.zip) |
| OpenSlide source | [Binary distribution 4.0.1.2](https://github.com/sidd-bme/loci-app/releases/download/v0.2.0-beta.4/openslide_bin-4.0.1.2.tar.gz), [Python binding 1.4.6](https://github.com/sidd-bme/loci-app/releases/download/v0.2.0-beta.4/openslide_python-1.4.6.tar.gz) |

The Preview adds a grouped Analyze picker, task search, local annotation drafts and access to one saved Cells table. Fifteen of 17 profiles have [local workflows](MODEL_LIBRARY.md) on supported systems. OrganoidTracker detects positions. Lineage graphs still require import. Mesmer and N2V2 use external results.

Five core packaged journeys passed. The layout runs covered 48 combinations of theme, viewport and text size. The nonactivating display prevented testing native focus transfer between detached windows. The minimum macOS version comes from the packaged binaries. Independent clean-Mac testing remains open.

## Beta 3 for Apple silicon & Windows x64 alpha

**v0.2.0-beta.3 (build 96)** runs on macOS 14 or later on Apple silicon (ad-hoc signed, unnotarized). An opt-in **Windows x64 alpha** per-user installer is also published on the same release tag; it is unsigned (Windows may show an unknown-publisher warning) and was verified in hosted Windows Server 2025 CI without physical Windows laptop QA. The release includes no Linux, Windows ARM or Intel Mac installer. [Install Loci](INSTALLATION.md)

| Release artifact | Identity |
| --- | --- |
| [Mac ZIP](https://github.com/sidd-bme/loci-app/releases/download/v0.2.0-beta.3/Loci-0.2.0-beta.3-darwin-arm64.zip) | `Loci-0.2.0-beta.3-darwin-arm64.zip`, 462,339,195 bytes |
| Mac ZIP SHA-256 | `2e7159e04d42fa24dc2861ec47b5846026963ad463c909958c68c13e78da3d32` |
| Mac app build source | [`ee2d9fc`](https://github.com/sidd-bme/loci-app/commit/ee2d9fcb303b9e3405ee08b12b3c02c6388ae71e) |
| [Windows x64 alpha Setup](https://github.com/sidd-bme/loci-app/releases/download/v0.2.0-beta.3/Loci-0.2.0-beta.3-win32-x64-alpha-Setup.exe) | `Loci-0.2.0-beta.3-win32-x64-alpha-Setup.exe`, 496,933,376 bytes (unsigned) |
| Windows Setup SHA-256 | `cd884c81e0eb7065724525699de6f19b16a2a300d7e3e5bbad002b9e5f816b88` |
| [OpenSlide 4.0.1.2 source](https://github.com/sidd-bme/loci-app/releases/download/v0.2.0-beta.3/openslide_bin-4.0.1.2.tar.gz) | `openslide_bin-4.0.1.2.tar.gz`, 18,591,480 bytes (`83c9a4a598f3a5fe1dea83e123745e48b94ce7eab99833f04902bdf4fa0af1db`) |
| Windows alpha build source | [`08eb679`](https://github.com/sidd-bme/loci-app/commit/08eb6791098f0da3e4dd7a3bf10fe8d4139d1dbb) ([CI run 47629214393](https://github.com/sidd-bme/loci-app/actions/runs/47629214393)) |

Find the downloads, [Windows alpha evidence](https://github.com/sidd-bme/loci-app/releases/download/v0.2.0-beta.3/windows-alpha-release-evidence.json) and accompanying records on the [beta 3 release page](https://github.com/sidd-bme/loci-app/releases/tag/v0.2.0-beta.3). Compare your download with the [published checksums](https://github.com/sidd-bme/loci-app/releases/download/v0.2.0-beta.3/SHA256SUMS.txt).

### Model workflows in build 96

**File → Model Zoo…** offers 15 profiles. Eleven run in Loci after setup. Draw a box around one object with µSAM, save nuclei and cell masks with InstanSeg, detect spots with Spotiflow, or segment compatible 3D data with Tapenade and PlantSeg. The four external workflows open Mesmer labels, CARE Planaria restorations, OrganoidTracker tracks and N2V2 SEM restorations. [Model Zoo guide](MODEL_LIBRARY.md)

The Mac package includes Cellpose 4.2.1.1. Select the intended profile in **Segment & measure**, then download or import its matching checkpoint. On the 256 × 256 fluorescence TIFF from Zenodo record 6647674, Cellpose-SAM v2 on CPU matched all 65,536 reference mask pixels and all 48 measurement rows. The result was reviewed, exported and reopened. This comparison checks that workflow on one field. [Published test field](https://zenodo.org/records/6647674) and [Cellpose compatibility](CELLPOSE_COMPATIBILITY.md)

Local profiles have different prerequisites. StarDist 2D and Tapenade share an optional CPU environment. PUMA needs a converted checkpoint and its matching receipt. MindGrab uses the original Apple silicon runtime archive. Consult the [installation guide](INSTALLATION.md) for the first-run routes and the [capability matrix](CAPABILITY_MATRIX.md) for source, platform and fixture limits.

<a id="source-development-after-this-download"></a>

## Development history between beta 2 and beta 3

Open Settings with **⌘,** on macOS or **Ctrl+,** on Windows. The inset panel
opens over the current image. **F1** opens the offline user manual with search,
a topic outline and reading history. Linked A/B navigation and per-view
nearest-pixel or smooth sampling preserve the underlying measurements.

Under **View → Import & conversion → Convert image format**, export a supported
full-resolution scalar study series to tiled OME-TIFF or chunked OME-Zarr 0.4.
Loci reopens the output and checks every pixel before publishing the new folder.
With the supported Bio-Formats runtime you can also convert a CZI, LIF or ND2
series, a C/Z/T range, or a cropped plane to OME-TIFF. The [converter guide](VENDOR_CONVERSION.md)
covers the formats, bounds, channel order, plane timing and stage coordinates.

**Analyze → Preprocess** presents the recipe as ordered, editable steps. Choose
**Add processing step** to add a filter, select a row to adjust its parameters,
and preview the selected region before running a saved analysis.

An original, full-resolution, single-plane CPU Components result can supply
its verified recipe. Open **Results → Review & export → Review → Analysis
details**, copy the recipe and preflight it against the same saved study.
Running it with a fresh request key creates a new result for review. The
[CLI guide](CLI.md) covers the supported scope and retry behavior.

For standalone μSAM, export one original scalar channel as a native TIFF,
then return an instance-label TIFF for the same plane or Z range. Loci
checks the saved source and grid, previews the labels and measures the raw
channel. Segmentation runs in the researcher's separate μSAM installation.
The [external-label guide](EXTERNAL_LABELS.md) covers the commands, supported
TIFF layouts and how to record a model or checkpoint.

The source tree includes newer shared researcher/agent workflows, named actions,
retained image previews and comparisons, activity targets, expiring approvals and
explicit Follow controls, plus scientific data packages and study intensity
comparisons. These additions followed beta 2. See the
[capability matrix](CAPABILITY_MATRIX.md), [agent-access guide](AGENT_ACCESS.md)
and [scientific export guide](SCIENTIFIC_DATA_EXPORT.md) for their supported scopes.

The researcher-activation source changes refine first-study guidance, analysis
scope and channel/plane labels, input-state recovery, theme pairing and actions
in longer forms. Unfinished marker thresholds no longer become zero; dependent
recipe actions require a valid configuration. These changes preserve the
numerical methods, source data, calibration, provenance and review authority.

Development build 82 source adds linked CytAssist FFPE spot inspection, two-section
comparison and saved spatial views. It also adds an explicit assistant grant for
one saved Cells table. Build 83 subsequently verified that the generated stdio connection could read the granted table and rejected a read on the same session after revocation.
[Spatial workflow](USING_LOCI.md#inspect-spatial-gene-expression) ·
[Saved Cells table access](AGENT_ACCESS.md#read-a-saved-cells-table-with-an-assistant)

Development build 83 source adds saved tissue-region counts, verified
acquisition-folder relink, bounded spatial reads and cancellation, and deferred
verification of tiled and agreement artifacts when navigating saved result
history. [Spatial workflow](USING_LOCI.md#inspect-spatial-gene-expression) ·
[Result history](RESULT_HISTORY.md)

Development build **84** at public commit `b8c5110` passed the five core packaged journeys on Apple silicon. **Study → Samples** supports typed experimental designs and a plate map. **Study → Cells** can save named populations. In two BBBC039 fields the saved range recovered all 70 reference members. Independent Python and R readers matched the original 172-row table and its 171-row correction. [Study Cells and population workflows](EXPERIMENT_INTENSITY.md#save-a-population-by-measurement-range)

**Analyze → Spatial expression** shows the same feature over two registered H&E images with independent cameras. Each spot retains its raw UMI count alongside the optional count per 10,000 filtered Gene Expression UMIs. The two public CytAssist sections reproduced 101 of 48,989 and 111 of 27,039 UMIs for the same barcode string in their respective sections. The first split-image comparison failed a pixel check. The unchanged packaged retry and a separate replay passed. The initial cause is unresolved. [Inputs, coordinates and units](CYTASSIST_RESOURCES.md#coordinates-and-expression-units)

The Apple silicon package from public development build **85** at `374bbdb` passed the five core desktop journeys. Two raw-channel measurements matched independently for all 54 labelled objects across two BBBC034 fields. Selecting a cell from the chart or the table returned to the corresponding source image. [Paired measurements](EXPERIMENT_INTENSITY.md) · [Public source tested](https://github.com/sidd-bme/loci-app/commit/374bbdb2b93fcec60df628a4729f8a6899c6f339)

In the 3D viewer, a saved box reopened on both an authored volume and a CC0 kidney fixture. All three orthogonal planes returned the expected crop bytes and Locate selected a voxel belonging to the object. A portable CytAssist study reopened with its original folders offline and recovered all eight included files, both sections’ counts and the saved region. [3D region measurement](VIEW08_REGIONS.md) · [Portable spatial studies](CYTASSIST_RESOURCES.md)

Development build 87 source adds exploratory PCA over compatible saved cell
features, a source object gallery for observed quantile ranks, and export and
independent replay of saved paired comparisons. [Study Cells workflows](EXPERIMENT_INTENSITY.md#explore-variation-across-multiple-cell-features)

The checks in this history apply to the named build and fixture. [Development build numbering](DEVELOPMENT_BUILDS.md)

## Previous release: v0.2.0-beta.2

### What changed in beta 2

Try classical segmentation settings on explicit image regions, compare up to three
regions and three settings, and adopt the exact inspected preview. Persistent
channel controls stay above the image. Reproducible gates and named groups retain
complete membership, exact result revisions and export/reopen provenance.

Folder trees, relative-path search, breadcrumbs and folder batch selection make
larger studies easier to navigate. This beta also includes saved compute targets,
recoverable execution, explicit researcher/agent review history, and provisional
RGB review packages that preserve pending review state. See the
[changelog](../CHANGELOG.md), [user guide](USING_LOCI.md), and
[exploration and groups guide](EXPLORATION_AND_GROUPS.md).

### Build and checks

The app was built from clean public source
[`a04d83f`](https://github.com/sidd-bme/loci-app/commit/a04d83f217e67d772ace268c5cbcce70c4879423).
Subsequent release-preparation changes update the agent journey harness and release
documentation; the packaged runtime is unchanged. Local verification used
Node 24.15.0 and Python 3.12.13. Hosted CI was intentionally skipped.

- Typecheck, 16 packaging checks, 1,543 desktop tests and 2,094 engine tests pass
  (13 skips; one expected duplicate-ZIP-member warning). Ruff passes.
- All five packaged core journeys pass on the exact downloadable app: analysis,
  export and reopen; shared workspace controls; field assays; external labels;
  and correction effects with replicate weighting.
- Four additional packaged journeys pass: exploration/groups, folder browsing,
  provisional review packages and agent workbench. Checks include 10,000-member
  groups independent of the plot sample, calibrated mean validation, reusable
  gates with an unavailable unrelated source, unchanged sources and review history,
  unsupported-filesystem rejection, and actual MCP correction/review/export.
- Selected real app captures were visually inspected in dark and Paper themes,
  including narrow layouts and large text. This is engineering inspection, not
  an independent usability study.
- Strict deep ad-hoc signature verification passes. The ZIP reproduces the app
  tree exactly; CRC, both CycloneDX inventories and dependency licences pass.

The first agent journey stopped because a test selector matched both the new
compact channel control and the existing detailed control. The revised harness
checks both controls and the rerun passes on the unchanged app. The verification
record retains the failed attempt and the corrected harness identity.

| Artifact | SHA-256 |
| --- | --- |
| macOS ZIP | `a9c303fca8e804459062bb8be4024c2bd566c18757235f8430400a781c08c01c` |
| Application archive (`app.asar`) | `d68b3bafc9ee9277433521809c88683db525b7191e13c4ecf6659bc3d180b9d5` |
| Frozen engine | `ba8deeef2187ce7a71824bae53be93d818e28b990f35cdf47c9846a6578bf7ae` |

Release assets include [checksums](https://github.com/sidd-bme/loci-app/releases/download/v0.2.0-beta.2/SHA256SUMS.txt),
[app and archive evidence](https://github.com/sidd-bme/loci-app/releases/download/v0.2.0-beta.2/macos-release-evidence.json)
and a [development verification record](https://github.com/sidd-bme/loci-app/releases/download/v0.2.0-beta.2/development-verification.json).

### Beta 2 platform and model notes

- This is an explicitly published **development beta** with an ad-hoc integrity
  signature. It is **unnotarized**. Developer ID trust, a notarization staple and
  independent clean-Mac verification remain unavailable. The trusted-release
  `public_ready` gate remains false. Follow the [installation guide](INSTALLATION.md).
- Cellpose checkpoints are user supplied and never bundled or downloaded
  automatically. See [Cellpose compatibility](CELLPOSE_COMPATIBILITY.md).
- No Windows, Linux or Intel Mac installer is included. See [building Loci](BUILDING.md).

The [capability matrix](CAPABILITY_MATRIX.md) describes supported operations.
Defined fixtures establish engineering checks, not biological accuracy or clinical
suitability. Loci is research software, not intended for diagnosis or patient management.

## Previous release: v0.2.0-beta.1

The [previous beta](https://github.com/sidd-bme/loci-app/releases/tag/v0.2.0-beta.1)
and its evidence remain available. Its ZIP SHA-256 is
`ae6e32327e64ebaecb7c78cff6e4aae5edc52f83794c74b764af4d457fc63e1d`;
its clean build source was `cc24ebcbf69e3ce4bdf7bde7edf8ea198731ad48`.
Those historical checks do not qualify the new beta.

## Previous release: v0.1.0-beta.1

| Archive | SHA-256 |
| --- | --- |
| `Loci-0.1.0-beta.1-darwin-arm64-repack1.zip` (recommended) | `cc0fbf5503cdda76bb1cacd4f050f35fd7af773f8bc430f89b00743029bd0cd0` |
| `Loci-0.1.0-beta.1-darwin-arm64.zip` (original) | `5d1943627605ce40dfba27694a22f03b33884bd42d703a1d49ca054d2f926ece` |

The release record identifies identical application binaries, signatures and
analysis behavior in both archives. `repack1` removes archive-level AppleDouble
metadata. The release also provides `macos-release-evidence-repack1.json`,
`desktop.cdx.json`, `engine.cdx.json` and `dependency-licences.zip`. These recorded
identities refer to the published beta; documentation cleanup does not rebuild
or requalify it. [Release evidence](RELEASE_EVIDENCE.md) describes verification
of the exact app and its dependency inventory.
