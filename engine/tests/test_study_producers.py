"""Study object-area settings on synthetic producer receipts, without model runtimes."""

from copy import deepcopy
from types import SimpleNamespace

import numpy as np
import pytest
import test_instanseg_workbench as instanseg
import test_livecell_native as livecell
import test_microsam_workbench as microsam
import test_plantseg_workbench as plantseg
import test_research_cellpose as cellpose
import test_research_training as training
import test_stardist2d_workbench as stardist
import test_tapenade_workbench as tapenade
import tifffile
from test_instanseg_workbench import scene as scene
from test_research_training import bench as bench

from loci_engine import model_packages, training_config, training_models
from loci_engine.experiment_intensity import _method
from loci_engine.research_jobs import run_job, submit_job
from loci_engine.study_producers import study_model_settings


def identity(p):
    original = deepcopy(p)
    settings = study_model_settings(p)
    assert p == original and p.keys() == settings.keys()
    return _method(settings)["sha256"]


def assert_matching_fields(a, b):
    assert _method(a)["sha256"] != _method(b)["sha256"]
    assert identity(a) == identity(b)


def assert_distinct(p, *changes):
    expected = identity(p)
    for path, value in changes:
        changed = deepcopy(p)
        target = changed
        *keys, last = path.split(".")
        for key in keys:
            target = target[int(key) if isinstance(target, list) else key]
        target[last] = value
        assert identity(changed) != expected, path


def image(shift=0, shape=(36, 40)):
    pixels = np.arange(np.prod(shape), dtype=np.uint16).reshape(shape) + shift
    pixels.setflags(write=False)
    return pixels


@pytest.mark.parametrize("name", ["stardist2d", "tapenade"])
def test_automatic_percentile_window_and_explicit_stardist_controls(name):
    def field(shift):
        if name == "stardist2d":
            _, receipt = stardist.test_double(
                image(shift),
                model_id=stardist.backend.MODEL_ID,
                prob_thresh=0.5,
                nms_thresh=0.4,
                cancel_check=lambda: None,
            )
        else:
            _, receipt = tapenade.test_double(
                image(shift, (16, 32, 32)), (0.7,) * 3, cancel_check=lambda: None
            )
        return {name: receipt}

    a, b = field(0), field(40)
    assert_matching_fields(a, b)
    assert_distinct(
        a,
        (f"{name}.weights_sha256", "0" * 64),
        (f"{name}.runtime_files_sha256", "1" * 64),
        (f"{name}.parameters.prob_thresh", 0.6),
        (f"{name}.parameters.nms_thresh", 0.3),
        (f"{name}.parameters.normalization", "fixed"),
        (f"{name}.parameters.seed", 1),
        (f"{name}.parameters.future", {"percentile_window": [1, 2]}),
    )
    if name == "tapenade":
        assert_distinct(a, ("tapenade.parameters.spacing_um_zyx", [0.8, 0.7, 0.7]))


def test_instanseg_preserves_both_layer_contracts_and_ordered_inputs(scene, monkeypatch):
    wb, request, _ = scene
    monkeypatch.setattr(instanseg.backend, "run_instanseg", instanseg.synthetic_inference)

    def field(t):
        req = {**request, "selection": {**request["selection"], "t": t}}
        job = submit_job(wb, req, f"pair-{t}", "instanseg_segment")
        pair = run_job(wb, job["id"])["result"]["instanseg_pair"]
        return wb.project.result(pair["cells"])["provenance"]

    a, b = field(0), field(1)
    for layer in b["instanseg"]["compartments"].values():
        layer.update(
            sha256="0" * 64,
            instance_count=0,
            foreground_pixels=0,
            min_instance_id=None,
            max_instance_id=None,
        )
    assert_matching_fields(a, b)
    assert_distinct(
        a,
        ("instanseg_layer", "nuclei"),
        ("measurement_channels", [2, 1]),
        ("channel_metadata.channels.0.name", "alternate"),
        ("instanseg.parameters.percentile_bounds", [1, 99]),
        ("instanseg.parameters.acquisition_pixel_size_um", [0.4, 0.4]),
        ("instanseg.compartments.cells.output_channel", 0),
        ("instanseg.compartments.nuclei.id_namespace", "shared"),
        ("instanseg.runtime.autocast", True),
    )


