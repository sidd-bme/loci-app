"""ImageJ declaration, native geometry and immutable study binding regressions."""

from __future__ import annotations

import copy
import hashlib
import struct
from dataclasses import asdict

import numpy as np
import pytest
import tifffile

from loci_engine import native_image, research_cli, research_rpc
from loci_engine.native_image import (
    NativeImageError,
    NativeImageSession,
    NativeReadBudgetError,
    NativeSelection,
    PhysicalCalibration,
    inspect_native,
)
from loci_engine.research_export import export_research_result
from loci_engine.research_interchange import (
    export_project,
    import_project,
    relink_interchanged_source,
)
from loci_engine.research_project import ResearchProject, canonical_json
from loci_engine.workbench import Workbench


def _imagej(path, *, unit="micron", axes="CYX", resolution=(2, 4), resunit="NONE", **extra):
    dims = {"C": 3, "T": 2, "Z": 2, "Y": 12, "X": 16, "S": 3}
    pixels = np.zeros(tuple(dims[k] for k in axes), np.uint8)
    if axes == "CYX":
        pixels[2, 2:5, 4:8] = 200
    meta = {"axes": axes, **extra}
    if unit is not None:
        meta["unit"] = unit
    tifffile.imwrite(
        path,
        pixels,
        imagej=True,
        metadata=meta,
        resolution=resolution,
        resolutionunit=resunit,
        byteorder="<",
    )
    return pixels


@pytest.mark.parametrize(
    ("unit", "scale"),
    [("micron", 1), ("um", 1), (r"\u00B5m", 1), ("nm", 0.001), ("mm", 1000), ("cm", 10000)],
)
@pytest.mark.parametrize("axes", ["YX", "CYX"])
def test_explicit_scale_is_yx_and_never_resamples(tmp_path, unit, scale, axes):
    path = tmp_path / "field.tif"
    pixels = _imagej(
        path,
        axes=axes,
        unit=unit,
        resolution=((5, 2), (4, 3)),
        resunit="CENTIMETER" if unit == "cm" else "NONE",
    )
    before = path.read_bytes()
    with NativeImageSession(path) as session:
        meta = session.metadata
        assert meta.format == "ImageJ-TIFF" and meta.source_axes == axes
        dy, dx = 3 * scale / 4, 2 * scale / 5
        assert meta.physical_calibration == PhysicalCalibration("YX", (dy, dx), "µm")
        assert meta.levels[0].calibration == meta.physical_calibration
        assert meta.levels[0].origin_xyz is None
        geometry = session.geometry({"x": 3, "y": 2}, volume=False)
        assert geometry.unit == "um" and geometry.spacing == (dy, dx)
        assert geometry.affine[0][3] == 3 * dx and geometry.affine[1][3] == 2 * dy
        with pytest.raises(NativeImageError, match="Z spacing"):
            session.geometry({}, volume=True)
        c, plane = (2, pixels[2]) if axes == "CYX" else (0, pixels)
        region = session.read_region(NativeSelection(x=3, y=2, width=7, height=4, c=c))
        np.testing.assert_array_equal(region.pixels, plane[2:6, 3:10])
        assert region.sha256 == hashlib.sha256(before).hexdigest()
        with pytest.raises(NativeReadBudgetError):
            session.read_region(NativeSelection(x=3, y=2, width=7, height=4, c=c, budget_bytes=1))
    assert path.read_bytes() == before


@pytest.mark.parametrize("unit", [None, "pixel", "pixels", "px"])
def test_imagej_without_length_stays_in_pixels(tmp_path, unit):
    path = tmp_path / "unscaled.tif"
    _imagej(path, unit=unit)
    meta = inspect_native(path)
    assert meta.format == "TIFF" and meta.physical_calibration is None


