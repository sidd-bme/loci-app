# Model Zoo

Open **File → Model Zoo…** to choose a workflow by task, specimen or modality. Each of the 15 profiles has an offline example. Select a card to see the input requirements, output and workbench action. **Runs in Loci** identifies local inference with a supported runtime and weights. **Imports a saved result** lets you open labels, restored images, spot centers or tracks that you computed in another application.

For an imported result, run the named model in its supported application, then use the card’s import action. Once registered to the original image, the result can be inspected in Loci. For instance labels, you can also measure the objects and save them with the study.

Beta 3 (build 96) has 11 in-app profiles and four external workflows. Mesmer, CARE Planaria, OrganoidTracker and N2V2 use their own prediction tools. The Mac app requires Apple silicon and macOS 14 or later. [Install and choose a model](INSTALLATION.md) and [release checks](RELEASE_STATUS.md).

## Inspect an example

Twelve profiles show a measured source image alongside its registered model output. Inspect **Original** or the output alone, or drag the divider across the same coordinates. Restorations show estimated intensities. Segmentation examples show labels on the source, the spot detector marks individual centers, and the tracking example shows positions and links. Three profiles show an attributed source image with its acquisition context. Expand the example information for the image licence, processing and prediction origin.

| Model | Example and workflow |
| --- | --- |
| Cellpose-SAM v2 | Inspect 38 predicted cells on one three-channel optical section of a human stem-cell colony. **Segment & measure** runs the model and measures selected channels. |
| µSAM Light Microscopy Generalist | Compare one box-prompted nuclear mask with its original confocal DAPI section. Draw a box to save a native 2D mask, or use the standalone TIFF handoff. |
| StarDist Versatile Fluorescence Nuclei | Inspect 48 instances in the authors' 2D nuclear fluorescence example. Run the verified model locally on a scalar 2D plane in **Analyze → 2D nuclei** with pilot preview, human review and native object measurements, or import external labels. |
| BioImage.IO 2D Nuclei Boundary ONNX | Inspect the supplier's 256 × 256 image and 45 connected components derived from the predicted foreground. Use the verified ONNX package in **Use a model**. |
| PUMA tissue nnU-Net, fold 4 | Compare the predicted epidermis with the original melanoma H&E training tile. Open **Epidermis model** for the supported local tissue workflow. |
| MindGrab brain extraction | Inspect the native sagittal section and predicted brain mask from the 1 mm T1-weighted MNI152 template. In **Brain extraction**, generate the mask and skull-stripped MRI on the acquisition grid. |
| PlantSeg, Arabidopsis ovules | Segment a calibrated confocal cell-wall crop locally in 3D. Inspect cells, in-crop volume and raw intensity. |
| Mesmer, multiplex tissue | Inspect the DAPI and wheat germ agglutinin channels of a mouse kidney specimen. Return one external cell or nuclear instance plane for measurement. |
| DynaCell, iPSC nuclear virtual stain | A 2D phase-contrast photograph shows the WTC-11 colony. The local virtual-staining workflow requires a reconstructed **3D Phase3D** acquisition with the stated calibration. |
| CARE, low-light 3D planaria | Compare nuclear fluorescence in a low-light volume with the registered prediction from the original CSBDeep Fiji checkpoint. Open the external restored volume as a separate image. |
| OrganoidTracker 2.0 | Inspect nuclear tracks spanning 36 minutes on the publisher's intestinal organoid movie. Import the external positions and links into **Track over time**. |
| StarDist3D, Tapenade | Inspect a Hoechst-stained mammalian gastruloid and the instances on one plane through a registered 3D prediction. Run the published model on a native fluorescence volume, then open the nuclear labels and inspect each nucleus’s volume and raw intensity. An existing label stack can also be imported. |
| N2V2, scanning electron microscopy | Inspect the noisy and restored SEM field at the same display range. Open the external float restoration as a separate source. The authors' deposited reference comes from a training field. |
| InstanSeg, fluorescence | In Analyze, open **Nuclei and cells**, select fluorescence channels and segment a native region. Review the two saved layers and their raw channel measurements independently. The existing TIFF importer accepts previously computed labels. |
| Spotiflow, live-cell fluorescence | Choose **Detect spots** on a full fluorescence plane, preview the proposed centres and save the detections. Click a row to locate the spot on the source. Select a reviewed mask on the same grid to count detections per object. **Analyze → Detected points** also opens a Spotiflow CSV from an earlier experiment. |

