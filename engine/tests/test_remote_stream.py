"""Local pipe and byte-level egress regressions for the N-08 transport."""

from __future__ import annotations

import contextlib
import hashlib
import io
import os
import stat
import subprocess
import sys
import threading
import time
from pathlib import Path
from types import SimpleNamespace

import pytest

from loci_engine.remote_compute import (
    MAX_STAGE_FILE_BYTES,
    ConnectionProfile,
    ConnectionReceipt,
    OutputEntry,
    RemoteComputeClient,
    RemoteComputeError,
    StageEntry,
    StagingManifest,
    SubprocessRunner,
)


def _manifest(tmp_path: Path) -> StagingManifest:
    entries = []
    for name, data in (("first", b"first file"), ("large", b"A" * (2 * 1024 * 1024 + 37))):
        path = tmp_path / name
        path.write_bytes(data)
        entries.append(StageEntry(path, name, hashlib.sha256(data).hexdigest(), len(data)))
    return StagingManifest("a" * 32, "b" * 64, tuple(entries))


class _Capture(SubprocessRunner):
    """Replace only the transport, recording bytes at the write boundary."""

    def __init__(self):
        self.sessions = 0
        self.sent = bytearray()
        self.on_write = None
        self.write_limit = 65536

    def run(self, *args, **kwargs):
        pytest.fail("A streamed batch must never fall back to another transport")

    @contextlib.contextmanager
    def _open_stream_process(self, arguments, *, stdin_pipe):
        assert arguments[0] == "ssh" and stdin_pipe
        self.sessions += 1

        def write(data):
            accepted = data[: self.write_limit]
            self.sent.extend(accepted)
            if self.on_write is not None:
                self.on_write()
            return len(accepted)

        yield (
            SimpleNamespace(
                stdin=SimpleNamespace(write=write, flush=lambda: None, close=lambda: None),
                stdout=io.BytesIO(b"STAGED 2\n"),
                stderr=io.BytesIO(),
                returncode=0,
                wait=lambda timeout: 0,
            ),
            None,
        )


def _client(tmp_path, runner):
    hosts = tmp_path / "known-hosts"
    hosts.write_bytes(b"fixture")
    fingerprint = "SHA256:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA="
    profile = ConnectionProfile(
        alias="fixture",
        known_host="fixture.example",
        known_hosts_file=hosts,
        host_key_sha256=fingerprint,
        runtime_python="/opt/loci/python",
        remote_project_root="/tmp/fixture/inputs",
        remote_output_root="/tmp/fixture/outputs",
        scheduler="slurm",
    )
    client = RemoteComputeClient(profile, runner)
    client._connection_receipt = ConnectionReceipt(
        profile.alias, fingerprint, "Linux", "Python 3.12", "slurm", "slurm 24"
    )
    return client


def test_n08_verifies_the_entire_manifest_before_opening_a_stream(tmp_path):
    manifest = _manifest(tmp_path)
    large = manifest.entries[1]
    replacement = tmp_path / "replacement"
    replacement.write_bytes(b"X" * large.size_bytes)
    replacement.replace(large.local_path)

    runner = _Capture()
    with pytest.raises(RemoteComputeError, match="manifest identity"):
        _client(tmp_path, runner).stage(manifest)
    assert runner.sessions == 0
    assert runner.sent == b""


def test_n08_stream_rejects_valid_inputs_in_the_wrong_order(tmp_path):
    manifest = _manifest(tmp_path)
    encoded = manifest.encoded()
    runner = _Capture()
    with pytest.raises(RemoteComputeError, match="authorized manifest"):
        runner.stream_stage(
            ["ssh"], manifest.entries[::-1], encoded, hashlib.sha256(encoded).hexdigest()
        )
    assert runner.sessions == 0
    assert not runner.sent


@pytest.mark.parametrize("limit", ["count", "bytes"])
def test_n08_staging_refuses_batches_outside_the_stream_limits(tmp_path, limit):
    source = tmp_path / "file"
    source.write_bytes(b"x")
    size = MAX_STAGE_FILE_BYTES if limit == "bytes" else 1
    entries = tuple(
        StageEntry(source, f"file-{i}", "0" * 64, size)
        for i in range(10_001 if limit == "count" else 2)
    )
    runner = _Capture()
    with pytest.raises(RemoteComputeError, match="file count|aggregate byte limit"):
        _client(tmp_path, runner).stage(StagingManifest("a" * 32, "b" * 64, entries))
    assert not runner.sessions and not runner.sent


