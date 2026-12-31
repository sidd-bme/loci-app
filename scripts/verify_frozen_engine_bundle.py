#!/usr/bin/env python3
"""Fail-closed structural and CLI checks for a frozen Loci engine bundle."""

from __future__ import annotations

import argparse
import asyncio
import hashlib
import json
import re
import shutil
import struct
import subprocess
import sys
import tempfile
import time
import zipfile
from email.parser import Parser
from pathlib import Path

import tomllib


class BundleVerificationError(RuntimeError):
    """Raised when a frozen worker is incomplete or has the wrong identity."""


REQUIRED_DISTRIBUTION_NOTICES = {
    "simpleitk": ("LICENSE", "NOTICE"),
    "scipy": (),
    "scikit-image": (),
    "flowio": ("licenses/LICENSE",),
    "flowutils": ("licenses/LICENSE",),
    "h5py": ("licenses/LICENSE", "licenses/licenses/hdf5.txt"),
    "openslide-python": ("licenses/COPYING.LESSER",),
    "openslide-bin": (
        "licenses/COPYING.LESSER",
        "licenses/licenses/OpenSlide/COPYING.LESSER",
    ),
    "zarr": ("licenses/LICENSE.txt",),
    "numcodecs": ("licenses/LICENSE.txt", "licenses/c-blosc/LICENSE.txt"),
    "mcp": ("licenses/LICENSE",),
    "onnx": ("licenses/LICENSE", "licenses/NOTICE"),
    "onnxruntime": (),
    "pyyaml": ("licenses/LICENSE",),
    "roifile": ("licenses/LICENSE",),
}

FULL_DISTRIBUTION_NOTICES = {
    "cellpose": ("licenses/LICENSE",),
    "torch": ("licenses/LICENSE",),
    "torchvision": ("LICENSE",),
    "segment-anything": ("LICENSE",),
}

# Top-level packages from the optional extras. Keep Loci's adapters and
# compatibility code such as scipy._external.array_api_compat.torch.
CORE_EXCLUDED_MODULES = {
    "torch",
    "torchgen",
    "functorch",
    "torchvision",
    "cellpose",
    "segment_anything",
    "bioimage_cpp",
    "fastremap",
    "fill_voids",
    "sympy",
    "mpmath",
    "natsort",
    "tqdm",
}
CORE_EXCLUDED_DISTRIBUTIONS = {name.replace("_", "-") for name in CORE_EXCLUDED_MODULES}

REQUIRED_PACKAGE_NOTICES = {
    "onnxruntime/LICENSE",
    "onnxruntime/ThirdPartyNotices.txt",
}

REQUIRED_NATIVE_COMPONENTS = {
    "cv2": ("cv2",),
    "SimpleITK": ("_SimpleITK",),
    "openslide_bin": ("libopenslide",),
    "numcodecs": ("blosc", "zstd"),
    "onnx": ("onnx_cpp2py_export",),
    "onnxruntime": ("onnxruntime_pybind11_state",),
}

EXPECTED_MCP_TOOLS = {
    "catalog",
    "recipe_guide",
    "find_models",
    "analysis_context",
    "inspect_source",
    "validate_recipe",
    "preview_recipe",
    "submit_recipe",
    "job_status",
    "cancel_job",
    "result",
    "result_view",
    "export_result",
}

WINDOWS_CLEANUP_ATTEMPTS = 40
WINDOWS_CLEANUP_DELAY_SECONDS = 0.05


def _parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser()
    parser.add_argument("--bundle", required=True)
    parser.add_argument("--lock", required=True)
    parser.add_argument("--platform", choices=("darwin", "win32"), required=True)
    parser.add_argument("--arch", choices=("arm64", "x64"), required=True)
    parser.add_argument("--profile", choices=("full", "core"), default="full")
    return parser


def _canonical_name(value: str) -> str:
    return re.sub(r"[-_.]+", "-", value).lower()