These examples establish registration and illustrate outputs on specific fields. Estimating accuracy on a new domain requires independent reference annotations. The [model selection and workbench priorities](design/MODEL_ZOO_SELECTION.md) document the evidence and acceptance criteria for other candidates.

The same catalog is available offline without opening a study. List the profiles with `loci guide models`, or inspect a workflow with `loci guide models instanseg-fluorescence --json`. An assistant connected to the local MCP server can read `loci://guides/models` and `loci://guides/models/{model_id}`. Installed packages, available compute and study grants determine which actions the session can run.

For an offline method with no learned weights, **Analyze → Segment & measure** includes classical thresholding, connected components and watershed.

## Model records

### Run Tapenade on a 3D volume

Open the original scalar fluorescence stack and select **Model Zoo → StarDist 3D, Tapenade → Run on this volume**. Use **Install StarDist setup** to review and install the shared CPU environment and Tapenade checkpoint. If the environment is already installed, use **Download checkpoint**. The setup also accepts a local CPU environment and the publisher’s ZIP. On later images, select the time, nuclear channel and region, confirm the specimen, then choose **Run and save nuclear labels**. Use **Open 3D labels** to inspect the result. A saved nuclear instance has a source position, a volume in µm³ and measurements from the original intensity channel.

This profile uses the gastruloid checkpoint with 0.7 µm isotropic sampling on Apple silicon. It accepts 16–64 planes, 32–512 pixels per side in XY and up to 6.5 million voxels per chosen region. Selecting a different region changes the intensity normalization and the context at its edges. The 3D estimates need review when used on a new specimen. [One-time runtime setup and exact model](../scripts/optional/TAPENADE.md) and [authors’ training data and methods](https://doi.org/10.7554/eLife.107154.3)

### MindGrab brain extraction

Open a calibrated, uncropped structural head MRI as a medical source. Choose **Model Zoo → MindGrab → Open brain extraction**, confirm the selected image, then choose the official `brainchop-1.1.3-macos-arm64.tar.gz` archive and a new output folder. Loci verifies the archive and embedded executable by SHA-256. The standalone MindGrab runtime supports macOS 13.2 or later. Running it in the beta 3 app requires Apple silicon and macOS 14 or later. Inference uses two CPU threads. [Publisher release](https://github.com/neuroneural/brainchop-core/releases/tag/v1.1.3) · [MindGrab paper](https://doi.org/10.1016/j.neuroimage.2026.122074)

Open `brain-mask.nii.gz` and `brain-stripped.nii.gz` from the result panel to review the boundary in the linked slice views. The mask is binary. The stripped image retains the decoded MRI intensities and dtype inside the mask and contains zeros outside. This includes any intensity scaling declared in the NIfTI header. Both outputs retain the native grid, including the NIfTI qform and sform reference codes and transforms. The receipt reports the number of included voxel centres and their volume in mm³. The adjacent `provenance.json` records the registered source fingerprint, source file hash, physical affine, runtime, settings and output hashes.

The standalone research workflow accepts a scalar, single-file NIfTI-1 in millimetres, up to 32 Mi voxels and 256 MiB for either the encoded or decoded image. The projected acquisition must fit the centred 256 mm model field along each physical axis. MRI contrast and acquisition coverage need human confirmation. The output represents one brain foreground class. An automatic mask needs review, particularly for images with altered anatomy or extensive pathology. The publisher’s evaluations and training references are described in the paper. [Methods and evaluation](https://pmc.ncbi.nlm.nih.gov/articles/PMC13527664/)

The CLI uses the same model and the registered medical image fingerprint shown by `loci sources`.

```sh
loci brain-extract --project /path/to/Study.loci-study \
  --source SOURCE_ID --source-sha256 REGISTERED_SOURCE_SHA256 \
  --runtime-archive /path/to/brainchop-1.1.3-macos-arm64.tar.gz \
  --destination /path/to/new-brain-extraction --json
```

### Cellpose-SAM v2

Choose **Analyze → Segment & measure → Cellpose-SAM v2**, then **Download verified checkpoint** or **Import checkpoint…**. The Mac package includes the pinned runtime and verifies the original checkpoint separately. [Checkpoint setup and rights](CELLPOSE_COMPATIBILITY.md)

The registered local profile uses Cellpose `4.2.1.1` and the `cpsam_v2` checkpoint from publisher revision `7c61431b5fbb`. Its SHA-256 is `0f1cc3f7ecdd8a037a57c6c48d9d8921391be4cbce3fa9f13c3e3a2e1253c667`. The original `cpsam` checkpoint has a separate profile in Loci. The Cellpose-SAM preprint describes the method family. The versioned file and publisher's model notes identify v2. [Pinned v2 weights](https://huggingface.co/mouseland/cellpose-sam/blob/7c61431b5fbb078f3296754bd15d9f51b320f837/cpsam_v2) · [Publisher's model notes](https://cellpose.readthedocs.io/en/latest/models.html) · [Pachitariu, Rariden & Stringer, bioRxiv preprint](https://doi.org/10.1101/2025.04.28.651001) · [Original Cellpose method, Nature Methods](https://doi.org/10.1038/s41592-020-01018-x)

### μSAM Light Microscopy Generalist

Open an original scalar light microscopy image. Select **Model Zoo → μSAM Light Microscopy Generalist → Segment with a box**. Use the source controls to select the channel, Z plane and time point. Choose **Draw box** or enter the XYXY bounds directly. Coordinates are zero-based pixel centres, and both endpoints lie inside the image. The full native plane must be uint8, uint16 or float32, with 2–4,096 pixels per side and at most 4,194,304 pixels.

Choose **Download checkpoint (375 MB)** from BioImage.IO or **Choose checkpoint** for the original `vit_b.pt`. Loci checks the 375,023,499-byte file and its SHA-256 (`ffe862fa5b58d78375506041faf0eb3927ced5b5391e8be383e6d7ac07aed924`). The authors declare CC BY 4.0. Inference runs on local CPU. [Publisher checkpoint descriptor](https://hypha.aicell.io/bioimage-io/artifacts/diplomatic-bug/files/rdf.yaml?version=v3)

Choose **Run box prompt**, then **Open saved mask** to review the predicted boundary or edit the saved labels. Each prompt creates a separate result on the full native grid. A prompt may return an empty mask. [Archit et al., Nature Methods](https://doi.org/10.1038/s41592-024-02580-4)

**Open standalone TIFF handoff** retains the external YX and ZYX workflow. It targets the `vit_b_lm` profile in the SAM1 registry of `micro-sam v2.0.1`. Its BioImage.IO record is **diplomatic-bug 1.2**. The publisher pins `vit_b.pt` and `vit_b_decoder.pt` with xxh128 digests `fe9252a29f3f4ea53c15a06de471e186` and `708b15ac620e235f90bb38612c4929ba`, respectively. Use the external tool on the exported image. Loci checks the returning labels against the exported source and native grid. [BioImage.IO card used by the standalone handoff](https://bioimage.io/#/artifacts/diplomatic-bug/v0) · [Pinned upstream registry](https://github.com/computational-cell-analytics/micro-sam/blob/d45ab70ece93a9eb3ca1e237b9067767b0a18263/micro_sam/v1/util.py) · [Archit et al., Nature Methods](https://doi.org/10.1038/s41592-024-02580-4) · [Standalone handoff guide](EXTERNAL_LABELS.md#offline-standalone-μsam-interchange)

The example shows one prompted nucleus on a 1,360 × 1,020 native DAPI section. The binary mask contains 12,759 foreground pixels and matches independent upstream replay across the field. Both comparison layers use the same display window. The thumbnail crops around the prompted nucleus and its neighbours. [Native image crop](../desktop/src/renderer/model-zoo/examples/micro-sam-vit-b-lm/source.png) · [Source dataset](https://doi.org/10.5281/zenodo.4462097)

### StarDist Versatile Fluorescence Nuclei

Open a native scalar 2D fluorescence image and select **Model Zoo → StarDist Versatile Fluorescence Nuclei → Run on this plane** (or **Analyze → 2D nuclei**). Use **Install StarDist setup** to review and install the shared CPU environment and 2D checkpoint. The same verified CPython 3.12 / TensorFlow 2.16 / StarDist 0.9.2 environment serves Tapenade StarDist3D and is reused automatically. If the environment is already installed, use **Download checkpoint** or select a local `python_2D_versatile_fluo.zip` archive. Loci verifies the exact archive size (5,320,433 bytes), archive SHA-256 (`4ad678d0758eed6e55625f1b5ae30771e59adb79f1239e09b9772eac8846c3dd`), and all three checkpoint members (`config.json`, `thresholds.json`, `weights_best.h5`) before execution.

Select the fluorescence channel, Z plane and time point, review or adjust `prob_thresh` (default `0.4791`) and `nms_thresh` (default `0.30`), confirm the nuclear fluorescence channel, and run **Preview pilot crop** (centered 256 × 256 bounded preview) or **Preview plane** before choosing **Run and save nuclear labels**. Both preview and full runs are cancellable. Saved `stardist-nuclei-2d` results retain exact raw-channel measurements and support native **Review & export** decisions, **Edit labels & ROIs** corrections (creating a separate `corrected-labels` child while leaving the model prediction immutable), study save and cold reopen. External label TIFF import remains available under **Import 2D nuclear labels**.

The profile accepts native `uint8`, `uint16` or `float32` scalar 2D planes from 32 to 4,096 pixels per axis, up to 4,194,304 pixels per run, using deterministic single-thread CPU execution and the upstream unclipped 1st–99.8th percentile normalization. Code and released weights declare BSD-3-Clause terms; the 2018 Data Science Bowl (BBBC038) training-data lineage requires independent review before commercial use. [Shared optional StarDist CPU runtime setup](../scripts/optional/TAPENADE.md) · [Publisher release and model weights](https://github.com/stardist/stardist-models/releases/tag/v0.1) · [Schmidt et al., MICCAI](https://doi.org/10.1007/978-3-030-00934-2_30) · [External label guide](EXTERNAL_LABELS.md)

### BioImage.IO 2D Nuclei Boundary ONNX

Open a study and choose **Install for this study** in Model Zoo or **Analyze → Use a model**. Loci downloads 111.2 MiB from BioImage.IO, verifies each file and runs the publisher's reference test on the CPU. You can cancel the download. Once installed, select a fluorescence channel and preview the model offline with a 2 GiB working-memory budget. Check the outlines before saving or correcting the result.

The installer reads three pinned files from the BioImage.IO `affable-shark` v0 artifact on `hypha.aicell.io`. They accompany Constantin Pape's Zenodo publication. The upstream package contains several weight formats. The study stores the verified ONNX adapter and its reference tensors.

Use **Save study…** to make a copy that retains its installed model. A portable study archive carries the model identity and leaves the weights out. After importing that archive, reinstall the catalog model or use **Re-import model package…** with the exact local package. **Import model package…** also accepts a local ONNX-only Loci manifest or a supported single-weight BioImage.IO 0.5 package offline. The upstream `weights.onnx` has SHA-256 `df913b85947f5132bcdaf81d91af0963f60d44f4caf8a4fec672d96a2f327b44`. The catalog-installed `0.1.0-publication-20261015-r2` adapter has package SHA-256 `774aa0c53566c9f995af02c905863c0ca86b71460f93c3a11fe101b11c5ba582`. The earlier independently checked, locally adapted `0.1.0-zenodo-v7` package has SHA-256 `94259d554d02f43c4d5fa116f0e9e647be4be5c7ed00fb7555b141a9e9f2937b`. The CPU reference check compares two float32 output channels and establishes technical runtime compatibility only, not biological or clinical accuracy. [Zenodo weights and model documentation](https://zenodo.org/records/6647674) · [Ronneberger et al., U-Net architecture](https://doi.org/10.1007/978-3-319-24574-4_28) · [Local package format and qualification](MODEL_PACKAGE_FORMAT.md#shared-research-workflow-evidence)

The gallery example was generated with the same upstream ONNX weights in the `0.1.0-publication-20261015-r2` adapter. Its credit records the full package identity, foreground threshold and source image. [Example execution record](../desktop/src/renderer/model-zoo/examples/bioimageio-nuclei-boundary-onnx/credit.json)

Touching nuclei can merge when the foreground channel is thresholded into connected components. On one annotated BBBC039 field, this setting produced 66 objects and matched 62 of 71 manually outlined nuclei at an intersection-over-union threshold of 0.50. On five further fields, object-level F1 ranged from 0.77 to 0.91. These values describe the tested fields and settings. Check representative images from your own acquisition before comparing object counts. [BBBC039 images and manual outlines](https://bbbc.broadinstitute.org/BBBC039)

### PUMA tissue nnU-Net

PUMA is a melanoma dataset and challenge. Loci's `puma-tissue-cpu` version `0.1.0` implements the **fold-4 nnU-Net PlainConvUNet tissue baseline**. It normalizes a complete native H&E RGB plane and retains the original tissue classes. Epidermis is class 4. The study workflow takes two local files, converted network weights and their matching conversion receipt. The publisher's `checkpoints.zip` supplies the upstream checkpoint. Loci's importer requires the converted pair. [Pinned baseline implementation](https://github.com/tueimage/PUMA-challenge-baseline-track1/tree/211782054387f0d28e170ed565cdfb6e8b53d1a7) · [Zenodo upstream weights](https://zenodo.org/records/14651631) · [Schuiveling et al., GigaScience](https://doi.org/10.1093/gigascience/giaf011) · [Loci provisioning and review](TISSUE_MODELS.md)

The displayed PUMA example uses a full 1024 × 1024 training tile from the authors' public dataset. Loci ran the registered weights on all nine overlapping windows with four mirror evaluations each. The overlay highlights the model's epidermis class. It illustrates the inference on this field and supplies no independent test of accuracy. [Source image and CC0 dedication](https://zenodo.org/records/15050523)

### PlantSeg · Arabidopsis ovules

Open an original scalar confocal stack and choose **File → Model Zoo → PlantSeg → Segment 3D plant cells**. Choose the cell-wall channel and time. The supported acquisition grids have 0.235 µm Z spacing and either 0.075 or 0.15 µm XY spacing. Choose **Draw XY region** and set the Z range under **Edit crop**, or choose **Use central crop**. Loci shows the source context and model grid before inference. The model uses up to eight adjacent source voxels per side, clipped to the source bounds.

On Apple silicon with macOS 14 or later, review the optional CPU decoder and checkpoint setup or choose verified local files. Confirm the ovule cell-wall channel and choose **Run and save cell labels**. The `confocal_3D_unet_ovules_ds1x` checkpoint predicts wall probabilities. Watershed and Multicut convert those probabilities to uint32 cell IDs on the original crop grid. Choose **Open 3D labels** to inspect the result. Volumes and raw intensity measurements cover the selected crop. Cells touching the crop border may extend beyond it. [Optional decoder setup](../scripts/optional/PLANTSEG_MULTICUT.md)

Zenodo record 7772553 supplies the checkpoint and configuration under CC BY 4.0. PlantSeg code is MIT. The authors also deposited the ovule images and masks in BioImage Archive accession S-BIAD1392. Its record lists no separate licence, so the archive points users to EMBL-EBI Terms of Use. [Versioned checkpoint and file checksums](https://zenodo.org/records/7772553) · [Ovule data record](https://www.ebi.ac.uk/biostudies/bioimages/studies/S-BIAD1392) · [Archive licence FAQ](https://www.ebi.ac.uk/bioimage-archive/help-faq/) · [PlantSeg methods and resolution experiments](https://doi.org/10.7554/eLife.57613)

To bring in externally produced labels, choose **Open volume label importer** and select the same scalar source, time, channel and half-open Z range in Loci. Use a single-series TIFF with explicit ZYX axes, one unsigned scalar YX page per plane, Orientation 1, zero background and every original ID preserved. Explicit calibration must match the source. Check peripheral walls and adjacent cells at multiple depths before adoption. The importer previews the middle XY plane. [External label profiles](EXTERNAL_LABELS.md)

On a held-out 48 × 96 × 96 crop from ovule N590, Loci preserved all 442,368 imported label voxels and the raw-channel measurements for all 38 predicted cells. With Multicut, 18 of 24 reference cells matched at IoU ≥ 0.50 (object F1 0.581). All six missed references touched a crop face. This check covers one crop, with limited evidence for whole-ovule accuracy. [Publisher benchmark data for Figure 3](https://cdn.elifesciences.org/articles/57613/elife-57613-fig3-data1-v2.zip)

### InstanSeg fluorescence

Open a scalar fluorescence image and choose **Model Zoo → InstanSeg → Segment nuclei and cells**. Install the 18.3 MiB checkpoint from the publisher or choose its ZIP on disk. The local CPU worker runs offline after setup. Select a native region from 32 to 1,024 pixels per side and choose which registered channels to use. Acquisition spacing, when available, controls resampling to the model’s 0.5 µm working grid. The saved masks always use the native grid.

Each run saves a nuclear layer and a whole-cell layer together. Each layer has its own object IDs and review history. Open either layer to inspect an object’s raw intensities across the selected channels. The publisher’s two-channel reference field provides masks for 25 nuclei and 30 whole cells. Use this field to verify the workflow before comparing predictions on a new preparation. [Published model and test arrays](https://github.com/instanseg/instanseg/releases/tag/instanseg_models_v0.1.1) · [ChannelNet methods preprint](https://doi.org/10.1101/2024.09.04.611150)

### Mesmer · multiplex tissue

Use DeepCell 0.12.10 externally with the model-9 archive. Supply one batch item with two native channels in nuclear, then membrane/cytoplasm order. Pass the measured XY microns per pixel to `Mesmer().predict` and select `whole-cell` or `nuclear`. Save the returned `[0, :, :, 0]` plane as uint32 after checking IDs are nonnegative and fit. Use a single-page scalar YX TIFF, Orientation 1, with zero background. Select the corresponding native T/Z and raw measurement channel in Loci. Inspect weakly stained and out-of-focus regions before confirming alignment. [Publisher tutorial](https://deepcell.readthedocs.io/en/master/app-gallery/mesmer.html) · [Peer-reviewed evaluation](https://doi.org/10.1038/s41587-021-01094-0)

DeepCell pins `MultiplexSegmentation-9.tar.gz` by MD5 in the application registry. Weight acquisition requires the publisher’s account in the external environment. The code, pretrained weights and TissueNet training data have modified Apache terms limited to non-commercial academic use. [Versioned registry](https://github.com/vanvalenlab/deepcell-tf/blob/eb3d61975549f75ac52561fbaa9215134a39e3f1/deepcell/applications/mesmer.py) · [Model and dataset terms](https://deepcell.readthedocs.io/en/master/API-key.html)

## Inspect a 3D virtual stain

Select **DynaCell · iPSC nuclear virtual stain → Open virtual stain control**. Choose **Install from Biohub** or **Import checkpoint…** once per application profile. Loci verifies the 368 MiB checkpoint and runs it locally on CPU. The checkpoint and the upstream VisCy code carry BSD-3-Clause terms. [November 2026 preprint](https://doi.org/10.48550/arXiv.2611.02324)

Open a calibrated scalar OME-TIFF of unperturbed WTC-11 iPSCs with the float32 channel named **Phase3D**. This profile accepts reconstructed phase on the native 512 × 512 grid with 15–40 Z sections, 0.290 µm Z and 0.108 µm XY spacing, and a local axis-aligned origin. Select the time point and confirm the channel. **Predict nuclear stain…** creates a new folder with a two-channel OME-TIFF and a provenance record, then opens the predicted volume in the study. Channel 1 shows normalized predicted nuclear signal. Channel 2 preserves the original phase. The record identifies the source, model, runtime, and normalization statistics for the entire selected field. Keep this folder with the study. Local prediction supports macOS, Linux, and Windows x64 on fixed local NTFS storage. On Windows, use ordinary drive-letter paths for the source, checkpoint and new output folder. Network paths and junctions are refused. The exported OME-TIFF can be inspected independently. [DynaCell study and model release](https://biohub.github.io/dynacell/)

On matched interiors from four WTC-11 test fields, predicted and measured nuclear signal correlated at Pearson *r* = 0.48–0.77. The model had lower mean absolute error than a field-median prediction on three of the four fields. On the three additional fields, it underestimated 99–100% of the scored voxels at or above the field’s 99th fluorescence percentile. These observations support inspecting spatial structure in this cell line. Use measured fluorescence for intensity quantitation. The Allen Institute's terms apply to its microscopy images and derivatives. [Allen iPSC microscopy study](https://pubmed.ncbi.nlm.nih.gov/36599983/) · [Image use terms](https://www.allencell.org/terms-of-use.html)

### CARE · low-light 3D planaria

In Fiji, open a scalar 3D fluorescence stack and choose **Plugins → CSBDeep → Demo → 3D Denoising - Planaria**. The Fiji demo downloads the model and displays the estimated Laplace location as the restored image. The model also estimates a scale parameter that describes intensity uncertainty. Save the restored result as a separate calibrated TIFF or OME-TIFF. Choose **Open restored volume…** in Model Zoo and grant access to that local file in the image picker. Adjust its display in **Image & channels** and use **Save study** to retain your view settings. [CSBDeep demo](https://csbdeep.bioimagecomputing.com/scenarios/denoisingplanaria/) · [Fiji instructions](https://github.com/CSBDeep/CSBDeep_website/wiki/Fiji-Command-%E2%80%93-3D-Denoising-%28Planaria%29) · [Weigert et al., Nature Methods](https://doi.org/10.1038/s41592-018-0216-7)

Keep the raw acquisition and record the model, input and settings with the derived file. Check axes, voxel spacing and spatial correspondence before comparison. Opening the file does not establish registration or validate restoration. Use **Analyze → Register & resample** when you need to record a transform. Use measured fluorescence for intensity comparisons unless you have qualified the restored intensities against paired high-SNR data from the same imaging regime. [Registration workflow](REGISTRATION.md)

The Fiji plugin uses BSD-2-Clause, the CSBDeep Python toolbox uses BSD-3-Clause, and the Edmond paper data record declares CC0 1.0. The publisher offers `model-planaria.zip` as a demo and gives no separate checkpoint licence on the scenario page. Confirm checkpoint reuse rights for use beyond the demo. Loci provides a file-opening workflow for the output. [Fiji plugin licence](https://github.com/CSBDeep/CSBDeep_fiji/blob/master/LICENSE.txt) · [CSBDeep Python licence](https://github.com/CSBDeep/CSBDeep/blob/main/LICENSE.txt) · [Edmond data record](https://doi.org/10.17617/3.FDFZOF)

### OrganoidTracker 2.0

Run detection, tracking and marginalization in OrganoidTracker. In Loci, select the corresponding calibrated native 3D OME-TIFF time series with uniform OME timing. In **Analyze → Track over time**, enter the upstream time point for the first image frame, declare the graph's origin and confirm that the image and graph share the native grid. Choose **Choose .aut graph…** to grant access to the plain v1 D3 node-link JSON file. The importer checks the spatial calibration and time interval. Supported graphs use consecutive links, at most one parent and two daughters per node, and no image offsets. [OrganoidTracker repository](https://github.com/jvzonlab/OrganoidTracker) · [Betjes et al., Nature Methods](https://doi.org/10.1038/s41592-025-02845-6)

Review links and divisions against the source planes. Loci preserves the original link probability and the context-aware marginal probability as separate optional scores. Missing scores remain unavailable. Loci's timed-label tracker runs independently. The v3 mouse intestinal organoid weights archive and separate example dataset each declare CC-BY 4.0. The external application is GPL-2.0, with MIT terms for source files marked by the publisher. The example archive also contains tracking results. Check terms for any separately requested data. [Weights v3](https://doi.org/10.5281/zenodo.18479952) · [Example data and results](https://doi.org/10.5281/zenodo.13982844)

## Reviewing study results

Review a proposed result against the original image at the scale relevant to the research question. Author annotations, predicted labels, and a researcher's corrected revision have different provenance. Loci keeps the model and runtime identities and the review decision with the result. Weights, images and software each have their own licence. The example credit identifies the image terms. The model record gives the publisher's terms for the weights.

## Spotiflow live-cell example

Open **File → Model Zoo → Spotiflow → Detect spots** on a scalar fluorescence plane. Review the optional CPU setup and install the model, or choose the verified files on disk. Preview the detections on the original plane and save the point table. Use the terminal commands below to reproduce the gallery field with the upstream software.

Spotiflow 0.6.5 with the released `fluo_live` model found **921 centers** in `datasets/telomeres/test/img_001.tif`. At a three-pixel Euclidean tolerance, 878 predictions matched the 914 manual annotations one-to-one. Median distance among matches was 0.108 px. This single HeLa field illustrates a source-bound point return. The 92 rings in the gallery mark the detections inside its 224 × 224 display crop. [Peer-reviewed methods](https://doi.org/10.1038/s41592-025-02662-x) · [Field and annotations](https://doi.org/10.5281/zenodo.14914082) · [Model release](https://github.com/weigertlab/spotiflow-models/releases/tag/0.6.0)

The official 2D CSV records `y,x,intensity,probability`, including fractional coordinates relative to the full-resolution plane. Spotiflow rounds the positions to four decimal places and reports interpolated source intensity separately from its detection probability. Loci reads the nearest original source pixel independently. The first detection in this field is at y 280.6371, x 284.2208. Its reported intensity is 134.80, its probability is 0.868, and source pixel (281, 284) reads 140. [Upstream CSV writer](https://github.com/weigertlab/spotiflow/blob/0.6.5/spotiflow/cli/predict.py)

To reproduce the gallery, obtain the model archive and source dataset explicitly. Extract `fluo_live/`, the test image and its annotation CSV. Use the official Spotiflow environment and run the following from the repository root. The fixture script verifies all three input files before rendering the same crop in both panels.

```sh
spotiflow-predict "$TEST/img_001.tif" --model-dir "$MODEL/fluo_live" --device cpu \
  --n-tiles 4 4 --exclude-border 0 --subpix true --subpix-radius 0 --out-dir "$RESULTS"
python scripts/fixtures/spotiflow_telomeres.py \
  "$TEST/img_001.tif" "$TEST/img_001.csv" "$RESULTS/img_001.csv"
```
