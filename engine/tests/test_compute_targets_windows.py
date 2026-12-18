"""Offline OpenSSH fixtures. Only Windows runs the actual NTFS backend."""

import base64
import hashlib
import json
import os
import struct
from contextlib import contextmanager
from pathlib import Path, PureWindowsPath
from types import SimpleNamespace

import pytest

import loci_engine
from loci_engine import compute_targets as targets
from loci_engine import compute_targets_windows as windows
from loci_engine import research_remote as remote
from loci_engine.remote_compute import CommandResult, ConnectionReceipt
from loci_engine.research_project import ResearchProject

HOME = PureWindowsPath(r"C:\Users\A 夏 50%")
NATIVE = pytest.mark.skipif(os.name != "nt", reason="requires Windows NTFS")


@NATIVE
def test_first_use_publishes_private_database_under_pinned_parent(tmp_path, monkeypatch):
    root = tmp_path / "First use 夏"
    real = ResearchProject._initialize_empty

    def interrupted(stage, title):
        real(stage, title)
        raise InterruptedError

    with monkeypatch.context() as patch:
        patch.setattr(ResearchProject, "_initialize_empty", staticmethod(interrupted))
        with pytest.raises(InterruptedError), windows.store(root):
            pytest.fail("Interrupted settings were opened")
    assert list(tmp_path.iterdir()) == []
    with windows.store(root) as created:
        identity = created.meta["project_id"]
    with windows.store(root) as reopened:
        assert reopened.meta["project_id"] == identity
    assert list(tmp_path.iterdir()) == [root]


@pytest.mark.parametrize(
    "value",
    [
        r"C:\Users\A 夏 50%/.ssh/known_hosts C:\Users\A 夏 50%/.ssh/known_hosts2",
        r'"C:/Users/A 夏 50%/.ssh/known_hosts" "C:/Users/A 夏 50%/.ssh/known_hosts2"',
        r"~\.ssh\known_hosts ~/.ssh/known_hosts2",
    ],
)
def test_openssh_path_lists(value):
    assert windows.known_hosts_paths(value, HOME) == [
        HOME / ".ssh/known_hosts",
        HOME / ".ssh/known_hosts2",
    ]
    assert windows._path("D:/research files/100%/key 🔑", HOME) == PureWindowsPath(
        "D:/research files/100%/key 🔑"
    )


@pytest.mark.parametrize(
    "value",
    [
        "C:relative",
        "//server/share/key",
        r"\\?\C:\key",
        "C:/hosts:stream",
        "C:/NUL",
        "C:/../key",
        "C:/key.",
        'C:/key"',
        "C:/${HOME}/hosts",
        "C:/a\x00b",
        "C:/key\ufffd",
        "C:/a\ncommand",
    ],
)
def test_reject_unsafe_paths(value):
    with pytest.raises(ValueError):
        windows.known_hosts_paths(value, HOME)


@pytest.mark.parametrize(
    "directive",
    [
        b"Match exec whoami",
        b"mAtCh=exec whoami",
        b"Include extra",
        b"ProxyCommand command",
        b"LocalCommand=cmd",
        b"RemoteCommand bash",
        b"KnownHostsCommand tool",
        b"PKCS11Provider library",
        b'"Match" exec foo',
        b"Host a\x00\rMatch exec bad",
        b"SecurityKeyProvider foo",
    ],
)
def test_no_config_execution(directive):
    with pytest.raises(ValueError):
        windows._check_config(b"Host alias\r\n  " + directive + b"\r\n")


def key_line(value):
    wire = struct.pack(">I", 11) + b"ssh-ed25519" + struct.pack(">I", 32) + bytes([value]) * 32
    return f"[example.invalid]:2222 ssh-ed25519 {base64.b64encode(wire).decode()}\n"


class FixtureFiles:
    """POSIX stand-in only for reaching Windows dispatch logic on the development Mac."""

    @contextmanager
    def directory(self, path, *, create_leaf=False, private_leaf=False):
        if create_leaf:
            path.mkdir(exist_ok=True)
        folder = SimpleNamespace(fd=path, path=path, verify=lambda: None)

        def child(name):
            folder.fd = folder.path = path / name
            folder.path.stat()

        folder.child = child
        yield folder

    @staticmethod
    def open_regular(parent, name):
        return os.open(parent / name, os.O_RDONLY)

    open_database = open_regular

    @staticmethod
    def check_confidential(fd):
        pass

    @contextmanager
    def staged_tree(self, target, prefix, *, max_depth):
        assert max_depth == 1
        stage = target.with_name(prefix + "fixture")
        stage.mkdir()
        yield stage, None
        stage.rename(target)

    @contextmanager
    def staged_file(self, parent, name, *, expected, check):
        with (parent / name).open("xb") as stream:
            yield stream.fileno()
            check()
        data = (parent / name).read_bytes()
        assert (len(data), hashlib.sha256(data).hexdigest()) == expected