@pytest.mark.parametrize("unit", ["NONE", "INCH", "CENTIMETER"])
@pytest.mark.parametrize("kind", ["plain", "shaped", "scifio", "ome", "ome-physical"])
def test_other_metadata_cannot_activate_imagej(tmp_path, kind, unit):
    path = tmp_path / "other.tif"
    params = {
        "plain": {"metadata": None, "description": "unit=micron"},
        "shaped": {"metadata": {"axes": "YX", "unit": "micron"}},
        "scifio": {"metadata": None, "description": "SCIFIO=1.53f\nunit=micron"},
        "ome": {"ome": True, "metadata": {"axes": "YX"}},
        "ome-physical": {
            "ome": True,
            "metadata": {"axes": "YX", "PhysicalSizeY": 0.8, "PhysicalSizeX": 0.5},
        },
    }[kind]
    tifffile.imwrite(
        path, np.zeros((8, 9), np.uint8), resolution=(300, 150), resolutionunit=unit, **params
    )
    meta = inspect_native(path)
    expected = PhysicalCalibration("YX", (0.8, 0.5), "µm") if kind == "ome-physical" else None
    assert meta.physical_calibration == meta.levels[0].calibration == expected
    assert meta.format != "ImageJ-TIFF"


@pytest.mark.parametrize(
    "extra",
    [
        {"resunit": "INCH"},
        {"resunit": "CENTIMETER"},
        {"unit": "cm", "resunit": "NONE"},
        {"unit": "cm", "resunit": "INCH"},
        {"unit": "inch"},
        {"unit": "unknown"},
        {"resolution": (1, 1)},
        {"resolution": ((0, 1), (1, 2))},
        {"axes": "ZYX", "spacing": 1.5},
        {"axes": "TCYX"},
        {"axes": "YXS"},
        {"xorigin": 0.5},
        {"yorigin": -2},
        {"zorigin": 1},
        {"inverty": True},
        {"yunit": "mm"},
        {"zunit": "nm"},
        {"spacing": "nan"},
        {"order": "ztc"},
        {"unit": "micron\nunit=nm"},
        {"unit": "micron\nscale=42"},
        {"unit": "micron\nxorigin:2"},
        {"unit": "micron\nmin=0\\\nxorigin=1"},
        {"unit": "micron\ninfo=" + "a" * 4096},
    ],
)
def test_ambiguous_or_unsupported_claims_are_refused_without_registration(tmp_path, extra):
    path = tmp_path / "invalid.tif"
    _imagej(path, **extra)
    project = ResearchProject.create(tmp_path / "invalid.loci-study", "Invalid calibration")
    with pytest.raises(NativeImageError, match="ImageJ"):
        Workbench(project).import_native(str(path))
    assert project.list_sources() == []


@pytest.mark.parametrize(
    "change", ["X", "Y", "unit", "missing", "duplicate", "position", "zero", "offset"]
)
def test_validation_reads_every_real_ifd_and_never_pixels(tmp_path, monkeypatch, change):
    path = tmp_path / "planes.tif"
    _imagej(path)
    # Adjust only the last IFD of this disposable fixture, leaving its keyframe intact.
    with tifffile.TiffFile(path) as tif:
        tags = native_image._tiff_actual_page(tif.pages[2]).tags
        tag = tags[{"X": 282, "unit": 296, "offset": 273}.get(change, 283)]
        offset, valueoffset = tag.offset, tag.valueoffset
    with path.open("r+b") as file:
        if change in {"X", "Y", "zero"}:
            file.seek(valueoffset)
            file.write(struct.pack("<II", 5, 0 if change == "zero" else 1))
        elif change == "unit":
            file.seek(valueoffset)
            file.write(struct.pack("<H", 2))
        elif change == "offset":
            file.seek(valueoffset)
            file.write(struct.pack("<I", 8))
        else:
            file.seek(offset)
            file.write(
                struct.pack("<H", {"missing": 300, "duplicate": 282, "position": 286}[change])
            )

    def no_decode(*args, **kwargs):
        pytest.fail("Calibration inspection decoded pixels")

    monkeypatch.setattr(tifffile.TiffPage, "asarray", no_decode)
    monkeypatch.setattr(tifffile.TiffFile, "asarray", no_decode)
    with pytest.raises(NativeImageError, match="ImageJ"):
        inspect_native(path)


