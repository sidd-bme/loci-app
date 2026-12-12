"""Storage, registration and provenance tests without starting the CARE runtime."""

import json
import os
from contextlib import contextmanager
from copy import deepcopy
from pathlib import Path
from xml.etree import ElementTree

import numpy as np
import pytest
import tifffile

from loci_engine import care_planaria_backend as backend
from loci_engine import care_planaria_setup as setup
from loci_engine import care_planaria_spec as spec
from loci_engine import care_planaria_workbench as care
from loci_engine.research_export import export_research_result
from loci_engine.research_interchange import export_project, import_project
from loci_engine.research_jobs import cancel_job, run_job, submit_job
from loci_engine.research_project import ResearchProject, canonical_json
from loci_engine.research_rpc import dispatch_research
from loci_engine.workbench import Workbench


@pytest.fixture
def scene(tmp_path):
    data = np.arange(2 * 2 * 16 * 20 * 23, dtype="<u2").reshape((2, 2, 16, 20, 23))
    path = tmp_path / "Planaria.ome.tif"
    with tifffile.TiffWriter(path, ome=True) as writer:
        writer.write(np.zeros((3, 24, 25), dtype="<u2"), metadata={"axes": "ZYX"})
        writer.write(
            data,
            metadata={
                "axes": "TCZYX",
                "PhysicalSizeZ": 2.8,
                "PhysicalSizeZUnit": "µm",
                "PhysicalSizeY": 1.22,
                "PhysicalSizeYUnit": "µm",
                "PhysicalSizeX": 0.75,
                "PhysicalSizeXUnit": "µm",
                "Channel": {"Name": ["a different detector channel", "low-light signal"]},
            },
        )
    project = ResearchProject.create(tmp_path / "study", "CARE")
    w = Workbench(project)
    source = w.import_native(str(path), series=1)
    request = {
        "source_id": source["id"],
        "source_sha256": source["sha256"],
        "series": 1,
        "selection": {
            "level": 0,
            "t": 1,
            "c": 1,
            "z": 4,
            "z_stop": 12,
            "x": 5,
            "y": 3,
            "width": 16,
            "height": 16,
        },
        "planaria_nuclear_confirmed": True,
    }
    yield w, request, data[1, 1, 4:12, 3:19, 5:21].copy()
    w.close()


@pytest.fixture
def stub(monkeypatch):
    archive, runtime = Path("/demo/model-planaria.zip"), Path("/verified/optional-env")
    monkeypatch.setattr(backend, "verified_archive", lambda path: path)
    monkeypatch.setattr(backend, "_materialize_model", lambda archive, directory: None)
    monkeypatch.setattr(
        backend,
        "validate_runtime_with_identity",
        lambda directory, check: (
            directory / "bin/python",
            directory,
            sorted(care.APPROVED_BASES)[0],
        ),
    )
    state = {}

    @contextmanager
    def installed_inputs(*, cancel_check):
        cancel_check()
        yield archive, runtime

    def execute(python, site, working, check, shape):
        check()
        normalized = np.fromfile(working / "input.f32", dtype="<f4").reshape(shape)
        location = normalized * np.float32(1.5) - np.float32(0.2)
        scale = normalized * np.float32(0.125) + np.float32(0.25)
        np.stack((location, scale), axis=-1).astype("<f4").tofile(working / "output.f32")
        state.update(normalized=normalized, location=location, scale=scale)
        check()

    monkeypatch.setattr(setup, "installed_inputs", installed_inputs)
    monkeypatch.setattr(backend, "_execute", execute)
    return state


def _submit(workbench, request, key="care-test"):
    return submit_job(workbench, request, key, care.OPERATION)


def test_preview_returns_matching_native_plane_without_saving_a_result(scene, stub):
    w, request, raw = scene
    task = submit_job(w, request, "care-preview", care.PREVIEW_OPERATION)
    reply = run_job(w, task["id"])
    assert reply["adopted"] is False
    assert reply["job"]["state"] == "succeeded" and reply["job"]["result_ids"] == []
    assert list(w.project.iter_results()) == []
    assert reply["source_sha256"] == request["source_sha256"]
    assert reply["selection"] == request["selection"]
    assert reply["native_z_index"] == request["selection"]["z"] + raw.shape[0] // 2
    assert reply["care_planaria"]["measured"]["voxels_sha256"] == care._array_digest(raw)
    saved = run_job(w, _submit(w, request)["id"])["result"]
    for field in ("raw", "image"):
        plane = w.execute(
            "result_view",
            {
                "result_id": saved["id"],
                "revision_hash": saved["revision_hash"],
                "field": field,
                "axis": "z",
                "index": raw.shape[0] // 2,
            },
        )
        assert reply["planes"][field] == {"png": plane["image"], "display": plane["display"]}


