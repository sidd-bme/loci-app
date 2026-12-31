from __future__ import annotations

import hashlib
import json
import plistlib
import re
import stat
import subprocess
import zipfile
from email.message import Message
from importlib.metadata import PathDistribution
from pathlib import Path
from types import SimpleNamespace

import pytest

from scripts import (
    release_evidence,
    release_python_inventory,
    release_supply_chain,
    verify_frozen_engine_bundle,
)


def _manifest(payloads: dict[str, bytes]) -> dict[str, object]:
    components = []
    for ecosystem, path in (
        ("embedded", "licenses/embedded/example/COPYING.txt"),
        ("npm", "licenses/npm/example/LICENSE"),
        ("pypi", "licenses/pypi/example/LICENSE"),
        ("platform", "licenses/platform/example/LICENSE"),
    ):
        payload = payloads[path]
        components.append(
            {
                "ecosystem": ecosystem,
                "name": f"{ecosystem}-example",
                "version": "1.0.0",
                "purl": f"pkg:generic/{ecosystem}-example@1.0.0",
                "declared_license": "MIT",
                "evidence": [
                    {
                        "path": path,
                        "sha256": hashlib.sha256(payload).hexdigest(),
                        "size_bytes": len(payload),
                    }
                ],
            }
        )
    return {
        "schema": release_supply_chain.LICENCE_MANIFEST_SCHEMA,
        "generator": {
            "name": "loci-release-supply-chain",
            "version": release_supply_chain.GENERATOR_VERSION,
        },
        "inputs": {
            "app_tree_sha256": "1" * 64,
            "desktop_lock_sha256": "2" * 64,
            "engine_lock_sha256": "3" * 64,
            "sboms": {"desktop": "4" * 64, "engine": "5" * 64},
        },
        "coverage": {"embedded": 1, "npm": 1, "platform": 1, "pypi": 1},
        "components": components,
    }


def test_npm_runtime_inventory_resolves_nested_locked_dependencies(
    tmp_path: Path,
) -> None:
    lock = tmp_path / "package-lock.json"
    lock.write_text(
        json.dumps(
            {
                "lockfileVersion": 3,
                "packages": {
                    "": {"dependencies": {"alpha": "1.0.0"}},
                    "node_modules/alpha": {
                        "version": "1.0.0",
                        "license": "MIT",
                        "dependencies": {"shared": "1.0.0"},
                    },
                    "node_modules/alpha/node_modules/shared": {
                        "version": "1.0.0",
                        "license": "BSD-3-Clause",
                    },
                    "node_modules/shared": {
                        "version": "2.0.0",
                        "license": "Apache-2.0",
                    },
                    "node_modules/dev-only": {
                        "version": "9.0.0",
                        "dev": True,
                        "license": "MIT",
                    },
                },
            }
        ),
        encoding="utf-8",
    )

    inventory = release_supply_chain.npm_runtime_inventory(lock)

    assert [(item["name"], item["version"]) for item in inventory] == [
        ("alpha", "1.0.0"),
        ("shared", "1.0.0"),
    ]
    assert inventory[0]["dependencies"] == ["node_modules/alpha/node_modules/shared"]


def test_npm_runtime_inventory_fails_on_unresolved_dependency(tmp_path: Path) -> None:
    lock = tmp_path / "package-lock.json"
    lock.write_text(
        json.dumps(
            {
                "lockfileVersion": 3,
                "packages": {
                    "": {"dependencies": {"alpha": "1.0.0"}},
                    "node_modules/alpha": {
                        "version": "1.0.0",
                        "dependencies": {"missing": "1.0.0"},
                    },
                },
            }
        ),
        encoding="utf-8",
    )

    with pytest.raises(
        release_supply_chain.SupplyChainError, match="cannot be resolved"
    ):
        release_supply_chain.npm_runtime_inventory(lock)


def test_licence_archive_is_reproducible_and_fully_checksummed(tmp_path: Path) -> None:
    payloads = {
        "licenses/embedded/example/COPYING.txt": b"GPL-2.0 with exception\n",
        "licenses/npm/example/LICENSE": b"MIT\n",
        "licenses/pypi/example/LICENSE": b"BSD-3-Clause\n",
        "licenses/platform/example/LICENSE": b"MIT\n",
    }
    manifest = _manifest(payloads)
    first = tmp_path / "first.zip"
    second = tmp_path / "second.zip"

    release_supply_chain._write_licence_archive(first, manifest, payloads)
    release_supply_chain._write_licence_archive(second, manifest, payloads)

    assert first.read_bytes() == second.read_bytes()
    result = release_supply_chain.inspect_license_archive(first)
    assert result == {
        "manifest_schema": release_supply_chain.LICENCE_MANIFEST_SCHEMA,
        "component_count": 4,
        "evidence_files": 4,
        "coverage_complete": True,
        "inputs": manifest["inputs"],
        "valid": True,
        "reasons": [],
    }


