"""Plan and reconcile an offline, user-owned worker over pinned OpenSSH."""

from __future__ import annotations

import hashlib
import json
import re
import shlex
import uuid
import zipfile
from collections.abc import Callable
from datetime import UTC, datetime, timedelta
from pathlib import Path, PurePosixPath

from . import compute_bootstrap as boot
from . import compute_bundle, compute_targets
from . import research_remote as remote
from .compute_installer import INSTALL_SCRIPT
from .remote_compute import (
    ConnectionProfile,
    RemoteComputeClient,
    RemoteComputeError,
    valid_remote_job_id,
)
from .research_project import canonical_json, checked_id, timestamp
from .windows_paths import local_io_path

OPERATIONS = {"inspect_host", "plan_setup", "apply_setup", "cancel_setup", "setup_status"}
SCHEMA = "loci.compute-provision/v1"
_DRAFT = {"draft_id", "draft_revision"}
_PLAN = _DRAFT | {
    "expected_revision",
    "bundle_directory",
    "bundle_sha256",
    "workspace",
    "scheduler",
    "queue",
    "account",
    "resources",
    "allow_direct_compute",
}
_HEX = re.compile(r"[a-f0-9]{64}")
_TOKEN = re.compile(r"[A-Za-z0-9][A-Za-z0-9._-]{0,127}")
_WINDOW = 32 << 20
Guard = Callable[[], None]


def _require(valid, message="Could not verify the remote setup response"):
    if not valid:
        raise ValueError(message)


def _sha(value):
    return hashlib.sha256(canonical_json(value).encode()).hexdigest()


def _path(value):
    _require(
        isinstance(value, str)
        and len(value) <= 512
        and re.fullmatch(r"/[A-Za-z0-9._/-]+", value)
        and not value.startswith("//")
        and str(PurePosixPath(value)) == value
        and ".." not in PurePosixPath(value).parts
    )
    return value


def _draft(project, args):
    identity = checked_id(args["draft_id"])
    draft = next(
        (
            d
            for d in project.documents("policy")
            if d["id"] == identity and d["data"].get("schema") == compute_targets.DRAFT_SCHEMA
        ),
        None,
    )
    _require(
        draft and draft["revision"] == compute_targets._revision(args["draft_revision"]),
        "SSH import revision changed. Import the alias again.",
    )
    return draft["data"]


def _client(project, draft):
    connection = compute_targets._resolve_ssh(project, {"alias": draft["alias"]})
    _require(
        connection == draft["private_connection"],
        "SSH host identity has changed. Verify it before reimporting.",
    )
    profile = ConnectionProfile(
        alias=draft["alias"],
        known_host=connection["known_host"],
        host_key_sha256=connection["host_key_sha256"],
        known_hosts_file=Path(connection["known_hosts_file"]),
        identity_file=Path(connection["identity_file"]) if connection["identity_file"] else None,
        runtime_python="/usr/bin/python3",
        remote_project_root="/unused/bootstrap/input",
        remote_output_root="/unused/bootstrap/output",
        scheduler="direct",
    )
    client = RemoteComputeClient(profile, compute_targets._runner_factory())
    client.verify_host_identity()
    return client


def _call(client, script, cfg=None, body=None):
    command = (
        ("python3", "-I", "-B", "-c", script)
        if cfg is None
        else (cfg["base"], "-I", "-B", "-c", script, canonical_json(cfg))
    )
    try:
        record = client._ssh(
            command, input_bytes=body, timeout=300 if body else 60, output_limit=65536, check=False
        )
        if record.returncode == 0:
            return json.loads(record.stdout)
    except (OSError, ValueError, RemoteComputeError):
        pass
    raise RemoteComputeError(
        "Could not confirm the operation over pinned SSH. Check access and resume this setup."
    )


