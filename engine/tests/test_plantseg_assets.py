import hashlib
import os
from pathlib import Path

import pytest
from local_links import directory_link, file_link

from loci_engine import plantseg_assets as assets
from loci_engine.research_rpc import dispatch_research


@pytest.fixture
def weights(tmp_path, monkeypatch):
    sample = b"pinned numerical checkpoint"
    monkeypatch.setenv("LOCI_MODEL_HOME", str(tmp_path / "models"))
    monkeypatch.setattr(assets.decoder, "supported", lambda: True)
    monkeypatch.setattr(
        assets.decoder, "status", lambda: {"platform_supported": True, "runtime_ready": True}
    )
    monkeypatch.setattr(assets.metadata, "version", lambda name: assets.CPU_RUNTIME[name])
    monkeypatch.setattr(assets, "WEIGHTS_BYTES", len(sample))
    monkeypatch.setattr(assets, "WEIGHTS_SHA256", hashlib.sha256(sample).hexdigest())
    path = tmp_path / "selected.pytorch"
    path.write_bytes(sample)
    return path


def test_verified_model_is_readable_after_offline_install(weights, monkeypatch):
    status = dispatch_research("research_plantseg_status", {})
    assert status == {
        "model_id": "plantseg-ovules-ds1x",
        "platform_supported": True,
        "runtime_ready": True,
        "model_ready": False,
        "ready": False,
    }
    installed = dispatch_research("research_plantseg_install", {"path": str(weights)})
    assert installed == status | {"model_ready": True, "ready": True}
    assert assets.trusted_checkpoint() == weights.read_bytes()
    monkeypatch.setenv("TORCH_FORCE_NO_WEIGHTS_ONLY_LOAD", "1")
    assert assets.status() == installed | {"runtime_ready": False, "ready": False}


def test_wrong_file_symlink_and_cancellation_preserve_installed_checkpoint(weights):
    original = weights.read_bytes()
    assets.install_checkpoint(weights)
    weights.write_bytes(original[::-1])
    with pytest.raises(ValueError, match="differs"):
        assets.install_checkpoint(weights)
    weights.write_bytes(original)
    link = weights.with_suffix(".link")
    file_link(link, weights)
    with pytest.raises(ValueError):
        assets.install_checkpoint(link)
    link.unlink()
    with pytest.raises(ValueError):
        assets.install_checkpoint(Path("relative.pytorch"))
    folder = assets._default_model_home() / assets._FOLDER
    before = (folder / assets.CHECKPOINT).stat()
    staging = ".loci-*.part" if os.name == "nt" else ".install-*"
    with pytest.raises(InterruptedError):
        assets.install_checkpoint(weights, cancel_check=lambda: any(folder.glob(staging)))
    assert [p.name for p in folder.iterdir()] == [assets.CHECKPOINT]
    assert before.st_ino == (folder / assets.CHECKPOINT).stat().st_ino
    assert assets.trusted_checkpoint() == original
    (folder / assets.CHECKPOINT).write_bytes(original[::-1])
    assert not assets.status()["ready"]
    with pytest.raises(ValueError, match="differs"):
        assets.trusted_checkpoint()


def test_disallows_linked_model_store_and_unexpected_setup_fields(weights, tmp_path):
    folder = assets._default_model_home() / assets._FOLDER
    folder.parent.mkdir()
    target = tmp_path / "other"
    target.mkdir()
    directory_link(folder, target)
    with pytest.raises(ValueError):
        assets.install_checkpoint(weights)
    assert not list(target.iterdir())
    for method, args in (
        ("research_plantseg_status", {"path": str(weights)}),
        ("research_plantseg_install", {"url": "https://example.test"}),
        ("research_plantseg_register", {"path": 1}),
        ("research_plantseg_provision", {"install_id": "a" * 32, "url": "https://example.test"}),
    ):
        with pytest.raises(ValueError):
            dispatch_research(method, args)


@pytest.mark.skipif(os.name != "nt", reason="Uses native NTFS handles")
def test_repair_refuses_linked_destination_and_replaces_damaged_weight(weights):
    assert assets.install_checkpoint(weights)["ready"]
    path = assets._default_model_home() / assets._FOLDER / assets.CHECKPOINT
    path.write_bytes(b"damaged")
    assert not assets.status()["model_ready"]
    link = weights.with_suffix(".copy")
    link.hardlink_to(path)
    with pytest.raises(ValueError):
        assets.install_checkpoint(weights)
    assert path.samefile(link) and link.read_bytes() == b"damaged"
    link.unlink()
    assert assets.install_checkpoint(weights)["ready"]
    assert assets.trusted_checkpoint() == weights.read_bytes()
