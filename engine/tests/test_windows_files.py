"""Actual handle- and ACL-level cases require Windows and a local NTFS test root."""

import hashlib
import os
import subprocess
from pathlib import PureWindowsPath

import pytest

from loci_engine.windows_paths import extended_local_path, validate_component, validate_windows_path

windows = pytest.mark.skipif(os.name != "nt", reason="Requires native Windows NTFS")


@pytest.mark.parametrize(
    "name",
    [
        "",
        ".",
        "..",
        "foo/dir",
        "dir\\x",
        "file:stream",
        "AUX",
        "com2.txt",
        "trailing.",
        "x ",
        "x\t",
        "a?b",
    ],
)
def test_nt_relative_names_are_one_ordinary_component(name):
    with pytest.raises(ValueError):
        validate_component(name)


def test_drive_names():
    validate_windows_path(PureWindowsPath("C:/µm étude/细胞 02/weights.bin"))
    for value in ["Z:unanchored", r"\\server\share\test", r"\\?\C:\test", r"C:\a\..\b"]:
        with pytest.raises(ValueError):
            validate_windows_path(PureWindowsPath(value))


@windows
def test_interrupted_runtime_download_has_no_orphan_and_retries(tmp_path, monkeypatch):
    import io
    import sys
    from pathlib import Path

    from loci_engine import runtime_provision_assets as assets
    from loci_engine.windows_files import managed_directory

    cache = tmp_path / "verified downloads"
    with managed_directory(cache, create=True):
        pass
    # Deliberately bypass Python finally blocks. Only the NTFS disposition
    # can retire the partial payload, and the old cache entry must survive.
    target = cache / "package.whl"
    target.write_bytes(b"previous")
    script = """
import os, sys
from pathlib import Path
sys.path.insert(0, sys.argv[1])
from loci_engine import runtime_provision_assets as assets
file = Path(sys.argv[2])
asset = assets.Asset(file.name, 1000000, "0"*64, "https://example.invalid")
with assets._stage(file, asset, lambda: None) as dst:
    dst.write(b"partial" * 1024)
    dst.flush()
    os.fsync(dst.fileno())
    os._exit(73)
"""
    process = subprocess.run(
        [sys.executable, "-I", "-B", "-c", script, Path(assets.__file__).parents[1], target],
        timeout=30,
    )
    assert process.returncode == 73
    assert list(cache.iterdir()) == [target]
    assert target.read_bytes() == b"previous"

    data = b"replacement"
    asset = assets.Asset(
        target.name, len(data), hashlib.sha256(data).hexdigest(), "https://example.invalid"
    )
    with (
        pytest.raises(ValueError, match="checksum"),
        assets._stage(target, asset, lambda: None) as dst,
    ):
        dst.write(b"X" * len(data))
    assert list(cache.iterdir()) == [target]
    assert target.read_bytes() == b"previous"

    monkeypatch.setattr(assets, "_open", lambda _: io.BytesIO(data))
    assets.acquire(asset, cache, lambda: None, lambda _: None)
    assert list(cache.iterdir()) == [target]
    assert target.read_bytes() == data
    assert target.stat().st_nlink == 1


@windows
def test_runtime_progress_survives_a_concurrent_status_read(tmp_path, monkeypatch):
    import json
    from types import SimpleNamespace

    from loci_engine import runtime_provision, windows_files

    operation = runtime_provision._directory(tmp_path / "operation")
    runtime_provision._write_state(operation, {"completed": 1})
    path = operation / "state.json"
    with os.fdopen(windows_files.open_path(path), "rb") as reader:
        # End the real NTFS no-delete pin only when replacement meets it.
        def finish_read(delay):
            assert 0 < delay <= 0.128
            assert json.load(reader) == {"completed": 1}
            reader.close()

        monkeypatch.setattr(windows_files, "time", SimpleNamespace(sleep=finish_read))
        runtime_provision._write_state(operation, {"completed": 2})
        assert reader.closed
    assert json.loads(path.read_bytes()) == {"completed": 2}
    assert list(operation.iterdir()) == [path]


