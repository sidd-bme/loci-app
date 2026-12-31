"""Actual study plans, transfers and remote workers with a local scheduler double."""

from __future__ import annotations

import json
import os
import sys
from pathlib import Path

import pytest
import test_research_training as examples
from test_research_remote import LocalTransport, TransportState, _profile_request

from loci_engine import research_remote, training_fit
from loci_engine.remote_compute import (
    RemoteJobIdentity,
    RemoteJobStatus,
    SubprocessRunner,
)
from loci_engine.research_project import ResearchProject
from loci_engine.training_files import load_json
from loci_engine.training_runs import location
from loci_engine.workbench import Workbench


class Scheduler(LocalTransport):
    phase = "queued"
    reconnect_id = "123.fixture"
    current = None
    training_ready = True

    def check_training_runtime(self, *, sampler):
        from loci_engine.training_config import SAMPLERS

        assert sampler in SAMPLERS
        if not self.training_ready:
            raise RuntimeError("training worker missing")

    def stage(self, manifest, *, check):
        check()
        assert len(manifest.entries) == 1
        assert manifest.entries[0].remote_relative_path == "fields.bin"
        return super().stage(manifest)

    def submit(self, request):
        self.state.submit_calls += 1
        self.current = request
        if self.state.fail_submit_once:
            self.state.fail_submit_once = False
            raise RuntimeError("lost acknowledgement")
        return self.reconnect(request)

    def reconnect(self, request):
        assert self.current == request
        return RemoteJobIdentity(
            request.request_key,
            request.request_sha256,
            self.profile.scheduler,
            self.reconnect_id,
            "submitted",
        )

    @property
    def root(self):
        return self.local_path(self.profile.run_root(self.current.request_key))

    @property
    def output(self):
        return self.local_path(self.profile.output_root(self.current.request_key))

    def status(self, identity):
        return RemoteJobStatus(identity, self.phase, "no paths")

    def training_record(self, identity, name):
        assert identity == self.reconnect(self.current)
        return load_json(self.output / name) if (self.output / name).exists() else None

    def run(self):
        self.run_local_worker(self.root / "request.json")
        self.phase = "finished"


@pytest.fixture
def target(tmp_path, monkeypatch):
    profile = _profile_request(tmp_path)
    profile["resources"]["memory_mb"] = 4096
    state = TransportState()
    clients = []

    def factory(p):
        if not clients:
            clients.append(Scheduler(p, state))
        assert clients[0].profile == p
        return clients[0]

    monkeypatch.setattr(research_remote, "_client_factory", factory)
    with_bench = Workbench(ResearchProject.create(tmp_path / "remote.loci-study", "Local"))
    try:
        wb = with_bench
        wb.execute("remote_profile_save", profile)
        wb.execute("remote_readiness", {"alias": profile["alias"]})
        a = examples.field(wb, tmp_path, 1)
        b = {**examples.field(wb, tmp_path, 2), "split": "test"}
        dataset = wb.execute(
            "training_freeze",
            examples.examples(a, b, rights={**examples.RIGHTS, "remote_training": True}),
        )["dataset"]
        request = examples.training_request(wb, dataset, working_bytes=1024**3)
        request["spec"]["target"] = profile["alias"]
        plan = wb.execute("training_plan", request["spec"])
        assert plan["estimate"]["transfer_upper_bytes"] > 0
        request.update(
            transfer=True, retrieve=True, authorization_sha256=plan["authorization_sha256"]
        )
        yield wb, request, clients[0], b
    finally:
        with_bench.close()


def status(wb, request):
    return wb.execute("training_status", {"run_id": request["run_id"]})


def control(wb, request, action="refresh"):
    current = status(wb, request)["remote"]
    return wb.execute(
        "training_remote",
        {
            "run_id": request["run_id"],
            "request_sha256": current["request_sha256"],
            "job_id": current["job_id"],
            "action": action,
        },
    )


