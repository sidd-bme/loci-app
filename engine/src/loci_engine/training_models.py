"""Native-grid evaluation, explicit model adoption and repeatable inference."""

from __future__ import annotations

import math
import uuid

import numpy as np

from . import training_runs as runs
from .quantitative import (
    MAX_WORKING_BYTES,
    integer,
    measure_objects,
    measurement_channels,
    segment_scalar,
)
from .research_project import checked_id, timestamp
from .training_comparison import rank_fields, summarize_fields
from .training_config import (
    CPSAM,
    DECODER,
    TRANSFORM,
    adapter,
    budget,
    digest,
    exact_keys,
    pretrained_contract,
    settings,
)
from .training_dataset import (
    bound_pair,
    checked,
    display_name,
    get_document,
    load_dataset,
    scalar_input,
    seal,
)
from .training_files import identifier, load_json
from .training_graph import create_session
from .training_metrics import field_scores
from .training_pixels import infer, normalize, pixel_hash
from .training_preview import layers
from .workbench import result_summary, runtime_record

REVIEW = "training_review"
REVIEW_SCHEMA = "loci.training-review/v1"
PREVIEW_SCHEMA = "loci.private-model-preview/v1"
APPLY = {
    "model_id",
    "weights_sha256",
    "source_id",
    "source_sha256",
    "selection",
    "measurement_channels",
    "working_bytes",
}


def transfer_identity(config):
    """Bind the exact frozen backbone and CPU readout to masks and comparisons."""
    if config["architecture"] != CPSAM:
        return {}
    from . import training_cpsam_ort as ort

    pinned = pretrained_contract()
    if digest(config.get("pretrained")) != digest(pinned):
        raise ValueError("The selected starting checkpoint changed")
    return {
        "pretrained": pinned,
        "inference": {
            "provider": "CPUExecutionProvider",
            "onnx": ort._import_onnx().__version__,
            "onnxruntime": ort._import_onnxruntime().__version__,
            "opset": ort.ONNX_OPSET_VERSION,
            "intra_threads": ort.INTRA_THREADS,
            "patch_size": config["patch_size"],
            "downsample": config["downsample"],
            "diameter_px": config["diameter_px"],
        },
    }


def tile_predictor(config, weights, *, check=None):
    if config["architecture"] == CPSAM:
        from .training_cpsam_data import original
        from .training_cpsam_ort import create_predictor as transfer_predictor

        if config.get("pretrained") != pretrained_contract():
            raise ValueError("Check the Cellpose-SAM identity before inference")
        return transfer_predictor(original(check=check), weights, check=check)
    session = create_session(config["architecture"], weights, patch_size=config["patch_size"])
    return lambda x: session.run(["logits"], {"image": x})[0]


def create_predictor(config, weights, *, check=None):
    forward = tile_predictor(config, weights, check=check)

    def predict(image, check=None):
        return infer(image, config, forward, check)

    return predict


def _context(wb, run_id):
    project = wb.project
    run = runs.get_run(project, run_id)
    spec = run["plan"]["spec"]
    data = load_dataset(project, spec["dataset_id"], spec["dataset_sha256"])
    receipt = runs.return_record(project, run)
    plan = load_json(runs.location(project, run_id) / "worker-plan.json")
    weights = runs.verify_return(
        plan, receipt["result"], runs.output(project, run_id) / "weights.safetensors"
    )
    if plan["sampler"] != run["plan"]["sampler"]:
        raise ValueError("The model does not match the approved field sampling order")
    if plan["config"] != spec["config"] or plan["split_digest"] != data["split"]["digest"]:
        raise ValueError("The model no longer matches its dataset")
    return run, data, receipt, weights


