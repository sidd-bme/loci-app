from __future__ import annotations

import importlib.util
import json
import os
import struct
import subprocess
from pathlib import Path
from types import SimpleNamespace

import pytest

SCRIPT = Path(__file__).parents[1] / "verify_frozen_engine_bundle.py"
SPEC = importlib.util.spec_from_file_location("verify_frozen_engine_bundle", SCRIPT)
assert SPEC and SPEC.loader
verify_frozen_engine_bundle = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(verify_frozen_engine_bundle)


def _pe(machine: int) -> bytes:
    content = bytearray(128)
    content[:2] = b"MZ"
    struct.pack_into("<I", content, 0x3C, 64)
    content[64:68] = b"PE\0\0"
    struct.pack_into("<H", content, 68, machine)
    return bytes(content)


def test_pe_x64_verification_accepts_amd64_and_rejects_other_machine(
    tmp_path: Path,
) -> None:
    executable = tmp_path / "loci-engine.exe"
    executable.write_bytes(_pe(0x8664))
    verify_frozen_engine_bundle._verify_pe_x64(executable)

    executable.write_bytes(_pe(0xAA64))
    with pytest.raises(
        verify_frozen_engine_bundle.BundleVerificationError, match="expected AMD64"
    ):
        verify_frozen_engine_bundle._verify_pe_x64(executable)


def test_distribution_metadata_rejects_duplicate_normalized_names(
    tmp_path: Path,
) -> None:
    for directory, name in (
        ("mcp-2.1.1.dist-info", "mcp"),
        ("MCP-2.1.1-copy.dist-info", "MCP"),
    ):
        root = tmp_path / directory
        root.mkdir()
        (root / "METADATA").write_text(
            f"Name: {name}\nVersion: 2.1.1\n", encoding="utf-8"
        )

    with pytest.raises(
        verify_frozen_engine_bundle.BundleVerificationError, match="duplicate metadata"
    ):
        verify_frozen_engine_bundle._distribution_metadata(tmp_path)


def test_locked_versions_preserve_platform_alternatives(tmp_path: Path) -> None:
    lock = tmp_path / "uv.lock"
    lock.write_text(
        '[[package]]\nname = "imagecodecs"\nversion = "1.0"\n'
        '[[package]]\nname = "imagecodecs"\nversion = "2.0"\n',
        encoding="utf-8",
    )
    assert verify_frozen_engine_bundle._locked_versions(lock) == {
        "imagecodecs": {"1.0", "2.0"}
    }


def test_mcp_fixture_policy_is_owned_minimal_and_disposable(tmp_path: Path) -> None:
    policy = verify_frozen_engine_bundle._create_mcp_fixture_policy(tmp_path)
    document = json.loads(policy.read_text(encoding="utf-8"))

    assert policy.parent == tmp_path
    assert not policy.is_symlink()
    if os.name == "posix":
        assert policy.stat().st_mode & 0o777 == 0o600
    assert document["project"]["path"] == str((tmp_path / "owned-study").resolve())
    assert document["sources"][0]["sha256"]
    assert document["recipes"] == []
    assert document["operations"] == []
    assert document["model_packages"] == []
    assert document["runtimes"] == []
    assert document["export"] is None
    assert document["disclosures"] == []


