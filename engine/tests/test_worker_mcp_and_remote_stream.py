"""Regression tests for N-11 (readonly open), N-13 (RSS/MCP reuse), and N-08 (SSH streaming)."""

from __future__ import annotations

import contextlib
import hashlib
import json
import os
import shlex
import sqlite3
import subprocess
import sys
from collections.abc import Sequence
from pathlib import Path

import numpy as np
import pytest
import tifffile

import loci_engine.remote_compute as remote_module
import loci_engine.research_rpc as rpc_module
from loci_engine.agent_policy import load_policy
from loci_engine.agent_sessions import control_agent_session
from loci_engine.remote_compute import (
    CommandResult,
    ConnectionProfile,
    ConnectionReceipt,
    OutputEntry,
    RemoteComputeClient,
    RemoteComputeError,
    RemoteJobIdentity,
    StageEntry,
    StagingManifest,
    SubprocessRunner,
)
from loci_engine.remote_compute_windows import _output_tree
from loci_engine.research_agent_setup import create_agent_access
from loci_engine.research_mcp import PolicyAgent
from loci_engine.research_project import ResearchProject
from loci_engine.resource_limits import process_rss_bytes
from loci_engine.workbench import Workbench

FINGERPRINT = "SHA256:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA="
KEY = "a" * 32
REQUEST_SHA = "c" * 64


# ---------------------------------------------------------------------------
# N-11: Read-only viewer handle & research_rpc automatic upgrade
# ---------------------------------------------------------------------------


