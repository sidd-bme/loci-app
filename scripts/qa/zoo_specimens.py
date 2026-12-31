r"""Check both gallery examples offline or reproduce one CPU prediction at a time.

Run from the repository root with the pinned engine environment:

    python -I -B scripts/qa/zoo_specimens.py check
    python -I -B scripts/qa/zoo_specimens.py puma --member puma.deflate \
        --weights checkpoint_best.network_weights.pth [--annotation roi042.geojson]
    python -I -B scripts/qa/zoo_specimens.py livecell --member livecell.deflate \
        --model-home /path/to/qa-models

For each --member, take the raw inclusive sourceDeflate.byteRangeInclusive from
sourceAssetUrl in the example's credit.json. PUMA uses the approved tensor file
and its adjacent .receipt.json. The optional annotation is the uncompressed
trainingAnnotation.member from the same data release. LIVECell reads the verified
livecell-phase-contrast/weights-torchscript.pt under the supplied model home.
No downloads, installs or writes. Exact numerical replay targets the recorded
Mac CPU build. The JSON report describes reproduction only, never accuracy.
"""

from __future__ import annotations

import argparse
import hashlib
import io
import json
import os
import sys
import zlib
from pathlib import Path

if __name__ == "__main__":
    root = Path(__file__).resolve().parents[2]
    sys.path[:0] = [str(root / "engine/src"), str(root)]
    for var in (
        "OMP_NUM_THREADS",
        "OPENBLAS_NUM_THREADS",
        "MKL_NUM_THREADS",
        "VECLIB_MAXIMUM_THREADS",
    ):
        os.environ[var] = "1"

import numpy as np
from PIL import Image

from scripts.fixtures import model_zoo_media as media
from scripts.qa.windows_puma_reference import checked

PUMA = "puma-tissue-cpu"
LIVECELL = "livecell-phase-contrast"


def digest(array):
    return hashlib.sha256(array.tobytes()).hexdigest()


def pixels(path):
    with Image.open(path) as image:
        return np.array(image)


def verify_media(model_id):
    """Validate the native display, label encoding and both derivatives without Torch."""
    directory = media.EXAMPLES / model_id
    media.verify_example(directory)
    credit = json.loads((directory / "credit.json").read_text(encoding="utf-8"))
    original = pixels(directory / "original.webp")
    labels = pixels(directory / "prediction.png")
    expected, target = media.render_overlay(directory, credit)
    overlay = pixels(directory / "overlay.webp")
    np.testing.assert_array_equal(overlay, np.asarray(expected))
    np.testing.assert_array_equal(np.any(overlay != original, axis=2), target)
    assert "cropBoxXYXY" not in credit["cardDisplay"]
    assert credit["sourceLevel"] == credit["sourceSeries"] == 0
    assert credit["cropYXHW"][2:] == list(labels.shape)
    native = credit["nativeArraySha256"]
    if model_id == PUMA:
        assert credit["cropYXHW"] == [0, 0, 1024, 1024]
        assert digest(original) == credit["rgbArraySha256"]
        alpha = np.full(labels.shape, 255, np.uint8)
        assert digest(np.dstack((original, alpha))) == credit["sourceArraySha256"]
        assert digest(labels) == native["class_labels"]
        assert digest(target) == native["epidermis_mask"]
    else:
        raw = pixels(directory / "source.png")
        assert raw.shape == labels.shape and raw.dtype == np.uint8
        assert digest(raw) == native["image"]
        assert digest(labels.astype("<u4")) == native["labels"]
        lo, hi = np.percentile(raw, credit["displayWindowPercentiles"])
        assert [lo, hi] == credit["displayWindow"]
        gray = np.rint(255 * np.clip((raw - lo) / (hi - lo), 0, 1)).astype(np.uint8)
        np.testing.assert_array_equal(original, np.repeat(gray[..., None], 3, axis=2))
        edge = np.unique(np.concatenate((labels[0], labels[-1], labels[:, 0], labels[:, -1])))
        assert edge[edge > 0].tolist() == credit["borderInstanceIds"]
    return credit


def unpack(member, credit):
    """Authenticate a bounded ZIP member before handing any bytes to a TIFF reader."""
    info = credit["sourceDeflate"]
    first, last = info["byteRangeInclusive"]
    size = credit["sourceBytes"]
    if not (0 < last - first + 1 <= 4_000_000 and 0 < size <= 4_200_000):
        raise ValueError("Out-of-bounds specimen size")
    data = checked(member, last - first + 1, info["sha256"])
    stream = zlib.decompressobj(-zlib.MAX_WBITS)
    source = stream.decompress(data, size + 1)
    if (
        not stream.eof
        or stream.unused_data
        or len(source) != size
        or f"{zlib.crc32(source):08x}" != credit["sourceMemberCrc32"]
        or hashlib.sha256(source).hexdigest() != credit["sourceSha256"]
    ):
        raise ValueError("Invalid specimen stream or TIFF identity")
    return source


