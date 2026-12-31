"""Desktop provisioning protocol and durable authorization. No live connections."""

import hashlib
import io
import json
import os
import subprocess
import sys
import zipfile
from pathlib import Path

import pytest
from test_compute_targets import ssh_fixture

from loci_engine import compute_bootstrap as boot
from loci_engine import compute_provision as setup
from loci_engine import compute_setup_mcp as assistant
from loci_engine import compute_targets as targets
from loci_engine import research_remote
from loci_engine.remote_compute import RemoteComputeClient, RemoteComputeError
from loci_engine.research_project import ResearchProject

pytestmark = pytest.mark.skipif(os.name != "posix", reason="SSH target settings are POSIX only")


def digest(raw):
    return hashlib.sha256(raw).hexdigest()


def test_real_local_numerical_recipe_through_worker(tmp_path):
    raw = subprocess.check_output(
        [sys.executable, "-IB", "-c", boot.NUMERICAL_CHECK, "0.2.0"], cwd=tmp_path
    )
    value = json.loads(raw)
    assert value["device"] == "cpu" and value["shape"] == [64, 64]
    assert [(i, n) for i, n in enumerate(value["histogram"]) if n] == [
        (0, 3999),
        (19, 49),
        (95, 48),
    ]
    assert not list(tmp_path.iterdir())