@windows
def test_binary_publication_repair_and_abort(tmp_path):
    from loci_engine.windows_files import managed_directory, open_regular, staged_file

    target = tmp_path / "扩展 µ" / "models"
    data = b"\x00\r\n\x1a\xff" * 10
    digest = hashlib.sha256(data).hexdigest()
    with managed_directory(target, create=True) as folder:
        with staged_file(folder.fd, "model.bin", expected=(len(data), digest)) as fd:
            os.write(fd, data)
        with pytest.raises(FileExistsError), staged_file(folder.fd, "Model.Bin") as fd:
            os.write(fd, b"replace")
        with (
            pytest.raises(ValueError, match="checksum"),
            staged_file(folder.fd, "model.bin", replace=True, expected=(len(data), "0" * 64)) as fd,
        ):
            os.write(fd, data)

        def stop():
            raise InterruptedError

        with (
            pytest.raises(InterruptedError),
            staged_file(folder.fd, "model.bin", replace=True, check=stop) as fd,
        ):
            os.write(fd, b"unexpected")
        with os.fdopen(open_regular(folder.fd, "model.bin"), "rb") as stream:
            with pytest.raises(OSError), staged_file(folder.fd, "model.bin", replace=True) as fd:
                os.write(fd, b"locked")
            with pytest.raises(OSError):
                target.rename(target.with_name("swap"))
            assert stream.read() == data
        with staged_file(folder.fd, "model.bin", replace=True) as fd:
            os.write(fd, b"verified")
    assert list(target.iterdir()) == [target / "model.bin"]
    assert (target / "model.bin").read_bytes() == b"verified"


@windows
def test_hardlinks_and_junctions_preserve_other_files(tmp_path):
    from loci_engine.windows_files import managed_directory, open_path, staged_file

    target = tmp_path / "models"
    victim = tmp_path / "retained"
    victim.write_bytes(b"keep")
    target.mkdir(mode=0o700)
    (target / "linked.bin").hardlink_to(victim)
    with managed_directory(target) as folder:
        with pytest.raises(ValueError, match="links"):
            open_path(target / "linked.bin")
        with (
            pytest.raises(ValueError, match="links"),
            staged_file(folder.fd, "linked.bin", replace=True) as fd,
        ):
            os.write(fd, b"never")
    link = tmp_path / "redirect"
    subprocess.run(["cmd", "/d", "/c", "mklink", "/J", str(link), str(target)], check=True)
    try:
        with (
            pytest.raises((ValueError, OSError)),
            managed_directory(link / "unexpected", create=True),
        ):
            pytest.fail("junction traversed")
    finally:
        link.rmdir()
    assert list(target.iterdir()) == [target / "linked.bin"]
    assert victim.read_bytes() == b"keep"


@windows
def test_private_directory_rejects_writable_everyone(tmp_path):
    from loci_engine.windows_files import managed_directory

    target = tmp_path / "shared"
    target.mkdir()
    subprocess.run(["icacls", str(target), "/grant", "*S-1-1-0:(W)"], check=True)
    with pytest.raises(ValueError, match="privately writable"), managed_directory(target):
        pytest.fail("accepted non-private folder")


@windows
def test_pinned_selection_read_repair_and_precopy_status(tmp_path, monkeypatch):
    from loci_engine.cellpose_backend import MODEL_HOME_ENV
    from loci_engine.pinned_checkpoint import PinnedCheckpoint

    home = tmp_path / "研究 models"
    monkeypatch.setenv(MODEL_HOME_ENV, str(home))
    data = b"whole\x1a\r\nfile"
    selected = tmp_path / "model file"
    selected.write_bytes(data)
    model = PinnedCheckpoint("test", "network.bin", len(data), hashlib.sha256(data).hexdigest())
    assert not model.ready() and not home.exists()
    model.install(selected)
    installed = home / model.namespace / model.filename
    assert model.ready() and model.read() == installed.read_bytes() == data
    installed.write_bytes(b"damaged")
    assert not model.ready()
    model.install(selected)
    selected.write_bytes(b"wrong")
    with pytest.raises(ValueError):
        model.install(selected)
    assert model.read() == data
    assert list(installed.parent.iterdir()) == [installed]