def test_source_bound_float_layers_are_displayable_and_reopen_offline(scene, stub, monkeypatch):
    w, request, raw = scene
    job = _submit(w, request)
    assert job["state"] == "queued"
    assert job["request"] == {"source_id": request["source_id"], "task_request": request}
    output = run_job(w, job["id"])
    summary = output["result"]
    assert summary["source_id"] == request["source_id"]
    assert summary["source_sha256"] == request["source_sha256"]
    assert summary["selection"] == request["selection"]
    assert summary["kind"] == care.KIND and summary["object_count"] == 0
    assert output["measurements"] == []
    assert set(summary["arrays"]) == {"image", "scale", "raw"}
    assert w.project.job(job["id"])["state"] == "succeeded"
    assert w.project.job(job["id"])["result_ids"] == [summary["id"]]
    info = summary["care_planaria"]
    assert info["series"] == 1
    assert info["sample"]["source_shape_zyx"] == [16, 20, 23]
    assert info["sample"]["crop_zyx_half_open"] == [[4, 12], [3, 19], [5, 21]]
    assert info["sample"]["output_geometry"]["unit"] == "um"
    np.testing.assert_allclose(
        np.asarray(info["sample"]["output_geometry"]["affine"])[:3, 3], [3.75, 3.66, 11.2]
    )
    assert info["layers"]["raw"]["measured"] is True
    assert all(info["layers"][field]["measured"] is False for field in ("image", "scale"))
    assert info["restoration"]["valid_for_measured_intensity"] is False
    # Retained encoded artifact identity and numerical voxel identity serve different purposes.
    assert info["restoration"]["scale_zyx_sha256"] != summary["arrays"]["scale"]["sha256"]
    binding = {"result_id": summary["id"], "revision_hash": summary["revision_hash"]}
    default = w.execute("result_view", {"result_id": summary["id"]})
    assert default["field"] == "image" and default["index"] == 4 and default["native_z_index"] == 8
    for field, layer in care.LAYERS.items():
        view = w.execute("result_view", {**binding, "field": field, "axis": "z", "index": 2})
        assert view["label_image"] is None and view["shape"] == [8, 16, 16]
        assert canonical_json(view["geometry"]) == canonical_json(info["sample"]["output_geometry"])
        assert view["origin_zyx"] == [4, 3, 5] and view["native_z_index"] == 6
        assert view["field"] == field and view["basis"] == layer["role"]
        assert view["unit"] == layer["unit"] and view["measured"] is layer["measured"]
        assert view["source_id"] == request["source_id"]
        assert view["source_sha256"] == request["source_sha256"]
        assert view["series"] == request["series"] and view["selection"] == request["selection"]
        assert view["result_id"] == binding["result_id"]
        assert view["revision_hash"] == binding["revision_hash"]
    for changes, message in (
        ({"axis": "x"}, "native XY"),
        ({"index": 8}, "plane index"),
        ({"field": "labels"}, "intensity layer"),
        ({"label_field": "raw"}, "no label fields"),
        ({"revision_hash": "e" * 64}, "revision changed"),
        ({"revision_hash": None}, "revision changed"),
    ):
        with pytest.raises(ValueError, match=message):
            w.execute("result_view", {**binding, **changes})
    with pytest.raises(ValueError, match="revision changed"):
        w.execute("result_view", {"result_id": summary["id"], "field": "scale"})

    def unavailable(**kwargs):
        pytest.fail("Cold readback tried to access the optional model or runtime")

    monkeypatch.setattr(setup, "installed_inputs", unavailable)
    reopened = ResearchProject(w.project.root)
    record = reopened.result(summary["id"])
    care.validate_source(record, reopened.source(request["source_id"], verify=True))
    care.validate_project_arrays(reopened, record)
    for field, expected in (("image", stub["location"]), ("scale", stub["scale"]), ("raw", raw)):
        values, grid, layer = care.load_intensity_layer(
            reopened, record["id"], record["revision_hash"], field
        )
        np.testing.assert_array_equal(values, expected)
        assert (
            not values.flags.writeable
            and canonical_json(grid) == canonical_json(summary["geometry"])
            and layer == info["layers"][field]
        )
    with pytest.raises(ValueError, match="revision"):
        care.load_intensity_layer(reopened, record["id"], "e" * 64, "scale")


