"""User authorization, study-owned training files, launch and verified return."""

from __future__ import annotations

import importlib.util
import math
import shutil
import stat
import time
from pathlib import Path

from .research_project import checked_id, parse_json, timestamp
from .training_checkpoint import (
    CHECKPOINT,
    best_epoch,
    finished,
    load_weights,
    validate_state,
)
from .training_config import (
    ARCHITECTURES,
    CPSAM,
    DECODER,
    DEFAULTS,
    OPTIMIZER,
    SAMPLER,
    SAMPLERS,
    TRANSFORM,
    adapter,
    digest,
    exact_keys,
    pretrained_contract,
    require_budget,
    settings,
    training_threads,
)
from .training_dataset import (
    DATASET,
    bound_pair,
    checked,
    dataset_summary,
    display_name,
    get_document,
    load_dataset,
    seal,
)
from .training_driver import check_progress, launch
from .training_files import (
    directory,
    identifier,
    load_json,
    make_plan,
    save_json,
    validate_plan,
    write_pair,
)
from .training_tensors import write_tensors

RUN = "training_run"
RESULT = "training_result"
MODEL = "training_model"
PLAN_SCHEMA = "loci.study-training-plan/v1"
RUN_SCHEMA = "loci.study-training-run/v1"
RETURN_SCHEMA = "loci.study-training-return/v1"
MODEL_SCHEMA = "loci.study-cell-model/v1"
CARD_SCHEMA = "loci.cell-model-card/v1"
SPEC = {"dataset_id", "dataset_sha256", "config", "base_model_id", "target"}
APPROVAL = {"run_id", "spec", "authorization_sha256", "train", "transfer", "retrieve"}


def storage(project, *, create=False):
    project._check_layout()
    return directory(project.root, "training-v1", create=create)


def location(project, run_id, *, create=False):
    return directory(storage(project, create=create), checked_id(run_id), create=create)


def output(project, run_id, *, create=False):
    return directory(location(project, run_id, create=create), "output", create=create)


def model_record(project, model_id):
    rec = checked(get_document(project, MODEL, model_id)["data"], MODEL_SCHEMA)
    if rec["id"] != model_id or rec["card"]["schema"] != CARD_SCHEMA:
        raise ValueError("Model identity changed")
    return rec


def navigation_model_name(project, prediction, models):
    """Resolve a desktop title from the saved model without opening its weights.

    The sealed prediction and study model must refer to the same card. An
    unavailable or mismatched card leaves the fixed method label in place.
    Cache lookups only for this navigation refresh, never across studies.
    """
    if not isinstance(prediction, dict):
        return None
    try:
        key = checked_id(prediction["model_id"])
        proof = "prediction_sha256" if "prediction_sha256" in prediction else "preview_sha256"
        if prediction[proof] != digest({k: v for k, v in prediction.items() if k != proof}):
            return None
        if key not in models:
            models[key] = model_record(project, key)
        model = models[key]
        card = model["card"]
        if (
            prediction["model_sha256"] == model["digest"]
            and prediction["weights_sha256"] == card["weights_sha256"]
            and prediction["plan_sha256"] == card["plan_sha256"]
        ):
            return display_name(card["name"])
    except (KeyError, TypeError, ValueError):
        return None
    return None


def model_path(project, model):
    return output(project, model["run_id"]) / "weights.safetensors"


def verified_model(project, key):
    model = model_record(project, key)
    card = model["card"]
    cfg = settings(card["config"])
    weights, header = load_weights(
        model_path(project, model), card["weights_sha256"], cfg["architecture"]
    )
    if not (
        header["plan_sha256"] == card["plan_sha256"]
        and header["runtime_sha256"] == card["runtime_sha256"]
        and int(header["epoch"]) == card["epoch"]
    ):
        raise ValueError("Model does not belong to the selected training lineage")
    return model, weights, header


def _target(project, target, config):
    if target is None:
        return None
    from . import research_remote as remote

    if type(target) is not str:
        raise ValueError("Choose a saved compute target")
    profile = remote._load_profile(project, target)
    data = profile["data"]
    resources = remote._resource(data["resources"])
    if resources.gpus != int(config["device"] == "cuda"):
        raise ValueError("Match the saved target to the requested CPU or single GPU")
    if config["working_bytes"] > resources.memory_mb * 1024**2:
        raise ValueError("The working allowance exceeds the requested memory on this target")
    if not data["runtime_ready"]:
        raise ValueError("Check the saved target before starting remote training")
    return {
        "alias": target,
        "scheduler": data["scheduler"],
        "profile_sha256": remote._profile_sha256(profile),
        "resources": data["resources"],
    }


