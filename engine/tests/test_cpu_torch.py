"""Synthetic wheel identities, with no native model import, weights or inference."""

import builtins
import importlib.metadata
import sys
from types import SimpleNamespace

import numpy as np
import pytest
from test_instanseg_workbench import synthetic_inference
from test_microsam_workbench import _double

from loci_engine import cpu_torch, instanseg_spec, microsam_workbench
from loci_engine import instanseg_backend as instanseg
from loci_engine import microsam_prompt as ms
from loci_engine import organoid_positions_backend as organoid
from loci_engine import organoid_positions_spec as positions
from loci_engine import puma_backend as puma
from loci_engine import research_tissue_models as tissue
from loci_engine import tissue_model_profiles as profiles

MAC = ("2.13.0", "0.28.0")
WIN = ("2.13.0+cpu", "0.28.0+cpu")


@pytest.fixture
def wheels(monkeypatch, tmp_path):
    packages = {
        "torch": MAC[0],
        "torchvision": MAC[1],
        "numpy": "2.4.6",
        "scipy": "1.18.1",
        "scikit-image": "0.26.0",
        "h5py": "3.16.0",
    }
    monkeypatch.setattr(cpu_torch, "sys", SimpleNamespace(platform="win32"))
    monkeypatch.setattr(profiles, "sys", SimpleNamespace(version_info=(3, 12)))
    monkeypatch.setattr(importlib.metadata, "version", packages.__getitem__)
    monkeypatch.setattr(ms, "_sam_source", lambda: next(iter(ms.SAM_SOURCES)))
    monkeypatch.setattr(organoid, "_supported_platform", lambda: True)
    monkeypatch.setattr(organoid, "managed_model_path", lambda: tmp_path / "absent")
    monkeypatch.setattr(organoid, "verified_model_bytes", lambda _: b"stub")
    monkeypatch.setattr(organoid, "_detect", lambda *_: np.empty((0, 3), dtype=int))
    monkeypatch.setattr(puma, "_checked_serialization_globals", lambda _: [])
    monkeypatch.delenv("TORCH_FORCE_NO_WEIGHTS_ONLY_LOAD", raising=False)
    torch = SimpleNamespace(
        __version__=WIN[0],
        version=SimpleNamespace(git_version=ms.TORCH_GIT, cuda=None),
        __config__=SimpleNamespace(show=lambda: "synthetic"),
        get_num_threads=lambda: 1,
        set_num_threads=lambda _: None,
    )
    monkeypatch.setitem(sys.modules, "torch", torch)
    monkeypatch.setitem(sys.modules, "torchvision", SimpleNamespace(__version__=WIN[1]))
    monkeypatch.setitem(sys.modules, "scipy", SimpleNamespace(__version__="1.18.1"))
    monkeypatch.setitem(sys.modules, "scipy.ndimage", SimpleNamespace(gaussian_filter=None))
    return packages, torch