def _locked_versions(lock_path: Path) -> dict[str, set[str]]:
    try:
        document = tomllib.loads(lock_path.read_text(encoding="utf-8"))
    except (OSError, UnicodeError, tomllib.TOMLDecodeError) as exc:
        raise BundleVerificationError(
            f"Engine lock is not readable TOML: {lock_path}"
        ) from exc
    result: dict[str, set[str]] = {}
    for item in document.get("package", []):
        if not isinstance(item, dict):
            continue
        name = item.get("name")
        version = item.get("version")
        if isinstance(name, str) and isinstance(version, str):
            result.setdefault(_canonical_name(name), set()).add(version)
    return result


def _distribution_metadata(internal: Path) -> dict[str, tuple[str, Path]]:
    result: dict[str, tuple[str, Path]] = {}
    for metadata_dir in sorted(internal.glob("*.dist-info")):
        metadata_file = metadata_dir / "METADATA"
        if not metadata_file.is_file():
            continue
        try:
            metadata = Parser().parsestr(metadata_file.read_text(encoding="utf-8"))
        except (OSError, UnicodeError) as exc:
            raise BundleVerificationError(
                f"Distribution metadata is unreadable: {metadata_file}"
            ) from exc
        name = metadata.get("Name")
        version = metadata.get("Version")
        if not name or not version:
            raise BundleVerificationError(
                f"Distribution metadata has no Name/Version: {metadata_file}"
            )
        canonical = _canonical_name(name)
        if canonical in result:
            raise BundleVerificationError(
                f"Frozen bundle contains duplicate metadata for {canonical}"
            )
        result[canonical] = (version, metadata_dir)
    return result


def _require_regular_nonempty(path: Path, message: str) -> None:
    if path.is_symlink() or not path.is_file() or path.stat().st_size <= 0:
        raise BundleVerificationError(f"{message}: {path}")


def _check_core_entry(name: str) -> None:
    for part in re.split(r"[/\\]", name.lower()):
        stem = part.split(".", 1)[0]
        metadata = part.endswith((".dist-info", ".egg-info")) and any(
            _canonical_name(part).startswith(package + "-")
            for package in CORE_EXCLUDED_DISTRIBUTIONS
        )
        native = re.fullmatch(r"(?:lib)?(?:torch|c10)(?:_.*)?", stem)
        if stem in CORE_EXCLUDED_MODULES or metadata or native:
            raise BundleVerificationError(
                f"Frozen core contains an optional runtime entry: {name}"
            )


def _frozen_modules(executable: Path) -> list[str]:
    # Use the builder's own archive reader. Filesystem checks alone cannot see
    # Python packages compiled into the executable's PYZ.
    try:
        from PyInstaller.archive.readers import pkg_archive_contents

        return pkg_archive_contents(executable, recursive=True)
    except Exception as exc:
        raise BundleVerificationError(
            "Could not inventory frozen Python modules with PyInstaller"
        ) from exc


def _verify_profile_contents(
    executable: Path, metadata: dict[str, tuple[str, Path]], *, profile: str
) -> None:
    forbidden = CORE_EXCLUDED_DISTRIBUTIONS.intersection(metadata)
    if profile == "core" and forbidden:
        raise BundleVerificationError(
            f"Frozen core contains optional distribution metadata: {sorted(forbidden)}"
        )

    def check_entry(name: str) -> None:
        # Loci does not use Pillow ImageMath. Check both the Python module
        # in the PYZ and the native extension (CVE-2026-137940).
        if re.search(
            r"(?:^|[./\\])(?:imagemath|_imagingmath)(?:[./\\]|$)", name, re.IGNORECASE
        ):
            raise BundleVerificationError(f"Frozen worker contains ImageMath: {name}")
        if profile == "core":
            _check_core_entry(name)

    for item in executable.parent.rglob("*"):
        check_entry(item.name)
        if item.is_symlink():
            check_entry(str(item.readlink()))
    stdlib = executable.parent / "_internal" / "base_library.zip"
    _require_regular_nonempty(stdlib, "Frozen Python library is missing")
    try:
        with zipfile.ZipFile(stdlib) as library:
            for name in library.namelist():
                check_entry(name)
    except zipfile.BadZipFile as exc:
        raise BundleVerificationError("Invalid frozen Python library") from exc
    modules = _frozen_modules(executable)
    if "loci_engine.worker" not in modules:
        raise BundleVerificationError("Incomplete frozen Python module inventory")
    for name in modules:
        check_entry(name)


