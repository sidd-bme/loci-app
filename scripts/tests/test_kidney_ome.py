"""Check input identity, reproducibility and create-only output of the public fixture."""

import hashlib
import os
import runpy
from pathlib import Path

import pytest

FIXTURE = runpy.run_path(str(Path(__file__).parents[1] / "fixtures" / "kidney_ome.py"))


def test_reject_unverified_source_before_decode(tmp_path):
    source = tmp_path / "input.tif"
    source.write_bytes(b"unverified")
    target = tmp_path / "kidney.ome.tiff"
    with pytest.raises(ValueError, match="original scikit-image"):
        FIXTURE["prepare"](source, target)
    assert not target.exists()


def test_exact_public_stack_no_replace(tmp_path):
    if not (original := os.environ.get("LOCI_QA_KIDNEY_ORIGINAL")):
        pytest.skip("Set LOCI_QA_KIDNEY_ORIGINAL to the original public TIFF")
    source = Path(original)
    target = tmp_path / "Kidney fluorescence.ome.tiff"
    FIXTURE["prepare"](source, target)
    assert hashlib.sha256(target.read_bytes()).hexdigest() == FIXTURE["OME"]
    with pytest.raises(FileExistsError):
        FIXTURE["prepare"](source, target)
    assert hashlib.sha256(source.read_bytes()).hexdigest() == FIXTURE["SOURCE"]
