# Loci third-party notices

Loci-authored source is licensed under Apache-2.0. This file identifies
important third-party components and model-provenance boundaries; it does not
relicense those works. Repository lock files control the exact software versions
included in a build.

The optional CZI/ND2/LIF conversion route executes an explicitly selected,
hash-pinned Bio-Formats 8.5.0 package JAR and a user-installed Java runtime.
Neither is bundled or downloaded by Loci. The full Bio-Formats package includes
copyleft readers and retains its own licence obligations; Apache-2.0 does not
relicense it. See [the conversion boundary](docs/VENDOR_CONVERSION.md) for exact
artifact identity, upstream source and qualification scope.

## Desktop runtime

| Component | Licence |
| --- | --- |
| Electron and Electron Forge | MIT |
| Chromium and bundled Electron components | See `LICENSES.chromium.html` in the packaged notices directory |
| electron-squirrel-startup | Apache-2.0 |
| Electron Forge Squirrel.Windows maker and electron-winstaller | MIT; used to create the unsigned Windows qualification installer |
| Lucide React | ISC |
| React and React DOM | MIT |

## Analysis runtime

| Component | Licence summary |
| --- | --- |
| NumPy | BSD-3-Clause plus licences for bundled/vendored components |
| Pillow | MIT-CMU |
| SciPy | BSD-3-Clause plus licences and exceptions for bundled numerical runtimes |
| scikit-image | BSD-3-Clause plus licences for bundled/vendored components |
| bioimage-cpp 0.10.0 | MIT, with a BSD-3-Clause notice for scikit-image Marching Cubes tables. The macOS worker built from this source includes the LIVECell watershed decoder and both notices in the distribution’s `licenses/LICENSE`. |
| vtk.js 36.12.0 | BSD-3-Clause; hardware rendering of raw volume and orthogonal display copies |
| tifffile | BSD-3-Clause |
| h5py | BSD-3-Clause |
| HDF5 libraries distributed with h5py | HDF5 licence |
| SimpleITK 2.5.6 | Apache-2.0; the distribution `LICENSE` and `NOTICE` are retained in the frozen worker |
| OpenSlide Python 1.4.6 | LGPL-2.1-only with BSD, MIT, and public-domain example assets; see its exact distribution licence files |
| OpenSlide binary bundle 4.0.1.2 | LGPL-2.1 and the per-library terms shipped in its `licenses` directory; see the distribution boundary below |
| Zarr 3.1.6 | MIT |
| numcodecs 0.16.5 and its bundled codecs | MIT plus the codec licence files shipped by the distribution |
| Model Context Protocol Python SDK 2.2.0 | MIT |
| ONNX 1.22.0 | Apache-2.0 and its distribution `NOTICE` |
| ONNX Runtime 1.29.0 | MIT plus `ThirdPartyNotices.txt` |
| PyYAML 6.0.3 | MIT |
| PyTorch | Apache-2.0 plus notices for bundled LLVM, BSD, Boost, and MIT components |
| torchvision | BSD-3-Clause |
| Segment Anything 1.0 | Apache-2.0. The frozen worker includes Meta’s distribution licence and the source used for box prompting. |
| OpenCV Python headless | Apache-2.0 |
| fastremap | LGPL-3.0 |
| imagecodecs 2026.8.16 and roifile 2026.2.10 | BSD-3-Clause; imagecodecs also carries its codec-specific licence inventory |
| natsort | MIT |
| tqdm | MPL-2.0 and MIT |
| PyInstaller bootloader | GPL-2.0-or-later with the PyInstaller exception permitting distribution of non-free programs |

## DynaCell integration

The optional DynaCell iPSC virtual stain includes a fixed implementation adapted from Biohub's VisCy under BSD-3-Clause. See [DynaCell attribution](engine/src/loci_engine/dynacell_NOTICE.txt). The Biohub checkpoint is obtained separately. Allen Institute microscopy used for local comparisons is subject to the [Allen Institute terms](https://www.allencell.org/terms-of-use.html).

## Cellpose integration