def plan_for(wb, request, *, sampler=SAMPLER):
    if sampler not in SAMPLERS:
        raise ValueError("Unsupported training sampler")
    exact_keys(request, SPEC, "Cell training setup")
    config = settings(request["config"])
    dataset = load_dataset(wb.project, request["dataset_id"], request["dataset_sha256"])
    split = dataset["split"]
    remote = _target(wb.project, request["target"], config)
    rights = split["rights"].copy()
    base = None
    transfer = config["architecture"] == CPSAM
    if transfer:
        if request["base_model_id"] is not None:
            raise ValueError("Start each new round from the original Cellpose-SAM checkpoint")
        # A private adaptation can be kept and revisited in this study.
        # It is not a stand-alone network and has no model export grant.
        rights["export_weights"] = False
    if request["base_model_id"] is not None:
        model = model_record(wb.project, request["base_model_id"])
        card = model["card"]
        if card["config"]["architecture"] != config["architecture"]:
            raise ValueError("Choose the same architecture as the parent model")
        from .training_exposure import check_parent

        check_parent(wb.project, card, split)
        base = card["weights_sha256"]
        for k in ("private_training", "remote_training", "export_weights"):
            rights[k] = rights[k] and card["rights"][k]
    if remote and not rights["remote_training"]:
        raise ValueError(
            "The training set and parent must both permit processing on a remote target"
        )
    if not rights["private_training"]:
        raise ValueError("No private training permission for this selection")
    estimate = require_budget(config, split["rows"])
    f = config["downsample"]
    active = [r for r in split["rows"] if r["split"] != "test"]
    payload = sum(8 * math.ceil(r["height"] / f) * math.ceil(r["width"] / f) + 4096 for r in active)
    params = {"compact": 164780, "large": 5940412, CPSAM: 918784}[config["architecture"]]
    if base:
        payload += params * 4 + 1024**2
    estimate = {
        **estimate,
        "staging_upper_bytes": payload,
        "transfer_upper_bytes": payload if remote else 0,
        "disk_upper_bytes": (2 if remote else 1) * payload + params * 40 + 32 * 1024**2,
        "target_disk_upper_bytes": 2 * payload + 300 * 1024**2 if remote else 0,
        "parameters": params,
    }
    plan = {
        "schema": PLAN_SCHEMA,
        "project_id": wb.project.meta["project_id"],
        "spec": request,
        "target": remote,
        "rights": rights,
        "split_sha256": split["digest"],
        "base_sha256": base,
        "adapter": adapter(config["architecture"]),
        "sampler": sampler,
        "transform": TRANSFORM,
        "decoder": DECODER,
        "optimizer": OPTIMIZER,
        "layers": config["pretrained"]["trainable"] if transfer else "all",
        "estimate": estimate,
        "counts": split["counts"],
        "exploratory": split["exploratory"],
        "warnings": split["warnings"],
    }
    return {**plan, "authorization_sha256": digest(plan)}


def get_run(project, run_id):
    run = checked(get_document(project, RUN, run_id)["data"], RUN_SCHEMA)
    if run["id"] != run_id or run["plan"]["project_id"] != project.meta["project_id"]:
        raise ValueError("Training run belongs to another project")
    plan = run["plan"]
    if (
        digest({k: v for k, v in plan.items() if k != "authorization_sha256"})
        != plan["authorization_sha256"]
    ):
        raise ValueError("The authorized training plan changed")
    return run


def _authorized(wb, request, resume):
    exact_keys(request, APPROVAL, "Training approval")
    key = checked_id(request["run_id"])
    # Only an existing, explicitly approved run can resume using v1.
    # A new request cannot choose the historical ordering through its spec.
    previous = get_run(wb.project, key)["plan"] if resume else None
    plan = plan_for(
        wb, request["spec"], sampler=previous.get("sampler") if previous is not None else SAMPLER
    )
    if request["authorization_sha256"] != plan["authorization_sha256"]:
        raise ValueError("The training plan changed. Check the data, resources and permissions")
    remote = bool(plan["target"])
    if (
        request["train"] is not True
        or request["transfer"] is not remote
        or request["retrieve"] is not remote
    ):
        raise ValueError("Approve this exact training budget and any transfers before starting")
    if resume:
        if previous != plan:
            raise ValueError("Resume requires the original training plan")
        if wb.project.documents(RESULT, document_id=key):
            raise ValueError("Training already finished. Inspect the saved return")
    return plan


