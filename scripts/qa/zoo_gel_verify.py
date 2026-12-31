"""Offline GelGenie reference check and CC BY 4.0 gallery sources. See docs/design/ZOO_GELS.md."""

from __future__ import annotations

import argparse
import hashlib
import io
import json
import platform
import tempfile
import zipfile
from pathlib import Path

import numpy as np
import scipy
import tifffile
import torch
from loci_engine import zoo_gel as gel
from loci_engine import zoo_gel_network as network
from PIL import Image
from scipy.special import softmax
from skimage.measure import label

_REFERENCES = {
    "self-disciplined-blowfish": (
        "8f85f7cfaa7a0222c83990b1ebbefa5367bcbc10d2da305615e2dc4afe109336",
        "output_134.png",
        9_176,
        "fbbf506fdfea1f593144b77951fa17e372d9bed59a1d7390212cfb36bae63c67",
        0,
    ),
    "trustworthy-llama": (
        "dff533fa1987006a0d0039f176a65acb2a599ba7db26d5b607aa2a54d666d916",
        "output_134.tif",
        1_394_510,
        "fe0506ca4b1173844864805e2ad41777294e13c639c91bbcc91a7c0377b0de6b",
        373,
    ),
}
_EXAMPLES = (
    (
        "nathan_gels",
        4_010_557,
        "fd3f9a062339f2b5ebfdf093ffafae9823bfefcf615966df072c34d03e667351",
        "UVP01947May172019.jpg",
        "Dunn Lab, Nathan Wu",
    ),
    (
        "stella_gels_for_finetuning",
        24_730_774,
        "e71f834213d89a3f4f805c4ff45c32628cccbd6e435bcc5b508d2057d20b3735",
        "t_2.tif",
        "Siyuan Stella Wang, Wyss Institute and Dana-Farber Cancer Institute",
    ),
)


def _sha(data):
    return hashlib.sha256(data).hexdigest()


def _read(path, size, sha):
    if path.is_symlink() or not path.is_file() or path.stat().st_size != size:
        raise ValueError(f"Expected a regular {size}-byte {path.name}")
    with path.open("rb") as handle:
        data = handle.read(size + 1)
    if len(data) != size or _sha(data) != sha:
        raise ValueError(f"Wrong identity for {path.name}")
    return data


def _reference_input(inputs):
    directory = inputs / "self-disciplined-blowfish"
    image = _read(
        directory / "input_134.tif",
        2_674_517,
        "9aa3a34a45528600cd54fc7685df6ed12f9f2733908bd17d7c7538f9d6c4e634",
    )
    test = _read(
        directory / "test_input.npy",
        5_812_352,
        "1bdface89e05a0fd71e51dfeb28da57434d9bfcb0412238db0b78c7c2ee10467",
    )
    raw = tifffile.imread(io.BytesIO(image))
    x = np.load(io.BytesIO(test), allow_pickle=False)
    expected = np.pad(raw.astype(np.float32) / 65535, ((16, 16), (8, 8)))
    np.testing.assert_array_equal(x, expected[None, None], strict=True)
    return x[0, 0]