def test_launch_stage_precedes_each_transfer_and_disappears_after_submission(target, monkeypatch):
    wb, request, client, _ = target
    observed = []

    def inspect(name):
        original = getattr(client, name)

        def checking(*args, **kwargs):
            # The renderer polls the local study during a potentially slow call.
            current = status(wb, request)
            observed.append((name, current["job"]["launch_stage"]))
            assert current["job"]["state"] == "running"
            return original(*args, **kwargs)

        monkeypatch.setattr(client, name, checking)

    for method in (
        "check_training_runtime",
        "setup_roots",
        "reserve",
        "stage",
        "stage_request_and_script",
        "submit",
    ):
        inspect(method)
    examples.start(wb, request)
    assert observed == [
        ("check_training_runtime", "checking-worker"),
        ("setup_roots", "preparing-space"),
        ("reserve", "reserving"),
        ("stage", "uploading"),
        ("stage_request_and_script", "installing-request"),
        ("submit", "submitting"),
    ]
    final = status(wb, request)
    assert "launch_stage" not in final["job"]
    assert final["remote"]["state"] == "submitted"


def test_training_launch_uses_probed_worker_despite_user_pythonpath(target, tmp_path):
    import shlex
    import subprocess
    import venv

    from test_remote_compute import FakeRunner, _profile

    from loci_engine.remote_compute import RemoteComputeClient, RemoteComputeError

    wb, request, transport, _ = target
    examples.start(wb, request)
    submitted = transport.current
    assert submitted is not None
    scheduled = []
    for scheduler in ("pbs", "pbspro", "slurm", "direct"):
        profile = _profile(tmp_path, scheduler, allow_direct_compute=scheduler == "direct")
        client = RemoteComputeClient(profile, FakeRunner())
        tokens = shlex.split(client.build_script(submitted).decode().splitlines()[-1])
        assert tokens[:6] == [
            "exec",
            profile.runtime_python,
            "-I",
            "-B",
            "-m",
            "loci_engine.research_cli",
        ]
        scheduled.append(tokens[1:])
        with pytest.raises(RemoteComputeError, match="training interpreter"):
            client.build_script(submitted, "/home/other/runtime/python")
        if scheduler == "direct":
            assert client._submission_command(submitted, None) == tokens[1:]
            with pytest.raises(RemoteComputeError, match="training interpreter"):
                client._submission_command(submitted, "/home/other/runtime/python")
    # Stand in for the remote interpreter and scheduler working directory. No
    # pip, network or installed user packages. A v1 shadow would print 1.
    base = tmp_path / "interpreter"
    venv.EnvBuilder(with_pip=False, symlinks=os.name != "nt").create(base)
    python = base / ("Scripts/python.exe" if os.name == "nt" else "bin/python")
    path = subprocess.check_output(
        [str(python), "-I", "-B", "-c", "import sysconfig; print(sysconfig.get_path('purelib'))"],
        text=True,
    )
    shadow = tmp_path / "old"
    for version, folder in [(1, shadow), (2, Path(path.strip()))]:
        package = folder / "loci_engine"
        package.mkdir(parents=True)
        (package / "__init__.py").write_text("")
        (package / "research_cli.py").write_text(f"print({version})")

    def launch(args):
        return subprocess.check_output(
            [str(python), *args],
            cwd=tmp_path,
            env={**os.environ, "PYTHONPATH": str(shadow), "PYTHONSAFEPATH": "1"},
            text=True,
        ).strip()

    assert launch(scheduled[0][3:]) == "1"
    for command in scheduled:
        assert launch(command[1:]) == "2"


