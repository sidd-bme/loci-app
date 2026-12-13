"""Native local model setup with small, synthetic CPU-only packages."""

from __future__ import annotations

import base64
import io
import json
import os
import shutil
import subprocess
from pathlib import Path

import numpy as np
import pytest
from PIL import Image, PngImagePlugin
from test_model_packages import _bioimage_package, _native_package, _sha

from loci_engine import model_packages, setup_models
from loci_engine.worker import dispatch, handle_request


def _root(tmp_path: Path) -> dict:
    return {"library_root": str(tmp_path / "library")}


def _bring(tmp_path: Path, source: Path, **notes) -> dict:
    return dispatch("setup_model_import", {**_root(tmp_path), "path": str(source), **notes})[
        "model"
    ]


def _check(tmp_path: Path, digest: str) -> dict:
    return dispatch("setup_model_check", {**_root(tmp_path), "package_sha256": digest})["model"]


def _list(tmp_path: Path) -> list:
    return dispatch("setup_model_list", _root(tmp_path))["models"]


def test_import_preserves_original_and_requires_separate_study_import(tmp_path):
    from loci_engine.research_project import ResearchProject

    root = tmp_path / "library"
    assert not _list(tmp_path)
    assert not root.exists()
    study = ResearchProject.create(tmp_path / "study", "Synthetic model setup")
    source, _ = _native_package(tmp_path / "original")
    before = {f.name: _sha(f) for f in source.iterdir()}
    model = _bring(
        tmp_path, source, description="  CPU reference  ", creator="Lab", rights="Review"
    )
    assert model == {
        "package_sha256": model_packages.inspect_model_package(source).package_sha256,
        "model_sha256": before["model.onnx"],
        "id": "fixture-model",
        "version": "1.2.3",
        "source_format": "loci",
        "status": "compatible",
        "description": "CPU reference",
        "creator": "Lab",
        "rights": "Review",
        "license": "CC0-1.0",
        "thumbnail_data_url": None,
    }
    selected = model["package_sha256"]
    entry = root / selected
    if os.name == "posix":
        assert all(path.stat().st_mode & 0o077 == 0 for path in (root, entry, entry / "package"))
    for folder in (source, entry / "package"):
        assert {f.name: _sha(f) for f in folder.iterdir()} == before
    record = json.loads((entry / "entry.json").read_bytes())["record"]
    assert record["reference"]["runtime"]["session_providers"] == ["CPUExecutionProvider"]
    assert record["reference"]["runtime"]["package_sha256"] == selected
    assert record["reference"]["comparison"]["mismatched_elements"] == 0
    assert str(tmp_path) not in json.dumps(record)
    with pytest.raises(ValueError, match="already"):
        _bring(tmp_path, source, creator="Should not overwrite")
    shutil.rmtree(source)
    assert _list(tmp_path) == [_check(tmp_path, selected)] == [model]
    assert not study.documents("model")
    request = {
        "project": str(study.root),
        "path": str(entry / "package"),
        "working_bytes": 2 * 1024**3,
        "expected_package_sha256": selected,
    }
    with pytest.raises(ValueError, match="selected registry"):
        dispatch("research_import_model", {**request, "expected_package_sha256": "0" * 64})
    adopted = dispatch("research_import_model", request)
    assert adopted["package"]["package_sha256"] == selected
    assert adopted["reference_qualification"]["compatible"] is True
    assert "creator" not in adopted
    assert len(study.documents("model")) == 1


@pytest.mark.parametrize("format", ["PNG", "JPEG"])
def test_bioimage_thumbnail_is_bounded_stripped_and_separate(tmp_path, format):
    source = _bioimage_package(tmp_path / "bioimage")
    thumbnail = tmp_path / "photo"
    image = Image.new("RGB", (512, 256), (20, 60, 100))
    metadata = PngImagePlugin.PngInfo()
    metadata.add_text("Description", str(tmp_path))
    image.save(thumbnail, format=format, pnginfo=metadata, comment=str(tmp_path).encode())
    original_sha = _sha(thumbnail)
    model = _bring(tmp_path, source, thumbnail_path=str(thumbnail))
    assert model["source_format"] == "bioimage.io-0.5"
    assert model["license"] == "MIT"
    assert model["thumbnail_data_url"].startswith("data:image/png;base64,")
    png = base64.b64decode(model["thumbnail_data_url"].split(",")[1], validate=True)
    assert str(tmp_path).encode() not in png
    with Image.open(io.BytesIO(png)) as decoded:
        decoded.load()
        assert (decoded.format, decoded.size) == ("PNG", (160, 80))
        assert not decoded.info
    folder = tmp_path / "library" / model["package_sha256"]
    assert (folder / "thumbnail.png").read_bytes() == png
    assert not (folder / "package" / "thumbnail.png").exists()
    assert _sha(thumbnail) == original_sha
    assert _list(tmp_path) == [model]
    (folder / "thumbnail.png").write_bytes(b"changed")
    damaged = _list(tmp_path)[0]
    assert damaged["status"] == "needs-attention"
    assert damaged["thumbnail_data_url"] is None
    with pytest.raises(ValueError):
        _check(tmp_path, model["package_sha256"])


