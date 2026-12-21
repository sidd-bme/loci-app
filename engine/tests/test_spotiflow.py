import hashlib
import json
import os
from pathlib import Path

import numpy as np
import pytest
import tifffile
from local_links import directory_link

from loci_engine import spotiflow
from loci_engine.research_interchange import export_project, import_project
from loci_engine.research_jobs import run_job, submit_job
from loci_engine.research_labels_import import ALIGNMENT, create_import_grant
from loci_engine.research_project import ResearchProject, canonical_json
from loci_engine.workbench import Workbench


@pytest.fixture
def scene(tmp_path):
    image = np.arange(64, dtype=np.uint16).reshape(8, 8)
    path = tmp_path / "raw.tif"
    tifffile.imwrite(path, image)
    project = ResearchProject.create(tmp_path / "study", "Spotiflow test")
    w = Workbench(project)
    source = w.import_native(str(path))
    binding = dict(
        source_id=source["id"],
        source_sha256=source["sha256"],
        series=0,
        t=0,
        c=0,
        z=0,
        width=8,
        height=8,
    )
    file = tmp_path / "results.csv"
    file.write_bytes(
        b"y,x,intensity,probability\r\n0.5,2.5,0,0\r\n1,3.01,,0.8\r\n-0.5,0,3,\r\n7.4999,7.4999,42,1\r\n"
    )
    yield w, binding, path, file
    w.close()


def labels(w, b, tmp_path, *, channel=0):
    mask = np.zeros((8, 8), np.uint32)
    mask[1, 3] = 65537
    mask[0, 0] = 9
    mask[3, 5] = 123
    path = tmp_path / "independent-areas.tif"
    tifffile.imwrite(path, mask)
    grant = create_import_grant(
        w, str(path), b["source_id"], b["source_sha256"], dict(t=0, c=channel, z=0, level=0)
    )
    request = dict(
        source_id=b["source_id"],
        source_sha256=b["source_sha256"],
        grant_id=grant["grant_id"],
        alignment=ALIGNMENT,
    )
    job = submit_job(w, request, "authored-independent-mask", "labels_import")
    return run_job(w, job["id"])["result"]


def test_spotiflow_registration_cold_reopen_and_portable(scene, tmp_path):
    w, b, path, file = scene
    table = spotiflow.import_points(w, b, file, "fluo_live")
    assert table["file_sha256"] == hashlib.sha256(file.read_bytes()).hexdigest()
    assert table["point_count"] == 4
    assert spotiflow.import_points(w, b, file, "fluo_live") == table
    assert spotiflow.list_tables(w, b) == {"tables": [table]}
    assert not any(str(tmp_path) in str(x) for x in table.values())
    rows = spotiflow.points(w, b, table["id"], 0, 4)["rows"]
    assert [(r["pixel_y"], r["pixel_x"], r["raw_value"]) for r in rows] == [
        (1, 3, 11),
        (1, 3, 11),
        (0, 0, 0),
        (7, 7, 63),
    ]
    assert [r["upstream_intensity"] for r in rows] == [0, None, 3, 42]
    assert [r["detector_probability"] for r in rows] == [0, 0.8, None, 1]
    assert rows[1]["x_text"] == "3.01"
    assert spotiflow.points(w, b, table["id"], 1, 1)["rows"] == rows[1:2]
    assert not spotiflow.points(w, b, table["id"], 4, 10)["rows"]
    reopened = Workbench(ResearchProject(w.project.root))
    try:
        file.unlink()
        assert spotiflow.points(reopened, b, table["id"], 0, 40)["rows"] == rows
    finally:
        reopened.close()
    archive = tmp_path / "export.zip"
    export_project(w.project, archive)
    restored = import_project(archive, tmp_path / "restored")
    restored.relink(b["source_id"], path)
    new = Workbench(restored)
    try:
        assert spotiflow.points(new, b, table["id"], 0, 40)["rows"] == rows
    finally:
        new.close()
    path.write_bytes(path.read_bytes() + b"x")
    with pytest.raises(ValueError, match="changed"):
        spotiflow.points(w, b, table["id"], 0, 5)