@pytest.mark.parametrize(
    "changes, message",
    [
        ({"planaria_nuclear_confirmed": 1}, "Confirm"),
        ({"planaria_nuclear_confirmed": False}, "Confirm"),
        ({"source_sha256": "e" * 64}, "fingerprint"),
        ({"series": 0}, "native Planaria Z series"),
        ({"selection": {"x": 8}}, "outside"),
        ({"selection": {"width": 15}}, "multiples of 8"),
        ({"selection": {"t": 2}}, "CARE t"),
        ({"selection": {"level": 1}}, "native level"),
        ({"selection": {"z_stop": 20}}, "outside"),
        ({"checkpoint_path": "/untrusted.zip"}, "request fields"),
    ],
)
def test_rejects_inexact_requests(scene, changes, message):
    w, request, _ = scene
    fixed = {**request, **changes}
    if "selection" in changes:
        fixed["selection"] = {**request["selection"], **changes["selection"]}
    with pytest.raises(ValueError, match=message):
        care.resolve(w, fixed)
    assert not w.project.list_results()


def test_job_identity_and_late_cancellation_prevent_publication(scene, stub, monkeypatch):
    w, request, _ = scene
    wrong = w.project.submit(
        "other", {"source_id": request["source_id"], "task_request": request}, "wrong"
    )
    with pytest.raises(PermissionError, match="matching manual"):
        w.execute(care.OPERATION, request, job_id=wrong["id"])
    with pytest.raises(PermissionError, match="manual confirmation"):
        submit_job(w, request, "agent-care", care.OPERATION, owner={"agent": "broad-grant"})

    job = _submit(w, request)
    with pytest.raises(PermissionError, match="matching manual"):
        w.execute(
            care.OPERATION,
            {**request, "selection": {**request["selection"], "c": 0}},
            job_id=job["id"],
        )

    original = w.project.save_result

    def cancelled_in_staging(**kwargs):
        # Simulate a cancellation after the scientific result is ready but before commit.
        assert cancel_job(w.project, job["id"])["cancel_requested"]
        return original(**kwargs)

    monkeypatch.setattr(w.project, "save_result", cancelled_in_staging)
    with pytest.raises(InterruptedError, match="cancelled"):
        run_job(w, job["id"])
    assert not w.project.list_results()
    assert w.project.job(job["id"])["result_ids"] == []
    assert w.project.job(job["id"])["state"] == "cancelled"


def test_rejects_corrupted_layer_provenance_and_grid(scene, stub):
    w, request, _ = scene
    summary = run_job(w, _submit(w, request)["id"])["result"]
    record = w.project.result(summary["id"])
    arrays = {
        field: w.project.load_array(descriptor) for field, descriptor in record["arrays"].items()
    }

    with pytest.raises(ValueError, match="Laplace"):
        care.validate_arrays(record, {**arrays, "scale": np.zeros_like(arrays["scale"])})
    with pytest.raises(ValueError, match="numerical receipt"):
        care.validate_arrays(record, {**arrays, "image": arrays["scale"]})

    corrupted = deepcopy(record)
    corrupted["provenance"]["measurement_channels"] = [request["selection"]["c"]]
    with pytest.raises(ValueError, match="raw measurements"):
        care.validate_record(corrupted)
    corrupted = deepcopy(record)
    corrupted["provenance"]["care_planaria"]["runtime"]["base_libraries_sha256"] = "e" * 64
    with pytest.raises(ValueError, match="unapproved"):
        care.validate_record(corrupted)
    corrupted = deepcopy(record)
    corrupted["provenance"]["selection"]["x"] -= 1
    with pytest.raises(ValueError, match="geometry"):
        care.validate_record(corrupted)

    changed_native_source = deepcopy(w.project.source(request["source_id"]))
    changed_native_source["metadata"]["levels"][0]["calibration"]["spacing"][0] *= 2
    with pytest.raises(ValueError, match="native crop"):
        care.validate_source(record, changed_native_source)


