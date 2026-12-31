"""Run the exact SSH programs locally with synthetic bytes and an inert submit stub."""

import hashlib
import json
import os
import stat
import subprocess
import sys
from contextlib import contextmanager
from pathlib import Path

import pytest

from loci_engine.compute_bootstrap import ALLOCATED, FILES, JOB

pytestmark = pytest.mark.skipif(os.name != "posix", reason="POSIX bootstrap programs")
BASE = Path(sys.executable).resolve()
SCRIPT = b"# inert fixture, never executed\n"
MANIFEST = b'{"schema":"fixture"}'
WHEEL = b"synthetic wheel bytes"


def _sha(raw):
    return hashlib.sha256(raw).hexdigest()


def _record(name, raw):
    return {"name": name, "size": len(raw), "sha256": _sha(raw)}


DOC = _record("manifest.json", MANIFEST)
PACKAGE = _record("test_cpu-1.2.3-py3-none-any.whl", WHEEL)


@pytest.fixture
def cfg(tmp_path):
    workspace = tmp_path.resolve() / "workspace"
    workspace.mkdir(mode=0o700)
    with BASE.open("rb") as stream:
        fingerprint = hashlib.file_digest(stream, "sha256").hexdigest()
    return {
        "uid": os.getuid(),
        "base": str(BASE),
        "python_sha256": fingerprint,
        "workspace": str(workspace),
        "slot": "a" * 64,
        "id": "b" * 32,
    }


def _home(cfg):
    return Path(cfg["workspace"]) / ".loci-compute-v1"


def _root(cfg):
    return _home(cfg) / cfg["slot"]


def _part(cfg):
    return _home(cfg) / ("parts-" + cfg["slot"]) / PACKAGE["sha256"]


def _job(cfg):
    return _home(cfg) / ("job-" + cfg["id"])


def _private(path, raw):
    path.write_bytes(raw)
    path.chmod(0o600)


def _run(script, cfg, mode, *, body=b"", reject=False, **options):
    data = {**cfg, "mode": mode, **options}
    result = subprocess.run(
        [BASE, "-I", "-B", "-c", script, json.dumps(data)],
        cwd=Path(cfg["workspace"]).parent,
        env={"PATH": "", "HOME": cfg["workspace"]},
        input=body,
        capture_output=True,
        timeout=10,
        check=False,
    )
    if reject:
        assert result.returncode != 0 and result.stdout == b""
        return None
    assert result.returncode == 0, result.stderr
    assert not result.stderr
    return json.loads(result.stdout)


def _upload(cfg, raw, *, record=PACKAGE, prefix=b"", count=None, required=1, reject=False):
    return _run(
        FILES,
        cfg,
        "upload",
        body=raw,
        chunks=[
            [
                record,
                len(prefix),
                _sha(prefix) if prefix else None,
                len(raw) if count is None else count,
            ]
        ],
        required=required,
        reject=reject,
    )


@contextmanager
def _exclusive_lock(folder):
    import fcntl

    descriptor = os.open(folder, os.O_RDONLY | os.O_DIRECTORY)
    try:
        fcntl.flock(descriptor, fcntl.LOCK_EX | fcntl.LOCK_NB)
        yield
    finally:
        os.close(descriptor)


def test_installer_deadline_publishes_the_failed_stage_without_private_output(cfg):
    for folder in (_home(cfg), _root(cfg), _job(cfg)):
        folder.mkdir(mode=0o700)
    settings = {
        **cfg,
        "scheduler": "direct",
        "plan_sha256": "c" * 64,
        "bundle_sha256": "d" * 64,
        "timeout": 0,
    }
    script = "INSTALL = 'import time; time.sleep(1)'\n" + ALLOCATED
    result = subprocess.run(
        [BASE, "-I", "-B", "-c", script, json.dumps(settings)],
        env={"PATH": os.defpath, "HOME": cfg["workspace"]},
        timeout=10,
        capture_output=True,
    )
    assert result.returncode == 1 and result.stdout == result.stderr == b""
    assert json.loads((_job(cfg) / "receipt.json").read_bytes()) == {
        "plan_sha256": settings["plan_sha256"],
        "ok": False,
        "stage": "install",
        "timed_out": True,
    }


