"""Profile-local CARE setup, including an opt-in check of the authorized publisher ZIP."""

import hashlib
import json
import os
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import pytest
from local_links import directory_link, file_link

from loci_engine import care_planaria_backend as backend
from loci_engine import care_planaria_setup as setup


@pytest.fixture
def profile(tmp_path, monkeypatch):
    home = tmp_path / "models"
    monkeypatch.setenv("LOCI_MODEL_HOME", str(home))
    monkeypatch.setattr(setup.shared, "supported", lambda: True)
    return home


def record_runtime(profile, runtime):
    # Same fixed schema and storage entry used by the shared StarDist registration.
    record = profile / "tapenade-zenodo-14748083/runtime.json"
    record.parent.mkdir(mode=0o700, parents=True)
    record.write_text(
        json.dumps(
            {
                "runtime": setup.runtime_windows.local_site("stardist", setup.shared.SITE_SHA256),
                "directory": str(runtime),
            }
        )
    )
    return record


@pytest.fixture
def fixture(tmp_path, profile, monkeypatch):
    original = b"model bytes" * 8192
    monkeypatch.setattr(setup.spec, "ARCHIVE_SIZE", len(original))
    monkeypatch.setattr(setup.spec, "ARCHIVE_SHA256", hashlib.sha256(original).hexdigest())
    monkeypatch.setattr(setup, "CHUNK_BYTES", 4096)
    path = tmp_path / "user-selected.zip"
    path.write_bytes(original)
    return path, profile / setup._NAMESPACE / setup._FILENAME, original


def test_installs_once_and_runner_consumes_a_checked_snapshot(fixture, profile, tmp_path):
    selected, installed, original = fixture
    missing = {
        "model_id": "care-planaria-3d",
        "platform_supported": True,
        "model_ready": False,
        "runtime_ready": False,
        "ready": False,
    }
    assert setup.status() == missing and not profile.exists()
    progress = []
    assert setup.install_model(selected, progress=lambda n, t: progress.append((n, t))) == {
        **missing,
        "model_ready": True,
    }
    assert len(progress) > 1 and progress[-1] == (len(original), len(original))
    assert sorted(set(n for n, t in progress if t == len(original))) == [n for n, _ in progress]
    identity = installed.stat().st_ino
    setup.install_model(installed)
    setup.install_model(selected)
    assert installed.stat().st_ino == identity
    with pytest.raises(ValueError), setup.installed_inputs():
        pytest.fail("Missing runtime")
    runtime = tmp_path / "env"
    executable = runtime / ("python/python.exe" if os.name == "nt" else "bin/python")
    executable.parent.mkdir(parents=True)
    executable.touch()
    record_runtime(profile, runtime)
    assert setup.status() == {**missing, "runtime_ready": True, "model_ready": True, "ready": True}
    with setup.installed_inputs() as (archive, directory):
        assert directory == runtime and archive != installed
        installed.write_bytes(original[::-1])
        assert backend.verified_archive(archive) == original
        archive.write_bytes(original[::-1])
        with pytest.raises(ValueError, match="pinned SHA-256"):
            backend.verified_archive(archive)
    assert not archive.exists()
    assert not setup.status()["model_ready"]
    with pytest.raises(ValueError, match="SHA-256"), setup.installed_inputs():
        pytest.fail("Changed managed ZIP")
    assert setup.install_model(selected)["ready"]
    assert installed.read_bytes() == original


@pytest.mark.parametrize("existing", [False, True])
def test_partial_cancellation_and_bad_inputs_leave_original_intact(fixture, existing):
    selected, installed, original = fixture
    if existing:
        setup.install_model(selected)
    progress = []
    with pytest.raises(InterruptedError):
        setup.install_model(
            selected,
            cancel_check=lambda: bool(progress),
            progress=lambda n, _total: progress.append(n),
        )
    assert progress == [4096]
    for bad in (original[:-12], original[::-1]):
        selected.write_bytes(bad)
        with pytest.raises(ValueError):
            setup.install_model(selected)
    selected.write_bytes(original)
    assert installed.exists() == existing
    if existing:
        assert installed.read_bytes() == original
        assert list(installed.parent.iterdir()) == [installed]