def test_missing_scheduler_id_cannot_report_a_successful_launch_or_trigger_resubmission(target):
    import uuid

    from loci_engine.research_jobs import run_job, submit_job

    wb, request, client, _ = target
    client.reconnect_id = None
    job = submit_job(wb, request, uuid.uuid4().hex, "training_start")
    with pytest.raises(RuntimeError, match="Reconnect"):
        run_job(wb, job["id"])
    assert wb.project.job(job["id"])["state"] == "failed"
    attempt = status(wb, request)["remote"]
    assert attempt["state"] == "unknown" and attempt["job_id"] is None
    with pytest.raises(ValueError, match="Reconnect"):
        examples.start(wb, request, "training_resume")

    cold = Workbench(ResearchProject(wb.project.root))
    try:
        assert control(cold, request)["remote"]["state"] == "unknown"
        client.reconnect_id = "928.fixture"
        recovered = control(cold, request)["remote"]
        assert recovered["job_id"] == "928.fixture" and recovered["state"] == "queued"
        assert recovered["request_sha256"] == attempt["request_sha256"]
        assert client.state.submit_calls == 1
    finally:
        cold.close()


@pytest.mark.parametrize("stage", ["preparing", "unknown"])
def test_keep_interrupted_launch_as_history_only_after_explicit_local_choice(
    target, monkeypatch, stage, tmp_path
):
    from loci_engine.research_session import clone_study
    from loci_engine.training_runs import verify_saved_copy

    wb, request, client, _ = target

    def interrupt(*args, **kwargs):
        raise RuntimeError("Upload interrupted")

    if stage == "preparing":
        monkeypatch.setattr(client, "stage", interrupt)
    else:
        client.reconnect_id = None
    with pytest.raises(RuntimeError, match="Upload interrupted|Reconnect"):
        examples.start(wb, request)
    original = status(wb, request)["remote"]
    assert original["state"] == stage
    with pytest.raises(ValueError, match="Reconnect or finish"):
        verify_saved_copy(wb.project)
    # Keeping a record is local. Neither an upload nor a cancellation is authorized.
    monkeypatch.setattr(research_remote, "_client_factory", lambda *a: pytest.fail("network"))
    result = control(wb, request, "archive")["remote"]
    assert result["state"] == "archived" and result["archived_from"] == stage
    assert result["request_sha256"] == original["request_sha256"]
    copied = tmp_path / "history.loci-study"
    clone_study(wb.project, copied)
    cold = Workbench(ResearchProject(copied))
    try:
        verify_saved_copy(cold.project)
        assert status(cold, request)["remote"] == result
        for action in ("archive", "refresh", "cancel", "retrieve", "cleanup"):
            with pytest.raises(ValueError, match="history"):
                control(cold, request, action)
        with pytest.raises(ValueError, match="history"):
            examples.start(cold, request, "training_resume")
    finally:
        cold.close()


def test_never_archive_an_identified_job_even_if_the_scheduler_is_unavailable(target):
    wb, request, client, _ = target
    examples.start(wb, request)
    client.phase = "unknown"
    previous = control(wb, request)["remote"]
    assert previous["job_id"] and previous["state"] == "unknown"
    with pytest.raises(ValueError, match="without a scheduler ID"):
        control(wb, request, "archive")
    assert status(wb, request)["remote"] == previous


def test_reconnect_after_lost_submission_without_duplicate_or_test_data(target):
    wb, request, client, withheld = target
    client.state.fail_submit_once = True
    with pytest.raises(RuntimeError, match="lost acknowledgement"):
        examples.start(wb, request)
    raw = (client.root / "request.json").read_text()
    assert withheld["result_id"] not in raw
    assert withheld["revision_hash"] not in raw
    output_root = client.profile.output_root(client.current.request_key)
    assert json.loads(raw)["output_root"] == output_root
    local_parent = json.dumps(str(wb.project.root.parent))[1:-1]
    assert "Well 1" not in raw and local_parent not in raw.replace(output_root, "")
    assert "Generated examples" not in raw
    assert len(json.loads(raw)["plan"]["fields"]) == 1
    root = location(wb.project, request["run_id"])
    assert not (root / "fields.bin").exists() and not (root / "inputs").exists()
    cold = Workbench(ResearchProject(wb.project.root))
    try:
        assert status(cold, request)["remote"]["state"] == "submitting"
        assert control(cold, request)["remote"]["state"] == "queued"
        with pytest.raises(ValueError, match="Reconnect"):
            examples.start(cold, request, "training_resume")
        assert client.state.submit_calls == 1
        encoded_status = json.dumps(status(cold, request))
        assert client.profile.remote_project_root not in encoded_status
        assert client.profile.remote_output_root not in encoded_status
        assert local_parent not in encoded_status
        with pytest.raises(ValueError, match="Verify a local"):
            control(cold, request, "cleanup")
        client.run()
        result = control(cold, request)
        assert result["remote"]["state"] == "retrieved"
        assert status(cold, request)["receipt"] == result["receipt"]
        assert not list(client.root.glob(".training-*"))
        assert not list(root.glob(".return-*"))
        assert (root / "output" / "weights.safetensors").read_bytes() == (
            client.output / "weights.safetensors"
        ).read_bytes()
        assert control(cold, request, "cleanup")["remote"]["state"] == "cleaned"
        assert client.state.cleanup_calls == 1
    finally:
        cold.close()