def _verify_pe_x64(executable: Path) -> None:
    content = executable.read_bytes()
    if len(content) < 0x40 or content[:2] != b"MZ":
        raise BundleVerificationError("Windows worker is not a PE executable")
    pe_offset = struct.unpack_from("<I", content, 0x3C)[0]
    if pe_offset + 6 > len(content) or content[pe_offset : pe_offset + 4] != b"PE\0\0":
        raise BundleVerificationError("Windows worker has an invalid PE header")
    machine = struct.unpack_from("<H", content, pe_offset + 4)[0]
    if machine != 0x8664:
        raise BundleVerificationError(
            f"Windows worker machine is 0x{machine:04x}, expected AMD64 (0x8664)"
        )


def _verify_native_components(internal: Path) -> None:
    native_suffixes = {".dll", ".dylib", ".pyd", ".so"}
    for package, stems in REQUIRED_NATIVE_COMPONENTS.items():
        package_root = internal / package
        files = [
            item
            for item in package_root.rglob("*")
            if item.is_file()
            and (item.suffix.lower() in native_suffixes or ".so." in item.name.lower())
        ]
        lowered = [item.name.lower() for item in files]
        for stem in stems:
            if not any(stem.lower() in name for name in lowered):
                raise BundleVerificationError(
                    f"Frozen bundle is missing the {package} native component matching {stem}"
                )


def _create_mcp_fixture_policy(root: Path, *, disclose_metadata: bool = False) -> Path:
    """Create one disposable source, study and least-authority MCP policy."""
    import numpy as np
    import tifffile
    from loci_engine.agent_policy import write_policy
    from loci_engine.research_project import ResearchProject
    from loci_engine.workbench import Workbench

    source_path = root / "owned-source.tif"
    tifffile.imwrite(source_path, np.arange(64, dtype=np.uint16).reshape(8, 8))
    workbench = Workbench(ResearchProject.create(root / "owned-study", "Frozen MCP QA"))
    try:
        source = workbench.import_native(
            str(source_path), name="owned synthetic source"
        )
        policy_path = root / "agent-policy.json"
        write_policy(
            policy_path,
            workbench.project,
            {
                "sources": [
                    {
                        "id": source["id"],
                        "sha256": source["sha256"],
                        "crop": {"x": 0, "y": 0, "width": 8, "height": 8},
                        "t": [0],
                        "c": [0],
                        "z": [0],
                        "level": [0],
                        "measurement_channels": [0],
                    }
                ],
                "recipes": [],
                "operations": [],
                "model_packages": [],
                "runtimes": [],
                "export": None,
                "limits": {
                    "cpu_seconds": 60,
                    "memory_bytes": 512 * 1024**2,
                    "concurrency": 1,
                },
                "disclosures": ["agent_metadata"] if disclose_metadata else [],
            },
        )
        return policy_path
    finally:
        workbench.close()