def _require_inference_budget(config, shape, allowance, channels=0):
    pixels = math.prod(shape)
    # Predictions always use the local CPU adapter, including for CUDA-trained
    # weights. Reserve the encoder plus one tile, not a second device copy.
    inference = budget({**config, "batch_size": 1, "device": "cpu"}, *shape, 1)[
        "peak_estimate_bytes"
    ]
    needed = max(inference, pixels * (192 + 8 * channels))
    if needed > allowance:
        raise ValueError(
            f"This preview needs an estimated {math.ceil(needed / 1024**2)} MiB. "
            "Increase the inference allowance or select a smaller native region."
        )
    return needed


def _baseline(wb, run, option):
    if option == "parent":
        model_id = run["plan"]["spec"]["base_model_id"]
        if model_id is None:
            raise ValueError("A scratch training run has no parent model")
        model, weights, _ = runs.verified_model(wb.project, model_id)
        config = model["card"]["config"]
        predictor = create_predictor(config, weights)

        def parent(x, geometry, check):
            _require_inference_budget(config, x.shape, MAX_WORKING_BYTES)
            return predictor(x, check)

        return parent
    if option in {"brightfield_dark", "brightfield_bright"}:
        from .transmitted_light import segment_transmitted

        diameter = run["plan"]["spec"]["config"]["diameter_px"]
        if not 6 <= diameter <= 256:
            raise ValueError("The built-in brightfield baseline supports 6 to 256 px")
        config = {
            "method": "transmitted_light",
            "modality": "brightfield",
            "polarity": option.removeprefix("brightfield_"),
            "diameter_px": diameter,
            "sensitivity": 0,
            "exclude_border": False,
            "add_seeds": [],
            "remove_seeds": [],
        }

        def transmitted(x, geometry, check):
            if check:
                check()
            labels, _, _ = segment_transmitted(x, geometry, config, working_bytes=MAX_WORKING_BYTES)
            return labels.astype(np.uint32, copy=False)

        return transmitted
    if option not in {"dark", "bright"}:
        raise ValueError("Choose a brightfield, Otsu or parent comparison")

    def otsu(x, geometry, check):
        if check:
            check()
        spacing = geometry.orthogonal_spacing()
        minimum = run["plan"]["spec"]["config"]["min_area_px"] * math.prod(spacing)
        labels, _ = segment_scalar(
            x,
            geometry,
            {"method": "components", "threshold": "otsu", "polarity": option, "min_size": minimum},
            working_bytes=MAX_WORKING_BYTES,
        )
        return labels.astype(np.uint32, copy=False)

    return otsu


def compare_masks(predict, baseline, x, binding, check):
    from .research_annotation_evaluation import _geometry

    if baseline is None:
        return predict(x, check)
    return predict(x, check), baseline(x, _geometry(binding["geometry"]), check)


def comparison_predictors(wb, run, config, weights, option, check=None):
    if option == "unadapted":
        if config["architecture"] != CPSAM:
            raise ValueError("Choose a Cellpose-SAM adaptation to compare the original readout")
        from .training_cpsam_comparison import pair

        return pair(config, weights, check), None
    return create_predictor(config, weights, check=check), _baseline(wb, run, option)


def _field_score(wb, dataset, row, config, predict, baseline, check):

    if row["split"] == "test":
        raise ValueError("Sealed test images are unavailable during development")
    x, y = bound_pair(wb, dataset, row, check=check)
    _require_inference_budget(config, x.shape, MAX_WORKING_BYTES)
    binding = dataset["bindings"][row["id"]]
    current, previous = compare_masks(predict, baseline, x, binding, check)
    descriptor = np.histogram(normalize(x, 1), bins=8, range=(0.0, 1.0))[0].astype(np.float64)
    scored = {k: row[k] for k in ("id", "group", "split", "reference")} | {
        "metrics": field_scores(y, current, check=check),
        "baseline": field_scores(y, previous, check=check),
        "minutes": binding["minutes"],
        "descriptor": (descriptor / descriptor.sum()).tolist(),
    }
    return scored, (x, y, current, previous)


