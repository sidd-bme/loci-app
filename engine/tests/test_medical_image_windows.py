"""Real SimpleITK round trips. Native NTFS is required to qualify Windows handles."""

import hashlib
import os
from contextlib import contextmanager, suppress
from pathlib import Path
from types import SimpleNamespace

import numpy as np
import pytest
import SimpleITK as sitk

from loci_engine import medical_image as medical
from loci_engine import windows_nifti as nifti
from loci_engine.quantitative import Geometry
from loci_engine.windows_paths import extended_local_path, local_io_path

GEOMETRY = Geometry(
    "ZYX", ((0, -1, 0, 12), (2, 0, 0, 22), (0, 0, 3, -6), (0, 0, 0, 1)), "mm", "LPS"
)
VALUES = np.arange(-48, 48, dtype="int16").reshape(4, 4, 6)


@pytest.fixture
def staging(monkeypatch):
    if os.name != "nt":
        # Exercise the Windows routing, byte copies and codec on POSIX. Only
        # the handle-relative NTFS primitives are substituted.
        directories = {}

        def parent(stack, path):
            fd = os.open(path.parent, os.O_RDONLY)
            stack.callback(os.close, fd)
            return fd

        def create(folder, name):
            os.mkdir(name, mode=0o700, dir_fd=folder)
            fd = os.open(name, os.O_RDONLY, dir_fd=folder)
            directories[fd] = (folder, name)
            return fd

        def discard(fd):
            folder, name = directories.pop(fd)
            os.rmdir(name, dir_fd=folder)

        @contextmanager
        def staged_file(folder, name, *, replace):
            fd = os.open("part", os.O_RDWR | os.O_CREAT | os.O_EXCL, 0o600, dir_fd=folder)
            try:
                yield fd
                if replace:
                    os.replace("part", name, src_dir_fd=folder, dst_dir_fd=folder)
                else:
                    os.link("part", name, src_dir_fd=folder, dst_dir_fd=folder)
            finally:
                os.close(fd)
                with suppress(FileNotFoundError):
                    os.unlink("part", dir_fd=folder)

        def publish_written_file(folder, temporary, name, *, replace):
            if replace:
                os.replace(temporary, name, src_dir_fd=folder, dst_dir_fd=folder)
            else:
                os.link(temporary, name, src_dir_fd=folder, dst_dir_fd=folder)
                os.unlink(temporary, dir_fd=folder)

        files = SimpleNamespace(
            create_directory=create,
            publish_written_file=publish_written_file,
            check_confidential=lambda fd: None,
            _delete_on_close=discard,
            open_regular=lambda fd, name: os.open(name, os.O_RDONLY, dir_fd=fd),
            file_info=lambda fd, name: os.stat(name, dir_fd=fd),
            staged_file=staged_file,
        )
        monkeypatch.setattr(medical, "_WINDOWS", True)
        monkeypatch.setattr(nifti, "_parent", parent)
        monkeypatch.setattr(nifti, "files", files, raising=False)

    paths = []
    scratch = nifti._scratch

    @contextmanager
    def track(suffix):
        with scratch(suffix) as path:
            assert str(path).isascii() and len(str(path)) < 248
            assert path.name.endswith(suffix)
            paths.append(path)
            yield path
            if os.name == "nt":
                with path.open("rb") as handle:
                    nifti.files.check_confidential(handle.fileno())

    monkeypatch.setattr(nifti, "_scratch", track)
    yield paths
    assert all(not path.parent.exists() for path in paths)


@pytest.mark.parametrize("suffix", [".nii", ".nii.gz"])
@pytest.mark.parametrize("long", [False, True])
def test_windows_nifti_inspect_region_identity_and_no_overwrite(tmp_path, staging, long, suffix):
    folder = tmp_path / (("a" * 110) if long else "µm head 01")
    if long:
        folder = folder / ("b" * 110) / ("c" * 60)
    local_io_path(folder).mkdir(parents=True)
    target = folder / ("exam" + suffix)
    cwd = Path.cwd()
    written = medical.export_medical(target, VALUES, GEOMETRY)
    original = local_io_path(target).read_bytes()
    assert written == medical.inspect_medical(target)
    digest = hashlib.sha256(b"Loci medical source identity v1\0")
    digest.update(len(original).to_bytes(16, "big"))
    digest.update(hashlib.sha256(original).digest())
    assert written.source_identity == "sha256:" + digest.hexdigest()
    assert written.encoded_bytes == len(original)
    volume = medical.read_medical(target, expected_identity=written)
    assert len(staging) == 3  # One snapshot for both header and pixels.
    assert volume.geometry == GEOMETRY
    np.testing.assert_array_equal(volume.array, VALUES, strict=True)
    region = (slice(1, 3), slice(1, 4), slice(2, 5))
    cropped = medical.read_medical(target, region=region)
    np.testing.assert_array_equal(cropped.array, VALUES[region], strict=True)
    assert cropped.geometry == GEOMETRY.cropped((1, 1, 2))
    with pytest.raises(medical.MedicalImageError, match="above the"):
        medical.read_medical(target, region=region, max_decoded_bytes=1)
    with pytest.raises(medical.MedicalImageError, match="identity"):
        medical.read_medical(target, expected_identity="sha256:" + "0" * 64)
    with pytest.raises(medical.MedicalImageError, match="already exists"):
        medical.export_medical(target, -VALUES, GEOMETRY)
    assert local_io_path(target).read_bytes() == original
    assert Path.cwd() == cwd


