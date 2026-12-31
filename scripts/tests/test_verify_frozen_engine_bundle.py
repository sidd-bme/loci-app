from __future__ import annotations

import importlib.util
import json
import os
import re
import struct
import subprocess
import sys
import zipfile
from pathlib import Path
from types import SimpleNamespace

import pytest

SCRIPT = Path(__file__).parents[1] / "verify_frozen_engine_bundle.py"
SPEC = importlib.util.spec_from_file_location("verify_frozen_engine_bundle", SCRIPT)
assert SPEC and SPEC.loader
verify_frozen_engine_bundle = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(verify_frozen_engine_bundle)
QA_SPEC = importlib.util.spec_from_file_location(
    "qa_frozen_engine", SCRIPT.with_name("qa-frozen-engine.py")
)
assert QA_SPEC and QA_SPEC.loader
qa_frozen_engine = importlib.util.module_from_spec(QA_SPEC)
QA_SPEC.loader.exec_module(qa_frozen_engine)


@pytest.mark.parametrize("defect", [None, "missing", "download", "different"])
def test_worker_catalog_preflight_checks_offline_first_use(monkeypatch, defect):
    script = verify_frozen_engine_bundle
    roots = []

    def rpc(executable, *, request):
        assert request["method"] == "research_compute_targets"
        params = request["params"]
        assert params["operation"] == "worker_offer" and params["project"] is None
        directory = Path(params["directory"])
        assert not directory.exists()
        roots.append(directory.parent)
        directory.mkdir()
        (directory / "study.sqlite3").touch()
        offer = dict(
            params["request"],
            available=defect != "missing",
            total_bytes=1024,
            cached_bytes=0,
            manifest_sha256="1" * 64,
        )
        if defect == "download":
            (directory / "local-bundle-unrequested").mkdir()
        if defect == "different":
            offer["python"] = "3.13"
        return {"id": request["id"], "result": offer}

    monkeypatch.setattr(script, "_frozen_json", rpc)
    if defect is None:
        assert script._verify_compute_catalog(Path("worker")) == "1" * 64
    else:
        with pytest.raises(script.BundleVerificationError, match="catalog"):
            script._verify_compute_catalog(Path("worker"))
    assert len(roots) == 1 and not roots[0].exists()


def test_both_builders_exclude_the_optional_runtime_from_core():
    for name, start, end in (
        ("build-engine.sh", "  core)", ";;"),
        ("build-engine.ps1", 'elseif ($EngineProfile -ceq "core") {', "} else {"),
    ):
        script = SCRIPT.with_name(name).read_text(encoding="utf-8")
        assert "embed_compute_catalog.py" in script
        assert "--hidden-import _loci_compute_catalog" in script.replace('", "', " ")
        core = script.split(start, 1)[1].split(end, 1)[0]
        flags = core.replace('", "', " ").replace('"', "")
        assert set(re.findall(r"--extra ([\w-]+)", flags)) == {"dev", "bundle", "onnx"}
        assert "--inexact" not in flags and "--no-sync" in flags
        if name.endswith(".sh"):
            assert 'export UV_PROJECT_ENVIRONMENT="$qa_root/venv"' in core
        else:
            assert '$env:UV_PROJECT_ENVIRONMENT = Join-Path $QaRoot "venv"' in script
            assert "$env:UV_PROJECT_ENVIRONMENT = $PreviousEnvironment" in script
        assert (
            set(re.findall(r"--exclude-module (\w+)", flags))
            == verify_frozen_engine_bundle.CORE_EXCLUDED_MODULES
        )
        assert "--copy-metadata" not in flags and "--collect-all" not in flags
        # Count per invocation so preflight cannot stand in for a missing verifier.
        checks = [
            "verify_frozen_engine_bundle.py",
            "qa-frozen-engine.py",
            "qa/verify_training_worker.py",
        ]
        if name.endswith(".sh"):
            checks.append("mac-storage-preflight.mjs")
            commands = script.replace("\\\n", " ").splitlines()
            profile = '--profile "$profile"'
        else:
            commands = script.split("Invoke-Native uv")
            profile = '"--profile", $EngineProfile'
        for tool in checks:
            (invocation,) = (command for command in commands if tool in command)
            assert invocation.count(profile) == 1, tool
        assert script.count("--profile") == len(checks)