def test_gat_style_repeated_header_and_exact_reciprocal(tmp_path):
    path = tmp_path / "repeated.tif"
    header = "ImageJ=1.53f\nimages=3\nchannels=3\nmode=color\nunit=micron\nloop=false\n"
    with tifffile.TiffWriter(path) as tif:
        for c in range(3):
            tif.write(
                np.full((12, 16), c, dtype=np.uint16),
                metadata=None,
                description=header,
                resolutionunit="NONE",
                resolution=((1550387, 1000000), (1550387, 1000000)),
            )
    spacing = 1000000 / 1550387
    assert inspect_native(path).physical_calibration == PhysicalCalibration(
        "YX", (spacing, spacing), "µm"
    )
    with tifffile.TiffFile(path, mode="r+b") as tif:
        native_image._tiff_actual_page(tif.pages[2]).tags[270].overwrite(
            header.replace("micron", "mm")
        )
    with pytest.raises(NativeImageError, match="ImageJ"):
        inspect_native(path)


def test_calibration_marker_cannot_authorize_an_ordinary_tiff(tmp_path):
    path = tmp_path / "print.tif"
    tifffile.imwrite(
        path, np.zeros((8, 12), np.uint8), resolution=(300, 150), resolutionunit="INCH"
    )
    fake = asdict(inspect_native(path))
    fake["format"] = "ImageJ-TIFF"
    fake["physical_calibration"] = fake["levels"][0]["calibration"] = {
        "axes": "YX",
        "spacing": [0.25, 0.5],
        "unit": "µm",
    }
    project = ResearchProject.create(tmp_path / "forged.loci-study", "Print")
    with pytest.raises(ValueError, match="ImageJ"):
        project.register_source(path, fake["sha256"], fake)
    assert project.list_sources() == []


def test_existing_unsupported_imagej_declaration_still_reopens_in_pixels(tmp_path):
    path = tmp_path / "origin.tif"
    _imagej(path, xorigin=5)
    with pytest.raises(NativeImageError, match="ImageJ"):
        inspect_native(path)
    wb = Workbench(ResearchProject.create(tmp_path / "old.loci-study", "Original"))
    registered = wb.import_native(str(path), legacy_tiff_pixels=True)
    sid = registered["id"]
    previous = _run(wb, sid)
    wb.close()
    active = Workbench(ResearchProject(wb.project.root))
    assert active._session(sid).geometry({}, False).unit == "pixel"
    assert active.import_native(str(path))["id"] == sid
    assert _run(active, sid)["measurements"] == previous["measurements"]
    active.close()


def _run(workbench, source_id):
    return workbench.execute(
        "run_recipe",
        {
            "source_id": source_id,
            "selection": {"c": 2, "level": 0},
            "recipe": {"segmentation": {"method": "components", "threshold": 100}},
        },
    )


