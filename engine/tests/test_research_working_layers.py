"""Native numerical working copies and the separate reviewed export contract."""

import hashlib
import json
from dataclasses import replace
from pathlib import Path
from xml.etree import ElementTree

import numpy as np
import pytest
import test_care_planaria_workbench as care
import test_embryo_boundary as embryo
import test_specialist_workbench as specialists
import tifffile
from test_research_review import agent_kwargs

from loci_engine import research_export as exports
from loci_engine import specialist_workbench as sw
from loci_engine import zoo_specialists as zoo
from loci_engine.research_jobs import run_job, submit_job
from loci_engine.research_project import ResearchProject, canonical_json
from loci_engine.research_review import validate_history_document

study = specialists.study
care_scene = care.scene
care_stub = care.stub
embryo_scene = embryo.scene


def _predict(w, req, operation=sw.OP):
    result = run_job(w, submit_job(w, req, "fixture", operation)["id"])["result"]
    project = ResearchProject(w.project.root)
    return project, result["id"], result["revision_hash"]


@pytest.fixture
def restoration(study, monkeypatch):
    w, req, original = study
    monkeypatch.setattr(zoo, "predict", specialists.mock_prediction)
    binding = _predict(w, {**req, "model_id": "n2v-sem-torch", "invert": False})
    return binding, {"raw": original, "image": original.astype(np.float32) - 1000.5}


def _check_copy(binding, target, expected):
    project, result_id, revision = binding
    result = project.result(result_id)
    p = result["provenance"]
    assert project.review_history(result_id) == []
    receipt = exports.export_working_layers(*binding, target)
    assert project.review_history(result_id) == []
    assert project.result(result_id) == result
    assert set(receipt) == {"result_id", "revision_hash", "export_name", "files", "manifest_sha256"}
    assert receipt["export_name"] == target.name
    assert receipt["result_id"] == result_id and receipt["revision_hash"] == revision
    manifest_bytes = (target / "manifest.json").read_bytes()
    assert hashlib.sha256(manifest_bytes).hexdigest() == receipt["manifest_sha256"]
    manifest = json.loads(manifest_bytes)
    assert manifest["schema"] == "loci.working-layers-manifest/v1"
    assert receipt["files"] == manifest["files"]
    names = {"result.json", "loci-export.json", "methods.md"} | {f"{k}.ome.tif" for k in expected}
    assert {f.name for f in target.iterdir()} == names | {"manifest.json"}
    assert {e["name"] for e in receipt["files"]} == names
    for entry in receipt["files"]:
        data = (target / entry["name"]).read_bytes()
        assert len(data) == entry["size_bytes"]
        assert hashlib.sha256(data).hexdigest() == entry["sha256"]
    marker = json.loads((target / "loci-export.json").read_bytes())
    assert marker["schema"] == "loci.working-layers-marker/v1"
    assert marker["bundle_kind"] == "loci-export"
    record = json.loads((target / "result.json").read_bytes())
    assert record["schema"] == "loci.working-layers/v1"
    for item in (manifest, marker, record):
        assert item["purpose"] == "provisional-working-layers"
        assert item["review_status"] == "unreviewed" and item["review_actor"] is None
        assert "review_approval" not in item and str(target.parent) not in json.dumps(item)
    assert record["review"] is None and record["result"] == result
    assert record["source"]["sha256"] == result["source_sha256"]
    assert record["source"]["id"] == result["source_id"]
    assert record["intensity_layers"] == p["intensity_layers"]
    assert record["layer_files"] == {k: f"{k}.ome.tif" for k in expected}
    methods = (target / "methods.md").read_text(encoding="utf-8")
    assert "Provisional working layers" in methods and "unreviewed" in methods
    assert revision in methods and result["source_sha256"] in methods
    for key, array in expected.items():
        with tifffile.TiffFile(target / record["layer_files"][key]) as tiff:
            assert tiff.series[0].axes == ("YXS" if key == "rgb" else p["geometry"]["axes"])
            actual = tiff.asarray()
            np.testing.assert_array_equal(actual, array, strict=True)
            assert actual.tobytes() == array.tobytes()
            xml = ElementTree.fromstring(tiff.ome_metadata)
            meta = json.loads(xml.findtext("./{*}Image/{*}Description"))
            assert meta == {
                "field": key,
                **p["intensity_layers"][key],
                "purpose": "provisional-working-layers",
                "review_status": "unreviewed",
                "review_actor": None,
                "source_id": result["source_id"],
                "source_sha256": result["source_sha256"],
                "result_id": result_id,
                "revision_hash": revision,
                "series": p["series"],
                "selection": p["selection"],
                "geometry": p["geometry"],
            }
            if p["geometry"]["unit"] == "um":
                pixels = xml.find("./{*}Image/{*}Pixels")
                for i, axis in enumerate(reversed(p["geometry"]["axes"])):
                    assert pixels.get(f"PhysicalSize{axis}Unit") == "µm"
                    assert float(pixels.get(f"PhysicalSize{axis}")) == pytest.approx(
                        p["geometry"]["affine"][i][i]
                    )


