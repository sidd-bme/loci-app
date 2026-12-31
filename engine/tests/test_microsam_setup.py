import hashlib
import os
from concurrent.futures import ThreadPoolExecutor
from dataclasses import replace
from types import MappingProxyType, SimpleNamespace

import pytest

from loci_engine import microsam_setup as setup
from loci_engine import microsam_variants as variants


def _patch_variant(monkeypatch, payloads: dict[str, bytes]):
    patched = dict(variants.VARIANTS)
    for model_id, raw in payloads.items():
        patched[model_id] = replace(
            patched[model_id],
            weights_bytes=len(raw),
            weights_sha256=hashlib.sha256(raw).hexdigest(),
        )
    monkeypatch.setattr(variants, "VARIANTS", MappingProxyType(patched))
    monkeypatch.setattr(setup, "_verified_status_identities", {})


@pytest.fixture
def fixture(tmp_path, monkeypatch):
    raw = b"verified test fixture" * 12_345
    _patch_variant(monkeypatch, {variants.DEFAULT_MODEL_ID: raw})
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


@pytest.mark.parametrize(
    ("host", "torch", "vision", "ready"),
    [
        ("darwin", "2.13.0", "0.28.0", True),
        ("win32", "2.13.0", "0.28.0", True),
        ("win32", "2.13.0+cpu", "0.28.0+cpu", False),
        ("darwin", "2.13.0", "0.28.0+cpu", False),
        ("win32", "2.13.0+cpu", "0.28.0", False),
        ("darwin", "2.13.0", "0.28.0+cu126", False),
    ],
)
def test_runtime_metadata_never_imports_torch(monkeypatch, host, torch, vision, ready):
    import builtins

    monkeypatch.setattr(setup.model.cpu_torch, "sys", SimpleNamespace(platform=host))
    original = builtins.__import__

    def guarded(name, *args, **kwargs):
        assert name.split(".", 1)[0] not in {"torch", "torchvision", "segment_anything"}
        return original(name, *args, **kwargs)

    monkeypatch.setattr(builtins, "__import__", guarded)
    monkeypatch.setattr(
        setup.model.importlib.metadata,
        "version",
        {"torch": torch, "torchvision": vision}.__getitem__,
    )
    monkeypatch.setattr(setup.model, "_sam_source", lambda: next(iter(setup.model.SAM_SOURCES)))
    assert setup.model.runtime_installed() is ready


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


@pytest.mark.parametrize("letter", ["t", "b", "l"])
def test_same_filename_and_size_do_not_cross_modalities(letter, tmp_path, monkeypatch):
    lm = variants.variant(f"micro-sam-vit-{letter}-lm")
    em = variants.variant(f"micro-sam-vit-{letter}-em-organelles")
    assert lm.filename == em.filename and lm.weights_bytes == em.weights_bytes
    _patch_variant(monkeypatch, {lm.model_id: b"LM", em.model_id: b"EM"})
    monkeypatch.setenv("LOCI_MODEL_HOME", str(tmp_path / "models"))
    monkeypatch.setattr(setup.model, "runtime_installed", lambda: True)
    source = tmp_path / em.filename
    source.write_bytes(b"LM")
    assert setup.install_checkpoint(source, model_id=lm.model_id)["ready"]
    with pytest.raises(ValueError, match=f"{em.repository} v3 .* EM organelles"):
        setup.install_checkpoint(source, model_id=em.model_id)
    assert not setup.status(model_id=em.model_id)["model_ready"]
    source.write_bytes(b"EM")
    assert setup.install_checkpoint(source, model_id=em.model_id)["ready"]
    with pytest.raises(ValueError, match=f"{lm.repository} v3 .* LM checkpoint"):
        setup.install_checkpoint(source, model_id=lm.model_id)
    assert setup.require_checkpoint(model_id=em.model_id) == b"EM"
    assert setup.require_checkpoint(model_id=lm.model_id) == b"LM"