@pytest.mark.parametrize("newline", ["\n", "\r", "\r\n"])
def test_warm_page_preserves_quoted_rows_and_only_parses_its_span(scene, monkeypatch, newline):
    w, b, _, file = scene
    header = "y,x,probability,intensity"
    record = '"2.499999999999999999","3.500",,"0"'
    file.write_bytes(newline.join((header, "0,1,1,3", record, '"7.499",0,"0","4.3"')).encode())
    table = spotiflow.import_points(w, b, file, "quoted")
    assert spotiflow.list_tables(w, b) == {"tables": [table]}
    parsed = []
    rows = spotiflow._rows

    def track_rows(data, **kwargs):
        parsed.append((kwargs.get("first_id", 1), data["csv"]))
        return rows(data, **kwargs)

    monkeypatch.setattr(spotiflow, "_rows", track_rows)
    page = spotiflow.points(w, b, table["id"], 1, 1)
    assert page["rows"] == [
        {
            "point_id": 2,
            "y": 2.5,
            "x": 3.5,
            "y_text": "2.499999999999999999",
            "x_text": "3.500",
            "pixel_y": 2,
            "pixel_x": 4,
            "upstream_intensity": 0,
            "detector_probability": None,
            "raw_value": 20,
        }
    ]
    assert parsed == [(2, newline.join((header, record, "")))]
    page["table"]["model"] = "locally edited"
    assert spotiflow.list_tables(w, b) == {"tables": [table]}
    assert spotiflow.points(w, b, table["id"], 2, 10)["rows"][0]["point_id"] == 3
    assert spotiflow.points(w, b, table["id"], 100, 10)["rows"] == []

    w.close()
    parsed.clear()
    assert spotiflow.list_tables(w, b) == {"tables": [table]}
    assert parsed == [(1, file.read_bytes().decode())]


def test_warm_index_rejects_rehashed_out_of_page_tampering(scene):
    w, b, _, file = scene
    table = spotiflow.import_points(w, b, file, "declared")
    assert spotiflow.points(w, b, table["id"], 0, 1)["rows"][0]["point_id"] == 1
    with w.project.connection() as db:
        record = db.execute(
            "SELECT record FROM documents WHERE kind=? AND id=?", (spotiflow.KIND, table["id"])
        ).fetchone()[0]
        envelope = json.loads(record)
        data = envelope["data"]
        data["csv"] = data["csv"].replace("7.4999,7.4999", "6.4999,7.4999")
        data["file_sha256"] = hashlib.sha256(data["csv"].encode()).hexdigest()
        changed = canonical_json(envelope)
        assert len(changed) == len(record)
        db.execute(
            "UPDATE documents SET record=? WHERE kind=? AND id=?",
            (changed, spotiflow.KIND, table["id"]),
        )
    with pytest.raises(ValueError, match="identity"):
        spotiflow.points(w, b, table["id"], 0, 1)
    with pytest.raises(ValueError, match="identity"):
        spotiflow.list_tables(w, b)


def test_warm_index_rejects_same_size_source_and_mask_changes(dual):
    w, b, table, result = dual
    args = (w, b, table["id"], result["id"], result["revision_hash"], 0, 1)
    assert spotiflow.counts(*args)["rows"] == [{"object_id": 9, "spot_count": 1}]

    def replace_last_byte(path):
        saved_stat = path.stat()
        raw = path.read_bytes()
        path.write_bytes(raw[:-1] + bytes([raw[-1] ^ 1]))
        os.utime(path, ns=(saved_stat.st_atime_ns, saved_stat.st_mtime_ns))

    source = Path(w.project.source(b["source_id"])["private_path"])
    label = w.project._array_artifact_path(result["arrays"]["labels"])
    replace_last_byte(label)
    with pytest.raises(ValueError, match="artifact hash/size verification failed"):
        spotiflow.counts(*args)
    replace_last_byte(source)
    with pytest.raises(ValueError, match="changed"):
        spotiflow.points(w, b, table["id"], 0, 1)