def _inspect(client):
    record = _call(client, boot.PROBE)
    remote._exact(
        record,
        {
            "arch",
            "python",
            "base",
            "python_sha256",
            "glibc",
            "bins",
            "work",
            "uid",
            "has_venv",
            "has_apptainer",
        },
        "Host details",
    )
    _require(
        _TOKEN.fullmatch(record["arch"])
        and re.fullmatch(r"3\.\d{1,2}", record["python"])
        and re.fullmatch(r"\d{1,2}\.\d{1,3}", record["glibc"])
        and _HEX.fullmatch(record["python_sha256"])
        and type(record["uid"]) is int
        and record["uid"] >= 0
        and all(type(record[k]) is bool for k in ("has_venv", "has_apptainer"))
        and isinstance(record["bins"], dict)
        and set(record["bins"]) <= {"pbspro", "slurm"}
        and isinstance(record["work"], dict)
        and set(record["work"]) <= {"home", "scratch"}
    )
    _path(record["base"])
    for path in record["bins"].values():
        _path(path)
    for path, free in record["work"].values():
        _require(_path(path) and type(free) is int and 0 <= free < 2**53)
    public = {
        k: record[k]
        for k in ("arch", "python", "python_sha256", "glibc", "has_venv", "has_apptainer")
    }
    public.update(
        alias=client.profile.alias,
        schedulers=sorted(record["bins"]),
        workspaces=[
            {"id": name, "available_bytes": row[1]} for name, row in record["work"].items()
        ],
    )
    return record, public


def _options(host, request, training=None):
    scheduler, queue, account = (request[k] for k in ("scheduler", "queue", "account"))
    if scheduler == "direct":
        _require(
            not host["bins"]
            and request["allow_direct_compute"] is True
            and queue is None
            and account is None,
            "Direct compute needs explicit permission for a standalone host without a scheduler",
        )
        binary = None
    else:
        binary = host["bins"].get("pbspro" if scheduler == "pbs" else scheduler)
        _require(
            binary
            and request["allow_direct_compute"] is False
            and isinstance(queue, str)
            and _TOKEN.fullmatch(queue)
            and (account is None or isinstance(account, str) and _TOKEN.fullmatch(account)),
            "Choose an available scheduler, a queue and an optional account",
        )
    resources = remote._resource(request["resources"])
    _require(
        resources.gpus == (1 if training == "cu126" else 0) and resources.wall_minutes >= 5,
        "Choose one GPU for the CUDA 12.6 bundle, CPU otherwise, and at least five minutes",
    )
    wid = request["workspace"]
    _require(
        wid in host["work"] and host["has_venv"],
        "Select an available workspace and Python with venv and ensurepip",
    )
    return dict(
        base=host["base"],
        uid=host["uid"],
        workspace=host["work"][wid][0],
        python_sha256=host["python_sha256"],
        binary=binary,
        glibc=host["glibc"],
    )


def _files(directory, manifest, digest):
    records = [
        dict(
            name="manifest.json",
            size=local_io_path(directory / "manifest.json").stat().st_size,
            sha256=digest,
        ),
        *manifest["wheels"],
    ]
    extra = 128 << 20
    for record in manifest["wheels"]:
        with (
            compute_bundle.open_plain(directory / record["name"], record["size"]) as stream,
            zipfile.ZipFile(stream) as z,
        ):
            extra += sum(info.file_size + 8192 for info in z.infolist())
    return records, extra


def _prefix(stream, count):
    digest = hashlib.sha256()
    while count:
        block = stream.read(min(count, 1 << 20))
        _require(block, "Worker file was truncated")
        digest.update(block)
        count -= len(block)
    return digest


def _offsets(directory, client, cfg, records, pin):
    answer = _call(
        client,
        boot.FILES,
        dict(cfg, mode="check", records=records, inspect_slot=True, pinned=bool(pin)),
    )
    remote._exact(answer, {"offsets"}, "Worker inventory")
    reply = answer["offsets"]
    if reply is None:
        return None
    _require(isinstance(reply, list) and len(reply) == len(records))
    offsets = []
    for row, record in zip(reply, records, strict=True):
        _require(isinstance(row, list) and len(row) == 2)
        offset, prefix = row
        _require(type(offset) is int and 0 <= offset <= record["size"])
        if offset == record["size"]:
            _require(prefix == record["sha256"])
        elif offset or prefix is not None:
            with compute_bundle.open_plain(directory / record["name"], record["size"]) as stream:
                _require(
                    _prefix(stream, offset).hexdigest() == prefix,
                    "The staged wheel prefix has changed",
                )
        offsets.append(row)
    return offsets


def _profiles(project, alias):
    return next((p for p in remote._profiles(project) if p["data"]["alias"] == alias), None)


def _bind(data):
    return _sha({k: data[k] for k in ("schema", "review", "private")})


def _plans(project):
    return [d for d in project.documents("policy") if d["data"].get("schema") == SCHEMA]