def comparison_config(run, request):
    config = run["plan"]["spec"]["config"]
    if "decoder" not in request:
        return config
    exact_keys(request["decoder"], {"foreground_threshold", "min_area_px"}, "Detection settings")
    return settings({**config, **request["decoder"]})


def compare(wb, request, job_id, guard):
    keys = {"run_id", "weights_sha256", "baseline", "scope"}
    exact_keys(
        request, keys | ({"decoder"} if "decoder" in request else set()), "Compare trained model"
    )

    def check():
        runs._check_job(wb.project, job_id, guard)

    check()
    run, data, receipt, weights = _context(wb, request["run_id"])
    if receipt["result"]["model"]["sha256"] != request["weights_sha256"]:
        raise ValueError("This comparison requires the exact selected weights")
    config = comparison_config(run, request)
    predict, baseline = comparison_predictors(wb, run, config, weights, request["baseline"], check)
    if request["scope"] not in ("development", "validation"):
        raise ValueError("Choose development or validation fields")
    rows = [
        r
        for r in data["split"]["rows"]
        if r["split"] != "test"
        and (request["scope"] == "development" or r["split"] == "validation")
    ]
    if not rows:
        raise ValueError("No validation fields. Choose the exploratory development comparison")
    scored = []
    hashes = {}
    for i, row in enumerate(rows, 1):
        check()
        scores, grids = _field_score(wb, data, row, config, predict, baseline, check)
        hashes[row["id"]] = [pixel_hash(a) for a in grids[2:]]
        del grids
        scored.append(scores)
        wb.project.update_job(job_id, expected_state="running", progress=i / (1 + len(rows)))
    record = seal(
        {
            "schema": REVIEW_SCHEMA,
            "run_id": run["id"],
            "run_sha256": run["digest"],
            "receipt_sha256": receipt["digest"],
            "request": request,
            "rows": scored,
            "hashes": hashes,
            "scored_at": timestamp(),
            "engine": {**runtime_record(), **transfer_identity(config)},
        }
    )

    def publish():
        runs._validate_links(wb, data, check)

    doc = wb.project.put_document(
        REVIEW, job_id, record, expected_revision=0, publication_guard=publish
    )
    runs.update_done(wb.project, job_id)
    return review_summary(doc, config["seed"])


def review_summary(doc, seed):
    record = checked(doc["data"], REVIEW_SCHEMA)
    rows = record["rows"]
    return {
        "id": doc["id"],
        "run_id": record["run_id"],
        "digest": record["digest"],
        "scored_at": record["scored_at"],
        "request": record["request"],
        "summary": summarize_fields(rows),
        "priorities": rank_fields(rows, seed=seed),
        "fields": [{k: v for k, v in r.items() if k != "descriptor"} for r in rows],
    }


def saved_review(project, request):
    doc = get_document(project, REVIEW, request["review_id"])
    record = checked(doc["data"], REVIEW_SCHEMA)
    if record["digest"] != identifier(request["review_sha256"], 64):
        raise ValueError("Comparison changed. Refresh and inspect it again")
    return record


def review_view(wb, request, *, detail=False):
    exact_keys(request, {"review_id", "review_sha256", "field_id"}, "Compare a field")
    record = saved_review(wb.project, request)
    key = checked_id(request["field_id"])
    if key not in record["hashes"]:
        raise ValueError("Choose a field from this development comparison")
    run, data, receipt, weights = _context(wb, record["run_id"])
    if record["receipt_sha256"] != receipt["digest"] or run["digest"] != record["run_sha256"]:
        raise ValueError("Training results changed since comparison")
    config = comparison_config(run, record["request"])
    row = next(r for r in data["split"]["rows"] if r["id"] == key)
    score, (x, y, current, previous) = _field_score(
        wb,
        data,
        row,
        config,
        *comparison_predictors(wb, run, config, weights, record["request"]["baseline"]),
        None,
    )
    if record["hashes"][key] != [pixel_hash(a) for a in (current, previous)] or score != next(
        r for r in record["rows"] if r["id"] == key
    ):
        raise ValueError("Predictions changed since this comparison. Re-evaluate the model")
    images, info = layers(wb, x, [current, y, previous], side=640, detail=detail)
    return {
        **info,
        "id": key,
        "score": score,
        "image": images[0],
        "reference": images[2],
        "candidate": images[1],
        "baseline": images[3],
        "inspection_sha256": digest([record["digest"], key, record["hashes"][key]]),
    }