def test_multi_variant_install_isolation_and_fail_closed_digest(tmp_path, monkeypatch):
    payloads = {
        "micro-sam-vit-b-lm": b"vit-b-payload" * 1_000,
        "micro-sam-vit-t-lm": b"vit-t-payload" * 700,
        "micro-sam-vit-l-lm": b"vit-l-payload" * 1_300,
    }
    _patch_variant(monkeypatch, payloads)
    monkeypatch.setattr(setup.model, "runtime_installed", lambda: True)
    monkeypatch.setattr(setup, "CHUNK_BYTES", 2048)
    store = tmp_path / "models"
    monkeypatch.setenv("LOCI_MODEL_HOME", os.fspath(store))

    files = {}
    for model_id, raw in payloads.items():
        path = tmp_path / f"{model_id}.pt"
        path.write_bytes(raw)
        files[model_id] = path

    # Wrong-variant file and same-size wrong-digest file both fail closed before creating store.
    wrong_same_size = tmp_path / "wrong-t-same-size.pt"
    wrong_same_size.write_bytes(payloads["micro-sam-vit-t-lm"][::-1])
    with pytest.raises(ValueError):
        setup.install_checkpoint(files["micro-sam-vit-b-lm"], model_id="micro-sam-vit-t-lm")
    with pytest.raises(ValueError, match="exact faithful-chicken v3 µSAM ViT-T LM"):
        setup.install_checkpoint(wrong_same_size, model_id="micro-sam-vit-t-lm")
    assert not store.exists()

    # Install ViT-T only; B and L stay unavailable and untouched.
    ready_t = setup.install_checkpoint(files["micro-sam-vit-t-lm"], model_id="micro-sam-vit-t-lm")
    assert ready_t == {
        "model_id": "micro-sam-vit-t-lm",
        "model_ready": True,
        "runtime_ready": True,
        "ready": True,
    }
    assert (store / "microsam-vit-t-lm-v3" / "vit_t.pt").read_bytes() == payloads[
        "micro-sam-vit-t-lm"
    ]
    assert not setup.status()["model_ready"]
    assert not setup.status(model_id="micro-sam-vit-l-lm")["model_ready"]
    assert not (store / "microsam-vit-b-lm-v3").exists()
    assert not (store / "microsam-vit-l-lm-v3").exists()

    # Install ViT-L and ViT-B alongside ViT-T; each resolves its own verified bytes.
    for model_id in ("micro-sam-vit-l-lm", "micro-sam-vit-b-lm"):
        result = setup.install_checkpoint(files[model_id], model_id=model_id)
        assert result["model_id"] == model_id and result["ready"]
    for model_id, raw in payloads.items():
        assert setup.status(model_id=model_id)["ready"]
        loaded = setup.require_checkpoint(model_id=model_id)
        assert type(loaded) is bytes and loaded == raw

    # Tampering with ViT-L invalidates only ViT-L with its exact variant error.
    (store / "microsam-vit-l-lm-v3" / "vit_l.pt").write_bytes(payloads["micro-sam-vit-l-lm"][::-1])
    assert not setup.status(model_id="micro-sam-vit-l-lm")["model_ready"]
    with pytest.raises(ValueError, match="exact idealistic-rat v3 µSAM ViT-L LM"):
        setup.require_checkpoint(model_id="micro-sam-vit-l-lm")
    assert setup.status(model_id="micro-sam-vit-b-lm")["ready"]
    assert setup.status(model_id="micro-sam-vit-t-lm")["ready"]


@pytest.mark.parametrize(
    "bad_id", [None, "", "vit_b", "vit_t", "micro-sam-vit-h-lm", "MICRO-SAM-VIT-B-LM", 123]
)
def test_invalid_or_none_model_id_fails_closed_before_touching_files(tmp_path, monkeypatch, bad_id):
    store = tmp_path / "models"
    monkeypatch.setenv("LOCI_MODEL_HOME", os.fspath(store))
    source = tmp_path / "missing.pt"

    def fail_io(*args, **kwargs):
        raise AssertionError("Filesystem should not be touched for invalid model_id")

    monkeypatch.setattr(setup, "_store", fail_io)
    monkeypatch.setattr(setup, "_directory", fail_io)

    with pytest.raises(ValueError):
        setup.status(model_id=bad_id)  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        setup.require_checkpoint(model_id=bad_id)  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        setup.install_checkpoint(source, model_id=bad_id)  # type: ignore[arg-type]
    assert not store.exists()


def test_status_never_cross_caches_across_variants_even_with_shared_inode(tmp_path, monkeypatch):
    shared_raw = b"identical-synthetic-bytes" * 512
    _patch_variant(
        monkeypatch,
        {
            "micro-sam-vit-b-lm": shared_raw,
            "micro-sam-vit-t-lm": shared_raw,
        },
    )
    monkeypatch.setattr(setup.model, "runtime_installed", lambda: True)
    monkeypatch.setattr(setup, "CHUNK_BYTES", 2048)
    store = tmp_path / "models"
    monkeypatch.setenv("LOCI_MODEL_HOME", os.fspath(store))

    source = tmp_path / "shared.pt"
    source.write_bytes(shared_raw)
    setup.install_checkpoint(source, model_id="micro-sam-vit-b-lm")
    # Hardlink the exact same inode into ViT-T's slot to prove status cache never crosses variants.
    vit_b_file = store / "microsam-vit-b-lm-v3" / "vit_b.pt"
    vit_t_dir = store / "microsam-vit-t-lm-v3"
    vit_t_dir.mkdir(mode=0o700)
    os.link(vit_b_file, vit_t_dir / "vit_t.pt")

    calls = []
    stream = setup._stream

    def count(*args, **kwargs):
        calls.append(kwargs["spec"].model_id)
        return stream(*args, **kwargs)

    monkeypatch.setattr(setup, "_stream", count)

    assert setup.status(model_id="micro-sam-vit-b-lm")["ready"]
    assert setup.status(model_id="micro-sam-vit-b-lm")["ready"]
    assert calls == ["micro-sam-vit-b-lm"]

    # Checking ViT-T must independently stream/hash ViT-T and must not evict ViT-B's cache.
    assert setup.status(model_id="micro-sam-vit-t-lm")["ready"]
    assert calls == ["micro-sam-vit-b-lm", "micro-sam-vit-t-lm"]
    assert setup.status(model_id="micro-sam-vit-b-lm")["ready"]
    assert setup.status(model_id="micro-sam-vit-t-lm")["ready"]
    assert calls == ["micro-sam-vit-b-lm", "micro-sam-vit-t-lm"]