def test_windows_nifti_failed_write_and_racing_destination(tmp_path, staging, monkeypatch):
    target = tmp_path / "µ.nii.gz"
    write = sitk.WriteImage

    def race(*args):
        write(*args)
        target.write_bytes(b"concurrent")

    monkeypatch.setattr(sitk, "WriteImage", race)
    with pytest.raises(medical.MedicalImageError):
        medical.export_medical(target, VALUES, GEOMETRY)
    assert target.read_bytes() == b"concurrent"

    def fail(_image, path, _compress):
        Path(path).write_bytes(b"partial private file")
        raise RuntimeError(path)

    monkeypatch.setattr(sitk, "WriteImage", fail)
    with pytest.raises(medical.MedicalImageError) as error:
        medical.export_medical(target, VALUES, GEOMETRY, overwrite=True)
    assert str(staging[-1]) not in str(error.value)
    assert target.read_bytes() == b"concurrent"
    assert list(tmp_path.iterdir()) == [target]

    monkeypatch.setattr(sitk, "WriteImage", write)
    with monkeypatch.context() as patch:
        patch.setattr(nifti.hashlib, "file_digest", lambda *_: hashlib.sha256(b"corrupt copy"))
        with pytest.raises(medical.MedicalImageError):
            medical.export_medical(target, VALUES, GEOMETRY, overwrite=True)
        assert target.read_bytes() == b"concurrent"
        assert list(tmp_path.iterdir()) == [target]
    written = medical.export_medical(target, VALUES, GEOMETRY, overwrite=True)
    assert medical.inspect_medical(target) == written


def test_windows_nifti_ordinary_path_avoids_copy(tmp_path, staging, monkeypatch):
    target = tmp_path / "exam.nii"
    if not str(target).isascii() or len(str(target)) >= 200:
        pytest.skip("A short ASCII path is required to exercise direct I/O")
    original = nifti.files.publish_written_file
    calls = []

    def publish(parent, temporary, name, *, replace):
        assert os.path.samestat(os.fstat(parent), tmp_path.stat())
        calls.append(replace)
        return original(parent, temporary, name, replace=replace)

    monkeypatch.setattr(nifti.files, "publish_written_file", publish)
    written = medical.export_medical(target, VALUES, GEOMETRY)
    volume = medical.read_medical(target, expected_identity=written)
    np.testing.assert_array_equal(volume.array, VALUES, strict=True)
    replaced = medical.export_medical(target, -VALUES, GEOMETRY, overwrite=True)
    updated = medical.read_medical(target, expected_identity=replaced)
    np.testing.assert_array_equal(updated.array, -VALUES, strict=True)
    assert calls == [False, True] and list(tmp_path.iterdir()) == [target]
    assert not staging


def test_windows_nifti_rejects_unusable_or_misdirected_temp_alias(tmp_path, staging, monkeypatch):
    root = tmp_path / "µ-temp"
    root.mkdir()
    monkeypatch.setattr(nifti.tempfile, "gettempdir", lambda: str(root))
    for alias in (root, tmp_path):
        monkeypatch.setattr(nifti, "_short_directory", lambda _root, result=alias: result)
        with pytest.raises(medical.MedicalImageError, match="short ASCII"):
            medical.export_medical(tmp_path / "µ.nii", VALUES, GEOMETRY)
        assert not staging and not list(root.iterdir())
        assert list(tmp_path.iterdir()) == [root]


@pytest.mark.skipif(os.name != "nt", reason="Requires native Windows paths")
def test_windows_nifti_refuses_noncanonical_paths(tmp_path):
    target = tmp_path / "µ.nii"
    for invalid in (
        extended_local_path(target),
        tmp_path / "subfolder" / ".." / target.name,
        tmp_path / "NUL.nii",
        tmp_path / "µ:stream.nii",
    ):
        with pytest.raises(medical.MedicalImageError):
            medical.export_medical(invalid, VALUES, GEOMETRY)
        with pytest.raises(medical.MedicalImageError):
            medical.inspect_medical(invalid)
    assert not list(tmp_path.iterdir())
