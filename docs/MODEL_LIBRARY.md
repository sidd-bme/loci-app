# Model Zoo

Open **Model Zoo** on the welcome screen, **File → Model Zoo…** in a study, or **Model Zoo…** in **Analyze → Segment & measure**, and search by task, specimen or modality.

In the [build 177 catalog](CAPABILITY_MATRIX.md#model-workflows-by-version), **Runs in Loci** has 77 profiles with 89 local model choices. Related checkpoints share a tile. Search or switch to **List view** to see individual profiles. Mac Preview build 177 and Microsoft Store 1.0.177.0 share this catalog. Older installers, including standalone Windows build 116, have fewer profiles. Individual runtimes vary by platform.

**Import results** opens existing Mesmer labels or an N2V2 SEM restoration. To run a related task in Loci, try InstanSeg for fluorescence or the PyTorch N2V2 model for SEM. These use different weights. Check the inputs and output type before switching.

If a protocol names a checkpoint, paste its ID into **Search all tools** and open the first match. For example, `cellpose-sam` selects the original checkpoint and `cellpose-sam-v2` selects v2. In the terminal, use `loci guide models spotiflow-smfish-3d` for an exact checkpoint or `loci guide models --find "denoise SEM"` to search.

## Set up once on this computer

1. On the welcome screen or in a study, open **Model Zoo**. Search for a task or a specific checkpoint. Pick a **Checkpoint** on models with multiple choices. Switching checkpoints changes the example and the setup details.
2. Check the download size, free-space estimate, publisher terms and input requirements. Choose **Download model**, **Set up model and runtime**, or **Set up runtime** (when weights are already installed). The full Apple silicon development build offers 88 choices from the welcome screen. For the BioImage.IO nuclei model, open a study and choose **Install for this study**. No download starts when browsing.
3. Keep working while setup runs. Use the status button in the workbench header to return to that checkpoint or cancel setup. A completed runtime stays available for the next attempt. Keep Loci open until setup finishes. If a checkpoint transfer breaks partway through, Loci can request the remaining bytes up to three times during that download. The whole file must pass size and SHA-256 checks before use. Cancelling discards the partial file.
4. Open the image you want to analyze. Choose the run action, check the selected channel and scale and review the result. Installing a model never starts analysis.

Open **On this computer** to see managed storage by size. Shared runtimes appear separately. Select a model to inspect its readiness. **Check storage** refreshes the totals. A partial count means Loci could not safely inspect every file. These totals exclude your studies and original files.

### Bring your own model

Under **On this computer → Import model…**, choose a supported ONNX package folder with its metadata and reference inputs and outputs. Loci checks the package locally. In a study, choose **Use in study** to copy a compatible package or reuse its verified study copy. To import straight into one study, choose **Analyze → Use a model → Import model package…** (expand **Local import memory** and **Package requirements** to check limits before importing, or choose **Browse Model Zoo…**).

Check the input and output tile shapes, channel names and Y × X scale against your acquisition. Confirm each **Model input** source channel, the **Probability output**, and 1–32 **Raw measurement channels**, then choose **Preview model overlay** before **Save preview as result**. Defaults come from the package. A channel number cannot identify a stain. A scale mismatch requires a matching image or a documented, scientifically justified **Explicit compatibility override**. A passing reference check establishes that the supplied example runs on this CPU. Assess accuracy and rights separately.

## Choose a model

- **Tile view** shows examples. In **List view**, compare tasks and inputs. Focus a model and use the arrow keys to move up or down, or `Home` and `End` to jump to the first and last rows. Select **File size** to cycle through smallest first, largest first and catalog order. Entries without a known size sort last.
- For a local model, open **Memory & storage** to see installed and free RAM where available. **Refresh memory** takes a new reading. The listed size covers the model file or installation archive. For example, PUMA lists the converted weights, while the publisher’s ZIP is 2.52 GB. Allow extra space for the runtime and unpacked files.
- **Platform support and tested use** lists system requirements and the workflows tested on specific images. Assess accuracy on your own specimens. Check **Setup & workflow** for the next step and **Rights, reference & provenance** for credits and terms.

## Compare cells in one field

**Analyze → Image models** can use masks you have already measured. Select a
complete native field and choose the model that answers your question.

- **DeepProfiler Cell Painting** compares the appearance of 2–256 nuclear
  objects in one five-channel acquisition. Segment the DNA channel or import
  registered nuclear labels. Confirm the channel mapping from the acquisition
  record and choose **Find similar cells**. Change **Reference cell** to
  rerank instantly, select a match to locate it on the image or copy the
  similarities or all 672 features. Nearby cells can share pixels in their
  128 × 128 crops. Edge crops include zeros. Compare within this field only.

- **Nimbus V1** scores a marker across up to 1,024 whole-cell masks in a
  single field. Check the raw intensity and area beside the continuous
  score. **Table on other display** keeps the image visible while you sort
  or locate cells. Use **Copy table** for full precision. Each field has its
  own normalization.

These tables stay local to the open image. Saving a study retains the
masks. To recover a table after closing the study, reopen the field and run
the model again. Use the copy actions to keep the values separately.

## Inspect an example

For Cellpose-SAM, µSAM, StarDist 2D and Spotiflow, use **Compare with** to put a second prediction on the left. The selected checkpoint stays on the right. Drag the divider or use the slider’s arrow keys. Both views use the same bundled field. For µSAM, compare sizes within one microscopy type. Comparing examples works offline and leaves setup and analysis unchanged. Choose **Original image** to return to the source, or expand **Example display settings** to see how each output was produced.

When an example pairs a measurement with a prediction, the divider follows the same location in both images. Inspect **Original** or the output alone, or drag the divider across the same coordinates. Restorations show estimated intensities. Segmentation examples overlay labels on the source. Point-detection examples mark individual centers. A source-only example illustrates the input. Expand the example information for the image licence, processing and prediction origin.

| Model | Example and workflow |
| --- | --- |
| Cellpose-SAM | Compare two checkpoints on the same three-channel stem-cell colony section. The original predicts 35 cells and v2 predicts 38. **Segment & measure** runs the model and measures selected channels. |
| µSAM for light and electron microscopy | Compare Tiny, Base and Large on a confocal DAPI nucleus or a FIB-SEM mitochondrion. Draw a box to save a native 2D mask. Light microscopy also offers a standalone TIFF handoff. |
| StarDist 2D · Fluorescence nuclei | Compare Versatile fluorescence and DSB 2018 on the same field. Each detects 48 objects, with different boundaries. Run the verified model locally on a scalar 2D plane in **Analyze → 2D nuclei** with pilot preview, human review and native object measurements, or import external labels. |
| BioImage.IO 2D Nuclei Boundary ONNX | Inspect the supplier's 256 × 256 image and 45 connected components derived from the predicted foreground. Use the verified ONNX package in **Use a model**. |
| PUMA tissue nnU-Net, fold 4 | Compare the predicted epidermis with the original melanoma H&E training tile. Open **Epidermis model** for the supported local tissue workflow. |
| LIVECell phase contrast | Compare the original CHO-K1 phase-contrast field with the model’s oversegmentation. Preview a native region, then save cell labels and measurements from the original channel. |
| Mouse Embryo Live 3D | Compare the light-sheet input with the authors’ probability map. Preview a membrane-labelled volume crop and inspect predicted cell boundaries and the original intensities at each Z plane. |
| MindGrab brain extraction | Inspect the native sagittal section and predicted brain mask from the 1 mm T1-weighted MNI152 template. In **Brain extraction**, generate the mask and skull-stripped MRI on the acquisition grid. |
| PlantSeg, Arabidopsis ovules | Segment a calibrated cell-wall crop locally in 3D. Inspect cells and their in-crop raw intensity and volume. |
| Mesmer, multiplex tissue | Inspect the DAPI and wheat germ agglutinin channels of a mouse kidney specimen. Return one external cell or nuclear instance plane for measurement. |
| DynaCell, iPSC nuclear virtual stain | A 2D phase-contrast photograph shows the WTC-11 colony. The local virtual-staining workflow requires a reconstructed **3D Phase3D** acquisition with the stated calibration. |
| CARE, low-light 3D planaria | Compare nuclear fluorescence in a low-light volume with the registered prediction from the original CSBDeep Fiji checkpoint. Preview a native region, then save the predicted location, scale and original detector values. You can also open an external restoration as a separate image. |
| OrganoidTracker 2.0 | Compare the original intestinal organoid fluorescence with 15 predicted nuclear centers. Select a native movie region to detect centers or open a published lineage in **Track over time**. |
| StarDist3D, Tapenade | Inspect a Hoechst-stained mammalian gastruloid and the instances on one plane through a registered 3D prediction. Run the published model on a native fluorescence volume, then open the nuclear labels and inspect each nucleus’s volume and raw intensity. An existing label stack can also be imported. |
| N2V2, scanning electron microscopy | Inspect the noisy and restored SEM field at the same display range. Open the external float restoration as a separate source. The authors' deposited reference comes from a training field. |
| InstanSeg, fluorescence | In Analyze, open **Nuclei and cells**, select fluorescence channels and segment a native region. Review the two saved layers and their raw channel measurements independently. The existing TIFF importer accepts previously computed labels. |
| Spotiflow · Fluorescent spots | Compare Live cells, General, HybISS and Synthetic on one field. Choose **Detect spots** on a full fluorescence plane, preview the proposed centres and save the detections. Click a row to locate the spot on the source. Select a reviewed mask on the same grid to count detections per object. **Analyze → Detected points** also opens a Spotiflow CSV from an earlier experiment. |

These examples establish registration and illustrate outputs on specific fields. Estimating accuracy on a new domain requires independent reference annotations. The [model selection and workbench priorities](design/MODEL_ZOO_SELECTION.md) document the evidence and acceptance criteria for other candidates.

The same catalog is available offline without opening a study. Search by checkpoint with `loci guide tools HybISS` or `loci guide tools "StarDist DSB 2018"`. To see the filenames, hashes and defaults, look under `selection.variants` in the parent profile. For example, `loci guide models spotiflow-fluo-live --json` lists four 2D detectors and two 3D detectors. List the profiles with `loci guide models`, or inspect a workflow with `loci guide models instanseg-fluorescence --json`. An assistant can search with `find_models`, request one profile by ID or set `granted_only` to narrow results to this session. It can also read `loci://guides/models` and `loci://guides/models/{model_id}`. Installed packages, available compute and study grants determine which actions the session can run.

For an offline method with no learned weights, **Analyze → Segment & measure** includes classical thresholding, connected components and watershed.

## Workflow and platform coverage

The table below covers the original workflows. See the [version matrix](CAPABILITY_MATRIX.md#model-workflows-by-version) for every current profile and where to open it. A **preview** runs the model and displays its prediction for inspection. A **direct run** saves a result or writes derived images. In **Image models**, you can also compare cells or follow tracks using saved masks. Copy the results you need before closing the image.

| Profile | First use | Preview, run and retained output | macOS arm64 evidence | Windows x64 | Other hosts |
| --- | --- | --- | --- | --- | --- |
| Cellpose-SAM original and v2 | Choose the checkpoint version, then download or import its exact file | Preview the chosen region, then save instance labels and original-channel measurements. An explicitly granted assistant can propose a preview for approval. | 97 exercised both checkpoints on the same BBBC034 crop. Both yielded six cells with different boundaries. A connected Codex session requested v2 setup. After the researcher granted access, Loci downloaded and verified the publisher’s 1.23 GB checkpoint. The v2 desktop, CLI and connected Codex predictions agreed on labels and raw measurements. Separate measurement-channel access, correction, export, revocation and cold reopen were exercised with v2. | 116 previewed and saved both CPU checkpoints on BBBC034. A separate v2 run on an RTX 4070 Laptop GPU reproduced its own reference. All three exported and reopened offline. | CPU execution depends on the installed runtime. Package journey unverified. |
| µSAM Light Microscopy | Download the pinned checkpoint or select its file | Draw a box, preview its predicted boundary, then save the mask. A separate action imports existing TIFF labels. | 96 private file install and public download, running cancellation, retry, save and model-free cold reopen. | 116 ran Tiny, Base and Large on one DAPI section. Each reproduced its own reference mask, measurement and offline readback. | POSIX host and exact Torch/SAM runtime required. Package journey unverified. |
| µSAM EM organelles | Select electron microscopy and a size, then download or select that exact file | Preview a box on one native scalar section and save the mask with raw measurements. | Source checks for Tiny, Base and Large include desktop download, local file install, two publisher boxes, a U2-OS FIB-SEM box, save, portable study restore and offline reopen. Packaged verification is pending. | EM checkpoints unverified. | Packaged execution unverified. |
| StarDist 2D fluorescence | Install shared CPU environment and this model’s ZIP, or select existing local copies | Pilot or plane preview, then save nuclear labels and raw measurements | 94 tested Versatile with cancellation. 119 and 120 tested DSB 2018 from setup through pilot, save, review and cold reopen. | The optional CPU environment loaded StarDist. Full packaged inference remains unverified. | Supplied runtime requires Apple silicon macOS or Windows x64. |
| BioImage.IO nuclei boundary ONNX | Install the study model from the catalog or import the exact local package | Inspect the CPU preview, save it, correct labels and reopen | 92 local import, preview, adoption, export and cold reopen. | 76 hosted x64 catalog download, offline inference, save, correction and cold reopen on BBBC039. | Compatible ONNX Runtime required. Package journey unverified. |
| PUMA tissue nnU-Net | Download the original 2.52 GB publisher ZIP, select a local copy or import verified weights with their receipt. | H&E preview, exact adoption, raw measurements and export | 92 verified the two-file import, preview, cancellation, adoption and model-free cold reopen on a training tile. 97 verified the original archive in the packaged workflow and reproduced the reference arrays. | Local NTFS model store. Packaged tissue inference remains unverified. | POSIX store and locked CPU runtime required. Package journey unverified. |
| LIVECell phase contrast | Download or select the pinned checkpoint. The CPU decoder is part of the supported worker. | Preview cell outlines on the selected crop, then save instance labels and original-channel measurements | 97 verified publisher download and local checkpoint selection, preview, cancellation, save and model-free cold reopen. All 139 reference instances and their raw measurements matched. | Local CPU runtime. Packaged instance prediction remains unverified. | Supplied runtime requires Apple silicon macOS or Windows x64. |
| Mouse Embryo Live 3D | Download or select the original MIT state dictionary | Compare the middle probability plane with its raw input. Save both native volumes and inspect any Z plane. | 97 verified publisher download and local checkpoint selection, preview, both saved volumes and cold reopen without weights. All 524,288 probability values were within 0.000046 of the reference. | Local NTFS checkpoint store. Packaged 3D prediction remains unverified. | POSIX store and exact CPU runtime required. Package journey unverified. |
| PlantSeg ovules | Install the decoder. Download or choose the original weights and configuration. | Preview the center section with predicted boundaries, then save cell IDs and raw measurements on the calibrated ZYX crop | 95 managed decoder and imported weights, cancellation, save and cold reopen. Build 97 also reopened the N590 crop with independently verified labels and measurements. | The optional CPU environment loaded the decoder. Packaged inference remains unverified. | Supplied decoder requires Apple silicon macOS 14 or later or Windows x64. |
| InstanSeg fluorescence | Download the released archive or select its ZIP | Preview both compartments, then save paired nuclear and whole-cell layers with independent IDs and raw measurements | 94 archive download, cancellation, save and cold reopen for both layers. Released labels matched for 25 nuclei and 30 cells. | Windows CPU runtime and local checkpoint store. Packaged inference remains unverified. | Exact CPU runtime required. Package journey unverified. |
| Mesmer multiplex tissue | Select existing DeepCell model-9 results. Access to the original academic-use weights is unresolved | Preview and import one externally produced YX compartment label plane, then quantify on the native channel | 92 catalog and generic import checked. A Mesmer-produced mask with confirmed producer identity through cold reopen remains unverified. | External labels only. Model-specific return unverified. | External labels only. Model-specific return unverified. |
| DynaCell iPSC nuclear stain | Download from Biohub or choose original checkpoint | Preview the predicted nuclear signal against the phase volume. Save the measured phase and predicted nuclear signal in a paired OME-TIFF. Keep the output with the study. | 92 offline file install, full-volume numerical check, save and cold reopen. 97 repeated the saved-volume and cold-reopen checks with a local checkpoint. | Fixed local NTFS publication tested. Full Windows model prediction and cold reopen unverified. | macOS or Linux with the supported CPU runtime. Linux package journey unverified. |
| CARE Planaria | Install the shared CPU environment and download the CSBDeep demo ZIP, or choose verified local files | Preview the crop, then save its location, scale and original raw intensity. Inspect each layer offline. | 97 verified shared runtime registration, publisher download and local archive selection, native preview, save and cold reopen. All three arrays matched the reference. The same nine sections rendered correctly without weights after reopening. | The optional CPU environment loaded CARE. Packaged restoration remains unverified. | Supplied runtime requires Apple silicon macOS or Windows x64. External image opening available. |
| OrganoidTracker 2.0 | Download the publisher’s v3 package or select the original ZIP. The bundled CPU worker reads the position checkpoint. | Preview centers at one time point, inspect the original signal and save the exact preview. Import upstream links in **Track over time**. | Build 98 exercised both installation routes on a calibrated two-frame crop. All 15 centers and original intensities matched the reference on the selected frame. A fresh app reopened the study and located a saved center without weights. | Local CPU position detection and external graph import. Packaged position detection remains unverified. | The desktop provides graph import. A Linux package journey is unverified. |
| MindGrab | Download the verified BrainChop runtime once, or choose the publisher archive. Select a new output folder. | Preview a registered mask boundary, then write the brain mask, stripped MRI and provenance. Open the derived images in the study. | 97 downloaded the publisher runtime, previewed the brain boundary, extracted both native-grid outputs and reopened them on the MNI152 template. | 116 verified preview, extraction, the mask and all stripped values on one MNI152 template, geometry and cold reopen. Requires an x86-64-v3 CPU. | Supported archives target Apple silicon macOS 13.2 or later and Windows x64. |
| StarDist3D Tapenade | Install or register the shared CPU runtime and download or select the model ZIP | Preview nuclear boundaries on the central section, then save registered instances and original-channel measurements | 92 local setup, active cancellation, save and cold reopen. 95 repeated inference on the 951-nucleus crop. The 94 managed install receipt covers the shared runtime. Independent desktop verification of Tapenade’s own ZIP transfer remains open. | The optional CPU environment loaded StarDist3D. Packaged inference remains unverified. | Supplied runtime requires Apple silicon macOS or Windows x64. |
| N2V2 SEM | Run denoising externally and choose its output image | Open the restored data as a separate source with its own display settings | 92 registered noisy/restored pair and cold reopen. Native inference remains external. | External image only. Windows return unverified. | External image only. Package return unverified. |
| Spotiflow 2D | Install the opt-in CPU runtime and released detector weights, or supply the prepared setup | Preview proposed points, then save centers. Imported CSV centers can also be counted within registered objects. | 94 managed runtime and weights, cancellation, preview, 921 saved centers and cold readback. 92 independently tested the CSV return. 118–120 tested General, HybISS and Synthetic from setup through cold reopen. Build 120 also checked point navigation. | The optional CPU environment loaded Spotiflow. Packaged detection remains unverified. | Supplied runtime requires Apple silicon macOS or Windows x64. |

See [release status](RELEASE_STATUS.md) for the distribution and verification limits of each build.

## Model records

### Run Tapenade on a 3D volume

Open the original scalar fluorescence stack and select **Model Zoo → StarDist 3D, Tapenade → Run on this volume**. On first use, choose the prepared CPU environment and the publisher’s model ZIP. Loci verifies both locally. On later images, select the time, nuclear fluorescence channel and region, then choose **Run and save nuclear labels**. Use **Open 3D labels** to inspect the result. A saved nuclear instance has a source position, a volume in µm³ and measurements from the original intensity channel.

This profile uses the gastruloid checkpoint with 0.7 µm isotropic sampling on Apple silicon or Windows x64. It accepts 16–64 planes, 32–512 pixels per side in XY and up to 6.5 million voxels per chosen region. Selecting a different region changes the intensity normalization and the context at its edges. The 3D estimates need review when used on a new specimen. [One-time runtime setup and exact model](../scripts/optional/TAPENADE.md) and [authors’ training data and methods](https://doi.org/10.7554/eLife.107154.3)

### MindGrab brain extraction

Open a calibrated, uncropped structural head MRI as a medical source. Choose **Model Zoo → MindGrab → Open brain extraction**, then either download BrainChop and choose **Extract brain…** or select the official `brainchop-1.1.3-macos-arm64.tar.gz` (Mac) or `brainchop-1.1.3-windows-x86_64.zip` (Windows) archive through **Choose runtime and extract brain…**. Select a new output folder. Starting the preview or extraction declares that the selected source is an uncropped structural head MRI. Loci verifies the archive and embedded executable by SHA-256. The supplied profiles run on Apple silicon with macOS 13.2 or later and Windows with an x86-64-v3 CPU. Both use two CPU threads with turbo mode off. [Publisher release](https://github.com/neuroneural/brainchop-core/releases/tag/v1.1.3) · [MindGrab paper](https://doi.org/10.1016/j.neuroimage.2026.122074)

Open `brain-mask.nii.gz` and `brain-stripped.nii.gz` from the result panel to review the boundary in the linked slice views. The mask is binary. The stripped image retains the decoded MRI intensities and dtype inside the mask and contains zeros outside. This includes any intensity scaling declared in the NIfTI header. Both outputs retain the native grid, including the NIfTI qform and sform reference codes and transforms. The receipt reports the number of included voxel centres and their volume in mm³. The adjacent `provenance.json` records the registered source fingerprint, source file hash, physical affine, runtime, settings and output hashes.

The standalone research workflow accepts a scalar, single-file NIfTI-1 in millimetres, up to 32 Mi voxels and 256 MiB for either the encoded or decoded image. The projected acquisition must fit the centred 256 mm model field along each physical axis. Check MRI contrast and acquisition coverage before starting. The output represents one brain foreground class. An automatic mask needs review, particularly for images with altered anatomy or extensive pathology. The publisher’s evaluations and training references are described in the paper. [Methods and evaluation](https://pmc.ncbi.nlm.nih.gov/articles/PMC13527664/)

The CLI uses the same model and the registered medical image fingerprint shown by `loci sources`.

```sh
loci brain-extract --project /path/to/Study.loci-study \
  --source SOURCE_ID --source-sha256 REGISTERED_SOURCE_SHA256 \
  --runtime-archive /path/to/brainchop-1.1.3-macos-arm64.tar.gz \
  --destination /path/to/new-brain-extraction --json
```

### Cellpose-SAM versions

In **Cellpose-SAM**, use **Checkpoint** to select **Original (April 2025)** (`cpsam`) or **v2 (June 2026)** (`cpsam_v2`). Both examples use the same three-channel BBBC034 field. Changing the selection switches the example, file identity and action in **Analyze**. Download or import each checkpoint separately.

The registered local profile uses Cellpose `4.2.1.1` and the `cpsam_v2` checkpoint from publisher revision `7c61431b5fbb`. Its SHA-256 is `0f1cc3f7ecdd8a037a57c6c48d9d8921391be4cbce3fa9f13c3e3a2e1253c667`. The original `cpsam` checkpoint has a separate profile in Loci. The Cellpose-SAM preprint describes the method family. The versioned file and publisher's model notes identify v2. [Pinned v2 weights](https://huggingface.co/mouseland/cellpose-sam/blob/7c61431b5fbb078f3296754bd15d9f51b320f837/cpsam_v2) · [Publisher's model notes](https://cellpose.readthedocs.io/en/latest/models.html) · [Pachitariu, Rariden & Stringer, bioRxiv preprint](https://doi.org/10.1101/2025.04.28.651001) · [Original Cellpose method, Nature Methods](https://doi.org/10.1038/s41592-020-01018-x)

#### NVIDIA setup on Windows x64

Cellpose works on the CPU with either checkpoint. **Auto** uses the CPU on Windows. For local GPU segmentation, select **CUDA** under **Compute device**. Loci checks for an NVIDIA GPU with compute capability 7.5 or newer and a driver that supports CUDA 13. Hardware acceleration in the image viewer does not establish CUDA availability.

1. Review the download and disk check. The optional environment downloads 2.28 GB from software publishers and needs 12 GiB free during setup. Checkpoint downloads are separate.
2. Choose **Install NVIDIA runtime**. Setup may take several minutes. **Cancel NVIDIA setup** stops the installation. You can continue on **CPU**.
3. Once installed, choose **Segment image**. Loci verifies the installed environment before execution. Check the actual device in the saved result. **Preview on CPU** still uses the CPU, and saving that preview preserves its CPU prediction. Different devices can produce slightly different boundaries.
4. If verification fails, choose **Check or repair setup…** and review the disk and download requirements. **Verify and repair NVIDIA runtime** checks the files, reuses verified downloads and retrieves any missing or damaged components from their publishers. Opening the panel alone starts no downloads.

[Local model training](TRAIN_AND_ADAPT.md) can use the same optional installation. The memory allowance below controls host memory. A larger allowance cannot increase dedicated GPU memory.

#### Cellpose memory preflight

1. In **Analyze → Segment & measure**, choose **Segment with → Cellpose-SAM** or **Cellpose-SAM v2**, one plane, and the region to segment. For a scalar image, select **Measure raw channel**. The local preflight estimates workspace from the crop, source data type, channels and settings without decoding pixels or loading weights.
   Loci saves a normalized image at full crop resolution. If it would exceed 512 MiB (67,108,864 pixels), choose a smaller **Analysis region**. Increasing the memory allowance or resizing the model input cannot change this storage limit.
2. Expand **Estimated workspace** to see the last available RAM reading. Choose **Refresh estimate** to check again. Set **Memory allowance** or choose **Use recommended** when offered. Local runs on Mac and Windows start at 256 MiB. Larger machines offer choices above 8 GiB, leaving at least 2 GiB or 10% of installed memory outside those choices, whichever is greater. If the estimate exceeds your allowance, try a smaller crop or increase the allowance when RAM permits. The engine checks the allowance at run time even when the estimate is unavailable.
3. The allowance covers image processing. It reserves no RAM and excludes the model and runtime. When you select a non-CPU device setting, the GPU estimate includes model copies and batch buffers. On Windows, choosing **CUDA** explicitly requires the optional NVIDIA runtime. If the device or the installation fails verification, choose CPU or repair the runtime. **Preview on CPU** stays on CPU regardless of this setting. Remote targets skip the local estimate.

### μSAM Light Microscopy Generalist

Open an original scalar light microscopy image. Select **Model Zoo → μSAM for light and electron microscopy**, choose a **Light microscopy** checkpoint and select **Segment with a box**. Use the source controls to select the channel, Z plane and time point. Choose **Draw box** or enter the XYXY bounds directly. Coordinates are zero-based pixel centres, and both endpoints lie inside the image. The full native plane must be uint8, uint16 or float32, with 2–4,096 pixels per side and at most 4,194,304 pixels.

For Base, choose **Download checkpoint (375 MB)** from BioImage.IO or **Choose checkpoint** for the original `vit_b.pt`. Loci checks the 375,023,499-byte file and its SHA-256 (`ffe862fa5b58d78375506041faf0eb3927ced5b5391e8be383e6d7ac07aed924`). The authors declare CC BY 4.0. Inference runs on local CPU. [Publisher checkpoint descriptor](https://hypha.aicell.io/bioimage-io/artifacts/diplomatic-bug/files/rdf.yaml?version=v3)

To [compare predicted boundaries](USING_LOCI.md#compare-µsam-masks-on-one-object), pin one preview and try another size on the same box. **Save** names the model whose mask will be kept. For a direct run, choose **Run box prompt**, then **Open saved mask** to review or edit the saved labels. Each prompt creates a separate result on the full native grid. A prompt may return an empty mask. [Archit et al., Nature Methods](https://doi.org/10.1038/s41592-024-02580-4)

**Open standalone TIFF handoff** retains the external YX and ZYX workflow. It targets the `vit_b_lm` profile in the SAM1 registry of `micro-sam v2.0.1`. Its BioImage.IO record is **diplomatic-bug 1.2**. The publisher pins `vit_b.pt` and `vit_b_decoder.pt` with xxh128 digests `fe9252a29f3f4ea53c15a06de471e186` and `708b15ac620e235f90bb38612c4929ba`, respectively. Use the external tool on the exported image. Loci checks the returning labels against the exported source and native grid. [BioImage.IO card used by the standalone handoff](https://bioimage.io/#/artifacts/diplomatic-bug/v0) · [Pinned upstream registry](https://github.com/computational-cell-analytics/micro-sam/blob/d45ab70ece93a9eb3ca1e237b9067767b0a18263/micro_sam/v1/util.py) · [Archit et al., Nature Methods](https://doi.org/10.1038/s41592-024-02580-4) · [Standalone handoff guide](EXTERNAL_LABELS.md#offline-standalone-μsam-interchange)

The example shows one prompted nucleus on a 1,360 × 1,020 native DAPI section. The binary mask contains 12,759 foreground pixels and matches independent upstream replay across the field. Both comparison layers use the same display window. The thumbnail crops around the prompted nucleus and its neighbours. [Native image crop](../desktop/src/renderer/model-zoo/examples/micro-sam-vit-b-lm/source.png) · [Source dataset](https://doi.org/10.5281/zenodo.4462097)

### µSAM EM organelles

Open a scalar electron microscopy section. In **Model Zoo → μSAM for light and electron microscopy**, select an **EM organelles** checkpoint and choose **Segment with a box**. In Analyze, check that **Microscopy** says **Electron microscopy**. Draw one box around a mitochondrion or nucleus, preview it and inspect the boundary before saving. Changing the microscopy type clears the comparison. Tiny, Base and Large share the same plane and prompt limits as the light microscopy workflow above. The interactive task uses one checkpoint and excludes the automatic segmentation decoder.

[Archit et al., Nature Methods](https://doi.org/10.1038/s41592-024-02580-4) report results by structure and prompt in Fig. 4 and Extended Data Figs. 5–8. Inspect scale and prompt placement on your own images. Performance can be poor for other structures such as the endoplasmic reticulum or neurites. The [training dataset list](https://github.com/computational-cell-analytics/micro-sam/blob/d201e917384daeb70790886eea0a121a6a9c5b25/doc/datasets/em_organelles_v2.md) identifies MitoEM, MitoLab and Platynereis. Check underlying dataset terms separately.

The [SAM1 registry in micro-sam v2.0.2](https://github.com/computational-cell-analytics/micro-sam/blob/d201e917384daeb70790886eea0a121a6a9c5b25/micro_sam/v1/util.py) points to BioImage.IO v2. For each interactive checkpoint, the v2 and v3 descriptors give the same weight SHA-256. Loci uses v3, which includes reference box prompts. Anwai Archit and Constantin Pape declare [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) for the weights. Download each checkpoint separately. At each size the EM and light microscopy files have identical names and byte counts. Loci checks the selected SHA-256 and keeps each in its own directory.

| Checkpoint | Registry name | Publisher descriptor | Bytes | Example foreground pixels and provenance |
| --- | --- | --- | ---: | ---: |
| Tiny | `vit_t_em_organelles` | [greedy-whale](https://hypha.aicell.io/bioimage-io/artifacts/greedy-whale/files/rdf.yaml?version=v3) | 40,677,198 | [49,259](../desktop/src/renderer/model-zoo/examples/micro-sam-vit-t-em-organelles/credit.json) |
| Base | `vit_b_em_organelles` | [noisy-ox](https://hypha.aicell.io/bioimage-io/artifacts/noisy-ox/files/rdf.yaml?version=v3) | 375,023,499 | [49,316](../desktop/src/renderer/model-zoo/examples/micro-sam-vit-b-em-organelles/credit.json) |
| Large | `vit_l_em_organelles` | [humorous-crab](https://hypha.aicell.io/bioimage-io/artifacts/humorous-crab/files/rdf.yaml?version=v3) | 1,249,494,635 | [51,178](../desktop/src/renderer/model-zoo/examples/micro-sam-vit-l-em-organelles/credit.json) |

The [shared 8-bit crop](../desktop/src/renderer/model-zoo/examples/micro-sam-vit-b-em-organelles/source.png) comes from Ilya Belevich and Eija Jokitalo, with Natalia Szyrynska and Tim Zaversek, [Deep learning segmentation projects of FIB-SEM dataset of U2-OS cell](https://doi.org/10.5281/zenodo.10043461) (2023, CC BY 4.0). Loci extracted 1,440 × 1,080 native pixels at X=1,340, Y=144 on the central plane of `U2OS_cells_z0572.am`. The largest four-connected region labelled mitochondria supplied the box `[532, 493, 823, 995]` in zero-based crop pixel centres. All three overlays show Loci predictions from that one prompt. The display preserves grayscale values. Inference scales the plane range of 28–255 to uint8. Measurements use original intensities.

For the U2-OS crop, an independent replay with the BioImage.IO adaptor and [pinned Meta SAM](https://github.com/facebookresearch/segment-anything/blob/dca509fe793f601edb92606367a655c15ac00fdf/segment_anything/utils/transforms.py) matched every mask pixel and model score. In a separate check, each CPU checkpoint reproduced both binary masks deposited with its descriptor, across 4,143,404 mask pixels per checkpoint. The maximum absolute difference in the model scores was below 0.00006. These checks establish reproduction on those inputs. The shared annotation-derived prompt and pixel counts cannot establish accuracy or rank the models.

### StarDist 2D · Fluorescence nuclei

Select **Versatile fluorescence** or **DSB 2018 · paper**. Both share the CPU runtime with Tapenade and CARE. Each uses its own verified archive, weights and thresholds. On the same public BBBC038 example, Versatile marks 46,727 pixels and DSB 2018 marks 48,518 pixels. The count alone would hide this difference. Check the contours on your own image.

The DSB 2018 archive `python_2D_paper_dsb2018.zip` contains `weights_last.h5` and has SHA-256 `4c11cf68512341d9e8ce3d1278c64ceb8ac400582739f85fcab079a2e82840d2`. Its probability and overlap defaults are about 0.4178 and 0.50. [Publisher registry](https://github.com/stardist/stardist/blob/main/stardist/models/__init__.py)

#### StarDist Versatile Fluorescence Nuclei

Open a native scalar 2D fluorescence image and select **Model Zoo → StarDist 2D → Versatile fluorescence → Run on this plane** (or **Analyze → 2D nuclei**). On first use, choose the shared verified StarDist CPU environment (the same optional CPython 3.12 / TensorFlow 2.16 / StarDist 0.9.2 environment used by Tapenade StarDist3D; if already registered for Tapenade, it is reused automatically) and either click **Download checkpoint (5.1 MiB)** or select a local `python_2D_versatile_fluo.zip` archive. Loci verifies the exact archive size (5,320,433 bytes), archive SHA-256 (`4ad678d0758eed6e55625f1b5ae30771e59adb79f1239e09b9772eac8846c3dd`), and all three checkpoint members (`config.json`, `thresholds.json`, `weights_best.h5`) before execution.

Select the nuclear fluorescence channel, Z plane and time point, and adjust `prob_thresh` (default `0.4791`) or `nms_thresh` (default `0.30`) as needed. Choose **Run and save nuclear labels** or use **Preview pilot crop** (centered 256 × 256) or **Preview plane** first. Both preview and full runs are cancellable. Saved `stardist-nuclei-2d` results retain exact raw-channel measurements and support native **Details & export** decisions, **Edit labels & ROIs** corrections (creating a separate `corrected-labels` child while leaving the model prediction immutable), study save and cold reopen. External label TIFF import remains available under **Import 2D nuclear labels**.

The profile accepts native `uint8`, `uint16` or `float32` scalar 2D planes from 32 to 4,096 pixels per axis, up to 4,194,304 pixels per run, using deterministic single-thread CPU execution and the upstream unclipped 1st–99.8th percentile normalization. Code and released weights declare BSD-3-Clause terms; the 2018 Data Science Bowl (BBBC038) training-data lineage requires independent review before commercial use. [Shared optional StarDist CPU runtime setup](../scripts/optional/TAPENADE.md) · [Publisher release and model weights](https://github.com/stardist/stardist-models/releases/tag/v0.1) · [Schmidt et al., MICCAI](https://doi.org/10.1007/978-3-030-00934-2_30) · [External label guide](EXTERNAL_LABELS.md)

### BioImage.IO 2D Nuclei Boundary ONNX

Open a study and choose **Install for this study** in Model Zoo or **Analyze → Use a model**. Loci downloads 111.2 MiB from BioImage.IO, verifies each file and runs the publisher's reference test on the CPU. You can cancel the download. Once installed, select a fluorescence channel and preview the model offline with a 2 GiB working-memory budget. Check the outlines before saving or correcting the result.

The installer reads three pinned files from the BioImage.IO `affable-shark` v0 artifact on `hypha.aicell.io`. They accompany Constantin Pape's Zenodo publication. The upstream package contains several weight formats. The study stores the verified ONNX adapter and its reference tensors.

Use **Save study…** to make a copy that retains its installed model. A portable study archive carries the model identity and leaves the weights out. After importing that archive, reinstall the catalog model or use **Re-import model package…** with the exact local package. **Import model package…** also accepts a local ONNX-only Loci manifest or a supported single-weight BioImage.IO 0.5 package offline. The upstream `weights.onnx` has SHA-256 `df913b85947f5132bcdaf81d91af0963f60d44f4caf8a4fec672d96a2f327b44`. The catalog-installed `0.1.0-publication-20261015-r2` adapter has package SHA-256 `774aa0c53566c9f995af02c905863c0ca86b71460f93c3a11fe101b11c5ba582`. The earlier independently checked, locally adapted `0.1.0-zenodo-v7` package has SHA-256 `94259d554d02f43c4d5fa116f0e9e647be4be5c7ed00fb7555b141a9e9f2937b`. The CPU reference check compares two float32 output channels and establishes technical runtime compatibility only, not biological or clinical accuracy. [Zenodo weights and model documentation](https://zenodo.org/records/6647674) · [Ronneberger et al., U-Net architecture](https://doi.org/10.1007/978-3-319-24574-4_28) · [Local package format and qualification](MODEL_PACKAGE_FORMAT.md#shared-research-workflow-evidence)

The gallery example was generated with the same upstream ONNX weights in the `0.1.0-publication-20261015-r2` adapter. Its credit records the full package identity, foreground threshold and source image. [Example execution record](../desktop/src/renderer/model-zoo/examples/bioimageio-nuclei-boundary-onnx/credit.json)

Touching nuclei can merge when the foreground channel is thresholded into connected components. On one annotated BBBC039 field, this setting produced 66 objects and matched 62 of 71 manually outlined nuclei at an intersection-over-union threshold of 0.50. On five further fields, object-level F1 ranged from 0.77 to 0.91. These values describe the tested fields and settings. Check representative images from your own acquisition before comparing object counts. [BBBC039 images and manual outlines](https://bbbc.broadinstitute.org/BBBC039)

### PUMA tissue nnU-Net

PUMA is a melanoma dataset and challenge. Loci's `puma-tissue-cpu` version `0.1.0` implements the **fold-4 nnU-Net PlainConvUNet tissue baseline**. It normalizes a complete native H&E RGB plane and retains the original tissue classes. Epidermis is class 4. In **Epidermis model**, download the original publisher archive or choose **Import original PUMA archive…** and select the publisher’s `checkpoints.zip` (2.52 GB). Loci verifies the archive and prepares the exact fold-4 network weights locally. **Import weights & receipt…** also accepts the previously converted pair. [Pinned baseline implementation](https://github.com/tueimage/PUMA-challenge-baseline-track1/tree/211782054387f0d28e170ed565cdfb6e8b53d1a7) · [Zenodo upstream weights](https://zenodo.org/records/14651631) · [Schuiveling et al., GigaScience](https://doi.org/10.1093/gigascience/giaf011) · [Loci provisioning and review](TISSUE_MODELS.md)

The displayed PUMA example uses a full 1024 × 1024 training tile from the authors' public dataset. Loci ran the registered weights on all nine overlapping windows with four mirror evaluations each. The overlay highlights the model's epidermis class. It illustrates the inference on this field and supplies no independent test of accuracy. [Source image and CC0 dedication](https://zenodo.org/records/15050523)

### PlantSeg · Arabidopsis ovules

Open an original scalar confocal stack and choose **File → Model Zoo → PlantSeg → Segment 3D plant cells**. Choose the cell-wall channel and time. The supported acquisition grids have 0.235 µm Z and either 0.075 or 0.15 µm XY spacing. Choose **Draw XY region** and set the Z range under **Edit crop**, or choose **Use central crop**. Loci shows the source context and model grid before inference. The model uses up to eight adjacent source voxels per side, clipped to the source bounds.

On Windows x64 or Apple silicon with macOS 14 or later, review the optional decoder and checkpoint installation or choose verified local files. With the ovule cell-wall channel selected, choose **Run and save cell labels**, then **Open 3D labels**. Watershed and Multicut convert the boundary prediction to uint32 cell IDs on the original crop grid. Cell volumes and raw intensity measurements cover the selected region. Cells touching the crop border may extend beyond it.

Zenodo record 7772553 supplies the checkpoint and configuration and declares CC BY 4.0. PlantSeg code is MIT. The authors also deposited the ovule images and masks in BioImage Archive accession S-BIAD1392. Its record lists no separate licence, so the archive points users to EMBL-EBI Terms of Use. [Versioned checkpoint and file checksums](https://zenodo.org/records/7772553) · [Ovule data record](https://www.ebi.ac.uk/biostudies/bioimages/studies/S-BIAD1392) · [Archive licence FAQ](https://www.ebi.ac.uk/bioimage-archive/help-faq/) · [PlantSeg methods and resolution experiments](https://doi.org/10.7554/eLife.57613)

To import externally produced labels instead, choose **Open volume label importer** and select the same scalar source, time, channel and half-open Z range in Loci. Use a single-series TIFF with explicit ZYX axes, one unsigned scalar YX page per plane, Orientation 1, zero background and every original ID preserved. Explicit calibration must match the source. Check peripheral walls and adjacent cells at multiple depths before adoption. The importer previews the middle XY plane. [External label profiles](EXTERNAL_LABELS.md)

On a held-out 48 × 96 × 96 crop from ovule N590, Loci preserved all 442,368 imported label voxels and the raw-channel measurements for all 38 predicted cells. With Multicut, 18 of 24 reference cells matched at IoU ≥ 0.50 (object F1 0.581). All six missed references touched a crop face. This check covers one crop, with limited evidence for whole-ovule accuracy. [Publisher benchmark data for Figure 3](https://cdn.elifesciences.org/articles/57613/elife-57613-fig3-data1-v2.zip)

In a separate [six-stack test](PERFORMANCE.md#plantseg-on-fixed-test-crops), the decoder returned labels on three of the six preselected crops. It could not identify exterior background on the other three. Check the crop context and the boundaries of individual cells before using the measurements.

### InstanSeg fluorescence

Open a scalar fluorescence image and choose **Model Zoo → InstanSeg → Segment nuclei and cells**. Install the 18.3 MiB checkpoint from the publisher or choose its ZIP on disk. The local CPU worker runs offline after setup. Select a native region from 32 to 1,024 pixels per side and choose which registered channels to use. Acquisition spacing, when available, controls resampling to the model’s 0.5 µm working grid. The saved masks always use the native grid.

Each run saves a nuclear layer and a whole-cell layer together. Each layer has its own object IDs and review history. Open either layer to inspect an object’s raw intensities across the selected channels. On the publisher’s two-channel reference field the 25 nuclear and 30 whole-cell masks matched every deposited label pixel. This is a reference check on one field. [Published model and test arrays](https://github.com/instanseg/instanseg/releases/tag/instanseg_models_v0.1.1) · [ChannelNet methods preprint](https://doi.org/10.1101/2024.09.04.611150)

### Mesmer · multiplex tissue

Use DeepCell 0.12.10 externally with the model-9 archive. Supply one batch item with two native channels in nuclear, then membrane/cytoplasm order. Pass the measured XY microns per pixel to `Mesmer().predict` and select `whole-cell` or `nuclear`. Save the returned `[0, :, :, 0]` plane as uint32 after checking IDs are nonnegative and fit. Use a single-page scalar YX TIFF, Orientation 1, with zero background. Select the corresponding native T/Z and raw measurement channel in Loci. Inspect weakly stained and out-of-focus regions before confirming alignment. [Publisher tutorial](https://deepcell.readthedocs.io/en/master/app-gallery/mesmer.html) · [Peer-reviewed evaluation](https://doi.org/10.1038/s41587-021-01094-0)

DeepCell pins `MultiplexSegmentation-9.tar.gz` by MD5 in the application registry. The historical model-9 download service was unavailable in December 2026. The publisher now provides a separately trained, access-controlled PyTorch version. Its predictions require their own qualification. [Publisher’s newer model](https://huggingface.co/vanvalenlab/torch-mesmer) The code, pretrained weights and TissueNet training data have modified Apache terms limited to non-commercial academic use. [Versioned registry](https://github.com/vanvalenlab/deepcell-tf/blob/eb3d61975549f75ac52561fbaa9215134a39e3f1/deepcell/applications/mesmer.py) · [Model and dataset terms](https://deepcell.readthedocs.io/en/master/API-key.html)

## Inspect a 3D virtual stain

Select **DynaCell iPSC nuclear virtual stain → Open virtual stain control**. Choose **Install from Biohub** or **Import checkpoint…** once per application profile. Loci verifies the 368 MiB checkpoint and runs it locally on CPU. The checkpoint and the upstream VisCy code carry BSD-3-Clause terms. [November 2026 preprint](https://doi.org/10.48550/arXiv.2611.02324)

Open a calibrated scalar OME-TIFF of unperturbed WTC-11 iPSCs with the float32 channel named **Phase3D**. This profile accepts reconstructed phase on the native 512 × 512 grid with 15–40 Z sections, 0.290 µm Z and 0.108 µm XY spacing, and a local axis-aligned origin. Select the time point and the **Phase3D** channel. Starting a preview or prediction declares that this channel comes from unperturbed WTC-11 iPSCs. **Predict nuclear stain…** creates a new folder with a two-channel OME-TIFF and a provenance record, then opens the predicted volume in the study. Channel 1 shows normalized predicted nuclear signal. Channel 2 preserves the original phase. The record identifies the source, model, runtime, and normalization statistics for the entire selected field. Keep this folder with the study. Local prediction supports macOS, Linux, and Windows x64 on fixed local NTFS storage. On Windows, use ordinary drive-letter paths for the source, checkpoint and new output folder. Network paths and junctions are refused. The exported OME-TIFF can be inspected independently. [DynaCell study and model release](https://biohub.github.io/dynacell/)

On matched interiors from four WTC-11 test fields, predicted and measured nuclear signal correlated at Pearson *r* = 0.48–0.77. The model had lower mean absolute error than a field-median prediction on three of the four fields. On the three additional fields, it underestimated 99–100% of the scored voxels at or above the field’s 99th fluorescence percentile. These observations support inspecting spatial structure in this cell line. Use measured fluorescence for intensity quantitation. The Allen Institute's terms apply to its microscopy images and derivatives. [Allen iPSC microscopy study](https://pubmed.ncbi.nlm.nih.gov/36599983/) · [Image use terms](https://www.allencell.org/terms-of-use.html)

### CARE · low-light 3D planaria

For native restoration, select **Restore a 3D region**, install the shared CPU runtime and select **Download demo checkpoint (3.7 MB)** or choose the publisher ZIP from disk. Select a region of the native uint16 low-light Planaria nuclear fluorescence channel. Choose **Preview restoration** or **Run and save restoration**. The saved result includes location, scale and the unchanged raw detector values. The scale is the fitted Laplace scale in normalized model units.

For a Fiji restoration, open a scalar 3D fluorescence stack and choose **Plugins → CSBDeep → Demo → 3D Denoising - Planaria**. The Fiji demo downloads the model and displays the estimated Laplace location as the restored image. The model also estimates a scale parameter that describes intensity uncertainty. Save the restored result as a separate calibrated TIFF or OME-TIFF. Choose **Open restored volume…** in Model Zoo and grant access to that local file in the image picker. Adjust its display in **Image & channels** and use **Save study** to retain your view settings. [CSBDeep demo](https://csbdeep.bioimagecomputing.com/scenarios/denoisingplanaria/) · [Fiji instructions](https://github.com/CSBDeep/CSBDeep_website/wiki/Fiji-Command-%E2%80%93-3D-Denoising-%28Planaria%29) · [Weigert et al., Nature Methods](https://doi.org/10.1038/s41592-018-0216-7)

Keep the raw acquisition and record the model, input and settings with the derived file. Check axes, voxel spacing and spatial correspondence before comparison. Opening the file does not establish registration or validate restoration. Use **Analyze → Register & resample** when you need to record a transform. Use measured fluorescence for intensity comparisons unless you have qualified the restored intensities against paired high-SNR data from the same imaging regime. [Registration workflow](REGISTRATION.md)

The Fiji plugin uses BSD-2-Clause, the CSBDeep Python toolbox uses BSD-3-Clause, and the Edmond paper data record declares CC0 1.0. The publisher offers `model-planaria.zip` as a demo and gives no separate checkpoint licence on the scenario page. Confirm checkpoint reuse rights for use beyond the demo. The download comes directly from CSBDeep. A local checkpoint and a separately restored image can also be opened in Loci. [Fiji plugin licence](https://github.com/CSBDeep/CSBDeep_fiji/blob/master/LICENSE.txt) · [CSBDeep Python licence](https://github.com/CSBDeep/CSBDeep/blob/main/LICENSE.txt) · [Edmond data record](https://doi.org/10.17617/3.FDFZOF)

### LIVECell phase contrast

Choose **Run LIVECell on this plane** on a native uint8 phase-contrast field. Use a crop of 32–512 pixels per side. The preview outlines individual predictions. Saving also measures the selected raw channel within each object. On one held-out A172 crop, 43 of 97 intersecting reference cells matched at IoU ≥ 0.50, among 47 predictions. On the gallery’s independent CHO-K1 EVICAN crop, none of the 160 predictions matched the eight annotated cells at that threshold. Inspect the specimen and crop borders before interpreting a count. These are single-field observations. [Published model](https://doi.org/10.5281/zenodo.6647688) · [LIVECell study](https://doi.org/10.1038/s41592-021-01249-6) · [EVICAN study](https://doi.org/10.1093/bioinformatics/btaa225)

### Mouse Embryo Live 3D

Choose **Predict boundaries in this volume** and select one membrane-labelled light-sheet channel. Starting the preview or prediction declares that the selected channel shows mouse embryo cell membranes. The predictor accepts one scalar 32 × 128 × 128 ZYX crop in uint8, uint16 or float32. It casts the selected voxels to float32 and runs on the native grid. The publisher describes 1.0 × 0.2 × 0.2 µm ZYX training sampling. The example TIFF has unknown acquisition spacing and remains in pixel coordinates. The saved raw layer retains its original dtype and values. The other layer contains a float32 boundary probability at each voxel. On the authors' 524,288-voxel test crop, the source CPU implementation had a maximum absolute probability difference of 0.000046 from the published output. These probabilities do not identify individual cells. [Published weights, architecture and paired reference volumes](https://doi.org/10.5281/zenodo.7774490) · [Authors’ segmentation workflow](https://github.com/kreshuklab/mouse-embryo-seg) · [Bondarenko et al., EMBO Journal](https://doi.org/10.15252/embj.2022113280)

### OrganoidTracker 2.0

In **Model Zoo → OrganoidTracker 2.0**, open the position detector. Download the publisher’s package or select a local copy. Choose the fluorescence channel, time point and native region to inspect. The supported movie has a 2 µm Z step, 0.32 µm XY sampling and a uniform time interval. The detector uses the selected frame and its successor, reusing the last frame at the end of the movie. Compare centers with the original sections, then save the preview. Each row retains native ZYX coordinates and the original intensity at that center. Physical coordinates are relative to the source grid origin.

For a headless run, submit `organoid_positions_preview` with `loci submit --run` and save the returned preview ID and SHA-256 using `loci organoid-positions save`. Use `list` and `show` to reopen saved sets without the checkpoint.

For an existing lineage, select the corresponding calibrated native 3D OME-TIFF time series with uniform OME timing. In **Analyze → Track over time**, enter the upstream time point for the first image frame and declare the graph's origin. Use **Choose .aut graph…** to select a plain v1 D3 node-link JSON file that matches the image series, frame numbering and native pixel grid. The importer checks the spatial calibration and time interval. Supported graphs use consecutive links, at most one parent and two daughters per node, and no image offsets. [OrganoidTracker repository](https://github.com/jvzonlab/OrganoidTracker) · [Betjes et al., Nature Methods](https://doi.org/10.1038/s41592-025-02845-6)

Review links and divisions against the source planes. Loci preserves the original link probability and the context-aware marginal probability as separate optional scores. Missing scores remain unavailable. Loci's timed-label tracker runs independently. The v3 mouse intestinal organoid weights archive and separate example dataset each declare CC-BY 4.0. The external application is GPL-2.0, with MIT terms for source files marked by the publisher. The example archive also contains tracking results. Check terms for any separately requested data. [Weights v3](https://doi.org/10.5281/zenodo.18479952) · [Example data and results](https://doi.org/10.5281/zenodo.13982844)

## Reviewing study results

Review a proposed result against the original image at the scale relevant to the research question. Author annotations, predicted labels, and a researcher's corrected revision have different provenance. Loci keeps the model and runtime identities and the review decision with the result. Weights, images and software each have their own licence. The example credit identifies the image terms. The model record gives the publisher's terms for the weights.

## Spotiflow checkpoints

One local CPU runtime supports four detector archives. Pick a checkpoint in Model Zoo or **Analyze → Detected points**. Switching detectors clears an unsaved preview and leaves saved tables intact. Each prediction locates candidate spots in one channel. Transcript identities and molecular decoding are outside this workflow. [Publisher descriptions and training domains](https://weigertlab.org/spotiflow/pretrained.html)

All examples use the **same** 1,024 × 1,024 public telomere field. The last column counts one-to-one matches to 914 annotations within three native pixels. These are reproducibility checks on one field. They cannot establish a ranking across microscopes or validate a HybISS acquisition.

| Checkpoint | Archive stem | Predicted centers | Matched centers |
| --- | --- | ---: | ---: |
| Live cells | `fluo_live` | 921 | 878 |
| General | `general` | 968 | 885 |
| HybISS | `hybiss` | 742 | 732 |
| Synthetic | `synth_complex` | 989 | 867 |

### Spotiflow live-cell example

Spotiflow 0.6.5 with the released `fluo_live` model found **921 centers** in `datasets/telomeres/test/img_001.tif`. At a three-pixel Euclidean tolerance, 878 predictions matched the 914 manual annotations one-to-one. Median distance among matches was 0.108 px. This single HeLa field illustrates a source-bound point return. The 92 rings in the gallery mark the detections inside its 224 × 224 display crop. [Peer-reviewed methods](https://doi.org/10.1038/s41592-025-02662-x) · [Field and annotations](https://doi.org/10.5281/zenodo.14914082) · [Model release](https://github.com/weigertlab/spotiflow-models/releases/tag/0.6.0)

The official 2D CSV records `y,x,intensity,probability`, including fractional coordinates relative to the full-resolution plane. Spotiflow rounds the positions to four decimal places and reports interpolated source intensity separately from its detection probability. Loci reads the nearest original source pixel independently. The first detection in this field is at y 280.6371, x 284.2208. Its reported intensity is 134.80, its probability is 0.868, and source pixel (281, 284) reads 140. [Upstream CSV writer](https://github.com/weigertlab/spotiflow/blob/0.6.5/spotiflow/cli/predict.py)

To regenerate the examples for development, obtain the published model archive and source dataset explicitly. Extract the matching model folder, test image and annotation CSV. Set `CHECKPOINT` to the archive stem from the table. Use the official Spotiflow environment and a fresh output directory per checkpoint. The fixture script verifies the three input files before rendering the same crop in both panels.

```sh
spotiflow-predict "$TEST/img_001.tif" --model-dir "$MODEL/$CHECKPOINT" --device cpu \
  --n-tiles 4 4 --exclude-border 0 --subpix true --subpix-radius 0 --out-dir "$RESULTS"
python scripts/fixtures/spotiflow_telomeres.py --model "$CHECKPOINT" \
  "$TEST/img_001.tif" "$TEST/img_001.csv" "$RESULTS/img_001.csv"
```