def preflight_job(wb, operation, request):
    if operation in {"training_start", "training_resume"}:
        _authorized(wb, request, operation == "training_resume")
        dataset = load_dataset(
            wb.project, request["spec"]["dataset_id"], request["spec"]["dataset_sha256"]
        )
        return next(row["source_id"] for row in dataset["split"]["rows"] if row["split"] == "train")
    if operation == "training_evaluate":
        from .training_holdout import prepare

        _, rows, _ = prepare(wb, request)
        return rows[0]["source_id"]
    if operation in {"training_compare", "training_calibrate"}:
        run = get_run(wb.project, request["run_id"])
        spec = run["plan"]["spec"]
        dataset = load_dataset(wb.project, spec["dataset_id"], spec["dataset_sha256"])
        return next(row["source_id"] for row in dataset["split"]["rows"] if row["split"] == "train")
    return checked_id(request["source_id"])


def _runtime(runtime, config):
    fields = {
        "python",
        "platform",
        "machine",
        "torch",
        "numpy",
        "scipy",
        "skimage",
        "device",
        "cpu",
        "accelerator",
        "cuda",
        "cudnn",
        "cuda_work_space",
        "threads",
        "deterministic",
    }
    exact_keys(runtime, fields, "Training runtime")
    for key in fields - {"threads", "deterministic", "cudnn"}:
        v = runtime[key]
        if (
            key in {"accelerator", "cuda", "cuda_work_space"}
            and config["device"] == "cpu"
            and v is None
        ):
            continue
        if (
            type(v) is not str
            or not 0 < len(v) <= 128
            or not v.isprintable()
            or "/" in v
            or "\\" in v
        ):
            raise ValueError("Invalid training runtime identity")
    if (
        runtime["device"] != config["device"]
        or runtime["torch"].split("+")[0] != "2.13.0"
        or type(runtime["threads"]) is not int
        or runtime["threads"]
        not in (
            1,
            training_threads(config, runtime["platform"], runtime["machine"], runtime["torch"]),
        )
        or runtime["deterministic"] is not True
        or not (
            runtime["cudnn"] is None
            or type(runtime["cudnn"]) is int
            and 0 < runtime["cudnn"] < 10**8
        )
    ):
        raise ValueError("The reported worker does not match the intended training device")


def verify_return(plan, result, path: Path):
    exact_keys(
        result,
        {
            "schema",
            "plan_sha256",
            "runtime",
            "runtime_sha256",
            "estimate",
            "curve",
            "steps",
            "checkpoint_sha256",
            "model",
            "selection",
            "stopped",
        },
        "Training result",
    )
    expected = digest(plan)
    estimate = validate_plan(plan, expected)
    config = plan["config"]
    _runtime(result["runtime"], config)
    identifier(result["checkpoint_sha256"], 64)
    model = result["model"]
    exact_keys(model, {"bytes", "epoch", "sha256"}, "Selected model")
    selection = (
        "minimum_validation_loss"
        if any(f["split"] == "validation" for f in plan["fields"])
        else "final_epoch"
    )
    if (
        result["schema"] != "loci.training-result/v1"
        or result["plan_sha256"] != expected
        or digest(estimate) != digest(result["estimate"])
        or digest(result["runtime"]) != result["runtime_sha256"]
        or result["selection"] != selection
        or type(model["bytes"]) is not int
        or path.lstat().st_size != model["bytes"]
    ):
        raise ValueError("Model receipt does not match its authorized plan")
    state = {
        "schema": CHECKPOINT,
        "plan_sha256": expected,
        "runtime_sha256": result["runtime_sha256"],
        "architecture": config["architecture"],
        "best_epoch": model["epoch"],
        "curve": result["curve"],
        "steps": result["steps"],
    }
    validate_state(state, plan, result["runtime"], estimate["steps_per_epoch"])
    curve = result["curve"]
    if not finished(curve, config) or result["stopped"] != (
        "early_stopping" if len(curve) < config["epochs"] else "epoch_limit"
    ):
        raise ValueError("Training stopped before its declared stopping rule")
    arrays, header = load_weights(path, model["sha256"], config["architecture"])
    if (
        header["plan_sha256"] != expected
        or header["runtime_sha256"] != digest(result["runtime"])
        or int(header["epoch"]) != best_epoch(curve)
    ):
        raise ValueError("The returned checkpoint belongs to another training plan or epoch")
    return arrays