def _public(data):
    remote._exact(
        data["status"],
        {
            "state",
            "message",
            "uploaded_bytes",
            "verified_at",
            "runtime_sha256",
            "installed_bytes",
            "reused",
            "profile_revision",
            "job_id",
        },
        "Worker status",
    )
    _require(_bind(data) == data["plan_sha256"], "The approved setup changed")
    plan = {**data["review"], "plan_sha256": data["plan_sha256"], **data["status"]}
    return plan


def public_plans(project):
    visible = []
    for env in _plans(project):
        plan = _public(env["data"])
        if plan["state"] == "cancelled":
            continue
        if plan["state"] == "verified":
            target = _profiles(project, plan["alias"])
            if (
                not target
                or target["revision"] != plan["profile_revision"]
                or target["data"].get("setup_id") != plan["id"]
            ):
                continue
        visible.append(plan)
    return visible


def _target_revision(project, review):
    target = _profiles(project, review["alias"])
    _require(
        (target["revision"] if target else 0) == review["expected_revision"],
        "Compute target revision changed",
    )


def _plan(project, request, draft, client):
    directory = Path(request["bundle_directory"])
    _require(directory.is_absolute())
    digest = request["bundle_sha256"]
    manifest = compute_bundle.read_bundle(directory, digest)
    _require(
        request.get("training") == manifest.get("training"),
        "Selected worker type and bundle do not match",
    )
    records, extra = _files(directory, manifest, digest)
    expected = compute_targets._revision(request["expected_revision"], zero=True)
    alias = draft["alias"]
    _target_revision(project, dict(alias=alias, expected_revision=expected))
    host, _ = _inspect(client)
    training = manifest.get("training")
    cfg = _options(host, request, training)
    if training:
        cfg["training"] = training
    _require(
        host["python"] == manifest["python"]
        and host["arch"] == manifest["arch"]
        and tuple(map(int, host["glibc"].split(".")))
        >= tuple(map(int, manifest["glibc"].split("."))),
        "Choose a matching Linux worker bundle",
    )
    slot = _sha([digest, host["base"], host["python_sha256"]])
    identity = uuid.uuid4().hex
    cfg.update(slot=slot, id=identity)
    previous = _profiles(project, alias)
    saved = previous["data"]["private_profile"] if previous else {}
    pin = saved.get("managed")
    approved_runtime = None
    if (
        pin
        and pin["bundle_sha256"] == digest
        and pin["python_sha256"] == host["python_sha256"]
        and pin["base"] == host["base"]
        and saved["host_key_sha256"] == client.profile.host_key_sha256
        and PurePosixPath(pin["root"]).parent == PurePosixPath(_root(cfg)).parent
    ):
        cfg["slot"] = PurePosixPath(pin["root"]).name
        _require(_HEX.fullmatch(cfg["slot"]))
        approved_runtime = pin["runtime_sha256"]
    offsets = _offsets(directory, client, cfg, records, approved_runtime)
    if offsets is None:
        # An orphan or interrupted installation is never executed or overwritten.
        cfg["slot"] = _sha([slot, identity])
        approved_runtime = None
        offsets = _offsets(directory, client, cfg, records, None)
        _require(offsets is not None, "Select a fresh worker location")
    total = sum(r["size"] for r in records)
    transfer = total - sum(n for n, _ in offsets)
    free = host["work"][request["workspace"]][1]
    required = transfer + extra
    _require(free >= required, "Insufficient free space for offline setup")
    review = {
        k: request[k]
        for k in (
            "scheduler",
            "queue",
            "account",
            "workspace",
            "resources",
            "bundle_sha256",
            "expected_revision",
        )
    }
    if training:
        review["training"] = training
    if directory == project.root / ("local-bundle-" + digest):
        review["download_glibc"] = manifest["glibc"]
    review.update(
        id=identity,
        alias=alias,
        host_key_sha256=client.profile.host_key_sha256,
        python_sha256=host["python_sha256"],
        python=host["python"],
        arch=host["arch"],
        engine_version=manifest["engine_version"],
        wheel_count=len(manifest["wheels"]),
        total_bytes=total,
        transfer_bytes=transfer,
        required_bytes=required,
        available_bytes=free,
        expires_at=(datetime.now(UTC) + timedelta(hours=1)).isoformat(),
    )
    private = dict(
        cfg=cfg,
        directory=str(directory),
        draft_id=request["draft_id"],
        draft_revision=request["draft_revision"],
        approved_runtime=approved_runtime,
        initial_offsets=[n for n, _ in offsets],
    )
    status = dict(
        state="planned",
        message="Ready for review. No files transferred.",
        uploaded_bytes=0,
        verified_at=None,
        runtime_sha256=None,
        installed_bytes=None,
        reused=False,
        profile_revision=None,
        job_id=None,
    )
    data = dict(schema=SCHEMA, review=review, private=private, status=status)
    data["plan_sha256"] = _bind(data)
    key = remote._document_id("compute-provision", alias)
    old = next((env for env in _plans(project) if env["id"] == key), None)
    if old:
        _require(
            old["data"]["status"]["state"] not in ("uploading", "running", "queued", "unknown"),
            "Check or cancel the current setup first",
        )
    project.put_document("policy", key, data, expected_revision=old["revision"] if old else 0)
    return {"plan": _public(data)}


