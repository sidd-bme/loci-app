"""Compare a saved µSAM study with a pinned DAPI or FIB-SEM image and mask."""

from __future__ import annotations

import argparse
import hashlib
import json
import math
import re
import sqlite3
from contextlib import closing
from dataclasses import dataclass
from pathlib import Path

import numpy as np
from PIL import Image

PNG_SHA = "aab4b392fb41704e30187c0a9fd64264e0a584764f5ba53760af8faeadab0381"
TIFF_SHA = "2d847b40c526414d08903f986240342fbe26e0cdbc28a652df8f46b1fff811e6"
RAW_SHA = "a5ee5026c3c4f4976c224b366e46b861ce1590ff471570704569853f33fe202a"
SHAPE_YX = (1020, 1360)
BOX_XYXY = [414, 820, 555, 995]
SELECTION = {
    "t": 0,
    "c": 0,
    "z": 0,
    "level": 0,
    "x": 0,
    "y": 0,
    "width": 1360,
    "height": 1020,
}
DEFAULT_MODEL_ID = "micro-sam-vit-b-lm"
EM_PINS = json.loads(
    Path(__file__).with_name("microsam_em_references.json").read_text("utf-8")
)
EM_SELECTION = {**SELECTION, "width": EM_PINS["width"], "height": EM_PINS["height"]}

# Legacy ViT-B module-level pins preserved for direct callers.
MASK_FILE_SHA = "50767370b518a6cd3ba6887a3127c545a889ccee29fe6fc836ccb4b1659012a9"
SCORE_FILE_SHA = "de21f364e1421f67eaa62a4345217820ec0e8dfaccd1edd3b0d8538d1badeceb"
MASK_SHA = "f0a33acf4e966dfb4fe43d52f585851e9a956af5416bc2911d166241b8544614"
LABEL_SHA = "daeda404f8b659660da815552a1f973bd3e71b77be4574c0651ee02cd4506edd"


@dataclass(frozen=True)
class VariantSpec:
    model_id: str
    architecture: str
    repository: str
    bioimageio_artifact: str
    registry_xxh128: str
    weights_filename: str
    weights_bytes: int
    weights_sha256: str
    mask_file_candidates: tuple[str, ...]
    score_file_candidates: tuple[str, ...]
    mask_file_sha256: str
    score_file_sha256: str
    mask_sha256: str
    labels_sha256: str
    foreground_pixels: int
    points_sum_yx: tuple[int, int]
    intensity_sum: int
    score: float
    windows_score: float | None  # Only LM has a separate Windows reference.
    allowed_scores: tuple[float, ...]
    score_atol: float

    @property
    def is_em(self) -> bool:
        return self.model_id.endswith("-em-organelles")