def _validate_links(wb, dataset, check, *, held_out=False):
    from .training_dataset import _review

    for row in dataset["split"]["rows"]:
        if (row["split"] == "test") != held_out:
            continue
        check()
        stored = dataset["bindings"][row["id"]]
        review, _ = _review(wb.project, row["id"], row["revision_hash"])
        result = wb.project.result(row["id"], verify_scientific_arrays=False, check=check)
        if (
            review != stored["review_sha256"]
            or result["revision_hash"] != row["revision_hash"]
            or digest(wb.channel_metadata(row["source_id"])) != stored["channel_sha256"]
        ):
            raise ValueError("A label, channel or review changed before model publication")


def _stage(wb, root, dataset, plan, check, progress):
    config = plan["spec"]["config"]
    inputs = directory(root, "inputs", create=True)
    rows = [r for r in dataset["split"]["rows"] if r["split"] != "test"]
    fields = []
    for i, row in enumerate(rows):
        check()
        x, y = bound_pair(wb, dataset, row, check=check)
        fields.append(write_pair(inputs, row, config, x, y))
        del x, y
        progress((i + 1) / len(rows) * 0.07)
    if plan["base_sha256"]:
        _, weights, header = verified_model(wb.project, plan["spec"]["base_model_id"])
        sha = write_tensors(inputs / "base.safetensors", weights, metadata=header)
        if sha != plan["base_sha256"]:
            raise ValueError("Parent weights changed before training")
    worker = make_plan(
        config, plan["split_sha256"], fields, base=plan["base_sha256"], sampler=plan["sampler"]
    )
    save_json(inputs / "plan.json", worker)
    return worker


def _clear_staged(root, dataset):
    # Do not recurse into a directory provided by a study, or follow a link.
    if not (root / "inputs").exists():
        return
    directory(root, "inputs")
    expected = {"plan.json", "base.safetensors"} | {
        r["id"] + ".safetensors" for r in dataset["split"]["rows"] if r["split"] != "test"
    }
    for p in (root / "inputs").iterdir():
        if p.name not in expected or not stat.S_ISREG(p.lstat().st_mode) or p.stat().st_nlink != 1:
            raise ValueError("Unexpected files in training staging. Inspect study storage")
    for name in expected:
        (root / "inputs" / name).unlink(missing_ok=True)
    (root / "inputs").rmdir()


def _check_job(project, job_id, guard):
    if guard:
        guard()
    job = project.job(job_id)
    if job.get("owner") is not None or job["state"] != "running" or job["cancel_requested"]:
        raise InterruptedError("Training requires a current, uncancelled human job")


def update_done(project, job_id):
    project.update_job(
        job_id, expected_state="running", state="succeeded", progress=1.0, finished_at=timestamp()
    )


def accept_return(wb, run, worker, result, check, *, job_id=None):
    project = wb.project
    key = run["id"]
    plan = run["plan"]
    spec = plan["spec"]
    dataset = load_dataset(project, spec["dataset_id"], spec["dataset_sha256"])
    if (
        worker["split_digest"] != plan["split_sha256"]
        or worker["config"] != spec["config"]
        or worker["base"] != plan["base_sha256"]
        or worker["sampler"] != plan["sampler"]
    ):
        raise ValueError("The worker's training plan differs from the approved plan")
    verify_return(worker, result, output(project, key) / "weights.safetensors")
    if spec["base_model_id"] is not None:
        from .training_exposure import check_parent

        parent = model_record(project, spec["base_model_id"])["card"]
        if parent["weights_sha256"] != plan["base_sha256"]:
            raise ValueError("The authorized parent model changed")
        check_parent(project, parent, dataset["split"])
    for row in dataset["split"]["rows"]:
        if row["split"] != "test":
            bound_pair(wb, dataset, row, check=check)

    def guard():
        _validate_links(wb, dataset, check)

    receipt = seal(
        {"schema": RETURN_SCHEMA, "run_id": key, "run_sha256": run["digest"], "result": result}
    )
    project.put_document(RESULT, key, receipt, expected_revision=0, publication_guard=guard)
    if job_id:
        update_done(project, job_id)
    return {"run_id": key, "receipt": receipt}