def test_awaiting_validation_until_current_runtime_passes(tmp_path, monkeypatch):
    source, _ = _native_package(tmp_path / "original")
    real_runtime = model_packages.runtime_status()
    with monkeypatch.context() as missing:
        missing.setattr(model_packages, "runtime_status", lambda: {"ready": False})
        pending = _bring(tmp_path, source)
        digest = pending["package_sha256"]
        assert pending["status"] == "awaiting-validation"
        assert _check(tmp_path, digest) == pending
    assert _list(tmp_path) == [pending]
    validated = _check(tmp_path, digest)
    assert validated["status"] == "compatible"
    assert _list(tmp_path) == [validated]
    real_runtime["versions"]["onnxruntime"] = "new-runtime"
    monkeypatch.setattr(model_packages, "runtime_status", lambda: real_runtime)
    assert _list(tmp_path) == [pending]


@pytest.mark.parametrize("problem", ["custom", "reference", "pickle", "shape", "file", "url"])
def test_unsafe_or_inconsistent_input_never_published(tmp_path, monkeypatch, problem):
    source, reference = _native_package(tmp_path / "original", custom_domain=problem == "custom")
    manifest = source / "loci-model.json"
    data = json.loads(manifest.read_bytes())
    if problem in {"reference", "pickle", "shape"}:
        output = source / "reference-output.npy"
        if problem == "reference":
            np.save(output, 1 - reference)
        else:
            monkeypatch.setattr(model_packages, "runtime_status", lambda: {"ready": False})
            np.save(
                output,
                np.array([None], dtype=object) if problem == "pickle" else reference[:, :, :2],
            )
        data["reference"]["output"]["sha256"] = _sha(output)
    if problem == "url":
        data["model"]["source"] = "https://example.invalid/model.onnx"
    if problem == "file":
        (source / "unsafe.py").write_text("raise AssertionError")
    manifest.write_text(json.dumps(data))
    with pytest.raises(ValueError) as error:
        _bring(tmp_path, source)
    assert str(tmp_path) not in str(error.value)
    assert not list((tmp_path / "library").glob("*"))


def test_tamper_never_authorizes_and_other_entries_survive(tmp_path):
    source, _ = _native_package(tmp_path / "original")
    changed = _bring(tmp_path, source)
    (source / "readme.md").write_text("Second content identity, same model ID and version.")
    good = _bring(tmp_path, source)
    digest = changed["package_sha256"]
    assert digest != good["package_sha256"]
    path = tmp_path / "library" / digest / "package" / "model.onnx"
    original = path.read_bytes()
    path.chmod(0o600)
    path.write_bytes(original[::-1])
    with pytest.raises(ValueError):
        _check(tmp_path, digest)
    damaged, intact = sorted(_list(tmp_path), key=lambda m: m["package_sha256"] != digest)
    assert damaged["status"] == "needs-attention"
    assert damaged["id"] is None and damaged["model_sha256"] is None
    assert intact == good
    path.write_bytes(original)
    record = path.parent.parent / "entry.json"
    metadata = json.loads(record.read_bytes())
    metadata["record"]["notes"]["creator"] = "Another user"
    record.write_text(json.dumps(metadata))
    assert "Another user" not in json.dumps(_list(tmp_path))
    with pytest.raises(ValueError):
        _check(tmp_path, digest)