@pytest.mark.parametrize("legacy", [True, False])
def test_registered_units_survive_cold_open_reimport_export_and_both_relinks(tmp_path, legacy):
    path = tmp_path / "sample.tif"
    pixels = _imagej(path)
    raw = path.read_bytes()
    project = ResearchProject.create(tmp_path / "test.loci-study", "Units")
    workbench = Workbench(project)
    if legacy:
        # Exactly the pre-ImageJ source envelope, registered before any analysis.
        with NativeImageSession(path, imagej_calibration=False) as session:
            source = project.register_source(
                path, session.metadata.sha256, asdict(session.metadata)
            )
        assert source["metadata"]["format"] == "TIFF"
        assert source["metadata"]["physical_calibration"] is None
    else:
        source = workbench.import_native(str(path))
        assert source["metadata"]["format"] == "ImageJ-TIFF"
    unit, area = ("pixel", 12) if legacy else ("um", 1.5)
    sid = source["id"]
    saved = project.source(sid, verify=True)
    measured = _run(workbench, sid)
    assert measured["measurements"][0]["measure_unit"] == unit + "^2"
    assert measured["measurements"][0]["measure"] == pytest.approx(area, rel=1e-14)
    result = project.result(measured["result"]["id"])
    assert result["provenance"]["geometry"]["unit"] == unit
    review = project.review(result["id"], result["revision_hash"], "reviewed")
    artifacts = {p.name: p.read_bytes() for p in project.arrays.iterdir()}
    for active in (workbench, Workbench(ResearchProject(project.root))):
        assert active._session(sid).geometry({}, False).unit == unit
        assert active.import_native(str(path))["id"] == sid
        assert active.project.source(sid, verify=True) == saved
        assert active.snapshot()["sources"][0]["metadata"] == saved["metadata"]
        assert active.project.result(result["id"]) == result
        assert active.project.review_state(result["id"]) == review
        actual, geometry, _ = active.load_scalar(sid, {"level": 0, "c": 2})
        np.testing.assert_array_equal(actual, pixels[2])
        assert geometry.unit == unit
        active.close()
    viewer = Workbench(ResearchProject.open_readonly_viewer(project.root))
    assert viewer._session(sid).geometry({}, False).unit == unit
    viewer.close()
    destination = tmp_path / "export"
    export_research_result(project, result["id"], result["revision_hash"], destination)
    assert (destination / "manifest.json").is_file()
    assert {p.name: p.read_bytes() for p in project.arrays.iterdir()} == artifacts
    archive = tmp_path / "study.zip"
    export_project(project, archive)
    restored = import_project(archive, tmp_path / "copy.loci-study")
    relink_interchanged_source(restored, sid, path)
    assert restored.source(sid, verify=True)["metadata"] == saved["metadata"]
    assert restored.result(result["id"]) == result
    copy_path = tmp_path / "relinked.tif"
    copy_path.write_bytes(raw)
    restored.relink(sid, copy_path)
    assert restored.source(sid, verify=True)["metadata"] == saved["metadata"]
    replay = Workbench(ResearchProject(restored.root))
    remeasured = replay.execute(
        "remeasure_labels",
        {
            "result_id": result["id"],
            "revision_hash": result["revision_hash"],
            "measurement_channels": [2],
        },
    )
    assert remeasured["measurements"] == measured["measurements"]
    assert replay.project.result(result["id"]) == result
    assert _run(replay, sid)["measurements"] == measured["measurements"]
    replay.close()
    assert path.read_bytes() == raw


def test_v1_working_pack_and_reopened_source_remain_in_pixels(tmp_path, monkeypatch):
    from loci_engine import results
    from loci_engine.research_legacy_import import import_legacy_project
    from loci_engine.worker import handle_request

    monkeypatch.setattr(results, "RESULT_CACHE", results.ResultCache())
    path = tmp_path / "legacy.tif"
    y, x = np.ogrid[:80, :96]
    pixels = np.where((x - 44) ** 2 + (y - 38) ** 2 <= 400, 240, 10).astype(np.uint8)
    tifffile.imwrite(
        path,
        pixels,
        imagej=True,
        resolution=(2, 4),
        resolutionunit="NONE",
        metadata={"axes": "YX", "unit": "micron"},
    )
    assert inspect_native(path).format == "ImageJ-TIFF"
    folder = tmp_path / "packs"
    folder.mkdir(mode=0o700)
    folder.chmod(0o700)
    analysis = handle_request(
        {
            "id": "a",
            "method": "segment",
            "params": {
                "path": str(path),
                "settings": {
                    "image_mode": "fluorescence",
                    "expected_diameter_px": 35,
                    "min_area_px": 50,
                },
            },
        }
    )["result"]
    pack = handle_request(
        {
            "id": "b",
            "method": "publish_working_result",
            "params": {"result_id": analysis["result_id"], "directory": str(folder)},
        }
    )["result"]["pack"]
    packed_path = folder / pack["basename"]
    artifact = {
        "artifactId": "working-result",
        "filename": pack["basename"],
        "mediaType": pack["media_type"],
        "byteLength": pack["size_bytes"],
        "sha256": pack["sha256"],
    }
    settings = canonical_json(analysis["settings"])
    item = {
        "legacy_source_id": "source_1",
        "source_path": str(path),
        "source_name": path.name,
        "expected_sha256": analysis["source"]["sha256"],
        "result": {
            "legacy_result_id": analysis["result_id"],
            "result_manifest_id": "manifest_1",
            "job_id": "job_1",
            "model_id": analysis["profile"]["id"],
            "model_sha256": analysis["profile"]["model"]["sha256"],
            "settings_json": settings,
            "settings_sha256": hashlib.sha256(settings.encode()).hexdigest(),
            "engine_version": analysis["engine"]["version"],
            "correction_revision": 0,
            "correction_operation_ids": [],
            "original_pack": artifact,
            "active_pack": {**artifact, "path": str(packed_path)},
            "review_disposition": "reviewed",
        },
    }
    legacy = {"project_id": "project_1", "title": "Legacy", "revision": 1, "sha256": "a" * 64}
    wb = Workbench(ResearchProject.create(tmp_path / "legacy.loci-study", "Legacy"))
    saved = import_legacy_project(wb, legacy, [item])["receipt"]["sources"][0]
    wb.close()
    active = Workbench(ResearchProject(wb.project.root))
    sid = saved["source_id"]
    assert active.import_native(str(path))["id"] == sid
    assert active._session(sid).geometry({}, False).unit == "pixel"
    provenance = active.project.result(saved["result_id"])["provenance"]
    assert provenance["geometry"]["unit"] == "pixel"
    assert provenance["measurements"][0]["measure_unit"] == "pixel^2"
    assert provenance["legacy_measurements"] == analysis["measurements"]
    assert hashlib.sha256(path.read_bytes()).hexdigest() == item["expected_sha256"]
    assert hashlib.sha256(packed_path.read_bytes()).hexdigest() == pack["sha256"]
    active.close()