class Session:
    lost = False
    interrupt = False
    done = False
    defect = None
    submitted = 0
    sent = 0

    def __init__(self, tmp_path, monkeypatch):
        ssh_fixture(tmp_path, monkeypatch)
        self.store = str(tmp_path / "compute-targets-v1.loci-study")
        self.supplied = {}
        self.raw = {}
        self.host = dict(
            arch="x86_64",
            python="3.13",
            base="/opt/private/bin/python3",
            python_sha256="d" * 64,
            glibc="2.34",
            bins={"pbspro": "/opt/pbs/bin"},
            work={"scratch": ["/scratch/private", 1 << 30]},
            uid=15,
            has_venv=True,
            has_apptainer=False,
        )
        directory = tmp_path / "bundle"
        directory.mkdir()
        with zipfile.ZipFile(directory / "engine.whl", "w") as archive:
            archive.writestr("test.txt", b"fixture")
        self.raw["engine.whl"] = (directory / "engine.whl").read_bytes()
        self.raw["manifest.json"] = b"manifest"
        (directory / "manifest.json").write_bytes(self.raw["manifest.json"])
        manifest = dict(
            arch="x86_64",
            python="3.13",
            glibc="2.28",
            engine_version="0.2.0",
            wheels=[
                dict(
                    name="engine.whl",
                    size=len(self.raw["engine.whl"]),
                    sha256=digest(self.raw["engine.whl"]),
                )
            ],
        )
        self.manifest = manifest
        monkeypatch.setattr(setup.compute_bundle, "read_bundle", lambda *args: manifest)
        monkeypatch.setattr(setup, "_call", self.transport)
        monkeypatch.setattr(setup, "_verify_return", lambda *args: self.defect != "inventory")
        monkeypatch.setattr(
            RemoteComputeClient,
            "verify_host_identity",
            lambda client: client.profile.host_key_sha256,
        )
        draft = self.rpc("import_ssh", alias="fixture")["draft"]
        self.draft = dict(draft_id=draft["id"], draft_revision=draft["revision"])
        self.opts = dict(
            **self.draft,
            expected_revision=0,
            bundle_directory=str(directory),
            bundle_sha256=digest(self.raw["manifest.json"]),
            workspace="scratch",
            scheduler="pbspro",
            queue="free",
            account=None,
            resources=dict(cpus=1, memory_mb=4096, wall_minutes=5, gpus=0),
            allow_direct_compute=False,
        )

    def rpc(self, op, **params):
        reply = targets.dispatch(self.store, op, params)
        rendered = json.dumps(reply)
        for secret in (
            self.store,
            "/scratch/private",
            "/opt/private",
            "identity_file",
            "known_hosts_file",
            "bundle_directory",
        ):
            assert secret not in rendered
        return reply

    def plan(self, **overrides):
        result = self.rpc("plan_setup", **(self.opts | overrides))["plan"]
        self.key = {k: result[k] for k in ("id", "plan_sha256")}
        return result

    def apply(self):
        return self.rpc("apply_setup", approved=True, **self.key)["plan"]

    def status(self):
        return self.rpc("setup_status", **self.key)["plan"]

    def transport(self, client, script, cfg=None, body=None):
        if script == boot.PROBE:
            return self.host
        if script == boot.FILES:
            if cfg["mode"] == "check":
                if self.defect == "orphan" and not hasattr(self, "orphan_slot"):
                    self.orphan_slot = cfg["slot"]
                    return {"offsets": None}
                self.slot = cfg["slot"]
                return {
                    "offsets": [
                        [len(b), digest(b)] if (b := self.supplied.get(rec["name"])) else [0, None]
                        for rec in cfg["records"]
                    ]
                }
            for rec, n, _, count in cfg["chunks"]:
                prior = self.supplied.get(rec["name"], b"")
                assert len(prior) == n
                chunk, body = body[:count], body[count:]
                if self.interrupt:
                    self.interrupt = False
                    self.supplied[rec["name"]] = prior + chunk[:3]
                    self.sent += 3
                    raise RemoteComputeError("Offline")
                self.sent += len(chunk)
                self.supplied[rec["name"]] = prior + chunk
            assert not body
            return {"ok": True}
        assert script == boot.JOB
        if cfg["mode"] == "submit":
            self.submitted += 1
            assert self.supplied == self.raw
            assert cfg["script_sha256"] == digest(body) and b"loci_engine.worker" in body
            assert self.submitted == 1
            self.argv = cfg["submit"]
            if self.lost:
                raise RemoteComputeError("Lost reply")
        result = dict(job_id="123.site", plan_sha256=cfg["plan_sha256"], state="queued")
        if self.done:
            hist = [0] * 96
            hist[0], hist[19], hist[95] = 3999, 49, 48
            result.update(
                state="complete",
                receipt=dict(
                    plan_sha256=cfg["plan_sha256"],
                    ok=True,
                    installed=dict(
                        schema="loci.compute-install/v1",
                        runtime_sha256="a" * 64,
                        files=400,
                        installed_bytes=5000,
                        reused=False,
                    ),
                    smoke=dict(shape=[64, 64], device="cpu", histogram=hist),
                ),
            )
            if cfg.get("training") and self.defect != "training":
                result["receipt"]["smoke"].update(
                    training=cfg["training"],
                    optimizer="adamw",
                    target="cuda" if cfg["training"] == "cu126" else "cpu",
                    cpu_parity=True,
                )
            if self.defect == "pixels":
                hist[19] -= 1
            if self.defect in ("install-timeout", "check-timeout", "contradiction"):
                result["receipt"].update(
                    ok=self.defect == "contradiction",
                    timed_out=True,
                    stage="install" if self.defect == "install-timeout" else "check",
                )
            if self.defect == "job":
                result["job_id"] = "124.site"
            if self.defect == "plan":
                result["receipt"]["plan_sha256"] = "e" * 64
            if self.defect == "reuse":
                result["receipt"]["installed"]["reused"] = True
        return result


@pytest.fixture
def session(tmp_path, monkeypatch):
    return Session(tmp_path, monkeypatch)


