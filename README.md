<div align="center">
  <a href="https://sidd-bme.github.io/loci-app/">
    <img src="site/media/loci-symbol.webp" width="68" height="68" alt="Loci emblem">
  </a>
  <h1>Loci</h1>
  <p>
    <strong>A local-first biomedical imaging workbench.</strong><br>
    Explore microscopy stacks, 3D volumes, spatial biology, and plate kinetics — and trace every measured number back to the pixels it came from.
  </p>
  <p>
    <a href="https://sidd-bme.github.io/loci-app/">Website</a> ·
    <a href="#download">Download</a> ·
    <a href="https://sidd-bme.github.io/loci-app/models.html">Model Zoo</a> ·
    <a href="https://sidd-bme.github.io/loci-app/compare.html">Compare</a> ·
    <a href="https://sidd-bme.github.io/loci-app/guide.html">User Guide</a> ·
    <a href="https://sidd-bme.github.io/loci-app/updates.html">Releases</a>
  </p>
  <p>
    <sub>Apache-2.0 · Windows Store 1.0.177.0 &amp; macOS beta 3 · Local Python engine</sub>
  </p>
</div>

<p align="center">
  <a href="https://sidd-bme.github.io/loci-app/">
    <img src="site/media/motion/shoot.webp" width="100%" alt="Loci Black theme displaying a four-channel 3D confocal volume of an Arabidopsis thaliana shoot apical meristem with individual channel display controls and 3D volume toolbar.">
  </a>
</p>

<p align="center">
  <sub>Four-channel 3D confocal volume of an <em>Arabidopsis thaliana</em> shoot apical meristem in Loci’s Black theme (development build 173). Original pixels stay immutable while display colours and ranges adjust freely. Credit: <a href="https://doi.org/10.5281/zenodo.3737795">Galvan-Ampudia et al. (2020)</a>, CC BY 4.0.</sub>
</p>

Loci keeps source images strictly read-only, separates visual display settings from raw measurements, and stores masks, corrections, review history, and verified exports together in a portable local `.loci-study` folder. No cloud account or Conda environment is required to start.