def test_warm_counts_rechecks_review_and_cancellation(dual, monkeypatch):
    w, b, table, result = dual
    args = (w, b, table["id"], result["id"], result["revision_hash"], 0, 1)
    assert spotiflow.counts(*args)["rows"] == [{"object_id": 9, "spot_count": 1}]
    load_array = w.project.load_array

    def exclude_on_read(artifact):
        array = load_array(artifact)
        w.project.review(result["id"], result["revision_hash"], "excluded")
        return array

    def cancelled():
        raise PermissionError("cancelled")

    with pytest.raises(PermissionError, match="cancelled"):
        spotiflow.counts(*args, check=cancelled)
    monkeypatch.setattr(w.project, "load_array", exclude_on_read)
    with pytest.raises(ValueError, match="review changed while counting"):
        spotiflow.counts(*args)


def test_reviewed_counts_sparse_ids_background_zero_and_stale_review(scene, tmp_path):
    w, b, path, file = scene
    table = spotiflow.import_points(w, b, file, "declared")
    result = labels(w, b, tmp_path)
    args = (w, b, table["id"], result["id"], result["revision_hash"])
    with pytest.raises(ValueError, match="Review"):
        spotiflow.counts(*args, 0, 100)
    w.project.review(result["id"], result["revision_hash"], "reviewed")
    measured = spotiflow.counts(*args, 0, 100)
    assert measured["rows"] == [
        dict(object_id=9, spot_count=1),
        dict(object_id=123, spot_count=0),
        dict(object_id=65537, spot_count=2),
    ]
    assert (measured["point_count"], measured["total"], measured["background_count"]) == (4, 3, 1)
    assert spotiflow.counts(*args, 1, 1)["rows"] == measured["rows"][1:2]
    with pytest.raises(ValueError, match="revision"):
        spotiflow.counts(*args[:4], "0" * 64, 0, 1)
    w.project.review(result["id"], result["revision_hash"], "excluded")
    with pytest.raises(ValueError, match="Review"):
        spotiflow.counts(*args, 0, 1)


@pytest.mark.parametrize(
    "text",
    [
        "z,y,x\n0,2,2\n",
        "x,y\n1,1\n",
        "y,x\n-.50001,0\n",
        "y,x\n0,7.5\n",
        "y,x\nNaN,0\n",
        "y,x\nINF,0\n",
        "y,x,probability\n0,0,1.01\n",
        "y,x\n1,2,3\n",
        "y,x,x\n1,2,3\n",
    ],
)
def test_reject_unsupported_csv(scene, text):
    w, b, _, file = scene
    file.write_text(text)
    with pytest.raises(ValueError):
        spotiflow.import_points(w, b, file, "fluo_live")
    assert spotiflow.list_tables(w, b) == {"tables": []}


def test_empty_wrong_plane_link_and_damaged_document(scene, tmp_path):
    w, b, _, file = scene
    for override in (
        dict(t=1),
        dict(width=7),
        dict(series=False),
        dict(level=1),
        dict(z_stop=1),
        dict(source_sha256="0" * 64),
    ):
        with pytest.raises(ValueError):
            spotiflow.import_points(w, b | override, file, "model")
    linked = tmp_path / "linked.csv"
    try:
        linked.symlink_to(file)
    except OSError as exc:
        if os.name != "nt" or exc.winerror != 1314:
            raise
        # Exercise the same canonical-path check through an NTFS junction.
        target = tmp_path / "points"
        target.mkdir()
        file = file.rename(target / file.name)
        directory_link(tmp_path / "redirect", target)
        linked = tmp_path / "redirect" / file.name
    assert linked.samefile(file)
    with pytest.raises(ValueError, match="Select a local Spotiflow CSV file"):
        spotiflow.import_points(w, b, linked, "model")
    file.write_text("y,x\n")
    table = spotiflow.import_points(w, b, file, "unspecified")
    assert table["point_count"] == 0 and spotiflow.points(w, b, table["id"], 0, 1)["rows"] == []
    with w.project.connection() as db:
        doc = json.loads(
            db.execute("SELECT record FROM documents WHERE kind=?", (spotiflow.KIND,)).fetchone()[0]
        )
        doc["data"]["csv"] = "y,x\n1,1\n"
        db.execute("UPDATE documents SET record=? WHERE kind=?", (json.dumps(doc), spotiflow.KIND))
    with pytest.raises(ValueError, match="identity"):
        spotiflow.points(w, b, table["id"], 0, 5)