def test_n08_short_writes_preserve_the_exact_manifest_stream(tmp_path):
    manifest = _manifest(tmp_path)
    runner = _Capture()
    runner.write_limit = 16383
    encoded = manifest.encoded()
    sha = hashlib.sha256(encoded).hexdigest()
    expected = bytearray(b"LOCISTREAM1\n")
    for entry in manifest.entries:
        expected.extend(
            f"{entry.remote_relative_path}\t{entry.size_bytes}\t{entry.sha256}\n".encode()
        )
        expected.extend(entry.local_path.read_bytes())
    expected.extend(f"staging-manifest.json\t{len(encoded)}\t{sha}\n".encode())
    expected.extend(encoded + b"LOCIDONE\t2\n")
    assert _client(tmp_path, runner).stage(manifest) == sha
    assert runner.sessions == 1
    assert runner.sent == expected


@pytest.mark.skipif(os.name != "posix", reason="Requires local file symlinks")
def test_n08_rejects_a_new_link_even_to_the_verified_file(tmp_path):
    manifest = _manifest(tmp_path)
    large = manifest.entries[1].local_path
    runner = _Capture()

    def link_after_preflight():
        runner.on_write = None
        renamed = large.rename(tmp_path / "original")
        large.symlink_to(renamed)

    runner.on_write = link_after_preflight
    with pytest.raises(RemoteComputeError, match="manifest identity|changed"):
        _client(tmp_path, runner).stage(manifest)
    assert runner.sessions == 1
    assert b"large\t" not in runner.sent
    assert b"LOCIDONE" not in runner.sent


@pytest.mark.skipif(os.name != "posix", reason="Mutates an already-open file in place")
def test_n08_never_sends_a_changed_block_after_the_first_write(tmp_path):
    manifest = _manifest(tmp_path)
    large = manifest.entries[1]
    runner = _Capture()
    original = large.local_path.stat()
    changed = False

    def change_tail():
        nonlocal changed
        if not changed and len(runner.sent) > 65536:
            changed = True
            with large.local_path.open("r+b") as writer:
                writer.seek(-65536, os.SEEK_END)
                writer.write(b"X" * 65536)
            os.utime(large.local_path, ns=(original.st_atime_ns, original.st_mtime_ns))

    runner.on_write = change_tail
    with pytest.raises(RemoteComputeError, match="manifest identity|changed"):
        _client(tmp_path, runner).stage(manifest)
    assert changed and runner.sessions == 1
    assert b"X" not in runner.sent
    assert b"staging-manifest.json" not in runner.sent
    assert b"LOCIDONE" not in runner.sent


class _LocalPipe(SubprocessRunner):
    """Only a local Python child. Its own finite sleep also bounds a broken transport."""

    def __init__(self, prefix: bytes, *, bufsize=-1, after="time.sleep(4)"):
        self.prefix = prefix
        self.bufsize = bufsize
        self.after = after
        self.process = None
        self.started = None

    @contextlib.contextmanager
    def _open_stream_process(self, arguments, *, stdin_pipe):
        script = (
            "import os,subprocess,sys,time\n"
            f"sys.stdout.buffer.write({self.prefix!r})\n"
            "sys.stdout.buffer.flush()\n"
            f"{self.after}\n"
        )
        self.process = subprocess.Popen(
            [sys.executable, "-B", "-c", script],
            stdin=subprocess.PIPE if stdin_pipe else subprocess.DEVNULL,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            bufsize=self.bufsize,
            start_new_session=os.name == "posix",
            close_fds=True,
        )
        self.started = time.monotonic()
        try:
            yield self.process, None
        finally:
            self._terminate_stream_process(self.process)


def test_n08_command_output_overflow_interrupts_a_paused_upload(tmp_path):
    runner = _LocalPipe(b"!" * 65)
    manifest = _manifest(tmp_path)
    encoded = manifest.encoded()
    with pytest.raises(RemoteComputeError, match="bounded limit"):
        runner.stream_stage(
            ["ssh"],
            manifest.entries,
            encoded,
            hashlib.sha256(encoded).hexdigest(),
            timeout_seconds=3,
            output_limit=64,
        )
    assert time.monotonic() - runner.started < 2
    assert runner.process.returncode is not None
    assert runner.process.stdin.closed
    assert runner.process.stdout.closed and runner.process.stderr.closed


def test_n08_refuses_excess_output_before_opening_a_pipe(tmp_path):
    runner = _LocalPipe(b"")
    entry = OutputEntry("data", "f" * 64, 65, "text/plain")
    target = tmp_path / "outputs"
    with pytest.raises(RemoteComputeError, match="transfer authority"):
        runner.stream_retrieve(["ssh"], (entry,), target, max_output_bytes=64)
    assert runner.process is None and not target.exists()