> [!NOTE]
> **Released builds vs. source and previews:** Several captures on this page come from Loci development builds 152–173 to illustrate the current workbench shell. Check [Download](#download) and the [capability matrix](docs/CAPABILITY_MATRIX.md) for exact features in Microsoft Store `1.0.177.0`, Mac beta 3 (`build 96`), Windows standalone beta 5 (`build 116`), Mac Preview (`build 99`), and this public `main` source tree.

## Download

| Platform & channel | Version | Model Zoo | Signing & updates | Link |
| --- | --- | --- | --- | --- |
| **Windows x64** *(Recommended)* | `1.0.177.0` *(29 Dec 2026)* | 91 choices in 45 groups *(weights separate, runtimes vary)* | Store-signed; managed via Microsoft Store (check in Store) | [**Microsoft Store**](https://apps.microsoft.com/detail/9N9HLLK187WN) |
| **macOS Apple silicon** *(Recommended)* | `0.2.0-beta.3` *(build 96)* | 15 profiles *(11 local after setup)* | Ad-hoc signed, unnotarized ZIP (462 MB, macOS 14+) | [**Download ZIP**](https://github.com/sidd-bme/loci-app/releases/download/v0.2.0-beta.3/Loci-0.2.0-beta.3-darwin-arm64.zip) |
| **Windows x64** *(Standalone)* | `0.2.0-beta.5` *(build 116)* | 17 profiles *(15 local after setup)* | Unsigned per-user Setup (506 MB) for PCs without Store | [**Download Setup**](https://github.com/sidd-bme/loci-app/releases/download/v0.2.0-beta.5/Loci-0.2.0-beta.5-win32-x64-Setup.exe) |
| **macOS Apple silicon** *(Preview)* | `0.2.0-beta.4` *(build 99)* | 17 profiles *(15 local after setup)* | Optional ad-hoc signed ZIP (468 MB); use on a study copy | [**Preview notes**](https://github.com/sidd-bme/loci-app/releases/tag/v0.2.0-beta.4) |
| **Linux, Intel Mac, Windows ARM** | Source engine | — | No desktop installer yet; Linux runs the engine & remote workers | [**Remote & build docs**](docs/REMOTE_WORKFLOW.md) |

[Installation & SHA-256 verification](docs/INSTALLATION.md) · [What’s new in 1.0.177.0](https://sidd-bme.github.io/loci-app/updates.html) · [Capability matrix](docs/CAPABILITY_MATRIX.md) · [Release records](docs/RELEASE_STATUS.md)

**Try it offline in two minutes.** Choose **Try a synthetic example** on the opening screen to follow the [first study walkthrough](docs/workflows/FIRST_STUDY.md) — measure known shapes, edit one mask, review a revision, and reopen the saved study without downloading any model weights.

## Inside the workbench

Adjust per-channel display contrast, compare views side by side, or detach panels onto a second monitor. Quantitative values always read from the original acquisition pixels.

| [Plot-to-pixel measurements](https://sidd-bme.github.io/loci-app/#workflows) | [Spatial gene expression](docs/USING_LOCI.md#inspect-spatial-gene-expression) |
| --- | --- |
| [<img src="site/media/motion/linked.webp" width="100%" alt="Loci Black theme showing 110 segmented U2OS nuclei on the left and a linked area-versus-intensity scatter plot selecting Object 30 on the right.">](https://sidd-bme.github.io/loci-app/#workflows) | [<img src="site/media/workbench/expression.png" width="100%" alt="Loci Black theme showing an AnnData PCA embedding beside a registered mouse brain Visium section and barcode table displaying normalized X and 101 raw Slc17a7 UMIs.">](docs/USING_LOCI.md#inspect-spatial-gene-expression) |
| Select any scatter point or table row to locate its mask on the unaltered native grid. Edits create hashed child revisions rather than overwriting saved results (BBBC039v1, build 173). | Inspect registered Visium tissue sections beside AnnData embeddings with raw UMI counts and normalized expression kept distinct (10x Genomics mouse brain, build 152). |
| **[3D volumes & linked planes](docs/USING_LOCI.md#inspect-scalar-volumes-and-mpr)** | **[Time-lapse tracking](docs/ASSAY_MEASUREMENTS.md)** |
| [<img src="site/media/workbench/mri.png" width="100%" alt="Loci Black theme showing linked axial, coronal, and sagittal T1 MRI planes beside a 3D maximum intensity projection with physical millimeter LPS coordinates and memory budget.">](docs/USING_LOCI.md#inspect-scalar-volumes-and-mpr) | [<img src="site/media/gallery/yeast.png" width="100%" alt="Loci Black theme showing 58 budding yeast cell tracks across 16 time frames beside a migration table reporting path length and mean speed without interpolating gaps.">](docs/ASSAY_MEASUREMENTS.md) |
| Follow one physical coordinate across orthogonal planes and 3D views within an explicit memory budget (ICBM152 T1 MRI, 0.5 mm isotropic, build 152). | Inspect frame-by-frame trajectories, path lengths, and speeds with gaps left explicit rather than interpolated (Cell-ACDC budding yeast, build 152). |

<details>
<summary>More views: multichannel stack, plate kinetics, whole-slide histology, and calibrated figure export</summary>

<br>

| [Multichannel confocal stack](docs/USING_LOCI.md#view-images-and-set-display) | [96-well plate kinetics](https://sidd-bme.github.io/loci-app/examples.html) |
| --- | --- |
| <img src="site/media/workbench/kidney-stack.png" width="100%" alt="Loci Black theme showing plane 9 of 16 of a three-channel mouse kidney confocal stack with non-destructive low, high, gamma, colour, and opacity controls."> | <img src="site/media/gallery/kinetics.png" width="100%" alt="Loci Black theme showing a 96-well absorbance plate map above a kinetic time series comparing wells B3 and A8 across 1,800 seconds."> |
| Step through optical sections and tune channel windows without touching stored intensities (mouse kidney stack, CC0, build 152). | Explore kinetic plate-reader runs alongside well maps and source table lines (Allotropy Gen5 example, MIT, build 152). |
| **[Whole-slide histology](docs/WHOLE_SLIDE_SUPPORT.md)** | **[Calibrated figure export](docs/CHANNEL_FIGURES.md)** |
| <img src="site/media/whole-slide.webp" width="100%" alt="Loci displaying a high-magnification H&E tissue region from the 46,000 by 32,914 pixel Aperio CMU-1 slide with a whole-slide navigator thumbnail and 50 micrometer scale bar."> | <img src="site/media/channel-figure.webp" width="100%" alt="Exported multi-channel figure showing grayscale plasma membrane and beta-actin channels beside their colour merge and a calibrated 20 micrometer scale bar."> |
| Navigate a 46,000 × 32,914 px Aperio SVS slide and inspect level-0 tissue regions (OpenSlide CMU-1, CC0, build 79). | Export matched grayscale channels, a merge, display windows, and a calibrated scale bar as PNG or 16-bit TIFF (BBBC034v1, CC BY 4.0). |

</details>

**Supported formats:** Loci opens TIFF, OME-TIFF, BigTIFF, OME-Zarr, native Imaris `.ims` (via HDF5, keeping GPL Bio-Formats outside the Apache-2.0 core), Aperio SVS, Hamamatsu NDPI, NIfTI, NRRD, CT/MR DICOM, Visium CytAssist (Space Ranger 2), and OrganoidTracker `.aut`. Microsoft Store `1.0.177.0` also lets you browse fields directly in supported Leica LIF (scalar 8-/16-bit LIF v2 planar) and directly covered Zeiss CZI scenes without free mosaic assembly, compare emission spectra on supported Leica scans, and export two-reference spectral maps. ND2, other supported CZI and LIF variants, and earlier builds use the optional Bio-Formats converter (separate Java JDK 11+ and pinned Bio-Formats `8.5.0` JAR). See [format coverage](docs/CAPABILITY_MATRIX.md) and [vendor conversion](docs/VENDOR_CONVERSION.md).

## Model Zoo

<p align="center">
  <a href="https://sidd-bme.github.io/loci-app/models.html">
    <img src="site/media/motion/models.webp" width="100%" alt="Loci Model Zoo in Black theme showing credited input and overlay previews for Cellpose-SAM, microSAM, StarDist 2D, BioImage.IO Nuclei Boundary ONNX, PUMA tissue nnU-Net fold 4, and LIVECell.">
  </a>
</p>

- **Disclosed before download:** Every model card lists required axes, calibration, checkpoint size, weight licence, and credited input/output previews before you fetch anything. Loci never downloads weights or executes model code silently.
- **Coverage by release:** Microsoft Store `1.0.177.0` lists **91 selectable choices across 45 groups** (from 79 engine profiles, including 2 external-result routes and 1 study-specific setup; weights download separately on request and platform runtimes vary). Windows standalone beta 5 (`build 116`), Mac Preview (`build 99`), and this public `main` source tree include **17 profiles (15 local)**; Mac beta 3 (`build 96`) includes **15 profiles (11 local)**.
- **Run locally or import external results:** Run supported segmentation, spot detection, restoration, and tissue models locally after explicit setup, or import masks, tracks, and restored images produced in other tools.

[Browse the interactive Model Zoo](https://sidd-bme.github.io/loci-app/models.html) · [Model setup, inputs & licences](docs/MODEL_LIBRARY.md) · [ONNX package contract](docs/MODEL_PACKAGE_FORMAT.md) · [Train & adapt in source](docs/TRAIN_AND_ADAPT.md)

## Terminal CLI and local MCP

The desktop workbench, the bundled `loci` CLI, and Loci’s local stdio MCP server call the same Python engine contracts, verified for numerical parity in the [four-interface reproducibility harness](docs/REPRODUCIBILITY.md).

<p align="center">
  <img src="site/media/cli-kidney.gif" width="760" alt="Terminal animation showing loci objects querying a saved mouse kidney study for objects between 50 and 100 square micrometers in both plain text and JSON formats.">
</p>

<p align="center">
  <sub>Verbatim build 149 CLI excerpt on a CC0 mouse kidney stack (33 of 434 bright 4-connected regions matching 50–100 µm²; unreviewed regions do not establish cell identity).</sub>
</p>

```sh
# Query measured objects and locate one label on a saved study
loci objects --project study.loci-study --area 50:100 --limit 3
loci locate 41 --project study.loci-study

# Inspect every engine operation available in your installed build
loci discover --json
```

When connecting an external assistant via **Analyze → Connect an assistant**, Loci enforces explicit local trust boundaries:

| Boundary | How Loci enforces it |
| --- | --- |
| **Source images** | Read-only originals; display LUTs and overviews never mutate raw measurements |
| **Assistant grants** | Local stdio MCP only; time-limited, revocable, and scoped to chosen sources, crops, channels, or a single saved Cells table |
| **Prediction approval** | Saving an assistant-triggered model prediction requires one-time human approval bound to the exact preview hash |
| **Model packages** | Explicit opt-in downloads; managed ONNX packages verify SHA-256, reject symlinks and custom executable code, and load tensors with `allow_pickle=False` |

> [!IMPORTANT]
> The MCP server runs locally on your computer, but an external assistant host and its model provider can receive any images, crops, or measurement tables covered by an active grant. Review your institutional data rules before connecting an external assistant.

[CLI reference](docs/CLI.md) · [Policy-bound agent access](docs/AGENT_ACCESS.md) · [Guided MCP walkthrough](https://sidd-bme.github.io/loci-app/#automation)

## Architecture and where Loci fits

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/architecture-dark.svg">
    <source media="(prefers-color-scheme: light)" srcset="docs/assets/architecture-light.svg">
    <img src="docs/assets/architecture-light.svg" width="100%" alt="Loci architecture: Desktop UI, loci CLI, and local stdio MCP share one main-process trust and study boundary, communicating over JSON-lines IPC with an isolated Python engine that reads immutable sources and writes atomic .loci-study and SHA-256 export packages, with optional SSH, Slurm, or PBS remote workers.">
  </picture>
</p>

- **Isolated analysis worker:** Desktop builds bundle a frozen Python engine in its own process, so researchers never manage a Conda environment and heavy computation stays off the UI thread.
- **Bounded memory and atomic saves:** Loci inspects chunk and pyramid metadata before allocating pixels, targeting an 8 GB laptop alongside workstations. Study writes and exports stage and verify before atomic publication, with standalone Python and R readers and SHA-256 manifests.
- **Recoverable remote compute:** Optional [SSH, Slurm, and PBS workers](docs/REMOTE_WORKFLOW.md) disclose transfer scope up front and recover jobs across desktop restarts.

**Where Loci fits:** Loci is built for researchers who want viewing, segmentation, linked plotting, provenance, and export in one local study. Specialized open-source tools remain the stronger choice for their core domains — [Fiji / ImageJ](https://imagej.net/software/fiji/) for 150+ built-in Bio-Formats readers and plugin breadth, [QuPath](https://qupath.readthedocs.io/en/stable/) for gigapixel slide-wide pathology and Groovy batching, [napari](https://napari.org/stable/) for interactive live Python/Dask prototyping, and [CellProfiler](https://cellprofiler.org/) for high-content multi-well screening at scale. Read the full source-linked comparison on **[Compare Loci with other tools](https://sidd-bme.github.io/loci-app/compare.html)**.

## Build from source and contribute

Requires **Node.js >= 24**, **Python 3.11–3.13** (3.12 recommended), and **[`uv`](https://docs.astral.sh/uv/)**.

```sh
git clone https://github.com/sidd-bme/loci-app.git
cd loci-app

# Python analysis engine
cd engine && uv sync --extra dev --extra onnx && uv run ruff check . && uv run pytest

# Electron desktop application
cd ../desktop && npm ci && npm run check && npm start

# Combined source regression suite (desktop + engine)
cd .. && node scripts/run-core-regressions.mjs --mode=source
```

| Directory | Purpose |
| --- | --- |
| `desktop/` | Electron main/preload shell, React workbench UI, and desktop QA suites |
| `engine/` | Isolated Python image reader, measurement engine, CLI, and MCP server |
| `modeling/` | Developer-side training, packaging, and evaluation pipeline for rights-cleared models |
| `docs/` | User manuals, capability matrix, format guides, and scientific contracts |
| `scripts/` | Build, verification, public-surface, and maintenance utilities |
| `site/` | Public showcase website published at [sidd-bme.github.io/loci-app](https://sidd-bme.github.io/loci-app/) |

Contributions to image readers, quantitative methods, accessibility, documentation, and reproducible fixtures are welcome. Start with [CONTRIBUTING.md](CONTRIBUTING.md), the [extension guide](docs/EXTENDING_LOCI.md), [building & packaging](docs/BUILDING.md), or the [documentation index](docs/README.md). Report security vulnerabilities privately through [SECURITY.md](SECURITY.md).

## Citation, credits, and licence

Loci is research software and is not intended for clinical diagnosis. Verify that methods, physical calibrations, and model checkpoints are suitable for your specimen before publishing, and cite the exact release version or source commit alongside the datasets and models you used.

<details>
<summary>Cite Loci (BibTeX)</summary>

```bibtex
@software{loci_imaging_store_177,
  title   = {Loci Imaging: Local-first Biomedical Imaging Workbench},
  version = {1.0.177.0 (Microsoft Store, Windows x64)},
  year    = {2026},
  url     = {https://sidd-bme.github.io/loci-app/},
  license = {Apache-2.0}
}

@software{loci_workbench_beta3,
  title   = {Loci: Local-first Biomedical Imaging Workbench},
  version = {0.2.0-beta.3 (build 96, macOS Apple silicon)},
  year    = {2026},
  url     = {https://sidd-bme.github.io/loci-app/},
  license = {Apache-2.0}
}

@software{loci_workbench_beta5,
  title   = {Loci: Local-first Biomedical Imaging Workbench},
  version = {0.2.0-beta.5 (build 116, Windows x64 standalone)},
  year    = {2026},
  url     = {https://sidd-bme.github.io/loci-app/},
  license = {Apache-2.0}
}
```

</details>

<details>
<summary>Specimen, dataset, and capture credits</summary>

Every workbench capture on this page shows real public microscopy, histology, MRI, spatial, or instrument data rendered in Loci (Apache-2.0). Full per-model licences, display notes, and dataset links live in the [specimen and model credit archive](https://sidd-bme.github.io/loci-app/media/credits.html) and [docs/media/tour/README.md](docs/media/tour/README.md).

- **Shoot apical meristem (`site/media/motion/shoot.webp`, build 173):** Galvan-Ampudia, C. S., Cerutti, G., Godin, C., &amp; Vernoux, T. (2020), *Arabidopsis thaliana* shoot apical meristem (`qDII-CLV3-DR5-LD-SAM4.czi`), [Zenodo 3737795](https://doi.org/10.5281/zenodo.3737795), CC BY 4.0.
- **U2OS nuclei & linked plot (`site/media/motion/linked.webp`, build 173):** Caicedo et al. (2018), [BBBC039v1](https://bbbc.broadinstitute.org/BBBC039), plate 20630, well A02, CC0.
- **Spatial gene expression (`site/media/workbench/expression.png`, build 152):** 10x Genomics, [Mouse Brain Coronal Section 1 (FFPE)](https://www.10xgenomics.com/datasets/mouse-brain-coronal-section-1-ffpe-2-standard), Space Ranger 2.0.0, CC BY 4.0.
- **Linked anatomical MRI (`site/media/workbench/mri.png`, build 152):** ICBM152 2009b nonlinear asymmetric T1 template (0.5 mm isotropic), [Fonov et al. (2009, 2011)](https://www.mcgill.ca/bic/icbm152-152-nonlinear-atlases-version-2009). Copyright (C) 1993–2004 Louis Collins, McConnell Brain Imaging Centre, Montreal Neurological Institute, McGill University. Permission to use, copy, modify, and distribute this software and its documentation for any purpose and without fee is hereby granted, provided that the copyright notice appears in all copies; provided “as is” without warranty.
- **Budding yeast tracking (`site/media/gallery/yeast.png`, build 152):** Padovani et al. (2022), Cell-ACDC aligned Position 1, [Zenodo 6795124](https://doi.org/10.5281/zenodo.6795124), CC BY 4.0.
- **Mouse kidney stack & CLI excerpt (`site/media/workbench/kidney-stack.png`, build 152; `site/media/cli-kidney.gif`, build 149):** Genevieve Buckley, Monash Micro Imaging (2018), [scikit-image kidney dataset](https://scikit-image.org/docs/stable/api/skimage.data.html#skimage.data.kidney), CC0 1.0.
- **Plate kinetics (`site/media/gallery/kinetics.png`, build 152):** Benchling, Inc., Allotropy (2023), Agilent Gen5 absorbance example, MIT Licence ([full notice](https://sidd-bme.github.io/loci-app/media/notices/Allotropy-MIT.txt)).
- **Whole-slide histology (`site/media/whole-slide.webp`, build 79):** Aperio `CMU-1.svs`, [OpenSlide test data](https://openslide.cs.cmu.edu/download/openslide-testdata/Aperio/), CC0.
- **Channel figure (`site/media/channel-figure.webp`):** AICS Microscopy &amp; Image Analysis Team, Allen Institute for Cell Science, Thirstrup et al. (2018), [BBBC034v1](https://bbbc.broadinstitute.org/BBBC034), CC BY 4.0.
- **Model Zoo grid (`site/media/motion/models.webp`, build 152):** Credited examples from BBBC034v1 (CC BY 4.0), Marzec et al. (CC BY 4.0), BBBC038v1 (CC0), Pape / Zenodo 6647674 (CC BY 4.0), PUMA v5 melanoma dataset (CC0), and Paul &amp; Wang / Zenodo 25233833 (CC BY 4.0) with predictions from their respective published models. Model weights remain governed by their publishers’ licences.

</details>

Core licensed under [Apache-2.0](LICENSE) · [Notice](NOTICE) · [Third-party notices](THIRD_PARTY_NOTICES.md) · [Privacy policy](https://sidd-bme.github.io/loci-app/privacy.html) · [Watch *Optical Section* (2:04)](https://cdn.jsdelivr.net/gh/sidd-bme/loci-app@3fbe1c4cfd36f8b9cb8c199270a75d151cac3981/docs/media/optical-section.mp4) ([credits](docs/media/optical-section-credits.md))
