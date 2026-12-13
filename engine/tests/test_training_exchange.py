"""An import into an unrelated study must bind the exact approved model."""

from __future__ import annotations

import json

import numpy as np
import pytest
from test_training_package import _config, _require_onnx, _write_weights_fixture

from loci_engine import research_rpc as rpc
from loci_engine.research_project import ResearchProject
from loci_engine.training_models import create_predictor
from loci_engine.training_package import write_package
from loci_engine.training_runs import verified_model


@pytest.fixture
def exchange(tmp_path, monkeypatch):
    _require_onnx()
    monkeypatch.setattr(rpc, "_ACTIVE", None)
    project = ResearchProject.create(tmp_path / "target.loci-study", "Target")
    path = tmp_path / "test.locicells"
    original = tmp_path / "original.safetensors"
    _, card = _write_weights_fixture(original, _config())
    sha = write_package(path, original, card)
    grant = {"project": str(project.root), "path": str(path)}
    try:
        yield project, grant, sha, card
    finally:
        if rpc._ACTIVE is not None:
            rpc._ACTIVE.close()


def test_native_inspect_confirm_cold_reopen_and_restrict(exchange, tmp_path):
    project, grant, sha, card = exchange
    call = rpc.dispatch_research
    info = call("research_training_inspect", grant)
    assert info["card"] == card and info["sha256"] == sha
    assert str(tmp_path) not in json.dumps(info)
    request = {**grant, "sha256": sha, "rights": card["rights"], "confirm": True}
    for change in (
        {"sha256": "1" * 64},
        {"confirm": 1},
        {"rights": {**card["rights"], "remote_training": True}},
    ):
        with pytest.raises(ValueError):
            call("research_training_import", {**request, **change})
    assert not (project.root / "training-v1").exists()
    result = call("research_training_import", request)["model"]
    assert result["origin"] == "import" and result["package_sha256"] == sha
    assert str(tmp_path) not in json.dumps(result)
    new = ResearchProject(project.root)
    model, weights, _ = verified_model(new, result["id"])
    assert model == result
    raw = np.arange(103 * 87, dtype=np.uint16).reshape(103, 87)
    labels = create_predictor(card["config"], weights)(raw)
    assert labels.shape == raw.shape and labels.dtype == np.uint32
    dest = tmp_path / "roundtrip.locicells"
    export = {
        **grant,
        "path": str(dest),
        "model_id": result["id"],
        "weights_sha256": card["weights_sha256"],
        "confirm": True,
    }
    assert call("research_training_export", export)["sha256"] == sha
    with pytest.raises(ValueError):
        call("research_training_export", {**export, "path": str(project.root / "bad.locicells")})
    restricted = call(
        "research_training_import",
        {**request, "rights": {**card["rights"], "export_weights": False}},
    )
    with pytest.raises(ValueError, match="export"):
        call(
            "research_training_export",
            {
                **export,
                "path": str(tmp_path / "bad.locicells"),
                "model_id": restricted["model"]["id"],
            },
        )
    assert not (tmp_path / "bad.locicells").exists()


def test_refuse_fake_path_and_failed_publication_discards_exclusively_its_own_slot(
    exchange, monkeypatch
):
    project, grant, sha, card = exchange
    call = rpc.dispatch_research
    with pytest.raises(ValueError):
        call("research_training_inspect", {**grant, "path": "/tmp/model.pkl"})
    with pytest.raises(ValueError):
        call(
            "research_execute",
            {"project": grant["project"], "operation": "training_package_import", "request": grant},
        )

    def fail(*args, **kwargs):
        raise RuntimeError("no commit")

    monkeypatch.setattr(ResearchProject, "put_document", fail)
    with pytest.raises(RuntimeError, match="no commit"):
        call(
            "research_training_import",
            {**grant, "sha256": sha, "rights": card["rights"], "confirm": True},
        )
    assert not list((project.root / "training-v1").iterdir())