def test_setup_deadline_allows_the_installer_to_remove_its_stage(cfg):
    for folder in (_home(cfg), _root(cfg), _job(cfg)):
        folder.mkdir(mode=0o700)
    settings = {
        **cfg,
        "scheduler": "direct",
        "plan_sha256": "c" * 64,
        "bundle_sha256": "d" * 64,
        "timeout": 0,
    }
    install = """import signal, sys, tempfile
from pathlib import Path
def cancel(*_):
    raise SystemExit(1)
signal.signal(signal.SIGTERM, cancel)
with tempfile.TemporaryDirectory(prefix='.install-', dir=sys.argv[1]):
    Path('ready').touch()
    signal.pause()
"""
    # Establish readiness before triggering the deadline, independent of machine load.
    ready = """import time
                while not Path("ready").is_file() and child.poll() is None:
                    time.sleep(0.01)
                output, _ = child.communicate(timeout=timeout)"""
    script = f"INSTALL = {install!r}\n" + ALLOCATED.replace(
        "output, _ = child.communicate(timeout=timeout)", ready
    )
    neighbor = _root(cfg) / "preserve"
    neighbor.touch()
    result = subprocess.run(
        [BASE, "-I", "-B", "-c", script, json.dumps(settings)],
        env={"PATH": os.defpath, "HOME": cfg["workspace"]},
        timeout=10,
        capture_output=True,
    )
    assert result.returncode == 1 and result.stdout == result.stderr == b""
    assert (_job(cfg) / "ready").exists()
    assert list(_root(cfg).iterdir()) == [neighbor]
    assert json.loads((_job(cfg) / "receipt.json").read_bytes())["timed_out"] is True


def test_interrupted_batch_keeps_prefix_invisible_and_resumes_exactly(cfg):
    records = [DOC, PACKAGE]
    assert _run(FILES, cfg, "check", records=records) == [[0, None], [0, None]]
    assert not _home(cfg).exists()
    prefix = WHEEL[:9]
    _run(
        FILES,
        cfg,
        "upload",
        chunks=[[record, 0, None, record["size"]] for record in records],
        required=len(MANIFEST) + len(WHEEL),
        body=MANIFEST + prefix,
        reject=True,
    )
    root = _root(cfg)
    target = root / "wheels" / PACKAGE["name"]
    assert (root / "manifest.json").read_bytes() == MANIFEST
    assert _part(cfg).read_bytes() == prefix
    assert not target.exists()
    assert _run(FILES, cfg, "check", records=records) == [
        [len(MANIFEST), _sha(MANIFEST)],
        [len(prefix), _sha(prefix)],
    ]
    _upload(cfg, WHEEL, reject=True)
    assert _part(cfg).read_bytes() == prefix
    assert _upload(cfg, WHEEL[len(prefix) :], prefix=prefix) == {"ok": True}
    assert not _part(cfg).exists()
    assert target.read_bytes() == WHEEL
    assert stat.S_IMODE(target.stat().st_mode) == 0o600
    assert stat.S_IMODE(root.stat().st_mode) == 0o700
    assert _run(FILES, cfg, "check", records=records) == [
        [record["size"], record["sha256"]] for record in records
    ]
    _upload(cfg, WHEEL, reject=True)
    assert target.read_bytes() == WHEEL


def test_changed_prefix_and_wrong_final_hash_never_publish(cfg):
    prefix = WHEEL[:7]
    _upload(cfg, prefix)
    corrupt = b"!" * len(prefix)
    _part(cfg).write_bytes(corrupt)
    assert _run(FILES, cfg, "check", records=[PACKAGE]) == [[len(prefix), _sha(corrupt)]]
    _upload(cfg, WHEEL[len(prefix) :], prefix=prefix, reject=True)
    assert _part(cfg).read_bytes() == corrupt
    _part(cfg).write_bytes(prefix)
    _upload(cfg, b"x" * (len(WHEEL) - len(prefix)), prefix=prefix, reject=True)
    assert not (_root(cfg) / "wheels" / PACKAGE["name"]).exists()