def _validate_mcp_exchange(
    initialized: object,
    listed: object,
    catalog: object,
    capabilities: dict | None = None,
) -> dict[str, object]:
    protocol = getattr(initialized, "protocol_version", None)
    if not isinstance(protocol, str) or not protocol:
        raise BundleVerificationError(
            "Frozen MCP initialize returned no protocol version"
        )
    tools = getattr(listed, "tools", None)
    if not isinstance(tools, list):
        raise BundleVerificationError("Frozen MCP tools/list returned no tools array")
    names = {getattr(tool, "name", None) for tool in tools}
    if names != EXPECTED_MCP_TOOLS or len(tools) != len(EXPECTED_MCP_TOOLS):
        raise BundleVerificationError(
            "Frozen MCP tools/list did not return the exact research tool surface"
        )
    if getattr(catalog, "is_error", None) is True:
        raise BundleVerificationError("Frozen MCP catalog returned a tool error")
    content = getattr(catalog, "structured_content", None)
    if not isinstance(content, dict):
        raise BundleVerificationError(
            "Frozen MCP catalog returned no structured content"
        )
    catalog_tools = content.get("tools")
    catalog_names = (
        {item.get("name") for item in catalog_tools if isinstance(item, dict)}
        if isinstance(catalog_tools, list)
        else set()
    )
    if (
        content.get("schema") != "loci.agent-tools/v1"
        or content.get("transport") != "stdio"
        or content.get("dataset_contents_included") is not False
        or catalog_names != EXPECTED_MCP_TOOLS
        or len(catalog_tools) != len(EXPECTED_MCP_TOOLS)
    ):
        raise BundleVerificationError(
            "Frozen MCP catalog returned an invalid tool catalog"
        )
    if capabilities is None:
        if "local_capabilities" in content:
            raise BundleVerificationError(
                "Frozen MCP disclosed capabilities without a metadata grant"
            )
    elif content.get("local_capabilities") != capabilities:
        raise BundleVerificationError(
            "Frozen MCP capabilities differ from the worker and CLI"
        )
    return {"protocol": protocol, "tool_count": len(names), "catalog": "passed"}


def _validate_context_denial_diagnostics(stderr: str) -> None:
    # This exchange deliberately invokes one forbidden tool. The locked SDK logs
    # its sanitized ToolError; no other diagnostic content is permitted.
    expected = (
        "Tool 'analysis_context' failed: 'Error executing tool analysis_context: "
        "The operation, source scope, disclosure or resource limit "
        "is not authorized by the active policy.'"
    )
    if stderr.strip() not in {"", expected}:
        raise BundleVerificationError("Frozen MCP wrote unexpected diagnostics")


async def _exercise_frozen_mcp(
    executable: Path, policy_path: Path, capabilities: dict | None = None
) -> dict[str, object]:
    from mcp.client.session import ClientSession
    from mcp.client.stdio import StdioServerParameters, stdio_client

    parameters = StdioServerParameters(
        command=str(executable),
        args=["--cli", "mcp", "--policy", str(policy_path)],
    )
    with tempfile.TemporaryFile(mode="w+") as diagnostics:
        async with (
            stdio_client(parameters, errlog=diagnostics) as streams,
            ClientSession(*streams) as session,
        ):
            initialized = await asyncio.wait_for(session.initialize(), timeout=120)
            listed = await asyncio.wait_for(session.list_tools(), timeout=60)
            catalog = await asyncio.wait_for(session.call_tool("catalog"), timeout=60)
            guide = await asyncio.wait_for(
                session.call_tool("recipe_guide"), timeout=60
            )
            resources = await asyncio.wait_for(session.list_resources(), timeout=60)
            tool_index = await asyncio.wait_for(
                session.read_resource("loci://guides/tools"), timeout=60
            )
            model_index = await asyncio.wait_for(
                session.read_resource("loci://guides/models"), timeout=60
            )
            model_record = await asyncio.wait_for(
                session.read_resource("loci://guides/models/mindgrab"), timeout=60
            )
            guide_resource = await asyncio.wait_for(
                session.read_resource("loci://guides/recipes"), timeout=60
            )
            denied_context = await asyncio.wait_for(
                session.call_tool("analysis_context"), timeout=60
            )
        diagnostics.seek(0)
        stderr = diagnostics.read()
    _validate_context_denial_diagnostics(stderr)
    result = _validate_mcp_exchange(initialized, listed, catalog, capabilities)
    guidance = getattr(guide, "structured_content", None)
    if (
        getattr(guide, "is_error", None) is True
        or not isinstance(guidance, dict)
        or guidance.get("schema") != "loci.recipe-guide/v1"
        or not isinstance(guidance.get("request_schema"), dict)
        or not guidance.get("examples")
    ):
        raise BundleVerificationError("Frozen MCP recipe guide is missing or invalid")
    if {str(item.uri) for item in resources.resources} != {
        "loci://guides/recipes",
        "loci://guides/models",
        "loci://guides/tools",
        "loci://context",
    }:
        raise BundleVerificationError("Frozen MCP returned unexpected resource handles")
    tasks = json.loads(tool_index.contents[0].text)
    if tasks["schema"] != "loci.workbench-guide/v1" or not any(
        t["tab"] == "Analyze" and "cellpose-sam-v2" in t["models"]
        for t in tasks["tools"]
    ):
        raise BundleVerificationError(
            "Frozen MCP task guide is missing its segmentation route"
        )
    profiles = json.loads(model_index.contents[0].text)["models"]
    model = json.loads(model_record.contents[0].text)["model"]
    if model["id"] != "mindgrab" or not any(p["id"] == model["id"] for p in profiles):
        raise BundleVerificationError(
            "Frozen MCP Model Zoo guide is missing its MRI profile"
        )
    contents = guide_resource.contents
    if len(contents) != 1 or json.loads(contents[0].text) != guidance:
        raise BundleVerificationError("Frozen MCP guide tool and resource disagree")
    if getattr(denied_context, "is_error", None) is not True:
        raise BundleVerificationError("Frozen MCP exposed context without its grant")
    return {
        **result,
        "recipe_guide_resource": "passed",
        "workbench_guide_resource": "passed",
        "model_guide_resource": "passed",
        "ungranted_context": "denied",
    }