def test_instanseg_study_retains_original_inputs_after_remeasuring_reporters(scene, monkeypatch):
    from loci_engine.workbench import _study_measurement_records

    wb, request, _ = scene
    monkeypatch.setattr(instanseg.backend, "run_instanseg", instanseg.synthetic_inference)
    job = submit_job(wb, request, "original-pair", "instanseg_segment")
    pair = run_job(wb, job["id"])["result"]["instanseg_pair"]
    parent = wb.project.result(pair["cells"])
    child = wb.execute(
        "remeasure_labels",
        {
            "result_id": parent["id"],
            "revision_hash": parent["revision_hash"],
            "measurement_channels": [1],
        },
    )["result"]

    def identity(result_id):
        rows, _ = _study_measurement_records(wb.project, [result_id], "study", provisional=True)
        return rows[0]["producer_identity"]

    assert identity(child["id"]) == identity(parent["id"]) != identity(pair["nuclei"])


def test_microsam_box_location_and_mask_scores_vary_across_fields():
    def field(shift):
        mask = microsam._double(image(shift), [2 + shift, 2, 30, 30], lambda: None)
        return {"microsam": mask.receipt}

    a, b = field(0), field(5)
    b["microsam"].update(
        uint8_sha256="1" * 64, mask_sha256="2" * 64, foreground_pixels=18, predicted_iou=0.7
    )
    assert_matching_fields(a, b)
    assert_distinct(
        a,
        ("microsam.threshold_logits", 0.1),
        ("microsam.prompt.kind", "point"),
        ("microsam.multimask_output", True),
        ("microsam.runtime.sam_source_sha256", "1" * 64),
    )


def test_livecell_sample_statistics_preserve_decoding_controls():
    def field(scale):
        raw = image().astype(np.uint8) // scale
        raw.setflags(write=False)
        return {"livecell": livecell.fake_inference(raw, cancel_check=lambda: None)[1]}

    a, b = field(1), field(2)
    assert_matching_fields(a, b)
    assert_distinct(
        a,
        ("livecell.parameters.probability_threshold", 0.8),
        ("livecell.parameters.minimum_size_pixels", 30),
        ("livecell.parameters.mean", 12),
    )


def test_plantseg_nested_grid_and_background_policy():
    raw = image(shape=(36, 74, 76))
    spacing = plantseg.boundary.DS2_SPACING
    prediction = plantseg.predict(raw, spacing, lambda: None)
    cells = plantseg.decode(
        prediction, raw, spacing_zyx_um=spacing, crop_zyx=plantseg.CROP, cancel_check=lambda: None
    )
    a = {"plantseg": {"schema": "loci.plantseg-study/v1", "decoder": cells.receipt}}
    b = deepcopy(a)
    decoder = b["plantseg"]["decoder"]
    decoder.update(
        labels_sha256="1" * 64,
        raw_crop_sha256="2" * 64,
        object_count=4,
        background_component=7,
        background_corners_of_eight=5,
    )
    decoder["boundary"].update(raw_sha256="3" * 64, boundary_sha256="4" * 64)
    decoder["boundary"]["normalization"].update(mean=12.0, std=2.0)
    assert_matching_fields(a, b)
    assert_distinct(
        a,
        ("plantseg.decoder.boundary.normalization.basis", "local"),
        ("plantseg.decoder.boundary.grid.spacing_zyx_um", [0.235, 0.075, 0.075]),
        ("plantseg.decoder.boundary.weights_sha256", "0" * 64),
        ("plantseg.decoder.watershed.threshold", 0.6),
        ("plantseg.decoder.multicut.beta", 0.4),
        ("plantseg.decoder.background_policy", "other"),
    )


def test_cellpose_memory_observations_are_not_execution_options():
    a = {
        "segmentation": {"method": "cellpose", "count": 2},
        "settings": cellpose._request("example")["settings"],
        "runtime": {"cellpose": cellpose._inference(image()).runtime},
    }
    a["settings"]["device"] = "cuda"
    runtime = a["runtime"]["cellpose"]
    runtime.update(requested_device="cuda", resolved_device="cuda")
    runtime["memory_preflight"]["observations"] = [
        {"device": "cuda", "available": True, "available_bytes": 5000, "total_bytes": 10000}
    ]
    runtime["windows_cuda"] = {"precision": "float32", "peak_allocated_bytes": 3000}
    b = deepcopy(a)
    preflight = b["runtime"]["cellpose"]["memory_preflight"]
    preflight["required_bytes"] += 100
    preflight["observations"][0]["available_bytes"] = 4500
    b["runtime"]["cellpose"]["windows_cuda"]["peak_allocated_bytes"] += 42
    assert_matching_fields(a, b)
    assert_distinct(
        a,
        ("settings.cellprob_threshold", 0.5),
        ("settings.normalize", False),
        ("runtime.cellpose.model.sha256", "a" * 64),
        ("runtime.cellpose.resolved_device", "mps"),
        ("runtime.cellpose.inference_scale", 0.5),
        ("runtime.cellpose.memory_preflight.reservation", True),
        ("runtime.cellpose.windows_cuda.precision", "float16"),
    )