def test_desktop_and_local_cli_save_layers_without_granting_review(restoration, tmp_path):
    from loci_engine.research_cli import execute, parser
    from loci_engine.research_rpc import dispatch_research

    (project, result_id, revision), arrays = restoration
    request = {
        "project": str(project.root),
        "result_id": result_id,
        "revision_hash": revision,
        "destination": str(tmp_path / "desktop"),
    }
    with pytest.raises(ValueError):
        dispatch_research("research_export_working_layers", dict(request, run_id="invented"))
    with pytest.raises(ValueError):
        dispatch_research("research_export", request)
    desktop = dispatch_research("research_export_working_layers", request)
    local = execute(
        parser().parse_args(
            [
                "export-working-layers",
                "--project",
                str(project.root),
                "--result",
                result_id,
                "--revision",
                revision,
                "--destination",
                str(tmp_path / "cli"),
            ]
        )
    )
    for receipt in (desktop, local):
        assert receipt["revision_hash"] == revision
        target = tmp_path / receipt["export_name"]
        assert json.loads((target / "result.json").read_text())["review_status"] == "unreviewed"
        for layer, array in arrays.items():
            np.testing.assert_array_equal(tifffile.imread(target / f"{layer}.ome.tif"), array)
    assert project.review_history(result_id) == []


def test_signed_restoration_without_attestation(restoration, tmp_path):
    binding, expected = restoration
    assert expected["image"].min() < 0 < 1 < expected["image"].max()
    _check_copy(binding, tmp_path / "working", expected)
    with pytest.raises(ValueError, match="Review this exact"):
        exports.export_research_result(*binding, tmp_path / "reviewed")
    assert not (tmp_path / "reviewed").exists()


@pytest.mark.parametrize("include_image", [True, False])
def test_signed_named_outputs_follow_declarations(study, monkeypatch, tmp_path, include_image):
    # A synthetic multi-output continuous producer exercises names beyond "image".
    # Keep the real study, descriptor, source, pixel, revision and publication checks.
    w, req, raw = study
    model = replace(
        zoo.profile("n2v-sem-torch"),
        id="synthetic-signed-fields",
        name="Synthetic signed fields",
        outputs=(("restored",) if include_image else ()) + ("center_distance", "boundary_distance"),
    )
    monkeypatch.setattr(zoo, "registry", lambda: {model.id: model})
    signed = raw.astype(np.float32) / 32 - 80.125
    signed[0, :2] = [-0.0, np.nextafter(np.float32(0), np.float32(1))]
    fields = {"image": signed, "center_distance": -signed, "boundary_distance": 2 * signed}
    if not include_image:
        del fields["image"]
        monkeypatch.setattr(sw, "_fields", lambda m: {name: name for name in m.outputs})
    layers = {k: {"role": k, "unit": "model units", "measured": False} for k in fields}
    monkeypatch.setattr(sw, "_layers", lambda _: {"raw": sw.RAW, **layers})
    outputs = dict(zip(model.outputs, fields.values(), strict=True))
    monkeypatch.setattr(zoo, "predict", lambda *args, **kwargs: outputs)
    binding = _predict(w, {**req, "model_id": model.id, "invert": False})
    _check_copy(binding, tmp_path / "named", {"raw": raw, **fields})


def test_incomplete_layer_declarations_cannot_export(study, monkeypatch, tmp_path):
    w, req, _ = study
    monkeypatch.setattr(zoo, "predict", specialists.mock_prediction)
    monkeypatch.setattr(sw, "_layers", lambda _: {"raw": sw.RAW})
    binding = _predict(w, {**req, "model_id": "n2v-sem-torch", "invert": False})
    with pytest.raises(ValueError, match="continuous prediction"):
        exports.export_working_layers(*binding, tmp_path / "incomplete")
    assert not (tmp_path / "incomplete").exists()