def test_desktop_rpc_accepts_optional_model_id_with_strict_keys(monkeypatch):
    from loci_engine import microsam_setup
    from loci_engine.research_rpc import dispatch_research

    seen = []

    def fake_status(*, model_id=variants.DEFAULT_MODEL_ID):
        seen.append(("status", model_id))
        return {"model_id": model_id, "ready": False}

    def fake_install(path, *, model_id=variants.DEFAULT_MODEL_ID):
        seen.append(("install", path, model_id))
        return {"selected": path, "model_id": model_id}

    monkeypatch.setattr(microsam_setup, "status", fake_status)
    monkeypatch.setattr(microsam_setup, "install_checkpoint", fake_install)

    assert dispatch_research("research_microsam_status", {"model_id": "micro-sam-vit-t-lm"}) == {
        "model_id": "micro-sam-vit-t-lm",
        "ready": False,
    }
    assert dispatch_research(
        "research_microsam_install",
        {"checkpoint_path": "/selected", "model_id": "micro-sam-vit-l-lm"},
    ) == {"selected": "/selected", "model_id": "micro-sam-vit-l-lm"}
    assert seen == [
        ("status", "micro-sam-vit-t-lm"),
        ("install", "/selected", "micro-sam-vit-l-lm"),
    ]

    for method, request in [
        ("research_microsam_status", {"model_id": None}),
        ("research_microsam_status", {"model_id": "vit_t"}),
        ("research_microsam_status", {"model_id": 1}),
        ("research_microsam_status", {"model_id": "micro-sam-vit-t-lm", "extra": 1}),
        ("research_microsam_install", {}),
        ("research_microsam_install", {"model_id": "micro-sam-vit-t-lm"}),
        ("research_microsam_install", {"checkpoint_path": "/selected", "model_id": None}),
        ("research_microsam_install", {"checkpoint_path": "/selected", "model_id": "vit_l"}),
        (
            "research_microsam_install",
            {"checkpoint_path": "/selected", "model_id": "micro-sam-vit-l-lm", "extra": True},
        ),
    ]:
        with pytest.raises(ValueError):
            dispatch_research(method, request)


def test_study_embedding_requires_current_file_runtime_source_and_grid(monkeypatch, fixture):
    from types import SimpleNamespace

    import numpy as np

    pytest.importorskip("torch")
    pytest.importorskip("torchvision")
    selected, installed, raw = fixture
    setup.install_checkpoint(str(selected))
    ms = setup.model
    encodes = []
    decodes = []
    source = [next(iter(ms.SAM_SOURCES))]

    def build(data, check, spec):
        assert data == raw
        return spec

    def encode(model, plane):
        encodes.append(model.model_id)
        return SimpleNamespace(size=(1024, 1024))

    def decode(encoded, shape, boxes):
        decodes.append(boxes.tolist())
        return np.zeros((1, *shape), bool), np.array([0.5])

    monkeypatch.setattr(ms, "check_runtime", lambda: source[0])
    monkeypatch.setattr(ms, "_model", build)
    monkeypatch.setattr(ms, "_encode", encode)
    monkeypatch.setattr(ms, "_decode", decode)
    image = np.arange(16, dtype="uint16").reshape(4, 4)
    session = ms.PromptSession()

    def run(pixels=image, scope="a" * 64, box=(0, 0, 3, 3), model_id=ms.MODEL_ID):
        return ms.predict_study_box(
            pixels,
            box_xyxy=box,
            model_id=model_id,
            session=session,
            plane_binding=scope,
            cancel_check=None,
        )

    with pytest.raises(ValueError, match="identity"):
        run(scope="!" * 64)
    run()
    run(box=(0, 0, 2, 2))
    assert len(encodes) == 1 and len(decodes) == 2 and decodes[0] != decodes[1]
    installed.write_bytes(raw[:-1] + bytes([raw[-1] ^ 1]))
    with pytest.raises(ValueError, match="checkpoint"):
        run()
    installed.unlink()
    with pytest.raises(ValueError):
        run()
    assert len(decodes) == 2
    setup.install_checkpoint(str(selected))
    run(image + 1)
    run(image + 1, scope="b" * 64)
    source[0] = next(k for k in ms.SAM_SOURCES if k != source[0])
    run(image + 1, scope="b" * 64)
    assert len(encodes) == 4 and len(decodes) == 5
    with pytest.raises(ValueError):
        run(image + 1, scope="b" * 64, model_id="micro-sam-vit-l-lm")
    assert session.entry is None
    run(image + 1, scope="b" * 64)
    assert len(encodes) == 5 and len(decodes) == 6
