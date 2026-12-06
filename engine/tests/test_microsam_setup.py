import hashlib
import os
from concurrent.futures import ThreadPoolExecutor

import pytest

from loci_engine import microsam_setup as setup


@pytest.fixture
def fixture(tmp_path, monkeypatch):
    raw = b"verified test fixture" * 12_345
    monkeypatch.setattr(setup.model, "WEIGHTS_BYTES", len(raw))
    monkeypatch.setattr(setup.model, "WEIGHTS_SHA256", hashlib.sha256(raw).hexdigest())
    monkeypatch.setattr(setup.model, "runtime_installed", lambda: True)
    monkeypatch.setattr(setup, "CHUNK_BYTES", 4096)
    store = tmp_path / "models"
    monkeypatch.setenv("LOCI_MODEL_HOME", os.fspath(store))
    selected = tmp_path / "publisher-file.pt"
    selected.write_bytes(raw)
    return selected, store / setup._STORE / setup._FILENAME, raw


def test_explicit_local_install_and_immutable_handoff(fixture, monkeypatch):
    selected, installed, raw = fixture
    missing = {
        "model_id": "micro-sam-vit-b-lm",
        "runtime_ready": True,
        "model_ready": False,
        "ready": False,
    }
    assert setup.status() == missing
    with pytest.raises(ValueError):
        setup.require_checkpoint()
    assert not installed.parent.exists()
    progress = []
    ready = dict(missing, model_ready=True, ready=True)
    assert (
        setup.install_checkpoint(selected, progress=lambda n, total: progress.append((n, total)))
        == ready
    )
    assert [n for n, _ in progress] == sorted({n for n, _ in progress})
    assert all(total == len(raw) for _, total in progress)
    assert progress[-1] == (len(raw), len(raw))
    assert setup.status() == ready
    assert setup.install_checkpoint(installed) == ready
    original = setup.require_checkpoint()
    assert type(original) is bytes and original == raw

    monkeypatch.setattr(setup.model, "runtime_installed", lambda: False)
    assert setup.status() == dict(ready, runtime_ready=False, ready=False)
    installed.write_bytes(raw[::-1])
    assert original == raw
    assert not setup.status()["model_ready"]
    with pytest.raises(ValueError, match="exact diplomatic-bug"):
        setup.require_checkpoint()


def test_status_reuses_only_an_unchanged_verified_file_and_inference_verifies_again(
    fixture, monkeypatch
):
    selected, installed, raw = fixture
    setup.install_checkpoint(selected)
    calls = []
    stream = setup._stream

    def count(*args, **kwargs):
        calls.append(args[1])
        return stream(*args, **kwargs)

    monkeypatch.setattr(setup, "_stream", count)
    assert setup.status()["ready"] and setup.status()["ready"]
    assert len(calls) == 1
    assert setup.require_checkpoint() == raw and len(calls) == 2
    before = installed.stat()
    installed.write_bytes(raw[::-1])
    os.utime(installed, ns=(before.st_atime_ns, before.st_mtime_ns))
    assert not setup.status()["ready"] and len(calls) == 3


def test_runtime_metadata_never_imports_torch(monkeypatch):
    import builtins

    original = builtins.__import__

    def guarded(name, *args, **kwargs):
        assert name.split(".", 1)[0] not in {"torch", "torchvision", "segment_anything"}
        return original(name, *args, **kwargs)

    monkeypatch.setattr(builtins, "__import__", guarded)
    monkeypatch.setattr(
        setup.model.importlib.metadata,
        "version",
        {"torch": "2.13.0", "torchvision": "0.28.0+cpu"}.__getitem__,
    )
    monkeypatch.setattr(setup.model, "_sam_source", lambda: next(iter(setup.model.SAM_SOURCES)))
    assert setup.model.runtime_installed()