@pytest.fixture
def core_bundle(tmp_path, monkeypatch):
    executable = tmp_path / "loci-engine"
    executable.write_bytes(b"fixture")
    internal = tmp_path / "_internal"
    internal.mkdir()
    with zipfile.ZipFile(internal / "base_library.zip", "w") as library:
        library.writestr("encodings/__init__.pyc", b"fixture")
    modules = [
        "loci_engine.worker",
        "loci_engine.cellpose_backend",
        "scipy._external.array_api_compat.torch",
    ]
    monkeypatch.setattr(
        verify_frozen_engine_bundle, "_frozen_modules", lambda _: modules
    )
    verify_frozen_engine_bundle._verify_profile_contents(executable, {}, profile="core")
    return executable, modules


@pytest.mark.parametrize(
    "entry",
    [
        "_internal/Torch/lib/_C.so",
        "_internal/torchvision-0.28.0.dist-info/RECORD",
        "_internal/segment_anything/__init__.py",
        "_internal/libtorch_python.dylib",
        "_internal/libc10.dylib",
        "_internal/torch_cpu.dll",
        "_internal/c10.dll",
        "_internal/bioimage_cpp/_core.so",
        "cellpose.py",
    ],
)
def test_core_rejects_extracted_runtime_files(core_bundle, entry):
    executable, _ = core_bundle
    path = executable.parent / entry
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(b"fixture")
    with pytest.raises(
        verify_frozen_engine_bundle.BundleVerificationError, match="optional runtime"
    ):
        verify_frozen_engine_bundle._verify_profile_contents(
            executable, {}, profile="core"
        )


def test_core_rejects_aliased_metadata_and_embedded_modules(core_bundle):
    executable, modules = core_bundle
    check = verify_frozen_engine_bundle._verify_profile_contents
    error = verify_frozen_engine_bundle.BundleVerificationError
    with pytest.raises(error, match="optional distribution metadata"):
        check(
            executable,
            {"segment-anything": ("1.0", Path("renamed.dist-info"))},
            profile="core",
        )
    modules.append("torch.nn.functional")
    with pytest.raises(error, match="optional runtime"):
        check(executable, {}, profile="core")
    modules.clear()
    with pytest.raises(error, match="Incomplete"):
        check(executable, {}, profile="core")
    modules.append("loci_engine.worker")
    with zipfile.ZipFile(executable.parent / "_internal/base_library.zip", "a") as lib:
        lib.writestr("cellpose/models.pyc", b"fixture")
    with pytest.raises(error, match="optional runtime"):
        check(executable, {}, profile="core")


@pytest.mark.parametrize("profile", ["core", "full"])
@pytest.mark.parametrize("module", ["PIL.ImageMath", "PIL._imagingmath"])
def test_rejects_embedded_imagemath(core_bundle, profile, module):
    executable, modules = core_bundle
    modules.append(module)
    with pytest.raises(
        verify_frozen_engine_bundle.BundleVerificationError, match="ImageMath"
    ):
        verify_frozen_engine_bundle._verify_profile_contents(
            executable, {}, profile=profile
        )


@pytest.mark.parametrize("profile", ["core", "full"])
@pytest.mark.parametrize(
    "name", ["_imagingmath.cpython-312-darwin.so", "_imagingmath.cp312-win_amd64.pyd"]
)
def test_rejects_extracted_imagemath(core_bundle, profile, name):
    executable, modules = core_bundle
    directory = executable.parent / "_internal/PIL"
    directory.mkdir()
    (directory / "_imaging.cpython-312-darwin.so").write_bytes(b"fixture")
    modules.append("PIL.ImageOps")
    check = verify_frozen_engine_bundle._verify_profile_contents
    check(executable, {}, profile=profile)
    (directory / name).write_bytes(b"fixture")
    with pytest.raises(
        verify_frozen_engine_bundle.BundleVerificationError, match="ImageMath"
    ):
        check(executable, {}, profile=profile)