def _remove_owned_mcp_fixture(root: Path, *, attempts: int, delay: float) -> None:
    """Remove the owned fixture after Windows releases the stopped server's handles."""
    for attempt in range(attempts):
        try:
            shutil.rmtree(root)
            return
        except PermissionError as exc:
            if attempt + 1 == attempts:
                raise BundleVerificationError(
                    "Frozen MCP process did not release its fixture files after shutdown"
                ) from exc
            time.sleep(delay)


def _verify_frozen_mcp(executable: Path, capabilities: dict) -> dict[str, object]:
    root = Path(tempfile.mkdtemp(prefix="loci-frozen-mcp-qa-"))
    attempts = WINDOWS_CLEANUP_ATTEMPTS if sys.platform == "win32" else 1
    try:
        policy_path = _create_mcp_fixture_policy(root)
        metadata_root = root / "metadata-only"
        metadata_root.mkdir()
        metadata_policy = _create_mcp_fixture_policy(
            metadata_root, disclose_metadata=True
        )
        try:
            result = asyncio.run(_exercise_frozen_mcp(executable, policy_path))
            asyncio.run(_exercise_frozen_mcp(executable, metadata_policy, capabilities))
            return {**result, "capabilities": "matched-with-grant-only"}
        except BundleVerificationError:
            raise
        except Exception as exc:
            raise BundleVerificationError(
                "Frozen MCP initialize, tools/list or catalog exchange failed"
            ) from exc
    finally:
        _remove_owned_mcp_fixture(
            root, attempts=attempts, delay=WINDOWS_CLEANUP_DELAY_SECONDS
        )


def _verify_sam_source(internal: Path) -> None:
    root = internal / "segment_anything"
    if root.is_symlink() or not root.is_dir():
        raise BundleVerificationError("Frozen Segment Anything source is missing")
    digest = hashlib.sha256()
    for path in sorted(root.rglob("*.py")):
        _require_regular_nonempty(path, "Frozen Segment Anything module is missing")
        digest.update(
            path.relative_to(root).as_posix().encode()
            + b"\0"
            + path.read_bytes()
            + b"\0"
        )
    if (
        digest.hexdigest()
        != "dd5cd74cf67e207661012b61b3989fb8c585cca494b1da29f08e1629087fdb40"
    ):
        raise BundleVerificationError(
            "Frozen Segment Anything source differs from the locked wheel"
        )


