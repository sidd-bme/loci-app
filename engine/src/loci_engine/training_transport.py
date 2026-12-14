"""Fixed-order remote training stream and worker contract.

The transfer has no filenames, archive index, extraction paths or compression.
The predeclared training plan gives each payload its length, hash and purpose.
Test pixels, display metadata and source paths never enter the wire format.
"""

from __future__ import annotations

import hashlib
import json
import os
import shutil
import stat
import tempfile
from dataclasses import asdict
from pathlib import Path

from .remote_compute import (
    MAX_MANIFEST_BYTES,
    MAX_STAGE_FILE_BYTES,
    ResourceRequest,
    TrainingRequest,
)
from .training_config import digest, exact_keys
from .training_files import WEIGHT_LIMIT, identifier, load_json, save_json, validate_plan

SCHEMA = "loci.remote-training/v1"
INPUT = "fields.bin"
PUBLICATION = {
    "complete.json": "application/json",
    "weights.safetensors": "application/octet-stream",
}
TRANSFER_BUFFER = 1024**2


def parts(plan, base_size):
    if plan["base"] is not None:
        yield "base.safetensors", base_size, plan["base"]
    for entry in plan["fields"]:
        yield entry["id"] + ".safetensors", entry["size"], entry["sha256"]


def _copy(stream, target, size, sha, *, whole=None, check=None):
    h = hashlib.sha256()
    while size:
        if check:
            check()
        buf = stream.read(min(size, TRANSFER_BUFFER))
        if not buf:
            raise ValueError("Training input ended early")
        h.update(buf)
        if whole is not None:
            whole.update(buf)
        target.write(buf)
        size -= len(buf)
    if h.hexdigest() != sha:
        raise ValueError("Training input changed in transit")


def plain(path, size):
    meta = path.lstat()
    if not stat.S_ISREG(meta.st_mode) or meta.st_nlink != 1 or meta.st_size != size:
        raise ValueError("Training payload size or identity changed")
    fd = os.open(
        path,
        os.O_RDONLY
        | getattr(os, "O_NOFOLLOW", 0)
        | getattr(os, "O_NONBLOCK", 0)
        | getattr(os, "O_BINARY", 0),
    )
    if not os.path.samestat(meta, os.fstat(fd)):
        os.close(fd)
        raise ValueError("Training input changed during open")
    return os.fdopen(fd, "rb")


def pack(inputs: Path, plan: dict, target: Path, check):
    validate_plan(plan, digest(plan))
    base_size = (inputs / "base.safetensors").lstat().st_size if plan["base"] is not None else 0
    if not 0 <= base_size <= WEIGHT_LIMIT:
        raise ValueError("Unsupported parent checkpoint size")
    size = sum(n for _, n, _ in parts(plan, base_size))
    if not 0 < size <= MAX_STAGE_FILE_BYTES:
        raise ValueError("This training transfer exceeds the per-request bound")
    whole = hashlib.sha256()
    with target.open("xb") as dest:
        for name, n, sha in parts(plan, base_size):
            with plain(inputs / name, n) as stream:
                _copy(stream, dest, n, sha, whole=whole, check=check)
                if stream.read(1):
                    raise ValueError("Training field size changed")
        dest.flush()
        os.fsync(dest.fileno())
    return {"size": size, "sha256": whole.hexdigest(), "base_size": base_size}


def validate_request(doc):
    exact_keys(
        doc,
        {
            "schema",
            "project_id",
            "request_key",
            "resources",
            "output_root",
            "plan",
            "plan_sha256",
            "payload",
            "previous",
            "authorization_sha256",
        },
        "Remote training request",
    )
    if doc["schema"] != SCHEMA:
        raise ValueError("Unsupported remote training request")
    for key in ("request_key", "project_id"):
        identifier(doc[key])
    identifier(doc["authorization_sha256"], 64)
    plan = doc["plan"]
    validate_plan(plan, doc["plan_sha256"])
    exact_keys(
        doc["resources"], {"cpus", "memory_mb", "gpus", "wall_minutes"}, "Training resources"
    )
    resources = ResourceRequest(**doc["resources"])
    resources.validate()
    if (
        resources.gpus != int(plan["config"]["device"] == "cuda")
        or plan["config"]["working_bytes"] > resources.memory_mb * 1024**2
    ):
        raise ValueError("Resource request does not match the training plan")
    payload = doc["payload"]
    exact_keys(payload, {"sha256", "size", "base_size"}, "Training transfer")
    identifier(payload["sha256"], 64)
    if (
        type(payload["size"]) is not int
        or not 1 <= payload["size"] <= MAX_STAGE_FILE_BYTES
        or type(payload["base_size"]) is not int
        or not 0 <= payload["base_size"] <= WEIGHT_LIMIT
        or (payload["base_size"] == 0) != (plan["base"] is None)
        or payload["size"] != sum(n for _, n, _ in parts(plan, payload["base_size"]))
    ):
        raise ValueError("Remote payload disagrees with the expected training examples")
    if doc["previous"] is not None:
        prior = doc["previous"]
        exact_keys(prior, {"key", "sha256", "checkpoint_sha256"}, "Earlier training attempt")
        if identifier(prior["key"]) == doc["request_key"]:
            raise ValueError("Resume must use a new scheduler request")
        identifier(prior["sha256"], 64)
        identifier(prior["checkpoint_sha256"], 64)
    return resources