def test_approval_resumes_missing_bytes_recovers_ack_and_registers_exact_target(
    session, monkeypatch
):
    monkeypatch.setattr(setup, "_WINDOW", 42)
    assert session.rpc("inspect_host", **session.draft)["host"]["schedulers"] == ["pbspro"]
    first = session.plan()
    assert not session.sent and not session.submitted
    assert session.rpc("list")["setup_plans"] == [first]
    with pytest.raises(ValueError):
        session.rpc("apply_setup", approved=1, **session.key)
    with pytest.raises(ValueError):
        session.rpc("apply_setup", approved=True, id=first["id"], plan_sha256="e" * 64)
    session.interrupt = True
    with pytest.raises(RemoteComputeError):
        session.apply()
    assert session.status()["uploaded_bytes"] == 3
    session.lost = True
    with pytest.raises(RemoteComputeError):
        session.apply()
    assert session.rpc("list")["setup_plans"][0]["state"] == "unknown"
    assert session.apply()["job_id"] == "123.site"
    assert session.sent == first["total_bytes"]
    assert (
        session.argv[:1] == ["/opt/pbs/bin/qsub"] and "select=1:ncpus=1:mem=4096mb" in session.argv
    )
    assert session.rpc("list")["targets"] == []
    session.done = True
    result = session.status()
    assert (
        result == session.apply()
        and result["state"] == "verified"
        and result["profile_revision"] == 1
    )
    assert session.submitted == 1
    [target] = session.rpc("list")["targets"]
    assert target["runtime_ready"] and target["revision"] == 1
    [stored] = research_remote._profiles(ResearchProject(session.store))
    profile = research_remote._profile_from_data(stored["data"])
    assert profile.managed["runtime_sha256"] == "a" * 64
    session.rpc("forget", id=target["id"], revision=1)
    assert session.rpc("list")["targets"] == [] and not session.rpc("list").get("setup_plans")


@pytest.mark.parametrize(
    "stage,advice", [("install", "longer time limit"), ("check", "device check timed out")]
)
def test_setup_deadline_does_not_register_or_submit_again(session, stage, advice):
    session.plan()
    session.apply()
    session.done = True
    session.defect = stage + "-timeout"
    result = session.status()
    assert result["state"] == "failed" and advice in result["message"]
    assert session.submitted == 1 and not session.rpc("list")["targets"]


@pytest.mark.parametrize("defect", ["pixels", "job", "plan", "reuse", "contradiction"])
def test_mismatched_results_never_register(session, defect):
    session.plan()
    session.apply()
    session.done = True
    session.defect = defect
    with pytest.raises(ValueError):
        session.status()
    assert not session.rpc("list")["targets"]


def test_supersession_identity_and_interrupted_publication(session):
    session.plan()
    previous = session.key
    session.plan()
    with pytest.raises(ValueError, match="superseded"):
        session.rpc("apply_setup", approved=True, **previous)
    session.host["python_sha256"] = "e" * 64
    with pytest.raises(ValueError, match="host or Python"):
        session.apply()
    session.host["python_sha256"] = "d" * 64
    session.apply()
    session.done = True
    assert session.rpc("cancel_setup", **session.key)["plan"]["state"] == "cancelled"
    assert session.status()["state"] == "cancelled"
    assert session.rpc("list")["targets"] == []


def test_ssh_alias_key_drift_is_rejected(session, monkeypatch):
    session.plan()
    original = targets._resolve_ssh
    monkeypatch.setattr(
        targets, "_resolve_ssh", lambda *a: original(*a) | {"host_key_sha256": "changed"}
    )
    with pytest.raises(ValueError, match="host identity"):
        session.apply()
    assert session.sent == 0


@pytest.mark.parametrize(
    "bad",
    [
        {"queue": "-A"},
        {"account": "site;echo"},
        {"workspace": "/tmp"},
        {"allow_direct_compute": True},
        {"scheduler": "direct", "queue": None, "allow_direct_compute": True},
    ],
)
def test_invalid_resource_authority_never_stages(session, bad):
    with pytest.raises(ValueError):
        session.plan(**bad)
    assert session.sent == 0


def test_standalone_requires_explicit_opt_in_and_no_queue(session):
    session.host["bins"] = {}
    with pytest.raises(ValueError):
        session.plan(scheduler="direct", queue=None)
    plan = session.plan(scheduler="direct", queue=None, allow_direct_compute=True)
    assert setup._submission(plan, {}) == []
    assert not session.sent


