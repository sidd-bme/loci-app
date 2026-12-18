"""Offline PUMA input preparation with synthetic opaque bytes only."""

import hashlib
import importlib.util
import runpy
import zlib
from pathlib import Path

import pytest

QA = Path(__file__).resolve().parents[1] / "qa"
spec = importlib.util.spec_from_file_location(
    "windows_puma_reference", QA / "windows_puma_reference.py"
)
qa = importlib.util.module_from_spec(spec)
spec.loader.exec_module(qa)


def pin(data):
    return len(data), hashlib.sha256(data).hexdigest()


def test_pins_match_source_journey():
    oracle = runpy.run_path(str(QA / "tissue_model_journey.py"))
    assert qa.SOURCE[1] == oracle["SOURCE_SHA"]
    assert qa.MEMBER[0] == 335_072_549 - 331_867_535 + 1
    assert {Path(name).stem for name, _, _ in qa.REFERENCES.values()} == {
        "receipt",
        *oracle["REFERENCE_ARRAYS"],
    }


@pytest.fixture
def inputs(tmp_path, monkeypatch):
    root = tmp_path.resolve()
    member = root / "member"
    source = b"synthetic"
    compressed = zlib.compress(source, wbits=-15)
    member.write_bytes(compressed)
    monkeypatch.setattr(qa, "MEMBER", pin(compressed))
    monkeypatch.setattr(qa, "SOURCE", pin(source))
    for key, (name, _, _) in qa.REFERENCES.items():
        data = key.encode()
        (root / name).write_bytes(data)
        monkeypatch.setitem(qa.REFERENCES, key, (name, *pin(data)))
    return member, root, root / "TRAINING004.tif"


def test_exact_paths_and_no_overwrite(inputs):
    _, root, output = inputs
    assert qa.prepare(*inputs) == {
        "LOCI_QA_TISSUE_SOURCE": str(output),
        "LOCI_QA_TISSUE_REFERENCE_RECEIPT": str(root / "receipt.json"),
        "LOCI_QA_TISSUE_REFERENCE_CLASSES": str(root / "class_labels.npy"),
        "LOCI_QA_TISSUE_REFERENCE_PROBABILITIES": str(root / "probabilities.npy"),
    }
    assert output.read_bytes() == b"synthetic"
    with pytest.raises(FileExistsError):
        qa.prepare(*inputs)


def test_keep_data_out_of_source(inputs, monkeypatch):
    _, root, output = inputs
    monkeypatch.setattr(
        qa, "__file__", str(root / "scripts/qa/windows_puma_reference.py")
    )
    with pytest.raises(ValueError, match="outside source"):
        qa.prepare(*inputs)
    assert not output.exists()


@pytest.mark.parametrize(
    "name", ["receipt.json", "class_labels.npy", "probabilities.npy", "member"]
)
def test_drift_stops_before_publication(inputs, name):
    _, root, output = inputs
    path = root / name
    path.write_bytes(bytes(path.stat().st_size))
    with pytest.raises(ValueError, match="SHA-256"):
        qa.prepare(*inputs)
    assert not output.exists()


@pytest.mark.parametrize("payload", [b"wrongdata", b"x" * 10000])
def test_decoded_hash_and_size_are_independently_bounded(inputs, monkeypatch, payload):
    member, _, output = inputs
    compressed = zlib.compress(payload, wbits=-15)
    member.write_bytes(compressed)
    monkeypatch.setattr(qa, "MEMBER", pin(compressed))
    with pytest.raises(ValueError, match="TRAINING004"):
        qa.prepare(*inputs)
    assert not output.exists()
