# <img src="desktop/assets/loci-mark-128.png" width="40" height="40" align="absmiddle" alt=""> Loci

**Open-source image analysis for research.** Explore a microscopy stack, measure cells and trace a row in your results table back to the pixels it came from. Loci keeps the source image, analysis settings, corrections and review history together in a local study.

[Interactive tour](https://sidd-bme.github.io/loci-app/) · [First study](docs/workflows/FIRST_STUDY.md) · [Supported formats](docs/CAPABILITY_MATRIX.md) · [Model Zoo](#model-zoo) · [Assistant connection](#assistant-connection) · [Build from source](docs/BUILDING.md)

[![Loci displaying a human iPSC colony with an amber membrane network, aqua microtubules and violet nuclei. Open the interactive workbench tour.](site/media/fluorescence.webp)](https://sidd-bme.github.io/loci-app/#modes)

*Six optical sections of a human iPSC colony, shown as a maximum-intensity projection. Plasma membrane, GFP-labelled α-tubulin and DNA. [Allen Institute for Cell Science · BBBC034v1](docs/media/tour/README.md#fluorescence-and-cell-measurements)*

## Download

| Platform | Package | Before you install |
| --- | --- | --- |
| Apple silicon · macOS 14+ | [Recommended beta 3 · build 96 · 462 MB ZIP](https://github.com/sidd-bme/loci-app/releases/download/v0.2.0-beta.3/Loci-0.2.0-beta.3-darwin-arm64.zip) | Ad-hoc signed, unnotarized |
| Windows x64 | [Beta 5 · build 116 · 506 MB installer](https://github.com/sidd-bme/loci-app/releases/download/v0.2.0-beta.5/Loci-0.2.0-beta.5-win32-x64-Setup.exe) | Unsigned, installs for the current user |

[Verify the download and open Loci](docs/INSTALLATION.md) · [Mac release notes](https://github.com/sidd-bme/loci-app/releases/tag/v0.2.0-beta.3) · [Windows release notes](https://github.com/sidd-bme/loci-app/releases/tag/v0.2.0-beta.5) · [Source and platform coverage](docs/RELEASE_STATUS.md)

**[Mac Preview · build 99](https://github.com/sidd-bme/loci-app/releases/tag/v0.2.0-beta.4)** is an optional Apple silicon download for trying the grouped tools, list view and saved-table permissions. It is ad-hoc signed and unnotarized. Use a copy of your study. [Verify the Preview ZIP](docs/INSTALLATION.md#mac-preview-build-99)

**[Windows x64 · build 116](docs/INSTALLATION.md#windows-x64-beta-5-unsigned)** includes local CPU inference, optional NVIDIA acceleration for Cellpose, and a resource meter. If you have build 96, back up your study and download the new installer manually. [Compare the downloads](docs/CAPABILITY_MATRIX.md).

**Try it offline.** Choose **Try a synthetic example** on the opening screen. The [first study](docs/workflows/FIRST_STUDY.md) walks through measuring three rectangles with known areas, correcting one label, reviewing a revision and reopening the saved study. No model or assistant account is needed.

## Measurement and review

### Which cells meet both criteria?

In this stem-cell field, **19 of 38** labelled objects have an area of 120–350 µm² and a nearest-centroid distance of 10–40 µm. [Select a point in the interactive plot](https://sidd-bme.github.io/loci-app/#workflows) to find its outline in the image and inspect the distance to its neighbour.

[![Cell outlines, a cell area histogram and a plot of area against nearest-centroid spacing](site/media/cell-measurements.webp)](https://sidd-bme.github.io/loci-app/#workflows)

Cellpose-SAM v2 predicted the labels from a windowed RGB image at Z40. Loci imported them on the original XY grid and used the native calibration and scalar measurement channel. You can [import your own labels](docs/EXTERNAL_LABELS.md), [explore objects](docs/OBJECT_POPULATIONS.md) or query a saved study from the terminal.

### Command line

```sh
loci objects --project colony.loci-study --area 120:350 --spacing 10:40 --limit 3
loci locate 4 --project colony.loci-study
```

The first command prints three of the 19 matches. The second locates label 4 at zero-based row **Y = 91**, column **X = 346**. Substitute your study path, filters and label. [CLI setup](docs/CLI.md#inspect-measured-objects) · [Recorded output](site/media/cli-objects.webp)

### Where do two segmentation methods disagree?

![Hoechst-stained U2OS nuclei with an outline overlay and a ring on one unmatched object, beside a list of disagreements](site/media/compare-nuclei.webp)

The two methods found almost the same number of objects. Looking at individual masks tells a different story.

| One BBBC039 U2OS field | Objects | Matched at IoU ≥ 0.50 | Unmatched |
| --- | ---: | ---: | ---: |
| BioImage.IO nuclei model | 66 | 56 | 10 |
| Connected components | 67 | 56 | 11 |

The ring marks model label 49, an unmatched object covering 851 px². Connected components used a raw threshold of 520 and a minimum area of 20 pixels. The comparison measures agreement on one field. Assessing accuracy requires an independent reference. [Inspect this comparison](docs/AGENT_ACCESS.md#compare-two-segmentation-methods-with-your-assistant) · [Data and model credits](docs/media/tour/README.md#fluorescence-and-cell-measurements)

## Image views

Adjust each channel’s contrast independently, compare two views or detach the viewer onto a second display. Display settings leave the raw measurements unchanged. [Explore the workbench](https://sidd-bme.github.io/loci-app/workbench.html)

| [3D confocal microscopy](docs/USING_LOCI.md#inspect-scalar-volumes-and-mpr) | [Whole-slide brightfield](docs/WHOLE_SLIDE_SUPPORT.md) |
| --- | --- |
| ![Full Loci window showing linked sections and a teal 3D rendering of an Arabidopsis ovule](site/media/volume-3d.webp) | ![Pale pink and purple H&E tissue at high magnification, with a navigator marking its location on the full slide and a 50 µm scale bar](site/media/whole-slide.webp) |
| Follow one voxel through three orthogonal sections of a 256 × 256 × 243 *Arabidopsis* ovule, read directly from an Imaris IMS file. | Navigate the 46,000 × 32,914 pixel Aperio CMU-1 slide and inspect a native-resolution region. |
| **[Time series and lineage](docs/ORGANOIDTRACKER.md)** | **[Linked medical planes](docs/USING_LOCI.md#medical-research-sources)** |
| ![Organoid fluorescence with a selected tracking endpoint on its source plane and a lineage table beside the image](site/media/organoid-lineage.webp) | ![Linked axial, coronal and sagittal T1 MRI slices with a shared crosshair and a 3D orientation view](site/media/linked-mri.webp) |
| Inspect an imported OrganoidTracker graph with 6,802 detections and 6,665 links over 51 frames. Select a link to revisit its endpoints. | Follow the crosshair in an ICBM152 T1 MRI with 0.5 mm isotropic spacing. The source geometry supplies physical orientation and coordinates. |

<details>
<summary>Inspect a calibrated line and an exported channel figure</summary>

![Scalar digital holographic cell image with a saved line, endpoint handles and a distance readout](site/media/phase-microscopy.webp)

In this calibrated digital holographic image, the saved line spans **13.589 µm** between two points selected with **Draw & measure**. [Source and calibration](docs/media/tour/README.md#image-modes) · [Source-bound annotations](docs/USING_LOCI.md#draw-source-bound-annotations)

![Two grayscale fluorescence channels from a stem-cell field beside their magenta and green merge and a 20 µm scale bar](site/media/channel-figure.webp)

This figure shows plasma membrane and β-actin from the same native section. In **Display → Export rendered image**, choose grayscale channels and a merge, then set a row or column layout. Loci includes the display windows and can add a calibrated scale bar to the PNG or 16-bit rendered TIFF. Quantitative measurements still use the original channel values. [Channel figures](docs/CHANNEL_FIGURES.md) · [Source credit](docs/media/tour/README.md#fluorescence-and-cell-measurements)

</details>

## Model Zoo

Choose a task in **File → Model Zoo…** to inspect the required inputs, example, weights, licence and evidence for each method. In the Mac beta 3 download, **11 of 15 profiles** run locally after setup. Four support results produced in other software.

The [Mac Preview and current source](docs/CAPABILITY_MATRIX.md) offer **15 local workflows in 17 profiles** on supported systems. In **List view**, sort by model file size and compare inputs. Open a profile for its example, tested platforms and memory guidance. For local Cellpose, check the estimated workspace for your selected region before running.

[![Model Zoo showing task and execution filters above credited microscopy examples](site/media/model-zoo.webp)](https://sidd-bme.github.io/loci-app/models.html)

- **Segment or detect.** Draw a µSAM box around an object, segment nuclei with StarDist 2D, produce paired masks with InstanSeg or locate spots with Spotiflow.
- **Check the setup.** The Mac app includes the Cellpose runtime. Each checkpoint is a separate opt-in download or local import of about 1.23 GB. Some profiles require an additional runtime or publisher-provided files.
- **Bring your own results.** Import labels or a tracking graph, or open a restored image alongside the original acquisition.

[Browse the model directory](https://sidd-bme.github.io/loci-app/models.html) · [Inputs, setup and licences](docs/MODEL_LIBRARY.md) · [Check the source version against your download](docs/CAPABILITY_MATRIX.md)

### Can my corrections improve the next image?

In the **development source**, [Train & adapt](docs/TRAIN_AND_ADAPT.md) lets you freeze reviewed image and mask pairs, train a compact or large cell model, and compare its predictions with a baseline on the same fields. Keep acquisitions together when splitting the data. Zoom into a missed cell, switch between the two masks and the reference, and save the model with the study.

Run locally with the optional training worker or [connect a Linux computer or cluster](docs/REMOTE_WORKFLOW.md). Review the transfer and resource estimates before sending images. Published downloads have their own [feature and version guide](docs/CAPABILITY_MATRIX.md).

## Assistant connection

You can give an assistant a specific task and watch it work beside the image. For example, after selecting the source, channels and installed model, try this request.

> Find cells using the membrane channel. Measure mean β-actin intensity in each predicted cell. Show me the outlines before saving.

![Six Cellpose predictions with teal boundaries on the membrane image. The preview identifies channel 0 as input and channel 1 for raw measurements, with a separate approval control.](site/media/cellpose-review.webp)

In this 256 × 256 crop, Cellpose-SAM v2 predicted six objects. The model used the membrane channel. Loci measured the raw β-actin values inside each mask. [Follow the multichannel walkthrough](docs/AGENT_ACCESS.md#find-cells-in-one-channel-and-measure-another)

In **Connect an assistant**, choose the client and the scope of access. Use **Check connection** to see which client connected. The MCP server runs locally. An external host and its provider can receive the image content and records you share. Review institutional data rules before connecting. [Host setup](docs/CLI.md#vision-assistants-and-local-mcp-access) · [Permissions and revocation](docs/AGENT_ACCESS.md#policy-lifecycle)

<details>
<summary>See the connection and a retained plan</summary>

![The native assistant panel beside the membrane image, with Open in Codex and Check connection available for the granted workspace](site/media/assistant-connect.webp)

![Agent workspace after disconnection, with two completed steps and a saved classical result linked from the plan](site/media/agent-plan.webp)

This retained BBBC039 plan comes from an MCP test client run. The classical result contains 67 measurement rows. [Capture provenance](docs/media/tour/README.md#workflows)

</details>

## From a field to a study

| Goal | Start here |
| --- | --- |
| Open an acquisition | [Native formats](docs/CAPABILITY_MATRIX.md) · [CZI, ND2 and LIF conversion](docs/VENDOR_CONVERSION.md) |
| Define the measurement | [Quantification](docs/QUANTIFICATION.md) · [Spatial distance bands](docs/SPATIAL_DISTANCE_BANDS.md) · [Registration](docs/REGISTRATION.md) |
| Repeat a method | [Visual workflows](docs/WORKFLOWS.md) · [Remote compute](docs/REMOTE_WORKFLOW.md) |
| Share a reviewed revision | [Review and export](docs/USING_LOCI.md#inspect-provenance-review-and-export-one-result) · [Scientific data packages for Python and R](docs/SCIENTIFIC_DATA_EXPORT.md) · [Channel figures](docs/CHANNEL_FIGURES.md) |

## Watch Optical Section

*Optical Section* follows a light-sheet embryo volume, an assistant session on two H&E melanoma fields and a spatial analysis of lymphocytes relative to a tissue boundary. [Watch the film (2:04)](https://cdn.jsdelivr.net/gh/sidd-bme/loci-app@3fbe1c4cfd36f8b9cb8c199270a75d151cac3981/docs/media/optical-section.mp4) · [Download MP4 (18.6 MB)](https://github.com/sidd-bme/loci-app/raw/3fbe1c4cfd36f8b9cb8c199270a75d151cac3981/docs/media/optical-section.mp4) · [Film credits and methods](docs/media/optical-section-credits.md)

## Installation and documentation

Loci is research software. Verify that the method, calibration and model are suitable for your data. When publishing, cite the release version or source commit and the datasets and models you used. [Image and capture credits](docs/media/tour/README.md) · [Media archive](docs/media/README.md)

The core is available under Apache-2.0. Model weights and third-party components have their own terms. Contributions to readers, analysis methods, accessibility, documentation and reproducible examples are welcome.

[Install](docs/INSTALLATION.md) · [Build](docs/BUILDING.md) · [User manual](docs/USING_LOCI.md) · [Documentation index](docs/README.md) · [Contribute](CONTRIBUTING.md) · [Security](SECURITY.md)

[Licence](LICENSE) · [Notice](NOTICE) · [Third-party notices](THIRD_PARTY_NOTICES.md)