def encode(project_id, key, profile, worker, resources, payload, approval, previous=None):
    doc = {
        "schema": SCHEMA,
        "project_id": project_id,
        "request_key": key,
        "resources": asdict(resources),
        "output_root": profile.output_root(key),
        "plan": worker,
        "plan_sha256": digest(worker),
        "payload": payload,
        "authorization_sha256": approval,
        "previous": previous,
    }
    validate_request(doc)
    raw = json.dumps(doc, sort_keys=True, allow_nan=False, separators=(",", ":")).encode()
    if len(raw) > MAX_MANIFEST_BYTES:
        raise ValueError("Remote training request exceeds manifest limit")
    return TrainingRequest(key, hashlib.sha256(raw).hexdigest(), project_id, resources), raw


def _restore_previous(request):
    from .remote_worker import _load_request
    from .training_checkpoint import exclusive_run
    from .training_tensors import read_tensors, write_tensors

    doc = request.document
    expected = doc["previous"]
    parent = request.staging_root.parent / identifier(expected["key"])
    previous = _load_request(parent / "request.json")
    if (
        previous.request_sha256 != expected["sha256"]
        or previous.output_root.parent != request.output_root.parent
        or any(
            previous.document.get(k) != doc[k]
            for k in (
                "schema",
                "project_id",
                "authorization_sha256",
                "plan_sha256",
                "payload",
                "resources",
            )
        )
    ):
        raise ValueError("Checkpoint is not from the approved prior job")
    with exclusive_run(previous.output_root):
        index = load_json(previous.output_root / "last.json")
        name = "checkpoint-" + identifier(index["key"]) + ".safetensors"
        if index["sha256"] != expected["checkpoint_sha256"]:
            raise ValueError("Remote checkpoint changed before resume")
        data, header = read_tensors(
            previous.output_root / name, sha256=index["sha256"], max_bytes=128 * 1024**2
        )
        sha = write_tensors(request.output_root / name, data, metadata=header)
        if sha != index["sha256"]:
            raise ValueError("Checkpoint copy did not preserve tensor identity")
        save_json(request.output_root / "last.json", index)


def run_remote(request, path):
    from .remote_compute import _hash_file
    from .remote_worker import _reverify_request
    from .training_driver import TrainingProgress, error_key
    from .training_fit import fit
    from .training_runs import verify_return

    doc = request.document
    plan = doc["plan"]
    payload = doc["payload"]
    root = request.output_root
    if any((root / name).exists() for name in (*PUBLICATION, "output-manifest.json", "last.json")):
        raise ValueError("Training attempt already has retained output")
    # Set before the isolated CUDA worker is initialized. A scheduler controls
    # CUDA_VISIBLE_DEVICES. Never change its allocation or silently fall back.
    os.environ.update(
        CUBLAS_WORKSPACE_CONFIG=":4096:8", OMP_NUM_THREADS="1", OPENBLAS_NUM_THREADS="1"
    )
    try:
        if doc["previous"] is not None:
            _restore_previous(request)
        with tempfile.TemporaryDirectory(prefix=".training-", dir=request.staging_root) as work:
            inputs = Path(work)
            if shutil.disk_usage(inputs).free < payload["size"] + 300 * 1024**2:
                raise ValueError("Insufficient target space for training inputs and recovery")
            whole = hashlib.sha256()
            with plain(request.staging_root / INPUT, payload["size"]) as stream:
                for name, n, sha in parts(plan, payload["base_size"]):
                    with (inputs / name).open("xb") as out:
                        _copy(stream, out, n, sha, whole=whole)
                if stream.read(1) or whole.hexdigest() != payload["sha256"]:
                    raise ValueError("Remote training transfer failed verification")
            save_json(inputs / "plan.json", plan)
            _reverify_request(request, path)
            result = fit(
                inputs,
                root,
                doc["plan_sha256"],
                resume=doc["previous"] is not None,
                remote=True,
                progress=TrainingProgress(root, doc["plan_sha256"]),
            )
        verify_return(plan, result, root / "weights.safetensors")
        entries = []
        for name, mime in PUBLICATION.items():
            sha, size = _hash_file(root / name)
            entries.append({"path": name, "sha256": sha, "size_bytes": size, "media_type": mime})
        manifest = {
            "schema": "loci.remote-output/v1",
            "request_key": doc["request_key"],
            "request_sha256": request.request_sha256,
            "outputs": entries,
        }
        _reverify_request(request, path)
        save_json(root / "output-manifest.json", manifest)
        return manifest
    except Exception as exc:
        save_json(root / "training-error.json", {"code": error_key(exc)}, replace=True)
        raise
