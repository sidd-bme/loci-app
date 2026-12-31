"""Offline checks for the public five-plane microscopy QA fixture."""

import csv
import hashlib
import importlib.util
import io
import json
import os
from pathlib import Path
from unittest.mock import MagicMock

import numpy as np
import pytest
import tifffile
from local_links import directory_link

from loci_engine.native_image import (
    NativeSelection,
    PhysicalCalibration,
    inspect_native,
    read_native_region,
)

SCRIPT = Path(__file__).resolve().parents[2] / "scripts/qa/zoo_painting_fields.py"
SPEC = importlib.util.spec_from_file_location("zoo_painting_fields", SCRIPT)
qa = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(qa)


def test_offline_default_and_failed_download_do_not_publish(tmp_path, monkeypatch):
    monkeypatch.setattr(qa, "ROOT", tmp_path)
    monkeypatch.setattr(qa, "fetch", lambda name: pytest.fail("Unexpected download"))
    with pytest.raises(ValueError, match="No cached source"):
        qa.originals(False)
    monkeypatch.setattr(qa, "fetch", lambda name: bytes(qa.SOURCES[name][0]))
    with pytest.raises(ValueError, match="Source mismatch"):
        qa.originals(True)
    assert not list(tmp_path.iterdir())


@pytest.mark.parametrize("status", [200, 206])
def test_refuse_full_or_wrong_index_range_before_reading(monkeypatch, status):
    opener = MagicMock()
    response = opener.open.return_value.__enter__.return_value
    response.status = status
    response.headers = {"Content-Range": "bytes 1-1572864/47631311"}
    monkeypatch.setattr(qa, "build_opener", lambda handler: opener)
    with pytest.raises(ValueError, match="Unexpected instrument index range"):
        qa.fetch(qa.INDEX)
    request = opener.open.call_args.args[0]
    assert request.get_header("Range") == "bytes=0-1572863"
    response.read.assert_not_called()


def test_refuse_drift_and_symlink_without_overwriting(tmp_path):
    output = tmp_path / "field"
    files = {"data": b"original"}
    qa.publish(output, files)
    qa.publish(output, files)
    with pytest.raises(ValueError, match="Existing file differs"):
        qa.publish(output, {"data": b"edited"})
    assert (output / "data").read_bytes() == b"original"
    link = tmp_path / "link"
    directory_link(link, output)
    with pytest.raises(ValueError, match="Unsafe directory"):
        qa.publish(link, files)


def test_preserve_original_xy_and_refuse_invalid_or_reordered_rows(monkeypatch):
    monkeypatch.setattr(qa, "COUNT", 2)
    csv_data = (
        b"ImageNumber,ObjectNumber,AreaShape_Center_X,AreaShape_Center_Y,"
        b"Location_Center_X,Location_Center_Y\n"
        b"10,1,0.0050,501.125,0.0050,501.125\n"
        b"10,2,1078.2,6,1078.2,6\n"
    )
    assert qa.coordinates(csv_data) == (
        b"Nuclei_Location_Center_X,Nuclei_Location_Center_Y\n0.0050,501.125\n1078.2,6\n"
    )
    for invalid in (b"nan", b"inf", b"-0.1", b"1080"):
        with pytest.raises(ValueError, match="Centroid"):
            qa.coordinates(csv_data.replace(b"1078.2", invalid))
    with pytest.raises(ValueError, match="Centroid"):
        qa.coordinates(csv_data.replace(b"1078.2", b"1077.2", 1))
    with pytest.raises(ValueError, match="Object identity"):
        qa.coordinates(csv_data.replace(b"10,2,", b"10,1,"))


def check_native(path, planes):
    meta = inspect_native(path)
    assert meta.format == "OME-TIFF" and meta.source_axes == "CYX"
    assert meta.channel_names == ("DNA", "RNA", "ER", "AGP", "Mito")
    assert meta.channel_dtypes == ("uint16",) * 5
    assert meta.physical_calibration == PhysicalCalibration("YX", (0.5979760809567617,) * 2, "µm")
    for index, plane in enumerate(planes):
        height, width = plane.shape
        selection = NativeSelection(
            x=0, y=0, width=width, height=height, c=index, expected_sha256=meta.sha256
        )
        region = read_native_region(path, selection)
        np.testing.assert_array_equal(region.pixels, plane, strict=True)


def test_native_non_square_uint16_roundtrip(tmp_path):
    values = np.arange(5 * 13 * 21, dtype=np.uint16).reshape(5, 13, 21)
    values[-1, 2, 17] = 65535
    path = tmp_path / qa.OME
    path.write_bytes(qa.encode_ome(values))
    assert path.read_bytes() == qa.encode_ome(values)
    check_native(path, values)


@pytest.mark.skipif(os.environ.get("LOCI_PAINTING_FIELD_QA") != "1", reason="Opt-in public data")
def test_cached_control_all_native_samples_and_centroids(tmp_path):
    files = qa.originals(download=False)
    outputs = qa.prepare(files)
    qa.publish(tmp_path / "field", outputs)
    # Explicit independent order from the source field's CellProfiler image record.
    image = next(csv.DictReader(io.StringIO(files["Image.csv"].decode())))
    names = [image[f"FileName_Orig{channel}"] for channel in ("DNA", "RNA", "ER", "AGP", "Mito")]
    assert names == [f"r01c02f01p01-ch{n}sk1fk1fl1.tiff" for n in (5, 3, 4, 2, 1)]
    planes = [tifffile.imread(io.BytesIO(files[name])) for name in names]
    check_native(tmp_path / "field" / qa.OME, planes)
    manifest = json.loads(outputs["manifest.json"])
    expected = "d705ab667b0608019c70cc972cc1ec67b0107f9dcb5716ff0467cfd9e8820bde"
    assert manifest["image"]["pixelSha256LittleEndianCYX"] == expected
    assert hashlib.sha256(np.stack(planes).astype("<u2").tobytes()).hexdigest() == expected
    original = csv.DictReader(io.StringIO(files["Nuclei.csv"].decode()))
    output = list(csv.reader(io.StringIO(outputs[qa.POSITIONS].decode())))
    assert len(output) == 46
    assert output[1:] == [[r["Location_Center_X"], r["Location_Center_Y"]] for r in original]
    assert sum(any(float(v) < 64 or float(v) > 1016 for v in xy) for xy in output[1:]) == 8
    with pytest.raises(ValueError, match="Channel assignment"):
        qa.read_field({**files, names[3]: files[names[4]]})
    key = "cpjump1_metadata.csv"
    with pytest.raises(ValueError, match="Control assignment"):
        qa.control_metadata(
            {**files, key: files[key].replace(b",control,negcon,", b",trt,negcon,")}
        )