def test_trained_cell_prediction_keeps_the_transform_and_model(bench, tmp_path, monkeypatch):
    card = {"weights_sha256": "a" * 64, "plan_sha256": "b" * 64, "config": training_config.DEFAULTS}
    model = {"id": "1" * 32, "digest": "c" * 64, "card": card}
    monkeypatch.setattr(training_models.runs, "verified_model", lambda *_: (model, None, None))
    monkeypatch.setattr(training_models.runs, "model_record", lambda *_: model)
    monkeypatch.setattr(
        training_models,
        "create_predictor",
        lambda *a, **kw: lambda raw, check: (raw > 900).astype("uint32"),
    )

    def field(x):
        path = tmp_path / f"{x}.tif"
        tifffile.imwrite(path, image(x))
        src = bench.import_native(str(path))
        request = {
            "source_id": src["id"],
            "source_sha256": src["sha256"],
            "selection": {"x": x, "y": 0, "height": 36, "width": 32},
            "model_id": model["id"],
            "weights_sha256": card["weights_sha256"],
            "measurement_channels": [0],
            "working_bytes": 512 * 1024**2,
        }
        if x == 0:
            request["measure_now"] = True
        else:
            preview = bench.execute("training_predict", request)
            request["preview_sha256"] = preview["preview_sha256"]
        saved = training.start(bench, request, "training_save")
        return bench.project.result(saved["result"]["id"])["provenance"]

    a, b = field(0), field(2)
    assert a["cell_model"]["prediction_sha256"] != b["cell_model"]["preview_sha256"]
    assert identity(a) == identity(b)
    assert_distinct(
        a,
        ("model.sha256", "d" * 64),
        ("cell_model.detection.foreground_threshold", 0.55),
        ("cell_model.transform", "alternate"),
        ("cell_model.input.mapping.channel", 1),
        ("cell_model.input.geometry.unit", "um"),
        ("cell_model.inference", {"downsample": 2}),
        ("cell_model.schema", "new-schema"),
    )


def test_managed_model_preserves_fixed_normalization_and_user_threshold():
    def field(shift, width=16, **kwargs):
        package = SimpleNamespace(
            input_yx=(8, 8),
            halo_yx=(0, 0),
            padding="edge",
            input=SimpleNamespace(id="in"),
            output=SimpleNamespace(id="out", shape=(1, 1, 8, 8)),
            preprocessing=model_packages._operations(
                [{"id": "zero_mean_unit_variance", "kwargs": kwargs}], "preprocessing"
            ),
            postprocessing=(),
        )
        session = SimpleNamespace(run=lambda outputs, inputs: [np.zeros((1, 1, 8, 8), np.float32)])
        _, steps = model_packages._tiled_inference(package, session, image(shift, (1, 1, 8, width)))
        return {
            "model": {"schema_version": model_packages.PACKAGE_SCHEMA, "sha256": "a" * 64},
            "source_scale": {"mode": "override", "source_geometry": {"scale_yx": [0.5, 0.5]}},
            "preprocessing": steps,
            "segmentation": {"method": "components", "threshold": 0.5},
        }

    a, b = field(0), field(5, width=24)
    assert_matching_fields(a, b)
    assert_distinct(
        a,
        ("segmentation.threshold", 0.6),
        ("source_scale.source_geometry.scale_yx", [0.7, 0.7]),
        ("preprocessing.0.recorded_tiles.1.operations.0.eps", 0.001),
    )
    assert identity(field(0, mean=[2], std=[3])) != identity(field(0, mean=[3], std=[3]))


def test_unknown_producer_is_unchanged():
    p = {"other": {"mean": 1, "sha256": "a" * 64, "parameters": {"percentile_window": [1, 5]}}}
    assert study_model_settings(p) is p