def _root(cfg):
    return cfg["workspace"] + "/.loci-compute-v1/" + cfg["slot"]


def dispatch(project, operation, request, *, guard=None):
    if operation in ("inspect_host", "plan_setup"):
        keys = _DRAFT if operation == "inspect_host" else _PLAN
        if operation == "plan_setup" and "training" in request:
            _require(request["training"] in ("cpu", "cu126"), "Unknown training worker")
            keys = keys | {"training"}
        remote._exact(request, keys, "Compute setup")
        draft = _draft(project, request)
        client = _client(project, draft)
        if operation == "inspect_host":
            return {"host": _inspect(client)[1]}
        return _plan(project, request, draft, client)
    return _reconcile(project, operation, request, guard)


def _approved_blocks(stream, record, start, prefix, first_bytes):
    # Authenticate the entire wheel before releasing any of it. Bind each
    # outbound block to that first pass too, including resumed partial files.
    state = _prefix(stream, start)
    message = "A worker file changed after approval"
    if start or prefix is not None:
        _require(state.hexdigest() == prefix, message)
    ranges = []
    remaining = record["size"] - start
    length = first_bytes
    while remaining:
        n = min(length, remaining)
        data = stream.read(n)
        _require(len(data) == n, message)
        ranges.append((n, prefix, hashlib.sha256(data).digest()))
        state.update(data)
        del data
        prefix = state.hexdigest()
        remaining -= n
        length = _WINDOW
    _require(not stream.read(1) and state.hexdigest() == record["sha256"], message)
    stream.seek(start)
    for size, expected_prefix, digest in ranges:
        data = stream.read(size)
        _require(len(data) == size and hashlib.sha256(data).digest() == digest, message)
        yield expected_prefix, data


def _send(client, config, directory, records, offsets, extra, guard, progress):
    """Bound each transport window. Verify each reopened source before egress."""
    remaining = sum(rec["size"] - offset for rec, (offset, _) in zip(records, offsets, strict=True))
    chunks = []
    buf = bytearray()

    def flush():
        nonlocal remaining
        guard()
        response = _call(
            client,
            boot.FILES,
            dict(config, mode="upload", chunks=chunks, required=remaining + extra),
            bytes(buf),
        )
        _require(response == {"ok": True})
        remaining -= len(buf)
        progress(len(buf))
        chunks.clear()
        buf.clear()

    for record, (start, prefix) in zip(records, offsets, strict=True):
        if start == record["size"]:
            continue
        with compute_bundle.open_plain(directory / record["name"], record["size"]) as stream:
            blocks = _approved_blocks(stream, record, start, prefix, _WINDOW - len(buf))
            for expected_prefix, data in blocks:
                chunks.append([record, start, expected_prefix, len(data)])
                buf.extend(data)
                start += len(data)
                if len(buf) == _WINDOW:
                    flush()
    if buf:
        flush()