| Component | Version or artifact | Declaration and boundary |
| --- | --- | --- |
| Cellpose source/runtime | `cellpose==4.2.1.1` | MouseLand declares BSD-3-Clause. The current macOS and Windows qualification package profiles include this runtime; a future explicitly labelled Lite build may omit it. |
| Original Cellpose-SAM checkpoint | `cpsam` | The official Hugging Face repository currently declares BSD-3-Clause for its files. Loci uses this artifact in the website-compatible default profile; that compatibility default is not an accuracy recommendation. Loci does not bundle it; import or an explicit verified download provisions it. |
| Cellpose-SAM v2 checkpoint | `cpsam_v2` | The official Hugging Face repository currently declares BSD-3-Clause for its files. Loci exposes it as a separate updated, unvalidated profile and does not bundle it; import or an explicit verified download provisions it. |

Loci accepts only the pinned official artifact for the selected profile and
verifies its size and SHA-256 digest before installation. The original `cpsam`
identity is 1,233,587,898 bytes with SHA-256
`e1440429eb384f95afe32bcba6510f90d518eaedc917ede549bed6804004abe2`;
the `cpsam_v2` identity is 1,233,586,851 bytes with SHA-256
`0f1cc3f7ecdd8a037a57c6c48d9d8921391be4cbce3fa9f13c3e3a2e1253c667`.
A valid artifact for one profile is rejected by the other. Users explicitly
import an existing artifact or choose the verified-download action for the selected profile. Downloads come from the pinned official
MouseLand source, support cancellation and require exact size and hash checks
before atomic import. Loci never downloads a checkpoint silently. Obtaining an
artifact remains subject to the terms and provenance of that external work.

PyTorch dominates the frozen macOS analysis-engine footprint. The dated QA
checkpoint records the measured size; no Cellpose checkpoint is bundled. The
smaller default source-development environment does not
install Cellpose unless the developer selects the `cellpose` extra.