def adopt(wb, request):
    exact_keys(
        request,
        {"review_id", "review_sha256", "name", "field_id", "inspection_sha256", "adopt"},
        "Adopt a model",
    )
    if request["adopt"] is not True:
        raise ValueError("Confirm adoption to add the model")
    name = display_name(request["name"])
    record = saved_review(wb.project, request)
    view = review_view(wb, {k: request[k] for k in ("review_id", "review_sha256", "field_id")})
    if view["inspection_sha256"] != request["inspection_sha256"]:
        raise ValueError("Inspect this exact development comparison before adoption")
    run, data, receipt, _ = _context(wb, record["run_id"])
    split = data["split"]
    result = receipt["result"]
    plan = run["plan"]
    parent = None
    if plan["base_sha256"]:
        parent = runs.model_record(wb.project, plan["spec"]["base_model_id"])["card"]
    # Carry the weakest permissions and all exploratory ancestry into descendants.
    card = {
        "schema": runs.CARD_SCHEMA,
        "name": name,
        "config": comparison_config(run, record["request"]),
        "weights_sha256": result["model"]["sha256"],
        "epoch": result["model"]["epoch"],
        "plan_sha256": result["plan_sha256"],
        "runtime_sha256": result["runtime_sha256"],
        "split_sha256": split["digest"],
        "parent_sha256": plan["base_sha256"],
        "exploratory": bool(
            split["exploratory"] or parent and (parent["exploratory"] or parent["teacher_fields"])
        ),
        "teacher_fields": sum(row["reference"] == "teacher" for row in split["rows"]),
        "train_fields": split["counts"]["train"],
        "validation_fields": split["counts"]["validation"],
        "rights": plan["rights"],
    }
    key = uuid.uuid4().hex
    value = seal(
        {
            "schema": runs.MODEL_SCHEMA,
            "id": key,
            "run_id": run["id"],
            "card": card,
            "review_id": request["review_id"],
            "review_sha256": record["digest"],
            "inspection_sha256": view["inspection_sha256"],
            "created_at": timestamp(),
            "origin": "study",
        }
    )
    wb.project.put_document(
        runs.MODEL,
        key,
        value,
        expected_revision=0,
        publication_guard=lambda: runs._validate_links(wb, data, lambda: None),
    )
    return {"model": value}


