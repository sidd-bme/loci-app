"""Synthetic stacks only. The native public field is checked by the opt-in journey."""

import hashlib
import importlib.util
import io
import json
import zipfile
from pathlib import Path

import numpy as np
import pytest
import tifffile

PATH = Path(__file__).resolve().parents[1] / "qa/bbbc034_native_field.py"


def sha(value):
    return hashlib.sha256(value).hexdigest()


def test_public_field_replay_and_refusals(tmp_path):
    spec = importlib.util.spec_from_file_location("bbbc034", PATH)
    script = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(script)
    stack = np.arange(3 * 4 * 9 * 13, dtype="<u2").reshape(3, 4, 9, 13)
    field = stack[:, 2].copy()
    source = tmp_path / "registered.zip"
    channels = []
    with zipfile.ZipFile(source, "x") as archive:
        for i, data in enumerate(stack):
            buf = io.BytesIO()
            tifffile.imwrite(buf, data, photometric="minisblack")
            name = f"stack{i}.tif"
            archive.writestr("images/" + name, buf.getvalue())
            channels.append(
                {
                    "sourceFile": name,
                    "sha256": sha(buf.getvalue()),
                    "marker": str(i),
                    "planeSha256": sha(data[2]),
                }
            )
    script.CREDIT = tmp_path / "credit.json"
    credit = dict(
        sourceChannels=channels,
        archiveSha256=sha(source.read_bytes()),
        zeroBasedZ=2,
        rawData=dict(
            nativeArrayShape=list(field.shape), nativeArraySha256=sha(field), sourceOmeTiffBytes=10
        ),
        attribution="generated",
        licenseUrl="synthetic",
        dataset="synthetic",
    )
    script.CREDIT.write_text(json.dumps(credit))
    script.ARCHIVE_BYTES = source.stat().st_size
    script.FIELD_SHA = sha(script._canonical(field, credit))
    out = tmp_path / "field β.ome.tif"
    assert script.prepare(source, out)["field_sha256"] == script.FIELD_SHA
    np.testing.assert_array_equal(tifffile.imread(out), field)
    with pytest.raises(FileExistsError):
        script.prepare(source, out)
    assert sha(out.read_bytes()) == script.FIELD_SHA
    bad = tmp_path / "invalid.ome.tif"
    for key in ("planeSha256", "sha256"):
        broken = json.loads(json.dumps(credit))
        broken["sourceChannels"][0][key] = "0" * 64
        script.CREDIT.write_text(json.dumps(broken))
        with pytest.raises(ValueError):
            script.prepare(source, bad)
        assert not bad.exists()
    script.CREDIT.write_text(json.dumps(dict(credit, archiveSha256="0" * 64)))
    with pytest.raises(ValueError, match="ZIP"):
        script.prepare(source, bad)
    assert not bad.exists()