@pytest.mark.parametrize(
    ("profile", "platform", "missing"),
    [
        ("core", "darwin", {"cellpose", "torch", "torchvision", "bioimage_cpp"}),
        ("full", "darwin", set()),
        ("full", "win32", set()),
        ("core", "win32", {"cellpose", "torch", "torchvision", "bioimage_cpp"}),
    ],
)
def test_capability_check_binds_profile_and_metadata_grant(
    monkeypatch, profile, platform, missing
):
    from loci_engine import capabilities

    monkeypatch.setattr(
        capabilities, "_module_present", lambda name: name not in missing
    )
    inventory = capabilities.capability_inventory()
    worker = {"id": "inventory", "result": inventory}
    script = verify_frozen_engine_bundle
    monkeypatch.setattr(
        script,
        "_frozen_json",
        lambda _path, *args, request=None: worker if request else inventory,
    )
    summary = script._verify_capabilities(Path("worker"), profile, platform)
    assert summary["grants_authority"] is False
    assert all(
        set(item) == {"id", "installed", "execution"} for item in summary["items"]
    )
    opposite = "full" if profile == "core" else "core"
    with pytest.raises(script.BundleVerificationError, match="inventory"):
        script._verify_capabilities(Path("worker"), opposite, platform)
    worker["result"] = {**inventory, "variant": opposite}
    with pytest.raises(script.BundleVerificationError, match="inventory"):
        script._verify_capabilities(Path("worker"), profile, platform)


def test_cellpose_runtime_absence_is_distinct_from_a_missing_checkpoint():
    check = qa_frozen_engine._verify_cellpose_status
    version = qa_frozen_engine.CELLPOSE_VERSION
    status = {
        "profile_id": "cellpose-sam",
        "code": "package-missing",
        "ready": False,
        "package": {
            "required_version": version,
            "installed_version": None,
            "exact": False,
        },
        "devices": {"cpu": None, "mps": None, "cuda": None},
        "model": {"artifact_id": "cpsam", "present": False, "verified": False},
    }
    check("core", "cellpose-sam", status)
    with pytest.raises(RuntimeError, match="exact version"):
        check("full", "cellpose-sam", status)
    status["devices"]["cpu"] = True
    with pytest.raises(RuntimeError, match="Core must report"):
        check("core", "cellpose-sam", status)
    status["package"].update(installed_version=version, exact=True)
    status["code"] = "model-missing"
    check("full", "cellpose-sam", status)
    with pytest.raises(RuntimeError, match="Core must report"):
        check("core", "cellpose-sam", status)


def test_native_cli_harness_checks_real_synthetic_reopen(tmp_path, monkeypatch):
    # Exercise the same entry point in separate Python processes before freezing.
    entry = SCRIPT.parents[1] / "engine/loci_engine_entry.py"
    run = subprocess.run

    def run_source(command, **kwargs):
        assert command[:2] == [str(entry), "--cli"]
        return run([sys.executable, *command], **kwargs)

    monkeypatch.setattr(qa_frozen_engine.subprocess, "run", run_source)
    environment = {**os.environ, "LOCI_MODEL_HOME": str(tmp_path / "empty-models")}
    image = tmp_path / "synthetic.png"
    study = tmp_path / "test.loci-study"
    qa_frozen_engine._write_synthetic_png(image)
    qa_frozen_engine._run_cli(
        entry, environment, ["create", "--project", str(study), "--title", "QA"]
    )
    assert qa_frozen_engine._verify_native_reopen(entry, environment, study, image) == {
        "objects": 5,
        "foreground_pixels": 1953,
        "reopen": "passed",
    }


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
    assert "find_models" in names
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
        "tool_count": 13,
        "catalog": "passed",
    }

    summary = {"grants_authority": False, "items": []}
    catalog.structured_content["local_capabilities"] = summary
    validate = verify_frozen_engine_bundle._validate_mcp_exchange
    validate(initialized, listed, catalog, summary)
    with pytest.raises(
        verify_frozen_engine_bundle.BundleVerificationError,
        match="without a metadata grant",
    ):
        validate(initialized, listed, catalog)
    with pytest.raises(
        verify_frozen_engine_bundle.BundleVerificationError, match="capabilities differ"
    ):
        validate(initialized, listed, catalog, {**summary, "grants_authority": True})
    del catalog.structured_content["local_capabilities"]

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
    "plantseg-windows-x64.txt",
    "spotiflow-windows-x64.txt",
    "stardist-windows-x64.txt",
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
    verify_frozen_engine_bundle._verify_runtime_locks(
        tmp_path / "checkout/engine/src", windows=True
    )