def prediction(wb, request, *, job_id=None, guard=None, detail=False):
    """Repeating the user's exact preview is the only route to a measured result."""
    save = job_id is not None

    def check():
        if save:
            runs._check_job(wb.project, job_id, guard)
        elif guard:
            guard()

    check()
    exact_keys(request, APPLY | ({"preview_sha256"} if save else set()), "Cell model inference")
    model, weights, _ = runs.verified_model(wb.project, request["model_id"])
    card = model["card"]
    config = card["config"]
    if request["weights_sha256"] != card["weights_sha256"]:
        raise ValueError("The selected model weights changed")
    limit = integer(request["working_bytes"], "working_bytes", 1024**2, MAX_WORKING_BYTES)
    src = checked_id(request["source_id"])
    selection = wb.selection(src, request["selection"])
    declarations = wb.channel_metadata(src)
    channels = measurement_channels(request["measurement_channels"], len(declarations["channels"]))
    needed = _require_inference_budget(
        config, (selection["height"], selection["width"]), limit, len(channels)
    )
    image, geometry, identity = scalar_input(wb, src, selection, check=check)
    if identity["source_sha256"] != request["source_sha256"]:
        raise ValueError("The selected image changed")
    if identity["mapping"]["mode"] == "rgb_intensity" and channels:
        raise ValueError("RGB samples cannot be measured as biological channels")
    from .training_holdout import preview_hash

    expected = preview_hash(wb, model, identity)
    labels = create_predictor(config, weights, check=check)(image, check)
    label_hash = pixel_hash(labels)
    if expected is not None and expected != label_hash:
        raise ValueError("The prediction differs from this field's frozen evaluation")
    check()
    raw = {}
    for channel in channels:
        plane, g, s = wb.load_scalar(
            src, {**selection, "c": channel}, working_bytes=limit, check=check
        )
        if g != geometry or s != {**selection, "c": channel} or plane.shape != labels.shape:
            raise ValueError("Measurement channel is on a different grid")
        raw[f"source_channel_{channel}"] = plane
    basis = "raw-selected-channel-values-on-result-grid"
    if identity["mapping"]["mode"] == "rgb_intensity":
        raw["rgb_intensity"] = image
        basis = "derived-rgb-intensity"
    measurements = measure_objects(labels, geometry, raw, working_bytes=limit)
    metadata = {
        "schema": PREVIEW_SCHEMA,
        "model_id": model["id"],
        "weights_sha256": card["weights_sha256"],
        "model_sha256": model["digest"],
        "plan_sha256": card["plan_sha256"],
        "adapter": adapter(config["architecture"]),
        **transfer_identity(config),
        "transform": TRANSFORM,
        "decoder": DECODER,
        "detection": {
            "foreground_threshold": config.get("foreground_threshold", 0.5),
            "min_area_px": config["min_area_px"],
        },
        "input": identity,
        "labels_sha256": label_hash,
        "channels": channels,
        "measurements_sha256": digest(measurements),
        "working_bytes": limit,
    }
    preview_sha = digest(metadata)
    if not save:
        if preview_hash(wb, model, identity) != expected:
            raise ValueError("The field's test assignment changed during prediction")
        images, info = layers(wb, image, [labels], side=864, detail=detail)
        return {
            **info,
            "preview_sha256": preview_sha,
            "objects": len(measurements),
            "basis": basis,
            "image": images[0],
            "overlay": images[1],
            "selection": selection,
            "estimated_bytes": needed,
            "labels_sha256": label_hash,
        }
    if request["preview_sha256"] != preview_sha:
        raise ValueError("Prediction differs from the preview. Inspect it again before saving")

    def publish():
        check()
        if preview_hash(wb, model, identity) != expected:
            raise ValueError("The field's test assignment changed before saving")
        if runs.model_record(
            wb.project, model["id"]
        ) != model or declarations != wb.channel_metadata(src):
            raise ValueError("The selected model or channel definitions changed before saving")

    provenance = {
        "job_id": job_id,
        "selection": selection,
        "geometry": geometry.to_dict(),
        "runtime": runtime_record(),
        "segmentation": {
            "method": "trained_cells",
            "count": len(measurements),
            "dimensions": 2,
            "scientific_validation": "unvalidated-research-method",
        },
        "cell_model": {**metadata, "preview_sha256": preview_sha},
        "model": {"id": model["id"], "sha256": card["weights_sha256"]},
        "channel_metadata": declarations,
        "measurement_channels": channels,
        "measurement_basis": basis,
        "measurements": measurements,
        "working_bytes": limit,
    }
    saved = wb.project.save_result(
        source_id=src,
        kind="segmentation",
        arrays={"image": image, "labels": labels},
        provenance=provenance,
        job_id=job_id,
        publication_guard=publish,
    )
    return {"result": result_summary(saved), "measurements": measurements[:1000]}
