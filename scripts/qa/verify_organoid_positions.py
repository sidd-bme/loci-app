#!/usr/bin/env python3
"""Compare Loci with the pinned OrganoidTracker checkout on a public organoid crop.

`reference` runs the author's predictor with the original Keras checkpoint.
Run it with Keras 3.11.2 and the pinned PyTorch 2.13.0 CPU wheel.
`compare` uses the same local assets through the native Loci detector.
"""

import argparse
import hashlib
import json
import os
import subprocess
import sys
import uuid
from importlib.metadata import version
from pathlib import Path
from unittest.mock import patch

import numpy as np
import tifffile

UPSTREAM_COMMIT = "3f64b0d0ba281c57c002830dcac4ec5b090f95e9"
CHECKPOINT_SHA256 = "4f9848c2d34b8dc699ab26f2262ffc5140caae71e4053133bbcaeba056245c4f"
SETTINGS_SHA256 = "6efdd989eb5a2280f6a9a161df24d9e76883b7aa2bf66a428af84cb29647b4da"
MOVIE_SHA256 = "d794ae080e3262114172f20a610131a0ad4bcdc680afe05ff4c37ad84ec62216"
FRAMES = (30, 31)
CROP = (slice(0, 30), slice(224, 288), slice(128, 224))
SPACING = (2.0, 0.32, 0.32)
CORE_YX = (64, 96)


