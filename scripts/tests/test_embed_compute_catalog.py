"""Check all shipped worker catalogs against the offline bundle verifier."""

import ast
import hashlib
import json
import zipfile
from types import SimpleNamespace

import pytest

from scripts import embed_compute_catalog as catalog

bundle = catalog.bundle


def test_frozen_index_contains_only_matched_engine_and_pinned_sources(
    tmp_path, monkeypatch
):
    from loci_engine import compute_download

    wheel = tmp_path / bundle.ENGINE_WHEEL
    info = f"loci_engine-{bundle.ENGINE_VERSION}.dist-info/"
    with zipfile.ZipFile(wheel, "w") as archive:
        archive.writestr("loci_engine/__init__.py", "")
        archive.writestr(
            "loci_engine/worker.py", "raise RuntimeError('must never import')"
        )
        archive.writestr(
            info + "METADATA", f"Name: loci-engine\nVersion: {bundle.ENGINE_VERSION}\n"
        )
        archive.writestr(info + "WHEEL", "Tag: py3-none-any\n")
        archive.writestr(info + "RECORD", "")
    destination = tmp_path / "_loci_compute_catalog.py"
    catalog.pack(wheel, destination)
    module = ast.parse(destination.read_text())
    assert len(module.body) == 3 and all(isinstance(t, ast.Assign) for t in module.body)
    inputs = SimpleNamespace(
        **{t.targets[0].id: ast.literal_eval(t.value) for t in module.body}
    )
    assert wheel.read_bytes() == inputs.ENGINE
    assert hashlib.sha256(inputs.ENGINE).hexdigest() == inputs.ENGINE_SHA256
    assert (
        len(inputs.INDEX) <= compute_download._LIMIT
        and str(tmp_path) not in inputs.INDEX
    )
    expected = {(py, libc, "core") for py, libc in bundle.DEPENDENCY_PINS}
    expected.update(("3.13", "2.34", mode) for mode in ("cpu", "cu126"))
    assert set(json.loads(inputs.INDEX)) == {"-".join(key) for key in expected}
    digests = set()
    for py, libc, mode in expected:
        request = {"python": py, "glibc": libc, "profile": mode}
        selection = compute_download._select(inputs, request)
        assert selection.sha256 not in digests
        digests.add(selection.sha256)
        assert len(selection.urls) == len(selection.records) - 2
        assert selection.records[-1]["name"] == "manifest.json"
        manifest = bundle._manifest(selection.data, selection.sha256)
        assert (
            manifest.get("training", "core") == mode and b"https:" not in selection.data
        )
    with pytest.raises(ValueError, match="new catalog"):
        catalog.pack(wheel, destination)
    monkeypatch.setitem(bundle.TRAINING_PINS, "cu126", "0" * 64)
    bad = tmp_path / "changed.py"
    with pytest.raises(ValueError, match="Unreviewed"):
        catalog.pack(wheel, bad)
    assert not bad.exists()