def test_disconnect_before_first_byte_preserves_empty_prefix_identity(cfg):
    _upload(cfg, b"", count=len(WHEEL), reject=True)
    offsets = _run(FILES, cfg, "check", records=[PACKAGE])
    assert offsets == [[0, _sha(b"")]]
    _run(
        FILES,
        cfg,
        "upload",
        chunks=[[PACKAGE, *offsets[0], len(WHEEL)]],
        required=len(WHEEL),
        body=WHEEL,
    )
    assert not _part(cfg).exists()
    assert (_root(cfg) / "wheels" / PACKAGE["name"]).read_bytes() == WHEEL


def test_complete_file_tamper_and_store_lock(cfg):
    _upload(cfg, WHEEL)
    target = _root(cfg) / "wheels" / PACKAGE["name"]
    with _exclusive_lock(_root(cfg)):
        _run(FILES, cfg, "check", records=[PACKAGE], reject=True)
        _upload(cfg, MANIFEST, record=DOC, reject=True)
    assert not (_root(cfg) / DOC["name"]).exists()
    target.write_bytes(b"x" * len(WHEEL))
    _run(FILES, cfg, "check", records=[PACKAGE], reject=True)
    _upload(cfg, WHEEL, reject=True)
    assert target.read_bytes() == b"x" * len(WHEEL)


def test_files_refuse_insufficient_space_and_overlong_chunks(cfg):
    _upload(cfg, WHEEL, required=1 << 60, reject=True)
    _upload(cfg, WHEEL, count=0, reject=True)
    _upload(cfg, WHEEL + b"!", reject=True)
    assert not _part(cfg).exists()
    assert not (_root(cfg) / "wheels" / PACKAGE["name"]).exists()


def test_upload_rejects_bytes_beyond_declared_framing(cfg):
    _upload(cfg, WHEEL + b"!", count=len(WHEEL), reject=True)
    target = _root(cfg) / "wheels" / PACKAGE["name"]
    if target.exists():
        assert target.read_bytes() == WHEEL


def test_upload_rejects_changed_host_identity_and_linked_workspace(cfg):
    _upload({**cfg, "uid": cfg["uid"] + 1}, WHEEL, reject=True)
    _upload({**cfg, "python_sha256": "0" * 64}, WHEEL, reject=True)
    alias = Path(cfg["workspace"]).with_name("alias")
    alias.symlink_to(cfg["workspace"])
    _upload({**cfg, "workspace": str(alias)}, WHEEL, reject=True)
    assert not _home(cfg).exists()


def test_files_refuse_links_and_nonprivate_state(cfg):
    _upload(cfg, MANIFEST, record=DOC)
    other = Path(cfg["workspace"]).parent / "owned-elsewhere"
    _private(other, WHEEL[:2])
    part = _part(cfg)
    for link in (part.symlink_to, part.hardlink_to):
        link(other)
        _run(FILES, cfg, "check", records=[PACKAGE], reject=True)
        _upload(cfg, WHEEL[2:], prefix=WHEEL[:2], reject=True)
        part.unlink()
    assert other.read_bytes() == WHEEL[:2]
    _private(part, WHEEL[:2])
    part.chmod(0o644)
    _run(FILES, cfg, "check", records=[PACKAGE], reject=True)
    part.unlink()
    wheels = _root(cfg) / "wheels"
    wheels.chmod(0o755)
    _upload(cfg, WHEEL, reject=True)
    wheels.rmdir()
    wheels.symlink_to(other.parent)
    _upload(cfg, WHEEL, reject=True)
    assert not (other.parent / PACKAGE["name"]).exists()


@pytest.mark.parametrize(
    "changes", [{"name": "../outside.whl"}, {"name": "tool.sh"}, {"sha256": "../outside"}]
)
def test_file_records_cannot_escape_owned_folders(cfg, changes):
    _upload(cfg, WHEEL[:3], record={**PACKAGE, **changes}, reject=True)
    assert not (_home(cfg) / "outside").exists()
    assert not (_root(cfg) / "outside.whl").exists()


@pytest.mark.parametrize("key", ["slot", "id"])
def test_untrusted_components_are_rejected_before_writing(cfg, key):
    _upload({**cfg, key: "../outside"}, WHEEL, reject=True)
    assert not (Path(cfg["workspace"]) / "outside").exists()