def _submission(plan, cfg):
    r = remote._resource(plan["resources"])
    sched = plan["scheduler"]
    if sched == "direct":
        return []
    label = "loci_" + plan["id"][:10]
    account = ["-A", plan["account"]] if plan["account"] else []
    if sched == "slurm":
        return [
            cfg["binary"] + "/sbatch",
            "--parsable",
            "-J",
            label,
            "-p",
            plan["queue"],
            *account,
            "-o",
            "/dev/null",
            "-e",
            "/dev/null",
            "-N",
            "1",
            "-n",
            "1",
            "-c",
            str(r.cpus),
            "--mem",
            str(r.memory_mb) + "M",
            "-t",
            str(r.wall_minutes),
            *(["--gpus=1"] if r.gpus else []),
        ]
    size = (
        f"select=1:ncpus={r.cpus}:mem={r.memory_mb}mb"
        if sched == "pbspro"
        else f"nodes=1:ppn={r.cpus},mem={r.memory_mb}mb"
    )
    if r.gpus:
        size += ":ngpus=1" if sched == "pbspro" else ",ngpus=1"
    return [
        cfg["binary"] + "/qsub",
        "-N",
        label,
        "-q",
        plan["queue"],
        *account,
        "-o",
        "/dev/null",
        "-e",
        "/dev/null",
        "-l",
        "walltime=" + r.walltime,
        "-l",
        size,
    ]


def _job(client, plan, private, submit, records=None):
    cfg = dict(
        private["cfg"],
        plan_sha256=plan["plan_sha256"],
        scheduler=plan["scheduler"],
        mode="submit" if submit else "status",
    )
    script = None
    if submit:
        args = dict(
            cfg,
            engine_version=plan["engine_version"],
            bundle_sha256=plan["bundle_sha256"],
            timeout=plan["resources"]["wall_minutes"] * 60 - 60,
            approved_runtime=private["approved_runtime"],
        )
        command = shlex.join([cfg["base"], "-I", "-B", "-", canonical_json(args)])
        script = (
            f"#!/bin/sh\nexec {command} <<'LOCI_PYTHON'\n"
            f"INSTALL = {INSTALL_SCRIPT!r}\nCHECK = {boot.NUMERICAL_CHECK!r}\n"
            f"{boot.ALLOCATED}\nLOCI_PYTHON\n"
        ).encode()
        _require(len(script) <= 98304)
        cfg.update(
            records=records,
            script_sha256=hashlib.sha256(script).hexdigest(),
            submit=_submission(plan, cfg),
        )
    answer = _call(client, boot.JOB, cfg, script)
    _require(isinstance(answer, dict) and answer.get("plan_sha256") == plan["plan_sha256"])
    job = answer["job_id"]
    _require(
        (job is None or valid_remote_job_id(plan["scheduler"], job) and _TOKEN.fullmatch(job))
        and (plan["job_id"] is None or plan["job_id"] == job)
    )
    if job is None:
        return dict(
            state="unknown",
            message="Submission is reserved. Check with the site before starting another setup.",
        )
    state = answer["state"]
    _require(state in {"queued", "running", "complete", "unknown"})
    if state != "complete":
        return dict(
            state=state,
            job_id=job,
            message={
                "queued": "Waiting for a compute allocation.",
                "running": "The worker is preparing or checking the synthetic image.",
                "unknown": "Could not confirm the job state. Check again before starting "
                "another setup.",
            }[state],
        )
    receipt = answer["receipt"]
    _require(receipt["plan_sha256"] == plan["plan_sha256"] and type(receipt["ok"]) is bool)
    if "timed_out" in receipt:
        _require(receipt["timed_out"] is True and not receipt["ok"])
    if not receipt["ok"]:
        checking = receipt.get("stage") == "check"
        if receipt.get("timed_out"):
            reason = (
                "The device check timed out. Check the runtime and device on this worker."
                if checking
                else "Installation ran out of time. Review a new plan with a longer time limit."
            )
        elif not checking:
            reason = "Installation failed. Check Python, storage quota and site permissions."
        elif plan.get("training"):
            reason = "Training check failed. Check the selected device, driver, storage and worker."
        else:
            reason = "The synthetic image check failed."
        return dict(
            state="failed",
            job_id=job,
            message=reason + " The previous target is unchanged.",
        )
    bins = [0] * 96
    bins[0], bins[19], bins[95] = 3999, 49, 48
    probe = dict(device="cpu", shape=[64, 64], histogram=bins)
    training = plan.get("training")
    if training:
        probe.update(
            training=training,
            optimizer="adamw",
            target="cuda" if training == "cu126" else "cpu",
            cpu_parity=True,
        )
    _require(canonical_json(receipt["smoke"]) == canonical_json(probe))
    info = receipt["installed"]
    remote._exact(
        info,
        {"schema", "runtime_sha256", "installed_bytes", "reused", "files"},
        "Runtime inventory",
    )
    _require(
        info["schema"] == "loci.compute-install/v1"
        and _HEX.fullmatch(info["runtime_sha256"])
        and type(info["installed_bytes"]) is int
        and 0 < info["installed_bytes"] < (11 if training else 5) << 30
        and type(info["files"]) is int
        and 0 < info["files"] <= 120001
        and type(info["reused"]) is bool
        and (not info["reused"] or info["runtime_sha256"] == private["approved_runtime"])
    )
    return dict(
        state="verified",
        job_id=job,
        runtime_sha256=info["runtime_sha256"],
        reused=info["reused"],
        installed_bytes=info["installed_bytes"],
        verified_at=timestamp(),
        message=(
            f"Verified an optimizer step on {'CUDA' if training == 'cu126' else 'CPU'}, "
            "CPU inference agreement and all 4,096 synthetic TIFF pixels."
            if training
            else "CPU worker verified. The 64 × 64 TIFF matched all 4,096 expected pixel "
            "counts. GPU execution was not tested."
        ),
    )


