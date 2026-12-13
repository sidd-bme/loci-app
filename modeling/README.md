# Loci native-model pipeline

This directory is an isolated, developer-side pipeline for training Loci-owned
instance-segmentation weights from random initialization. It is not imported by
the shipped desktop application or analysis worker.

The pipeline is deliberately fail-closed:

- input images and masks are resolved only beneath explicit read-only roots;
- manifest paths must be relative and cannot contain traversal components;
- an active acquisition group cannot cross train, validation, and test splits;
- duplicate active image or mask content hashes are rejected across all splits;
- quarantined samples are indexed but never loaded for training or evaluation;
- training refuses a manifest unless its rights block explicitly permits both
  commercial training and redistribution of derived weights;
- the output directory must be outside both source roots;
- every checkpoint, ONNX model, and profile records hashes and dataset lineage;
- all reported scores are named **pseudo-label agreement** unless the manifest
  separately identifies an adjudicated reference set with an explicit
  `adjudication_record_id`.

## Manifest

```json
{
  "schema_version": "1.0",
  "dataset": {
    "provenance_label": "historical-cellpose-pseudo-label-not-ground-truth",
    "rights_id": "rights_0123456789abcdef01234567",
    "rights": {
      "source_images_for_commercial_training": "cleared",
      "segmentation_labels_for_commercial_training": "cleared",
      "derived_weights_for_redistribution": "cleared",
      "commercial_training_eligible": true,
      "redistributable_weights_eligible": true,
      "basis": "reviewed rights record"
    }
  },
  "split_rules": [],
  "summary": {},
  "sources": [
    {
      "source_id": "src_0123456789abcdef01234567",
      "relative_path": "acq-001/frame-001.tif",
      "sha256": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      "width": 1024,
      "height": 768,
      "channels": 3,
      "dtype": "uint8",
      "format": "TIFF",
      "acquisition_group": "acq-001",
      "rights_id": "rights_0123456789abcdef01234567",
      "split": "train",
      "qc_flags": [],
      "labels": [
        {
          "label_id": "lbl_0123456789abcdef01234567",
          "relative_path": "acq-001/frame-001_mask.tif",
          "sha256": "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
          "kind": "mask",
          "variant": "default",
          "width": 1024,
          "height": 768,
          "dtype": "uint16",
          "instance_count": 42,
          "instance_ids_contiguous": true,
          "transform_type": "identity",
          "provenance_label": "historical-cellpose-pseudo-label-not-ground-truth",
          "qc_flags": []
        }
      ]
    }
  ]
}
```

The manifest is the grouped-source artifact produced by the engine-side
training-manifest builder. Supported active splits are `train`, `validation`,
and `test`. Quarantined sources and their label variants are validated as
metadata but never resolved or opened. Active sources must have exactly one
QC-clean label, contiguous positive instance IDs, declared hashes, and the same
rights record as the dataset.

For `identity`, the raw and mask dimensions must match. For a reviewed
`aspect_preserving_resize`, only the decoded raw image is aligned onto the
declared mask grid. The aligned image and instance mask are then downsampled
together in memory, never enlarged, to a maximum edge of 1000 px. Image
resampling is antialiased bilinear; mask resampling is nearest-neighbour and
must preserve every declared instance ID and count or the run fails. Source
files are never rewritten. Exported profiles require predictions to be restored
to the source-resolution output grid.

## Reproducible run

The supported local environment uses Python 3.11 or 3.12, PyTorch 2.13 and
Pillow 13. On macOS, the locked PyTorch wheel requires Apple Silicon and
macOS 14 or later; Intel Macs are unsupported for this modeling environment.
Earlier PyTorch and Pillow environments are unsupported because of known
dependency vulnerabilities. Install the exact reviewed lock, including
the export and development checks, from this directory:

```bash
uv sync --frozen --extra export --extra dev
```

Activate that environment or invoke the following commands through `uv run
--frozen --extra export --extra dev`:

```bash
python -m loci_modeling validate-manifest \
  --manifest MANIFEST.json \
  --raw-root RAW_ROOT \
  --mask-root MASK_ROOT

python -m loci_modeling train \
  --manifest MANIFEST.json \
  --raw-root RAW_ROOT \
  --mask-root MASK_ROOT \
  --output-dir RUN_OUTPUT \
  --profile-id loci-cell-culture-v1 \
  --display-name "Loci cell culture v1" \
  --seed 20260829
```

The test split is locked by default and is not even resolved or hash-read by a
training run. Add `--evaluate-test` only for an explicitly authorized test-set
release after the checkpoint has been selected entirely from validation loss.

The output contains the exact resolved run configuration, a relative-path-only
manifest snapshot, atomic epoch checkpoints, the best checkpoint, split-level
agreement reports, a runtime-verified ONNX model, detailed model metadata, and
an engine-compatible path-free profile containing the model SHA-256 and rights
lineage. The exported profile remains `unavailable` until the shipped engine
implements its separately reviewed ONNX backend and the model clears release
validation.

Held-out reports include overall and per-acquisition-group summaries, instance
AP/F1 at IoU 0.50 and 0.75, and the p90 absolute percentage count error. The
signed count bias is the macro mean of per-image percentage errors; raw mean
cell-count bias is reported separately. Zero-reference images are reported
separately and excluded from percentage metrics. Deterministic validation
sampling covers every validation source at least once before checkpoint
selection.

The initial network is a compact residual U-Net with foreground, boundary, and
two centre-offset heads. Patches are sampled deterministically with a bias
toward labelled cells; augmentation is also indexed deterministically.
Foreground, boundary, and centre-offset targets are created on each complete
preprocessed instance mask before cropping, then cropped and spatially
transformed with correct offset-vector rotation. The native profile retains
border cells. It does not claim to measure biological viability from an
unstained brightfield image.

Install the export dependencies for release runs. `--skip-onnx-export` exists
only to make small developer smoke tests possible; it must not be used for a
candidate release. Training reproducibility covers the recorded software,
seed, configuration, and deterministic operators. Exact floating-point
identity across different GPU architectures is not promised. Release export
compares PyTorch and ONNX Runtime numerically on two dynamic shapes and also
requires identical postprocessed counts.

## Per-image instance agreement

Use `loci_modeling.instance_agreement.score_instances(reference, prediction)`
for new comparisons on an already verified, aligned YX grid. Record the returned
`loci.instance-agreement/v1` schema. Inputs are nonempty integer arrays with
IDs in the uint32 range. Zero is background. Each positive ID denotes one
instance even when disconnected. The default working budget is 1 GiB.

At each inclusive IoU threshold (default 0.50 and 0.75), matching maximizes
eligible pair count, then summed matched IoU, using sorted IDs. The
[engine agreement rules](../docs/ANNOTATION_EVALUATION.md) apply to counts,
any-overlap splits and merges, matches and undefined denominators. Two empty
masks yield zero counts and null ratios with reasons. Each score adds
`object_jaccard`, the fixed-set ratio TP / (TP + FP + FN). Historical
`instance_ap` fields use that ratio under their original matching and empty
rules. Ranked average precision requires confidence-ranked detections and
remains unevaluated here. Existing training reports and gates are unchanged.

## Cluster training

The included PBS launchers are disabled. Their former CUDA environment uses
unsupported dependencies. The local workflow above documents the current training
and export requirements. Qualifying a new cluster environment also requires a
deterministic GPU training check and a comparison of PyTorch and ONNX outputs.