def read_source(member, credit):
    import tifffile

    with tifffile.TiffFile(io.BytesIO(unpack(member, credit))) as image:
        plane = image.series[0].levels[0]
        assert plane.axes == credit["sourceAxes"] and plane.dtype == np.uint8
        assert list(plane.shape[:2]) == credit["sourceShapeYX"]
        source = plane.asarray(maxworkers=1)
    assert digest(source) == credit["sourceArraySha256"]
    y, x, h, w = credit["cropYXHW"]
    assert 0 <= y < y + h <= source.shape[0] and 0 <= x < x + w <= source.shape[1]
    return np.ascontiguousarray(source[y : y + h, x : x + w])


def check_annotation(path, info, mask):
    """Compare to the two published epidermis polygons only after inference."""
    from skimage.draw import polygon2mask

    features = json.loads(checked(path, 694_214, info["memberSha256"]))["features"]
    polygons = [
        f["geometry"]
        for f in features
        if f["properties"]["classification"]["name"] == "tissue_epidermis"
    ]
    assert len(polygons) == 2
    reference = np.zeros_like(mask)
    for polygon in polygons:
        assert polygon["type"] == "Polygon" and len(polygon["coordinates"]) == 1
        xy = np.asarray(polygon["coordinates"][0])
        reference |= polygon2mask(mask.shape, xy[:, ::-1] - 0.5)
    assert digest(reference) == info["referenceMaskSha256"]
    assert np.count_nonzero(mask & reference) == info["intersectionPixels"]
    assert np.count_nonzero(mask | reference) == info["unionPixels"]


def run_puma(args, credit, source):
    from loci_engine import puma_backend as puma
    from loci_engine import tissue_model_profiles as profile

    assert media.file_sha256(Path(puma.__file__)) == credit["backendSha256"]
    checked(Path(f"{args.weights}.receipt.json"), 150_198, profile.PUMA_CONVERSION_RECEIPT_SHA256)
    weights = puma.ApprovedPumaWeights(
        args.weights.absolute(), profile.PUMA_WEIGHTS_SHA256, profile.PUMA_WEIGHTS_BYTES
    )
    request = {
        "source_sha256": credit["sourceSha256"],
        "source_kind": "native",
        "source_shape_yx": credit["sourceShapeYX"],
        "series": 0,
        "context_selection": dict(x=0, y=0, width=1024, height=1024, t=0, z=0, c=0, level=0),
        "output_roi_yxhw": credit["cropYXHW"],
        "rgb_policy": profile.PUMA_RGB_POLICY,
    }
    result = puma.infer_puma(
        source, request, weights=weights, working_bytes=profile.PUMA_MIN_WORKING_BYTES
    )
    assert result.record["profile"]["contract_sha256"] == credit["profileContractSha256"]
    assert result.record["execution"]["network_calls"] == credit["networkCalls"]
    assert result.arrays["computed_mask"].all()
    if args.annotation:
        check_annotation(
            args.annotation, credit["trainingAnnotation"], result.arrays["epidermis_mask"]
        )
    return result.arrays, dict(result.record)


def replay(args, credit):
    import torch

    torch.set_num_threads(1)
    torch.set_num_interop_threads(1)
    source = read_source(args.member, credit)
    if args.command == "puma":
        arrays, receipt = run_puma(args, credit, source)
    else:
        from loci_engine import livecell_backend as live

        assert media.file_sha256(Path(live.__file__)) == credit["backendSha256"]
        os.environ["LOCI_MODEL_HOME"] = str(args.model_home.absolute())
        assert digest(source) == credit["nativeArraySha256"]["image"]
        arrays, receipt = live.predict(source)
        assert receipt["weights_sha256"] == credit["weightsSha256"]
        assert receipt["parameters"] == credit["predictionSettings"]
        assert receipt["padded_shape_yx"] == credit["paddedShapeYX"]
    assert {key: digest(value) for key, value in arrays.items()} == credit["nativeArraySha256"]
    return receipt


def main():
    parser = argparse.ArgumentParser(
        description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter
    )
    if not __debug__:
        parser.error("Verification requires Python assertions")
    commands = parser.add_subparsers(dest="command", required=True)
    commands.add_parser("check")
    puma = commands.add_parser("puma")
    puma.add_argument("--weights", type=Path, required=True)
    puma.add_argument("--annotation", type=Path)
    live = commands.add_parser("livecell")
    live.add_argument("--model-home", type=Path, required=True)
    for sub in (puma, live):
        sub.add_argument("--member", type=Path, required=True)
    args = parser.parse_args()
    models = {"puma": PUMA, "livecell": LIVECELL}
    output = {}
    for key, model in models.items():
        if args.command in ("check", key):
            credit = verify_media(model)
            output[model] = {"media_verified": True, "source_sha256": credit["sourceSha256"]}
            if args.command != "check":
                output[model]["inference"] = replay(args, credit)
                if key == "puma" and args.annotation:
                    output[model]["training_annotation"] = credit["trainingAnnotation"]
    print(json.dumps(output, indent=2, allow_nan=False))


if __name__ == "__main__":
    main()
