import hashlib

import numpy as np
import pytest

from loci_engine import zoo_tissue as tissue


def test_exact_tissue_admissions_and_restrictions():
    assert len(tissue.TISSUES) == 8
    assert len({s.sha256 for s in tissue.TISSUES.values()}) == 8
    for key, spec in tissue.TISSUES.items():
        assert key == spec.profile_id
        assert spec.url.endswith(f"/{spec.filename}?version=v0")
        assert spec.outputs in (("wall",), ("nucleus",), ("nucleus", "boundary"))
        assert len(spec.shape) == len(spec.reference_spacing_um)
        assert len(bytes.fromhex(spec.sha256)) == 32
        data = np.arange(np.prod(spec.shape), dtype=np.uint8).reshape(spec.shape)
        raw = data.copy()
        field = tissue._field(spec, data)
        np.testing.assert_array_equal(data, raw)
        assert field.dtype == np.float32
        if spec.standardize:
            assert field.mean() == pytest.approx(0, abs=1e-5)
            assert field.std() == pytest.approx(1, abs=1e-5)
        else:
            np.testing.assert_array_equal(field, data)
        for invalid in (data[1:], data.astype("int32"), np.ma.array(data)):
            with pytest.raises(ValueError, match="finite"):
                tissue.predict(key, b"", invalid)
        with pytest.raises(ValueError, match="checkpoint"):
            tissue.predict(key, b"", data)
        with pytest.raises(InterruptedError):
            tissue.predict(key, b"", data, cancel_check=lambda: True)

    with pytest.raises(ValueError, match="Unknown"):
        tissue.predict("unknown", b"", np.zeros((1, 32, 32)))
    spec = tissue.TISSUES["gonuclear-plant-3d"]
    with pytest.raises(ValueError, match="uint8"):
        tissue._field(spec, np.ones(spec.shape, dtype=np.uint16))


def test_numerical_field_contract():
    spec = tissue.TISSUES["plantseg-ovules-2d"]
    data = np.ones(spec.shape, dtype=np.float32)
    with pytest.raises(ValueError, match="constant"):
        tissue._field(spec, data)
    data[5, 6] = np.inf
    with pytest.raises(ValueError, match="finite"):
        tissue._field(spec, data)
    data[5, 6] = 6
    np.testing.assert_array_equal(
        tissue._field(spec, data), tissue._field(spec, data.astype(">f4"))
    )


def test_bounded_2d_convolution_has_no_internal_edges(monkeypatch):
    torch = pytest.importorskip("torch")
    from loci_engine import plantseg_network

    with torch.random.fork_rng(devices=[]), torch.inference_mode():
        torch.manual_seed(408)
        x = torch.randn(1, 3, 17, 19)
        layer = plantseg_network.BoundedConv2d(3, 4, 3, padding=1, bias=False)
        expected = torch.nn.functional.conv2d(x, layer.weight, padding=1)
        for height in (1, 2, 7, 17):
            monkeypatch.setattr(plantseg_network, "IM2COL_BYTES", 3 * 19 * 9 * 4 * height)
            torch.testing.assert_close(layer(x), expected, rtol=2e-6, atol=1e-6)


def test_other_tissue_checkpoint_rejected_before_execution(monkeypatch):
    from dataclasses import replace

    from loci_engine import instanseg_backend

    model = tissue.TISSUES["plantseg-stem-2d"]
    raw = np.arange(np.prod(model.shape), dtype=np.uint8).reshape(model.shape)
    spec = replace(model, bytes=4, sha256=hashlib.sha256(b"good").hexdigest())
    monkeypatch.setattr(tissue, "TISSUES", {spec.profile_id: spec})
    monkeypatch.setattr(instanseg_backend, "_import_and_verify_runtime", lambda: pytest.fail("ran"))
    with pytest.raises(ValueError, match="differs"):
        tissue.predict(spec.profile_id, b"nope", raw)