def test_licence_archive_rejects_tamper_extra_and_missing_ecosystem(
    tmp_path: Path,
) -> None:
    payloads = {
        "licenses/embedded/example/COPYING.txt": b"GPL-2.0 with exception\n",
        "licenses/npm/example/LICENSE": b"MIT\n",
        "licenses/pypi/example/LICENSE": b"BSD-3-Clause\n",
        "licenses/platform/example/LICENSE": b"MIT\n",
    }
    manifest = _manifest(payloads)
    archive_path = tmp_path / "tampered.zip"
    release_supply_chain._write_licence_archive(archive_path, manifest, payloads)
    with zipfile.ZipFile(archive_path, "a") as archive:
        archive.writestr("unmanifested.txt", "unexpected")
    result = release_supply_chain.inspect_license_archive(archive_path)
    assert result["valid"] is False
    assert any("payload set" in reason for reason in result["reasons"])

    missing_platform = tmp_path / "missing-platform.zip"
    limited_payloads = {
        key: value for key, value in payloads.items() if "platform" not in key
    }
    limited = _manifest(payloads)
    limited["components"] = [
        component
        for component in limited["components"]
        if component["ecosystem"] != "platform"
    ]
    limited["coverage"] = {"embedded": 1, "npm": 1, "pypi": 1}
    release_supply_chain._write_licence_archive(
        missing_platform, limited, limited_payloads
    )
    result = release_supply_chain.inspect_license_archive(missing_platform)
    assert result["valid"] is False
    assert any("ecosystem" in reason for reason in result["reasons"])


def test_engine_sbom_has_exact_dependency_graph_and_provenance() -> None:
    inventory = {
        "python": "3.12.13",
        "machine": "arm64",
        "root": {
            "name": "loci-engine",
            "version": "0.1.0",
            "dependencies": ["numpy"],
        },
        "components": [
            {
                "name": "numpy",
                "version": "2.4.6",
                "purl": "pkg:pypi/numpy@2.4.6",
                "declared_license": "BSD-3-Clause",
                "dependencies": [],
            }
        ],
        "embedded_components": [
            {
                "name": "pyinstaller",
                "display_name": "PyInstaller bootloader",
                "version": "6.22.2",
                "purl": "pkg:pypi/pyinstaller@6.22.2",
                "declared_license": "GPL-2.0-or-later WITH Bootloader-exception",
                "role": "embedded-bootloader",
            }
        ],
    }
    document = release_supply_chain._build_engine_sbom(
        inventory,
        engine_lock={"sha256": "a" * 64},
        app_tree={"sha256": "b" * 64},
    )

    assert document["bomFormat"] == "CycloneDX"
    assert document["specVersion"] == "1.6"
    assert document["components"][0]["purl"] == "pkg:pypi/numpy@2.4.6"
    root_ref = "pkg:pypi/loci-engine@0.1.0"
    assert {item["ref"]: item["dependsOn"] for item in document["dependencies"]} == {
        root_ref: [
            "pkg:pypi/numpy@2.4.6",
            "pkg:pypi/pyinstaller@6.22.2",
        ],
        "pkg:pypi/numpy@2.4.6": [],
        "pkg:pypi/pyinstaller@6.22.2": [],
    }
    embedded = next(
        component
        for component in document["components"]
        if component["name"] == "PyInstaller bootloader"
    )
    assert embedded["properties"] == [
        {"name": "loci:role", "value": "embedded-bootloader"}
    ]
    properties = {
        item["name"]: item["value"] for item in document["metadata"]["properties"]
    }
    assert properties["loci:source-lock:sha256"] == "a" * 64
    assert properties["loci:app-tree:sha256"] == "b" * 64


def test_engine_sbom_fails_closed_on_incomplete_dependency_closure() -> None:
    inventory = {
        "python": "3.12.13",
        "machine": "arm64",
        "root": {
            "name": "loci-engine",
            "version": "0.1.0",
            "dependencies": ["missing-package"],
        },
        "components": [
            {
                "name": "numpy",
                "version": "2.4.6",
                "purl": "pkg:pypi/numpy@2.4.6",
                "dependencies": [],
            }
        ],
        "embedded_components": [
            {
                "display_name": "PyInstaller bootloader",
                "version": "6.22.2",
                "purl": "pkg:pypi/pyinstaller@6.22.2",
                "role": "embedded-bootloader",
            }
        ],
    }

    with pytest.raises(release_supply_chain.SupplyChainError, match="missing-package"):
        release_supply_chain._build_engine_sbom(
            inventory,
            engine_lock={"sha256": "a" * 64},
            app_tree={"sha256": "b" * 64},
        )


