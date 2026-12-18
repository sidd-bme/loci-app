"""Synthetic application-store plans only. No network or study authorizations."""

import asyncio
import json
import os
import stat
import subprocess
import sys
import tempfile
from datetime import UTC, datetime, timedelta
from pathlib import Path

import pytest
from mcp.client.session import ClientSession
from mcp.client.stdio import StdioServerParameters, stdio_client

from loci_engine import compute_provision as setup
from loci_engine import compute_setup_mcp as assistant
from loci_engine import compute_targets
from loci_engine.research_project import ResearchProject

NATIVE = pytest.mark.skipif(os.name != "nt", reason="requires Windows NTFS")
PLAN = "1" * 32
KEY = "2" * 32
REQUEST = {"request_id": "3" * 32}


@pytest.fixture
def project(tmp_path):
    root = tmp_path / "compute-targets-v1.loci-study"
    compute_targets.dispatch(str(root), "list", {})
    store = ResearchProject(root)
    review = dict(
        id=PLAN,
        alias="private-alias",
        account="private-account",
        queue="private-queue",
        expires_at=(datetime.now(UTC) + timedelta(hours=1)).isoformat(),
        scheduler="pbspro",
        workspace="scratch",
        bundle_sha256="4" * 64,
        resources=dict(cpus=1, memory_mb=1024, wall_minutes=10, gpus=0),
        total_bytes=200,
        transfer_bytes=100,
        required_bytes=300,
        available_bytes=1024,
        python="3.13",
        arch="x86_64",
        engine_version="0.2.0",
        wheel_count=50,
        python_sha256="5" * 64,
        host_key_sha256="SHA256:" + "A" * 43,
        expected_revision=0,
    )
    data = dict(
        schema=setup.SCHEMA,
        review=review,
        private={"directory": "/private/bundle"},
        status=dict(
            state="planned",
            uploaded_bytes=0,
            message="Ready for review.",
            verified_at=None,
            runtime_sha256=None,
            installed_bytes=None,
            reused=False,
            profile_revision=None,
            job_id=None,
        ),
    )
    data["plan_sha256"] = setup._bind(data)
    store.put_document("policy", KEY, data, expected_revision=0)
    return store


def _update(project, field, **values):
    (row,) = project.documents("policy", document_id=KEY)
    data = row["data"]
    data[field].update(values)
    data["plan_sha256"] = setup._bind(data)
    project.put_document("policy", KEY, data, expected_revision=row["revision"])


def _binding(project):
    (plan,) = setup.public_plans(project)
    return {"id": PLAN, "plan_sha256": plan["plan_sha256"]}


def _desktop(project, operation, request):
    return compute_targets.dispatch(str(project.root), operation, request)


def _issue(project):
    binding = _binding(project)
    grant = _desktop(project, "setup_grant", binding | {"approved": True})["grant"]
    controls = binding | {"grant_id": grant["grant_id"]}
    path = project.root / f"setup-agent-{grant['grant_id']}.json"
    return path, controls


def test_only_the_desktop_grants_one_displayed_planned_identity(project):
    binding = _binding(project)
    for change in (
        {"approved": False},
        {"approved": 1},
        {"id": "a" * 32},
        {"plan_sha256": "0" * 64},
        {"path": "/private/config"},
        {"queue": "custom"},
        {"expires_at": "later"},
    ):
        with pytest.raises(ValueError):
            _desktop(project, "setup_grant", binding | {"approved": True} | change)
    _update(project, "status", state="queued")
    with pytest.raises(ValueError):
        _issue(project)
    assert not list(project.root.glob("setup-agent-*"))
    _update(project, "status", state="planned")
    start = datetime.now(UTC)
    path, controls = _issue(project)
    if os.name == "nt":
        from loci_engine import windows_files

        with path.open("rb") as stream:
            windows_files.check_confidential(stream.fileno())
    else:
        assert stat.S_IMODE(path.stat().st_mode) == 0o600
    token = json.loads(path.read_text())["token"]
    (grant,) = assistant.public_grants(project)
    assert compute_targets.dispatch(str(project.root), "list", {})["setup_grants"] == [grant]
    assert grant == controls | {
        "state": "active",
        "expires_at": grant["expires_at"],
        "applied": False,
    }
    assert (
        start
        < datetime.fromisoformat(grant["expires_at"])
        <= datetime.now(UTC) + timedelta(minutes=15)
    )
    assert token not in json.dumps(project.documents("policy"))
    assert str(path) not in json.dumps(grant)
    with pytest.raises(ValueError):
        _issue(project)
    with pytest.raises(ValueError):
        _desktop(project, "setup_pause", controls | {"grant_id": "f" * 32})
    _desktop(project, "setup_revoke", controls)
    assert not path.exists()
    with pytest.raises(ValueError):
        _desktop(project, "setup_resume", controls)
    new_path, new_controls = _issue(project)
    assert new_path != path and json.loads(new_path.read_text())["token"] != token
    assert [g["grant_id"] for g in assistant.public_grants(project)] == [new_controls["grant_id"]]