def _publish(project, env, draft, plan, cfg, status, guard):
    from types import SimpleNamespace

    root = _root(cfg)
    parent = str(PurePosixPath(root).parent)
    pin = dict(
        root=root,
        base=cfg["base"],
        bundle_sha256=plan["bundle_sha256"],
        python_sha256=cfg["python_sha256"],
        runtime_sha256=status["runtime_sha256"],
    )
    params = {
        k: plan[k]
        for k in ("alias", "scheduler", "resources", "queue", "account", "expected_revision")
    }
    params.update(
        draft["private_connection"],
        runtime_python=root + "/runtime/bin/python",
        remote_project_root=parent + "/inputs",
        remote_output_root=parent + "/outputs",
        scheduler_bin_dir=cfg["binary"],
        allow_direct_compute=plan["scheduler"] == "direct",
        pbs_gpu_resource="ngpus" if plan["scheduler"] in {"pbs", "pbspro"} else None,
        remote_input_roots=[],
        connect_timeout_seconds=10,
    )
    target = remote._prepare_profile(
        SimpleNamespace(project=project), params, setup=(pin, plan["id"], plan["python"])
    )
    target_revision = plan["expected_revision"] + 1
    data = {
        **env["data"],
        "status": {**env["data"]["status"], **status, "profile_revision": target_revision},
    }
    # Commit the receipt and the matching target together. A cancellation or
    # permission change racing publication either wins the lock or sees both.
    with project.connection() as conn:
        conn.execute("BEGIN IMMEDIATE")
        guard()
        for doc_id, revision, payload in (
            (remote._profile_id(plan["alias"]), target_revision, target),
            (env["id"], env["revision"] + 1, data),
        ):
            row = dict(
                kind="policy", id=doc_id, revision=revision, data=payload, updated_at=timestamp()
            )
            conn.execute(
                "INSERT OR REPLACE INTO documents VALUES(?,?,?,?)",
                ("policy", doc_id, revision, canonical_json(row)),
            )
        guard()
    return {"plan": _public(data)}


def _verify_return(client, cfg, plan, answer):
    from .compute_installer import VERIFY_SCRIPT

    result = client._ssh(
        (
            cfg["base"],
            "-I",
            "-B",
            "-c",
            VERIFY_SCRIPT,
            _root(cfg),
            plan["bundle_sha256"],
            cfg["python_sha256"],
            answer["runtime_sha256"],
        ),
        timeout=180,
        output_limit=4096,
        check=False,
    )
    if result.returncode:
        return False
    checked = json.loads(result.stdout)
    return (
        checked.get("schema") == "loci.compute-install/v1"
        and checked.get("runtime_sha256") == answer["runtime_sha256"]
        and checked.get("installed_bytes") == answer["installed_bytes"]
    )