def test_slurm_arguments_and_no_space(session):
    session.host["bins"] = {"slurm": "/opt/slurm/bin"}
    session.host["work"]["scratch"][1] = 1
    with pytest.raises(ValueError, match="Insufficient"):
        session.plan(scheduler="slurm")
    session.host["work"]["scratch"][1] = 1 << 30
    plan = session.plan(scheduler="slurm", account="lab")
    args = setup._submission(plan, {"binary": "/opt/slurm/bin"})
    assert args[:2] == ["/opt/slurm/bin/sbatch", "--parsable"] and "lab" in args and "4096M" in args


def test_revoke_between_upload_windows_stops_further_effects(session, monkeypatch):
    monkeypatch.setattr(setup, "_WINDOW", 25)
    session.plan()

    def guard():
        if session.sent > 0:
            raise ValueError("Revoked")

    with pytest.raises(ValueError, match="Revoked"):
        setup.dispatch(
            ResearchProject(session.store),
            "apply_setup",
            session.key | {"approved": True},
            guard=guard,
        )
    assert session.sent == 25 and session.submitted == 0
    assert session.status()["uploaded_bytes"] == 25


def test_changed_file_after_consent_blocked_before_transfer(session):
    session.plan()
    (Path(session.opts["bundle_directory"]) / "engine.whl").write_bytes(b"corrupt")
    with pytest.raises((ValueError, zipfile.BadZipFile)):
        session.apply()
    assert not session.sent


def test_alias_reimport_cannot_strand_a_live_job(session):
    session.plan()
    session.apply()
    again = session.rpc("import_ssh", alias="fixture")["draft"]
    assert again["revision"] == session.draft["draft_revision"]
    session.done = True
    assert session.status()["state"] == "verified"


def test_unpinned_old_runtime_gets_fresh_location(session):
    session.defect = "orphan"
    session.plan()
    assert session.slot != session.orphan_slot
    session.apply()
    session.done = True
    assert session.status()["state"] == "verified"


def test_changed_runtime_between_job_and_status_does_not_register(session):
    session.plan()
    session.apply()
    session.done = True
    session.defect = "inventory"
    assert session.status()["state"] == "unknown"
    assert not session.rpc("list")["targets"]


def test_interrupted_inventory_check_resumes_without_resubmitting(session, monkeypatch):
    session.plan()
    job_id = session.apply()["job_id"]
    session.done = True

    def dropped(*args):
        raise RemoteComputeError("Command transport failed: ssh")

    with monkeypatch.context() as scope:
        scope.setattr(setup, "_verify_return", dropped)
        pending = session.status()
    assert pending["state"] == "unknown" and pending["job_id"] == job_id
    assert "Check status" in pending["message"]
    assert not session.rpc("list")["targets"]
    confirmed = session.status()
    assert confirmed["state"] == "verified" and confirmed["job_id"] == job_id
    assert session.submitted == 1


def test_registration_and_receipt_roll_back_together(session):
    import sqlite3

    session.plan()
    session.apply()
    session.done = True
    store = ResearchProject(session.store)
    with store.connection() as con:
        con.execute("""CREATE TRIGGER simulate_fault BEFORE INSERT ON documents
        WHEN NEW.record LIKE '%"state":"verified"%'
        BEGIN SELECT RAISE(ABORT, 'forced'); END""")
    with pytest.raises(sqlite3.IntegrityError, match="forced"):
        session.status()
    assert not session.rpc("list")["targets"]
    assert session.rpc("list")["setup_plans"][0]["state"] == "queued"
    with store.connection() as con:
        con.execute("DROP TRIGGER simulate_fault")
    assert session.status()["state"] == "verified"
    with pytest.raises(ValueError, match="already"):
        session.rpc("cancel_setup", **session.key)