def test_extended_cache_names_keep_both_digests_and_reject_unsafe_prefixes():
    parent = PureWindowsPath("C:/研究 studies/plate α")
    cache = extended_local_path(parent)
    assert str(cache) == r"\\?\C:\研究 studies\plate α"
    for invalid in (r"C:\wrong.\x", r"C:\dir\..\x", r"C:\dir\x:stream", r"\\?\C:\x"):
        with pytest.raises(ValueError):
            extended_local_path(PureWindowsPath(invalid))


@windows
def test_database_allows_sqlite_writers_but_excludes_rename_and_links(tmp_path):
    import sqlite3
    from contextlib import closing

    from loci_engine.windows_files import check_confidential, managed_directory, open_database

    root = tmp_path / "private"
    db = root / "targets.sqlite3"
    with managed_directory(root, create=True) as parent:
        with closing(sqlite3.connect(db)) as writer:
            writer.execute("CREATE TABLE hosts (name TEXT)")
        with os.fdopen(open_database(parent.fd, db.name), "rb") as held:
            check_confidential(held.fileno())
            with closing(sqlite3.connect(db)) as writer, writer:
                writer.execute("INSERT INTO hosts VALUES ('compute')")
            with closing(sqlite3.connect(db)) as reader:
                assert reader.execute("SELECT name FROM hosts").fetchall() == [("compute",)]
            with pytest.raises(OSError):
                db.rename(root / "replacement")
    (root / "link").hardlink_to(db)
    with managed_directory(root) as parent, pytest.raises(ValueError, match="links"):
        open_database(parent.fd, db.name)


@windows
def test_read_grant_is_refused_for_confidential_files(tmp_path):
    from loci_engine.windows_files import check_confidential, managed_directory, open_regular

    root = tmp_path / "private"
    key = root / "private-file"
    with managed_directory(root, create=True) as parent:
        key.write_bytes(b"synthetic")
        with os.fdopen(open_regular(parent.fd, key.name), "rb") as held:
            check_confidential(held.fileno())
        subprocess.run(["icacls", str(key), "/grant", "*S-1-1-0:(R)"], check=True)
        with (
            os.fdopen(open_regular(parent.fd, key.name), "rb") as held,
            pytest.raises(ValueError, match="private"),
        ):
            check_confidential(held.fileno())


@windows
@pytest.mark.parametrize("mode", ["publish", "corrupt", "cancel", "unknown"])
def test_preflushed_immutable_table_checked_before_publish_and_removed_on_abort(tmp_path, mode):
    from contextlib import nullcontext

    from loci_engine.windows_files import flush_tree, staged_tree

    data = b"fixture for staged table verification"
    name = hashlib.sha256(data).hexdigest() + ".sqlite3"
    if mode == "unknown":
        name = "unverified.readonly"
    destination = tmp_path / "Reopened 研究"
    expected = (
        nullcontext()
        if mode == "publish"
        else pytest.raises(InterruptedError if mode == "cancel" else ValueError)
    )
    with expected, staged_tree(destination, ".loci-stage-", max_depth=1) as (path, parent):
        tables = path / "artifacts"
        tables.mkdir()
        table = tables / name
        with table.open("xb") as stream:
            stream.write(data if mode != "corrupt" else data[:-1])
            stream.flush()
            os.fsync(stream.fileno())
        table.chmod(0o400)
        flush_tree(path, parent, max_depth=1)
        if mode == "cancel":
            raise InterruptedError
    assert not list(tmp_path.glob(".loci-stage-*"))
    if mode == "publish":
        saved = destination / "artifacts" / name
        assert saved.read_bytes() == data
        assert not saved.stat().st_mode & 0o200
        saved.chmod(0o600)
    else:
        assert not destination.exists()


def test_long_local_io_path_counts_utf16_and_preserves_plain_locators(monkeypatch):
    from types import SimpleNamespace

    from loci_engine import windows_paths as paths

    monkeypatch.setattr(paths, "os", SimpleNamespace(name="nt"))
    prefix = PureWindowsPath("D:/studies")
    short = prefix / ("a" * 235 + "b")
    assert len(str(short)) == 247
    assert paths.local_io_path(short) is short
    floating = short.with_name("a" * 235 + "🔬")
    assert len(str(floating)) == 247
    extended = paths.local_io_path(floating)
    assert extended == extended_local_path(floating)
    assert paths.local_io_path(extended) == extended
    with pytest.raises(ValueError):
        paths.local_io_path(floating / ".." / "untrusted")
