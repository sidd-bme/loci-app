"""Replay the tissue cards offline with the engine environment and PYTHONPATH=engine/src.

Run python scripts/qa/gallery_tissue.py ROOT [MODEL_ID ...] with the pinned
BioImage.IO files under ROOT/<artifact-id>/. Exact hashes target the recorded
Mac CPU runtime. Nothing is downloaded or written.
"""

import argparse
import hashlib
import json
from pathlib import Path

import numpy as np
from loci_engine.instanseg_backend import _import_and_verify_runtime
from loci_engine.zoo_tissue import TISSUES, predict
from PIL import Image
from verify_tissue_models import REFERENCES, tensor

EXAMPLES = (
    Path(__file__).resolve().parents[2] / "desktop/src/renderer/model-zoo/examples"
)


def digest(data):
    return hashlib.sha256(data).hexdigest()


def render(raw, scores, credit):
    """Select the same plane and half-open crop only after full-block inference."""
    z = credit["zeroBasedZ"]
    y, x, h, w = credit["cropYXHW"]
    if raw.ndim == 3:
        assert type(z) is int and 0 <= z < raw.shape[0]
    else:
        assert z is None
    assert 0 <= y < y + h <= raw.shape[-2] and 0 <= x < x + w <= raw.shape[-1]
    plane = np.s_[y : y + h, x : x + w]
    if z is not None:
        plane = (z, *plane)
    lo, hi = credit["displayWindow"]
    assert lo < hi and credit["displayPower"] > 0
    gray = np.clip((raw[plane].astype(np.float64) - lo) / (hi - lo), 0, 1)
    gray **= credit["displayPower"]
    original = Image.fromarray(np.rint(gray * 255).astype(np.uint8)).convert("RGB")

    # Each map adds its own unthresholded colour to a dim monochrome reference.
    palette = credit["scoreRgb"]
    assert palette.keys() == scores.keys()
    assert np.all(np.array(list(palette.values())) >= 0)
    assert np.all(np.sum(list(palette.values()), axis=0) + 32 <= 255)
    rgb = gray[..., None] * 32
    for name, values in scores.items():
        rgb = rgb + values[plane][..., None] * np.array(palette[name], dtype=np.float64)
    overlay = Image.fromarray(np.rint(rgb).astype(np.uint8))
    thumbnail = overlay.copy()
    thumbnail.thumbnail((320, 320), Image.Resampling.LANCZOS)
    return {
        "original.webp": original,
        "overlay.webp": overlay,
        "thumbnail.webp": thumbnail,
    }


def verify(root, spec):
    base = root / spec.artifact_id
    gallery = EXAMPLES / spec.profile_id
    credit = json.loads((gallery / "credit.json").read_text(encoding="utf-8"))
    x, xhash, y, yhash = REFERENCES[spec.artifact_id]
    assert credit["kind"] == "prediction" and credit["modelId"] == spec.profile_id
    assert credit["publicationUrl"] == f"https://doi.org/{spec.doi}"
    assert credit["sourceFiles"] == {x: xhash, y: yhash}
    assert credit["modelLicense"] == spec.terms
    assert credit["modelRdfUrl"] == spec.rdf_url
    assert (base / "rdf.yaml").stat().st_size <= 64 * 1024
    assert credit["modelRdfSha256"] == digest((base / "rdf.yaml").read_bytes())
    assert credit["modelCheckpointSha256"] == spec.sha256
    assert (base / spec.filename).stat().st_size == spec.bytes
    raw = tensor(base, x, xhash)[0, 0]
    assert raw.shape == spec.shape == tuple(credit["sourceShape"])
    assert credit["sourceAxes"] == "ZYX"[-raw.ndim :]
    assert raw.dtype.name == credit["sourceDtype"]
    before = raw.copy()
    scores = predict(spec.profile_id, (base / spec.filename).read_bytes(), raw)
    np.testing.assert_array_equal(before, raw)
    expected = tensor(base, y, yhash)[0]
    if spec.artifact_id == "passionate-t-rex":
        expected = 1 / (1 + np.exp(-expected))
    errors = {}
    assert scores.keys() == credit["scoreSha256"].keys()
    for name, reference in zip(spec.outputs, expected, strict=True):
        actual = scores[name]
        np.testing.assert_allclose(
            actual, reference, atol=1e-4, rtol=1e-4, equal_nan=False
        )
        assert (
            digest(actual.astype("<f4", copy=False).tobytes())
            == credit["scoreSha256"][name]
        )
        errors[name] = float(np.abs(actual - reference).max())

    images = render(raw, scores, credit)
    assert images.keys() == credit["files"].keys()
    for name, image in images.items():
        path = gallery / name
        recorded = credit["files"][name]
        payload = path.read_bytes()
        assert payload[8:16] == b"WEBPVP8L" and digest(payload) == recorded["sha256"]
        assert list(image.size) == recorded["dimensionsXY"]
        with Image.open(path) as bundled:
            assert bundled.format == "WEBP" and bundled.mode == "RGB"
            np.testing.assert_array_equal(np.asarray(bundled), np.asarray(image))
    print(json.dumps({"model": spec.profile_id, "maxAbsError": errors}), flush=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("root", type=Path)
    parser.add_argument("ids", nargs="*")
    args = parser.parse_args()
    torch, _ = _import_and_verify_runtime()
    torch.set_num_threads(1)
    torch.set_num_interop_threads(1)
    for model_id in args.ids or TISSUES:
        verify(args.root, TISSUES[model_id])