def run_fit(wb, request, job_id, guard, *, resume=False):
    project = wb.project

    def check():
        _check_job(project, job_id, guard)

    check()
    key = checked_id(request["run_id"])
    plan = _authorized(wb, request, resume)
    spec = plan["spec"]
    if spec["config"]["architecture"] == CPSAM:
        # Local prediction and review need the installed original, including
        # after a remote run. Fail before creating a run or staging any pixels.
        from .training_cpsam_data import original

        original(verify_only=True, check=check)
        check()
    dataset = load_dataset(project, spec["dataset_id"], spec["dataset_sha256"])
    if not resume:
        if (project.root / "training-v1" / key).exists():
            raise ValueError("Choose a new training run ID")
        run = seal({"schema": RUN_SCHEMA, "id": key, "plan": plan, "initial_job_id": job_id})
        project.put_document(RUN, key, run, expected_revision=0, publication_guard=check)
    else:
        run = get_run(project, key)
    root = location(project, key, create=True)
    out = output(project, key, create=True)
    from .training_checkpoint import exclusive_run

    last_update = 0.0

    def progress(amount):
        nonlocal last_update
        if (plan["target"] and amount > 0.07) or time.monotonic() - last_update >= 0.25:
            project.update_job(job_id, expected_state="running", progress=min(0.99, amount))
            last_update = time.monotonic()

    def on_progress(item):
        current = max(0, item["epoch"] - 1)
        value = item["examples"] / max(1, item["total"])
        if item["stage"] == "checking":
            progress(0.07 + value * 0.03)
        else:
            part = {"training": value * 0.8, "validating": 0.8 + value * 0.2}.get(item["stage"], 1)
            progress(0.1 + 0.85 * (current + part) / item["epochs"])

    with exclusive_run(root):
        if resume:
            _clear_staged(root, dataset)
        if shutil.disk_usage(root).free < plan["estimate"]["disk_upper_bytes"]:
            raise ValueError("Free space for selected examples and two checkpoints, then resume")
        try:
            worker = _stage(wb, root, dataset, plan, check, progress)
            if (root / "worker-plan.json").exists():
                if load_json(root / "worker-plan.json") != worker:
                    raise ValueError("The prepared pixel payload changed. Start a new training run")
            else:
                save_json(root / "worker-plan.json", worker)
            check()
            if plan["target"]:
                from .training_remote import start

                response = start(wb, run, worker, root, job_id, check, progress, resume=resume)
                update_done(project, job_id)
                return response
            result = launch(
                root,
                digest(worker),
                job_id,
                device=worker["config"]["device"],
                resume=resume and (out / "last.json").exists(),
                check=check,
                on_progress=on_progress,
            )
            return accept_return(wb, run, worker, result, check, job_id=job_id)
        finally:
            _clear_staged(root, dataset)


def return_record(project, run):
    value = checked(get_document(project, RESULT, run["id"])["data"], RETURN_SCHEMA)
    if value["run_id"] != run["id"] or value["run_sha256"] != run["digest"]:
        raise ValueError("This result is not from the selected run")
    return value


def status(project, run_id):
    run = get_run(project, run_id)
    result = None
    event = None
    checkpoint = None
    remote = None
    error = None
    curve = []
    # Avoid materializing every historical job on each progress refresh.
    with project.connection() as connection:
        row = connection.execute(
            """SELECT record FROM jobs
               WHERE json_extract(record, '$.operation') IN ('training_start', 'training_resume')
                 AND json_extract(record, '$.request.task_request.run_id') = ?
               ORDER BY rowid DESC LIMIT 1""",
            (run_id,),
        ).fetchone()
    last_job = None
    if row:
        job = parse_json(row[0])
        last_job = {k: job[k] for k in ("id", "state", "progress", "cancel_requested")}
        if run["plan"]["target"] and job["state"] == "running":
            from .training_remote import launch_stage

            if stage := launch_stage(job["progress"]):
                last_job["launch_stage"] = stage
    try:
        root = location(project, run_id)
        out = output(project, run_id)
        if (root / "worker-plan.json").exists():
            worker = load_json(root / "worker-plan.json")
            sha = digest(worker)
            if (out / "progress.json").exists():
                event = check_progress(load_json(out / "progress.json"), sha)
            if (out / "last.json").exists():
                state = load_json(out / "last.json").get("state")
                runtime = load_json(out / "worker.json").get("runtime")
                _runtime(runtime, worker["config"])
                validate_state(state, worker, runtime, run["plan"]["estimate"]["steps_per_epoch"])
                curve = state["curve"]
                checkpoint = len(curve)
        if last_job and (root / ("error-" + last_job["id"] + ".json")).exists():
            from .training_driver import ERROR_MESSAGES

            key = load_json(root / ("error-" + last_job["id"] + ".json")).get("code")
            error = ERROR_MESSAGES.get(key, ERROR_MESSAGES["failed"])
    except FileNotFoundError:
        pass
    if project.documents(RESULT, document_id=run_id):
        result = return_record(project, run)
    if run["plan"]["target"] is not None:
        from .training_remote import saved_status

        remote = saved_status(project, run_id)
    return {
        "id": run_id,
        "plan": run["plan"],
        "progress": event,
        "job": last_job,
        "checkpoint_epoch": checkpoint,
        "curve": curve if not result else result["result"]["curve"],
        "remote": remote,
        "receipt": result,
        "error": error,
    }