@pytest.mark.parametrize("rgb", [False, True])
def test_native_maps_preserve_zyx_or_rgb_samples(study, monkeypatch, tmp_path, rgb):
    w, req, _ = study
    path = tmp_path / "original.ome.tif"
    if rgb:
        raw = np.arange(256 * 280 * 3, dtype=np.uint8).reshape(256, 280, 3)
        tifffile.imwrite(path, raw, photometric="rgb", metadata={"axes": "YXS"})
        model_id, specimen = "root-foundation-mobilesam", "rhizotron-roots"
        score = raw[..., 0].astype(np.float32) / 255
    else:
        raw = np.arange(32 * 128 * 128, dtype=np.uint16).reshape(32, 128, 128)
        meta = {"axes": "ZYX"}
        for axis, step in zip("XYZ", (0.16, 0.17, 0.32), strict=True):
            meta[f"PhysicalSize{axis}"] = step
            meta[f"PhysicalSize{axis}Unit"] = "µm"
        tifffile.imwrite(path, raw, metadata=meta)
        model_id, specimen = "subcell-3d", "tagged-fluorescence"
        score = raw.astype(np.float32) / 65535
    source = w.import_native(str(path))
    req.update(
        source_id=source["id"],
        source_sha256=source["sha256"],
        model_id=model_id,
        invert=False,
        declared_specimen=specimen,
    )
    req["selection"].update(x=0, y=0, height=score.shape[-2], width=score.shape[-1])
    if not rgb:
        req["selection"]["z_stop"] = raw.shape[0]
    monkeypatch.setattr(zoo, "predict", lambda *args, **kwargs: {"foreground": score})
    _check_copy(_predict(w, req), tmp_path / "maps", {"rgb" if rgb else "raw": raw, "image": score})


def test_care_location_scale_and_detector(care_scene, care_stub, tmp_path):
    w, req, raw = care_scene
    binding = _predict(w, req, care.care.OPERATION)
    _check_copy(
        binding,
        tmp_path / "care",
        {"raw": raw, "image": care_stub["location"], "scale": care_stub["scale"]},
    )


def test_embryo_probability_and_detector(embryo_scene, monkeypatch, tmp_path):
    w, req, raw = embryo_scene
    monkeypatch.setattr(embryo.model, "predict", embryo.numerical_stub)
    binding = _predict(w, req, embryo.embryo.PREDICT)
    _check_copy(binding, tmp_path / "embryo", {"raw": raw, "image": raw.astype(np.float32) / 65535})


def test_actual_history_never_promoted_to_approval(restoration, tmp_path):
    binding, _ = restoration
    project, result_id, revision = binding
    history = []
    for disposition, actor in [("reviewed", "agent"), ("pending", "human"), ("reviewed", "human")]:
        review = project.review(
            result_id, revision, disposition, **(agent_kwargs() if actor == "agent" else {})
        )
        history.append(review)
        target = tmp_path / f"{actor}-{disposition}"
        exports.export_working_layers(*binding, target)
        recorded = json.loads((target / "review-history.json").read_bytes())
        validate_history_document(recorded, review)
        assert recorded["events"] == project.review_history(result_id) == history
        record = json.loads((target / "result.json").read_bytes())
        assert record["review"] == review and record["review_actor"] == actor
        assert record["review_status"] == disposition and "review_approval" not in record
        assert record["purpose"] == "provisional-working-layers"
        methods = (target / "methods.md").read_text(encoding="utf-8")
        assert actor in methods and disposition in methods and "Provisional" in methods
        if actor == "agent" or disposition == "pending":
            with pytest.raises(ValueError, match="human researcher|Review this exact"):
                exports.export_research_result(*binding, tmp_path / "standard")
    standard = tmp_path / "standard"
    exports.export_research_result(*binding, standard)
    record = json.loads((standard / "result.json").read_bytes())
    assert record["schema"] == "loci.research-export/v1" and "purpose" not in record
    assert record["review"] == history[-1]
    assert {"objects.csv", "image.npy", "raw.npy"} <= {f.name for f in standard.iterdir()}
    assert "Provisional" not in (standard / "methods.md").read_text(encoding="utf-8")
    assert (
        json.loads((standard / "manifest.json").read_bytes())["schema"] == "loci.export-manifest/v1"
    )