def test_n11_readonly_viewer_skips_report_revalidation_and_blocks_all_writes(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    study_dir = tmp_path / "study.loci-study"
    project = ResearchProject.create(study_dir, "Viewer ReadOnly Test")
    img = tmp_path / "sample.tif"
    tifffile.imwrite(img, np.full((32, 32), 120, dtype=np.uint16))
    wb = Workbench(project)
    source = wb.import_native(str(img))
    wb.close()

    # Spy on observation/report document enumeration during open_readonly_viewer.
    load_calls = 0

    def fail_if_called(*args, **kwargs):
        nonlocal load_calls
        load_calls += 1
        raise AssertionError("open_readonly_viewer must not re-validate saved reports")

    import loci_engine.research_intensity_reports as ir_mod

    monkeypatch.setattr(ir_mod, "load", fail_if_called)

    ro = ResearchProject.open_readonly_viewer(study_dir)
    assert ro.meta["project_id"] == project.meta["project_id"]
    assert ro.source(source["id"])["sha256"] == source["sha256"]
    assert load_calls == 0

    # SQLite PRAGMA query_only=ON blocks any SQL write on the readonly handle.
    with pytest.raises(sqlite3.OperationalError, match="readonly"), ro.connection() as conn:
        conn.execute("INSERT INTO metadata VALUES('k', 'v')")

    # Artifact write helpers fail closed on the readonly handle.
    with pytest.raises(PermissionError, match="Read-only viewer handle"):
        ro.store_array(np.zeros((4, 4), dtype=np.uint8))


def test_n11_rpc_uses_readonly_viewer_and_upgrades_for_non_viewer_calls(
    tmp_path: Path,
) -> None:
    study_dir = tmp_path / "study.loci-study"
    project = ResearchProject.create(study_dir, "RPC Upgrade Test")
    img = tmp_path / "plane.tif"
    tifffile.imwrite(img, np.full((32, 32), 200, dtype=np.uint16))
    wb = Workbench(project)
    source = wb.import_native(str(img))
    wb.close()

    # Reset module-global active handle so we start from cold.
    if rpc_module._ACTIVE is not None:
        rpc_module._ACTIVE.close()
        rpc_module._ACTIVE = None
        rpc_module._ACTIVE_READONLY = False

    defaults = rpc_module.dispatch_research(
        "research_execute",
        {
            "project": str(study_dir),
            "operation": "viewer_defaults",
            "request": {"source_id": source["id"]},
        },
    )
    assert "channels" in defaults
    assert rpc_module._ACTIVE_READONLY is True

    # Non-viewer RPC must upgrade cleanly to a full writable ResearchProject.
    snap = rpc_module.dispatch_research("research_snapshot", {"project": str(study_dir)})
    assert snap["project"]["project_id"] == project.meta["project_id"]
    assert rpc_module._ACTIVE_READONLY is False

    if rpc_module._ACTIVE is not None:
        rpc_module._ACTIVE.close()
        rpc_module._ACTIVE = None
        rpc_module._ACTIVE_READONLY = False


# ---------------------------------------------------------------------------
# N-13: In-process RSS sampling, MCP session reuse & revocation invalidation
# ---------------------------------------------------------------------------


def test_n13_process_rss_bytes_matches_host_without_subprocess() -> None:
    assert process_rss_bytes(0) is None
    assert process_rss_bytes(-1) is None
    assert process_rss_bytes(True) is None  # type: ignore[arg-type]
    rss = process_rss_bytes(os.getpid())
    if sys.platform == "darwin" or sys.platform.startswith("linux"):
        assert isinstance(rss, int) and rss > 1024 * 1024
        if sys.platform == "darwin":
            ps_out = subprocess.check_output(["/bin/ps", "-o", "rss=", "-p", str(os.getpid())])
            ps_bytes = int(ps_out.strip()) * 1024
            # Both sample the live process; allow modest drift between readings.
            assert abs(rss - ps_bytes) < max(64 * 1024 * 1024, ps_bytes * 0.5)


def _make_agent_bundle(
    wb: Workbench, source_id: str, dest: Path, *, memory_bytes: int = 512 * 1024**2
) -> dict:
    return create_agent_access(
        wb,
        {
            "client": "other",
            "source_id": source_id,
            "selection": {
                "x": 0,
                "y": 0,
                "width": 32,
                "height": 32,
                "t": 0,
                "c": 0,
                "z": 0,
                "level": 0,
            },
            "recipe": {
                "steps": [],
                "segmentation": {"method": "components", "threshold": 100, "min_size": 1},
                "measurement_channels": [0],
                "gates": [],
                "working_bytes": 64 * 1024**2,
            },
            "allow_preview": False,
            "allow_run": False,
            "allow_export": False,
            "export_names": [],
            "disclosures": ["geometry", "agent_metadata", "source_names"],
            "limits": {
                "cpu_seconds": 30,
                "memory_bytes": memory_bytes,
                "concurrency": 1,
            },
        },
        str(dest),
    )


def test_n13_mcp_session_reuses_readers_and_closes_immediately_on_revocation(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    study_dir = tmp_path / "study.loci-study"
    project = ResearchProject.create(study_dir, "MCP Reuse Test")
    img = tmp_path / "cell.tif"
    tifffile.imwrite(img, np.arange(32 * 32, dtype=np.uint16).reshape(32, 32))
    wb = Workbench(project)
    source = wb.import_native(str(img))

    bundle_dir = tmp_path / "bundle"
    _make_agent_bundle(wb, source["id"], bundle_dir)
    wb.close()

    policy = load_policy(bundle_dir / "agent-policy.json")
    agent = PolicyAgent(policy)
    try:
        from loci_engine.native_image import NativeImageSession

        open_count = 0
        orig_init = NativeImageSession.__init__

        def counting_init(self, *args, **kwargs):
            nonlocal open_count
            open_count += 1
            return orig_init(self, *args, **kwargs)

        monkeypatch.setattr(NativeImageSession, "__init__", counting_init)

        # Call inspect_source twice on the same session: reader should be reused!
        first = agent.inspect_source(source["id"])
        assert first["verified"] is True
        after_first = open_count
        second = agent.inspect_source(source["id"])
        assert second["verified"] is True
        assert open_count == after_first, "Expected cached session reader reuse across MCP calls"
        assert agent._session_workbench is not None
        assert source["id"] in agent._session_workbench.sessions

        # Track close() on the cached session when revoked from outside the agent.
        cached_session = agent._session_workbench.sessions[source["id"]]
        closed = False
        orig_close = NativeImageSession.close

        def spy_close(self):
            nonlocal closed
            if self is cached_session:
                closed = True
            return orig_close(self)

        monkeypatch.setattr(NativeImageSession, "close", spy_close)

        # Cross-session revocation via control_agent_session.
        admin_wb = Workbench(ResearchProject(study_dir))
        try:
            control_agent_session(
                admin_wb,
                {"action": "revoke_policy", "policy_sha256": policy.content_sha256},
            )
        finally:
            admin_wb.close()

        with pytest.raises((PermissionError, ValueError), match="revoked|paused|plain file"):
            agent.inspect_source(source["id"])
        assert closed is True, "Revocation must immediately close cached session handles"
        assert agent._session_workbench is None
        assert agent._session_project is None
    finally:
        agent.close()


def test_n13_supervisor_watch_enforces_rss_without_ps_and_cancels_on_mid_job_revoke(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    study_dir = tmp_path / "study.loci-study"
    project = ResearchProject.create(study_dir, "Watch Revoke Test")
    img = tmp_path / "cell.tif"
    tifffile.imwrite(img, np.full((32, 32), 100, dtype=np.uint16))
    wb = Workbench(project)
    source = wb.import_native(str(img))
    bundle_watch = tmp_path / "bundle_watch"
    _make_agent_bundle(wb, source["id"], bundle_watch, memory_bytes=64 * 1024**2)
    wb.close()

    policy = load_policy(bundle_watch / "agent-policy.json")
    agent = PolicyAgent(policy)
    try:
        # Spawn a harmless sleeper process to verify _watch RSS enforcement with 0 /bin/ps forks.
        job = project.submit(
            "cellpose_preview",
            {"source_id": source["id"]},
            "1" * 32,
            owner=agent.job_owner,
        )
        proc = subprocess.Popen([sys.executable, "-c", "import time; time.sleep(10)"])
        try:
            project.update_job(job["id"], expected_state="queued", state="running", pid=proc.pid)
            agent.supervisor._children[job["id"]] = proc

            def fail_if_ps(*args, **kwargs):
                raise AssertionError("_watch must use process_rss_bytes instead of /bin/ps")

            import loci_engine.resource_limits as rl_mod

            monkeypatch.setattr(subprocess, "run", fail_if_ps)
            monkeypatch.setattr(rl_mod, "process_rss_bytes", lambda _pid: 128 * 1024**2)

            agent.supervisor._watch(job["id"], proc, observe_cellpose_memory=True)
            updated = ResearchProject(study_dir).job(job["id"])
            assert updated["state"] == "failed"
            assert "exceeded its granted process memory" in (updated.get("error") or "")
        finally:
            if proc.poll() is None:
                proc.kill()
                proc.wait()

        # Now verify mid-job revocation cancels and terminates the running process promptly.
        job2 = project.submit(
            "run_recipe",
            {"source_id": source["id"]},
            "2" * 32,
            owner=agent.job_owner,
        )
        proc2 = subprocess.Popen([sys.executable, "-c", "import time; time.sleep(10)"])
        try:
            project.update_job(job2["id"], expected_state="queued", state="running", pid=proc2.pid)
            agent.supervisor._children[job2["id"]] = proc2
            admin_wb = Workbench(ResearchProject(study_dir))
            try:
                control_agent_session(
                    admin_wb,
                    {"action": "revoke_policy", "policy_sha256": policy.content_sha256},
                )
            finally:
                admin_wb.close()
            agent.supervisor._watch(job2["id"], proc2, observe_cellpose_memory=False)
            assert proc2.poll() is not None
            updated2 = ResearchProject(study_dir).job(job2["id"])
            assert updated2["state"] == "cancelled"
        finally:
            if proc2.poll() is None:
                proc2.kill()
                proc2.wait()
    finally:
        agent.close()


# ---------------------------------------------------------------------------
# N-08: Single-SSH bounded verified streaming for 50+ files & fault injection
# ---------------------------------------------------------------------------


class LocalStreamingSubprocessRunner(SubprocessRunner):
    """Local-only transport harness running the exact remote Python scripts over real pipes."""

    def __init__(self, *, mutate_stdout=None, mutate_stdin_after: int | None = None) -> None:
        self.ssh_calls: list[list[str]] = []
        self.mutate_stdout = mutate_stdout
        self.mutate_stdin_after = mutate_stdin_after

    def _assert_pinned_ssh(self, arguments: Sequence[str], *, expect_dash_t: bool) -> list[str]:
        args = list(arguments)
        assert args[0] == "ssh"
        if expect_dash_t:
            assert "-T" in args
        assert "BatchMode=yes" in args
        assert "StrictHostKeyChecking=yes" in args
        assert "ControlPath=none" in args
        assert "ClearAllForwardings=yes" in args
        assert "ForwardAgent=no" in args
        assert "UpdateHostKeys=no" in args
        self.ssh_calls.append(args)
        remote_argv = shlex.split(args[-1])
        # Replace configured remote python path with the local Python interpreter.
        return [sys.executable, *remote_argv[1:]]

    def run(
        self,
        arguments: Sequence[str],
        *,
        input_bytes: bytes | None = None,
        timeout_seconds: int = 30,
        output_limit: int = remote_module.MAX_COMMAND_OUTPUT_BYTES,
        file_size_limit: int | None = None,
        transfer_check=None,
    ) -> CommandResult:
        cmd = self._assert_pinned_ssh(arguments, expect_dash_t=False)
        proc = subprocess.run(
            cmd,
            input=input_bytes,
            capture_output=True,
            timeout=timeout_seconds,
            check=False,
        )
        return CommandResult(
            proc.returncode,
            proc.stdout.decode("utf-8", errors="replace"),
            proc.stderr.decode("utf-8", errors="replace"),
        )

    @contextlib.contextmanager
    def _open_stream_process(self, arguments: Sequence[str], *, stdin_pipe: bool):
        # Verify caller builds a pinned SSH command; mirror SubprocessRunner's -T flag.
        command = ["ssh", "-T", *arguments[1:]]
        cmd = self._assert_pinned_ssh(command, expect_dash_t=True)
        if self.mutate_stdout is not None:
            # Wrap stdout in a tiny Python filter child to test corrupt/truncated/excess streams.
            helper = (
                "import subprocess,sys\n"
                f"p=subprocess.Popen({cmd!r},stdin=subprocess.DEVNULL,"
                "stdout=subprocess.PIPE,stderr=subprocess.PIPE)\n"
                "data,err=p.communicate()\n"
                f"mode={self.mutate_stdout!r}\n"
                "if mode=='truncate': data=data[:max(1,len(data)//2)]\n"
                "elif mode=='corrupt':\n"
                " idx=data.find(b'payload-')\n"
                " if idx>=0: data=data[:idx]+b'X'+data[idx+1:]\n"
                "elif mode=='excess': data=data+b'TRAILING'\n"
                "sys.stdout.buffer.write(data); sys.stdout.buffer.flush()\n"
                "sys.stderr.buffer.write(err); sys.stderr.buffer.flush()\n"
                "raise SystemExit(p.returncode)\n"
            )
            cmd = [sys.executable, "-c", helper]
        process = subprocess.Popen(
            cmd,
            stdin=subprocess.PIPE if stdin_pipe else subprocess.DEVNULL,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            start_new_session=(os.name == "posix"),
            close_fds=True,
        )
        try:
            yield process, None
        finally:
            self._terminate_stream_process(process, None)


def _setup_local_remote_roots(tmp_path: Path):
    known_hosts = tmp_path / "known-hosts"
    known_hosts.write_text("vanda ssh-ed25519 AAAA\n")
    remote_proj = tmp_path / "remote_proj"
    remote_out = tmp_path / "remote_out"
    remote_proj.mkdir()
    remote_out.mkdir()
    profile = ConnectionProfile(
        alias="vanda",
        known_host="vanda.cluster.example",
        known_hosts_file=known_hosts,
        host_key_sha256=FINGERPRINT,
        runtime_python=sys.executable if os.name == "posix" else "/usr/bin/python3",
        remote_project_root=str(remote_proj) if os.name == "posix" else "/tmp/remote_proj",
        remote_output_root=str(remote_out) if os.name == "posix" else "/tmp/remote_out",
        scheduler="slurm",
    )
    run_root = remote_proj / ".loci-runs" / KEY
    out_root = remote_out / ".loci-runs" / KEY
    marker = json.dumps(
        {"schema": "loci.remote-run/v1", "request_key": KEY, "request_sha256": REQUEST_SHA},
        sort_keys=True,
        separators=(",", ":"),
    )
    for root in (run_root, out_root):
        root.mkdir(parents=True)
        (root / ".loci-owned.json").write_text(marker)
    return profile, run_root, out_root


@pytest.mark.skipif(os.name != "posix", reason="Uses POSIX remote root paths locally")
@pytest.mark.parametrize("files", [1, 55])
def test_stage_and_retrieve_one_stream_per_direction(tmp_path: Path, files: int) -> None:
    profile, run_root, out_root = _setup_local_remote_roots(tmp_path)
    runner = LocalStreamingSubprocessRunner()
    client = RemoteComputeClient(profile, runner)
    client._connection_receipt = ConnectionReceipt(
        profile.alias, FINGERPRINT, "Linux", "Python 3.12", "slurm", "slurm 24"
    )

    # Exercise the common single-image analysis as well as an entire plate.
    local_in = tmp_path / "local_inputs"
    local_in.mkdir()
    entries: list[StageEntry] = []
    for i in range(files):
        payload = f"payload-{i:03d}-".encode() + bytes(range(i % 200))
        path = local_in / f"f_{i:03d}.bin"
        path.write_bytes(payload)
        entries.append(
            StageEntry(
                local_path=path,
                remote_relative_path=f"wells/plate_{i // 12}/file_{i:03d}.bin",
                sha256=hashlib.sha256(payload).hexdigest(),
                size_bytes=len(payload),
            )
        )
    manifest = StagingManifest(KEY, REQUEST_SHA, tuple(entries))
    manifest_sha = client.stage(manifest)

    # The inputs and staging manifest share one connection.
    assert len(runner.ssh_calls) == 1
    assert manifest_sha == hashlib.sha256(manifest.encoded()).hexdigest()
    assert (run_root / "staging-manifest.json").read_bytes() == manifest.encoded()
    for entry in entries:
        dest = run_root / entry.remote_relative_path
        assert dest.read_bytes() == entry.local_path.read_bytes()

    # Re-staging identical content succeeds idempotently (no overwrite of differing data).
    runner.ssh_calls.clear()
    assert client.stage(manifest) == manifest_sha
    assert len(runner.ssh_calls) == 1

    # Modifying one remote file must trigger no-overwrite refusal (exit 48).
    tampered = run_root / entries[min(10, files - 1)].remote_relative_path
    tampered.write_bytes(b"different-existing-content")
    with pytest.raises(RemoteComputeError, match="streamed staging failed"):
        client.stage(manifest)
    assert tampered.read_bytes() == b"different-existing-content"

    # Read the output manifest separately before streaming any bytes.
    out_records = []
    expected_bytes: dict[str, bytes] = {}
    for i in range(files):
        rel = f"results/well_{i // 10}/out_{i:03d}.csv"
        data = f"payload-{i:03d},value={i * 7}\n".encode()
        target = out_root / rel
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(data)
        expected_bytes[rel] = data
        out_records.append(
            {
                "path": rel,
                "sha256": hashlib.sha256(data).hexdigest(),
                "size_bytes": len(data),
                "media_type": "text/csv",
            }
        )
    out_manifest = {
        "schema": "loci.remote-output/v1",
        "request_key": KEY,
        "request_sha256": REQUEST_SHA,
        "outputs": out_records,
    }
    (out_root / "output-manifest.json").write_text(json.dumps(out_manifest))

    runner.ssh_calls.clear()
    identity = RemoteJobIdentity(KEY, REQUEST_SHA, "slurm", "42", "finished")
    dest_dir = tmp_path / "retrieved"
    retrieved = client.retrieve_outputs(identity, dest_dir)
    assert len(runner.ssh_calls) == 2  # fetch_output_manifest, then stream_retrieve
    assert len(retrieved) == files
    for rel, raw in expected_bytes.items():
        assert (dest_dir / rel).read_bytes() == raw


@pytest.mark.skipif(os.name != "posix", reason="Uses POSIX remote root paths locally")
@pytest.mark.parametrize("fault", ["truncate", "corrupt", "excess"])
def test_n08_retrieve_stream_rejects_truncation_corruption_and_excess(
    tmp_path: Path, fault: str
) -> None:
    profile, _, out_root = _setup_local_remote_roots(tmp_path)
    out_records = []
    for i in range(4):
        rel = f"tables/item_{i}.csv"
        data = f"payload-{i:03d}-ok\n".encode()
        target = out_root / rel
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(data)
        out_records.append(
            {
                "path": rel,
                "sha256": hashlib.sha256(data).hexdigest(),
                "size_bytes": len(data),
                "media_type": "text/csv",
            }
        )
    (out_root / "output-manifest.json").write_text(
        json.dumps(
            {
                "schema": "loci.remote-output/v1",
                "request_key": KEY,
                "request_sha256": REQUEST_SHA,
                "outputs": out_records,
            }
        )
    )
    runner = LocalStreamingSubprocessRunner(mutate_stdout=fault)
    client = RemoteComputeClient(profile, runner)
    client._connection_receipt = ConnectionReceipt(
        profile.alias, FINGERPRINT, "Linux", "Python 3.12", "slurm", "slurm 24"
    )
    dest_dir = tmp_path / f"dest_{fault}"
    with pytest.raises(RemoteComputeError):
        client.retrieve_outputs(
            RemoteJobIdentity(KEY, REQUEST_SHA, "slurm", "99", "finished"), dest_dir
        )
    assert not dest_dir.exists(), "Failed stream retrieve must leave no partial destination"


@pytest.mark.skipif(os.name != "posix", reason="Uses POSIX remote root paths locally")
def test_n08_stage_stream_rejects_local_swap_excess_and_cancellation(tmp_path: Path) -> None:
    profile, run_root, _ = _setup_local_remote_roots(tmp_path)
    f1 = tmp_path / "a.bin"
    f2 = tmp_path / "b.bin"
    f1.write_bytes(b"first-file-bytes")
    f2.write_bytes(b"second-file-bytes")
    entries = (
        StageEntry(f1, "inputs/a.bin", hashlib.sha256(b"first-file-bytes").hexdigest(), 16),
        StageEntry(f2, "inputs/b.bin", hashlib.sha256(b"second-file-bytes").hexdigest(), 17),
    )
    manifest = StagingManifest(KEY, REQUEST_SHA, entries)
    runner = LocalStreamingSubprocessRunner()
    client = RemoteComputeClient(profile, runner)
    client._connection_receipt = ConnectionReceipt(
        profile.alias, FINGERPRINT, "Linux", "Python 3.12", "slurm", "slurm 24"
    )

    # Local file swapped before stream finishes (same size, different content).
    f2.write_bytes(b"SECOND-FILE-BYTES")
    with pytest.raises(RemoteComputeError, match="manifest identity"):
        client.stage(manifest)
    assert not (run_root / "staging-manifest.json").exists()

    # Restore f2 and test cancellation check mid-stream.
    f2.write_bytes(b"second-file-bytes")
    calls = 0

    def cancel_after_first():
        nonlocal calls
        calls += 1
        if calls >= 3:
            raise InterruptedError("cancelled by user")

    with pytest.raises(InterruptedError, match="cancelled"):
        client.stage(manifest, check=cancel_after_first)
    assert not (run_root / "staging-manifest.json").exists()

    # Excess bytes injected directly into _STAGE_STREAM_SCRIPT must fail closed.
    encoded = manifest.encoded()
    msha = hashlib.sha256(encoded).hexdigest()
    stream_payload = (
        b"LOCISTREAM1\n"
        + f"inputs/a.bin\t16\t{entries[0].sha256}\n".encode()
        + b"first-file-bytes"
        + f"inputs/b.bin\t17\t{entries[1].sha256}\n".encode()
        + b"second-file-bytes"
        + f"staging-manifest.json\t{len(encoded)}\t{msha}\n".encode()
        + encoded
        + b"LOCIDONE\t2\nEXTRA"
    )
    proc = subprocess.run(
        [
            sys.executable,
            "-c",
            remote_module._STAGE_STREAM_SCRIPT,
            str(run_root),
            KEY,
            REQUEST_SHA,
            "2",
            "33",
            msha,
        ],
        input=stream_payload,
        capture_output=True,
        check=False,
    )
    assert proc.returncode == 49
    assert not (run_root / "staging-manifest.json").exists()


def test_n08_windows_output_tree_rejects_case_collisions_and_reserved_names() -> None:
    digest = hashlib.sha256(b"x").hexdigest()
    with pytest.raises(ValueError, match="Conflicting"):
        _output_tree(
            (
                OutputEntry("dir/File.csv", digest, 1, "text/csv"),
                OutputEntry("dir/file.csv", digest, 1, "text/csv"),
            )
        )
    with pytest.raises(ValueError):
        _output_tree((OutputEntry("dir/CON.csv", digest, 1, "text/csv"),))