def test_context_reviewed_export_and_portable_study(scene, stub, tmp_path):
    w, request, raw = scene
    summary = run_job(w, _submit(w, request)["id"])["result"]
    result_id, revision = summary["id"], summary["revision_hash"]
    binding = {"result_id": result_id, "revision_hash": revision}
    context = w.execute("describe_result", binding)
    assert context["method_label"] == "CARE Planaria restoration"
    assert context["replay"]["status"] == "unsupported"
    assert any(
        field["source"] == "provenance.intensity_layers.raw.measured" and field["value"] is True
        for field in context["settings"]
    )
    assert any(field["value"] == spec.ARCHIVE_SHA256 for field in context["model"])
    assert str(tmp_path) not in json.dumps(context)

    destination = tmp_path / "reviewed"
    with pytest.raises(ValueError, match="Review this exact"):
        export_research_result(w.project, result_id, revision, destination)
    w.project.review(result_id, revision, "reviewed")
    published = export_research_result(w.project, result_id, revision, destination)
    assert published["result_id"] == result_id and published["revision_hash"] == revision
    methods = (destination / "methods.md").read_text()
    assert "Laplace scale" in methods and spec.ARCHIVE_SHA256 in methods
    export = json.loads((destination / "result.json").read_text())
    assert export["intensity_layers"] == care.LAYERS
    assert not export["raw_source_included"]
    for field, expected in (("image", stub["location"]), ("scale", stub["scale"]), ("raw", raw)):
        np.testing.assert_array_equal(np.load(destination / (field + ".npy")), expected)
        with tifffile.TiffFile(destination / (field + ".ome.tif")) as tiff:
            np.testing.assert_array_equal(tiff.asarray(), expected)
            assert tiff.series[0].axes == "ZYX"
            ome = ElementTree.fromstring(tiff.ome_metadata)
            description = json.loads(ome.findtext("./{*}Image/{*}Description"))
            assert (
                description["field"] == field and description["unit"] == care.LAYERS[field]["unit"]
            )
            assert description["revision_hash"] == revision
            assert description["selection"] == request["selection"]
            assert canonical_json(description["geometry"]) == canonical_json(summary["geometry"])

    archive = tmp_path / "care.loci"
    export_project(w.project, archive)
    reopened = import_project(archive, tmp_path / "restored-study")
    assert reopened.review_state(result_id)["disposition"] == "reviewed"
    stored = reopened.result(result_id)
    assert stored["revision_hash"] == revision and stored["arrays"] == summary["arrays"]


@pytest.mark.parametrize("result_scope", ["granted-sources", "pinned-recipes"])
def test_broad_agent_cannot_read_export_or_correct_care(scene, stub, tmp_path, result_scope):
    from test_agent_policy import specification
    from test_agent_review import DISCLOSURES

    from loci_engine.agent_policy import load_policy, write_policy
    from loci_engine.research_mcp import PolicyAgent

    w, request, raw = scene
    summary = run_job(w, _submit(w, request)["id"])["result"]
    result_id, revision = summary["id"], summary["revision_hash"]
    source = w.project.source(request["source_id"])
    recipe_request = {
        "source_id": source["id"],
        "selection": request["selection"],
        "recipe": {
            "segmentation": {"method": "components", "threshold": 1},
            "measurement_channels": [1],
        },
    }
    grant = specification(w, source, recipe_request, tmp_path, disclosures=DISCLOSURES)
    grant["sources"][0].update(
        t=[0, 1],
        c=[0, 1],
        z=list(range(16)),
        measurement_channels=[0, 1],
        crop={"x": 0, "y": 0, "width": 23, "height": 20},
    )
    grant["remote_grants"] = []
    grant["experimental_recipes"] = []
    grant["delegation"] = {
        "id": "b" * 32,
        "client_id": "care-test-agent",
        "expires_at": None,
        "result_scope": result_scope,
    }
    policy = tmp_path / "agent-policy.json"
    write_policy(policy, w.project, grant)
    agent = PolicyAgent(load_policy(policy))
    w.project.review(result_id, revision, "reviewed")
    with pytest.raises(PermissionError, match="different policy or session"):
        agent.job_status(w.project.list_jobs()[0]["id"])
    with pytest.raises(PermissionError, match="CARE restoration"):
        agent.result(result_id)
    with pytest.raises(PermissionError, match="CARE restoration"):
        agent.result_view(result_id)
    with pytest.raises(PermissionError, match="CARE restoration"):
        agent.export_result(result_id, revision, "approved-result")
    assert not (tmp_path / "approved-result").exists()
    with pytest.raises(ValueError, match="immutable"):
        w.execute(
            "correct_result", {"result_id": result_id, "revision_hash": revision, "operations": []}
        )

    # Even a generic lineage child with its own permitted recipe cannot
    # expose the CARE input through a broader result or export permission.
    validated = w.validate_recipe(recipe_request)
    child = w.project.save_result(
        source_id=source["id"],
        parent_id=result_id,
        kind="legacy-child",
        arrays={"image": raw},
        provenance={
            "selection": request["selection"],
            "geometry": summary["geometry"],
            "recipe": validated["recipe"],
            "recipe_sha256": validated["recipe_sha256"],
            "runtime": grant["runtimes"][0],
            "measurement_channels": [1],
            "measurements": [],
        },
    )
    with pytest.raises(PermissionError, match="CARE restoration"):
        agent.result(child["id"])