def _verify_runtime_locks(internal: Path, *, windows: bool = False) -> None:
    common = (
        (
            "puma-conversion-receipt.json",
            150_198,
            "9383634f6840b382e343a9bdc8b73fa92e606ce05e251508ddb904aebe31c486",
        ),
        (
            "spotiflow-macos-arm64.txt",
            23509,
            "b0cbac12546505595c99eb15ce38e002a8c880c4c3cef989a9849054e984594c",
        ),
        (
            "stardist-macos-arm64.txt",
            14575,
            "3976f20340ade24622b56cd76cd397c6e6a3bd8591bb5c29cf358ded8ed7e277",
        ),
        (
            "plantseg-macos-arm64.txt",
            12060,
            "e3384e326009dd139a906c803542253cb49af9e26b17742294351fd39a549202",
        ),
        (
            "plantseg_decoder_worker.py",
            4915,
            "962c1f0a96dfcb402b76f020df8d4815d9c67551b909a18854f73f7060f6a352",
        ),
    )
    windows_locks = (
        (
            "plantseg-windows-x64.txt",
            12145,
            "e5382ea5707d36863440ff333dff6bc70aac1bc58669fac80417a48e0d98b62c",
        ),
        (
            "spotiflow-windows-x64.txt",
            23478,
            "0cf59fcc9ff7faaacdaeba7a42c03ed71107f18e5bb21fed8a66d452294d9681",
        ),
        (
            "stardist-windows-x64.txt",
            14885,
            "eabc3b3fd08da01c7bb45cc74f11cc7f5a20f3a93f170fb2ff0f336cad025845",
        ),
    )
    for filename, size, digest in common + (windows_locks if windows else ()):
        resource = internal / "loci_engine" / filename
        _require_regular_nonempty(resource, f"Frozen {filename} is missing")
        if (
            resource.stat().st_size != size
            or hashlib.sha256(resource.read_bytes()).hexdigest() != digest
        ):
            raise BundleVerificationError(f"Frozen {filename} identity differs")


def _frozen_json(executable: Path, *args: str, request: dict | None = None) -> dict:
    completed = subprocess.run(
        [str(executable), *args],
        input=json.dumps(request) + "\n" if request else None,
        capture_output=True,
        text=True,
        timeout=60,
        check=False,
    )
    if completed.returncode or completed.stderr:
        raise BundleVerificationError("Frozen worker module discovery failed")
    try:
        document = json.loads(completed.stdout)
    except json.JSONDecodeError as exc:
        raise BundleVerificationError("Invalid worker discovery response") from exc
    if not isinstance(document, dict):
        raise BundleVerificationError("Expected a worker discovery object")
    return document


def _verify_compute_catalog(executable: Path) -> str:
    """Check first-use settings and a real offer, without SSH or a download."""
    selection = {"profile": "core", "python": "3.12", "glibc": "2.34"}
    with tempfile.TemporaryDirectory(prefix="loci-compute-") as root:
        directory = Path(root).resolve() / "compute-targets-v1.loci-study"
        reply = _frozen_json(
            executable,
            request={
                "id": "offer",
                "method": "research_compute_targets",
                "params": {
                    "directory": str(directory),
                    "operation": "worker_offer",
                    "request": selection,
                    "project": None,
                },
            },
        )
        offer = reply.get("result")
        if (
            set(reply) != {"id", "result"}
            or reply["id"] != "offer"
            or not isinstance(offer, dict)
            or offer.get("available") is not True
            or any(offer.get(key) != value for key, value in selection.items())
            or not re.fullmatch("[0-9a-f]{64}", str(offer.get("manifest_sha256")))
            or offer.get("cached_bytes") != 0
            or type(offer.get("total_bytes")) is not int
            or offer["total_bytes"] <= 0
            or not (directory / "study.sqlite3").is_file()
            or any(directory.glob("local-bundle-*"))
        ):
            raise BundleVerificationError("Frozen compute catalog preflight failed")
        return offer["manifest_sha256"]