@pytest.fixture
def env(tmp_path, monkeypatch):
    if os.name != "nt":
        monkeypatch.setattr(targets, "_WINDOWS", True)
        monkeypatch.setattr(loci_engine, "windows_files", FixtureFiles(), raising=False)
        monkeypatch.setattr(windows, "_local", lambda path: path)
    home = tmp_path / "private 50% 夏"
    ssh = home / ".ssh"
    ssh.mkdir(parents=True)
    monkeypatch.setattr(Path, "home", lambda: home)
    config = ssh / "config"
    config.write_bytes(b"Host fixture\r\n  HostName example.invalid\r\n  Port 2222\r\n")
    hosts = ssh / "trusted hosts"
    hosts.write_text(key_line(1), encoding="ascii")
    identity = ssh / "fake id"
    identity.write_bytes(b"fixture never passed to ssh-keygen")
    store = home / "settings.loci-study"
    state = SimpleNamespace(
        config=config, hosts=hosts, identity=identity, store=store, calls=[], tested=[]
    )

    class Runner:
        def run(self, args, **kwargs):
            assert kwargs == {"output_limit": 65536}
            state.calls.append(args)
            if args[:2] == ["ssh", "-G"]:
                assert args[2:4] == ["-F", str(config)] and args[-2:] == ["--", "fixture"]
                assert {"BatchMode=yes", "StrictHostKeyChecking=yes", "UpdateHostKeys=no"} <= set(
                    args
                )
                return CommandResult(
                    0,
                    "hostname example.invalid\r\nport 2222\r\nhostkeyalias none\r\n"
                    f"userknownhostsfile {hosts} ~/.ssh/known_hosts2\r\n"
                    f"identityfile ~/.ssh/missing\r\nidentityfile {identity}\r\n",
                    "",
                )
            assert args[:-1] == ["ssh-keygen", "-F", "[example.invalid]:2222", "-f"]
            source = Path(args[-1])
            assert source == hosts or source.parent == store / "ssh-hosts"
            return CommandResult(0, "# Host found: line 1\r\n" + source.read_text(), "")

    class Client:
        def __init__(self, profile):
            state.tested.append(profile)
            self.profile = profile

        def test_connection(self):
            return ConnectionReceipt(
                "fixture", self.profile.host_key_sha256, "Linux", "Python 3", "pbs", None
            )

        def setup_roots(self):
            pass

        def test_runtime(self):
            return "remote-worker"

    monkeypatch.setattr(targets, "_runner_factory", Runner)
    monkeypatch.setattr(remote, "_client_factory", Client)
    return state


def draft_request(env):
    draft = targets.dispatch(str(env.store), "import_ssh", {"alias": "fixture"})["draft"]
    assert set(draft) == {"id", "revision", "alias", "host_key_sha256"}
    return dict(
        draft_id=draft["id"],
        draft_revision=draft["revision"],
        expected_revision=0,
        runtime_python="/opt/loci/python",
        remote_project_root="/scratch/fixture/input",
        remote_output_root="/scratch/fixture/output",
        scheduler="pbs",
        scheduler_bin_dir="/opt/pbs/bin",
        queue="batch",
        account=None,
        resources=dict(cpus=2, memory_mb=4096, wall_minutes=10, gpus=0),
    )


def binding(profile):
    return {key: profile[key] for key in ("id", "revision")}


def test_save_recheck_bind_remember_offline_reopen_remove(env, tmp_path):
    store = str(env.store)
    request = draft_request(env)
    assert draft_request(env) == request
    profile = targets.dispatch(store, "save", request)["profile"]
    tested = targets.dispatch(store, "test", binding(profile))["profile"]
    assert tested["runtime_ready"] and tested["revision"] == 2
    [private] = env.tested
    assert private.identity_file == env.identity
    pin = private.known_hosts_file
    assert pin.read_bytes() == key_line(1).encode()
    assert pin.name == hashlib.sha256(pin.read_bytes()).hexdigest()
    with pytest.raises(ValueError, match="changed"):
        targets.dispatch(store, "forget", binding(profile))
    study = ResearchProject.create(tmp_path / "study", "fixture")
    used = targets.dispatch(store, "use", binding(tested), study)
    assert used["target"] == binding(tested)
    assert targets.dispatch(store, "use", binding(tested), study) == used
    alternate = str(tmp_path / "other settings")
    recovered = targets.dispatch(
        alternate, "remember", {**binding(used["profile"]), "expected_revision": 0}, study
    )["profile"]
    assert recovered["alias"] == "fixture"
    assert (Path(alternate) / "ssh-hosts" / pin.name).read_bytes() == pin.read_bytes()
    env.calls.clear()
    for path in (env.config, env.hosts, env.identity):
        path.unlink()
    listing = targets.dispatch(store, "list", {})
    assert listing["targets"] == [tested]
    for secret in ("private 50%", "example.invalid", "fake id", "known_hosts", "ssh-hosts"):
        assert secret not in json.dumps([listing, used, recovered])
    assert targets.dispatch(store, "forget", binding(tested)) == {"removed": True}
    assert targets.dispatch(store, "list", {})["targets"] == []
    assert pin.exists() and len(remote._profiles(study)) == 1 and not env.calls