@pytest.mark.parametrize("request_stop", [False, True])
def test_remote_resume_reuses_verified_checkpoint_in_new_attempt(target, monkeypatch, request_stop):
    wb, request, client, _ = target
    examples.start(wb, request)
    first = client.current
    fit = training_fit.fit

    def stop_after_epoch(*args, **kwargs):
        progress = kwargs["progress"]

        def interrupt(row):
            progress(row)
            if row["stage"] == "checkpoint":
                raise InterruptedError("stop")

        return fit(*args, **{**kwargs, "progress": interrupt})

    with monkeypatch.context() as local:
        local.setattr(training_fit, "fit", stop_after_epoch)
        with pytest.raises(InterruptedError):
            client.run()
    if request_stop:
        control(wb, request, "cancel")
    client.phase = "failed"
    original = client.training_record
    with monkeypatch.context() as m:
        m.setattr(
            client, "training_record", lambda *_: (_ for _ in ()).throw(ValueError("link lost"))
        )
        with pytest.raises(ValueError, match="link lost"):
            control(wb, request)
        assert status(wb, request)["remote"]["state"] == "unknown"
    failure = control(wb, request)["remote"]
    assert failure["state"] == "failed" and failure["has_checkpoint"]
    assert failure["cancel_requested"] is request_stop
    assert failure["checkpoint_epoch"] == 1
    checkpoint = load_json(client.output / "last.json")
    with monkeypatch.context() as m:
        m.setattr(
            client,
            "training_record",
            lambda _identity, name: (
                {**checkpoint, "sha256": "0" * 64}
                if name == "last.json"
                else original(_identity, name)
            ),
        )
        with pytest.raises(ValueError, match="checkpoint has changed"):
            examples.start(wb, request, "training_resume")
        assert client.state.submit_calls == 1
    examples.start(wb, request, "training_resume")
    assert client.current.request_key != first.request_key
    assert (
        load_json(client.root / "request.json")["previous"]["checkpoint_sha256"]
        == checkpoint["sha256"]
    )
    client.run()
    result = control(wb, request)["receipt"]["result"]
    assert result["curve"][:1] == checkpoint["state"]["curve"]
    assert len(result["curve"]) == 2
    control(wb, request, "cleanup")
    assert client.state.cleanup_calls == 2


def test_changed_scheduler_identity_cannot_cancel_and_unknown_must_wait(target):
    wb, request, client, _ = target
    examples.start(wb, request)
    client.reconnect_id = "124.fixture"
    with pytest.raises(ValueError, match="different training job"):
        control(wb, request, "cancel")
    client.reconnect_id = "123.fixture"
    client.phase = "unknown"
    with pytest.raises(ValueError, match="confirmed active"):
        control(wb, request, "cancel")
    with pytest.raises(ValueError, match="Reconnect"):
        examples.start(wb, request, "training_resume")
    assert not client.state.cancelled and client.state.submit_calls == 1
    client.phase = "running"
    assert control(wb, request, "cancel")["remote"]["state"] == "cancelling"
    assert client.state.cancelled