def _verify_cli_doctor(executable: Path, profile: str) -> str:
    document = _frozen_json(executable, "--loci", "--json", "doctor")
    expected = "discoverable" if profile == "full" else "not-found"
    if (
        document.get("schema") != "loci.cli-doctor/v1"
        or document.get("runtime") != "packaged"
        or not isinstance(document.get("checks"), list)
        or [
            item.get("status")
            for item in document["checks"]
            if isinstance(item, dict) and item.get("name") == "cellpose"
        ]
        != [expected]
    ):
        raise BundleVerificationError(
            f"Frozen loci doctor disagrees with the {profile} Cellpose inventory"
        )
    return expected


def _verify_capabilities(executable: Path, profile: str, platform_name: str) -> dict:
    inventory = _frozen_json(executable, "--loci", "--json", "capabilities")
    worker = _frozen_json(
        executable,
        request={"id": "inventory", "method": "capability_inventory", "params": {}},
    )
    items = inventory.get("capabilities")
    if (
        worker != {"id": "inventory", "result": inventory}
        or inventory.get("schema") != "loci.capability-inventory/v1"
        or inventory.get("target") != "local"
        or inventory.get("variant") != profile
        or inventory.get("workspace_enabled", False) is not None
        or inventory.get("agent_granted", False) is not None
        or not isinstance(items, list)
    ):
        raise BundleVerificationError(
            f"Frozen CLI and worker must both report the {profile} inventory"
        )
    expected = {
        "core": "unchecked",
        "cell-analysis": "unchecked",
        "pathology-large-2d": "unchecked",
        "scientific-volumes": "unchecked",
        "remote-compute": "target-required",
        "onnx": "model-required",
        "local-torch": "model-required" if profile == "full" else "unavailable",
        "livecell": "model-required"
        if profile == "full" and platform_name in {"darwin", "win32"}
        else "unavailable",
    }
    if (
        len(items) != len(expected)
        or {item["id"] for item in items} != expected.keys()
        or any(
            item["execution"] != expected[item["id"]]
            or item["installed"] is not (item["execution"] != "unavailable")
            for item in items
        )
    ):
        raise BundleVerificationError("Unexpected installed or usable capabilities")
    # The agent metadata grant permits only this reduced module summary.
    return {
        "scope": "module-discovery",
        "grants_authority": False,
        "items": [
            {key: item[key] for key in ("id", "installed", "execution")}
            for item in items
        ],
    }