def file_digest(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def array_digest(data):
    return hashlib.sha256(np.ascontiguousarray(data)).hexdigest()


def extract_frames(movie, publisher_movie):
    if file_digest(movie) != MOVIE_SHA256:
        raise ValueError(
            "Converted atlas OME-TIFF differs from the previously verified public movie"
        )
    with (
        tifffile.TiffFile(movie) as tif,
        tifffile.TiffFile(publisher_movie) as publisher,
    ):
        if tif.series[0].axes != "TZYX" or tif.series[0].shape != (51, 30, 512, 512):
            raise ValueError(
                "Expected the calibrated public 51 × 30 × 512 × 512 TZYX atlas movie"
            )
        page_indices = [frame * 30 + z for frame in FRAMES for z in range(30)]
        frames = []
        for index in page_indices:
            converted = tif.series[0].pages[index].asarray()[CROP[1:]]
            original = publisher.pages[index].asarray()[CROP[1:]]
            np.testing.assert_array_equal(converted, original)
            frames.append(converted)
    return np.array(frames, dtype="<u2").reshape((2, 30, *CORE_YX))


def reference(args):
    if file_digest(args.model_dir / "model.keras") != CHECKPOINT_SHA256:
        raise ValueError("Unexpected published v3 model identity")
    if file_digest(args.model_dir / "settings.json") != SETTINGS_SHA256:
        raise ValueError("Unexpected published v3 model settings")
    if (
        subprocess.check_output(
            ["git", "-C", args.upstream, "rev-parse", "HEAD"], text=True
        ).strip()
        != UPSTREAM_COMMIT
    ):
        raise ValueError("Unexpected author OrganoidTracker source revision")
    if subprocess.check_output(
        ["git", "-C", args.upstream, "status", "--porcelain", "--untracked-files=no"],
        text=True,
    ).strip():
        raise ValueError(
            "The upstream OrganoidTracker implementation must be unmodified"
        )
    sys.path.insert(0, str(args.upstream.resolve()))
    import _keras_environment
    import torch

    _keras_environment.activate()
    import keras
    from organoid_tracker.core import TimePoint
    from organoid_tracker.core.experiment import Experiment
    from organoid_tracker.core.image_loader import ImageChannel
    from organoid_tracker.core.resolution import ImageResolution
    from organoid_tracker.image_loading.merged_tiff_image_loader import (
        load_from_tif_file,
    )
    from organoid_tracker.neural_network.position_detection_cnn.position_predictor import (
        load_position_model,
    )

    torch_version = "2.13.0+cpu" if sys.platform == "win32" else "2.13.0"
    if (
        keras.__version__ != "3.11.2"
        or version("torch") != "2.13.0"
        or torch.__version__ != torch_version
    ):
        raise ValueError(
            "The reference requires Keras 3.11.2, PyTorch 2.13.0 package metadata, "
            f"and loaded PyTorch {torch_version}"
        )
    torch.set_num_threads(1)
    torch.set_num_interop_threads(1)
    torch.use_deterministic_algorithms(True)
    frames = extract_frames(args.movie, args.publisher_movie)
    fixture = args.evidence / "organoid-roi.ome.tif"
    tifffile.imwrite(
        fixture,
        frames,
        ome=True,
        photometric="minisblack",
        metadata={
            "axes": "TZYX",
            "UUID": uuid.uuid5(uuid.NAMESPACE_URL, array_digest(frames)).urn,
            "PhysicalSizeZ": SPACING[0],
            "PhysicalSizeY": SPACING[1],
            "PhysicalSizeX": SPACING[2],
            "PhysicalSizeXUnit": "µm",
            "PhysicalSizeYUnit": "µm",
            "PhysicalSizeZUnit": "µm",
            "TimeIncrement": 720.0,
            "TimeIncrementUnit": "s",
            "Channel": {"Name": "H2B-mCherry"},
        },
    )
    experiment = Experiment()
    load_from_tif_file(experiment, str(fixture), min_time_point=0, max_time_point=1)
    experiment.images.set_resolution(
        ImageResolution(SPACING[2], SPACING[1], SPACING[0], 12)
    )
    np.testing.assert_array_equal(
        np.array(
            [
                experiment.images.get_image_stack(
                    TimePoint(t), ImageChannel(index_zero=0)
                )
                for t in (0, 1)
            ]
        ),
        frames,
    )
    model = load_position_model(args.model_dir)
    if model.time_window != (0, 1):
        raise ValueError(
            "V3 position model temporal channels disagree with its public settings"
        )
    predict = model.keras_model.predict
    normalized_input_sha256s = []

    def capture(inputs, *args, **kwargs):
        normalized_input_sha256s.append(array_digest(inputs[0].astype("<f4")))
        return predict(inputs, *args, **kwargs)

    model.keras_model.predict = capture
    model.predict_positions(
        experiment,
        patch_shape_unbuffered_yx=CORE_YX,
        intensity_quantiles=(0.01, 1.0),
        time_points=[TimePoint(0)],
        use_threading=False,
        debug_folder_experiment=str(args.evidence / "reference-scores"),
    )
    points = sorted(
        (int(p.z), int(p.y), int(p.x))
        for p in experiment.positions.of_time_point(TimePoint(0))
    )
    if not points:
        raise ValueError(
            "The public field did not exercise nonempty position detection"
        )
    result = {
        "schema": "loci.organoid-positions-reference/v1",
        "model_sha256": CHECKPOINT_SHA256,
        "source_doi": "10.5281/zenodo.13982844",
        "source_movie_sha256": MOVIE_SHA256,
        "source_frame_indices": list(FRAMES),
        "point_frame_index": 0,
        "source_crop_zyx_half_open": [[s.start, s.stop] for s in CROP],
        "fixture_tiff_sha256": file_digest(fixture),
        "fixture_axes": "TZYX",
        "fixture_shape": list(frames.shape),
        "voxel_size_zyx_um": list(SPACING),
        "frame_interval_seconds": 720,
        "upstream_commit": UPSTREAM_COMMIT,
        "keras": keras.__version__,
        "torch": torch.__version__,
        "raw_frame_sha256s": [array_digest(frame) for frame in frames],
        "normalized_input_sha256s": normalized_input_sha256s,
        "points_zyx": points,
        "raw_at_points": [int(frames[(0, *point)]) for point in points],
    }
    (args.evidence / "organoid-roi-reference.json").write_text(
        json.dumps(result, indent=2) + "\n"
    )
    print(f"Author predictor produced {len(points)} positions")


def compare(args):
    from loci_engine import organoid_positions_backend as backend

    reference = json.loads((args.evidence / "organoid-roi-reference.json").read_text())
    fixture = args.evidence / "organoid-roi.ome.tif"
    if file_digest(fixture) != reference["fixture_tiff_sha256"]:
        raise ValueError(
            "The native fixture differs from the one used by the author predictor"
        )
    with tifffile.TiffFile(fixture) as tif:
        frames = tif.series[0].asarray()
    assert [array_digest(frame) for frame in frames] == reference["raw_frame_sha256s"]
    os.environ["LOCI_MODEL_HOME"] = str((args.evidence / "qa-models").resolve())
    assert backend.install_organoid_positions_model(args.model_dir / "model.keras")[
        "ready"
    ]
    captured = []
    scores = []
    normalize = backend._normalized_patch
    prediction = backend._predict_patch

    def capture(*args, **kwargs):
        tile = normalize(*args, **kwargs)
        captured.append(
            array_digest(np.moveaxis(tile, 0, -1).astype("<f4", copy=False))
        )
        return tile

    def capture_scores(*args, **kwargs):
        tile_scores = prediction(*args, **kwargs)
        interior = tuple(
            slice(pad, pad + n)
            for pad, n in zip((1, 32, 32), frames.shape[1:], strict=True)
        )
        scores.append(tile_scores[interior].copy())
        return tile_scores

    with (
        patch.object(backend, "_normalized_patch", capture),
        patch.object(backend, "_predict_patch", capture_scores),
    ):
        actual = backend.predict_positions(frames, SPACING)
    assert captured == reference["normalized_input_sha256s"]
    expected = np.array(reference["points_zyx"])
    np.testing.assert_array_equal(actual.points_zyx, expected)
    assert [int(frames[(0, *point)]) for point in actual.points_zyx] == reference[
        "raw_at_points"
    ]
    assert len(scores) == 1
    reference_scores_path = args.evidence / "reference-scores" / "image_0.tif"
    reference_scores = tifffile.imread(reference_scores_path)
    np.testing.assert_allclose(scores[0], reference_scores, rtol=0, atol=2e-5)
    result = {
        "reference_score_tiff_sha256": file_digest(reference_scores_path),
        "score_voxels_compared": reference_scores.size,
        "score_max_absolute_difference": float(
            np.max(np.abs(scores[0] - reference_scores))
        ),
        "score_absolute_tolerance": 2e-5,
        "reference_sha256": file_digest(args.evidence / "organoid-roi-reference.json"),
        "exact_native_point_matches": len(expected),
        "exact_raw_values_at_points": len(expected),
        "normalized_model_input_sha256s": captured,
        "runtime": actual.runtime,
    }
    (args.evidence / "organoid-loci-comparison.json").write_text(
        json.dumps(result, indent=2) + "\n"
    )
    print(
        f"Native and author predictors agreed on model input, raw voxels and {len(expected)} ZYX positions"
    )


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--evidence", type=Path, required=True)
    parser.add_argument("--model-dir", type=Path, required=True)
    subs = parser.add_subparsers(dest="mode", required=True)
    oracle = subs.add_parser("reference")
    oracle.add_argument("--upstream", type=Path, required=True)
    oracle.add_argument("--movie", type=Path, required=True)
    oracle.add_argument("--publisher-movie", type=Path, required=True)
    subs.add_parser("compare")
    args = parser.parse_args()
    args.evidence = args.evidence.resolve(strict=True)
    args.model_dir = args.model_dir.resolve(strict=True)
    {"reference": reference, "compare": compare}[args.mode](args)


if __name__ == "__main__":
    main()