VARIANTS: dict[str, VariantSpec] = {
    "micro-sam-vit-t-lm": VariantSpec(
        model_id="micro-sam-vit-t-lm",
        architecture="vit_t",
        repository="faithful-chicken",
        bioimageio_artifact="faithful-chicken/v3",
        registry_xxh128="72ec5074774761a6e5c05a08942f981e",
        weights_filename="vit_t.pt",
        weights_bytes=40_677_198,
        weights_sha256="32b92ab64959088878a1cc3e52b9b64aaa0ba4b24c98e9959746d7390bec7b7a",
        mask_file_candidates=(
            "t-dapi-mask.npy",
            "arrays/t-dapi-mask.npy",
            "reference-dapi-mask.npy",
        ),
        score_file_candidates=(
            "t-dapi-score.npy",
            "arrays/t-dapi-score.npy",
            "reference-dapi-score.npy",
        ),
        mask_file_sha256="f7687fc0ad3b70c00a62f0556f7d274b48a0f381899213deaa09a08ca7a0c391",
        score_file_sha256="166bd9bb24887895869b839157a801f20790db4a64c40f080a6cd67868e8ff4e",
        mask_sha256="ccc713a818e671b24f86c417606bdc7c39e9773a6861f9be358722de8aceaa70",
        labels_sha256="5720c228b1186bf70440370aef1abfb07c81ac7a97610ac77ec77c31fb231cc3",
        foreground_pixels=13_503,
        points_sum_yx=(12_202_775, 6_514_776),
        intensity_sum=9_570_918,
        score=0.925055742263794,
        windows_score=0.9250556230545044,
        allowed_scores=(0.925055742263794, 0.9250558018684387),
        score_atol=2.0**-24,
    ),
    "micro-sam-vit-b-lm": VariantSpec(
        model_id="micro-sam-vit-b-lm",
        architecture="vit_b",
        repository="diplomatic-bug",
        bioimageio_artifact="diplomatic-bug/v3",
        registry_xxh128="fe9252a29f3f4ea53c15a06de471e186",
        weights_filename="vit_b.pt",
        weights_bytes=375_023_499,
        weights_sha256="ffe862fa5b58d78375506041faf0eb3927ced5b5391e8be383e6d7ac07aed924",
        mask_file_candidates=(
            "reference-dapi-mask.npy",
            "arrays/b-dapi-mask.npy",
            "b-dapi-mask.npy",
        ),
        score_file_candidates=(
            "reference-dapi-score.npy",
            "arrays/b-dapi-score.npy",
            "b-dapi-score.npy",
        ),
        mask_file_sha256=MASK_FILE_SHA,
        score_file_sha256=SCORE_FILE_SHA,
        mask_sha256=MASK_SHA,
        labels_sha256=LABEL_SHA,
        foreground_pixels=12_759,
        points_sum_yx=(11_538_840, 6_152_422),
        intensity_sum=9_492_608,
        score=0.9160588979721069,
        windows_score=0.9160585403442383,
        allowed_scores=(0.9160588979721069,),
        score_atol=0.0,
    ),
    "micro-sam-vit-l-lm": VariantSpec(
        model_id="micro-sam-vit-l-lm",
        architecture="vit_l",
        repository="idealistic-rat",
        bioimageio_artifact="idealistic-rat/v3",
        registry_xxh128="017f20677997d628426dec80a8018f9d",
        weights_filename="vit_l.pt",
        weights_bytes=1_249_494_635,
        weights_sha256="cf8dfed81398808d2463e40f1520e8f285a1822bff1fe2f5517a0c35aedbe9e0",
        mask_file_candidates=(
            "l-dapi-mask.npy",
            "arrays/l-dapi-mask.npy",
            "reference-dapi-mask.npy",
        ),
        score_file_candidates=(
            "l-dapi-score.npy",
            "arrays/l-dapi-score.npy",
            "reference-dapi-score.npy",
        ),
        mask_file_sha256="81659778a277eb23289ba3f271b103e89367cf724dfa3351ed108bd70aeeb6c3",
        score_file_sha256="05ebf4cd413a944daa6d2eb57b6d7b015e4a1887bf40611b88a2745109e91785",
        mask_sha256="c69a946eadad1e5d6bf6b1e46b1b522011e79600251d156988d8de2b408f972b",
        labels_sha256="b3c79e83b065acbea20db9e9bb7dc6f8ef85f22036f425dd835c9f83c0845cd3",
        foreground_pixels=13_249,
        points_sum_yx=(11_975_762, 6_383_454),
        intensity_sum=9_544_216,
        score=0.9099079966545105,
        windows_score=0.9099077582359314,
        allowed_scores=(0.9099079966545105,),
        score_atol=0.0,
    ),
}


def _em_spec(item: dict) -> VariantSpec:
    letter = item["architecture"][-1]
    return VariantSpec(
        model_id=item["id"],
        architecture=item["architecture"],
        repository=item["repository"],
        bioimageio_artifact=item["repository"] + "/v3",
        registry_xxh128=item["registryXxh128"],
        weights_filename=item["filename"],
        weights_bytes=item["sizeBytes"],
        weights_sha256=item["weightsSha256"],
        mask_file_candidates=(f"{letter}-em-mask.npy", f"arrays/{letter}-em-mask.npy"),
        score_file_candidates=(
            f"{letter}-em-score.npy",
            f"arrays/{letter}-em-score.npy",
        ),
        mask_file_sha256=item["maskFileSha256"],
        score_file_sha256=item["scoreFileSha256"],
        mask_sha256=item["maskSha256"],
        labels_sha256=item["labelsSha256"],
        foreground_pixels=item["foregroundPixels"],
        points_sum_yx=tuple(item["pointsSumYX"]),
        intensity_sum=item["intensitySum"],
        score=item["score"],
        windows_score=None,
        allowed_scores=(item["score"],),
        score_atol=0.0,
    )