def _reconcile(project, operation, request, guard):
    apply = operation == "apply_setup"
    remote._exact(
        request,
        {"id", "plan_sha256", "approved"} if apply else {"id", "plan_sha256"},
        "Worker setup",
    )
    _require(not apply or request["approved"] is True, "Explicit setup approval is required")

    def current():
        env = next((p for p in _plans(project) if p["data"]["review"]["id"] == request["id"]), None)
        _require(
            env and _public(env["data"])["plan_sha256"] == request["plan_sha256"],
            "This setup was superseded. Review the current plan.",
        )
        return env

    env = current()
    plan = _public(env["data"])
    private = env["data"]["private"]
    cfg = private["cfg"]

    def save(**fields):
        nonlocal env, plan
        status = {**env["data"]["status"], **fields}
        env = remote._put(project, env, {**env["data"], "status": status})
        plan = _public(env["data"])
        return {"plan": plan}

    if plan["state"] == "cancelled":
        return {"plan": plan}
    if operation == "cancel_setup":
        _require(plan["state"] != "verified", "This target has already been registered")
        return save(
            state="cancelled",
            message="Setup cancelled. An already submitted job may finish. No target will "
            "be registered.",
        )
    if plan["state"] in ("verified", "failed"):
        return {"plan": plan}

    def live():
        if guard:
            guard()
        _require(
            current()["revision"] == env["revision"],
            "Setup revision changed. Check the current plan.",
        )
        if plan["state"] in ("planned", "uploading"):
            _require(
                datetime.fromisoformat(plan["expires_at"]) > datetime.now(UTC), "Setup plan expired"
            )

    def before_effect():
        live()
        _target_revision(project, plan)
        _draft(project, private)

    before_effect()
    draft = _draft(project, private)
    client = _client(project, draft)
    host, _ = _inspect(client)
    options = _options(
        host, dict(plan, allow_direct_compute=plan["scheduler"] == "direct"), plan.get("training")
    )
    if plan.get("training"):
        options["training"] = plan["training"]
    _require(
        all(cfg[k] == v for k, v in options.items())
        and host["python"] == plan["python"]
        and host["arch"] == plan["arch"],
        "The remote host or Python changed. Prepare another plan.",
    )
    if plan["state"] in ("planned", "uploading"):
        if not apply and plan["state"] == "planned":
            return {"plan": plan}
        directory = Path(private["directory"])
        manifest = compute_bundle.read_bundle(directory, plan["bundle_sha256"])
        _require(
            manifest.get("training") == plan.get("training"), "The training profile has changed"
        )
        records, extra = _files(directory, manifest, plan["bundle_sha256"])
        offsets = _offsets(directory, client, cfg, records, private["approved_runtime"])
        _require(offsets is not None, "The installation changed after planning")
        _require(
            all(n >= old for (n, _), old in zip(offsets, private["initial_offsets"], strict=True)),
            "Previously approved files changed. Prepare another plan.",
        )
        sent = sum(n for n, _ in offsets) - sum(private["initial_offsets"])
        _require(
            plan["uploaded_bytes"] <= sent <= plan["transfer_bytes"],
            "Staging changed since approval",
        )
        _require(
            host["work"][plan["workspace"]][1] >= extra + plan["transfer_bytes"] - sent,
            "Insufficient free space for installation",
        )
        save(
            state="uploading",
            uploaded_bytes=sent,
            message="Transfer is resumable. Only missing verified bytes will be sent.",
        )
        if not apply:
            return {"plan": plan}

        def progress(size):
            save(uploaded_bytes=plan["uploaded_bytes"] + size)

        _send(client, cfg, directory, records, offsets, extra, before_effect, progress)
        before_effect()
        _require(plan["uploaded_bytes"] == plan["transfer_bytes"])
        # Persist uncertainty *before* the SSH call. Neither status nor a repeated
        # approval is allowed to submit another job, even after a process crash.
        save(
            state="unknown",
            message="Checking whether the scheduler accepted this setup. Do not submit "
            "another copy.",
        )
        before_effect()
        answer = _job(client, plan, private, True, records)
    else:
        before_effect()
        answer = _job(client, plan, private, False)
    before_effect()
    if answer["state"] == "verified":
        try:
            verified = _verify_return(client, cfg, plan, answer)
        except (RemoteComputeError, OSError):
            before_effect()
            return save(
                state="unknown",
                job_id=answer["job_id"],
                message="The worker finished, but verification was interrupted. "
                "Check status to verify the files again without submitting another job.",
            )
        if not verified:
            return save(
                state="unknown",
                job_id=answer["job_id"],
                message="Could not recheck the installed files. The target remains unchanged.",
            )
        answer["verified_at"] = timestamp()
        return _publish(project, env, draft, plan, cfg, answer, before_effect)
    return save(**answer)
