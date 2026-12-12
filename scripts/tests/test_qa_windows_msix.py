import base64
import hashlib
import json
from pathlib import Path
from xml.etree import ElementTree
from zipfile import ZipFile

import pytest
from PIL import Image

from scripts import qa_windows_msix as msix


def test_qualification_identity_stays_constant_across_store_updates(tmp_path):
    identities = []
    for build in (99, 103):
        out = tmp_path / str(build)
        out.mkdir()
        files = msix.write_metadata(out, build, msix.DESKTOP / "assets/loci-mark.png")
        root = ElementTree.parse(files["AppxManifest.xml"])
        identity = root.find("{*}Identity").attrib
        assert identity.pop("Version") == f"1.0.{build}.0"
        identities.append(identity)
        assert root.find(".//{*}Application").attrib == {
            "Id": "Loci",
            "Executable": "Loci.exe",
            "EntryPoint": "Windows.FullTrustApplication",
        }
        assert [item.get("Name") for item in root.findall(".//{*}Capability")] == [
            "runFullTrust"
        ]
        for logo, size in msix.LOGOS.items():
            with Image.open(files[f"Assets/{logo}.png"]) as image:
                assert image.size == (size, size)
        msix.write_mapping(out / "files.txt", files)
        lines = (out / "files.txt").read_text("utf-8-sig").splitlines()
        assert lines[0] == "[Files]"
        assert any(line.endswith('"Assets\\StoreLogo.png"') for line in lines)
    assert (
        identities[0]
        == identities[1]
        == {
            "Name": "Loci.Workbench.Qualification",
            "Publisher": "CN=Loci Test Only",
            "ProcessorArchitecture": "x64",
        }
    )


@pytest.mark.parametrize("build", [True, 0, 1.5, "103", 10000])
def test_rejects_invalid_version(build):
    with pytest.raises(ValueError):
        msix.package_version(build)


def test_binds_msix_to_exact_clean_forge_build(tmp_path):
    resources = tmp_path / "resources"
    resources.mkdir()
    (tmp_path / "development-build.json").write_text(json.dumps({"buildNumber": 103}))
    (tmp_path / "package.json").write_text(json.dumps({"version": "0.2.0"}))
    fields = {
        "schema": "loci.development-build/v1",
        "channel": "development",
        "buildNumber": 103,
        "bundleVersion": "103.0.0",
        "compatibilityVersion": "0.2.0",
        "sourceRevision": "a" * 40,
        "sourceTree": "b" * 40,
        "sourceDirty": False,
    }
    marker = resources / "loci-build-identity.json"
    marker.write_text(json.dumps(fields))
    assert msix.check_identity(tmp_path, tmp_path, "a" * 40, "b" * 40) == 103
    for change in (
        {"sourceRevision": "b" * 40},
        {"sourceTree": "a" * 40},
        {"sourceDirty": True},
        {"buildNumber": 102},
        {"compatibilityVersion": "0.1.0"},
    ):
        marker.write_text(json.dumps(fields | change))
        with pytest.raises(ValueError, match="Rebuild"):
            msix.check_identity(tmp_path, tmp_path, "a" * 40, "b" * 40)


def test_requires_complete_app_and_rejects_linked_or_reserved_payloads(tmp_path):
    for name in msix.REQUIRED:
        path = tmp_path / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(b"x")
    assert set(msix.app_files(tmp_path)) == msix.REQUIRED
    for name in ("UpDaTe.exe", "AppxManifest.xml"):
        entry = tmp_path / name
        entry.write_bytes(b"x")
        with pytest.raises(ValueError, match="Unexpected"):
            msix.app_files(tmp_path)
        entry.unlink()
    worker = tmp_path / "resources/loci-engine/loci-engine.exe"
    worker.unlink()
    with pytest.raises(ValueError, match="Missing"):
        msix.app_files(tmp_path)
    worker.symlink_to(tmp_path / "Loci.exe")
    with pytest.raises(ValueError, match="Links"):
        msix.app_files(tmp_path)


def test_package_verification_compares_all_files_and_does_not_extract(tmp_path: Path):
    source = tmp_path / "some file"
    payload = b"a" * 65536 + b"xyz"
    source.write_bytes(payload)
    expected = {"app/some file": source}
    package = tmp_path / "test.msix"

    def block(data):
        value = base64.b64encode(hashlib.sha256(data).digest())
        return b'<Block Hash="' + value + b'"/>'

    first, last = block(payload[:-3]), block(b"xyz")
    block_map = (
        b'<BlockMap xmlns="http://schemas.microsoft.com/appx/2010/blockmap" '
        b'HashMethod="http://www.w3.org/2001/04/xmlenc#sha256">'
        b'<File Name="app\\some file" Size="65539" LfhSize="45">'
        + first
        + last
        + b"</File></BlockMap>"
    )
    types = (
        b'<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
        b'<Default Extension="xml" ContentType="application/xml"/></Types>'
    )
    entries = {
        "app/some%20file": payload,
        "AppxBlockMap.xml": block_map,
        "[Content_Types].xml": types,
    }

    def pack(parts):
        with ZipFile(package, "w") as archive:
            for name, data in parts.items():
                archive.writestr(name, data)

    pack(entries)
    assert msix.verify_package(package, expected) == 2
    for extra in (
        {"app/some%20file": payload[:-1] + b"q"},
        {"app/some file": payload},
        {"AppxSignature.p7x": b"x"},
        {"AppxBlockMap.xml": b""},
        {"[Content_Types].xml": b"<Types/>"},
        {"AppxBlockMap.xml": block_map.replace(b"sha256", b"sha1")},
        {"AppxBlockMap.xml": block_map.replace(last, first)},
        {"AppxBlockMap.xml": block_map.replace(last, b"")},
        {"AppxBlockMap.xml": block_map.replace(first, first + last)},
        {"AppxBlockMap.xml": block_map.replace(b"65539", b"65538")},
    ):
        pack(entries | extra)
        with pytest.raises(ValueError):
            msix.verify_package(package, expected)
    pack({"AppxBlockMap.xml": block_map, "[Content_Types].xml": types})
    with pytest.raises(ValueError, match="Missing"):
        msix.verify_package(package, expected)