def test_owned_mcp_fixture_cleanup_retries_transient_windows_lock(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    root = tmp_path / "fixture"
    root.mkdir()
    calls = 0

    def remove(path: Path) -> None:
        nonlocal calls
        calls += 1
        if calls < 3:
            raise PermissionError("still locked")
        path.rmdir()

    monkeypatch.setattr(verify_frozen_engine_bundle.shutil, "rmtree", remove)
    verify_frozen_engine_bundle._remove_owned_mcp_fixture(root, attempts=3, delay=0)

    assert calls == 3
    assert not root.exists()


def test_owned_mcp_fixture_cleanup_rejects_persistent_lock(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    root = tmp_path / "fixture"
    root.mkdir()

    def remove(_path: Path) -> None:
        raise PermissionError("still locked")

    monkeypatch.setattr(verify_frozen_engine_bundle.shutil, "rmtree", remove)
    with pytest.raises(
        verify_frozen_engine_bundle.BundleVerificationError,
        match="did not release its fixture files",
    ):
        verify_frozen_engine_bundle._remove_owned_mcp_fixture(root, attempts=2, delay=0)


def test_mcp_exchange_requires_exact_tools_and_safe_catalog() -> None:
    names = verify_frozen_engine_bundle.EXPECTED_MCP_TOOLS
    initialized = SimpleNamespace(protocol_version="2025-11-25")
    listed = SimpleNamespace(tools=[SimpleNamespace(name=name) for name in names])
    catalog = SimpleNamespace(
        is_error=False,
        structured_content={
            "schema": "loci.agent-tools/v1",
            "transport": "stdio",
            "tools": [{"name": name} for name in names],
            "dataset_contents_included": False,
        },
    )

    assert verify_frozen_engine_bundle._validate_mcp_exchange(
        initialized, listed, catalog
    ) == {
        "protocol": "2025-11-25",
        "tool_count": 12,
        "catalog": "passed",
    }

    listed.tools.append(listed.tools[0])
    with pytest.raises(
        verify_frozen_engine_bundle.BundleVerificationError,
        match="exact research tool surface",
    ):
        verify_frozen_engine_bundle._validate_mcp_exchange(initialized, listed, catalog)
    listed.tools.pop()

    catalog.structured_content["tools"].append({"name": "catalog"})
    with pytest.raises(
        verify_frozen_engine_bundle.BundleVerificationError,
        match="invalid tool catalog",
    ):
        verify_frozen_engine_bundle._validate_mcp_exchange(initialized, listed, catalog)
    catalog.structured_content["tools"].pop()

    listed.tools.pop()
    with pytest.raises(
        verify_frozen_engine_bundle.BundleVerificationError,
        match="exact research tool surface",
    ):
        verify_frozen_engine_bundle._validate_mcp_exchange(initialized, listed, catalog)


def test_expected_context_denial_never_allows_additional_diagnostics():
    expected = (
        "Tool 'analysis_context' failed: 'Error executing tool analysis_context: "
        "The operation, source scope, disclosure or resource limit "
        "is not authorized by the active policy.'\n"
    )
    check = verify_frozen_engine_bundle._validate_context_denial_diagnostics
    check("")
    check(expected)
    for forbidden in (
        "/private/source.tif",
        expected + "/private/source.tif",
        expected * 2,
    ):
        with pytest.raises(verify_frozen_engine_bundle.BundleVerificationError):
            check(forbidden)


MODEL_RESOURCES = (
    "spotiflow-macos-arm64.txt",
    "stardist-macos-arm64.txt",
    "plantseg-macos-arm64.txt",
    "plantseg_decoder_worker.py",
    "puma-conversion-receipt.json",
)


def test_windows_git_checkout_preserves_frozen_resource_hashes(tmp_path):
    # Recreate a CRLF checkout using only the distribution's attributes and
    # pinned resources. This also works from a source archive without .git.
    root = SCRIPT.parents[1]
    source = Path("engine/src/loci_engine")

    def git(*args):
        subprocess.run(
            ["git", "-c", "core.autocrlf=true", *args],
            cwd=tmp_path,
            check=True,
            capture_output=True,
        )

    git("init", "--quiet")
    (tmp_path / source).mkdir(parents=True)
    paths = [Path(".gitattributes"), *(source / name for name in MODEL_RESOURCES)]
    for path in paths:
        (tmp_path / path).write_bytes((root / path).read_bytes())
    git("add", "--", *(path.as_posix() for path in paths))
    git("checkout-index", "--all", "--prefix=checkout/")
    verify_frozen_engine_bundle._verify_runtime_locks(tmp_path / "checkout/engine/src")


@pytest.mark.parametrize("filename", MODEL_RESOURCES)
def test_frozen_model_resources_match_canonical_bytes(tmp_path, filename):
    source = SCRIPT.parents[1] / "engine/src/loci_engine"
    package = tmp_path / "loci_engine"
    package.mkdir()
    for name in MODEL_RESOURCES:
        (package / name).write_bytes((source / name).read_bytes())
    verify_frozen_engine_bundle._verify_runtime_locks(tmp_path)
    target = package / filename
    target.write_bytes(b"x" + target.read_bytes()[1:])
    with pytest.raises(
        verify_frozen_engine_bundle.BundleVerificationError, match="identity differs"
    ):
        verify_frozen_engine_bundle._verify_runtime_locks(tmp_path)
    target.unlink()
    with pytest.raises(
        verify_frozen_engine_bundle.BundleVerificationError, match="is missing"
    ):
        verify_frozen_engine_bundle._verify_runtime_locks(tmp_path)


def test_frozen_sam_source_matches_the_installed_wheel_and_detects_changed_modules(
    tmp_path,
):
    import shutil

    spec = importlib.util.find_spec("segment_anything")
    if spec is None or spec.origin is None:
        pytest.skip(
            "The frozen model runtime extra supplies the Segment Anything reference wheel"
        )
    source = Path(spec.origin).parent
    target = tmp_path / "segment_anything"
    shutil.copytree(source, target, ignore=shutil.ignore_patterns("__pycache__"))
    verify_frozen_engine_bundle._verify_sam_source(tmp_path)
    with (target / "modeling" / "prompt_encoder.py").open("ab") as stream:
        stream.write(b"\n")
    with pytest.raises(
        verify_frozen_engine_bundle.BundleVerificationError, match="source differs"
    ):
        verify_frozen_engine_bundle._verify_sam_source(tmp_path)