def test_managed_reconnect_uses_only_base_and_job_verifies_inventory(tmp_path):
    from test_remote_compute import FakeRunner, _profile, _request

    from loci_engine.compute_installer import VERIFY_SCRIPT

    pin = {
        "base": "/usr/bin/python3",
        "python_sha256": "a" * 64,
        "bundle_sha256": "b" * 64,
        "runtime_sha256": "c" * 64,
        "root": "/scratch/example/.loci-compute-v1/" + "1" * 64,
    }
    runtime = pin["root"] + "/runtime/bin/python"
    client = RemoteComputeClient(
        _profile(tmp_path, managed=pin, runtime_python=runtime), FakeRunner()
    )
    assert client._control("pass")[0:3] == (pin["base"], "-I", "-B")
    script = client.build_script(_request()).decode()
    assert script.index(VERIFY_SCRIPT) < script.index("exec " + runtime)
    assert pin["runtime_sha256"] in script
    subprocess.run(["/bin/sh", "-n"], input=script, text=True, check=True)
    with pytest.raises(RemoteComputeError, match="overridden"):
        client.build_script(_request(), "/usr/bin/python3")


@pytest.mark.parametrize(("profile", "gpus"), [("cpu", 0), ("cu126", 1)])
def test_training_setup_is_a_distinct_explicit_allocation(session, profile, gpus):
    session.manifest["training"] = profile
    session.manifest["glibc"] = "2.34"
    with pytest.raises(ValueError, match="type and bundle"):
        session.plan()
    with pytest.raises(ValueError, match="one GPU"):
        session.plan(training=profile, resources=session.opts["resources"] | {"gpus": 1 - gpus})
    assert not session.sent
    plan = session.plan(training=profile, resources=session.opts["resources"] | {"gpus": gpus})
    assert plan["training"] == profile
    safe = assistant._agent_plan(plan)
    assert safe["training"] == profile and safe["resources"]["gpus"] == gpus
    assert not ({"queue", "account", "python_sha256", "host_key_sha256", "alias"} & safe.keys())
    with pytest.raises(ValueError):
        assistant._agent_plan({**plan, "training": "cu126" if not gpus else "cpu"})
    cfg = {"binary": "/opt/private/bin"}
    for scheduler, expected in [("pbspro", ":ngpus=1"), ("pbs", ",ngpus=1"), ("slurm", "--gpus=1")]:
        assert (
            expected in " ".join(setup._submission(plan | {"scheduler": scheduler}, cfg))
        ) == bool(gpus)
    assert session.apply()["state"] == "queued"
    session.done = True
    assert session.status()["state"] == "verified"
    assert session.submitted == 1


def test_training_requires_optimizer_probe_as_well_as_pixel_check(session):
    session.manifest["training"] = "cpu"
    session.plan(training="cpu")
    session.apply()
    session.defect = "training"
    session.done = True
    with pytest.raises(ValueError):
        session.status()
    assert not session.rpc("list")["targets"]


def test_streamed_resumed_upload_authenticates_first_and_second_pass(monkeypatch):
    monkeypatch.setattr(setup, "_WINDOW", 7)
    data = bytes(range(35))
    record = dict(size=len(data), sha256=digest(data))
    source = io.BytesIO(data)
    blocks = setup._approved_blocks(source, record, 2, digest(data[:2]), 5)
    assert next(blocks) == (digest(data[:2]), data[2:7])
    assert next(blocks) == (digest(data[:7]), data[7:14])
    source.getbuffer()[20] ^= 1
    with pytest.raises(ValueError, match="changed"):
        next(blocks)
    # Even a changed last byte blocks the first send.
    with pytest.raises(ValueError, match="changed"):
        next(setup._approved_blocks(io.BytesIO(source.getvalue()), record, 0, None, 7))
    with pytest.raises(ValueError, match="changed"):
        next(setup._approved_blocks(io.BytesIO(data), record, 2, digest(data[:1]), 7))


def test_missing_or_mismatched_profile_never_transfers(session):
    for profile in ("cpu", "cu126", "cuda", False, None):
        with pytest.raises(ValueError):
            session.plan(training=profile)
    assert not session.sent and not session.submitted
