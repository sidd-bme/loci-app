"""Submit one approved training plan and recover it after a lost connection.

The scheduler ID is a receipt, never authority by itself. Rebuild the exact
request from the frozen study, plan and pinned host before any network action.
Only the final model and a bounded training record can return to the study.
"""

from __future__ import annotations

import stat
import tempfile
import uuid
from pathlib import Path

from . import research_remote as remote
from . import training_runs as runs
from . import training_transport as wire
from .remote_compute import (
    RemoteComputeError,
    RemoteJobIdentity,
    StageEntry,
    StagingManifest,
    valid_remote_job_id,
)
from .research_project import timestamp
from .training_checkpoint import exclusive_run, load_weights, validate_history
from .training_config import digest, exact_keys
from .training_dataset import checked, seal
from .training_driver import ERROR_MESSAGES, check_progress
from .training_files import (
    FILE_LIMIT,
    WEIGHT_LIMIT,
    identifier,
    load_json,
    save_json,
    validate_plan,
)
from .training_tensors import write_tensors

SCHEMA = "loci.training-scheduler/v1"
MAX_ATTEMPTS = 64
STATES = {
    "preparing",
    "submitting",
    "submitted",
    "unknown",
    "queued",
    "running",
    "cancelling",
    "finished",
    "failed",
    "retrieved",
    "cleaned",
    "archived",
}


def _snapshot(project, run):
    target = run["plan"]["target"]
    envelope = remote._load_profile(project, target["alias"])
    remote._require_profile_binding(target, envelope)
    return {
        "schema": SCHEMA,
        "run_sha256": run["digest"],
        "profile": {
            k: envelope["data"][k] for k in ("alias", "scheduler", "resources", "private_profile")
        },
        "attempts": [],
    }


def _request(run, worker, profile, item):
    plan = run["plan"]
    return wire.encode(
        plan["project_id"],
        item["key"],
        profile,
        worker,
        remote._resource(plan["target"]["resources"]),
        item["payload"],
        plan["authorization_sha256"],
        item["previous"],
    )


def _load(root, run, worker):
    record = checked(load_json(root / "remote.json"), SCHEMA)
    del record["digest"]
    if record["run_sha256"] != run["digest"] or not 1 <= len(record["attempts"]) <= MAX_ATTEMPTS:
        raise ValueError("Scheduler record does not belong to this training run")
    target = run["plan"]["target"]
    remote._require_profile_binding(target, {"data": record["profile"]})
    profile = remote._profile_from_data(record["profile"])
    sha = digest(worker)
    validate_plan(worker, sha)
    prev = None
    seen = set()
    for item in record["attempts"]:
        expected, _ = _request(run, worker, profile, item)
        if (
            expected.request_sha256 != item["sha256"]
            or item["key"] in seen
            or item["state"] not in STATES
            or (item["state"] == "archived") != ("archived_from" in item)
            or item["state"] == "archived"
            and (
                item is not record["attempts"][-1]
                or item["job_id"] is not None
                or item["archived_from"] not in ("preparing", "unknown")
                or item.get("cancel_requested")
                or item.get("checkpoint") is not None
            )
            or item["error"] not in {*ERROR_MESSAGES, None}
            or type(item["checked_at"]) is not str
            or len(item["checked_at"]) > 40
            or item["job_id"] is not None
            and not valid_remote_job_id(profile.scheduler, item["job_id"])
            or item["checkpoint"] is not None
            and identifier(item["checkpoint"], 64) != item["checkpoint"]
            or type(item.get("cancel_requested", False)) is not bool
            or (
                "checkpoint_epoch" in item
                and (
                    not item["checkpoint"]
                    or type(item["checkpoint_epoch"]) is not int
                    or not 1 <= item["checkpoint_epoch"] <= worker["config"]["epochs"]
                )
            )
            or item["previous"] != _prior(prev)
        ):
            raise ValueError("Remote training identity has changed")
        if item["progress"] is not None:
            check_progress(item["progress"], sha)
        seen.add(item["key"])
        prev = item
    return record


def _prior(item):
    if not item or not item["checkpoint"]:
        return None
    return {"key": item["key"], "sha256": item["sha256"], "checkpoint_sha256": item["checkpoint"]}


def _save(root, record):
    record["attempts"][-1]["checked_at"] = timestamp()
    save_json(root / "remote.json", seal(record), replace=True)