def library(project):
    datasets = [dataset_summary(doc) for doc in project.documents(DATASET)]
    models = [model_record(project, doc["id"]) for doc in project.documents(MODEL)]
    runs = []
    for doc in project.documents(RUN):
        item = checked(doc["data"], RUN_SCHEMA)
        runs.append(
            {
                "id": doc["id"],
                "dataset_id": item["plan"]["spec"]["dataset_id"],
                "architecture": item["plan"]["spec"]["config"]["architecture"],
                "created_at": doc["updated_at"],
                "target": item["plan"]["spec"]["target"],
            }
        )
    return {
        "datasets": datasets,
        "models": models,
        "runs": runs,
        "defaults": dict(DEFAULTS),
        "architectures": [*ARCHITECTURES, CPSAM],
        "pretrained": pretrained_contract(),
        "local_training": importlib.util.find_spec("torch") is not None,
        "local_inference": all(
            importlib.util.find_spec(k) is not None for k in ("onnx", "onnxruntime")
        ),
    }


def verify_saved_copy(project):
    """Verify private artifacts in a staged local copy without training or contacting a host."""
    from .training_checkpoint import restore
    from .training_remote import saved_status

    results = {d["id"] for d in project.documents(RESULT)}
    for document in project.documents(DATASET):
        load_dataset(project, document["id"], document["data"]["digest"])
    for doc in project.documents(RUN):
        key = doc["id"]
        run = get_run(project, key)
        approved = run["plan"]
        spec = approved["spec"]
        data = load_dataset(project, spec["dataset_id"], spec["dataset_sha256"])
        if data["split"]["digest"] != approved["split_sha256"]:
            raise ValueError("Training split differs from the approved run")
        try:
            root = location(project, key)
        except FileNotFoundError:
            if key in results:
                raise ValueError("A completed training run has no stored weights") from None
            # Cancellation before any files or checkpoints were created.
            continue
        if (root / "remote.json").exists():
            remote = saved_status(project, key)
            if not remote or remote["state"] not in {"cleaned", "retrieved", "failed", "archived"}:
                raise ValueError(
                    "Reconnect or finish remote training before Save as. "
                    "Check interrupted launches in Runs."
                )
        path = root / "worker-plan.json"
        if (
            not path.exists()
            and key not in results
            and not (root / "output" / "last.json").exists()
        ):
            continue
        worker = load_json(path)
        estimate = validate_plan(worker, digest(worker))
        if (
            worker["split_digest"] != approved["split_sha256"]
            or worker["config"] != spec["config"]
            or worker["base"] != approved["base_sha256"]
            or worker["sampler"] != approved["sampler"]
        ):
            raise ValueError("Saved training plan differs from the approved run")
        target = output(project, key)
        checkpoint = None
        if (target / "last.json").exists():
            runtime = load_json(target / "worker.json")["runtime"]
            _runtime(runtime, worker["config"])
            checkpoint = restore(target, worker, runtime, estimate["steps_per_epoch"])[0]
        if key in results:
            result = return_record(project, run)["result"]
            verify_return(worker, result, target / "weights.safetensors")
            if not approved["target"] and (
                not checkpoint or checkpoint["sha256"] != result["checkpoint_sha256"]
            ):
                raise ValueError("The local checkpoint and completed training result disagree")
            results.remove(key)
    if results:
        raise ValueError("A training result has no matching approved run")
    for model in project.documents(MODEL):
        verified_model(project, model["id"])
    from .training_exposure import verify_decisions

    verify_decisions(project)