def test_plan_expiry_bounds_the_capability_and_live_session(project, monkeypatch):
    deadline = datetime.now(UTC) + timedelta(minutes=2)
    _update(project, "review", expires_at=deadline.isoformat())
    path, controls = _issue(project)
    session = assistant._Session(path)
    assert session.invoke("inspect_setup", REQUEST)["expires_at"] == deadline.isoformat()

    class Later(datetime):
        @classmethod
        def now(cls, tz=None):
            return deadline

    monkeypatch.setattr(assistant, "datetime", Later)
    assert assistant.public_grants(project)[0]["state"] == "expired"
    with pytest.raises(ValueError):
        session.invoke("inspect_setup", REQUEST)
    with pytest.raises(ValueError):
        _desktop(project, "setup_pause", controls)
    with pytest.raises(ValueError):
        _issue(project)


@pytest.mark.parametrize(
    "defect",
    ["mode", "root", "link", "hardlink", "token", "plan", "oversize"]
    + (["database"] if os.name == "nt" else ["owner"]),
)
def test_live_guard_refuses_changed_authority(project, monkeypatch, defect):
    path, _ = _issue(project)
    session = assistant._Session(path)
    if os.name == "nt" and defect in {"mode", "root", "database"}:
        target = {"mode": path, "root": path.parent, "database": project.database}[defect]
        subprocess.run(
            [
                str(Path(os.environ["SYSTEMROOT"]) / "System32/icacls.exe"),
                str(target),
                "/grant",
                "*S-1-1-0:(R)",
            ],
            check=True,
            capture_output=True,
        )
    elif defect == "mode":
        path.chmod(0o644)
    elif defect == "root":
        path.parent.chmod(0o755)
    elif defect == "link" and os.name == "nt":
        import _winapi

        root = path.parent
        moved = root.rename(root.with_name("untouched"))
        _winapi.CreateJunction(str(moved), str(root))
    elif defect == "link":
        path.symlink_to(path.rename(path.with_suffix(".source")))
    elif defect == "hardlink":
        path.with_suffix(".copy").hardlink_to(path)
    elif defect == "token":
        path.write_text(json.dumps(json.loads(path.read_text()) | {"token": "0" * 64}))
    elif defect == "oversize":
        path.write_bytes(path.read_bytes().ljust(1025))
    elif defect == "owner":
        other = os.getuid() + 1
        monkeypatch.setattr(os, "getuid", lambda: other)
    else:
        _update(project, "private", directory="/changed/bundle")
    with pytest.raises((ValueError, OSError)):
        session.invoke("inspect_setup", REQUEST)


@NATIVE
@pytest.mark.parametrize("which", ["credential", "database"])
def test_ntfs_copy_cannot_replay_live_or_restarted_grant(project, which):
    path, controls = _issue(project)
    session = assistant._Session(path)
    target = path if which == "credential" else project.database
    original = target.rename(target.with_suffix(".original"))
    target.write_bytes(original.read_bytes())
    for client in (session, assistant._Session(path)):
        with pytest.raises(ValueError):
            client.invoke("inspect_setup", REQUEST)
    # Revocation must still succeed, without deleting another file.
    assert _desktop(project, "setup_revoke", controls)["grant"]["state"] == "revoked"
    assert path.exists()
    if which == "credential":
        assert path.read_bytes() == original.read_bytes()