@pytest.fixture
def dual(tmp_path):
    image = np.stack((np.arange(64), 1000 + np.arange(64))).reshape(2, 8, 8).astype(np.uint16)
    path = tmp_path / "two.ome.tif"
    tifffile.imwrite(path, image, photometric="minisblack", metadata={"axes": "CYX"})
    w = Workbench(ResearchProject.create(tmp_path / "two", "Two channels"))
    src = w.import_native(str(path))
    binding = dict(
        source_id=src["id"], source_sha256=src["sha256"], series=0, t=0, c=1, z=0, width=8, height=8
    )
    csv_path = tmp_path / "two.csv"
    csv_path.write_text("y,x\n1,3\n0,0\n")
    table = spotiflow.import_points(w, binding, csv_path, "model")
    result = labels(w, binding, tmp_path, channel=0)
    w.project.review(result["id"], result["revision_hash"], "reviewed")
    yield w, binding, table, result
    w.close()


def test_channel_specific_grid_and_own_sample(dual):
    w, b, table, result = dual
    assert spotiflow.points(w, b, table["id"], 0, 1)["rows"][0]["raw_value"] == 1011
    counts = spotiflow.counts(w, b, table["id"], result["id"], result["revision_hash"], 0, 100)
    assert (counts["point_channel"], counts["label_channel"]) == (1, 0)
    assert counts["rows"] == [
        {"object_id": 9, "spot_count": 1},
        {"object_id": 123, "spot_count": 0},
        {"object_id": 65537, "spot_count": 1},
    ]
    with pytest.raises(ValueError, match="another"):
        spotiflow.points(w, b | {"c": 0}, table["id"], 0, 1)


@pytest.mark.parametrize(
    "plane,reason",
    [
        ({"PositionX": [0.0, 1.0], "PositionXUnit": ["µm", "µm"]}, "stage positions"),
        ({"DeltaT": [0.0, 1.0]}, "acquisition times"),
        ({"DeltaT": [0.0, None]}, "acquisition times"),
        ({"DeltaT": [1, 1000], "DeltaTUnit": ["s", "ms"]}, None),
    ],
)
def test_cross_channel_positions_and_acquisition_times(tmp_path, plane, reason):
    img = tmp_path / "shifted.ome.tif"
    tifffile.imwrite(
        img,
        np.ones((2, 8, 8), np.uint16),
        photometric="minisblack",
        metadata={"axes": "CYX", "Plane": plane},
    )
    if None in plane.get("DeltaT", []):
        # tifffile serializes None literally. Remove the attribute to model an unrecorded time.
        with tifffile.TiffFile(img) as tic:
            xml = tic.ome_metadata
        assert ' DeltaT="None"' in xml
        tifffile.tiffcomment(img, xml.replace(' DeltaT="None"', "", 1))
    w = Workbench(ResearchProject.create(tmp_path / "shifted", "Shifted channel source"))
    try:
        src = w.import_native(str(img))
        b = dict(
            source_id=src["id"],
            source_sha256=src["sha256"],
            series=0,
            t=0,
            c=1,
            z=0,
            width=8,
            height=8,
        )
        csv_path = tmp_path / "spots.csv"
        csv_path.write_text("y,x\n1,1\n")
        table = spotiflow.import_points(w, b, csv_path, "unspecified")
        result = labels(w, b, tmp_path, channel=0)
        w.project.review(result["id"], result["revision_hash"], "reviewed")
        args = (w, b, table["id"], result["id"], result["revision_hash"], 0, 1)
        if reason:
            with pytest.raises(ValueError, match=reason):
                spotiflow.counts(*args)
        else:
            assert spotiflow.counts(*args)["point_count"] == 1
    finally:
        w.close()


def test_real_cli_import_and_read(scene):
    import subprocess
    import sys

    w, b, _, file = scene

    def run(action, *args):
        out = subprocess.check_output(
            [
                sys.executable,
                "-m",
                "loci_engine.cli",
                "--json",
                "spots",
                action,
                "--project",
                str(w.project.root),
                "--binding",
                json.dumps(b),
                *args,
            ],
            text=True,
        )
        return json.loads(out)

    table = run("import", "--path", str(file), "--model", "declared")
    assert run("list")["tables"] == [table]
    assert run("points", "--id", table["id"], "--limit", "1")["rows"][0]["raw_value"] == 11