@pytest.mark.parametrize("filename", MODEL_RESOURCES)
def test_frozen_model_resources_match_canonical_bytes(tmp_path, filename):
    source = SCRIPT.parents[1] / "engine/src/loci_engine"
    package = tmp_path / "loci_engine"
    package.mkdir()
    for name in MODEL_RESOURCES:
        (package / name).write_bytes((source / name).read_bytes())
    verify_frozen_engine_bundle._verify_runtime_locks(tmp_path, windows=True)
    target = package / filename
    target.write_bytes(b"x" + target.read_bytes()[1:])
    with pytest.raises(
        verify_frozen_engine_bundle.BundleVerificationError, match="identity differs"
    ):
        verify_frozen_engine_bundle._verify_runtime_locks(tmp_path, windows=True)
    target.unlink()
    with pytest.raises(
        verify_frozen_engine_bundle.BundleVerificationError, match="is missing"
    ):
        verify_frozen_engine_bundle._verify_runtime_locks(tmp_path, windows=True)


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


def test_windows_notice_paths_are_short_without_losing_original_bytes_or_names(
    tmp_path,
):
    import hashlib

    spec = importlib.util.spec_from_file_location(
        "windows_torch_notices", SCRIPT.with_name("windows_torch_notices.py")
    )
    notices = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(notices)
    metadata = tmp_path / "_internal" / "torch-2.13.0.dist-info"
    root = metadata / "licenses" / "third_party"
    expected = {}
    for component in ("1.5.2", "1.8.0"):
        original = root / ("very" * 20) / "µ" / component / "LICENSE.txt"
        original.parent.mkdir(parents=True)
        data = component.encode("ascii") + b"\x00\x1a\r\n"
        original.write_bytes(data)
        expected[original.relative_to(metadata).as_posix()] = data
    license_file = root.parent / "LICENSE"
    license_file.write_text("original")
    notices.shorten_notices(tmp_path)
    assert license_file.read_text() == "original"
    records = json.loads((root / "index.json").read_text())
    assert len(records) == 2
    for record in records:
        moved = root / record["file"]
        data = expected.pop(record["source"])
        assert moved.read_bytes() == data
        assert record["sha256"] == hashlib.sha256(data).hexdigest()
        assert len(str(moved.relative_to(tmp_path))) < 80
    assert not expected
    assert len(list(root.iterdir())) == 3
    with pytest.raises(ValueError, match="newly collected"):
        notices.shorten_notices(tmp_path)


def test_windows_notice_link_is_refused_before_any_change(tmp_path):
    spec = importlib.util.spec_from_file_location(
        "windows_torch_notices", SCRIPT.with_name("windows_torch_notices.py")
    )
    notices = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(notices)
    root = (
        tmp_path / "_internal" / "torch-2.13.0.dist-info" / "licenses" / "third_party"
    )
    root.mkdir(parents=True)
    (root / "LICENSE").write_text("keep")
    (root / "copy").hardlink_to(root / "LICENSE")
    with pytest.raises(ValueError, match="Unexpected entry"):
        notices.shorten_notices(tmp_path)
    assert (root / "LICENSE").read_text() == "keep"
    assert not (root / "index.json").exists()