def test_changed_trust_before_save_and_test_never_connects(env):
    store = str(env.store)
    request = draft_request(env)
    env.hosts.write_text(key_line(2))
    with pytest.raises(ValueError, match="changed"):
        targets.dispatch(store, "save", request)
    assert targets.dispatch(store, "list", {})["targets"] == []
    assert len(list((env.store / "ssh-hosts").iterdir())) == 1
    fresh = draft_request(env)
    assert fresh["draft_revision"] == request["draft_revision"] + 1
    with pytest.raises(ValueError, match="changed"):
        targets.dispatch(store, "save", request)
    profile = targets.dispatch(store, "save", fresh)["profile"]
    env.hosts.write_text(key_line(1))
    with pytest.raises(ValueError, match="changed"):
        targets.dispatch(store, "test", binding(profile))
    assert not env.tested


def test_modified_pin_cannot_be_reused_or_silently_repaired(env):
    store = str(env.store)
    request = draft_request(env)
    [pin] = (env.store / "ssh-hosts").iterdir()
    bad = (key_line(1) + key_line(2)).encode()
    pin.write_bytes(bad)
    with pytest.raises(ValueError):
        targets.dispatch(store, "save", request)
    with pytest.raises(ValueError):
        draft_request(env)
    assert pin.read_bytes() == bad and not env.tested


def test_unsafe_config_rejected_before_runner_and_private_error(env):
    env.config.write_bytes(b"Host fixture\nMatch exec unsafe\n")
    with pytest.raises(ValueError) as error:
        draft_request(env)
    assert not env.calls and "private 50%" not in str(error.value)


@NATIVE
@pytest.mark.parametrize("kind", ["config", "hosts", "identity", "pin", "database"])
def test_ntfs_hardlinks_refused(env, kind):
    request = draft_request(env)
    [pin] = (env.store / "ssh-hosts").iterdir()
    paths = {"pin": pin, "database": env.store / "study.sqlite3"}
    source = paths[kind] if kind in paths else getattr(env, kind)
    other = env.store.parent / "alias"
    os.link(source, other)
    before = other.read_bytes()
    with pytest.raises(ValueError):
        targets.dispatch(str(env.store), "save", request)
    assert other.read_bytes() == before and not env.tested


@NATIVE
@pytest.mark.parametrize("exc", [InterruptedError, PermissionError])
def test_ntfs_failed_publication_discards_stage_and_retry_works(env, monkeypatch, exc):
    from loci_engine import windows_files

    # First-use database publication now also uses rename. Finish that step
    # before injecting a failure specifically into the host-key publication.
    with windows.store(env.store) as initialized:
        assert initialized.meta["project_id"]

    def failed(*args, **kwargs):
        raise exc("private 50%")

    with monkeypatch.context() as patch:
        patch.setattr(windows_files, "rename", failed)
        with pytest.raises(InterruptedError if exc is InterruptedError else ValueError):
            draft_request(env)
    assert list((env.store / "ssh-hosts").iterdir()) == []
    assert not ResearchProject(env.store).documents("policy")
    assert draft_request(env)["draft_revision"] == 1


@NATIVE
def test_ntfs_store_and_pin_locked_through_save(env, monkeypatch):
    request = draft_request(env)
    [pin] = (env.store / "ssh-hosts").iterdir()
    save = remote._save_profile

    def before_commit(holder, values):
        for path in (
            env.store,
            env.store / "study.sqlite3",
            pin.parent,
            pin,
            env.config,
            env.hosts,
        ):
            with pytest.raises(OSError):
                path.rename(path.with_name("renamed"))
        return save(holder, values)

    monkeypatch.setattr(remote, "_save_profile", before_commit)
    targets.dispatch(str(env.store), "save", request)
    env.store.rename(env.store.with_name("renamed"))