@pytest.mark.parametrize("cancel", [False, True], ids=["deadline", "cancel"])
@pytest.mark.parametrize("pause", ["upload", "flush", "header", "body", "eof", "exit"])
def test_n08_stalled_pipe_is_interruptible_and_cleans_up(tmp_path, pause, cancel):
    entry = OutputEntry("file", hashlib.sha256(b"data").hexdigest(), 4, "text/plain")
    prefix = f"LOCISTREAM1\nfile\t4\t{entry.sha256}\n".encode()
    prefixes = {
        "upload": b"",
        "flush": b"",
        "header": b"LOCIS",
        "body": prefix + b"d",
        "eof": prefix + b"dataLOCIDONE\t1\n",
        "exit": prefix + b"dataLOCIDONE\t1\n",
    }
    # A buffer larger than the entire upload defers the blocked write to flush().
    runner = _LocalPipe(
        prefixes[pause],
        bufsize=4 * 1024 * 1024 if pause == "flush" else -1,
        after="os.close(1); os.close(2); time.sleep(4)" if pause == "exit" else "time.sleep(4)",
    )
    target = tmp_path / "outputs"
    caller = threading.get_ident()

    def check():
        assert threading.get_ident() == caller
        assert not target.exists()
        if cancel and runner.started is not None and time.monotonic() - runner.started >= 0.15:
            raise InterruptedError("cancelled during transfer")

    timeout = 10 if cancel else 0.5
    expected = InterruptedError if cancel else RemoteComputeError
    with pytest.raises(expected, match="cancelled" if cancel else "timed out"):
        if pause in {"upload", "flush"}:
            manifest = _manifest(tmp_path)
            encoded = manifest.encoded()
            runner.stream_stage(
                ["ssh"],
                manifest.entries,
                encoded,
                hashlib.sha256(encoded).hexdigest(),
                timeout_seconds=timeout,
                check=check,
            )
        else:
            runner.stream_retrieve(["ssh"], (entry,), target, timeout_seconds=timeout, check=check)
    assert runner.started is not None and time.monotonic() - runner.started < 2
    assert runner.process.returncode is not None
    for pipe in (runner.process.stdin, runner.process.stdout, runner.process.stderr):
        assert pipe is None or pipe.closed
    assert not target.exists()
    assert not list(tmp_path.glob(".loci-retrieve-*"))


@pytest.mark.skipif(os.name != "posix", reason="Exercises owned POSIX process group cleanup")
def test_n08_reaps_a_pipe_held_by_a_descendant_after_its_parent_exits(tmp_path):
    runner = _LocalPipe(
        b"LOCISTREAM1\n",
        after=(
            "subprocess.Popen([sys.executable, '-B', '-c', 'import time; time.sleep(4)'])\n"
            "os._exit(0)"
        ),
    )
    entry = OutputEntry("data", "f" * 64, 1, "text/plain")
    target = tmp_path / "outputs"
    with pytest.raises(RemoteComputeError, match="timed out"):
        runner.stream_retrieve(["ssh"], (entry,), target, timeout_seconds=0.5)
    assert time.monotonic() - runner.started < 2
    assert runner.process.returncode == 0
    assert runner.process.stdout.closed and runner.process.stderr.closed
    assert not target.exists()
    assert not list(tmp_path.glob(".loci-retrieve-*"))


@pytest.mark.parametrize("race", [False, True], ids=["success", "competing-destination"])
def test_n08_publishes_only_the_complete_tree_without_overwriting(tmp_path, race):
    entry = OutputEntry("dir/file", hashlib.sha256(b"data").hexdigest(), 4, "text/plain")
    prefix = f"LOCISTREAM1\ndir/file\t4\t{entry.sha256}\ndataLOCIDONE\t1\n".encode()
    runner = _LocalPipe(prefix, after="")
    target = tmp_path / "outputs"

    def check():
        if not race:
            assert not target.exists()
        elif runner.started is not None and not target.exists():
            target.mkdir()
            (target / "foreign").write_bytes(b"preserve")

    if race:
        with pytest.raises(RemoteComputeError if os.name == "nt" else FileExistsError):
            runner.stream_retrieve(["ssh"], (entry,), target, check=check, timeout_seconds=3)
        assert list(target.iterdir()) == [target / "foreign"]
        assert (target / "foreign").read_bytes() == b"preserve"
    else:
        paths = runner.stream_retrieve(["ssh"], (entry,), target, check=check, timeout_seconds=3)
        assert paths == (target / "dir/file",)
        assert paths[0].read_bytes() == b"data"
        if os.name == "posix":
            assert stat.S_IMODE(target.stat().st_mode) == 0o700
            assert stat.S_IMODE(paths[0].parent.stat().st_mode) == 0o700
            assert stat.S_IMODE(paths[0].stat().st_mode) == 0o600
    assert not list(tmp_path.glob(".loci-retrieve-*"))