@pytest.mark.skipif(os.name != "posix", reason="POSIX symlink and directory permission checks")
def test_refuse_symlink_ancestors_files_and_unsafe_library(tmp_path):
    base = tmp_path / "base"
    base.mkdir()
    source, _ = _native_package(base / "original")
    alias = tmp_path / "alias"
    alias.symlink_to(base, target_is_directory=True)
    with pytest.raises(ValueError, match="without links"):
        _bring(tmp_path, alias / source.name)
    with pytest.raises(ValueError, match="without links"):
        _bring(alias, source)
    assert not (base / "library").exists()
    outside = tmp_path / "outside"
    outside.write_text("private")
    (source / "readme.md").symlink_to(outside)
    with pytest.raises(ValueError, match="without links"):
        _bring(tmp_path, source)
    (source / "readme.md").unlink()
    library = tmp_path / "library"
    library.chmod(0o755)
    with pytest.raises(ValueError, match="permissions"):
        _bring(tmp_path, source)
    library.chmod(0o700)
    model = _bring(tmp_path, source)
    location = library / model["package_sha256"]
    (location / "entry.json").unlink()
    (location / "entry.json").symlink_to(outside)
    with pytest.raises(ValueError, match="without links"):
        _check(tmp_path, model["package_sha256"])
    assert _list(tmp_path)[0]["status"] == "needs-attention"
    assert outside.read_text() == "private"


def test_errors_notes_and_supplier_fields_do_not_disclose_paths(tmp_path, capsys):
    source, _ = _native_package(tmp_path / "original")
    for options in (
        {"creator": "a" * 161},
        {"description": "from " + str(tmp_path)},
        {"rights": "x\x00y"},
        {"thumbnail_path": str(tmp_path / "missing.png")},
        {"path": str(tmp_path / "missing")},
        {"project": str(tmp_path)},
    ):
        request = {
            "id": "test",
            "method": "setup_model_import",
            "params": {**_root(tmp_path), "path": str(source), **options},
        }
        response = handle_request(request)
        assert "error" in response
        assert str(tmp_path) not in json.dumps(response)
        assert str(tmp_path) not in capsys.readouterr().err
    manifest = source / "loci-model.json"
    data = json.loads(manifest.read_bytes())
    data["rights"]["license"] = str(tmp_path)
    manifest.write_text(json.dumps(data))
    model = _bring(tmp_path, source)
    assert str(tmp_path) not in json.dumps(model)
    with pytest.raises(ValueError):
        _check(tmp_path, "../secret")
    with pytest.raises(ValueError):
        dispatch("setup_model_list", {**_root(tmp_path), "path": str(source)})


def test_oversized_thumbnail_and_library_fail_closed(tmp_path):
    source, _ = _native_package(tmp_path / "original")
    thumbnail = tmp_path / "huge.png"
    Image.new("1", (2001, 2000)).save(thumbnail)
    with pytest.raises(ValueError, match="megapixels"):
        _bring(tmp_path, source, thumbnail_path=str(thumbnail))
    with thumbnail.open("rb+") as stream:
        stream.truncate(5 * 1024**2 + 1)
    with pytest.raises(ValueError, match="5 MiB"):
        _bring(tmp_path, source, thumbnail_path=str(thumbnail))
    root = tmp_path / "library"
    for i in range(128):
        (root / f"{i:064x}").mkdir()
    with pytest.raises(ValueError, match="128-model"):
        _bring(tmp_path, source)
    (root / ("f" * 64)).mkdir()
    with pytest.raises(ValueError, match="128-model"):
        _list(tmp_path)


def test_child_timeout_suppresses_stale_pass_and_cleans_staging(tmp_path, monkeypatch):
    source, _ = _native_package(tmp_path / "original")
    digest = _bring(tmp_path, source)["package_sha256"]
    (source / "readme.md").write_text("independent content")
    calls = []

    def timeout(command, **options):
        calls.append((command, options))
        raise subprocess.TimeoutExpired(str(tmp_path), 120)

    monkeypatch.setattr(setup_models.subprocess, "run", timeout)
    with pytest.raises(ValueError, match="bounded"):
        _check(tmp_path, digest)
    assert _list(tmp_path)[0]["status"] == "needs-attention"
    with pytest.raises(ValueError, match="bounded"):
        _bring(tmp_path, source)
    assert [p.name for p in (tmp_path / "library").iterdir()] == [digest]
    assert len(calls) == 2
    for command, options in calls:
        assert command[1:] == ["-I", "-B", "-m", "loci_engine.worker"]
        assert options["timeout"] == 120
        assert str(tmp_path) not in str(command)