def _check_reference(inputs, spec, x):
    folder = inputs / spec.artifact_id
    expected_sha, filename, length, sha, known_difference = _REFERENCES[spec.artifact_id]
    test = _read(folder / "test_output.npy", 11_624_576, expected_sha)
    expected = np.load(io.BytesIO(test), allow_pickle=False)[0]
    path = folder / spec.filename
    # Check every value in both output channels before any decoding.
    logits = gel._predict_logits(spec, path, x, lambda: None)
    np.testing.assert_allclose(logits, expected, atol=2e-5, rtol=0, strict=True)
    result = gel.predict(spec.profile_id, _read(path, spec.bytes, spec.sha256), x)
    foreground = expected.argmax(axis=0).astype(np.uint8)
    components = label(foreground, connectivity=2).astype(np.uint32)
    np.testing.assert_array_equal(result["labels"], components, strict=True)
    probability = softmax(expected.astype(np.float64), axis=0)[1]
    np.testing.assert_allclose(result["probability"], probability, atol=2e-6, rtol=0)

    sample = io.BytesIO(_read(folder / filename, length, sha))
    if filename.endswith(".png"):
        with Image.open(sample) as image:
            mask = np.array(image.getchannel("A")) != 0
    else:
        mask = tifffile.imread(sample) != 0
    difference = int(np.count_nonzero(mask != foreground[16:-16, 8:-8]))
    if difference != known_difference:
        raise AssertionError("Unexpected publisher sample versus test tensor disagreement")
    return {
        "rdf": spec.rdf_url,
        "weights_sha256": spec.sha256,
        "test_input_sha256": "1bdface89e05a0fd71e51dfeb28da57434d9bfcb0412238db0b78c7c2ee10467",
        "test_output_sha256": expected_sha,
        "max_abs_logit_error": float(np.max(np.abs(logits - expected))),
        "max_abs_probability_error": float(np.max(np.abs(result["probability"] - probability))),
        "exact_labels": True,
        "components": int(components.max()),
        "foreground_pixels": int(foreground.sum()),
        "publisher_sample": filename,
        "sample_vs_test_argmax_different_pixels": difference,
    }


def _control(inputs, spec):
    # The official tensor crosses a vertical tile boundary. Cross a horizontal
    # one with synthetic asymmetric bands and odd dimensions, including a band
    # across the seam. Compare to one forward pass without spatial tiling.
    image = np.full((1139, 83), 21, dtype=np.uint8)
    for row in (59, 173, 753, 995):
        image[row : row + 14, 11:53] = 192
    path = inputs / spec.artifact_id / spec.filename
    bright = gel.predict(spec.profile_id, path, image)
    dark = gel.predict(spec.profile_id, path, 255 - image, invert=True)
    for key in bright:
        np.testing.assert_array_equal(bright[key], dark[key], strict=True)
    with torch.inference_mode():
        weights = network._weights(gel._verified(spec, path), path.stem)
        padded = np.pad(image.astype(np.float32) / 255, ((6, 7), (6, 7)))
        logits = network._forward(torch.from_numpy(padded[None, None]), weights, lambda: None)
    reference = logits[:, 6:-7, 6:-7]
    np.testing.assert_array_equal(bright["labels"] > 0, reference[1] > reference[0])
    error = np.max(np.abs(bright["probability"] - softmax(reference, axis=0)[1]))
    if not error <= 2e-6:
        raise AssertionError("Unexpected horizontal tile boundary error")
    return {"inversion_exact": True, "tiled_vs_single_max_abs_probability_error": float(error)}


def _write_tiff(path, pixels):
    tifffile.imwrite(path, pixels, photometric="minisblack", metadata=None)
    np.testing.assert_array_equal(tifffile.imread(path), pixels, strict=True)
    return _sha(path.read_bytes())