def test_missing_worker_sends_nothing_and_corrupted_transit_fails_closed(target):
    wb, request, client, _ = target
    client.training_ready = False
    with pytest.raises(RuntimeError, match="worker missing"):
        examples.start(wb, request)
    assert client.current is None
    client.training_ready = True
    examples.start(wb, request, "training_resume")
    packet = client.root / "fields.bin"
    raw = packet.read_bytes()
    packet.write_bytes(raw[:-1] + bytes([raw[-1] ^ 1]))
    with pytest.raises(ValueError, match="transit"):
        client.run()
    assert not (client.output / "output-manifest.json").exists()
    assert not list(client.root.glob(".training-*"))
    assert status(wb, request)["receipt"] is None


def test_remote_mismatched_return_does_not_publish(target):
    wb, request, client, _ = target
    examples.start(wb, request)
    client.run()
    path = client.output / "weights.safetensors"
    raw = path.read_bytes()
    path.write_bytes(raw[:-1] + bytes([raw[-1] ^ 1]))
    with pytest.raises(ValueError):
        control(wb, request)
    assert status(wb, request)["receipt"] is None
    assert not (location(wb.project, request["run_id"]) / "output" / "weights.safetensors").exists()


def test_upload_poll_can_cancel_the_owned_process():
    n = 0

    def stop():
        nonlocal n
        n += 1
        if n == 2:
            raise InterruptedError("stop upload")

    with pytest.raises(InterruptedError, match="stop upload"):
        SubprocessRunner().run(
            [sys.executable, "-c", "import time;time.sleep(20)"],
            transfer_check=stop,
            timeout_seconds=4,
        )
    assert n == 2


def test_remote_worker_advertises_accepted_sampling_versions_without_loading_torch(tmp_path):
    import subprocess
    from types import SimpleNamespace

    from loci_engine.remote_compute import CommandResult, RemoteComputeClient, RemoteComputeError
    from loci_engine.training_config import LEGACY_SAMPLER, SAMPLER

    # Run the exact -c probe against both generations of training_config.
    # This process must never initialize Torch or the training runtime.
    root = tmp_path / "loci_engine"
    root.mkdir()
    (root / "__init__.py").touch()
    for target in (tmp_path / "torch.py", root / "training_transport.py"):
        target.write_text("raise RuntimeError('must not import')")
    cfg = root / "training_config.py"
    cfg.write_text(f"SAMPLER = {LEGACY_SAMPLER!r}\n")
    calls = []

    def ssh(command, **options):
        assert command[:4] == ("python", "-I", "-B", "-c")
        assert options["check"] is False
        calls.append(command)
        prefix = (
            f"import sys; sys.path.insert(0, {str(tmp_path)!r}); "
            "import importlib.metadata; importlib.metadata.version=lambda name:'2.13.0+cu126'; "
        )
        run = subprocess.run(
            [sys.executable, "-I", "-B", "-c", prefix + command[-1]],
            text=True,
            capture_output=True,
            check=True,
        )
        return CommandResult(run.returncode, run.stdout, run.stderr)

    client = SimpleNamespace(
        _require_tested_connection=lambda: calls.append("checked"),
        _verify_managed_worker=lambda: calls.append("managed"),
        profile=SimpleNamespace(runtime_python="python"),
        _ssh=ssh,
    )
    probe = RemoteComputeClient.check_training_runtime
    with pytest.raises(RemoteComputeError, match="No images sent"):
        probe(client, sampler="unknown")
    assert not calls
    probe(client, sampler=LEGACY_SAMPLER)
    assert calls[:2] == ["checked", "managed"]
    with pytest.raises(RemoteComputeError, match="No images sent"):
        probe(client, sampler=SAMPLER)
    cfg.write_text(f"SAMPLER = {SAMPLER!r}\nSAMPLERS = ({LEGACY_SAMPLER!r}, SAMPLER)\n")
    for sampler in (SAMPLER, LEGACY_SAMPLER):
        probe(client, sampler=sampler)