VARIANTS.update({item["id"]: _em_spec(item) for item in EM_PINS["variants"]})
MODEL_ALIASES: dict[str, str] = {
    **{item["id"]: item["id"] for item in EM_PINS["variants"]},
    "t": "micro-sam-vit-t-lm",
    "tiny": "micro-sam-vit-t-lm",
    "vit_t": "micro-sam-vit-t-lm",
    "vit-t": "micro-sam-vit-t-lm",
    "micro-sam-vit-t-lm": "micro-sam-vit-t-lm",
    "b": "micro-sam-vit-b-lm",
    "base": "micro-sam-vit-b-lm",
    "vit_b": "micro-sam-vit-b-lm",
    "vit-b": "micro-sam-vit-b-lm",
    "micro-sam-vit-b-lm": "micro-sam-vit-b-lm",
    "l": "micro-sam-vit-l-lm",
    "large": "micro-sam-vit-l-lm",
    "vit_l": "micro-sam-vit-l-lm",
    "vit-l": "micro-sam-vit-l-lm",
    "micro-sam-vit-l-lm": "micro-sam-vit-l-lm",
}


def resolve_variant(model: str = DEFAULT_MODEL_ID) -> VariantSpec:
    if not isinstance(model, str):
        raise TypeError("Unsupported µSAM model variant.")
    key = MODEL_ALIASES.get(model.strip().lower())
    if key is None:
        raise ValueError(
            f"Unsupported µSAM model variant: {model!r}. Expected one of: {', '.join(VARIANTS)}"
        )
    return VARIANTS[key]


def file_sha(path: Path) -> str:
    with path.open("rb") as f:
        return hashlib.file_digest(f, "sha256").hexdigest()


def array_sha(array: np.ndarray) -> str:
    return hashlib.sha256(memoryview(np.ascontiguousarray(array)).cast("B")).hexdigest()


def _find_candidate(root: Path, candidates: tuple[str, ...]) -> Path | None:
    for rel in candidates:
        candidate = root / rel
        if candidate.is_symlink() or candidate.exists():
            return candidate
    return None


def read_source(
    source: Path, spec: VariantSpec | None = None
) -> tuple[str, np.ndarray]:
    assert not source.is_symlink() and source.is_file(), (
        f"Invalid source file: {source}"
    )
    source_sha = file_sha(source)
    em = spec is not None and spec.is_em
    allowed = (EM_PINS["pngSha256"],) if em else (PNG_SHA, TIFF_SHA)
    assert source_sha in allowed, f"Unexpected µSAM source digest: {source_sha}"
    with Image.open(source) as image:
        raw = np.asarray(image)
    shape = (EM_PINS["height"], EM_PINS["width"]) if em else SHAPE_YX
    assert raw.dtype == np.dtype("u1" if em else "<u2") and raw.shape == shape
    assert array_sha(raw) == (EM_PINS["rawSha256"] if em else RAW_SHA)
    return source_sha, raw


def read_reference_arrays(
    reference: Path | None,
    raw_shape: tuple[int, int],
    spec: VariantSpec,
    *,
    require_npy: bool = False,
) -> tuple[np.ndarray | None, float, str]:
    if reference is None:
        if require_npy:
            raise ValueError("Reference directory with .npy arrays is required.")
        return None, spec.score, "verified-digest"
    assert not reference.is_symlink() and reference.is_dir(), (
        f"Invalid reference directory: {reference}"
    )
    mask_path = _find_candidate(reference, spec.mask_file_candidates)
    score_path = _find_candidate(reference, spec.score_file_candidates)
    if mask_path is None and score_path is None:
        if require_npy:
            raise ValueError(
                f"Missing independent .npy reference arrays for {spec.model_id} in {reference}"
            )
        return None, spec.score, "verified-digest"
    if mask_path is None or score_path is None:
        raise ValueError(
            f"Incomplete .npy reference pair for {spec.model_id} in {reference}: "
            f"mask={mask_path is not None}, score={score_path is not None}"
        )
    assert not mask_path.is_symlink() and mask_path.is_file()
    assert not score_path.is_symlink() and score_path.is_file()
    assert file_sha(mask_path) == spec.mask_file_sha256
    assert file_sha(score_path) == spec.score_file_sha256
    masks = np.load(mask_path, allow_pickle=False)
    assert masks.dtype == np.uint8 and masks.shape == (1, 1, 1, *raw_shape)
    mask = masks[0, 0, 0]
    assert array_sha(mask) == spec.mask_sha256
    labels = mask.astype("<u4")
    assert array_sha(labels) == spec.labels_sha256
    score = np.load(score_path, allow_pickle=False)
    assert score.dtype == np.dtype("<f4") and score.shape == (1, 1, 1)
    score_val = float(score.item())
    assert score_val == spec.score
    return labels, score_val, "npy-arrays"