@pytest.mark.parametrize("worker_pixels", [True, False])
def test_remote_archive_requires_same_geometry_even_for_identical_source(tmp_path, worker_pixels):
    """Exercise real packing and attachment locally, with no remote execution."""
    from loci_engine import remote_worker
    from loci_engine.remote_compute import OutputEntry, VerifiedOutputManifest
    from loci_engine.research_remote_results import RemoteResultsError, attach_remote_results

    path = tmp_path / "image.tif"
    _imagej(path)
    worker = Workbench(ResearchProject.create(tmp_path / "worker.loci-study", "Worker"))
    source = worker.import_native(str(path), legacy_tiff_pixels=worker_pixels)
    result = worker.project.result(_run(worker, source["id"])["result"]["id"])
    doc = {
        "schema": "loci.remote-worker-request/v1",
        "request_key": "a" * 32,
        "project_id": "b" * 32,
        "output_root": "/example/output",
        "resources": {"cpus": 1, "memory_mb": 512, "wall_minutes": 5, "gpus": 0},
        "sources": [
            {
                "source_id": "c" * 32,
                "path": path.name,
                "sha256": source["sha256"],
                "size_bytes": source["size_bytes"],
            }
        ],
        "tasks": [
            {
                "task_id": "d" * 32,
                "source_id": "c" * 32,
                "operation": "run_recipe",
                "selection": result["provenance"]["selection"],
                "recipe": result["provenance"]["recipe"],
            }
        ],
    }
    request = canonical_json(doc).encode()
    sha = hashlib.sha256(request).hexdigest()
    output = tmp_path / "output"
    contract = remote_worker._ValidatedRequest(
        doc, request, sha, tmp_path, output, *remote_worker._validated_contract(doc)
    )
    _, entries = remote_worker._task_record(
        contract, contract.tasks[0], contract.sources[0], worker.project, result["id"], output
    )
    archive = tmp_path / "results.zip"
    digest, size, _ = remote_worker._write_archive(archive, output, contract, entries)
    entry = OutputEntry("results.zip", digest, size, "application/zip")
    manifest = VerifiedOutputManifest(doc["request_key"], sha, (entry,))
    worker.close()
    for pixels in (True, False):
        target = ResearchProject.create(tmp_path / f"local-{pixels}.loci-study", "Local")
        local = Workbench(target)
        registered = local.import_native(str(path), legacy_tiff_pixels=pixels)
        local.close()
        kwargs = {
            "expected_archive_sha256": digest,
            "outer_manifest": manifest,
            "local_source_mapping": {"c" * 32: registered["id"]},
        }
        if pixels != worker_pixels:
            with pytest.raises(RemoteResultsError, match="local source grid"):
                attach_remote_results(target, request, archive, **kwargs)
            assert target.list_results() == [] and not list(target.arrays.iterdir())
        else:
            attach_remote_results(target, request, archive, **kwargs)
            (attached,) = target.list_results()
            assert attached["provenance"]["geometry"] == result["provenance"]["geometry"]


