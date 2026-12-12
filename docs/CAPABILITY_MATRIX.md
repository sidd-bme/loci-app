# Loci capability matrix

<!-- BEGIN generated capability inventory -->
## Which application can I get?

| Version | Availability |
| --- | --- |
| [**v0.2.0-beta.3 · build 96**](https://github.com/sidd-bme/loci-app/releases/tag/v0.2.0-beta.3) | Apple silicon, macOS 14 or later. Recommended Mac ZIP, ad-hoc signed and unnotarized. |
| [**Windows x64 alpha**](https://github.com/sidd-bme/loci-app/blob/main/docs/RELEASE_STATUS.md) | An unsigned per-user installer on the same release page. Tested in hosted Windows Server 2025 CI. Physical laptop testing remains open. |
| [**Mac Preview · build 99**](https://github.com/sidd-bme/loci-app/releases/tag/v0.2.0-beta.4) | Optional Apple silicon ZIP for macOS 14 or later. Ad-hoc signed and unnotarized. Use a copy of your study. |
| **Linux, Intel Mac and Windows ARM** | No installer in this release. Linux supports the engine and [prepared remote workers](REMOTE_WORKFLOW.md). |
| **Development · build 101** | This source tree. Check the evidence for the exact app, platform and workflow before relying on a development build. |

## Model workflows by version

The recommended Mac beta runs **11 of 15 profiles** after setup.
The Mac Preview runs 15 of 17 profiles after setup. Development source runs **15 of 17**.
**External result** means the model runs elsewhere and Loci opens its output.
Each profile has its own runtime, checkpoint, licence and [platform limits](MODEL_LIBRARY.md).

| Model Zoo profile | Mac build 96 | Source build 101 | Where to start in source |
| --- | --- | --- | --- |
| BioImage.IO 2D Nuclei Boundary ONNX | In Loci | In Loci | Analyze → Use a model |
| CARE for low-light 3D planaria | External result | In Loci | Analyze → 3D restoration |
| Cellpose-SAM v2 | In Loci | In Loci | Analyze → Segment & measure → Cellpose-SAM v2 |
| DynaCell iPSC nuclear virtual stain | In Loci | In Loci | Analyze → Virtual nuclear stain |
| InstanSeg for fluorescence | In Loci | In Loci | Analyze → Nuclei and cells |
| LIVECell for phase contrast | Absent | In Loci | Analyze → Phase-contrast cells |
| Mesmer for multiplex tissue | External result | External result | Analyze → Segment & measure → Import existing labels |
| MindGrab | In Loci | In Loci | Analyze → Brain extraction |
| Mouse Embryo Live 3D boundaries | Absent | In Loci | Analyze → Embryo boundaries |
| Noise2Void 2 for SEM | External result | External result | File → Open images |
| OrganoidTracker 2.0 | External result | In Loci | Analyze → Track over time |
| PlantSeg for Arabidopsis ovules | In Loci | In Loci | Analyze → 3D plant cells |
| PUMA tissue nnU-Net (fold 4) | In Loci | In Loci | Analyze → Epidermis model |
| Spotiflow for live-cell fluorescence | In Loci | In Loci | Analyze → Detected points |
| StarDist Versatile Fluorescence Nuclei | In Loci | In Loci | Analyze → 2D nuclei |
| Tapenade StarDist 3D | In Loci | In Loci | Analyze → 3D nuclei |
| μSAM Light Microscopy Generalist | In Loci | In Loci | Analyze → µSAM box prompt |

## Which operations can an assistant use?

The [CLI](CLI.md) lists **217 named operations** with `loci discover --json`.
The shared action registry defines **47 reads** and **30 tasks**
within that catalog.
These counts describe source contracts. A connected assistant must check its
available MCP tools and [current grants](AGENT_ACCESS.md) before acting.
Opening a model profile grants no access to an image, weights or measurements.

<details>
<summary>Find named actions by workbench tool</summary>

The [workbench guide](../engine/src/loci_engine/workbench_guide.json) links desktop
tools to a subset of operations. Only links with an agent contract appear here.
Dedicated MCP tools have separate rules. For example, counting supplied points
and running a detector are different operations.

| Desktop tool | Read contracts | Task contracts |
| --- | --- | --- |
| Analyze → Detected points | `spotiflow_object_counts` | — |
| Analyze → Epidermis model | `tissue_model_profiles`, `tissue_model_status` | `tissue_model_preview`, `tissue_model_run` |
| Analyze → Fluorescence & field assay | — | `puncta_run`, `colocalisation_run`, `associate_results`, `perinuclear_run`, `spatial_distance_run` |
| Analyze → Nuclear & cell shape | — | `morphometrics_run` |
| Analyze → Preprocess | — | `run_recipe` |
| Analyze → Segment & measure | `cellpose_model_status`, `large_components_preflight` | `classical_run`, `cellpose_preview`, `cellpose_adopt`, `large_components_run` |
| Analyze → Track over time | `organoidtracker_links`, `tracking_result` | `track_results`, `correct_tracks` |
| Analyze → Use a model | `model_list` | `model_preview`, `model_run` |
| Analyze → Workflow builder | — | `workflow_preview`, `workflow_run` |
| Analyze → Wound closure | `wound_closure_preview`, `wound_closure_query` | `wound_closure_save` |
| Annotate → Draw & measure | — | `roi_add` |
| Annotate → Edit labels & ROIs | `correction_info` | `correct_result` |
| Results → Review & export | `describe_result` | — |
| Results → Spatial donor density | `spatial_density_preview`, `spatial_density_query` | `spatial_density_save` |
| Results → Statistics & objects | `population_locate`, `population_query`, `population_gate_evaluate` | — |
| Results → Study & batch | `study_summary`, `intensity_catalog`, `intensity_preview` | — |

</details>
<!-- END generated capability inventory -->

## Recent development checks

- **Build 97, Apple silicon.** CARE Planaria, LIVECell and Mouse Embryo Live 3D
  each ran on a published microscopy example. The saved result reopened without
  the test weights. A separate Cellpose-SAM v2 comparison reproduced the same
  six masks and raw measurements on one BBBC034 crop across the desktop, CLI
  and an explicitly authorized Codex connection.
- **Build 98, Apple silicon.** On a crop of the [published organoid movie](https://doi.org/10.5281/zenodo.13982844),
  the detector reproduced 15 nuclear centers and the original intensities at
  those positions. The model detects positions. [Lineage links](ORGANOIDTRACKER.md)
  come from a separate import.

These checks apply to those examples and builds. A new specimen, operating
system or runtime requires its own evaluation. Model accuracy, clinical use
and reuse rights require separate evidence.

## Earlier package evidence

| Application | Availability and evidence |
| --- | --- |
| **Previous download: v0.2.0-beta.2** | Published 19 October 2026 for Apple silicon on macOS 13 or later. The ZIP is ad-hoc signed and unnotarized. [Published build and checks](RELEASE_STATUS.md#build-and-checks) · [Installation](INSTALLATION.md) |
| **Development · build 79** | The Apple silicon app built from public source `77eccbe` passed five packaged journeys. [Packaged evidence](https://github.com/sidd-bme/loci-app/pull/33) · [Workbench tour](media/tour/README.md) |
| **Development · build 84** | The public-source Apple silicon package at `b8c5110` passed all five core journeys. It adds extended experimental design, plate and population navigation, and side-by-side spatial expression with raw and per-10,000 UMI display. [Packaged scope](RELEASE_STATUS.md#development-history-between-beta-2-and-beta-3) · [Spatial workflow](USING_LOCI.md#inspect-spatial-gene-expression) |
| **Development · build 85** | The Apple silicon package from public source `374bbdb2` passed the five core journeys. It verified image navigation for 54 cells measured on two channels, exact label crops in three orthogonal planes, and portable gene-expression studies with the acquisition folders offline. [Packaged results](RELEASE_STATUS.md#development-history-between-beta-2-and-beta-3) · [Public source tested](https://github.com/sidd-bme/loci-app/commit/374bbdb2b93fcec60df628a4729f8a6899c6f339) |
| **Development · builds 86 and 87** | Build 86 adds polygon gates, explicit replicate pairing and a storage inventory. The build 87 Apple silicon app from public source `27343d39` passed all five core journeys. It reopened a saved PCA with 54 scores, verified five gallery crops against source images, and exported a paired comparison and calibrated 3D regions. [Build 86 scope](https://github.com/sidd-bme/loci-app/pull/42) · [Build 87 checks and fixtures](https://github.com/sidd-bme/loci-app/pull/43) |
| **Builds 89 and 90** | Study Cells can combine fields with indexed measurements and return to any cell in its original image. On Apple silicon, build 90 at `1bb35ca` ran one protocol on two fields with different acquisition channel orders and recovered their original reporter measurements after restart. It also saved and reopened whole-object counts for boxes and calibrated spheres in a 34 MiB label volume. [Per-field channel mapping](WORKFLOWS.md) and [3D region measurements](VIEW08_REGIONS.md) |
| **Build 91** | The Apple silicon package at `b4f3aed` has 14 illustrated model profiles, five with in-app inference and nine with result imports. It reopened 951 Tapenade 3D nuclei, independent nuclear and whole-cell InstanSeg results, and the original and restored SEM images. All five core packaged journeys passed. [Model workflows](MODEL_LIBRARY.md) and [scientific scope](design/MODEL_ZOO_SELECTION.md) |

The study features below describe the current source. The beta and development
checks above apply to their identified packages and fixtures.

## Additional source workflows

The 30 October 2026 tissue distance-band update binds exact object, compartment and declared-boundary
masks on calibrated orthogonal YX grids. The GUI, CLI and scoped MCP action share
the same durable executor; saved distances are available in Statistics & objects.
This is unsigned distance to supplied boundary pixel centers and sampled-area
density, not anatomical boundary inference or tissue thickness. See
[the spatial contract](SPATIAL_DISTANCE_BANDS.md).

Current source also adds compact [donor-density reports](SPATIAL_DONOR_DENSITY.md),
bounded [native workflow composition](WORKFLOWS.md#composed-workflows), retained
spatial mask inspection, and explicit verified Cellpose checkpoint downloads.
The composition supports eight declared native adapters, including prepared
tissue-model adoption, qualified controlled-method execution and terminal
annotation-agreement reports. Tissue inputs require a fresh exact preview;
method runtime and rights requirements remain in force. Arbitrary code execution
is not included. These workflows postdate beta 2. Their technical checks apply to the named fixtures.

Current source adds [object shape, filled-wound closure and observed
trajectory measurements](ASSAY_MEASUREMENTS.md), donor-density plots and editable
SVG figure exports. The assay definitions preserve pixel/physical units, missing
observations, exact source masks and uncertainty flags. Wound reports cover one
declared specimen/sequence; across-specimen wound comparisons remain unsupported.

The optional [epidermis tissue model](TISSUE_MODELS.md) adds exact managed PUMA
import and bounded CPU preview/adoption on declared H&E RGB/RGBA planes. Original
class predictions and scores remain separate from corrected compartment regions.
Full native normalization context, output ROI, source calibration and execution
identity remain explicit. This source route has no independent accuracy claim;
it does not infer a basal boundary, dermis definition or tissue thickness.

[Reusable controlled methods](CONTROLLED_METHODS.md) bind a versioned package to
exact saved labels and ordered raw channels. Native controls import packages,
export input buffers and adopt externally produced outputs with explicit origin.
Local execution requires separately accepted Linux runtime evidence and native
rights review; macOS execution and automatic remote transport are unavailable.
[Annotation agreement](ANNOTATION_EVALUATION.md) freezes selected drawn references
or compares saved masks on an identical grid, with explicit instance/region
semantics, original-ID match tables and undefined scores kept undefined. These
capabilities use existing Analyze/Annotate tools and shared agent actions.

External assistants can publish editable plans and evidence-linked assessments
in the existing agent drawer. Actual execution, agent interpretation and human
review remain separate. Successful composed runs can save reusable definitions;
stopped work requires explicit continuation with current grants and exact retained
checkpoints. These shared interfaces serve the supported life-science image and
volume routes; fluorescence and histology are test examples, not platform limits.
Existing bounded 3D operations remain available, while comprehensive Imaris/FIJI
feature parity and additional 3D workflows are not claimed.

This matrix describes implemented subsets, not biological validation or public
release clearance. The [release status](RELEASE_STATUS.md) records the published
beta artifacts and known limitations. Current source can differ from the beta;
qualification applies only to the exact source and packaged artifact tested.

`Implemented` identifies a code route and interface. `Bounded` identifies finite
reads, memory, grids or supported variants. Source tests, actual packaged GUI
journeys and external qualifications remain separate evidence categories.

## Researcher activation in current source

The source workbench keeps the four task groups (View, Annotate, Analyze and
Results), with clearer first-study guidance, display controls and source/scope
summaries. The optional **Practice: inspect, measure and export** guide navigates
to the existing tools; it does not run analysis or record review for the researcher.
Researcher-facing channel/plane summaries and technical API indices retain their
separate coordinate conventions.

Marker-gate thresholds retain empty, partial and invalid text without replacing
the applied value. Dependent recipe preview, run, save, batch, workflow import,
assistant recipe validation/access grants and remote staging require valid numeric
configuration.
Escape restores the applied value; switching tools retains the draft, while
switching sources discards the uncommitted marker-threshold draft. Remote job
cancellation remains available. These are interface and input-state changes, not
new numerical methods or scientific qualification. Published and staged apps
retain their own exact-build evidence; see [release status](RELEASE_STATUS.md).

## Source and pixel contracts

| Source route | Concrete accepted subset | Axes, samples and dtype | Codec and resource boundary | Explicit refusals or limits |
| --- | --- | --- | --- | --- |
| PNG and JPEG | One local regular, non-symlink file; one frame | Scalar `YX` or interleaved `YXS`; Pillow modes `1`, `L`, `I`, `F`, `I;16*`, `RGB`, or `RGBA`, resolving to bool, uint8, int32, float32, uint16, or uint8 RGB(A) | Pillow decode; the ordinary-image route budgets the complete decode plus the selected output. Native read default 64 MiB, maximum 512 MiB; viewer requests use bounded tiles up to 2,048 pixels per edge, not a navigation boundary | Animated or multiframe files and palette/CMYK or other modes without a lossless native layout are refused. RGB samples are display samples, not biological channels |
| TIFF, BigTIFF and OME-TIFF | One explicitly selected series; stripped or tiled planes; declared pyramid levels | Unique axes drawn from `T,C,Z,Y,X,S`, with X and Y required. `S` is allowed only for 3- or 4-sample RGB(A); scalar operations use canonical `YX` or `ZYX`. Boolean, signed/unsigned integer through 32 bits, and float through 64 bits | Memory-mapped reads where safe, otherwise bounded segment decode. Uncompressed and Deflate/GZIP are covered by native-reader tests; LZW is covered by the accepted frozen-worker baseline. A decoded tile/strip is capped at 64 MiB; a native request is capped at 512 MiB | TIFF orientation other than 1, companion-file pixels, missing or ambiguous planes, non-real values, unsupported photometric modes, inconsistent pyramid T/C/S, and non-finite float selections are refused. Other codecs are not claimed merely because the installed decoder may recognize them |
| Imaris IMS, HDF5 5.5+ layout | One content-detected file with the documented `DataSet/ResolutionLevel N/TimePoint N/Channel N/Data` hierarchy | Native `TCZYX`; arbitrary explicit T, C, Z and pyramid-level selection in the research workbench; scalar channel dtypes follow the native real-number limits above | HDF5 hyperslab reads with no raw chunk cache; a decoded chunk is capped at 64 MiB and the selected native request at 512 MiB | External/virtual HDF5 storage, links, malformed or discontinuous groups, legacy non-HDF5 IMS, and inconsistent per-level/channel layouts are refused. The unified shell uses native planes and full-extent overviews; the legacy adapter is a compatibility path |
| OME-Zarr | Local, non-symlink directory; OME-NGFF 0.4 on Zarr v2; explicit image group and multiscale index when ambiguous | Accepted source layouts: `YX`, `ZYX`, `CYX`, `CZYX`, `TYX`, `TZYX`, `TCYX`, `TCZYX`; canonical `TCZYX`. Numeric scalar boolean, integer, or float through 64 bits | Zarr v2 C/F chunk order, `.` or `/` chunk keys, and compressors `null`, Blosc, zlib 0-9, or gzip 0-9. Default plane budget 64 MiB, maximum 512 MiB; decoded chunk 256 MiB; encoded file 512 MiB; JSON 1 MiB; 250,000 entries; 32 levels; 16 TiB encoded store | OME-NGFF 0.5/Zarr v3, filters, sharding, remote/zip/object stores, custom axes, affine/nonlinear transforms, label images, OMERO rendering, interleaved RGB, and an uninitialized chunk with null fill are refused |
| Aperio SVS and Hamamatsu NDPI | Content-detected, single-file OpenSlide sources with suffix/vendor agreement | Read-only `YXS` uint8 source-device RGB; selected pyramid level and level-0 XY region coordinates | OpenSlide 4.0.1 through `openslide-python` 1.4.6 in the recorded source contract; decoded cache configurable from 1 KiB to 512 MiB; selected request maximum 512 MiB | Other OpenSlide vendors, multi-file slides, DICOM WSI, fluorescence channels, malformed pyramids/calibration/ICC, and regions outside the level-0 extent are refused |
| CZI, ND2 and LIF conversion | One standalone file, pinned Bio-Formats 8.5.0 JAR and explicitly selected Java. Choose one inspected series, contiguous C/Z/T ranges or a single plane, with an optional XY crop | Scalar int8/uint8/int16/uint16/int32/uint32/float32/float64. Stack OME-TIFF preserves source channel order, safe declared names and reported X/Y/Z spacing, uniform time increment, per-plane DeltaT and available stage XYZ with units | Atomic OME-TIFF and provenance. V3 verifies every plane against reader bytes and checks the selected acquisition metadata after reopen. V1 retains tiled Zlib YX output. Up to 4,096 planes per stack, 512 MiB decoded per plane and 1 GiB output, subject to the selected limits | RGB samples and multi-file series are outside the stack profile. Native codec architecture can limit decoding even when inspection succeeds. [Runtime, metadata and verification limits](VENDOR_CONVERSION.md) |
| NIfTI | Contained `.nii` or `.nii.gz`; one real scalar 2D or 3D image; declared spatial units and at least one coded qform/sform | `YX` or `ZYX`; explicit LPS/RAS affine with metre, millimetre or micron header units normalized to millimetres; uint/int through 64 bits and float32/64, finite values only | SimpleITK. Default decoded budget 512 MiB, explicit maximum 8 GiB. A compressed source is budgeted as an eager whole-source decode; an uncompressed source can use a bounded region | Unknown/reserved spatial units, uncoded or invalid anatomical transforms, paired Analyze/NIfTI sidecars, vector/RGB/multicomponent data, dimensions outside 2D/3D, singular/non-finite geometry, and non-real values are refused |
| NRRD | `.nrrd`, or `.nhdr` with one contained relative data file; import requires a 3D volume, explicit LPS/RAS space and millimetre units | Scalar `ZYX`; real integer through 64 bits or float32/64 | SimpleITK; 1 MiB header cap; the same 512 MiB default and 8 GiB maximum decode budget. Compressed encodings are budgeted as eager whole-source decodes | LIST/pattern data, absolute or parent-traversing sidecars, missing spatial units, vector data, and non-3D medical imports are refused |
| DICOM image series | Explicit selection of 2-4,096 conventional single-frame CT Image Storage or MR Image Storage files from one series | Scalar `ZYX` float64 after one consistent rescale; `MONOCHROME1` or `MONOCHROME2`; LPS millimetre geometry | SimpleITK/GDCM; the complete series is decoded and budgeted before a crop, with the same 512 MiB default and 8 GiB maximum | Enhanced/multiframe, SEG/RT, diffusion, ultrasound, RGB/vector, mixed series/frame/modality/SOP/shape/orientation/spacing/rescale, irregular spacing, tilted/laterally shifted stacks, and recursive discovery are refused. Loci makes no de-identification claim |

These limits are safety and working-memory bounds, not performance
recommendations. The common quantitative layer accepts finite real scalar
`YX` or `ZYX` arrays, uses float64 processing, limits one recipe to 32 steps,
and defaults to a 512 MiB operation budget. Native desktop recipes expose an
explicit allowance up to 8 GiB, with an engine estimate and optional recommendation
based on installed RAM. The choice is saved with the recipe and used for preview,
execution and result review. It is not reserved/free memory or a guarantee that a
source fits its separate decoder bounds. Model-operation and native segment/read
limits remain separate; choosing a larger recipe allowance does not bypass them.

**Convert a study image.** For a linked scalar series, **View → Import & conversion
→ Convert image format** writes the entire full-resolution T/C/Z grid to a new
folder as tiled OME-TIFF (BigTIFF when needed) or chunked OME-NGFF 0.4 / Zarr v2.
Independent read-back checks the native dtype, pixel values, channel labels and
declared grid spacing. The adjacent `conversion.json` carries source and output
fingerprints, the full coordinate transform, and recognized timing and stage
positions. Camera settings, display edits, results, proprietary tags, other series
and original pyramids are outside this export. RGB, indexed palettes, mixed
channel dtypes and non-finite samples are refused. [CLI conversion](CLI.md#convert-a-study-image)


## Unified viewing and document contract

- Direct opening creates an owned, recoverable local study only after a source
  selection. Save as snapshots derived state without copying originals. Legacy
  `.loci-project` import verifies immutable working-result packs. Missing or
  unsafe locations remain recoverable; discard affects only an owned managed
  session and supports undo.
- Fit covers the full source extent. Pan/zoom uses automatic pyramid selection,
  a full-extent overview (up to 1,024 pixels per edge) and bounded native tiles.
  A tile is at most 2,048 pixels per edge; 256 MiB bounds aggregate viewer
  working estimates and the derived overview disk cache. The source remains
  accessible beyond any one displayed tile. A dedicated worker/queue coalesces
  reads and rejects stale source/display responses.
- Image-list order is saved as source identities in study workspace state and
  survives refresh and Save as/reopen. Batch channel colors support selected or
  all loaded images, an explicit name/index mapping, non-mutating preview and
  revision-checked apply/undo. They change display state only.
- A/B viewing keeps source-bound T/Z, channels and cameras separate. Display
  matching is temporary; camera linking requires the same source identity and
  pixel grid. Each pane has an independent bounded request-scheduling lane.
- Scalar display uses trustworthy acquisition settings or disclosed defaults.
  Explicit Auto samples a stable full-source basis; navigation never changes
  its range. Interleaved RGB uses an explicit sRGB display policy, applying a
  valid embedded ICC profile once to a display copy. IMS RGB-plane mapping is
  an explicit reversible declaration; three channels alone do not imply RGB.
- Raw volume/MPR uses vtk.js with one to four selected scalar channels, a
  whole-volume context and explicit finer focus, physical geometry,
  orbit/pan/zoom/reset, transfers and clipping. Four-pane mode adds linked
  physical-coordinate slices and per-pane expand/restore. Patient-coordinate
  sources use axial/sagittal/coronal labels; acquisition-only sources use
  XY/XZ/YZ. These resliced display samples are not native measurements. The
  fourth pane switches between volume and intersecting planes; PNG export
  captures the 3D pane and records shading/display state. It requires at least two Z
  planes and orthogonal, unsheared voxel geometry. Interleaved RGB(A) and
  unsupported graphics fail visibly. Each request is capped at a 256-voxel
  target edge and 128 MiB aggregate memory estimate including rendering copies.
  **Open image in 3D…** opens a scalar file directly. The macOS picker also accepts
  an OME-Zarr store. During direct opening, supported multiscale stores can
  supply a temporary first-channel volume and XY slices while full content
  verification proceeds. This preview supports display interaction only.
  The viewer chooses a source level that supplies the
  requested detail in X, Y and Z. For OME-Zarr pyramids, crosshairs and label
  lookups follow the declared level scales and translations. **Detail at
  crosshair** can request a 256 × 256 × 64 voxel field on the native grid.
  The status line identifies the sampling actually delivered.
  Context/focus allocations share that budget. These are algorithmic bounds;
  measured process/GPU memory is recorded separately in qualification evidence.
- Surface is a separate display-only isosurface from an explicit source Z range
  or exact three-dimensional result; label surfaces require an exact segmented
  result. Its scalar grid needs at least two samples on every axis. The display
  edge is 8-96, the declared working budget is 1-512 MiB, and the mesh is
  capped at 20,000 faces after bounded coarsening. Constant data, an out-of-range
  display level and a still-too-complex mesh are refused. A surface is not an adopted
  result, quantitative surface measurement or new segmentation.
- Raw source annotations store pixel-edge coordinates with source hash,
  geometry and T/Z binding. They can be imported/exported independently of a
  segmentation. Current-display PNG export embeds rendering provenance: a
  full-extent sampled overview or a bounded region at its declared pixel grid.
  TIFF16 additionally streams the full level-zero plane or an explicit region
  through 256-pixel tiles with fixed display settings, source re-verification and
  atomic no-overwrite publication. Its 64 GiB output guard and free-space
  preflight do not imply that such a file is fast to produce. Both rendered
  formats exclude annotations and differ from original-value scientific export.
- The existing 2D adaptive watershed remains available with its original eight
  settings. Its normalized algorithm measurements and raw/physical result
  measurements retain their different meanings. Genuine 3D analysis uses the
  separately declared volumetric recipe; it is never a projected cell count.
- A batch freezes all selected source/settings requests before execution.
  Stop leaves pending items durable; Resume continues them and Retry requires
  an explicit action for failed/cancelled items. Selected reviewed results can
  export per-image bundles, a formula-safe image/count summary, or both, with
  identity checks, mirrored relative folders and a final aggregate manifest.

## Study cells and saved distributions

**Results → Study & batch → Cells** captures a stored raw-channel mean and
compartment from one reviewed segmentation per sample-assigned field. A saved
table preserves exact source and result revisions, feature mappings and sample
assignments. The source route supports up to 100 fields and 50,000 objects from
dense results. Table rows and observed points can locate the corresponding
label in the exact field.

The distribution distinguishes numeric zeros, recorded nulls and missing
measurements. Quantiles and hierarchical means use the full saved data. The plot
discloses limits on interactive points and curve steps. Field means contribute
equally within a declared biological replicate, and replicate means contribute
equally within a condition. Unassigned fields remain separately accounted for.
**Export cell table…** publishes the saved rows, hierarchy and provenance with
independent Python and R readers. Portable studies retain the saved table and
require exact source relinking for image navigation. The October beta 2 predates
these source routes.
[Study guide](USING_LOCI.md#organize-studies-compare-intensity-and-export-batches) ·
[Distribution](EXPERIMENT_INTENSITY.md#explore-a-saved-cell-distribution) ·
[Cell table export](EXPERIMENT_INTENSITY.md#export-a-saved-cells-table) ·
[Study interchange](RESEARCH_INTERCHANGE.md)

## Exploration, review and compute boundaries

- Regional classical previews compare at most three settings across three native scalar ROIs, each at most 512 × 512 pixels on the same plane/level. Crop-local counts and clipped areas do not establish whole-image equivalence. Adoption verifies the exact receipt and creates an unreviewed result; saved comparisons are records only.
- Population gates evaluate eligible measured rows, up to 100,000 objects, independently of scatter display sampling. Fixed groups bind exact revisions; reusable gates require compatible metric kinds and units. Log axes exclude nonpositive values and account for missing/non-finite rows. See [Exploration and groups](EXPLORATION_AND_GROUPS.md).
- Folder tree, relative-path search and breadcrumbs organize imported sources. Batch folder selection includes descendants; browsing never changes scientific source identity or the analysis region.
- Provisional review packages contain counts, provenance and boundary-outline PNGs for whole native uint8 RGB planes up to 16 megapixels. They may contain pending revisions and never grant review. Publication requires atomic no-replace directory support. Reviewed scientific exports retain their separate exact-revision gates.
- Append-only review history distinguishes researcher and explicitly delegated agent decisions. A correction starts unreviewed; a researcher can supersede an agent event without erasing it. Legacy human receipts retain their semantics. Review is an assessment, not biological or clinical validation.
- Current source exposes named workflow, exploration, population, study-summary and intensity actions to explicitly authorized agents, with retained previews, exact activity targets and optional Follow. Supported source/method profiles, disclosure grants, job ownership and review authority still apply. Source/result/job targets navigate; other target kinds may expose identity details only. The [agent-access guide](AGENT_ACCESS.md) records these boundaries. Source support or SDK evidence does not qualify a particular external host.
- Saved compute targets support native classical and registered Cellpose tasks, with explicit whole-file transfer and a prepared runtime/model. Target edits affect future runs; existing runs retain their exact execution snapshot. No runtime/model installation or interactive password/MFA setup is provided. See [Remote workflow](REMOTE_WORKFLOW.md).

## What each source can do in the unified workspace

| Source route | Inspect | View | Process or segment | Learned route | Correct and measure | Reviewed export |
| --- | --- | --- | --- | --- | --- | --- |
| PNG/JPEG scalar | Exact file hash, shape, dtype; pixel units (print DPI is not specimen calibration) | Full-extent fit and bounded native tiles; saved display independent of analysis | 2D classical recipe, puncta and descriptive colocalisation | Managed ONNX 2D when the exact channel/scale contract matches; explicitly provisioned Cellpose on a selected 2D plane | On adopted labels: immutable 2D correction and calibrated-or-pixel object/ROI measurement | OME-TIFF/NPY arrays, CSV, methods and manifest; annotations when present |
| PNG/JPEG RGB | Exact file hash and RGB(A) sample semantics | Full-extent RGB display and native tiles; no biological-channel inference | Explicit RGB-derived intensity conversion for classical analysis on uint8/uint16 opaque RGB(A); separate declared H&E/H-DAB separation on uint8 RGB | ONNX rejects RGB components as biological channels. Provisioned Cellpose accepts supported interleaved RGB on an explicit 2D plane | Raw annotations before analysis; derived label correction and RGB-derived or declared stain measurements after analysis | Same research-result package after exact-revision review |
| TIFF/BigTIFF/OME-TIFF scalar | Series, axes, T/C/Z, levels, channel names/dtypes, timing and calibration where present | Full extent and automatic levels; explicit T/C/Z; 1-16 display mappings; max/mean projection; raw volume/MPR and separate bounded display surface | 2D or true 3D classical processing/segmentation; puncta, association, colocalisation, crop/resample and registration | Managed ONNX or provisioned Cellpose on one explicit 2D selection under its own contract | 2D/3D label correction, raw-channel object/ROI measurements and temporal tracking from exact result revisions | OME-TIFF/BigTIFF as required, NPY, CSV, methods, annotations and trajectories |
| IMS scalar | Native research inspection of T/C/Z, levels, names, dtype, timing and physical extents when valid | Same full-extent plane, projection and raw-volume/MPR routes as scalar TIFF; explicit RGB-plane display mapping when declared | Same bounded scalar 2D/3D operations | Same 2D scalar model restrictions | Same result-bound correction and measurement restrictions | Derived outputs only; no write-back to IMS |
| OME-Zarr scalar | Strict tree-content receipt, axes, levels, transforms, channels and codec metadata | Explicit group/multiscale; automatic display level and T/C/Z navigation; projection and raw volume/MPR | Same bounded scalar 2D/3D operations | Same 2D scalar model restrictions | Same result-bound correction and measurement restrictions | Derived outputs only; no OME-Zarr writer in this release |
| SVS/NDPI | Full source hash, vendor, pyramid, MPP and ICC state | Full-extent fit, automatic pyramid transitions and native tiles in level-0 coordinates; stale responses rejected; ICC-transformed copy is display-only | Declared H&E/H-DAB separation, tissue mask and polygon-region analysis on decoded source RGB | No research ONNX mapping from RGB samples; no slide-wide learned inference | Region/object measurements retain source level, downsample and level-0 extent; project correction applies only to an adopted bounded label result | Bounded derived result package and pixel- or calibrated-physical GeoJSON; no whole-slide rewrite |
| Converted CZI/ND2/LIF | Original file and runtime fingerprints, series, C/Z/T scope and XY crop. Verify the derived OME-TIFF on import | Scalar OME-TIFF navigation across the converted C/Z/T extent, including single-plane YX. V3 retains reported plane times and stage positions with an unspecified pixel anchor after cropping | Native scalar 2D operations on selected planes and bounded 3D operations on converted Z stacks | Same scalar OME-TIFF model, channel, scale and domain requirements | Result-bound correction and measurement on the converted grid | Reviewed results and portable studies retain the exact conversion derivation. Portable relink verifies the derived OME-TIFF fingerprint |
| NIfTI/NRRD scalar | Exact ordered source identity, dtype, finite geometry and runtime | Full-extent XY fit, bounded native pixels, max/mean Z projection, raw volume/MPR and separate display surface | 2D selection or 3D classical operations, registration and physical-grid resampling | Managed ONNX only on an explicit 2D scalar selection with a compatible or explicitly overridden scale contract | 2D/3D label correction and mm-based measurements on adopted results | 3D LPS/RAS image and labels as `.nii.gz`, plus NPY/CSV/methods/manifest; embedded `.nrrd` is available through the engine export API |
| Conventional CT/MR DICOM series | Path-redacted series facts, ordered manifest identity and LPS geometry | Full-extent plane/projection and raw volume/MPR after the budgeted full-series decode | Same scalar processing, segmentation, registration and resampling; no clinical preset or diagnosis | Same explicit 2D ONNX restriction; no DICOM-specific model claim | Result-bound correction and mm-based measurement | Derived NIfTI package; no DICOM export and no de-identification claim |

The research workbench does not silently promote a raw source into a result.
Processing, segmentation, registration, model adoption, correction, annotation
import, tracking, and remote attachment create immutable derived revisions.
Raw annotation records are independent source-bound derived state. Label
corrections and result ROI measurements operate on an exact adopted revision.
Scientific result export requires an exact-revision authorized review receipt and
rechecks source, reference, result and artifact identities before atomic
publication.

## Learned analysis routes

| Route | Current contract | Restrictions and qualification state |
| --- | --- | --- |
| Managed ONNX research package | Native `loci-model.json` or a narrow BioImage.IO 0.5 adapter; one static float32 `BCYX` input and output, batch 1, semantic 2D probability on the same grid, declared channels/scale, halo-cropped tiling, embedded hashed reference tensors; CPU ONNX Runtime only | Local plain-file package, no URLs, external ONNX data, Python/pickle, control flow, dynamic spatial shapes, arbitrary preprocessing, implicit resampling or silent scale substitution. Package maximum 1 GiB, model 512 MiB, reference file 256 MiB, 64 files, 64M tensor elements, 20,000 graph nodes, working budget 1 MiB-8 GiB. Technical compatibility, scientific validation and usage rights remain separate. The public Zenodo package evidence is exact-artifact compatibility, not biological validation |
| Cellpose-SAM interoperability | Cellpose 4.2.1.1 with one exact, separately provisioned `cpsam` or `cpsam_v2` checkpoint; explicit 2D selection in the unified workspace and an explicit CPU/CUDA task in the remote workflow | No bundled or silent checkpoint download. The remote route accepts one selected 2D plane from a registered plain file and requires the exact managed checkpoint on the remote runtime. MPS is local only; remote is CPU/CUDA. Fallback must be authorized and recorded. Commercial use remains on hold pending written training-lineage clarification. Output is review-required and unvalidated |

The native-manifest and BioImage.IO descriptions share the same ONNX runtime
route; they are two package-description paths, not two independent inference
engines. For other inference and import workflows, see the
[Model Zoo comparison](#model-workflows-by-version). The unseen-package test exercises technical adapter generality. Historical
package checks of public ONNX and Cellpose artifacts retain their identified
build scope; current reruns belong in the qualification record. None establishes
biological accuracy or supplies missing model/training-data rights.

## Correction, measurement and interchange limits

- Label arrays are non-negative integers and persisted as `uint32`; zero is
  background. Correction supports brush paint/erase, polygon add/replace,
  merge, delete and 2D/3D watershed split. One call accepts 1-64 operations,
  polygons up to 4,096 points, strokes up to 1,024 points and up to 32 seeds.
- Measurements use the exact source or registered-derived scalar values on the
  result grid. Physical units are reported only from a declared calibration;
  otherwise results remain in pixels. No stain, fluorophore, phenotype,
  interaction, viability, diagnosis or accuracy is inferred.
- Manual epidermal thickness stores two-endpoint transects on one native T/Z
  plane, physical calibration when available, per-transect boundary/orientation/
  exclusion rules and reviewer state. CSV preserves that saved protocol. Ridge-base
  and suprapapillary classes remain distinct. This manual tool does not derive
  its boundaries from the optional tissue-class prediction or establish that a
  drawn transect is a validated minimum/maximum.
- The fluorescence field assay measures unthresholded target-channel signal in
  a reviewed native-plane ROI, explicit background and reviewed nuclei counts.
  Preview/QC and an explicit reviewed result route retain source/plane/settings
  provenance. This is a field-level signal-per-nucleus proxy; it
  does not delineate individual cell membranes, establish specificity, assign
  biological replicates or establish a validated treatment effect.
- GeoJSON uses Loci's explicitly non-geographical voxel/world profile. ImageJ
  import accepts only a Loci-authored, identity-bound single-plane XY polygon.
  Annotation import accepts at most 1,000 polygons and creates a new unreviewed
  result revision.
- Study interchange copies project records and content-addressed derived NPY
  arrays, but never raw images, source locators, managed model packages, remote
  credentials or active execution state. Imported sources are `relink-required`
  until an exact local file, store or series matches the recorded identity.
- Saved study comparisons bind exact result/source/review/metadata identities,
  preserve exclusions and use biological-replicate means. The current UI
  compares area/volume (`measure`) only, within compatible source selections,
  geometry, methods, units and study scope; it supplies no p-values. Immutable
  comparison receipts survive portable import and can be inspected before raw
  sources are relinked. Object counts and intensities are not silently reported
  under an area unit.
- A research export contains exact NPY arrays; derived OME-TIFF or NIfTI when
  applicable; object, puncta, association, ROI or trajectory records; executed
  methods; result/review receipts; and an integrity manifest. It never includes
  the raw source.

## Known unsupported variants

The current contract does not include arbitrary vendor-reader installation,
OME-NGFF 0.5/Zarr v3, DICOM WSI or enhanced/multiframe/SEG/RT/diffusion series,
whole-slide learned inference, slide-wide publication rendering, multi-series vendor
batch conversion, arbitrary external ImageJ ROIs, RGB components as biological channels,
model-provided executable code, nonlinear/deformable registration, stitching,
deconvolution, filament tracing, biological lineage inference, or in-product
model training/adaptation. See the format-specific documents for narrower
refusals, the [release contract](RELEASE_CONTRACT.md) for the adopted method set,
and [release status](RELEASE_STATUS.md) for published beta limitations and remaining
release gates.

## Keeping the matrix current

Run `python3 scripts/capability_matrix.py --write` from the repository root
after changing the development number, Model Zoo or action catalog. Review
the resulting diff. The script updates only the marked inventory. Use
`python3 scripts/capability_matrix.py --check` to check for drift.

The download column uses a frozen projection of the published model guide.
When preparing a new release, check the published artifacts, update the
version, platform notes and profile snapshot in the script, then verify
the snapshot from a checkout with the public tag.

```sh
git show v0.2.0-beta.3:engine/src/loci_engine/model_guide.json |
  python3 scripts/capability_matrix.py --check --release-guide -
```