def read_inputs(
    source: Path,
    reference: Path | None,
    spec: VariantSpec | None = None,
    *,
    require_npy: bool = False,
) -> tuple[str, np.ndarray, np.ndarray | None, float, str]:
    resolved = resolve_variant() if spec is None else spec
    source_sha, raw = read_source(source, resolved)
    labels, score, mode = read_reference_arrays(
        reference, raw.shape, resolved, require_npy=require_npy
    )
    return source_sha, raw, labels, score, mode


def measure(
    raw: np.ndarray, labels: np.ndarray, spec: VariantSpec | None = None
) -> dict:
    resolved = resolve_variant() if spec is None else spec
    points = np.argwhere(labels == 1)
    assert points.sum(axis=0).tolist() == list(resolved.points_sum_yx)
    assert points.shape == (resolved.foreground_pixels, 2)
    values = raw[labels == 1].astype(np.float64)
    center = points.mean(axis=0)
    delta = points - center
    # For this uncalibrated YX plane, the third physical coordinate is identically zero.
    eigenvalues = np.linalg.eigvalsh(delta.T @ delta / len(points))
    row = {
        "label": 1,
        "voxel_count": len(points),
        "measure": float(len(points)),
        "measure_kind": "area",
        "measure_unit": "pixel^2",
        "index_axes": "YX",
        "centroid_index": center.tolist(),
        "centroid_world_xyz": [center[1], center[0], 0.0],
        "world_frame": "image",
        "distance_unit": "pixel",
        "bbox_start": points.min(axis=0).tolist(),
        "bbox_stop_exclusive": (points.max(axis=0) + 1).tolist(),
        "principal_rms_radii": [*np.sqrt(eigenvalues[::-1]), 0.0],
        "touches_crop_border": False,
        "nearest_centroid_distance": None,
        "intensity": {
            "1: Channel 1": {
                "sum": float(values.sum()),
                "mean": float(values.mean()),
                "min": float(values.min()),
                "max": float(values.max()),
                "std_population": float(values.std()),
            }
        },
    }
    assert row["intensity"]["1: Channel 1"]["sum"] == resolved.intensity_sum
    return row


def verify_predicted_iou(
    observed: object, spec: VariantSpec, *, windows: bool = False
) -> float:
    assert type(observed) is float and math.isfinite(observed), (
        f"Non-finite predicted_iou: {observed!r}"
    )
    if windows:
        assert spec.windows_score is not None, (
            "Missing Windows reference for this checkpoint"
        )
        assert observed == spec.windows_score, (
            f"Windows predicted_iou mismatch for {spec.model_id}"
        )
        return 0.0
    delta = abs(observed - spec.score)
    assert observed in spec.allowed_scores and delta <= spec.score_atol, (
        f"predicted_iou mismatch for {spec.model_id}: observed={observed!r}, "
        f"expected={spec.score!r}, delta={delta!r}, atol={spec.score_atol!r}"
    )
    return delta