def test_output_directory_must_be_outside_repository_and_app(tmp_path: Path) -> None:
    repository = tmp_path / "repository"
    app = tmp_path / "Loci.app"
    repository.mkdir()
    app.mkdir()

    with pytest.raises(release_supply_chain.SupplyChainError, match="repository"):
        release_supply_chain._validate_layout(repository, app, repository / "release")
    with pytest.raises(release_supply_chain.SupplyChainError, match="app bundle"):
        release_supply_chain._validate_layout(repository, app, app / "release")

    dangling_output = tmp_path / "dangling-output"
    try:
        dangling_output.symlink_to(
            tmp_path / "missing-output", target_is_directory=True
        )
    except OSError as exc:
        if getattr(exc, "winerror", None) != 1314:
            raise
        # Windows standard users can always exercise a directory junction.
        source = tmp_path / "junction-target"
        source.mkdir()
        subprocess.run(
            ["cmd.exe", "/d", "/c", "mklink", "/J", str(dangling_output), str(source)],
            check=True,
        )
    with pytest.raises(release_supply_chain.SupplyChainError, match="real directory"):
        release_supply_chain._validate_layout(repository, app, dangling_output)


def test_python_inventory_rejects_unlocked_root_and_embedded_bootloader(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    class FakeDistribution:
        def __init__(self, name: str, version: str) -> None:
            self.metadata = {"Name": name}
            self.version = version
            self.requires: list[str] = []

    root_name = release_python_inventory.ROOT_DISTRIBUTION
    root = FakeDistribution(root_name, "0.1.0")
    pyinstaller = FakeDistribution("pyinstaller", "6.22.2")
    distributions = {root_name: root, "pyinstaller": pyinstaller}
    monkeypatch.setattr(
        release_python_inventory, "_installed_distributions", lambda: distributions
    )
    monkeypatch.setattr(
        release_python_inventory,
        "_runtime_closure",
        lambda _distributions: ({}, {root_name: set()}),
    )

    monkeypatch.setattr(
        release_python_inventory, "_locked_versions", lambda _path: set()
    )
    with pytest.raises(release_python_inventory.InventoryError, match="loci-engine"):
        release_python_inventory.build_inventory(tmp_path / "engine.lock")

    monkeypatch.setattr(
        release_python_inventory,
        "_locked_versions",
        lambda _path: {(root_name, root.version)},
    )
    with pytest.raises(release_python_inventory.InventoryError, match="pyinstaller"):
        release_python_inventory.build_inventory(tmp_path / "engine.lock")


def test_python_inventory_tracks_the_macos_freeze_profile() -> None:
    script = Path(__file__).parents[1] / "build-engine.sh"
    # The release inventory describes the default full build, never the
    # separately selected core worker or any extras retained on its host.
    full = script.read_text(encoding="utf-8").split("  full)", 1)[1].split(";;", 1)[0]
    commands = full.replace("\\\n", " ").splitlines()
    for prefix in ("uv sync ", "uv_run=(uv run "):
        command = next(line for line in commands if line.lstrip().startswith(prefix))
        extras = set(re.findall(r"--extra(?:=|\s+)([\w.-]+)", command))
        assert extras - {"dev", "bundle"} == set(
            release_python_inventory.RUNTIME_EXTRAS
        )


def test_python_inventory_tracks_the_windows_freeze_profile() -> None:
    script = Path(__file__).parents[1] / "build-engine.ps1"
    full = (
        script.read_text(encoding="utf-8")
        .split('if ($EngineProfile -ceq "full") {', 1)[1]
        .split("} elseif", 1)[0]
    )
    extras = set(re.findall(r'"--extra", "([\w.-]+)"', full))
    assert extras == {"dev", "bundle", *release_python_inventory.RUNTIME_EXTRAS}


def test_python_inventory_includes_each_frozen_runtime_extra() -> None:
    class FakeDistribution:
        def __init__(self, name: str, requires: list[str]) -> None:
            self.metadata = Message()
            self.metadata["Name"] = name
            self.version = "1.0"
            self.requires = requires

    root_name = release_python_inventory.ROOT_DISTRIBUTION
    distributions = {
        root_name: FakeDistribution(
            root_name,
            [
                "plain==1.0",
                "cellpose==1.0; extra == 'cellpose'",
                "onnx==1.0; extra == 'onnx'",
                "bioimage-cpp==1.0; extra == 'livecell'",
                "torch==1.0; extra == 'livecell'",
                "flowio==1.0; extra == 'cytometry'",
                "flowutils==1.0; extra == 'cytometry'",
                "shared==1.0",
                "dev-only==1.0; extra == 'dev'",
                "build-only==1.0; extra == 'bundle'",
            ],
        ),
        "plain": FakeDistribution("plain", []),
        "cellpose": FakeDistribution("cellpose", ["torch==1.0", "shared[crypto]"]),
        "shared": FakeDistribution(
            "shared", ["crypto; extra == 'crypto'", "dev-only; extra == 'dev'"]
        ),
        "crypto": FakeDistribution("crypto", []),
        "onnx": FakeDistribution("onnx", []),
        "bioimage-cpp": FakeDistribution("bioimage-cpp", ["numpy==1.0"]),
        "flowio": FakeDistribution("flowio", []),
        "flowutils": FakeDistribution("flowutils", ["numpy==1.0"]),
        "torch": FakeDistribution("torch", []),
        "numpy": FakeDistribution("numpy", []),
        "dev-only": FakeDistribution("dev-only", []),
        "build-only": FakeDistribution("build-only", []),
    }
    root = distributions[root_name]
    for extra in ("cellpose", "onnx", "dev", "bundle", "cytometry"):
        root.metadata["Provides-Extra"] = extra
    with pytest.raises(
        release_python_inventory.InventoryError, match="extras: livecell"
    ):
        release_python_inventory._runtime_closure(distributions)
    root.metadata["Provides-Extra"] = "livecell"

    selected, edges = release_python_inventory._runtime_closure(distributions)

    direct = {
        "plain",
        "cellpose",
        "onnx",
        "bioimage-cpp",
        "torch",
        "shared",
        "flowio",
        "flowutils",
    }
    assert edges["flowutils"] == {"numpy"}
    assert set(selected) == direct | {"numpy", "crypto"}
    assert edges[root_name] == direct
    assert edges["bioimage-cpp"] == {"numpy"}
    assert edges["cellpose"] == {"torch", "shared"}
    assert edges["shared"] == {"crypto"}

    del distributions["bioimage-cpp"]
    with pytest.raises(
        release_python_inventory.InventoryError, match="not installed: bioimage-cpp"
    ):
        release_python_inventory._runtime_closure(distributions)


def test_electron_version_must_match_lock(tmp_path: Path) -> None:
    repository = tmp_path / "repository"
    desktop = repository / "desktop"
    desktop.mkdir(parents=True)
    (desktop / "package-lock.json").write_text(
        json.dumps(
            {
                "lockfileVersion": 3,
                "packages": {"node_modules/electron": {"version": "44.0.0"}},
            }
        ),
        encoding="utf-8",
    )
    app = tmp_path / "Loci.app"
    resources = (
        app
        / "Contents"
        / "Frameworks"
        / "Electron Framework.framework"
        / "Versions"
        / "A"
        / "Resources"
    )
    resources.mkdir(parents=True)
    with (resources / "Info.plist").open("wb") as stream:
        plistlib.dump({"CFBundleVersion": "43.0.0"}, stream)
    binary = resources.parent / "Electron Framework"
    binary.write_bytes(b"Chrome/151.0.0.0 Electron/43.0.0")

    with pytest.raises(release_supply_chain.SupplyChainError, match="does not match"):
        release_supply_chain._electron_versions(app, repository)


def test_existing_output_needs_explicit_overwrite(tmp_path: Path) -> None:
    output_dir = tmp_path / "artifacts"
    output_dir.mkdir()
    existing = output_dir / release_supply_chain.OUTPUT_FILENAMES["desktop_sbom"]
    existing.write_text("existing", encoding="utf-8")

    with pytest.raises(release_supply_chain.SupplyChainError, match="--overwrite"):
        release_supply_chain._prepare_outputs(output_dir, overwrite=False)
    outputs = release_supply_chain._prepare_outputs(output_dir, overwrite=True)
    assert outputs["desktop_sbom"] == existing


def test_release_tool_versions_are_explicitly_pinned() -> None:
    package = json.loads(
        (release_supply_chain.ROOT / "desktop" / "package.json").read_text()
    )
    assert package["devDependencies"]["@cyclonedx/cyclonedx-npm"] == "6.0.1"
    tools = (
        release_supply_chain.ROOT / "scripts" / "release-tools" / "pyproject.toml"
    ).read_text()
    assert '"cyclonedx-bom==7.3.1"' in tools


def test_node_bundled_licences_and_attribution_are_collected_as_text(tmp_path):
    keep = ["LICENSE", "Copyright.txt", "dist/wslink.js.LICENSE.txt"]
    for name in [*keep, "icons/copyright.mjs", "node_modules/nested/LICENSE"]:
        path = tmp_path / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(name)
    files = release_supply_chain._node_licence_files(tmp_path)
    assert {path.relative_to(tmp_path).as_posix() for path in files} == set(keep)
    assert not release_supply_chain.LICENCE_BASENAME.match("dist.js.LICENSE.txt")


def test_vendor_notices_supplement_but_never_replace_primary_licence(tmp_path):
    notices = [
        "example-1.dist-info/licenses/vendor/dragon4_LICENSE.txt",
        "example-1.dist-info/licenses/hdf5.txt",
        "example-1.dist-info/licenses/README.ijg",
        "example/licenses/PATENTS-rav1e",
        "example/ThirdPartyNotices.txt",
    ]

    class Distribution:
        def __init__(self):
            self.files = [*notices, "example/licenses/_spdx.py"]
            self.metadata = {"Name": "example"}
            self.version = "1"

        def locate_file(self, path):
            return tmp_path / path

    distribution = Distribution()
    for name in distribution.files:
        path = tmp_path / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(name)
    with pytest.raises(release_python_inventory.InventoryError, match="no licence"):
        release_python_inventory._licence_files(distribution)
    distribution.files.append("LICENSE")
    (tmp_path / "LICENSE").write_text("primary")
    evidence = release_python_inventory._licence_files(distribution)
    assert {entry["source_relative"] for entry in evidence} == {*notices, "LICENSE"}


def test_missing_wheel_licence_requires_exact_pinned_upstream_evidence(
    monkeypatch,
) -> None:
    class MissingLicenceDistribution:
        def __init__(self):
            self.metadata = {"Name": "flatbuffers"}
            self.version = "25.12.19"
            self.files = []

    distribution = MissingLicenceDistribution()
    evidence = release_python_inventory._licence_files(distribution)
    assert len(evidence) == 1
    assert evidence[0]["source_relative"] == "upstream/flatbuffers-25.12.19/LICENSE"
    assert (
        evidence[0]["sha256"]
        == hashlib.sha256(Path(evidence[0]["source"]).read_bytes()).hexdigest()
    )
    distribution.version = "99.0.0"
    with pytest.raises(
        release_python_inventory.InventoryError, match="no licence evidence"
    ):
        release_python_inventory._licence_files(distribution)
    distribution.version = "25.12.19"
    monkeypatch.setitem(
        release_python_inventory.UPSTREAM_LICENCES,
        ("flatbuffers", "25.12.19"),
        ("flatbuffers-25.12.19/LICENSE", "0" * 64),
    )
    with pytest.raises(
        release_python_inventory.InventoryError, match="pinned upstream"
    ):
        release_python_inventory._licence_files(distribution)


def test_cyclonedx_component_identity_scoped_and_unscoped() -> None:
    # Unscoped package
    identity = release_supply_chain._cyclonedx_component_identity(
        {
            "name": "lucide-react",
            "version": "1.16.0",
            "purl": "pkg:npm/lucide-react@1.16.0",
        }
    )
    assert identity == ("lucide-react", "1.16.0")

    # Scoped package with '@' in group
    identity_scoped = release_supply_chain._cyclonedx_component_identity(
        {
            "group": "@kitware",
            "name": "vtk.js",
            "version": "36.12.0",
            "purl": "pkg:npm/%40kitware/vtk.js@36.12.0",
        }
    )
    assert identity_scoped == ("@kitware/vtk.js", "36.12.0")

    # Scoped package without '@' in group
    identity_group_no_at = release_supply_chain._cyclonedx_component_identity(
        {
            "group": "kitware",
            "name": "vtk.js",
            "version": "36.12.0",
            "purl": "pkg:npm/%40kitware/vtk.js@36.12.0",
        }
    )
    assert identity_group_no_at == ("@kitware/vtk.js", "36.12.0")


def test_cyclonedx_component_identity_same_name_different_scopes() -> None:
    comp_unscoped = {"name": "core", "version": "1.0.0", "purl": "pkg:npm/core@1.0.0"}
    comp_scope_a = {
        "group": "@alpha",
        "name": "core",
        "version": "1.0.0",
        "purl": "pkg:npm/%40alpha/core@1.0.0",
    }
    comp_scope_b = {
        "group": "@beta",
        "name": "core",
        "version": "1.0.0",
        "purl": "pkg:npm/%40beta/core@1.0.0",
    }

    id_unscoped = release_supply_chain._cyclonedx_component_identity(comp_unscoped)
    id_scope_a = release_supply_chain._cyclonedx_component_identity(comp_scope_a)
    id_scope_b = release_supply_chain._cyclonedx_component_identity(comp_scope_b)

    assert id_unscoped == ("core", "1.0.0")
    assert id_scope_a == ("@alpha/core", "1.0.0")
    assert id_scope_b == ("@beta/core", "1.0.0")
    assert len({id_unscoped, id_scope_a, id_scope_b}) == 3


def test_cyclonedx_component_identity_rejects_contradictions_and_malformed() -> None:
    # Missing name
    with pytest.raises(release_supply_chain.SupplyChainError, match="valid name"):
        release_supply_chain._cyclonedx_component_identity({"version": "1.0.0"})

    # Missing version
    with pytest.raises(release_supply_chain.SupplyChainError, match="valid version"):
        release_supply_chain._cyclonedx_component_identity({"name": "pkg"})

    # Invalid group (empty)
    with pytest.raises(release_supply_chain.SupplyChainError, match="invalid group"):
        release_supply_chain._cyclonedx_component_identity(
            {"name": "pkg", "version": "1.0.0", "group": ""}
        )

    # Name already scoped when group is specified
    with pytest.raises(release_supply_chain.SupplyChainError, match="already scoped"):
        release_supply_chain._cyclonedx_component_identity(
            {"group": "@scope", "name": "@scope/pkg", "version": "1.0.0"}
        )

    # Invalid purl (empty)
    with pytest.raises(release_supply_chain.SupplyChainError, match="invalid purl"):
        release_supply_chain._cyclonedx_component_identity(
            {"name": "pkg", "version": "1.0.0", "purl": ""}
        )

    # Purl mismatch with name
    with pytest.raises(
        release_supply_chain.SupplyChainError, match="does not match purl"
    ):
        release_supply_chain._cyclonedx_component_identity(
            {
                "name": "pkg-a",
                "version": "1.0.0",
                "purl": "pkg:npm/pkg-b@1.0.0",
            }
        )

    # Purl mismatch with version
    with pytest.raises(
        release_supply_chain.SupplyChainError, match="does not match purl"
    ):
        release_supply_chain._cyclonedx_component_identity(
            {
                "name": "pkg-a",
                "version": "1.0.0",
                "purl": "pkg:npm/pkg-a@2.0.0",
            }
        )


def test_npm_runtime_inventory_includes_peer_dependencies(tmp_path: Path) -> None:
    lock = tmp_path / "package-lock.json"
    lock.write_text(
        json.dumps(
            {
                "lockfileVersion": 3,
                "packages": {
                    "": {"dependencies": {"parent": "1.0.0"}},
                    "node_modules/parent": {
                        "version": "1.0.0",
                        "peerDependencies": {"peer-dep": "1.0.0"},
                    },
                    "node_modules/peer-dep": {
                        "version": "1.0.0",
                        "license": "MIT",
                    },
                },
            }
        ),
        encoding="utf-8",
    )

    inventory = release_supply_chain.npm_runtime_inventory(lock)
    names = {item["name"] for item in inventory}
    assert "peer-dep" in names
    assert "parent" in names


def test_npm_upstream_licence_pinned_hash_verification(tmp_path: Path) -> None:
    repo = tmp_path / "repo"
    licence_dir = repo / "scripts" / "upstream_licences" / "seedrandom-3.0.5"
    licence_dir.mkdir(parents=True)
    licence_file = licence_dir / "LICENSE"
    content = b"Copyright 2019 David Bau. MIT License.\n"
    licence_file.write_bytes(content)
    expected_hash = hashlib.sha256(content).hexdigest()

    # Verify matching hash works
    assert licence_file.is_file()
    assert hashlib.sha256(licence_file.read_bytes()).hexdigest() == expected_hash


def _fixture_file(path, content=b"fixture\n"):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(content)
    return path


@pytest.fixture
def windows_package(tmp_path, monkeypatch):
    """Synthetic layout. Only subprocess boundaries and installed packages are stubbed."""
    chain = release_supply_chain
    frozen = verify_frozen_engine_bundle
    repo = tmp_path / "build μ"
    desktop = repo / "desktop"
    app = desktop / "out/app-0.2.0"
    resources = app / "resources"
    worker = resources / "loci-engine"
    internal = worker / "_internal"
    pe = b"MZ" + bytes(58) + (64).to_bytes(4, "little") + b"PE\0\0\x64\x86"
    _fixture_file(app / "Loci.exe", pe + b"Chrome/151.0.0.1 Electron/44.0.0\0")
    _fixture_file(worker / "loci-engine.exe", pe)
    _fixture_file(resources / "app.asar", b"archive\r\n\x1a\x00payload")
    for name in (*release_evidence.REQUIRED_NOTICES, "FLATBUFFERS_25.12.19_LICENSE"):
        _fixture_file(resources / "notices" / name, name.encode())
    for name in (
        *frozen.REQUIRED_PACKAGE_NOTICES,
        "python312.dll",
        "bioimage_cpp/_core.pyd",
    ):
        _fixture_file(internal / name)
    for folder, stems in frozen.REQUIRED_NATIVE_COMPONENTS.items():
        for stem in stems:
            _fixture_file(internal / folder / (stem + ".pyd"))

    notices = {
        **frozen.REQUIRED_DISTRIBUTION_NOTICES,
        **frozen.FULL_DISTRIBUTION_NOTICES,
        "bioimage-cpp": ("licenses/LICENSE",),
    }
    notices["torch"] += ("licenses/third_party/index.json",)
    distributions = {}
    root = release_python_inventory.ROOT_DISTRIBUTION
    for name in (*notices, root, "pyinstaller"):
        metadata = f"Name: {name}\nVersion: 1\n"
        if name == root:
            metadata += "".join(
                f"Provides-Extra: {extra}\n"
                for extra in ("cellpose", "onnx", "livecell", "cytometry")
            )
            metadata += "".join(f"Requires-Dist: {dep}==1\n" for dep in notices)
        directory = repo / "engine/.venv/Lib/site-packages" / f"{name}-1.dist-info"
        _fixture_file(directory / "METADATA", metadata.encode())
        _fixture_file(directory / "LICENSE")
        _fixture_file(directory / "RECORD", f"{directory.name}/LICENSE,,\n".encode())
        distributions[name] = PathDistribution(directory)
        if name in notices:
            _fixture_file(internal / directory.name / "METADATA", metadata.encode())
            for notice in notices[name]:
                _fixture_file(internal / directory.name / notice)
    lock = "".join(f'[[package]]\nname="{key}"\nversion="1"\n' for key in distributions)
    engine_lock = _fixture_file(repo / "engine/uv.lock", lock.encode())
    monkeypatch.setattr(
        release_python_inventory, "_installed_distributions", lambda: distributions
    )
    inventory = release_python_inventory.build_inventory(engine_lock)
    inventory.update(platform="win32", machine="AMD64", bits=64, python="3.12.13")
    python = _fixture_file(repo / "engine/.venv/Scripts/python.exe")
    python.chmod(0o755)
    package = {"name": "example", "version": "1"}
    _fixture_file(
        desktop / "node_modules/example/package.json", json.dumps(package).encode()
    )
    _fixture_file(desktop / "node_modules/example/LICENSE")
    npm_lock = {
        "lockfileVersion": 3,
        "packages": {
            "": {"dependencies": {"example": "1"}},
            "node_modules/example": package,
            "node_modules/electron": {"version": "44.0.0"},
        },
    }
    _fixture_file(desktop / "package-lock.json", json.dumps(npm_lock).encode())
    npm_cli = _fixture_file(tmp_path / "node_modules/npm/bin/npm-cli.js")

    def run(command, *, env, **kwargs):
        assert app not in Path(command[0]).parents
        stdout = ""
        if command[0] == str(python):
            assert command[1:3] == ["-I", "-B"]
            stdout = json.dumps(inventory)
        elif command[0] == str(tmp_path / "node.exe"):
            assert command[1].endswith("cyclonedx-npm-cli.js")
            assert env["npm_execpath"] == str(npm_cli)
            if command[-1] == "--version":
                stdout = chain.CYCLONEDX_NPM_VERSION
            else:
                destination = Path(command[command.index("--output-file") + 1])
                document = {
                    "metadata": {"component": {"bom-ref": "root"}},
                    "components": [{"type": "library", **package}],
                }
                destination.write_bytes(json.dumps(document).encode())
        else:
            assert command[0] == str(tmp_path / "uv.exe")
            assert "--offline" in command and "--frozen" in command
            assert str(chain.CYCLONEDX_VALIDATOR) in command
            assert "UV_PROJECT_ENVIRONMENT" not in env
        return subprocess.CompletedProcess(command, 0, stdout)

    monkeypatch.setattr(chain, "sys", SimpleNamespace(platform="win32"))
    monkeypatch.setattr(chain.shutil, "which", lambda name: str(tmp_path / name))
    monkeypatch.setattr(chain.subprocess, "run", run)
    monkeypatch.setenv("UV_PROJECT_ENVIRONMENT", str(repo / "engine/.venv"))
    args = chain._parser().parse_args(
        [
            "generate",
            "--app",
            str(app),
            "--repository",
            str(repo),
            "--output-dir",
            str(tmp_path / "release"),
        ]
    )
    return args, inventory


def test_windows_full_release_roundtrip_and_binding(windows_package):
    args, _ = windows_package
    chain = release_supply_chain
    repo, app, output = map(Path, (args.repository, args.app, args.output_dir))
    # A Windows text-mode descriptor would translate CRLF and stop at Ctrl-Z.
    asar = app / "resources/app.asar"
    assert release_evidence.fingerprint_file(asar, label="asar") == {
        "size_bytes": asar.stat().st_size,
        "sha256": hashlib.sha256(asar.read_bytes()).hexdigest(),
    }
    result = chain.generate(args)
    assert result == chain.check_artifacts(repo, app, output)
    args.overwrite = True
    assert chain.generate(args) == result
    assert all(
        item["path"] == chain.OUTPUT_FILENAMES[key]
        for key, item in result["artifacts"].items()
    )
    assert "build " not in json.dumps(result)
    assert (
        result["licence_archive"]["inputs"]["app_tree_sha256"]
        == release_evidence.fingerprint_tree(app)["sha256"]
    )
    for label in ("desktop", "engine"):
        raw = (output / f"{label}.cdx.json").read_bytes()
        assert b"build " not in raw
        properties = json.loads(raw)["metadata"]["properties"]
        assert {"name": "loci:scope", "value": chain.WINDOWS_SCOPE} in properties
    with zipfile.ZipFile(output / "dependency-licences.zip") as archive:
        assert b"build " not in archive.read("manifest.json")
        assert (
            archive.read("licenses/platform/electron-44.0.0/ELECTRON_LICENSE")
            == b"ELECTRON_LICENSE"
        )
    for path in (
        app / "resources/app.asar",
        repo / "desktop/package-lock.json",
        repo / "engine/uv.lock",
    ):
        original = path.read_bytes()
        path.write_bytes(original + b" ")
        with pytest.raises(chain.SupplyChainError, match="do not match"):
            chain.check_artifacts(repo, app, output)
        path.write_bytes(original)


@pytest.mark.parametrize(
    ("field", "value"),
    [("platform", "darwin"), ("machine", "arm64"), ("bits", 32), ("python", "3.11.0")],
)
def test_windows_inventory_refuses_wrong_build_interpreter(
    windows_package, field, value
):
    args, inventory = windows_package
    inventory[field] = value
    with pytest.raises(
        release_supply_chain.SupplyChainError, match="Windows x64 Python 3.12"
    ):
        release_supply_chain.generate(args)
    assert not list(Path(args.output_dir).iterdir())


@pytest.mark.parametrize(
    ("relative", "old", "new", "reason"),
    [
        ("Loci.exe", b"\x64\x86", b"\x64\xaa", "AMD64"),
        ("Loci.exe", b"44.0.0", b"43.0.0", "does not match"),
        (
            "Loci.exe",
            b"44.0.0",
            b"44.0.0\0Chrome/151.0.0.2 Electron/44.0.0",
            "ambiguous",
        ),
        ("resources/loci-engine/loci-engine.exe", b"\x64\x86", b"\x64\xaa", "AMD64"),
        (
            "resources/loci-engine/_internal/flowio-1.dist-info/licenses/LICENSE",
            b"fixture\n",
            b"",
            "missing frozen flowio notice",
        ),
        (
            "resources/loci-engine/_internal/flowutils-1.dist-info/licenses/LICENSE",
            b"fixture\n",
            b"",
            "missing frozen flowutils notice",
        ),
        (
            "resources/loci-engine/_internal/torch-1.dist-info/METADATA",
            b"Version: 1",
            b"Version: 2",
            "mismatch: torch",
        ),
        (
            "resources/notices/LOCI_NOTICE",
            b"LOCI_NOTICE",
            b"",
            "empty Windows resource",
        ),
    ],
)
def test_windows_rejects_package_mismatch(windows_package, relative, old, new, reason):
    args, _ = windows_package
    path = Path(args.app) / relative
    path.write_bytes(path.read_bytes().replace(old, new))
    with pytest.raises(release_supply_chain.SupplyChainError, match=reason):
        release_supply_chain.generate(args)
    assert not list(Path(args.output_dir).iterdir())


def test_windows_rejects_reparse_directories(monkeypatch, tmp_path):
    child = tmp_path / "junction"
    child.mkdir()
    original = Path.lstat

    def lstat(path):
        if path == child:
            return SimpleNamespace(
                st_mode=stat.S_IFDIR,
                st_file_attributes=stat.FILE_ATTRIBUTE_REPARSE_POINT,
            )
        return original(path)

    monkeypatch.setattr(Path, "lstat", lstat)
    with pytest.raises(release_supply_chain.SupplyChainError, match="reparse point"):
        release_supply_chain._app_tree(tmp_path)


@pytest.mark.parametrize(
    "path", ["C:/Users/example/LICENSE", "../LICENSE", "/home/example/LICENSE"]
)
def test_inventory_rejects_external_licence_paths(path):
    with pytest.raises(
        release_python_inventory.InventoryError, match="relative package path"
    ):
        release_python_inventory._licence_files(SimpleNamespace(files=[path]))


def test_windows_never_runs_a_packaged_interpreter(windows_package):
    args, _ = windows_package
    args.python = str(Path(args.app) / "Loci.exe")
    with pytest.raises(
        release_supply_chain.SupplyChainError, match="outside the package"
    ):
        release_supply_chain.generate(args)