def test_rejected_selected_file_and_cancel_keep_previous_release(fixture):
    selected, installed, raw = fixture
    setup.install_checkpoint(selected)
    first_identity = installed.stat().st_ino
    for bad in (b"tiny", raw[::-1]):
        selected.write_bytes(bad)
        with pytest.raises(ValueError):
            setup.install_checkpoint(selected)
        assert installed.stat().st_ino == first_identity
    selected.write_bytes(raw)
    copied = []
    with pytest.raises(InterruptedError):
        setup.install_checkpoint(
            selected, cancel_check=lambda: bool(copied), progress=lambda *p: copied.append(p)
        )
    assert copied[0][0] < len(raw)
    assert installed.read_bytes() == raw
    assert list(installed.parent.iterdir()) == [installed]
    with pytest.raises(InterruptedError):
        setup.require_checkpoint(cancel_check=lambda: True)


@pytest.mark.parametrize(
    "place", ["source", "source-parent", "store", "home", "destination", "fifo"]
)
def test_refuses_links_and_special_files_without_modifying_external_data(
    fixture, place, monkeypatch
):
    selected, installed, raw = fixture
    link = selected.parent / "alias"
    target = selected.parent / "target"
    target.mkdir()
    if place == "source":
        link.symlink_to(selected)
        selected = link
    elif place == "source-parent":
        link.symlink_to(selected.parent, target_is_directory=True)
        selected = link / selected.name
    elif place == "store":
        installed.parent.parent.mkdir()
        installed.parent.symlink_to(target, target_is_directory=True)
    elif place == "home":
        installed.parent.parent.symlink_to(target, target_is_directory=True)
    elif place == "destination":
        installed.parent.mkdir(parents=True)
        installed.symlink_to(selected)
    elif place == "fifo":
        os.mkfifo(link)
        selected = link
    with pytest.raises(ValueError):
        setup.install_checkpoint(selected)
    assert not setup.status()["model_ready"]
    assert list(target.iterdir()) == []
    assert (target.parent / "publisher-file.pt").read_bytes() == raw


def test_rechecks_selected_identity_and_staged_bytes_before_publication(fixture):
    selected, installed, raw = fixture

    def swap_source(n, total):
        if n == total:
            other = selected.with_suffix(".new")
            other.write_bytes(raw)
            other.replace(selected)

    with pytest.raises(ValueError, match="identity"):
        setup.install_checkpoint(selected, progress=swap_source)
    assert not installed.exists()

    def change_stage(n, total):
        if n == total:
            (part,) = installed.parent.glob("*.part")
            with part.open("r+b") as writer:
                writer.write(b"X")

    with pytest.raises(ValueError, match="exact diplomatic-bug"):
        setup.install_checkpoint(selected, progress=change_stage)
    assert list(installed.parent.iterdir()) == []


def test_concurrent_install_and_unsafe_input_names(fixture):
    selected, installed, raw = fixture
    for name in ("relative.pt", str(selected.parent / "else" / ".." / selected.name), None):
        with pytest.raises(ValueError):
            setup.install_checkpoint(name)
    with ThreadPoolExecutor(max_workers=2) as pool:
        statuses = list(pool.map(setup.install_checkpoint, [selected, selected]))
    assert all(item["ready"] for item in statuses)
    assert setup.require_checkpoint() == raw
    assert list(installed.parent.iterdir()) == [installed]


def test_desktop_rpc_accepts_only_its_trusted_setup_arguments(monkeypatch):
    from loci_engine import microsam_setup
    from loci_engine.research_rpc import dispatch_research

    monkeypatch.setattr(microsam_setup, "status", lambda: {"ready": False})
    monkeypatch.setattr(microsam_setup, "install_checkpoint", lambda path: {"selected": path})
    assert dispatch_research("research_microsam_status", {}) == {"ready": False}
    assert dispatch_research("research_microsam_install", {"checkpoint_path": "/selected"}) == {
        "selected": "/selected"
    }
    for method, request in [
        ("research_microsam_status", {"path": "/unrequested"}),
        ("research_microsam_install", {"path": "/selected"}),
        ("research_microsam_install", {"checkpoint_path": 1}),
    ]:
        with pytest.raises(ValueError):
            dispatch_research(method, request)