def verify_bundle(
    bundle: Path, lock_path: Path, platform_name: str, arch: str, profile: str = "full"
) -> dict[str, object]:
    if profile not in ("full", "core"):
        raise BundleVerificationError("Unknown frozen worker profile")
    if bundle.is_symlink() or not bundle.is_dir():
        raise BundleVerificationError(
            f"Frozen bundle is not a plain directory: {bundle}"
        )
    executable_name = "loci-engine.exe" if platform_name == "win32" else "loci-engine"
    executable = bundle / executable_name
    _require_regular_nonempty(executable, "Frozen worker executable is missing")
    if platform_name == "win32":
        if arch != "x64":
            raise BundleVerificationError(
                "The supported Windows frozen worker architecture is x64"
            )
        _verify_pe_x64(executable)

    internal = bundle / "_internal"
    if internal.is_symlink() or not internal.is_dir():
        raise BundleVerificationError(
            f"Frozen worker has no _internal directory: {internal}"
        )
    _verify_runtime_locks(internal, windows=platform_name == "win32")
    locked = _locked_versions(lock_path)
    metadata = _distribution_metadata(internal)
    verified_versions: dict[str, str] = {}
    notices = dict(REQUIRED_DISTRIBUTION_NOTICES)
    _verify_profile_contents(executable, metadata, profile=profile)
    if profile == "full":
        _verify_sam_source(internal)
        notices.update(FULL_DISTRIBUTION_NOTICES)
        if platform_name in {"darwin", "win32"}:
            notices["bioimage-cpp"] = ("licenses/LICENSE",)
            extension = "_core*.pyd" if platform_name == "win32" else "_core*.so"
            if not any((internal / "bioimage_cpp").glob(extension)):
                raise BundleVerificationError(
                    "Frozen worker is missing the LIVECell watershed decoder"
                )
        if platform_name == "win32":
            notices["torch"] += ("licenses/third_party/index.json",)
    for name, notice_paths in notices.items():
        if name not in metadata:
            raise BundleVerificationError(
                f"Frozen bundle is missing {name} distribution metadata"
            )
        version, metadata_dir = metadata[name]
        if version not in locked.get(name, set()):
            raise BundleVerificationError(
                f"Frozen {name} {version} is not represented by engine/uv.lock"
            )
        if name == "roifile" and version != "2026.2.10":
            raise BundleVerificationError("Frozen roifile must be exactly 2026.2.10")
        for relative in notice_paths:
            _require_regular_nonempty(
                metadata_dir / Path(relative), f"Frozen {name} notice is missing"
            )
        verified_versions[name] = version
    for relative in REQUIRED_PACKAGE_NOTICES:
        _require_regular_nonempty(
            internal / Path(relative), "Frozen package notice is missing"
        )
    _verify_native_components(internal)

    completed = subprocess.run(
        [str(executable), "--cli", "discover"],
        capture_output=True,
        text=True,
        timeout=60,
        check=False,
    )
    if completed.returncode != 0:
        raise BundleVerificationError(
            f"Frozen CLI discover exited {completed.returncode}: {completed.stderr.strip()}"
        )
    try:
        response = json.loads(completed.stdout)
    except json.JSONDecodeError as exc:
        raise BundleVerificationError(
            "Frozen CLI discover did not return one JSON document"
        ) from exc
    if not isinstance(response, dict):
        raise BundleVerificationError(
            "Frozen CLI discover returned a non-object response"
        )
    operations = response.get("operations")
    if (
        response.get("schema") != "loci.operations/v1"
        or not isinstance(operations, dict)
        or not operations
    ):
        raise BundleVerificationError(
            "Frozen CLI discover returned an invalid operation catalog"
        )
    friendly = subprocess.run(
        [str(executable), "--loci", "--json", "discover"],
        capture_output=True,
        text=True,
        timeout=60,
        check=False,
    )
    if (
        friendly.returncode
        or friendly.stderr
        or json.loads(friendly.stdout) != response
    ):
        raise BundleVerificationError(
            "Frozen loci CLI differs from the research operation catalog"
        )
    doctor = _verify_cli_doctor(executable, profile)
    capabilities = _verify_capabilities(executable, profile, platform_name)
    catalog_sha256 = _verify_compute_catalog(executable)
    mcp = _verify_frozen_mcp(executable, capabilities)
    return {
        "status": "passed",
        "profile": profile,
        "platform": platform_name,
        "arch": arch,
        "cli": "discover",
        "loci_cli": "passed",
        "doctor_cellpose": doctor,
        "capabilities": capabilities,
        "compute_manifest_sha256": catalog_sha256,
        "operation_count": len(operations),
        "mcp": mcp,
        "distributions": verified_versions,
    }


def main() -> int:
    arguments = _parser().parse_args()
    result = verify_bundle(
        Path(arguments.bundle).absolute(),
        Path(arguments.lock).resolve(),
        arguments.platform,
        arguments.arch,
        arguments.profile,
    )
    print(json.dumps(result, sort_keys=True))
    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except (BundleVerificationError, OSError, subprocess.SubprocessError) as exc:
        print(f"Frozen bundle verification failed: {exc}", file=sys.stderr)
        raise SystemExit(1) from exc
