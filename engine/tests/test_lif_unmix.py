"""Numerical checks on known mixtures and an independent readback of the export."""

import base64
import hashlib
import io
import json
import os
import zipfile
from pathlib import Path

import numpy as np
import pytest
import tifffile
from PIL import Image
from scipy.optimize import nnls
from test_lif_spectrum import _fixture

from loci_engine import lif_unmix as module
from loci_engine.research_rpc import dispatch_research
from loci_engine.vendor_conversion import VendorConversionError

AREAS = {"A": [0, 0, 1, 1], "B": [1, 0, 1, 1], "background": [2, 0, 1, 1], "sample": [0, 1, 3, 1]}


def mixture(bits=16):
    # A and B share band three. Row two has a 4:6 mixture, a negative residual
    # in all three bands, and a clipped pixel. Negative counts are after subtraction.
    return np.array(
        [[[15, 5, 5], [9, 2, 8]], [[5, 13, 5], [11, 4, 8]], [[10, 9, 5], [10, 1, 2**bits - 1]]],
        dtype="<u2" if bits == 16 else "u1",
    )


def request(tmp_path, bits=16):
    source = tmp_path / "example.lif"
    source.write_bytes(_fixture(bits, pixels=mixture(bits).tobytes()))
    return dict(
        source=str(source),
        expected_sha256=hashlib.sha256(source.read_bytes()).hexdigest(),
        areas=AREAS,
    )


@pytest.mark.parametrize("bits", [8, 16])
def test_native_signed_net_nonnegative_fit_validity_and_archive(tmp_path, bits):
    params = request(tmp_path, bits)
    result = dispatch_research("research_lif_unmix", params)
    assert set(result["maps"]) == {"mix", "A", "B", "error"}
    for image in result["maps"].values():
        with Image.open(io.BytesIO(base64.b64decode(image.split(",")[1]))) as im:
            assert im.getpixel((2, 1)) == (255, 48, 64)
    assert result["mean_peaks"] == pytest.approx([2, 3])
    assert result["observed"] == pytest.approx([0.5, 2.5, 0.5])
    assert result["fitted"] == pytest.approx([2, 3, 2.5])
    assert result["band_rms"] == pytest.approx(np.array([3, 1, 4]) / np.sqrt(2))
    assert result["rms"] == pytest.approx(np.sqrt(26 / 6))
    assert result["sample_pixels"] == 2 and result["omitted"] == 1
    assert str(tmp_path) not in json.dumps(result)
    out = tmp_path / "maps.zip"
    args = dict(params, destination=str(out), result_sha256=result["result_sha256"])
    receipt = dispatch_research("research_lif_unmix_export", args)
    assert receipt == {
        "archive_sha256": hashlib.sha256(out.read_bytes()).hexdigest(),
        "result_sha256": result["result_sha256"],
    }
    with zipfile.ZipFile(out) as z:
        manifest = json.loads(z.read("manifest.json"))
        assert str(tmp_path) not in json.dumps(manifest)
        assert manifest["sample_summary"]["areas"] == AREAS
        assert manifest["source_sha256"] == params["expected_sha256"]
        assert manifest["result_sha256"] == result["result_sha256"]
        assert manifest["intervals_nm"] == [[420, 440], [430, 450], [440, 460]]
        assert set(z.namelist()) == {
            "A_peak.tif",
            "B_peak.tif",
            "rms.tif",
            "valid.tif",
            "spectra.tsv",
            "manifest.json",
        }
        assert len(manifest["files_sha256"]) == 5
        for name, sha in manifest["files_sha256"].items():
            assert hashlib.sha256(z.read(name)).hexdigest() == sha

        def read(name):
            return tifffile.imread(io.BytesIO(z.read(name + ".tif")))

        np.testing.assert_allclose(read("A_peak"), [[10, 0, 0], [4, 0, 0]], atol=1e-6)
        np.testing.assert_allclose(read("B_peak"), [[0, 8, 0], [6, 0, 0]], atol=1e-6)
        np.testing.assert_allclose(read("rms"), [[0, 0, 0], [0, np.sqrt(26 / 3), 0]], atol=1e-6)
        np.testing.assert_array_equal(read("valid"), [[1, 1, 1], [1, 1, 0]])
        assert [
            float(r.split("\t")[-2]) for r in z.read("spectra.tsv").decode().splitlines()[1:]
        ] == pytest.approx([-1.5, -0.5, -2])
    with pytest.raises(ValueError, match="already exists"):
        module.unmix(**args)