def _summary(record):
    item = record["attempts"][-1]
    return {
        "attempt": len(record["attempts"]),
        "state": item["state"],
        **({"archived_from": item["archived_from"]} if item["state"] == "archived" else {}),
        "job_id": item["job_id"],
        "request_sha256": item["sha256"],
        "checked_at": item["checked_at"],
        "progress": item["progress"],
        "has_checkpoint": bool(item["checkpoint"]),
        "checkpoint_epoch": item.get("checkpoint_epoch"),
        "cancel_requested": item.get("cancel_requested", False),
        "bytes": item["payload"]["size"],
        "error": ERROR_MESSAGES.get(item["error"]),
    }


def saved_status(project, run_id):
    run = runs.get_run(project, run_id)
    try:
        root = runs.location(project, run_id)
        if not (root / "remote.json").exists():
            return None
    except FileNotFoundError:
        return None
    return _summary(_load(root, run, load_json(root / "worker-plan.json")))


def _bind(client, item, identity):
    if (
        identity.request_key != item["key"]
        or identity.request_sha256 != item["sha256"]
        or identity.scheduler != client.profile.scheduler
        or item["job_id"]
        and item["job_id"] != identity.remote_job_id
        or identity.remote_job_id is not None
        and not valid_remote_job_id(client.profile.scheduler, identity.remote_job_id)
    ):
        raise ValueError("The scheduler supplied a different training job")
    item["job_id"] = identity.remote_job_id
    return identity.remote_job_id is not None


def _new_attempt(record, run, worker, client, payload):
    if len(record["attempts"]) >= MAX_ATTEMPTS:
        raise ValueError("Start a new run after 64 training attempts")
    last = record["attempts"][-1] if record["attempts"] else None
    item = {
        "key": uuid.uuid4().hex,
        "state": "preparing",
        "job_id": None,
        "previous": _prior(last),
        "checkpoint": None,
        "progress": None,
        "error": None,
        "payload": payload,
    }
    request, _ = _request(run, worker, client.profile, item)
    item["sha256"] = request.request_sha256
    record["attempts"].append(item)
    return item


# Milestones in the local submit job. These are phase boundaries, never a
# prediction of transfer duration or of scheduler / training progress.
_LAUNCH = {
    "connecting": 0.09,
    "checking-worker": 0.12,
    "checking-original": 0.15,
    "preparing-space": 0.18,
    "checking-attempt": 0.20,
    "packing": 0.22,
    "reserving": 0.25,
    "uploading": 0.32,
    "installing-request": 0.85,
    "submitting": 0.94,
}


def launch_stage(amount):
    if amount is None or 0 <= amount <= 0.07:
        return "preparing-inputs"
    return next((key for key, value in _LAUNCH.items() if value == amount), None)


def _client(record):
    client, _ = remote._tested_client({"data": record["profile"]})
    return client


