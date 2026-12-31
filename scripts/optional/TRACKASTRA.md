# Compare a saved Loci time series with Trackastra

The [research operation](../../engine/src/loci_engine/trackastra.py) and the
[offline command](trackastra_compare.py) compare a saved Loci assignment with
Trackastra on the same measured masks, including verified mask edits. Use them
to locate associations to inspect in the original frames. Neither writes results,
reviews, corrections or model files. Use only an authorized local study and a
trusted checkout. Keep the output private.

## Research operation

With an open `Workbench` and the exact saved tracking result, call

```python
from loci_engine.trackastra import compare_trackastra

page = compare_trackastra(
    workbench, result_id, revision_hash, archive,
    offset=0, limit=50, authorized_revisions=allowed, check=check,
)
```

Supply the original ZIP as an absolute `Path` or immutable bytes from the
verified installation. Both paths verify the full size and SHA-256 before
parsing. The caller owns the workbench and checks source, series, channel and
frame access **before** calling. For a restricted reader, supply `allowed` as
the exact result ID to revision hash mapping. The operation checks membership
before reading each record, including correction parents, and resolves the
whole chain before loading pixels. The optional `check()` can raise to revoke
access or return `True` to cancel. Checks cover input reads, the boundaries of
inference, each window, revalidation and delivery.

Each `loci.trackastra-comparison/v1` page carries the full summary, source and
model identity, saved settings, per-frame hashes and exact result bindings in
`access.results`. `frames` lists the effective inputs in acquisition order.
Each row covers one object with a following frame. Labels are decimal strings.
Row and frame ordinals start at zero. `from_t` and `to_t` are the actual source
indices. Missing targets, scores and flags are null. The summary counts
`different_link`, `loci_only` and `model_only` as disagreements. These appear
first, followed by other rows with competitors, then other flags, then the
remaining `same_link` and `both_unlinked` rows. Each group preserves frame and
measurement order. `outside_loci_limits` counts selected model links. Competing
links carry their own distances and flags.

Use `next_offset` until null. The limit is 1–100 rows (default 50), subject to
a 64 KiB canonical JSON cap. `total` is the full row count. Each request
recomputes and rechecks the inputs. Only combine pages with the same
`preview_sha256`. The `generation` record binds model ID `trackastra-general-2d`,
code identity basis, T range and SHA-256 digests of canonical `access` and all
ordered rows including their ordinals. The full preview digest also covers the
unpaged evidence below.

## Run on Apple silicon

Start at the repository root. Use a dedicated empty environment, an existing
macOS arm64 CPython 3.12.13 and uv 0.11.7. This command uses the wheel hashes in
[the engine lock](../../engine/uv.lock). The existing `livecell` extra selects
PyTorch. Its unrelated `bioimage-cpp` dependency is omitted. The engine runs
from the checkout.

```sh
ENV_DIR="$PWD/.loci/trackastra/venv"
UV_PROJECT_ENVIRONMENT="$ENV_DIR" UV_PYTHON_DOWNLOADS=never \
  uv sync --offline --project engine --locked --python 3.12.13 \
  --extra dev --extra livecell --no-install-project --no-build --no-install-package bioimage-cpp
PY="$ENV_DIR/bin/python"
PILOT=scripts/optional/trackastra_compare.py
```

