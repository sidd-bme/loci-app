# Loci capability matrix

Use this page to choose an image-opening route, find a research workflow and
check which application was tested. Start with the
[worked study](USING_LOCI.md#first-study-with-synthetic-shapes) for the complete
sequence from opening an image to reopening a reviewed result.

<!-- BEGIN generated capability inventory -->
## Which application can I get?

| Version | Availability |
| --- | --- |
| [**Mac Preview · build 177**](https://github.com/sidd-bme/loci-app/releases/tag/v0.2.0-beta.6) | Apple silicon, macOS 14 or later. Ad hoc signed and unnotarized. Try a study copy. |
| [**v0.2.0-beta.3 · build 96**](https://github.com/sidd-bme/loci-app/releases/tag/v0.2.0-beta.3) | Apple silicon, macOS 14 or later. Earlier Mac ZIP, ad hoc signed and unnotarized. |
| [**Microsoft Store · build 177**](https://apps.microsoft.com/detail/9N9HLLK187WN) | Windows x64. The Store manages signing and updates. |
| [**Windows x64 beta 5 · build 116**](https://github.com/sidd-bme/loci-app/blob/main/docs/RELEASE_STATUS.md) | Unsigned per-user installer. Tested on Windows 11 x64 and in hosted Windows CI. |
| [**Mac Preview · build 99**](https://github.com/sidd-bme/loci-app/releases/tag/v0.2.0-beta.4) | Earlier Apple silicon ZIP for macOS 14 or later. Ad-hoc signed and unnotarized. Use a copy of your study. |
| **Linux, Intel Mac and Windows ARM** | No installer in this release. Linux supports the engine and [prepared remote workers](REMOTE_WORKFLOW.md). |
| **Development · build 177** | This source tree. Check the evidence for the exact app, platform and workflow before relying on a development build. |

## Model workflows by version

Mac build 96 runs **11 of 15 profiles** after setup.
Windows build 116 and Mac build 99 each run 15 of 17 profiles after setup.
Mac Preview build 177 and Microsoft Store 1.0.177.0 offer 91 choices across 45 groups.
The source inventory lists local workflows for **77 of 79**.
**External result** means the model runs elsewhere and Loci opens its output.
Each profile has its own runtime, checkpoint, licence and [platform limits](MODEL_LIBRARY.md).

| Model Zoo profile | Mac build 96 | Source build 177 | Where to start in source |
| --- | --- | --- | --- |
| AxonDeepSeg rat nerve | Absent | In Loci | Analyze → Image models |
| BioImage.IO 2D Nuclei Boundary ONNX | In Loci | In Loci | Analyze → Use a model |
| CARE for low-light 3D planaria | External result | In Loci | Analyze → 3D restoration |
| Cellpose-SAM v2 | In Loci | In Loci | Analyze → Segment & measure → Cellpose-SAM v2 |
| CochleaNet inner hair cells | Absent | In Loci | Analyze → Image models |
| CochleaNet inner hair cells — lower resolution | Absent | In Loci | Analyze → Image models |
| CochleaNet ribbon response | Absent | In Loci | Analyze → Image models |
| CochleaNet spiral ganglion neurons | Absent | In Loci | Analyze → Image models |
| CochleaNet spiral ganglion neurons — lower resolution | Absent | In Loci | Analyze → Image models |
| CoCoMASLD collagen | Absent | In Loci | Analyze → Image models |
| CoCoMASLD tissue | Absent | In Loci | Analyze → Image models |
| DeepD3 16F (94 nm) | Absent | In Loci | Analyze → Image models |
| DeepD3 16F (mixed) | Absent | In Loci | Analyze → Image models |
| DeepD3 32F (94 nm) | Absent | In Loci | Analyze → Image models |
| DeepD3 32F (mixed) | Absent | In Loci | Analyze → Image models |
| DeepD3 8F (94 nm) | Absent | In Loci | Analyze → Image models |
| DeepD3 8F (mixed) | Absent | In Loci | Analyze → Image models |
| DeepProfiler Cell Painting | Absent | In Loci | Analyze → Image models |
| DnCNN for Gaussian noise | Absent | In Loci | Analyze → Image models |
| DynaCell iPSC nuclear virtual stain | In Loci | In Loci | Analyze → Virtual nuclear stain |
| EM mitochondria 2D | Absent | In Loci | Analyze → Image models |
| Fixed mouse embryo | Absent | In Loci | Analyze → Image models |
| GAT enteric neurons (Hu) | Absent | In Loci | Analyze → Image models |
| GelGenie Fine-tuned | Absent | In Loci | Analyze → Image models |
| GelGenie Universal | Absent | In Loci | Analyze → Image models |
| GoNuclear | Absent | In Loci | Analyze → Image models |
| InstanSeg brightfield nuclei | Absent | In Loci | Analyze → Image models |
| InstanSeg for fluorescence | In Loci | In Loci | Analyze → Nuclei and cells |
| LIVECell for phase contrast | Absent | In Loci | Analyze → Phase-contrast cells |
| Mesmer for multiplex tissue | External result | External result | Analyze → Segment & measure → Import existing labels |
| MindGrab | In Loci | In Loci | Analyze → Brain extraction |
| MitoEM mitochondria 3D | Absent | In Loci | Analyze → Image models |
| MitoSegNet | Absent | In Loci | Analyze → Image models |
| MorphoGraphX plant boundaries 2D | Absent | In Loci | Analyze → Image models |
| MorphoGraphX plant boundaries 3D | Absent | In Loci | Analyze → Image models |
| MorphoGraphX plant boundaries 3D Fine | Absent | In Loci | Analyze → Image models |
| MorphoGraphX plant boundaries 3D Light | Absent | In Loci | Analyze → Image models |
| Mouse Embryo Live 3D boundaries | Absent | In Loci | Analyze → Embryo boundaries |
| MultiResUNet for bacterial cells | Absent | In Loci | Analyze → Image models |
| MultiResUNet for mitochondria | Absent | In Loci | Analyze → Image models |
| MultiResUNet for nuclei | Absent | In Loci | Analyze → Image models |
| N2V2 for SEM | Absent | In Loci | Analyze → Image models |
| NAFNet for nuclei | Absent | In Loci | Analyze → Image models |
| NAFNet for Planaria | Absent | In Loci | Analyze → Image models |
| NAFNet for Poisson–Gaussian noise | Absent | In Loci | Analyze → Image models |
| NAFNet for Tribolium | Absent | In Loci | Analyze → Image models |
| Nimbus V1 | Absent | In Loci | Analyze → Image models |
| Noise2Void 2 for SEM | External result | External result | File → Open images |
| Noise2Void for actin | Absent | In Loci | Analyze → Image models |
| Noise2Void for mouse nuclei | Absent | In Loci | Analyze → Image models |
| Noise2Void for SEM | Absent | In Loci | Analyze → Image models |
| OrganoidTracker 2.0 | External result | In Loci | Analyze → Track over time |
| Pancreatic phase contrast U-Net | Absent | In Loci | Analyze → Image models |
| PlantSeg for Arabidopsis ovules | In Loci | In Loci | Analyze → 3D plant cells |
| PlantSeg lateral root | Absent | In Loci | Analyze → Image models |
| PlantSeg ovule nuclei | Absent | In Loci | Analyze → Image models |
| PlantSeg ovule walls | Absent | In Loci | Analyze → Image models |
| PlantSeg ovules 2D | Absent | In Loci | Analyze → Image models |
| PlantSeg stem 2D | Absent | In Loci | Analyze → Image models |
| PlantSeg stem 3D | Absent | In Loci | Analyze → Image models |
| Platynereis cell boundaries | Absent | In Loci | Analyze → Image models |
| Platynereis nuclei | Absent | In Loci | Analyze → Image models |
| PUMA tissue nnU-Net (fold 4) | In Loci | In Loci | Analyze → Epidermis model |
| ResUNet++ for bacterial cells | Absent | In Loci | Analyze → Image models |
| ResUNet++ for mitochondria | Absent | In Loci | Analyze → Image models |
| ResUNet++ for nuclei | Absent | In Loci | Analyze → Image models |
| Root Foundation Model | Absent | In Loci | Analyze → Image models |
| Scratch U-Net | Absent | In Loci | Analyze → Image models |
| scSplit Golgi and SOX2 | Absent | In Loci | Analyze → Image models |
| scSplit microtubules and centromeres | Absent | In Loci | Analyze → Image models |
| Spotiflow for live-cell fluorescence | In Loci | In Loci | Analyze → Detected points |
| StarDist Versatile Fluorescence Nuclei | In Loci | In Loci | Analyze → 2D nuclei |
| StarDist versatile H&E | Absent | In Loci | Analyze → Image models |
| StructN2V for Convallaria | Absent | In Loci | Analyze → Image models |
| SubCellSeg 3D | Absent | In Loci | Analyze → Image models |
| Tapenade StarDist 3D | In Loci | In Loci | Analyze → 3D nuclei |
| Trackastra | Absent | In Loci | Analyze → Tracking |
| TRAILMAP | Absent | In Loci | Analyze → Image models |
| μSAM Light Microscopy Generalist | In Loci | In Loci | Analyze → µSAM box prompt |

## Which operations can an assistant use?

The [CLI](CLI.md) lists **253 named operations** with `loci discover --json`.
The shared action registry defines **51 reads** and **45 tasks**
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
| Analyze → 2D nuclei | — | `stardist2d_segment` |
| Analyze → 3D nuclei | — | `tapenade_segment` |
| Analyze → 3D plant cells | — | `plantseg_segment` |
| Analyze → 3D restoration | — | `care_planaria_restore` |
| Analyze → Brain extraction | — | `mindgrab_preview` |
| Analyze → Detected points | `spotiflow_object_counts` | `spotiflow_preview`, `spotiflow3d_run`, `puncta_run` |
| Analyze → Embryo boundaries | — | `embryo_boundary_predict` |
| Analyze → Epidermis model | `tissue_model_profiles`, `tissue_model_status` | `tissue_model_preview`, `tissue_model_run` |
| Analyze → Fluorescence & field assay | — | `puncta_run`, `colocalisation_run`, `associate_results`, `perinuclear_run`, `spatial_distance_run` |
| Analyze → Image models | `nimbus_score`, `cell_painting_profile` | `specialist_predict` |
| Analyze → Nuclear & cell shape | — | `morphometrics_run` |
| Analyze → Nuclei and cells | — | `instanseg_segment` |
| Analyze → Phase-contrast cells | — | `livecell_segment` |
| Analyze → Preprocess | — | `run_recipe` |
| Analyze → Segment & measure | `cellpose_model_status`, `large_components_preflight` | `classical_run`, `cellpose_preview`, `cellpose_adopt`, `large_components_run` |
| Analyze → Track over time | `organoidtracker_links`, `trackastra_compare`, `tracking_result` | `organoid_positions_preview`, `track_results`, `correct_tracks` |
| Analyze → Use a model | `model_list` | `model_preview`, `model_run` |
| Analyze → Virtual nuclear stain | — | `dynacell_preview` |
| Analyze → Workflow builder | — | `workflow_preview`, `workflow_run` |
| Analyze → Wound closure | `wound_closure_preview`, `wound_closure_query` | `wound_closure_save` |
| Analyze → µSAM box prompt | `microsam_prompts` | `microsam_preview`, `microsam_segment` |
| Annotate → Draw & measure | — | `roi_add` |
| Annotate → Edit labels & ROIs | `correction_info` | `correct_result` |
| Results → Details & export | `describe_result` | — |
| Results → Spatial donor density | `spatial_density_preview`, `spatial_density_query` | `spatial_density_save` |
| Results → Statistics & objects | `population_locate`, `population_query`, `population_gate_evaluate` | — |
| Results → Study & batch | `study_summary`, `intensity_catalog`, `intensity_preview` | — |

</details>
<!-- END generated capability inventory -->

## Recent development checks

- **Build 141, Apple silicon.** The [public SUT509 journey](BUILDING.md#check-object-counts-on-the-same-stack)
  checks [spot counts by object](USING_LOCI.md#count-spots-by-object) on one
  XY footprint map and a separate 3D test grid. An independent reader checks
  all 11 assignments on each grid and repeats both exports from the CLI.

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

| Application or platform | Availability and evidence |
| --- | --- |
| **Previous download · v0.2.0-beta.2** | Published **19 October 2026** for **Apple silicon, macOS 13 or later**. The ZIP is ad-hoc signed and unnotarized. The tag points to `6077838` and the app was built from `a04d83f`. Nine packaged journeys passed on the exact app. Developer ID signing, notarization and independent clean-Mac qualification remain open. [Download and release notes][release] · [Tagged verification summary][beta-evidence] · [Installation](https://github.com/sidd-bme/loci-app/blob/v0.2.0-beta.2/docs/INSTALLATION.md) |
| **Development · build 79** | Packaged from public source `77eccbe` and checked on Apple silicon on 28 November 2026. Five core packaged journeys passed. Additional Sidecar checks covered calibrated channel figures and navigation to a saved segmentation disagreement. The workbench tour also includes later development workflows. [Build 79 evidence][build79] · [Workbench tour][tour] |
| **Development · build 85** | The Apple silicon package from public source `374bbdb2` passed all five core journeys. Packaged checks included 54 cells measured on two channels, inspection of exact 3D label crops and a portable CytAssist study reopened offline. [Build 85 evidence][build85] |
| **Development · builds 86 and 87** | Build 86 passed the paired-comparison, calibrated 3D sphere, plate and offline indexed-crop journeys. On Apple silicon, build 87 reopened a researcher-saved PCA, verified all five gallery crops against source pixels and exported a paired comparison and saved 3D regions. [Build 86 scope](https://github.com/sidd-bme/loci-app/pull/42) · [Tested public source](https://github.com/sidd-bme/loci-app/commit/27343d39a0dc3981f0317168e11c41a20f6370fa) |
| **Windows x64 development installer** | A separately built unsigned per-user installer was tested on a Windows Server 2025 runner. Checks covered installation and uninstall, microscopy correction/export/reopen, an installed ONNX nuclei workflow, software-rendered kidney MPR, and a frozen-worker Aperio crop. Hardware graphics qualification remains open. Windows PyTorch runs on CPU. Full-resolution study conversion, advanced export and µSAM handoff preparation have additional directory-publication limits. [Windows installer checks][win-install] · [ONNX and MPR checks][win-imaging] · [Build guide](BUILDING.md#local-windows-x64-qualification-package) |

The workflow and format tables retain the original **October beta 2** checks
for comparison. The [current downloads](#which-application-can-i-get) have
separate release records. A missing check leaves that variant unverified.

## Research workflows

For the worked examples below, BBBC039 supplies two microscope fields with 172 measured objects and unknown biological replicate assignments. A separate authored five-field study tests an explicit replicate pairing. The two CytAssist tissue sections have independent image coordinates, even when a barcode string is shared. [Cell measurements](EXPERIMENT_INTENSITY.md) · [Spatial coordinates and units](CYTASSIST_RESOURCES.md#coordinates-and-expression-units)

| Task | Source workflow and limits | Historical beta.2 checks | Development package or other evidence |
| --- | --- | --- | --- |
| Inspect plate measurements | [Compare wells](USING_LOCI.md#inspect-a-plate-and-compare-wells) in one Gen5 3.x kinetic absorbance profile, two Kaleido profiles and one SparkControl V2.3 endpoint layout. Missing and overflow stay distinct. No automatic blank correction, replicate grouping or curve fit. | Added after the October beta. | [Private Mac 134 check](BUILDING.md#check-a-public-plate-study) covers 96 and 384 wells, 13 recorded rounds, a conflicting header, exact relink, CLI replay and independent CSV and SVG readback. [Mac 140](BUILDING.md#check-a-multi-signal-plate) adds 11 signal blocks, two exports and scoped access. |
| Compare instrument readings | [Data Analysis](USING_LOCI.md#compare-instrument-readings) accepts a NanoDrop One nucleic-acid summary, 10 mm spectral blocks or an exact pair. It separates reported values from ratios of exported points. No purity call, implied replicate assignment or inferred link to an image. | Added after the October beta. | Private Mac 133 reopened a saved pair, moved to unchanged copies, rejected an altered ZIP and reproduced a comparison through the desktop and CLI. [Public-file check](BUILDING.md#check-a-public-instrument-study) |
| Compare study cells across fields | Select reviewed fields and a stored channel measurement. A saved table retains object, field, revision and replicate identities. Rows, plots and saved population members locate the source object. | Added after the October beta. | Build 86 reopened the 172-row BBBC039 table and a 171-row correction. Python and R readers verified the exports. The authored pairing reproduced means of 6 and 4 and a comparison-minus-reference difference of −2. [Cell workflows](EXPERIMENT_INTENSITY.md) |
| Query gene counts on tissue | Register the hires image, H5 matrix, barcode coordinates and scale factors for a Space Ranger 2 CytAssist FFPE section. Inspect raw UMIs or per-10,000 expression with the per-spot denominator. | Added after the October beta. | Build 85 reopened both sections with their original acquisition folders offline. A shared barcode recovered 101 and 111 raw UMIs at different image positions. [Portable spatial studies](CYTASSIST_RESOURCES.md) |
| Review a cell boundary | Open an intact supported XOA 3.0 ZIP. Compare one proposed 2D mask with the original. Trace the changed assignments, including exclusions. Partial cells are read-only. [Guide](USING_LOCI.md#review-a-cell-boundary) | Added after the October beta. | Private Mac 129 checked one [public mouse-brain acquisition](CYTASSIST_RESOURCES.md#full-section-and-boundary-comparison). The independent reader matched the original sparse matrix. A saved comparison reopened with both masks and the same 37 moved detections. No biological adjudication. |
| Open, inspect and save a study | Open local images, folders or stores, then save a named `.loci-study`. Originals stay in place. Reopen from **Recent work** and use **Relink exact source** if bytes moved. Folder browsing, persistent display, bounded tiles and independent A/B views share the same study. Camera linking requires the same source and grid. [Open and recover](USING_LOCI.md#start-save-and-return) · [Display](USING_LOCI.md#view-images-and-set-display) | Folder navigation, persistent channel controls, A/B guardrails, study save and clean reopen checked. | Build 79 core suite checked study save and reopen. Drag-out navigator, Display and Preprocess were checked on earlier Apple silicon development packages. [Workspace checks](https://github.com/sidd-bme/loci-app/pull/23) |
| Inspect a stack in 3D | **Explore in 3D** opens up to four scalar channels in a full-extent sampled overview with linked MPR and bounded native detail. Requires at least two Z planes and an orthogonal, unsheared grid. Use acquisition XY/XZ/YZ or patient orientation as the source permits. A separate bounded isosurface is for visual inspection. [Volume controls](USING_LOCI.md#inspect-scalar-volumes-and-mpr) | Core journey checked 3D display and analysis on synthetic calibrated TIFF and medical fixtures. | Build 79 core journey repeated the synthetic checks. Earlier Apple silicon packages separately checked direct multiscale OME-Zarr opening, native embryo detail and graphics recovery. [Volume evidence][volume] |
| Preprocess and segment | **Preprocess** and **Analyze → Segment & measure** support finite scalar YX planes and explicit ZYX volumes. Choose a native region and channel. **Keep processed image** saves a filtered result locally without segmenting it. Classical options include thresholding, connected components and watershed. Regional exploration compares up to three settings on three ROIs of at most 512 × 512 each. Adopt an exact preview or run a separate whole-image recipe. [Analysis guide](USING_LOCI.md#run-practical-analysis-workflows) · [Exploration and groups](EXPLORATION_AND_GROUPS.md) | Classical 2D and native 3D results, exact regional preview adoption, and folder batch selection checked. | Build 79 core suite checked classical workbench and batch fixtures. Ordered preprocessing has separate source and earlier package evidence. [Preprocessing and converter checks][converter] |
| Run an optional learned model | **Use a model** accepts a managed static float32 BCYX 2D CPU ONNX model via a Loci manifest or a supported BioImage.IO 0.5 package. Cellpose 4.2.1.1 uses one provisioned `cpsam` or `cpsam_v2` checkpoint on a selected 2D scalar or supported RGB plane. Model inputs and raw measurement channels have separate grants. [Learned analysis routes](#learned-analysis-routes) | Checkpoints are separately provisioned. The release lists no standalone real-specimen inference journey for these model profiles. | Build 79 checked navigation to an existing ONNX result in a saved comparison. Build 78 checked a provisioned Cellpose-SAM v2 preview, adoption, correction and raw-channel readback on one BBBC034 crop on Apple silicon. [Build 78 checks][build78] |
| Bring in external results | **Import existing labels** binds integer YX or supported ZYX IDs to an exact source selection. Supported µSAM handoff, StarDist, Mesmer and PlantSeg profiles describe the native grid needed for return. Open CARE-restored TIFF separately or import a supported OrganoidTracker v1 `.aut` graph on an aligned 3D time series. [External labels](EXTERNAL_LABELS.md) · [Model Zoo](MODEL_LIBRARY.md) · [Lineage import](ORGANOIDTRACKER.md) | A synthetic external-label journey checked native alignment, original IDs, correction, measurement, export and reopen. | Build 79 repeated the core external-label journey. Earlier Apple silicon checks cover CARE display and a published OrganoidTracker graph, including reopen. Those journeys used externally produced results. [Earlier microscopy workflows][build77] |
| Measure objects and review populations | **Statistics & objects** reports area/volume, raw intensity and ROI/object measurements on the exact result grid. Gates evaluate eligible rows independent of plot sampling, up to 100,000 objects. Fixed groups bind exact revisions. Compartments, puncta, colocalisation, field-assay signal per nucleus and timed-label tracking each have distinct inputs and definitions. [Quantification](QUANTIFICATION.md) · [Populations](OBJECT_POPULATIONS.md) | Field-assay and calibrated external-label measurements checked. Exploration and groups checked saved gates, a 10,000-member group, export and reopen. | Build 79 core suite repeated field assays and calibrated measurements. Specialist assay and spatial routes have their own evidence. [Assays](ASSAY_MEASUREMENTS.md) · [Distance bands](SPATIAL_DISTANCE_BANDS.md) · [Donor density](SPATIAL_DONOR_DENSITY.md) |
| Correct, compare and review | **Edit labels & ROIs** creates a new revision. Zero is background and retained IDs are `uint32`. Supported controls include painting/erasing, polygon replacement, merge/delete and bounded watershed split. Review is attached to the exact revision. Comparison reports distinguish replicate-level effects from object-level summaries and mask agreement. [Correction effects](CORRECTION_EFFECTS.md) · [Annotation agreement](ANNOTATION_EVALUATION.md) | Core journeys checked corrections, exact review, correction effects with replicate weighting, export and reopen. Agent/researcher review history was checked separately. | Build 79 checked first-click selection and camera navigation to the correct source object in a saved ONNX/classical disagreement on BBBC039. [Build 79 evidence][build79] |
| Align images or exchange annotations | **Register & resample** records the transform and output grid as derived state. Source annotations carry the original fingerprint and T/Z coordinates. Annotation exchange supports a defined voxel/world GeoJSON profile and a Loci-authored single-plane XY ImageJ ROI, with a new unreviewed revision on result import. [Registration](REGISTRATION.md) · [Annotation interchange](ANNOTATION_INTERCHANGE.md) | No separate registration or annotation-interchange journey is listed for the ZIP. | The public source contracts and tests cover declared transforms, grid preservation and annotation round trips. |
| Export data, figures or a portable study | **Details & export** publishes exact reviewed findings as NPY, derived OME-TIFF or NIfTI where applicable, CSV, methods and an integrity manifest. **Export rendered image** saves the display as PNG or tiled TIFF16, including a supported channel-and-merge layout in build 79. Provisional RGB packages retain pending review state. Portable studies retain derived records and require exact relinking of original pixels. [Result export](SCIENTIFIC_DATA_EXPORT.md) · [Figures](CHANNEL_FIGURES.md) · [Study interchange](RESEARCH_INTERCHANGE.md) | Reviewed export, reopen and portable correction-report restoration checked. A separate check covered provisional RGB counts and native outlines. The channel-and-merge figure layout came later. | Build 79 core export checks passed. Independent readback matched 576,576 positions in each of three panels on both PNG and TIFF16 for a BBBC034 field. A changed pixel and a changed scale pitch each failed verification. [Figure evidence][build79] |
| Work with an assistant | **Connect an assistant** prepares a host workspace. A scoped MCP session can inspect granted images, propose plans or run supported actions. Grants constrain the source, region, channels and tools. Model execution, preview adoption, egress and review use their own permissions. Registration and some 3D operations are available through desktop tools. [Assistant guide](AGENT_ACCESS.md) · [Workflows](WORKFLOWS.md#composed-workflows) | The packaged agent-workbench journey checked MCP correction, review and export. The current host handoff UI came later. | Earlier Apple silicon checks used real Codex and Antigravity CLIs for synthetic jobs. In build 86, the generated stdio connection read the 172-row table and refused a different table and a subsequent read after revocation. Build 97 separately checked the Cellpose workflow above. [Host evidence][build78] · [Saved table grants](AGENT_ACCESS.md#read-a-saved-cells-table-with-an-assistant) |
| Send a job to prepared compute | **Settings → Compute** saves an SSH target. Supported classical CPU and provisioned Cellpose CPU/CUDA tasks have explicit whole-file transfer, even for a crop. Job Center recovers the same run. Attached results still require review. Experimental assistant access is limited to one human-prestaged classical CPU run with action-specific grants. [Remote workflow](REMOTE_WORKFLOW.md) · [Remote results](REMOTE_RESULTS.md) | Release notes list saved targets and recoverable execution. The published verification record provides no live scheduler check for this ZIP. | The build 80 Mac app recovered the same free-queue classical CPU request on a prepared cluster after restart. Independent readback matched 13 components and all 208 numerical fields. |

## Source and pixel contracts

Open a supported source directly to work on its native grid. Use conversion for
the listed proprietary formats or to create a verified copy of a supported
scalar study image. **X/Y** are image axes, **Z** is depth, **C** is acquired
channel, **T** is time and **S** is an interleaved colour sample such as RGB.
Display colour and pyramid sampling stay separate from native intensity
measurements. Report physical lengths, areas or volumes only when the relevant
spacing is declared. Time and stage position remain separate metadata fields.
[Coordinate conventions](NATIVE_COORDINATES.md)

| Input and route | Supported subset and calibration in source | Codec, resource or variant boundary | Historical beta.2 checks |
| --- | --- | --- | --- |
| **PNG / JPEG · native** | One frame, scalar YX or RGB/RGBA YXS in a supported Pillow layout. Grayscale PNG can retain 16-bit values. Use pixel units for print-density-only metadata. | Complete decode plus selected output counts against the budget (64 MiB default, 512 MiB maximum). Indexed, CMYK and multiframe inputs are refused. | Pixel-unit behavior is documented in the [beta changelog][beta-changelog]. The release receipt does not enumerate every ordinary-image mode. |
| **TIFF / BigTIFF / OME-TIFF · native** | Select one series and level. Unique axes from TCZYXS with X/Y required. Scalar boolean, integers through 32 bits, floats through 64 bits, or 3/4 interleaved RGB(A) samples. Keep explicit OME X/Y/Z spacing, timing and plane positions when valid. | Orientation 1, consistent photometric layout and pyramid axes, contained pixels. Mapped or bounded tiled/strip decode (64 MiB per decoded segment, 512 MiB per request). Native tests cover uncompressed and Deflate. LZW RGB has a separate frozen-worker fixture. | Anisotropic TCZYX OME-TIFF and H-DAB RGB TIFF in the core workbench check. Separate variant checks for BigTIFF pyramids and LZW are unrecorded in the beta journey summary. |
| **Indexed TIFF · native colour** | Supported single-sample 8/16-bit indices and a valid 16-bit TIFF colour map. Decode the selected plane/level to RGB; palette indices have no scalar scientific meaning. | Palette precision, page layout and decode budgets are enforced. Display and colour-aware export follow their declared profile. Scalar conversion and raw scalar measurement do not use the indices. | Indexed TIFF package check unrecorded. |
| **Imaris IMS · native** | Modern content-identified HDF5 5.5+ image layout with one primary TCZYX image, explicit T/C/Z and pyramid level. Valid acquisition extents supply spacing and supported metadata supplies channel display and timing. | Bounded hyperslabs, up to 64 MiB per decoded chunk and 512 MiB per native request. A scoped reader may use a bounded chunk cache. Legacy layout, secondary scenes, and external/virtual HDF5 storage are outside scope. | IMS package check unrecorded in the beta journey summary. |
| **OME-Zarr · native** | Local directory, OME-NGFF 0.4 / Zarr v2. Scalar YX, ZYX, CYX, CZYX, TYX, TZYX, TCYX or TCZYX, canonicalized to TCZYX. Select an image group and multiscale entry when ambiguous. Declared scales/translations determine level geometry. | C/F chunk order, dot or slash keys, uncompressed, Blosc, zlib or gzip. Up to 32 levels, 250,000 entries and 256 MiB decoded per chunk. Zarr v3/NGFF 0.5, sharding, filters, remote/zip stores, labels, RGB and unsupported transforms are refused. [Store limits](OME_ZARR_SUPPORT.md) | OME-Zarr package check unrecorded in the beta journey summary. |
| **Aperio SVS / Hamamatsu NDPI · native whole slide** | Content and suffix must identify the same supported single-file OpenSlide vendor. Read-only pyramidal uint8 device RGB, with level-0 XY region coordinates. Use valid MPP if declared. A valid ICC profile transforms the display copy. | OpenSlide 4.0.1 with openslide-python 1.4.6. Up to 512 MiB per request; stain separation and polygon measurement are region-bounded. Other vendors, multifile slides, fluorescence channels, DICOM WSI, slide-wide learned inference and whole-slide rewrite are outside scope. | The [release history][beta-changelog] lists Aperio and Hamamatsu support. The beta.2 receipt does not list a slide-specific packaged journey. |
| **LIF and CZI, development source** | [Browse and compare fields](USING_LOCI.md#browse-a-microscope-acquisition), then open a selected series. Native scalar uint8/uint16 LIF v2 planar data and raw, Zstd0/1 or bounded LZW CZI scenes with exact tile coverage. | No inferred mosaic assembly. Check layouts and calibration against the acquisition. Use vendor conversion for other supported files. | This native route came later. |
| **Leica LIF emission scan, development source** | [Read-only preview](VENDOR_CONVERSION.md#leica-emission-scans) of one supported 2D emission series. Compare regions, copy all bands as TSV or [unmix two references](USING_LOCI.md#separate-two-reference-signals) and export TIFF maps with spectra. | One unsigned detector, constant bandwidth and verified layout. No study persistence or dye identification. Fits require three or more bands. Spectral scans cannot be converted as time or depth. | Added after beta.2. |
| **CZI / ND2 / LIF · conversion** | Standalone file, pinned Bio-Formats 8.5.0 JAR and explicit Java (JDK 11+ for stacks). Choose one series, contiguous C/Z/T ranges or a plane, optionally cropped in XY. Output keeps scalar dtype, channel order and available spacing, timing and positions with units. | Stacks use uncompressed OME-TIFF; the single-plane v1 route uses tiled zlib. Up to 4,096 planes, 512 MiB decoded per plane and 1 GiB output subject to configured limits. Multifile and RGB series are outside this profile. Decode depends on the JVM and codec, including JPEG-XR on some CZI files. | The release history documents vendor codec diagnostics. No vendor-conversion journey is listed for the ZIP. Series/range conversion came later. |
| **VSI/ETS and other vendor variants** | No supported native or built-in conversion route for linked Olympus VSI/ETS acquisitions. | Export a scalar OME-TIFF from a reader that resolves all original companion files. Check series, axes, channel order and calibration before measuring. | No published route. |
| **NIfTI · native medical** | Contained single-file `.nii` / `.nii.gz`, real scalar 2D/3D. Requires coded qform or sform and supported spatial units. LPS/RAS geometry is normalized to millimetres. | SimpleITK. Gzip budgets the entire decode; uncompressed can use a bounded region. Paired files, unknown geometry, vector/RGB and higher dimensions are refused. | Oblique scalar `.nii` view and derived `.nii.gz` result export checked in the core journey. |
| **NRRD · native medical** | Scalar 3D `.nrrd` or `.nhdr` with one contained relative data file. Explicit LPS/RAS space and millimetres. | SimpleITK, with a 1 MiB header cap. Compressed input budgets the whole decode. LIST/pattern and escaping sidecars are refused. | NRRD-specific package check unrecorded. |
| **Conventional CT / MR DICOM · native medical** | Explicit selection of 2–4,096 single-frame CT or MR slices in one consistent series. Scalar monochrome with consistent rescale and regular LPS geometry in millimetres. | SimpleITK/GDCM, with whole-series decode budgeted before a crop. Enhanced/multiframe, SEG/RT, WSI, mixed or irregular stacks and tilted/laterally shifted slices are refused. Derived NIfTI export is available. No de-identification guarantee. | DICOM-specific package check unrecorded. |

### Reader and conversion evidence

- The public build 79 reader tests cover numerical pixels, coordinate mapping
  and refusals. They document the test
  inputs even when a format never received a journey on the downloadable ZIP.
  [TIFF, PNG and IMS tests][native-tests] · [Indexed TIFF tests][palette-tests] ·
  [OME-Zarr tests][zarr-tests] · [Medical readers][medical-tests]
- Earlier Apple silicon packages checked public microscopy including the
  IDR0044 mouse embryo OME-Zarr and a calibrated native crop of the authors'
  Arabidopsis IMS. Whole-slide evidence covers bounded public SVS and NDPI
  source reads, with a separate Aperio crop on the Windows frozen worker.
  [Volume evidence][volume] · [IMS guide](IMS_OVERVIEW_SUPPORT.md) ·
  [Whole-slide guide](WHOLE_SLIDE_SUPPORT.md) ·
  [Slide fixtures](WSI_QUALIFICATION.md) · [Windows evidence][win-install]
- **Convert image format → Study image** writes a verified copy of the full
  level-zero scalar T/C/Z series as tiled OME-TIFF (BigTIFF when required) or
  chunked OME-NGFF 0.4 / Zarr v2. Channel dtype must be uniform, finite and
  representable in the destination. The new folder contains the image and
  `conversion.json`; it preserves recognized labels, spacing, transforms,
  timing and stage positions in the image or receipt. Keep originals for
  proprietary metadata, other series and original pyramid levels. The public
  development converter evidence includes pixel-exact OME-TIFF and OME-Zarr
  outputs on an earlier Apple silicon package. The October beta 2 download predates
  this route. [Conversion steps](USING_LOCI.md#convert-study-images-to-ome-tiff-or-ome-zarr) ·
  [Conversion tests][conversion-tests] · [CLI conversion](CLI.md#convert-a-study-image) ·
  [Public converter evidence][converter]
- **Convert image format → Vendor file** independently reopens the OME-TIFF,
  checks pixels against the pinned Bio-Formats reader and records selected
  metadata and runtime identity in `provenance.json`. Earlier Apple silicon
  evidence includes an actual six-plane LIF conversion with timing and stage
  positions. JPEG-XR support is specific to the tested JAR/JVM and input.
  [Vendor converter guide](VENDOR_CONVERSION.md) · [Vendor stack tests][vendor-tests]

### Working limits and exports

- Full-extent 2D overviews sample up to 1,024 pixels per edge and native tiles
  up to 2,048. Volume context/detail share a 128 MiB working estimate with a
  target edge of at most 256 voxels. An example focused OME-Zarr selection is
  256 × 256 × 64 voxels. The surface view is capped at 20,000 faces. These are
  display limits; native measurements use the declared analysis region.
- Medical decode uses a 512 MiB default with an explicit maximum of 8 GiB.
  Quantitative recipes have a separate 512 MiB default with an explicit
  allowance up to 8 GiB and at most 32 steps. A larger recipe allowance leaves
  native decode and model limits in force.
- Saved comparisons retain source, result, metadata, review and exclusion
  records. Compare compatible quantities in declared units and use biological
  replicates as the grouping units. Raw intensity has a dedicated comparison
  workflow. [Study comparisons](CORRECTION_EFFECTS.md) ·
  [Experiment intensity](EXPERIMENT_INTENSITY.md)
- **Export rendered image** records the display windows and sampled grid. The
  tiled TIFF16 route can stream the full native plane or a bounded region with
  a 64 GiB output guard. Scientific exports retain the numerical data and exact
  review. Whole-slide exports are bounded region results or pixel/calibrated
  GeoJSON. Medical exports carry LPS/RAS geometry in derived NIfTI; embedded
  NRRD is available through the engine contract.
- Provisional RGB review packages cover native uint8 RGB planes up to 16
  megapixels. For study saves, conversions and exports that publish a folder,
  use a supported destination filesystem with atomic no-replace publication.
  See the relevant workflow for platform-specific limits. A stopped batch
  preserves pending items. Use **Resume batch** for queued work and **Retry
  failed or cancelled** for an explicit retry.

## Learned analysis routes

- **Managed ONNX** takes one static float32 BCYX input/output with batch 1,
  declared channels and scale, a same-grid 2D probability output, bounded
  halo-cropped tiling and hashed reference tensors. Native and BioImage.IO
  manifests reach the same CPU runtime. A package is limited to 1 GiB and a
  model to 512 MiB. Packages with executable custom code, external ONNX data
  or dynamic spatial shapes are outside scope. The catalog's pinned nuclei
  profile can be explicitly installed and verified for the study.
  [Package contract](MODEL_PACKAGE_FORMAT.md) · [Model Zoo](MODEL_LIBRARY.md)
- **Cellpose-SAM** requires the exact selected checkpoint and compatible
  local runtime. A human may choose the verified download or supply the exact
  file. Remote execution requires a provisioned CPU/CUDA host and a supported
  2D selection from a registered file; MPS is local. Device fallback requires
  explicit authorization and provenance. Commercial use of the registered
  weights remains on hold pending training-lineage clarification.
  [Compatibility and rights](CELLPOSE_COMPATIBILITY.md)
- **PUMA tissue inference** is a provisioned CPU route for declared H&E
  RGB/RGBA planes, using the full native normalization context. It retains
  predicted classes and scores separately from edited compartments. Manual
  thickness transects use declared endpoints and calibration. Distance bands
  measure unsigned distance to a supplied boundary on a calibrated orthogonal
  YX grid. [Tissue model](TISSUE_MODELS.md) · [Spatial distance](SPATIAL_DISTANCE_BANDS.md)
- **DynaCell virtual stain** creates a separate predicted nuclear signal plus
  original phase channel for the calibrated WTC-11 Phase3D profile. Local
  CPU execution supports macOS, Linux and fixed local NTFS on Windows x64.
  The public build 76 generation checked paired-data readback on Apple
  silicon and the Windows directory-publication boundary. Use measured
  fluorescence for intensity quantitation.
  [Profile and limits](MODEL_LIBRARY.md#inspect-a-3d-virtual-stain) ·
  [Apple silicon checks](https://github.com/sidd-bme/loci-app/pull/25) ·
  [Windows qualification](https://github.com/sidd-bme/loci-app/pull/26)
- **Controlled methods** bind a versioned external output or a qualified
  Linux runtime to exact saved labels and ordered raw channels. Local
  execution requires accepted runtime and rights evidence. The workflow
  includes offline input handoff and return of derived results.
  [Controlled methods](CONTROLLED_METHODS.md)

Native composed workflows use a declared set of adapters. Arbitrary model or
recipe code, deformable registration, stitching, filament tracing and
in-product model training are outside this inventory.
Imported lineage graphs preserve upstream links and scores.
[Composed workflows](WORKFLOWS.md#composed-workflows) ·
[Lineage import](ORGANOIDTRACKER.md)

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

Update the workflow or format row where the change belongs. Record the accepted
input axes, calibration, runtime, resource or platform boundary and link the
relevant guide and test. For a package claim, record the version/source, platform,
fixture and what was checked. Update the download column only when a published
release or its verification record supports it. Update the platform summary when
an artifact ships or its platform evidence changes. Use the same release and
development labels when linking here from the tour or user guide.

[release]: https://github.com/sidd-bme/loci-app/releases/tag/v0.2.0-beta.2
[beta-evidence]: https://github.com/sidd-bme/loci-app/blob/v0.2.0-beta.2/docs/RELEASE_STATUS.md#build-and-checks
[beta-changelog]: https://github.com/sidd-bme/loci-app/blob/v0.2.0-beta.2/CHANGELOG.md
[build79]: https://github.com/sidd-bme/loci-app/pull/33
[build85]: https://github.com/sidd-bme/loci-app/pull/40
[build78]: https://github.com/sidd-bme/loci-app/pull/31
[build77]: https://github.com/sidd-bme/loci-app/pull/27
[tour]: https://sidd-bme.github.io/loci-app/
[win-install]: https://github.com/sidd-bme/loci-app/actions/runs/45840763641
[win-imaging]: https://github.com/sidd-bme/loci-app/actions/runs/45845060455
[volume]: https://github.com/sidd-bme/loci-app/pull/22
[converter]: https://github.com/sidd-bme/loci-app/pull/21
[native-tests]: https://github.com/sidd-bme/loci-app/blob/77eccbe/engine/tests/test_native_image.py
[palette-tests]: https://github.com/sidd-bme/loci-app/blob/77eccbe/engine/tests/test_palette_tiff.py
[zarr-tests]: https://github.com/sidd-bme/loci-app/blob/77eccbe/engine/tests/test_ome_zarr.py
[medical-tests]: https://github.com/sidd-bme/loci-app/blob/77eccbe/engine/tests/test_medical_image.py
[conversion-tests]: https://github.com/sidd-bme/loci-app/blob/77eccbe/engine/tests/test_image_conversion.py
[vendor-tests]: https://github.com/sidd-bme/loci-app/blob/77eccbe/engine/tests/test_vendor_stack.py