def start(wb, run, worker, root, job_id, check, progress, *, resume):
    existing = (root / "remote.json").exists()
    if existing and not resume:
        raise ValueError("This training run has already started")
    record = _load(root, run, worker) if existing else _snapshot(wb.project, run)
    last = record["attempts"][-1] if existing else None
    if last and last["state"] == "archived":
        raise ValueError("This launch is kept as history. It cannot be resubmitted.")
    if last and last["state"] not in {"preparing", "submitting", "failed"}:
        raise ValueError("Reconnect to the saved job instead of resubmitting")

    def enter(stage):
        check()
        progress(_LAUNCH[stage])
        check()

    enter("connecting")
    client = _client(record)
    enter("checking-worker")
    client.check_training_runtime(sampler=worker["sampler"])
    if "pretrained" in worker["config"]:
        enter("checking-original")
        client.check_training_base(worker["config"]["pretrained"]["sha256"])
    enter("preparing-space")
    client.setup_roots()
    check()
    if last and last["state"] == "failed":
        enter("checking-attempt")
        previous, _ = _request(run, worker, client.profile, last)
        identity = client.reconnect(previous)
        if not _bind(client, last, identity) or client.status(identity).state != "failed":
            raise ValueError("The prior training attempt is not confirmed stopped")
        # Recheck even after the client dropped out between scheduler status and
        # reading last.json. Never silently fall back to a fresh model.
        _failed(client, identity, last, worker, run)
        _save(root, record)

    enter("packing")
    archive = root / wire.INPUT
    if archive.exists():
        meta = archive.lstat()
        if not resume or not stat.S_ISREG(meta.st_mode) or meta.st_nlink != 1:
            raise ValueError("Training transfer path already exists")
        archive.unlink()
    try:
        payload = wire.pack(root / "inputs", worker, archive, check)
        if last and payload != last["payload"]:
            raise ValueError("Training pixels changed after the first attempt")
        if not last or last["state"] == "failed":
            item = _new_attempt(record, run, worker, client, payload)
            _save(root, record)
        else:
            item = last
        request, encoded = _request(run, worker, client.profile, item)
        if item["state"] == "preparing":
            enter("reserving")
            client.reserve(request)
            enter("uploading")
            entry = StageEntry(archive, wire.INPUT, payload["sha256"], payload["size"])
            client.stage(StagingManifest(item["key"], item["sha256"], (entry,)), check=check)
            enter("installing-request")
            client.stage_request_and_script(request, encoded)
            check()
            item["state"] = "submitting"
            _save(root, record)
        # submit.json is exclusively reserved before the scheduler command.
        # If the reply is lost, replay only with this exact request key.
        enter("submitting")
        identity = client.submit(request)
        if not _bind(client, item, identity):
            # The scheduler may already be running this request. Keep its identity for
            # recovery, but never let the local launch job claim a confirmed submission.
            item["state"] = "unknown"
            _save(root, record)
            raise RemoteComputeError(
                "The scheduler did not confirm a training job ID. "
                "Reconnect to this run with Check and retrieve before starting another job."
            )
        item["state"] = "submitted"
        _save(root, record)
        return {"run_id": run["id"], "remote": _summary(record)}
    finally:
        if archive.exists() and stat.S_ISREG(archive.lstat().st_mode):
            archive.unlink()


def _retrieve(wb, run, worker, root, client, identity, check):
    manifest = client.fetch_output_manifest(identity)
    if (
        manifest.request_key != identity.request_key
        or manifest.request_sha256 != identity.request_sha256
        or len(manifest.entries) != len(wire.PUBLICATION)
        or {e.relative_path: e.media_type for e in manifest.entries} != wire.PUBLICATION
    ):
        raise ValueError("The worker returned unexpected training files")
    for entry in manifest.entries:
        limit = FILE_LIMIT if entry.relative_path == "complete.json" else WEIGHT_LIMIT
        if not 1 <= entry.size_bytes <= limit:
            raise ValueError("The training return is outside the approved size")
    check()
    with tempfile.TemporaryDirectory(prefix=".return-", dir=root) as scratch:
        folder = Path(scratch) / "return"
        client.retrieve_outputs(
            identity,
            destination=folder,
            expected_manifest=manifest,
            max_output_bytes=FILE_LIMIT + WEIGHT_LIMIT,
        )
        check()
        weights = folder / "weights.safetensors"
        result = load_json(folder / "complete.json")
        runs.verify_return(worker, result, weights)
        sha = result["model"]["sha256"]
        dest = runs.output(wb.project, run["id"]) / weights.name
        if not dest.exists():
            arrays, metadata = load_weights(weights, sha, worker["config"]["architecture"])
            if write_tensors(dest, arrays, metadata=metadata) != sha:
                dest.unlink()
                raise ValueError("The saved model did not round-trip exactly")
        return runs.accept_return(wb, run, worker, result, check)


def _cleanup(client, record, root):
    # Newest last, so a lost acknowledgement remains recoverable via the
    # remote cleanup receipt even after the last ownership root is gone.
    for item in record["attempts"]:
        if item["state"] == "cleaned":
            continue
        if item["state"] not in {"failed", "retrieved"} or not item["job_id"]:
            raise ValueError("Cannot remove unfinished training output")
        identity = RemoteJobIdentity(
            item["key"], item["sha256"], client.profile.scheduler, item["job_id"], "submitted"
        )
        client.cleanup(identity)
        item["state"] = "cleaned"
        _save(root, record)


