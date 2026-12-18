"""Coverage of the explicit local Windows Bio-Formats path. No CLR or JVM required."""

import os
import subprocess
import sys
from contextlib import ExitStack
from pathlib import Path

import pytest

from loci_engine import remote_compute_windows
from loci_engine import vendor_conversion as vendor

native = pytest.mark.skipif(os.name != "nt", reason="native Windows NTFS and jobs")


@pytest.mark.parametrize(
    ("failure", "diagnostic"),
    [
        (subprocess.TimeoutExpired("private path", 1), "time limit"),
        (remote_compute_windows.OutputLimitExceededError("private path"), "diagnostic-output"),
        (OSError("private path"), "could not be started"),
    ],
)
def test_windows_java_failure_redaction(monkeypatch, tmp_path, failure, diagnostic):
    monkeypatch.setenv("SYSTEMROOT", str(tmp_path))

    def fail(*args, **kwargs):
        raise failure

    monkeypatch.setattr(remote_compute_windows, "run_windows_subprocess", fail)
    with pytest.raises(vendor.VendorConversionError, match=diagnostic) as exc:
        vendor._run_windows(["java.exe", "-version"], tmp_path, 1, 4096, None, None)
    assert "private path" not in str(exc.value)


def test_windows_jar_is_pinned_and_limited(monkeypatch, tmp_path):
    monkeypatch.setenv("SYSTEMROOT", str(tmp_path))
    monkeypatch.setenv("JAVA_TOOL_OPTIONS", "unexpected")
    monkeypatch.setenv("CLASSPATH", "unexpected")
    output = tmp_path / "image.ome.tif"
    java = str(tmp_path / "java.exe")
    jar = tmp_path / "approved.jar"
    jar.write_bytes(b"jar\x1a\0\r\n")
    monkeypatch.setattr(vendor, "BIOFORMATS_JAR_SIZE", jar.stat().st_size)
    monkeypatch.setattr(vendor, "BIOFORMATS_JAR_SHA256", vendor._stable_sha256(jar))
    command = [java, "-cp", str(jar), "test"]
    calls = []

    def run(argv, **options):
        assert options["cwd"] == tmp_path
        assert options["output_limit"] == 4096
        assert options["timeout_seconds"] == 90
        assert options["executable_resolver"](argv[0]) == java
        env = options["environ"]
        assert not {"CLASSPATH", "JAVA_TOOL_OPTIONS", "JDK_JAVA_OPTIONS", "_JAVA_OPTIONS"} & set(
            env
        )
        assert env["PATH"] == str(tmp_path / "System32") and env["TEMP"] == str(tmp_path)
        calls.append(argv)
        output.write_bytes(b"123")
        options["transfer_check"]()
        output.write_bytes(b"1234")
        return (0, b"ok", b"")

    monkeypatch.setattr(remote_compute_windows, "run_windows_subprocess", run)
    with pytest.raises(vendor.VendorConversionError, match="output-size"):
        vendor._run_windows(command, tmp_path, 90, 4096, output, 3)
    assert vendor._run_windows(command, tmp_path, 90, 4096, output, 4).stdout == b"ok"
    jar.write_bytes(b"bad\x1a\0\r\n")
    with pytest.raises(vendor.VendorConversionError, match="changed"):
        vendor._run_windows(command, tmp_path, 90, 4096, output, 4)
    with pytest.raises(vendor.VendorConversionError, match="semicolons"):
        vendor._run_windows([java, "-cp", f"{jar};extra.jar"], tmp_path, 90, 4096, output, 4)
    assert calls == [command, command]


def test_stage_only_publishes_after_success_and_keeps_existing_target(tmp_path):
    target = tmp_path / "derived Δ"
    for reason in (InterruptedError, TimeoutError):
        with pytest.raises(reason, match="stopped"), vendor._conversion_stage(target) as stage:
            (stage / "partial").write_bytes(b"partial")
            raise reason("stopped")
        assert not list(tmp_path.iterdir())
    with vendor._conversion_stage(target) as stage:
        (stage / "image.ome.tif").write_bytes(b"image")
        assert not target.exists()
    with pytest.raises(vendor.VendorConversionError), vendor._conversion_stage(target) as stage:
        (stage / "other").write_bytes(b"other")
    assert (target / "image.ome.tif").read_bytes() == b"image"
    assert list(tmp_path.iterdir()) == [target]


@native
def test_ntfs_pins_java_and_rejects_aliases_and_public_writers(tmp_path):
    from local_links import directory_link

    folder = tmp_path / "App Δ"
    folder.mkdir()
    java = folder / "java.exe"
    java.write_bytes(b"synthetic fixture, never launched")
    with ExitStack() as pins:
        assert vendor._trusted_java(java, pins=pins)[2] == vendor._stable_sha256(java)
        with pytest.raises(PermissionError):
            java.rename(folder / "backup")
        with pytest.raises(PermissionError):
            java.write_bytes(b"changed")
    with pytest.raises(vendor.VendorConversionError, match="java.exe"):
        vendor._trusted_java(folder / "java.cmd")
    alias = tmp_path / "alias"
    directory_link(alias, folder)
    with pytest.raises(vendor.VendorConversionError, match="NTFS"):
        vendor._trusted_java(alias / java.name)
    subprocess.run(
        [
            str(Path(os.environ["SYSTEMROOT"]) / "System32/icacls.exe"),
            str(java),
            "/grant",
            "*S-1-1-0:(W)",
        ],
        check=True,
        capture_output=True,
    )
    with pytest.raises(vendor.VendorConversionError, match="permissions"):
        vendor._trusted_java(java)


@native
def test_windows_timeout_and_output_bound(tmp_path):
    child = [sys.executable, "-I", "-B", "-c"]
    with pytest.raises(vendor.VendorConversionError, match="time limit"):
        vendor._run_bounded(
            child + ["import time; time.sleep(20)"], cwd=tmp_path, timeout_seconds=1
        )
    output = tmp_path / "too big"
    with pytest.raises(vendor.VendorConversionError, match="output-size"):
        vendor._run_bounded(
            [*child, "from pathlib import Path; Path('too big').write_bytes(b'1234')"],
            cwd=tmp_path,
            timeout_seconds=10,
            watched_output=output,
            max_output_bytes=3,
        )