@NATIVE
@pytest.mark.parametrize("replace", [False, True])
def test_ntfs_registration_failure_cleans_only_its_credential(project, monkeypatch, replace):
    from loci_engine import windows_files

    cleanup = windows_files.remove_owned
    attempted = []
    replacements = []

    def failed(*args, **kwargs):
        (path,) = project.root.glob("setup-agent-*")
        for target in (path, project.database, project.root):
            with pytest.raises(PermissionError) as denied:
                target.rename(target.with_name("changed"))
            assert denied.value.winerror in (5, 32)
        # The dispatcher masks exceptions. Record only fully verified pins.
        attempted.append(path)
        raise OSError("registration failed")

    def raced(parent, name, created):
        # Replace atomically in the pinned directory after the read handle
        # closes. Prove the race actually ran before inspecting cleanup.
        try:
            with windows_files.staged_file(parent, name, replace=True) as fd:
                assert os.write(fd, b"unrelated") == len(b"unrelated")
                replacement = os.fstat(fd)
            assert not os.path.samestat(created, replacement)
            assert os.path.samestat(replacement, windows_files.file_info(parent, name))
        except (OSError, ValueError) as exc:
            # The production rollback intentionally suppresses cleanup errors.
            pytest.fail(f"Could not inject the credential replacement: {exc}")
        with pytest.raises(ValueError, match="changed before cleanup"):
            cleanup(parent, name, created)
        replacements.append(replacement)

    monkeypatch.setattr(ResearchProject, "put_document", failed)
    if replace:
        monkeypatch.setattr(windows_files, "remove_owned", raced)
    with pytest.raises(ValueError, match="Setup access is unavailable"):
        _issue(project)
    (path,) = attempted
    assert not assistant.public_grants(project)
    assert not list(project.root.glob("*.part"))
    if replace:
        (replacement,) = replacements
        assert os.path.samestat(replacement, path.stat())
        assert path.read_bytes() == b"unrelated"
    else:
        assert not path.exists()


@NATIVE
def test_ntfs_client_never_initializes_a_missing_store(tmp_path):
    root = tmp_path / "compute-targets-v1.loci-study"
    with pytest.raises((ValueError, OSError)):
        assistant._Session(root / f"setup-agent-{PLAN}.json")
    assert not root.exists()


def test_apply_and_status_are_bound_at_most_once_even_after_lost_response(project, monkeypatch):
    path, _ = _issue(project)
    binding = _binding(project)
    calls = []

    def fake(store, operation, request, *, guard):
        guard()
        calls.append((operation, request))
        if operation == "apply_setup":
            assert assistant.public_grants(store)[0]["applied"]
            _update(store, "status", state="queued", job_id="private-job")
            raise OSError("/private/lost-response")
        _update(store, "status", state="running")

    monkeypatch.setattr(setup, "dispatch", fake)
    session = assistant._Session(path)
    for change in ({"id": "b" * 32}, {"plan_sha256": "b" * 64}, {"queue": "changed"}):
        with pytest.raises(ValueError):
            session.invoke("apply_setup", REQUEST | binding | change)
    assert not calls
    with pytest.raises(OSError):
        session.invoke("apply_setup", REQUEST | binding)
    restarted = assistant._Session(path)
    replay = restarted.invoke("apply_setup", REQUEST | binding)
    assert replay["plan"]["state"] == "queued" and replay["applied"]
    assert "private" not in json.dumps(replay)
    with pytest.raises(ValueError):
        restarted.invoke("apply_setup", binding | {"request_id": "b" * 32})
    with pytest.raises(ValueError):
        restarted.invoke("setup_status", REQUEST)
    for _ in range(2):
        status = restarted.invoke("setup_status", {"request_id": "c" * 32})
        assert status["plan"]["state"] == "running"
    assert calls == [("apply_setup", binding | {"approved": True}), ("setup_status", binding)]


@pytest.mark.parametrize("action", ["pause-resume", "revoke", "replace"])
def test_guard_blocks_effect_after_authority_or_target_changes(project, monkeypatch, action):
    path, controls = _issue(project)

    def fake(store, operation, request, *, guard):
        guard()
        if action == "pause-resume":
            _desktop(store, "setup_pause", controls)
            _desktop(store, "setup_resume", controls)
        elif action == "revoke":
            _desktop(store, "setup_revoke", controls)
        else:
            _update(store, "review", account="another-account")
        guard()
        pytest.fail("guard allowed a stale effect")

    monkeypatch.setattr(setup, "dispatch", fake)
    with pytest.raises((ValueError, OSError)):
        assistant._Session(path).invoke("apply_setup", REQUEST | _binding(project))