def _failed(client, identity, item, worker, run):
    checkpoint = client.training_record(identity, "last.json")
    if checkpoint is not None:
        exact_keys(checkpoint, {"sha256", "key", "state"}, "Training checkpoint")
        identifier(checkpoint["key"])
        state = checkpoint["state"]
        if type(state) is not dict:
            raise ValueError("Unexpected remote recovery plan")
        validate_history(
            state,
            worker,
            identifier(state.get("runtime_sha256"), 64),
            run["plan"]["estimate"]["steps_per_epoch"],
        )
        epoch = len(state["curve"])
        sha = identifier(checkpoint["sha256"], 64)
        if item["checkpoint"] not in (None, sha) or item.get("checkpoint_epoch", epoch) != epoch:
            raise ValueError("The stopped job's checkpoint has changed")
        item["checkpoint"] = sha
        item["checkpoint_epoch"] = epoch
    elif item["checkpoint"]:
        raise ValueError("The stopped job's checkpoint is missing")
    error = client.training_record(identity, "training-error.json")
    item["error"] = (
        error["code"]
        if error and error.get("code") in ERROR_MESSAGES
        else ("cancelled" if item.get("cancel_requested") else "failed")
    )


def control(wb, request, check):
    exact_keys(request, {"run_id", "request_sha256", "job_id", "action"}, "Training connection")
    action = request["action"]
    if action not in {"refresh", "cancel", "cleanup", "retrieve", "archive"}:
        raise ValueError("Unknown training control")
    run = runs.get_run(wb.project, request["run_id"])
    if not run["plan"]["target"]:
        raise ValueError("This model was trained locally")
    root = runs.location(wb.project, run["id"])
    with exclusive_run(root):
        worker = load_json(root / "worker-plan.json")
        record = _load(root, run, worker)
        item = record["attempts"][-1]
        if (
            identifier(request["request_sha256"], 64) != item["sha256"]
            or item["job_id"] != request["job_id"]
        ):
            raise ValueError("The active remote attempt changed. Reopen this run")
        if item["state"] == "archived":
            raise ValueError("This launch is kept as history. No remote actions are available.")
        if action == "archive":
            # Local, terminal resolution only. An unacknowledged job may still exist.
            if (
                item["job_id"] is not None
                or item["state"] not in ("preparing", "unknown")
                or wb.project.documents(runs.RESULT, document_id=run["id"])
            ):
                raise ValueError(
                    "Only an interrupted launch without a scheduler ID can be archived"
                )
            check()
            item["archived_from"] = item["state"]
            item["state"] = "archived"
            _save(root, record)
            return {"run_id": run["id"], "remote": _summary(record)}
        if item["state"] in {"preparing", "cleaned"}:
            raise ValueError("This training attempt has no remote job to check")
        check()
        response = {"run_id": run["id"]}
        already = bool(wb.project.documents(runs.RESULT, document_id=run["id"]))
        if already:
            receipt = runs.return_record(wb.project, run)
            runs.verify_return(worker, receipt["result"], root / "output" / "weights.safetensors")
            item["state"] = "retrieved"
            _save(root, record)
        if action == "cleanup":
            if not already:
                raise ValueError("Verify a local model before removing target files")
            _cleanup(_client(record), record, root)
        elif not already:
            client = _client(record)
            req, _ = _request(run, worker, client.profile, item)
            identity = client.reconnect(req)
            if not _bind(client, item, identity):
                item["state"] = "unknown"
            else:
                _save(root, record)
                check()
                state = client.status(identity).state
                if state not in {"running", "queued", "failed", "finished", "unknown"}:
                    raise RemoteComputeError("Unexpected scheduler status")
                if state == "failed":
                    # Do not publish a retryable state until checkpoint inspection
                    # has completed. A lost reply should invite a reconnect.
                    item["state"] = "unknown"
                else:
                    item["state"] = state
                _save(root, record)
                if action == "cancel":
                    if state not in {"running", "queued"} or not request["job_id"]:
                        raise ValueError("Cancellation requires a confirmed active scheduler job")
                    check()
                    client.cancel(identity)
                    item["cancel_requested"] = True
                    item["state"] = "cancelling"
                elif state == "failed":
                    _failed(client, identity, item, worker, run)
                    item["state"] = "failed"
                elif state == "finished" or state == "unknown" and action == "retrieve":
                    response.update(_retrieve(wb, run, worker, root, client, identity, check))
                    item["state"] = "retrieved"
                elif state == "running":
                    progress = client.training_record(identity, "progress.json")
                    if progress is not None:
                        item["progress"] = check_progress(progress, digest(worker))
            _save(root, record)
        return {**response, "remote": _summary(record)}