@pytest.fixture
def scheduler(cfg):
    _upload(cfg, MANIFEST, record=DOC)
    # This executable reads the inert script and records the call, but cannot
    # start a job. No real scheduler executable is present on the child PATH.
    stub = Path(cfg["workspace"]).parent / "fake-submit"
    stub.write_text(
        f"#!{BASE} -IB\n"
        "from pathlib import Path\n"
        "import sys\n"
        "with Path(__file__).with_suffix('.calls').open('ab') as log:\n"
        "    log.write(Path(sys.argv[-1]).read_bytes())\n"
        "print(sys.argv[1])\n"
    )
    stub.chmod(0o700)
    cfg.update(
        scheduler="pbspro",
        submit=[str(stub), "1234.site"],
        plan_sha256="c" * 64,
        script_sha256=_sha(SCRIPT),
    )
    return stub.with_suffix(".calls")


@pytest.mark.parametrize(
    ("kind", "reply", "job_id"), [("pbspro", "1234.site", "1234.site"), ("slurm", "92;lab", "92")]
)
def test_job_reconnect_and_status_never_resubmit(cfg, scheduler, kind, reply, job_id):
    cfg["scheduler"] = kind
    cfg["submit"][1] = reply
    queued = {"plan_sha256": cfg["plan_sha256"], "job_id": job_id, "state": "queued"}
    assert _run(JOB, cfg, "submit", body=SCRIPT) == queued
    job = _job(cfg)
    assert (job / "reservation").read_text() == cfg["plan_sha256"]
    assert (job / "install.sh").read_bytes() == SCRIPT
    assert _run(JOB, cfg, "status") == queued
    assert _run(JOB, cfg, "submit", body=SCRIPT) == queued
    with _exclusive_lock(job):
        _run(JOB, cfg, "submit", body=SCRIPT, reject=True)
    _private(job / "started", b"1")
    assert _run(JOB, cfg, "status") == {**queued, "state": "running"}
    receipt = {"ok": True, "plan_sha256": cfg["plan_sha256"]}
    _private(job / "receipt.json", json.dumps(receipt).encode())
    assert _run(JOB, cfg, "status") == {**queued, "state": "complete", "receipt": receipt}
    _run(JOB, cfg, "submit", plan_sha256="f" * 64, body=SCRIPT, reject=True)
    assert scheduler.read_bytes() == SCRIPT


def test_lost_scheduler_acknowledgement_preserves_ambiguous_reservation(cfg, scheduler):
    ambiguous = {"plan_sha256": cfg["plan_sha256"], "job_id": None, "state": "unknown"}
    assert _run(JOB, cfg, "submit", submit=[cfg["submit"][0], ""], body=SCRIPT) == ambiguous
    assert not (_job(cfg) / "identity.json").exists()
    assert _run(JOB, cfg, "status") == ambiguous
    assert _run(JOB, cfg, "submit", body=SCRIPT) == ambiguous
    assert scheduler.read_bytes() == SCRIPT


def test_submit_recovers_verified_full_partial_left_before_rename(cfg, scheduler):
    part = _part(cfg)
    _private(part, WHEEL)
    unrelated = part.with_name("e" * 64)
    _private(unrelated, b"other transfer")
    target = _root(cfg) / "wheels" / PACKAGE["name"]
    assert _run(FILES, cfg, "check", records=[PACKAGE]) == [[len(WHEEL), _sha(WHEEL)]]
    assert part.exists() and not target.exists()
    cfg["records"] = [DOC, PACKAGE]
    _run(JOB, cfg, "submit", body=SCRIPT + b"!", reject=True)
    assert part.read_bytes() == WHEEL and not target.exists()
    with _exclusive_lock(_root(cfg)):
        _run(JOB, cfg, "submit", body=SCRIPT, reject=True)
    assert not scheduler.exists() and not target.exists()
    reply = _run(JOB, cfg, "submit", body=SCRIPT)
    assert reply["state"] == "queued" and reply["job_id"] == "1234.site"
    assert not part.exists() and target.read_bytes() == WHEEL
    assert unrelated.read_bytes() == b"other transfer" and scheduler.read_bytes() == SCRIPT