def test_setup_methods_accept_only_native_chooser_shape(tmp_path, monkeypatch):
    monkeypatch.setenv("LOCI_MODEL_HOME", str(tmp_path))
    result = dispatch_research("research_care_planaria_status", {})
    assert set(result) == {
        "model_id",
        "platform_supported",
        "runtime_ready",
        "model_ready",
        "ready",
    }
    assert not result["ready"] and str(tmp_path) not in json.dumps(result)
    for request in ({}, {"archive_path": False}, {"path": str(tmp_path / "archive.zip")}):
        with pytest.raises(ValueError):
            dispatch_research("research_care_planaria_install", request)
    with pytest.raises(ValueError):
        dispatch_research("research_care_planaria_status", {"archive_path": str(tmp_path)})


def test_independent_publisher_region_arrays_survive_study_reopen(tmp_path, monkeypatch):
    """Opt-in published input and prior independent TensorFlow C output; no inference."""
    source_tiff = os.environ.get("LOCI_CARE_QA_SOURCE_TIFF")
    reference_dir = os.environ.get("LOCI_CARE_QA_REGION_REFERENCE")
    if not source_tiff or not reference_dir:
        pytest.skip(
            "Set LOCI_CARE_QA_SOURCE_TIFF and LOCI_CARE_QA_REGION_REFERENCE for source replay"
        )
    reference = Path(reference_dir)
    archived = json.loads((reference / "receipt.json").read_text())
    assert archived["original_file_sha256"] == spec.DEMO_TIFF_SHA256
    assert archived["receipt"]["restoration"]["output_bzyxc_sha256"] == (
        "ef6c1c9a215188e4aa26e387dd65c60ffd6cf090aa971171f14ac5b1a6431824"
    )
    independent = np.load(reference / "upstream_bzyx2.npy", allow_pickle=False)
    # The NumPy file wraps the raw TensorFlow C output in an NPY header.
    assert independent.shape in {(1, 16, 72, 104, 2), (16, 72, 104, 2)}
    independent = independent.reshape(16, 72, 104, 2)
    native = tifffile.imread(source_tiff)[5:21, 368:440, 529:633]

    @contextmanager
    def installed_inputs(*, cancel_check):
        cancel_check()
        yield None, None

    def use_archived_outputs(volume, archive, runtime, **kwargs):
        kwargs["cancel_check"]()
        np.testing.assert_array_equal(volume, native)
        assert kwargs["origin_zyx"] == (5, 368, 529)
        assert kwargs["source_geometry"].unit == "pixel"
        location = np.load(reference / "location.npy", allow_pickle=False)
        scale = np.load(reference / "scale.npy", allow_pickle=False)
        return backend.CarePlanariaRestoration(location, scale, archived["receipt"])

    monkeypatch.setattr(setup, "installed_inputs", installed_inputs)
    monkeypatch.setattr(backend, "run_care_planaria_region", use_archived_outputs)
    project = ResearchProject.create(tmp_path / "care-public", "Publisher Planaria crop")
    w = Workbench(project)
    try:
        source = w.import_native(source_tiff)
        assert source["sha256"] == spec.DEMO_TIFF_SHA256
        request = {
            "source_id": source["id"],
            "source_sha256": source["sha256"],
            "series": 0,
            "planaria_nuclear_confirmed": True,
            "selection": {
                "level": 0,
                "t": 0,
                "c": 0,
                "z": 5,
                "z_stop": 21,
                "x": 529,
                "y": 368,
                "width": 104,
                "height": 72,
            },
        }
        result = run_job(w, _submit(w, request)["id"])["result"]
    finally:
        w.close()

    reopened = ResearchProject(project.root)
    for field, expected in (
        ("image", independent[..., 0]),
        ("scale", independent[..., 1]),
        ("raw", native),
    ):
        observed, geometry, layer = care.load_intensity_layer(
            reopened, result["id"], result["revision_hash"], field
        )
        np.testing.assert_array_equal(observed, expected)
        assert geometry["unit"] == "pixel"
        assert layer["measured"] is (field == "raw")
    assert int(native.sum(dtype=np.uint64)) == 61_750_704