@NATIVE
@pytest.mark.parametrize("kind", ["root", "database", "pin", "identity"])
def test_ntfs_public_read_permission_refused(env, kind):
    import subprocess

    request = draft_request(env)
    [pin] = (env.store / "ssh-hosts").iterdir()
    path = {
        "root": env.store,
        "database": env.store / "study.sqlite3",
        "pin": pin,
        "identity": env.identity,
    }[kind]
    subprocess.run(
        [
            str(Path(os.environ["SYSTEMROOT"]) / "System32/icacls.exe"),
            str(path),
            "/grant",
            "*S-1-1-0:(R)",
        ],
        check=True,
        capture_output=True,
    )
    with pytest.raises(ValueError):
        targets.dispatch(str(env.store), "save", request)
    assert not env.tested


@NATIVE
def test_ntfs_junction_at_pin_directory_and_store_ancestor(env):
    import _winapi

    request = draft_request(env)
    alias = env.store.parent.parent / "alias"
    _winapi.CreateJunction(str(env.store.parent), str(alias))
    with pytest.raises(ValueError):
        targets.dispatch(str(alias / env.store.name), "list", {})
    original = env.store / "ssh-hosts"
    moved = env.store / "untouched"
    original.rename(moved)
    _winapi.CreateJunction(str(moved), str(original))
    with pytest.raises(ValueError):
        targets.dispatch(str(env.store), "save", request)
    assert next(moved.iterdir()).read_bytes() == key_line(1).encode()


def test_draft_replaced_during_recheck_rolls_back_profile(env, monkeypatch):
    store = str(env.store)
    request = draft_request(env)
    save = remote._save_profile

    def race(holder, values):
        second = ResearchProject(store)
        [draft] = second.documents("policy")
        second.put_document("policy", draft["id"], draft["data"], expected_revision=1)
        return save(holder, values)

    monkeypatch.setattr(remote, "_save_profile", race)
    with pytest.raises(remote.ResearchRemoteError, match="revision changed"):
        targets.dispatch(store, "save", request)
    assert targets.dispatch(store, "list", {})["targets"] == []


def test_unavailable_identity_or_pin_blocks_use_but_allows_offline_removal(env):
    store = str(env.store)
    saved = targets.dispatch(store, "save", draft_request(env))["profile"]
    [pin] = (env.store / "ssh-hosts").iterdir()
    pin.unlink()
    for operation in ("resources", "test"):
        request = binding(saved)
        if operation == "resources":
            request["resources"] = saved["resources"]
        with pytest.raises(ValueError):
            targets.dispatch(store, operation, request)
    assert not pin.exists() and not env.tested
    assert targets.dispatch(store, "forget", binding(saved)) == {"removed": True}


@pytest.mark.parametrize("cancel", [False, True])
def test_setup_recovery_preserves_pin_after_lost_response(env, monkeypatch, cancel):
    from test_compute_provision import Session

    from loci_engine.remote_compute import RemoteComputeError

    session = Session(env.store.parent, monkeypatch)
    assert session.rpc("inspect_host", **session.draft)["host"]["schedulers"] == ["pbspro"]
    session.plan()
    session.lost = True
    with pytest.raises(RemoteComputeError, match="Lost reply"):
        session.apply()
    assert session.rpc("list")["setup_plans"][0]["state"] == "unknown"
    [pin] = (Path(session.store) / "ssh-hosts").iterdir()
    original = pin.read_bytes()
    pin.write_bytes(original + key_line(2).encode())
    with pytest.raises(ValueError, match="changed"):
        session.status()
    assert not session.rpc("list")["targets"]
    pin.write_bytes(original)
    assert session.status()["job_id"] == "123.site"
    session.done = True
    if cancel:
        session.rpc("cancel_setup", **session.key)
        assert session.status()["state"] == "cancelled"
        assert not session.rpc("list")["targets"]
    else:
        assert session.status()["state"] == "verified"
        [target] = session.rpc("list")["targets"]
        assert target["runtime_ready"]
        session.rpc("forget", **binding(target))
    assert session.submitted == 1 and pin.read_bytes() == original


@NATIVE
def test_windows_compute_bundle_open_after_rename_excludes_mutation(tmp_path):
    from loci_engine.compute_bundle import open_plain

    wheel = tmp_path / "original.whl"
    wheel.write_bytes(b"reviewed")
    current = wheel.rename(tmp_path / "moved.whl")
    with open_plain(current, 8) as stream:
        assert stream.read() == b"reviewed"
        with pytest.raises(PermissionError):
            current.write_bytes(b"altered!")
        with pytest.raises(PermissionError):
            current.rename(wheel)
    assert current.read_bytes() == b"reviewed"
    current.rename(wheel)