@pytest.mark.parametrize(("host", "pair"), [("darwin", MAC), ("win32", WIN)])
def test_local_identity_and_offline_readback(monkeypatch, wheels, host, pair):
    packages, torch = wheels
    cpu_torch.sys.platform = host
    assert (packages["torch"], packages["torchvision"]) == cpu_torch.BASE
    torch.__version__, sys.modules["torchvision"].__version__ = pair
    assert ms.runtime_installed() and ms.check_runtime() in ms.SAM_SOURCES
    assert instanseg_spec.runtime_metadata_status()["ready"]
    _, runtime = instanseg._import_and_verify_runtime()
    assert runtime["versions"] == {"torch": pair[0], "torchvision": pair[1], "numpy": "2.4.6"}
    assert profiles.puma_profile()["runtime"]["versions"]["torch"] == MAC[0]
    _, _, puma_runtime = puma._import_runtime()
    assert puma_runtime["versions"]["torch"] == pair[0]
    puma_runtime.update(inter_op_threads=1, python_version="3.12.1")
    assert organoid.model_status()["runtime"] == {
        "installed_version": MAC[0],
        "required_version": MAC[0],
        "ready": True,
    }
    frames = np.arange(2 * 2 * 8 * 9, dtype=np.uint16).reshape(2, 2, 8, 9)
    spacing = positions.MODEL_SPACING_ZYX_UM
    receipt = organoid.predict_positions(frames, spacing).runtime
    assert receipt["torch_version"] == pair[0]
    planes = np.arange(2 * 32 * 32, dtype=np.uint16).reshape(2, 32, 32)
    inst = synthetic_inference(planes, acquisition_pixel_size_um=None, cancel_check=lambda: None)
    inst.receipt["runtime"] = runtime
    raw = planes[0]
    raw.flags.writeable = False
    box = [1.0, 2.0, 18.0, 19.0]
    prompt = _double(raw, box, lambda: None).receipt
    prompt["runtime"].update(torch=pair[0], torchvision=pair[1])
    provenance = dict(
        selection=dict(level=0, t=0, c=0, z=0, x=0, y=0, width=32, height=32),
        box_xyxy=box,
        microsam=prompt,
    )

    cpu_torch.sys.platform = "win32" if host == "darwin" else "darwin"
    original = builtins.__import__

    def guarded(name, *args, **kwargs):
        assert name.split(".", 1)[0] not in {"torch", "torchvision"}
        return original(name, *args, **kwargs)

    monkeypatch.setattr(builtins, "__import__", guarded)
    monkeypatch.setattr(importlib.metadata, "version", lambda _: pytest.fail("queried reader"))
    tissue._runtime_record_valid(puma_runtime)
    positions.validate_runtime_receipt(receipt, frames.shape[1:], frames.dtype, spacing)
    instanseg_spec.validate_receipt_metadata(inst.receipt, shape_cyx=planes.shape)
    microsam_workbench._receipt(provenance, raw.dtype)

    for bad in ("0.28.0+cu126", "0.28.0+cpu.1", MAC[1] if pair == WIN else WIN[1]):
        runtime["versions"]["torchvision"] = prompt["runtime"]["torchvision"] = bad
        with pytest.raises(ValueError, match="runtime"):
            instanseg_spec.validate_receipt_metadata(inst.receipt, shape_cyx=planes.shape)
        with pytest.raises(ValueError, match="runtime"):
            microsam_workbench._receipt(provenance, raw.dtype)
    for bad in ("2.13.0+cu126", "2.13.0+cpu.1", "2.13.1"):
        puma_runtime["versions"]["torch"] = receipt["torch_version"] = bad
        with pytest.raises(ValueError, match="runtime"):
            tissue._runtime_record_valid(puma_runtime)
        with pytest.raises(ValueError, match="identity"):
            positions.validate_runtime_receipt(receipt, frames.shape[1:], frames.dtype, spacing)


@pytest.mark.parametrize("version", ["2.13.0+cpu", "2.13.0+cu126", "2.13.0+cpu.1"])
def test_windows_metadata_rejects_unlocked_packages(wheels, version):
    packages, _ = wheels
    packages["torch"] = version
    assert not ms.runtime_installed()
    assert not instanseg_spec.runtime_metadata_status()["ready"]
    assert profiles.runtime_metadata_status()["mismatched"] == ["torch"]
    assert not organoid.model_status()["runtime"]["ready"]


@pytest.mark.parametrize("drift", ["git", "cuda", "version"])
def test_loaded_build_must_match_cpu_lock(wheels, drift):
    _, torch = wheels
    if drift == "git":
        torch.version.git_version = "0" * 40
    elif drift == "cuda":
        torch.version.cuda = "12.6"
    else:
        torch.__version__ = MAC[0]
    with pytest.raises(ValueError, match="runtime"):
        ms.check_runtime()
    with pytest.raises(ValueError, match="runtime"):
        instanseg._import_and_verify_runtime()
    with pytest.raises(puma.PumaBackendError, match="runtime"):
        puma._import_runtime()
    with pytest.raises(ValueError, match="CPU build"):
        organoid.predict_positions(
            np.arange(16, dtype="u1").reshape(2, 2, 2, 2), positions.MODEL_SPACING_ZYX_UM
        )