@pytest.mark.parametrize("kind", ["changed", "incomplete", "linked"])
def test_submit_refuses_invalid_partial_without_reserving_job(cfg, scheduler, kind):
    part = _part(cfg)
    if kind == "linked":
        elsewhere = Path(cfg["workspace"]) / "original"
        _private(elsewhere, WHEEL)
        part.symlink_to(elsewhere)
    else:
        _private(part, WHEEL[:-1] if kind == "incomplete" else b"x" * len(WHEEL))
    _run(JOB, cfg, "submit", records=[DOC, PACKAGE], body=SCRIPT, reject=True)
    assert not scheduler.exists() and not (_job(cfg) / "reservation").exists()
    assert not (_root(cfg) / "wheels" / PACKAGE["name"]).exists()


@pytest.mark.parametrize("linked", [False, True])
def test_submit_rechecks_published_targets_before_reserving_job(cfg, scheduler, linked):
    _upload(cfg, WHEEL)
    target = _root(cfg) / "wheels" / PACKAGE["name"]
    if linked:
        other = Path(cfg["workspace"]) / "outside"
        target.rename(other)
        target.symlink_to(other)
    else:
        target.write_bytes(b"x" * len(WHEEL))
    _run(JOB, cfg, "submit", records=[DOC, PACKAGE], body=SCRIPT, reject=True)
    assert not scheduler.exists() and not (_job(cfg) / "reservation").exists()
    assert target.read_bytes() == (WHEEL if linked else b"x" * len(WHEEL))


def test_no_submission_on_changed_script_or_orphaned_identity(cfg, scheduler):
    _run(JOB, cfg, "submit", body=SCRIPT + b"!", reject=True)
    oversized = b"x" * 98305
    _run(JOB, cfg, "submit", body=oversized, script_sha256=_sha(oversized), reject=True)
    assert not (_job(cfg) / "reservation").exists() and not scheduler.exists()
    identity = _job(cfg) / "identity.json"
    _private(identity, b"orphaned identity")
    _run(JOB, cfg, "submit", body=SCRIPT, reject=True)
    assert identity.read_bytes() == b"orphaned identity" and not scheduler.exists()


@pytest.mark.parametrize("control", ["reservation", "identity.json", "started", "receipt.json"])
def test_job_status_rejects_linked_control_files(cfg, scheduler, control):
    _run(JOB, cfg, "submit", body=SCRIPT)
    job = _job(cfg)
    original = job / control
    other = Path(cfg["workspace"]) / "elsewhere"
    if control == "started":
        raw = b"1"
    elif control == "receipt.json":
        raw = json.dumps({"ok": True, "plan_sha256": cfg["plan_sha256"]}).encode()
    else:
        raw = original.read_bytes()
    _private(other, raw)
    original.unlink(missing_ok=True)
    original.symlink_to(other)
    _run(JOB, cfg, "status", reject=True)
    assert other.read_bytes() == raw and scheduler.read_bytes() == SCRIPT


@pytest.mark.parametrize(
    ("kind", "command", "stdout", "expected"),
    [
        ("pbspro", "qstat", "job_state = R", "running"),
        ("pbspro", "qstat", "job_state = F", "unknown"),
        ("pbspro", "qstat", "", "unknown"),
        ("slurm", "squeue", "PENDING", "queued"),
        ("slurm", "squeue", "CANCELLED", "unknown"),
    ],
)
def test_reconcile_eviction_without_trusting_last_started_marker(
    cfg, scheduler, kind, command, stdout, expected
):
    cfg["scheduler"] = kind
    cfg["submit"][1] = "512"
    cfg["binary"] = str(scheduler.parent)
    stub = scheduler.parent / command
    stub.write_text(f"#!{BASE} -IB\nprint({stdout!r})\n")
    stub.chmod(0o700)
    _run(JOB, cfg, "submit", body=SCRIPT)
    _private(_job(cfg) / "started", b"1")
    assert _run(JOB, cfg, "status")["state"] == expected
    assert scheduler.read_bytes() == SCRIPT


def test_inventory_orphan_and_prior_pin_are_distinguished(cfg):
    _upload(cfg, MANIFEST, record=DOC)
    runtime = _root(cfg) / "runtime"
    runtime.mkdir(mode=0o700)

    def inspect(pinned):
        return _run(FILES, cfg, "check", inspect_slot=True, pinned=pinned, records=[DOC])["offsets"]

    assert inspect(False) is None
    assert inspect(True) == [[len(MANIFEST), DOC["sha256"]]]
    assert runtime.is_dir()