def test_reject_label_results_and_recipes_even_after_review(study, monkeypatch, tmp_path):
    w, req, _ = study
    monkeypatch.setattr(zoo, "predict", specialists.mock_prediction)
    detection = _predict(w, req)
    recipe = w.run_recipe({"source_id": req["source_id"], "recipe": {}})["result"]
    for binding in (detection, (w.project, recipe["id"], recipe["revision_hash"])):
        project, result_id, revision = binding
        project.review(result_id, revision, "reviewed")
        with pytest.raises(ValueError, match="continuous prediction"):
            exports.export_working_layers(*binding, tmp_path / "invalid")
    assert not (tmp_path / "invalid").exists()


def test_reject_stale_excluded_and_occupied_destinations(restoration, tmp_path):
    binding, _ = restoration
    project, result_id, revision = binding
    target = tmp_path / "working"
    with pytest.raises(ValueError, match="stale"):
        exports.export_working_layers(project, result_id, "0" * 64, target)
    with pytest.raises(ValueError, match="absent absolute"):
        exports.export_working_layers(*binding, Path("relative"))
    with pytest.raises(ValueError, match="outside"):
        exports.export_working_layers(*binding, project.root / "working")
    target.mkdir()
    with pytest.raises(ValueError, match="absent"):
        exports.export_working_layers(*binding, target)
    assert not list(target.iterdir())
    project.review(result_id, revision, "excluded")
    with pytest.raises(ValueError, match="excluded"):
        exports.export_working_layers(*binding, tmp_path / "excluded")
    assert not (tmp_path / "excluded").exists()


@pytest.mark.parametrize(
    "change", ["source", "artifact", "review", "revision", "stage", "destination"]
)
def test_publication_rechecks_inputs_and_never_overwrites(
    restoration, tmp_path, monkeypatch, change
):
    binding, _ = restoration
    project, result_id, revision = binding
    result = project.result(result_id)
    target = tmp_path / "working"
    sync = exports._fsync_directory

    def intervene(directory):
        sync(directory)
        if not directory.name.startswith(".loci-export-"):
            return
        assert (directory / "manifest.json").is_file() and not target.exists()
        if change == "source":
            (tmp_path / "bands.ome.tif").write_bytes(b"changed")
        elif change == "artifact":
            (project.arrays / (result["arrays"]["image"]["sha256"] + ".npy")).write_bytes(b"x")
        elif change == "review":
            project.review(result_id, revision, "excluded")
        elif change == "stage":
            (directory / "raw.ome.tif").write_bytes(b"changed")
        elif change == "revision":
            del result["revision_hash"]
            result["created_at"] = "2000-01-01T00:00:00Z"
            result["revision_hash"] = hashlib.sha256(canonical_json(result).encode()).hexdigest()
            with project.connection() as db:
                db.execute(
                    "UPDATE results SET record=? WHERE id=?", (canonical_json(result), result_id)
                )
        else:
            target.mkdir()
            (target / "prior").write_bytes(b"keep")

    monkeypatch.setattr(exports, "_fsync_directory", intervene)
    if change == "destination":
        with pytest.raises(OSError):
            exports.export_working_layers(*binding, target)
        assert (target / "prior").read_bytes() == b"keep"
    else:
        with pytest.raises(ValueError, match="changed|verification failed"):
            exports.export_working_layers(*binding, target)
        assert not target.exists()
    assert not list(tmp_path.glob(".loci-export-*"))


def test_roundtrip_error_leaves_no_partial_copy(restoration, tmp_path, monkeypatch):
    binding, _ = restoration
    target = tmp_path / "working"
    monkeypatch.setattr(tifffile, "imread", lambda _: np.zeros((1, 1), np.float32))
    with pytest.raises(ValueError, match="round-trip"):
        exports.export_working_layers(*binding, target)
    assert not target.exists() and not list(tmp_path.glob(".loci-export-*"))


def test_undeclared_files_cannot_enter_working_copy(restoration, tmp_path, monkeypatch):
    binding, _ = restoration
    target = tmp_path / "working"
    write = tifffile.imwrite

    def extra_file(path, *args, **kwargs):
        write(path, *args, **kwargs)
        (path.parent / "objects.csv").write_bytes(b"unexpected")

    monkeypatch.setattr(tifffile, "imwrite", extra_file)
    with pytest.raises(ValueError, match="declared layers"):
        exports.export_working_layers(*binding, target)
    assert not target.exists() and not list(tmp_path.glob(".loci-export-*"))