def test_cli_and_picker_register_the_same_calibrated_source(tmp_path, monkeypatch):
    path = tmp_path / "image.tif"
    _imagej(path)
    project = ResearchProject.create(tmp_path / "cli.loci-study", "CLI")
    monkeypatch.setattr(research_rpc, "_ACTIVE", None)
    monkeypatch.setattr(research_rpc, "_ACTIVE_READONLY", False)
    cmd = ["import", "--project", str(project.root), str(path)]
    source = research_cli.execute(research_cli.parser().parse_args(cmd))["sources"][0]
    assert source["metadata"]["physical_calibration"] == {
        "axes": "YX",
        "unit": "µm",
        "spacing": [0.25, 0.5],
    }
    receipt = research_rpc.dispatch_research(
        "research_import",
        {
            "project": str(project.root),
            "paths": [str(path)],
            "kind": "files",
            "include_import_receipt": True,
        },
    )
    assert receipt["snapshot"]["sources"] == [source]
    assert receipt["imported_sources"] == [{"id": source["id"], "sha256": source["sha256"]}]
    research_rpc._ACTIVE.close()


@pytest.mark.parametrize("field", ["physical_calibration", "levels", "origin", "channel", "unit"])
def test_forged_metadata_cannot_register_replay_relink_or_export(tmp_path, field):
    path = tmp_path / "image.tif"
    _imagej(path)
    project = ResearchProject.create(tmp_path / "forged.loci-study", "Audit")
    wb = Workbench(project)
    s = wb.import_native(str(path))
    saved = project.verify_source_identity(s["id"])
    assert saved == project.verify_source_identity(s["id"])
    result = _run(wb, s["id"])["result"]
    project.review(result["id"], result["revision_hash"], "reviewed")
    forged = copy.deepcopy(saved)
    metadata = forged["metadata"]
    if field == "physical_calibration":
        metadata["physical_calibration"]["spacing"][0] += 1e-12
    elif field == "levels":
        metadata["levels"][0]["calibration"]["spacing"][1] = 1.0
    elif field == "origin":
        metadata["levels"][0]["origin_xyz"] = [10.0, 0, 0]
    elif field == "channel":
        metadata["source_axes"] = "ZYX"
    else:
        metadata["physical_calibration"]["unit"] = "mm"
        metadata["levels"][0]["calibration"]["unit"] = "mm"
    other = ResearchProject.create(tmp_path / "other.loci-study", "New study")
    with pytest.raises(ValueError, match="ImageJ"):
        other.register_source(path, s["sha256"], metadata)
    assert other.list_sources() == []
    with project.connection() as con:
        con.execute("UPDATE sources SET record=? WHERE id=?", (canonical_json(forged), s["id"]))
    for operation in (
        lambda: project.verify_source_identity(s["id"]),
        lambda: project.source(s["id"], verify=True),
        lambda: project.relink(s["id"], path),
        lambda: wb.inspect(s["id"]),
        lambda: wb.import_native(str(path)),
        lambda: _run(Workbench(ResearchProject(project.root)), s["id"]),
        lambda: export_research_result(
            project, result["id"], result["revision_hash"], tmp_path / "out"
        ),
    ):
        with pytest.raises(ValueError, match="ImageJ"):
            operation()
    assert project.source(s["id"]) == forged
    assert not (tmp_path / "out").exists()
    assert len(project.list_results()) == 1
    wb.close()


def test_verification_streams_one_hash_without_decode(tmp_path, monkeypatch):
    path = tmp_path / "image.tif"
    _imagej(path)
    project = ResearchProject.create(tmp_path / "hash.loci-study", "Verification")
    wb = Workbench(project)
    original, calls = native_image._sha256, []

    def track(*args, **kwargs):
        calls.append(args[0])
        return original(*args, **kwargs)

    monkeypatch.setattr(native_image, "_sha256", track)
    monkeypatch.setattr(tifffile.TiffPage, "asarray", lambda *_: pytest.fail("decoded pixels"))
    source = wb.import_native(str(path))
    assert calls == [path]
    calls.clear()
    project.source(source["id"], verify=True)
    assert calls == [path]
    wb.close()