def test_cancel_after_staging_rolls_back(fixture):
    selected, installed, _ = fixture
    with pytest.raises(InterruptedError):
        setup.install_model(selected, cancel_check=lambda: any(installed.parent.glob("*.part")))
    assert installed.parent.exists() and list(installed.parent.iterdir()) == []


def test_modified_stage_cannot_be_published(fixture):
    selected, installed, _ = fixture

    def change_stage():
        parts = list(installed.parent.glob("*.part"))
        if parts:
            with parts[0].open("r+b") as stage:
                stage.write(b"!")
        return False

    with pytest.raises(ValueError):
        setup.install_model(selected, cancel_check=change_stage)
    assert list(installed.parent.iterdir()) == []


@pytest.mark.parametrize(
    "where", ["source", "source-parent", "destination", "home", "namespace", "fifo"]
)
def test_refuses_symlinks_and_special_files(fixture, profile, tmp_path, where):
    selected, installed, original = fixture
    target = tmp_path / "unrelated"
    target.mkdir()
    alias = tmp_path / "alias"
    if where == "source":
        file_link(alias, selected)
        selected = alias
    elif where == "source-parent":
        directory_link(alias, selected.parent)
        selected = alias / selected.name
    elif where == "destination":
        installed.parent.mkdir(parents=True)
        file_link(installed, selected)
    elif where == "namespace":
        profile.mkdir()
        directory_link(installed.parent, target)
    elif where == "home":
        directory_link(profile, target)
    else:
        if os.name == "nt":
            alias.mkdir()  # a plain directory is likewise never a file
        else:
            os.mkfifo(alias)
        selected = alias
    with pytest.raises(ValueError):
        setup.install_model(selected)
    assert not setup.status()["model_ready"]
    assert list(target.iterdir()) == []
    assert (tmp_path / "user-selected.zip").read_bytes() == original


@pytest.mark.parametrize("name", [None, "/", "//", "relative.zip", "/tmp/../weights.zip"])
def test_invalid_picker_location_does_not_create_store(profile, name):
    with pytest.raises(ValueError):
        setup.install_model(name)
    assert not profile.exists()


def test_concurrent_import_and_replaced_picker_source(fixture):
    selected, installed, original = fixture

    def replace(n, total):
        if n == total:
            other = selected.with_suffix(".new")
            other.write_bytes(original)
            other.replace(selected)

    with pytest.raises(ValueError, match="could not import" if os.name == "nt" else "identity"):
        setup.install_model(selected, progress=replace)
    if os.name == "nt":
        assert selected.with_suffix(".new").read_bytes() == selected.read_bytes() == original
    assert not installed.exists()
    with ThreadPoolExecutor(max_workers=2) as pool:
        statuses = list(pool.map(setup.install_model, [selected, selected]))
    assert all(s["model_ready"] for s in statuses)
    assert installed.read_bytes() == original and list(installed.parent.iterdir()) == [installed]


def test_real_local_publisher_zip(profile):
    selected = os.environ.get("LOCI_CARE_QA_MODEL_ZIP")
    if not selected:
        pytest.skip("Set LOCI_CARE_QA_MODEL_ZIP to the authorized original ZIP.")
    record = os.environ.get("LOCI_CARE_QA_STARDIST_RECORD")
    if record:
        # Reuse a read-only copy of the existing installation's registration.
        registration = profile / "tapenade-zenodo-14748083/runtime.json"
        registration.parent.mkdir(mode=0o700, parents=True)
        registration.write_bytes(Path(record).read_bytes())
    assert setup.install_model(selected)["model_ready"]
    installed = profile / setup._NAMESPACE / setup._FILENAME
    assert backend.verified_archive(installed) == backend.verified_archive(selected)
    if record:
        assert setup.status()["ready"]
        with setup.installed_inputs() as (snapshot, runtime):
            assert runtime == Path(json.loads(Path(record).read_bytes())["directory"])
            assert backend.verified_archive(snapshot) == backend.verified_archive(selected)