The [Cellpose source licence](https://github.com/MouseLand/cellpose/blob/main/LICENSE)
is BSD-3-Clause, and the
[official model repository](https://huggingface.co/mouseland/cellpose-sam)
currently declares BSD-3-Clause. The
[Cellpose repository](https://github.com/MouseLand/cellpose) also states that
official models were trained on CC-BY-NC data. Because this training-lineage
statement leaves commercial-weight use unresolved, Loci does not represent
either official checkpoint as cleared for paid inference, commercial
fine-tuning, or bundling. Those uses require written clarification from the
relevant rights holders. A user-supplied checkpoint does not become Apache-2.0
merely because Loci can load it.

If a Cellpose profile is used in research, cite the Cellpose authors and the
specific Cellpose-SAM work as requested by the upstream project. Preserve the
exact package version, model identifier, artifact digest, and compute device in
the analysis record.

The full licence texts distributed by Electron are copied into both packaged
applications. The frozen worker retains the exact distribution metadata and
notice files named above, including the complete OpenSlide binary licence
directory and ONNX Runtime third-party notices.

OpenSlide and its official Python binding are LGPL-2.1. The separately packaged
OpenSlide shared library remains replaceable, but notices alone do not satisfy
every distribution obligation. OpenSlide's official Windows guidance requires
distributors of its binary builds to provide the corresponding source for
OpenSlide and applicable dependencies. For the locked 4.0.1.2 wheel, the
publisher provides its build scripts, patched sources and dependency sources
in [openslide-bin-4.0.1.2.tar.gz](https://github.com/openslide/openslide-bin/releases/download/v4.0.1.2/openslide-bin-4.0.1.2.tar.gz).
Distribute this archive alongside the Windows installer. Its SHA-256 is
`83c9a4a598f3a5fe1dea83e123745e48b94ce7eab99833f04902bdf4fa0af1db`.
Include the matching [OpenSlide Python 1.4.6 source distribution](https://pypi.org/project/openslide-python/1.4.6/#files)
for the frozen binding. Its SHA-256 is
`5df25a68507c7574b219b548f814b088ade8e04c36990c1472813ee16797bfb1`.
The [Windows source archives](https://github.com/sidd-bme/loci-app/releases/tag/v0.2.0-beta.5)
include both corresponding sources for these versions. The local and CI Windows artifacts
are explicitly unsigned qualification builds and are not approved for public
distribution. A public release must add and verify that corresponding-source
delivery, preserve relinking, and complete human licence review.

A public release must also carry an audited dependency SBOM and the full
licence files from the exact locked Python and JavaScript runtime. A build
containing the Cellpose runtime, including both current qualification profiles,
must include its dependency licences as well. This summary is not a substitute
for that release audit. No model checkpoint is bundled or downloaded during
either platform build. The running app provides the explicit verified-download action described above.

## PUMA tissue integration

The optional [epidermis tissue profile](docs/TISSUE_MODELS.md) adapts fixed
preprocessing and tiling formulas from the MIT-licensed PUMA baseline at commit
`211782054387f0d28e170ed565cdfb6e8b53d1a7`. Its fixed PlainConvUNet hierarchy is
adapted from the Apache-2.0 dynamic-network-architectures reference at commit
`19f56442581461ca428b7ea5d79e81d672c8d5a1`, copyright 2022 Division of Medical
Image Computing, German Cancer Research Center (DKFZ), Heidelberg, Germany.
Loci removes dynamic architecture configuration and upstream imports and adds
exact tensor-schema and artifact-identity checks. The Apache-2.0 text is retained
in [LICENSE](LICENSE); the PUMA permission notice follows below.

PUMA model weights are separately provisioned. The profile records the
upstream declarations and pinned identities. The Model Zoo includes a display
copy of training region 004 from the authors' CC0 dataset and a Loci-generated
prediction. The example credit gives the source and transformation. [PUMA image dataset](https://doi.org/10.5281/zenodo.15050523) · [CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/) · [PUMA image credit](desktop/src/renderer/model-zoo/examples/puma-tissue-cpu/credit.json)

Model-weight redistribution review is incomplete. Explicit
import does not establish commercial clearance, technical compatibility or
scientific accuracy. The PUMA code notice does not relicense model or data assets.

MIT License

Copyright (c) 2025 Medical Image Analysis Group Eindhoven (IMAG/e)

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.

## Example images in the Model Zoo

Each profile includes offline image attribution, source, licence conditions and the display changes under **Rights, reference & provenance → Example image credit**. The credits apply to the identified source materials. The profile records model-weight terms separately.

Sapun Parekh and Mischa Schwendy provided the EVICAN CHO-K1 phase-contrast field under CC BY 4.0. Loci cropped the image, windowed its grayscale intensities and drew the cell outlines predicted by Constantin Pape’s LIVECell model. This example shows oversegmentation. [EVICAN dataset](https://doi.org/10.17617/3.AJBV1S) · [Publication](https://doi.org/10.1093/bioinformatics/btaa225) · [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) · [LIVECell image credit](desktop/src/renderer/model-zoo/examples/livecell-phase-contrast/credit.json)

Adrian Wolny and Vladyslav Bondarenko released the Mouse Embryo Live 3D model and its paired light-sheet example. Loci displays the middle section of the acquired volume alongside the corresponding section of the authors’ boundary-probability reference. The packaged credit includes the MIT notice. [Source record](https://doi.org/10.5281/zenodo.7774490) · [Associated study](https://doi.org/10.15252/embj.2022113280) · [MIT terms](https://opensource.org/license/mit/) · [Light-sheet image credit](desktop/src/renderer/model-zoo/examples/mouse-embryo-live-3d/credit.json)

The three-channel stem-cell field is BBBC034v1, Thirstrup et al. (2018), from the AICS Microscopy & Image Analysis Team at the Allen Institute for Cell Science, via the Broad Bioimage Benchmark Collection. Loci windowed three channels from one optical section and drew separate contours for the original Cellpose-SAM and Cellpose-SAM v2 predictions. [BBBC034 and image terms](https://bbbc.broadinstitute.org/BBBC034) · [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) · [Cellpose-SAM v2 credit](desktop/src/renderer/model-zoo/examples/cellpose-sam-v2/credit.json) · [Original Cellpose-SAM credit](desktop/src/renderer/model-zoo/examples/cellpose-sam/credit.json)

The μSAM example is a cropped DAPI optical section from the dataset by Mariusz Marzec, Adam Piórkowski and Arkadiusz Gertych. Loci extracted the section from the upstream sample volume, windowed its intensities for display and resized the thumbnail. [Dataset](https://doi.org/10.5281/zenodo.4462097) · [Publication](https://doi.org/10.1186/s12859-022-04737-4) · [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) · [μSAM image credit](desktop/src/renderer/model-zoo/examples/micro-sam-vit-b-lm/credit.json)

The [Tiny](desktop/src/renderer/model-zoo/examples/micro-sam-vit-t-lm/credit.json), [Base](desktop/src/renderer/model-zoo/examples/micro-sam-vit-b-lm/credit.json) and [Large](desktop/src/renderer/model-zoo/examples/micro-sam-vit-l-lm/credit.json) masks were generated individually using the same source and prompt. The v3 descriptors for [faithful-chicken](https://bioimage.io/#/artifacts/faithful-chicken/v3), [diplomatic-bug](https://bioimage.io/#/artifacts/diplomatic-bug/v3) and [idealistic-rat](https://bioimage.io/#/artifacts/idealistic-rat/v3) identify CC BY 4.0 weights. Loci does not bundle those checkpoints.

Loci adapts [MobileSAM](https://github.com/ChaoningZhang/MobileSAM/tree/f706ad9c4eb7f219c00d9050e46328518ffb65d2) and Meta Segment Anything under Apache-2.0. Copyright (c) Meta Platforms, Inc. and affiliates. All rights reserved. The [fixed inference implementation](engine/src/loci_engine/microsam_tiny.py) removes training utilities and registry access and computes attention biases from the loaded checkpoint. The TinyViT architecture includes the following MIT notice.

    Copyright (c) 2022 Microsoft
    Copyright (c) Microsoft Corporation.
    Adapted from LeViT (https://github.com/facebookresearch/levit, Apache-2.0)
    and Swin Transformer (https://github.com/microsoft/swin-transformer, MIT).

    Permission is hereby granted, free of charge, to any person obtaining a copy
    of this software and associated documentation files (the "Software"), to deal
    in the Software without restriction, including without limitation the rights
    to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
    copies of the Software, and to permit persons to whom the Software is
    furnished to do so, subject to the following conditions:

    The above copyright notice and this permission notice shall be included in all
    copies or substantial portions of the Software.

    THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
    IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
    FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
    AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
    LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
    OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
    SOFTWARE.

The StarDist field comes from the 2018 Data Science Bowl contributors through the Broad Bioimage Benchmark Collection, released under CC0. Loci contributors ran the released StarDist weights in a separate CPU environment and overlaid the predicted contours on the authors' example field. [BBBC038](https://bbbc.broadinstitute.org/BBBC038) · [StarDist image credit](desktop/src/renderer/model-zoo/examples/stardist-2d-versatile-fluo/credit.json) · [DSB 2018 example credit](desktop/src/renderer/model-zoo/examples/stardist-2d-paper-dsb2018/credit.json)

The boundary-model field is Constantin Pape's example in Zenodo record 6647674, supplied under CC BY 4.0. Loci rendered the contours from its recorded ONNX inference. Both displays use an intensity window. The credits record the changes, and the source pixels and predicted instance IDs are retained at native resolution. [Zenodo model deposit](https://doi.org/10.5281/zenodo.6647674) · [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) · [ONNX image credit](desktop/src/renderer/model-zoo/examples/bioimageio-nuclei-boundary-onnx/credit.json)

The PlantSeg specimen is an optical section from Arabidopsis ovule EM_C_81 by Célia Baroux, Ethel Mendocilla-Sato and Daphné Autran. Loci windowed the section for display. The Mesmer specimen is a two-channel rendition of a mouse kidney section contributed by Jean-Yves Tinevez, PFID Imagopôle, Institut Pasteur. Both microscopy sources are CC0. [Ovule data](https://doi.org/10.5061/dryad.02v6wwq2c) · [SCIFIO kidney data](https://scif.io/images/) · [CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/)

The DynaCell specimen is a grayscale crop from Figure 6a of S. R. Burlingham et al. (2022), a published phase-contrast image of WTC-11 cells. [Publication and image credit](https://doi.org/10.1038/s41467-022-30756-z) · [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)

The CARE example shows a section of a low-light planarian stack from AI4Life-MDC25-Planaria (Weigert et al., 2025) alongside its CARE restoration. Loci processed the input with the authors’ demonstration checkpoint and rendered the two planes with a common display scale. The input image is CC BY 4.0. CSBDeep supplies the checkpoint separately for demonstration. [Image data](https://doi.org/10.5281/zenodo.15615592) · [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) · [Checkpoint terms](https://csbdeep.bioimagecomputing.com/scenarios/denoisingplanaria/)

The OrganoidTracker example shows a maximum-intensity projection of 30 optical sections from Max Betjes’s mouse intestinal organoid movie at time index 30. Rings mark the 15 nuclear centers predicted by the v3 detector from Max Betjes and Rutger Kok. [Movie](https://doi.org/10.5281/zenodo.13982844) · [Detector](https://doi.org/10.5281/zenodo.18479952) · [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) · [OrganoidTracker image credit](desktop/src/renderer/model-zoo/examples/organoidtracker-2/credit.json)

The Tapenade StarDist example shows a gastruloid optical section from Jules Vanaret, Alice Gros, Valentin Dunsing, Agathe Rostan, Léo Guignard and Sham Leïlah Tlili. Loci contributors cropped a subvolume, applied the authors’ weights and rendered the contours. [Gastruloid data and model](https://doi.org/10.5281/zenodo.14748083) · [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)

### Optional PlantSeg ovule setup

Loci retrieves the PlantSeg ds1x checkpoint by Adrian Wolny and Lorenzo Cerrone
from the authors' versioned deposit under CC BY 4.0 on explicit setup. The
optional Multicut environment installs original publisher wheels separately.
Loci's partition kernel adapts MIT-licensed PanSeg calls and retains the
European Molecular Biology Laboratory and Heidelberg Collaboratory for Image
Processing copyright and licence text in the source. [Checkpoint and attribution](https://zenodo.org/records/7772553) ·
[PanSeg MIT licence](https://github.com/kreshuklab/panseg/blob/805efae6e344d4d0865ec03dc0b576cab1b6d133/LICENSE) ·
[Decoder dependency terms](scripts/optional/PLANTSEG_MULTICUT.md)

### Optional StarDist setup

On Apple silicon, the app can install the shared StarDist CPU environment from
pinned publisher artifacts. The CPython distribution, uv bootstrap and wheels
are installed separately from Loci. Each upstream distribution supplies its
own licence terms. The 2D Versatile Fluorescence and DSB 2018 checkpoints and the Tapenade
3D model are downloaded separately. The [StarDist release](https://github.com/stardist/stardist-models/releases/tag/v0.1)
and [Tapenade model record](https://doi.org/10.5281/zenodo.14748083) identify
the model authors and terms.

### InstanSeg fluorescence example

Thibaut Goldsborough, University of Edinburgh, and InstanSeg contributors supplied the repository image and reference labels under Apache-2.0. Loci cropped and coloured the image, traced the whole-cell outlines, and retained both label planes as source fixtures. The installed notices directory includes the Apache-2.0 text in `LOCI_LICENSE`. The publisher’s licence includes the following attribution. [Repository image](https://github.com/instanseg/instanseg/blob/414fbc9e8039c1d049cc27871d66409084ded21c/instanseg/examples/Fluorescence_example.tif) · [Publisher’s complete licence](desktop/src/renderer/model-zoo/examples/instanseg-fluorescence/LICENSE.txt)

The optional fluorescence checkpoint ZIP comes from the authors'
[InstanSeg model release](https://github.com/instanseg/instanseg/releases/tag/instanseg_models_v0.1.1).
Its descriptor declares Apache-2.0. The publisher distributes the checkpoint
separately from Loci.

Copyright [Thibaut Goldsborough] [Thibaut Goldsborough, University of Edinburgh]

### MindGrab template

Fonov, Evans, Botteron, Almli, McKinstry and Collins supplied the MNI152 nonlinear asymmetrical 2009c atlas. Loci rendered the mid-sagittal T1 section and the contours of a MindGrab brain mask. The MNI notice follows. [Template](https://github.com/templateflow/tpl-MNI152NLin2009cAsym) · [Publisher’s licence](https://github.com/templateflow/tpl-MNI152NLin2009cAsym/blob/b58320ff13145bc8c9e9872075e42f00e8350684/LICENSE)

Copyright (C) 1993–2004 Louis Collins, McConnell Brain Imaging Centre, Montreal Neurological Institute, McGill University. Permission to use, copy, modify, and distribute this software and its documentation for any purpose and without fee is hereby granted, provided that the above copyright notice appear in all copies. The authors and McGill University make no representations about the suitability of this software for any purpose. It is provided “as is” without express or implied warranty. The authors are not responsible for any data loss, equipment damage, property loss, or injury to subjects or patients resulting from the use or misuse of this software package.

### Noise2Void 2 SEM example

Tim-Oliver Buchholz, Alexander Krull, Réza Shahidi, Gaia Pigino, Gáspár Jékely and Florian Jug supplied the SEM data under CC BY 4.0. Loci rendered matched views of the input and denoised reference output from the BioImage.IO deposit. The model record names Joran Deschamps (Human Technopole) as the author and declares BSD-3-Clause for the package. [SEM data](https://doi.org/10.5281/zenodo.21028053) · [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) · [Model and reference tensors](https://doi.org/10.5281/zenodo.7386107) · [BSD-3-Clause](https://opensource.org/license/bsd-3-clause)

N2V2 SEM demo (2022), Joran Deschamps, Human Technopole. The model deposit declares BSD-3-Clause.

Redistribution and use in source and binary forms, with or without modification, are permitted provided that the following conditions are met:

(1) Redistributions of source code must retain the above copyright notice, this list of conditions and the following disclaimer.

(2) Redistributions in binary form must reproduce the above copyright notice, this list of conditions and the following disclaimer in the documentation and/or other materials provided with the distribution.

(3) Neither the name of the copyright holder nor the names of its contributors may be used to endorse or promote products derived from this software without specific prior written permission.

THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS “AS IS” AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE ARE DISCLAIMED.

IN NO EVENT SHALL THE COPYRIGHT HOLDER OR CONTRIBUTORS BE LIABLE FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL DAMAGES (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY, OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.

## Spotiflow gallery images

Albert Dominguez Mantes, Antonio Herrera, Irina Khven, Anjalie Schlaeppi, Eftychia Kyriacou, Georgios Tsissios, Evangelia Skoufa, Luca Santangeli, Elena Buglakova, Emine Berna Durmus, Suliana Manley, Anna Kreshuk, Detlev Arendt, Can Aztekin, Joachim Lingner, Gioele La Manno and Martin Weigert supplied the Spotiflow manuscript dataset under BSD-3-Clause. Loci cropped and windowed the same fluorescence field for four overlays. Each shows the centers predicted by the named checkpoint on the original full plane. [Data and license declaration](https://doi.org/10.5281/zenodo.14914082) · ["Live cells" credit](desktop/src/renderer/model-zoo/examples/spotiflow-fluo-live/credit.json) · [General](desktop/src/renderer/model-zoo/examples/spotiflow-general/credit.json) · [HybISS](desktop/src/renderer/model-zoo/examples/spotiflow-hybiss/credit.json) · [Synthetic](desktop/src/renderer/model-zoo/examples/spotiflow-synth-complex/credit.json) · [BSD-3-Clause terms](https://opensource.org/license/bsd-3-clause)

Redistribution and use in source and binary forms, with or without modification, are permitted provided that the following conditions are met:

(1) Redistributions of source code must retain the above copyright notice, this list of conditions and the following disclaimer.

(2) Redistributions in binary form must reproduce the above copyright notice, this list of conditions and the following disclaimer in the documentation and/or other materials provided with the distribution.

(3) Neither the name of the copyright holder nor the names of its contributors may be used to endorse or promote products derived from this software without specific prior written permission.

THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS “AS IS” AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE ARE DISCLAIMED.

IN NO EVENT SHALL THE COPYRIGHT HOLDER OR CONTRIBUTORS BE LIABLE FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL DAMAGES (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY, OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.