def test_live_stdio_has_only_bound_setup_tools_and_checks_desktop_authority(project):
    path, controls = _issue(project)
    secret = json.loads(path.read_text())["token"]
    server = StdioServerParameters(
        command=sys.executable, args=["-m", "loci_engine.worker", "--compute-setup-mcp", str(path)]
    )

    async def exercise(errlog):
        async with (
            stdio_client(server, errlog=errlog) as streams,
            ClientSession(*streams) as client,
        ):
            await client.initialize()
            names = {item.name for item in (await client.list_tools()).tools}
            assert names == {"inspect_setup", "apply_setup", "setup_status"}
            result = await client.call_tool("inspect_setup", REQUEST)
            assert not result.is_error, result
            assert result.structured_content["plan"]["id"] == PLAN
            assert "private" not in str(result) and secret not in str(result)
            for name, args in [
                ("inspect_setup", REQUEST | {"path": "/private/override"}),
                ("inspect_setup", {"request_id": 1}),
                ("inspect_setup", {"request_id": "bad"}),
                ("apply_setup", REQUEST | _binding(project) | {"approved": True}),
                ("apply_setup", REQUEST | _binding(project) | {"id": "a" * 32}),
                ("setup_grant", {"approved": True}),
                ("source_image", REQUEST),
            ]:
                denied = await client.call_tool(name, args)
                assert denied.is_error
                assert "/private/" not in str(denied) and secret not in str(denied)
            _desktop(project, "setup_pause", controls)
            for name in names:
                args = REQUEST | _binding(project) if name == "apply_setup" else REQUEST
                assert (await client.call_tool(name, args)).is_error
            _desktop(project, "setup_resume", controls)
            status = await client.call_tool("setup_status", {"request_id": "5" * 32})
            assert not status.is_error and status.structured_content["plan"]["state"] == "planned"
            _desktop(project, "setup_revoke", controls)
            assert (await client.call_tool("inspect_setup", REQUEST)).is_error

    with tempfile.TemporaryFile(mode="w+") as errlog:
        asyncio.run(exercise(errlog))
        errlog.seek(0)
        diagnostics = errlog.read()
        assert secret not in diagnostics and str(project.root) not in diagnostics
    assert not assistant.public_grants(project)[0]["applied"]


def test_malformed_worker_entry_never_falls_back_to_desktop_rpc(tmp_path):
    path = str(tmp_path / "private-invalid")
    reply = subprocess.run(
        [sys.executable, "-m", "loci_engine.worker", "--compute-setup-mcp", path],
        input='{"id":"x","method":"health"}\n',
        capture_output=True,
        text=True,
        check=False,
    )
    assert reply.returncode and not reply.stdout and path not in reply.stderr


def test_stdio_apply_lost_reply_replayed_without_second_invocation(project):
    path, _ = _issue(project)
    # Keep the worker entry and transport real. Replace only the SSH boundary
    # in the child with a durable counter and a simulated lost acknowledgement.
    stub = """
from loci_engine import compute_provision, worker
def submit(store, operation, request, *, guard):
    guard()
    assert operation == "apply_setup" and request["approved"] is True
    with (store.root / "attempts").open("a") as log:
        log.write("1")
    raise OSError("/private/ssh-unavailable")
compute_provision.dispatch = submit
worker.main()
"""
    params = StdioServerParameters(
        command=sys.executable, args=["-c", stub, "--compute-setup-mcp", str(path)]
    )

    async def exercise(errlog):
        async with (
            stdio_client(params, errlog=errlog) as streams,
            ClientSession(*streams) as client,
        ):
            await client.initialize()
            args = REQUEST | _binding(project)
            lost = await client.call_tool("apply_setup", args)
            assert lost.is_error and "ssh-unavailable" not in str(lost)
            replay = await client.call_tool("apply_setup", args)
            assert not replay.is_error and replay.structured_content["applied"]
            second = await client.call_tool("apply_setup", args | {"request_id": "9" * 32})
            assert second.is_error

    with tempfile.TemporaryFile(mode="w+") as errlog:
        asyncio.run(exercise(errlog))
        errlog.seek(0)
        assert "ssh-unavailable" not in errlog.read()
    assert (project.root / "attempts").read_text() == "1"