def test_edge_faces_and_partial_block_match_scipy():
    rng = np.random.default_rng(128)
    cube = rng.integers(0, 200, size=(7, 2, 8207), dtype=np.uint16)
    cube[:, 0, :3] = np.array(
        [[40, 30, 90, 0, 25, 64, 116], [31, 126, 74, 71, 48, 29, 5], [20] * 7]
    ).T
    cube[:, 1, -3:] = 20
    cube[6, 1, -1] = 180  # A only
    cube[1, 1, -2] = 180  # B only
    areas = dict(AREAS, sample=[8200, 1, 7, 1])
    summary, raw, planes, _ = module.fit(cube, areas)
    ref = raw[:2] - raw[2]
    ref /= ref.max(axis=1, keepdims=True)
    sample = cube[:, 1, -7:].T - raw[2]
    expected = np.array([nnls(ref.T, v)[0] for v in sample])
    assert (expected[-3:] > 0).tolist() == [[False, False], [False, True], [True, False]]
    assert np.any(np.all(expected > 0, axis=1))
    np.testing.assert_allclose(planes[:2, 1, -7:].T, expected, atol=1e-6, rtol=1e-7)
    np.testing.assert_allclose(summary["mean_peaks"], expected.mean(axis=0), rtol=1e-12)
    assert summary["rms"] == pytest.approx(np.sqrt(np.mean((sample - expected @ ref) ** 2)))


@pytest.mark.parametrize(
    "area", [[0, 0, 0, 1], [-1, 0, 1, 1], [1, 2, 1, 1], [0, False, 1, 1], [1.0, 0, 1, 1], None]
)
def test_refuse_bad_areas(area):
    with pytest.raises(ValueError):
        module.fit(mixture(), dict(AREAS, A=area))


def test_refuse_ambiguous_references_or_missing_signal(tmp_path):
    args = request(tmp_path)
    for roles, reason in [
        ({"B": AREAS["A"]}, "separate"),
        ({"A": [2, 1, 1, 1]}, "ceiling"),
        ({"sample": [2, 1, 1, 1]}, "ceiling"),
        ({"B": [1, 1, 1, 1]}, "clear signal"),
    ]:
        result = module.unmix(**dict(args, areas=dict(AREAS, **roles)))
        assert reason in result["unresolved"]
    cube = mixture()
    cube[:, 0, 1] = [25, 6, 15]
    with pytest.raises(module.Unresolved, match="similar"):
        module.fit(cube, AREAS)
    with pytest.raises(module.Unresolved, match="three"):
        module.fit(cube[:2], AREAS)


def test_source_result_and_destination_reverified_at_publication(tmp_path, monkeypatch):
    params = request(tmp_path)
    key = module.unmix(**params)["result_sha256"]
    study = tmp_path / "test.loci-study"
    study.mkdir()
    out = tmp_path / "maps.zip"
    args = dict(params, destination=str(out), result_sha256=key)
    with pytest.raises(ValueError, match="unknown"):
        dispatch_research("research_lif_unmix", args)
    with pytest.raises(ValueError, match="outside"):
        module.unmix(**dict(args, destination=str(study / "maps.zip")))
    with pytest.raises(ValueError, match="changed"):
        module.unmix(**dict(args, expected_sha256="0" * 64))
    with pytest.raises(ValueError, match="changed"):
        module.unmix(**dict(args, areas=dict(AREAS, sample=[0, 1, 1, 1])))
    original = module._archive

    def drift(*values):
        result = original(*values)
        Path(params["source"]).write_bytes(b"changed")
        return result

    monkeypatch.setattr(module, "_archive", drift)
    with pytest.raises(VendorConversionError, match="changed"):
        module.unmix(**args)
    assert not out.exists() and not list(study.iterdir()) and not list(tmp_path.glob(".loci-*"))


def test_optional_convallaria_pixelwise_fit():
    path = os.environ.get("LOCI_QA_LEICA_EMISSION")
    if not path:
        pytest.skip("Optional public Convallaria LambdaScan, Zenodo 14976703")
    # All 262,144 native pixels independently decoded by Bio-Formats 8.5 and
    # solved with scipy.optimize.nnls. This corner is an arithmetic control.
    result = module.unmix(
        path,
        "27f1282cf02f87e11f8c7d3064066a4517ad4c9c769c796b32e459774f18c62a",
        dict(
            A=[137, 73, 91, 43],
            B=[412, 359, 63, 85],
            background=[0, 0, 1, 1],
            sample=[0, 0, 512, 512],
        ),
    )
    assert result["sample_pixels"] == 512**2 and result["omitted"] == 0
    np.testing.assert_allclose(
        result["mean_peaks"], [37.72564998491, 70.27427150265], atol=1e-9, rtol=0
    )
    assert result["rms"] == pytest.approx(40.0924614368, abs=1e-9)
    assert np.argmax(result["band_rms"]) == 23