def verify_study(
    folder: Path,
    source_sha: str,
    raw: np.ndarray,
    spec: VariantSpec,
    expected_labels: np.ndarray | None = None,
    expected_row: dict | None = None,
    reference_mode: str = "verified-digest",
) -> tuple[dict, dict]:
    db_file = folder / "study.sqlite3"
    assert not db_file.is_symlink() and db_file.is_file()
    db = db_file.resolve(strict=True).as_uri() + "?mode=ro"
    with closing(sqlite3.connect(db, uri=True)) as conn:
        (result,) = [
            record
            for (data,) in conn.execute("SELECT record FROM results")
            if (record := json.loads(data))["kind"] == "microsam-box-2d"
        ]
    assert result["schema"] == "loci.research-result/v1"
    assert result["kind"] == "microsam-box-2d" and result["source_sha256"] == source_sha
    p = result["provenance"]
    assert len(p["measurements"]) == 1
    selection = EM_SELECTION if spec.is_em else SELECTION
    box = EM_PINS["boxXYXY"] if spec.is_em else BOX_XYXY
    assert p["series"] == 0 and p["selection"] == selection
    assert p["measurement_channels"] == [0]
    assert p["measurement_basis"] == "raw-selected-channel-values-on-result-grid"
    assert p["box_xyxy"] == box
    ms = p["microsam"]
    assert ms["model"] == spec.model_id
    assert ms["weights_sha256"] == spec.weights_sha256
    assert ms["bioimageio_artifact"] == spec.bioimageio_artifact
    assert ms["registry_xxh128"] == spec.registry_xxh128
    assert ms["source_sha256"] == (EM_PINS["rawSha256"] if spec.is_em else RAW_SHA)
    if spec.is_em:
        assert ms["registry_name"] == spec.architecture + "_em_organelles"
        assert ms["model_modality"] == "electron microscopy"
    assert ms["mask_sha256"] == spec.mask_sha256
    assert ms["foreground_pixels"] == spec.foreground_pixels
    assert ms["prompt"] == {
        "kind": "box",
        "frame": "zero-based native pixel centres",
        "xyxy": box,
    }
    assert ms["runtime"]["device"] == "cpu" and ms["runtime"]["threads"] == 1
    # Follow the saved runtime even when a study moves between machines.
    runtime = ms["runtime"]
    assert runtime["torch_git"] == "cf30153c4c131c8164ee7798e5022d810682e2cb"
    pair = (runtime["torch"], runtime["torchvision"])
    windows = pair == ("2.13.0+cpu", "0.28.0+cpu")
    assert windows or pair == ("2.13.0", "0.28.0")
    score_delta = verify_predicted_iou(ms["predicted_iou"], spec, windows=windows)

    observed_arrays: dict[str, np.ndarray] = {}
    for name, expected_dtype in (("image", raw.dtype), ("labels", np.dtype("<u4"))):
        digest = result["arrays"][name]["sha256"]
        assert re.fullmatch("[0-9a-f]{64}", digest)
        artifact = folder / "artifacts" / (digest + ".npy")
        assert not artifact.is_symlink() and artifact.stat().st_nlink == 1
        assert file_sha(artifact) == digest
        observed = np.load(artifact, mmap_mode="r", allow_pickle=False)
        assert observed.dtype == expected_dtype and observed.shape == raw.shape
        observed_arrays[name] = observed

    np.testing.assert_array_equal(observed_arrays["image"], raw)
    observed_labels = observed_arrays["labels"]
    assert np.array_equal(np.unique(observed_labels), np.array([0, 1], dtype="<u4"))
    assert array_sha(observed_labels) == spec.labels_sha256
    assert array_sha(observed_labels.astype(np.uint8)) == spec.mask_sha256
    if expected_labels is not None:
        np.testing.assert_array_equal(observed_labels, expected_labels)

    row = measure(raw, observed_labels, spec)
    if expected_row is not None:
        assert row == expected_row
    (stored,) = p["measurements"]
    assert stored.keys() == row.keys()
    for key, value in row.items():
        if key in ("principal_rms_radii", "centroid_index", "centroid_world_xyz"):
            np.testing.assert_allclose(stored[key], value, rtol=0, atol=1e-9)
        elif key == "intensity":
            assert stored[key].keys() == value.keys()
            for stat, number in value["1: Channel 1"].items():
                np.testing.assert_allclose(
                    stored[key]["1: Channel 1"][stat], number, rtol=0, atol=1e-10
                )
        else:
            assert stored[key] == value, key
    return (
        {
            "id": result["id"],
            "revision_hash": result["revision_hash"],
            "arrays": result["arrays"],
            "model": spec.model_id,
            "receipt": ms,
            "reference_mode": reference_mode,
            "predicted_iou": ms["predicted_iou"],
            "predicted_iou_delta": score_delta,
            "raw_pixels_compared": raw.size,
            "label_pixels_compared": observed_labels.size,
            "measurement_rows_compared": 1,
        },
        row,
    )


def main():
    if not __debug__:
        raise RuntimeError("Enable Python assertions")
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--source", type=Path, required=True)
    parser.add_argument("--reference", type=Path)
    parser.add_argument("--model", default=DEFAULT_MODEL_ID)
    parser.add_argument("--study", type=Path)
    parser.add_argument("--require-npy", action="store_true")
    args = parser.parse_args()
    spec = resolve_variant(args.model)
    source_sha, raw, labels, score, reference_mode = read_inputs(
        args.source, args.reference, spec, require_npy=args.require_npy
    )
    row = measure(raw, labels, spec) if labels is not None else None
    report = {
        "model": spec.model_id,
        "reference_mode": reference_mode,
        "source_file_sha256": source_sha,
        "raw_sha256": array_sha(raw),
        "mask_sha256": spec.mask_sha256,
        "labels_sha256": spec.labels_sha256,
        "foreground_pixels": spec.foreground_pixels,
        "intensity_sum": spec.intensity_sum,
        "score": score,
        "row": row,
    }
    if args.study:
        study_report, verified_row = verify_study(
            args.study,
            source_sha,
            raw,
            spec,
            expected_labels=labels,
            expected_row=row,
            reference_mode=reference_mode,
        )
        report["row"] = verified_row
        report["study"] = study_report
    print(json.dumps(report, allow_nan=False))


if __name__ == "__main__":
    main()