def _gallery(public, output, group, size, archive_sha, name, provider):
    archive = _read(public / "sources" / f"{group}.zip", size, archive_sha)
    image_path = f"{group}/test_images/{name}"
    mask_path = f"{group}/test_masks/{Path(name).stem}.tif"
    with zipfile.ZipFile(io.BytesIO(archive)) as z:
        source, mask = z.read(image_path), z.read(mask_path)
    directory = output / group
    directory.mkdir()
    (directory / name).write_bytes(source)
    (directory / "annotation.tif").write_bytes(mask)
    truth = tifffile.imread(io.BytesIO(mask))
    np.testing.assert_array_equal(np.unique(truth), [0, 1])
    if name.endswith(".jpg"):
        with Image.open(io.BytesIO(source)) as image:
            rgb = np.array(image)
        np.testing.assert_array_equal(rgb[:, :, 0], rgb[:, :, 1])
        np.testing.assert_array_equal(rgb[:, :, 0], rgb[:, :, 2])
        plane = rgb[:, :, 0].copy()
        conversion = "One of three identical decoded JPEG components saved as scalar uint8 TIFF."
    else:
        plane = tifffile.imread(io.BytesIO(source))
        conversion = "Native uint16 pixels saved as scalar TIFF without original metadata."
    if plane.shape != truth.shape or plane.ndim != 2:
        raise ValueError("Gallery image and annotation must occupy the same YX grid")
    info = {
        "dataset": "Segmented Gel Electrophoresis Images used for Training GelGenie Models v3",
        "attribution": f"Matthew Aquilina et al. (2025), {provider}.",
        "sourceUrl": "https://doi.org/10.5281/zenodo.14641949",
        "sourceAssetUrl": f"https://zenodo.org/records/14641949/files/{group}.zip",
        "publicationUrl": "https://doi.org/10.1038/s41467-025-59189-0",
        "imageLicense": "CC-BY-4.0",
        "licenseUrl": "https://creativecommons.org/licenses/by/4.0/",
        "changes": conversion + " Loci computed unedited model predictions on the full field.",
        "sourceFiles": {
            f"{group}.zip": archive_sha,
            image_path: _sha(source),
            mask_path: _sha(mask),
        },
        "shapeYX": list(plane.shape),
        "imageDtype": str(plane.dtype),
        "imageTiffSha256": _write_tiff(directory / "image.tif", plane),
        "predictions": {},
    }
    for spec in gel.GELS.values():
        target = directory / spec.profile_id
        target.mkdir()
        weight_path = public / "inputs" / spec.artifact_id / spec.filename
        result = gel.predict(spec.profile_id, weight_path, plane)
        pixels = result["labels"] > 0
        sum_pixels = int(pixels.sum() + truth.sum())
        intersection = int(np.count_nonzero(pixels & (truth != 0)))
        info["predictions"][spec.profile_id] = {
            "modelSource": spec.rdf_url,
            "weightsSha256": spec.sha256,
            "weightLicense": spec.terms,
            "processing": spec.processing,
            "invert": False,
            "components": int(result["labels"].max()),
            "foregroundPixels": int(pixels.sum()),
            "foregroundDiceVsAnnotation": 2 * intersection / sum_pixels,
            "tiffSha256": {
                key: _write_tiff(target / f"{key}.tif", value) for key, value in result.items()
            },
        }
    (directory / "credit.json").write_text(json.dumps(info, indent=2) + "\n", encoding="utf-8")
    return info


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--public", type=Path, required=True, help="Pinned local inputs and sources"
    )
    parser.add_argument("--output", type=Path, required=True, help="New evidence directory")
    args = parser.parse_args()
    public, output = args.public.absolute(), args.output.absolute()
    if output.exists() or output.is_symlink():
        parser.error("Select a new evidence directory")
    torch.set_num_threads(1)
    inputs = public / "inputs"
    image = _reference_input(inputs)
    with tempfile.TemporaryDirectory(dir=output.parent) as tmp:
        staging = Path(tmp)
        report = {
            "source_sha256": {
                path.name: _sha(path.read_bytes())
                for path in (Path(__file__), Path(gel.__file__), Path(network.__file__))
            },
            "runtime": {
                "python": platform.python_version(),
                "platform": platform.system(),
                "machine": platform.machine(),
                "torch": str(torch.__version__),
                "torch_git": torch.version.git_version,
                "torch_threads": torch.get_num_threads(),
                "numpy": np.__version__,
                "scipy": scipy.__version__,
            },
            "reference_shape_yx": list(image.shape),
            "references": {
                spec.profile_id: _check_reference(inputs, spec, image) for spec in gel.GELS.values()
            },
            "synthetic_controls": {
                spec.profile_id: _control(inputs, spec) for spec in gel.GELS.values()
            },
            "gallery": [_gallery(public, staging, *example) for example in _EXAMPLES],
        }
        (staging / "report.json").write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")
        staging.rename(output)
    print(json.dumps(report["references"], indent=2))


if __name__ == "__main__":
    main()