This assumes a populated wheel cache. Only if explicitly provisioning missing
wheels online, omit `--offline` for that setup command. No Trackastra package,
model, data or extra runtime is fetched by the pilot. Supply the unchanged
[general_2d.zip](https://github.com/weigertlab/trackastra-models/releases/download/v0.3.0/general_2d.zip)
from the authors' [v0.3.0 release](https://github.com/weigertlab/trackastra-models/releases/tag/v0.3.0)
by absolute path without symlinks. Do not extract it. The identity and use
limits are below.

```sh
STUDY=/absolute/path/to/tracking.loci-study
WEIGHTS=/absolute/path/to/general_2d.zip
"$PY" -I -B "$PILOT" list "$STUDY"
```

Pick the result ID and revision SHA-256 from the same row. Listing shows visible
tracking records. Comparison checks eligibility and verifies the exact revision.

```sh
RESULT_ID=replace_with_result_id
REVISION=replace_with_revision_sha256
"$PY" -I -B "$PILOT" compare "$STUDY" "$RESULT_ID" "$REVISION" "$WEIGHTS"
```

Read the table by zero-based T, original source label and Y/X pixel centroid.
Revisit both frames at disagreements, competing targets and uncertain Loci links.
An em dash means no selected link. The score is an uncalibrated association
weight. A flagged model link exceeds the saved Loci distance, speed or interval
limit. These limits do not filter the model. Both methods can agree and be wrong.

Append `--json` for all source rows, last-frame objects, competing links, physical
coordinates, elapsed seconds, uncertainty, baseline hypotheses, exact source,
result, array and review bindings, model settings and software fingerprints.
The preview SHA-256 covers canonical JSON without the digest field itself.
Label identity is local to the exact frame result and revision. A matching number
across frames does not establish continuity. Unlinked targets are retained in
the frame inventory. Counts cover each object with a following frame once.

## Eligibility and meaning

- Use an automatic `temporal-tracking` v2 assignment, fixed or time-aware, with
  no gap closing, registration, manual link corrections or excluded revisions.
  Each frame starts from imported `external-labels` or raw recipe `segmentation`
  without preprocessing. If the saved graph uses `corrected-labels`, each edit
  is replayed against its exact parent. A later edit outside that graph has no
  effect. The native image, uint32 masks, geometry, object measurements and
  import binding must agree. Limits are 32 correction revisions per frame,
  64 correction revisions in total and 16 MiB of result records.
- Use 2–32 consecutive nonempty frames from one original scalar uint8 or uint16
  TYX OME-TIFF, 1–128 objects per frame. Use the complete native level-zero YX
  plane in micrometres. Each side must be at least 10 pixels, with at most
  1,048,576 pixels per plane and 8,388,608 selected pixels in total. Original
  source files must remain available for strict verification.
- T can start above zero. Preserve the declared seconds and their origin.
  Consecutive differences must be uniform and match OME TimeIncrement when
  present (relative tolerance 1e-12). Otherwise the report identifies declared
  seconds as the only clock. Plane times, stage positions, cropped or resampled
  grids, RGB, palettes, missing observations and irregular timing are unsupported.
- Loci replays its saved assignment in calibrated world coordinates. Trackastra
  uses frame indices and pixel-space features, including shape, intensity and
  border distance. Neither unequal X/Y spacing nor seconds rescale its inputs.
  Both distances in the review table use the original XYZ geometry in µm.
- Normalization uses the selected TYX block's float32 first and 99.8th
  percentiles, sampling every fourth pixel in Y and X if both sides exceed
  256 pixels. Flat ranges fail. The pilot compacts mask IDs per frame, verifies
  each original ID and centroid, then maps links back to the original labels.
  A sliding window uses up to four frames with stride one. Adjacent scores
  reaching 0.05 are averaged over windows retaining the edge. Up to ten nearest
  retained targets within 256 pixels compete at a threshold of 0.5.
  `greedy_nodiv` selects one-to-one links. Competing eligible links remain
  inspectable. This preview makes no lineage, division or gap inference.

## Identity and evidence

The [release metadata](https://api.github.com/repos/weigertlab/trackastra-models/releases/tags/v0.3.0)
identifies asset 250491623, 39,869,788 bytes. The release URL and API asset
stream yielded the same bytes. GitHub supplied no digest for this asset.
These SHA-256 values are local reproducibility pins, without a publisher signature.

| Item | SHA-256 |
| --- | --- |
| Original ZIP | `35cefd8634860d1dd43bcdcbdef7ae0caa24445f19bcfd35ec6b19039f2cd876` |
| Inner model.pt | `5183fc65d759b09dad4a772ffb94c0598a8687dadf871050d41e4f5de1c37b6b` |
| Inner train_config.yaml | `55b8c2ae72a57278e891dc969762406a0859e4a159771cf634097df68f20d21f` |
| [Reference wheel 0.5.6](https://pypi.org/project/trackastra/0.5.6/) | `2bc6c1fce55233ab9224ec1ed4142abbe5df24d62d0ea113347fd9c84286c352` |

The archive root is `general_2d/`. The [CPU implementation](../../engine/src/loci_engine/trackastra_native.py)
verifies the bounded ZIP bytes before parsing them, then verifies the inner
`general_2d/model.pt` (43,065,042 bytes). It reads the checkpoint's 262 numeric storage
blocks with fixed shapes. It never invokes a pickle loader, `torch.load`, a
download helper, checkpoint configuration or model-supplied code. It requires
PyTorch 2.13.0 (build checked), NumPy 2.4.6, SciPy 1.18.1 and scikit-image
0.26.0. CPU intra-op and inter-op threads are limited to one. The interpreter,
checkout and locked environment must already be trusted.

The [model repository licence](https://github.com/weigertlab/trackastra-models/blob/v0.3.0/LICENSE)
and [code notice](TRACKASTRA-LICENSE.txt) are BSD-3-Clause. Retain the code
notice and disclaimer for any applicable distribution, including binaries.
The release ZIP contains no separate weight licence. The
[model catalogue](https://github.com/weigertlab/trackastra/blob/main/trackastra/model/pretrained.json)
lists multiple training sources with separate terms. This private evaluation
does not establish redistribution rights or commercial clearance. No weights
or data ship with the code.

[Gallusser and Weigert, ECCV 2024](https://www.ecva.net/papers/eccv_2024/papers_ECCV/papers/09819.pdf)
describe mask-based association, window aggregation and alternative linking
policies (§§2.4–2.5). Their greedy lineage example allows two children. This
comparison uses the checkpoint's four-frame window, the 0.5.6 implementation's
per-window score floor and one-to-one linking. The paper's Table 2 evaluations
depend on the segmentation and scoring task.
[O’Connor and Dunlop, Cell-TRACTR](https://journals.plos.org/ploscompbiol/article?id=10.1371/journal.pcbi.1013071)
report poor pretrained general-model transfer to their mother-machine setting
and sensitivity to the input masks after retraining (Fig. 4). That comparison
does not establish performance for this exact checkpoint. These limits motivated
reviewing disagreements while keeping the native result intact.

## Reproduce the private CPU check

The [command tests](../tests/test_trackastra_compare.py) and
[engine tests](../../engine/tests/test_trackastra.py) use no network and skip
model checks unless their local assets are explicitly supplied. Use the original
`test_data_budding_yeast.zip` from [F. Padovani et al., Cell-ACDC](https://doi.org/10.5281/zenodo.6795124)
([CC BY 4.0](https://creativecommons.org/licenses/by/4.0/),
[methods](https://doi.org/10.1186/s12915-022-01372-6)). Zenodo MD5 is
`4380de0dd7f0c9e5f5cac1689a7787e0`. The test verifies size and SHA-256 before
reading named members.

```sh
PYTHONPATH=.:engine/src OMP_NUM_THREADS=1 OPENBLAS_NUM_THREADS=1 \
  VECLIB_MAXIMUM_THREADS=1 MKL_NUM_THREADS=1 \
  LOCI_TRACKASTRA_WEIGHTS="$WEIGHTS" \
  LOCI_TRACKASTRA_YEAST=/absolute/path/to/test_data_budding_yeast.zip \
  "$PY" -B -m pytest scripts/tests/test_trackastra_compare.py engine/tests/test_trackastra.py
```

The test repacks the supplied aligned phase-contrast Position 1 as TYX OME-TIFF,
keeping 0.227 µm pixels and 180.43 s intervals. For T225–240 it permutes labels
per frame into sparse uint32 IDs above four billion. It checks each of 825
object areas and intensity sums against the supplied table. Continuity of
`Cell_ID` in that table defines 767 reference pairs across adjacent frames.
No parent-to-daughter links are added. The separate synthetic sequence swaps
IDs 17 and 4,000,000,000 and recovers all ten expected associations.

On 26 and 27 December 2026 both methods selected 767 yeast links. They agreed on 764
and differed on three, leaving two source observations unlinked by both.
Trackastra matched 765 reference pairs and Loci with a 3 µm limit matched 766.
At T225 a 3.406 µm proposal scored 0.99999726 while the reference-continuous
0.112 µm alternative scored 0.99999619. The two links outside the saved Loci
limit were retained and flagged. This field contains correlated observations.
The archive's `general_2d/train_config.yaml` explicitly lists
`data/yeast_acdc_ds4/MIA_KC_htb1_mCitrine_flu_control_labeled/Position_1` in
`input_train`. Exposure to these exact time points is unknown. This check
cannot establish held-out accuracy or superiority.

An independent run used the publisher's 0.5.6 feature extractor, transformer
and greedy linker, loading the same verified numeric blocks by the publisher's
state dictionary order without executing checkpoint pickle. The 27 December
repeat used the wheel's numerical routines with NumPy to assemble the same
`regionprops_table` columns. All 825 feature rows, 103,621 adjacent per-window
scores, 767 selected links and 11 competitors with their weights matched exactly
on this CPU. The test checks the scored-edge digest
`2b1aa5370c79a5d5bdbc62f6d156c41a38650bec4e6442f962cd47d7243fea11`.

The research operation returned all 769 rows in 12 bounded pages with a
requested limit of 100 and unchanged study and input bytes. A separate
scratch study removed one pixel at T225, Y36, X132 from label 4000004024
and saved a new automatic assignment. Comparison used the resulting 583-pixel
mask and returned all 18 revision bindings, including the original mask.
The earlier assignment and its inputs stayed intact. This is an engineering
perturbation. No desktop or packaged-worker qualification was performed here.
