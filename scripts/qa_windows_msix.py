"""Build and verify a temporary Windows x64 MSIX with a non-production identity.

The SDK receives an explicit file mapping. No signing, installation, upload,
certificate import or modification of the unpacked Forge app takes place.
"""

import base64
import hashlib
import json
import os
import re
import stat
import subprocess
import tempfile
from pathlib import Path, PureWindowsPath
from urllib.parse import unquote
from xml.etree import ElementTree
from zipfile import ZipFile

from PIL import Image

ROOT = Path(__file__).resolve().parents[1]
DESKTOP = ROOT / "desktop"
APP = DESKTOP / "out/local-unsigned/Loci-win32-x64"
IDENTITY = "Loci.Workbench.Qualification"
LOGOS = {"StoreLogo": 50, "Square44x44Logo": 44, "Square150x150Logo": 150}
REQUIRED = {
    "Loci.exe",
    "resources/app.asar",
    "resources/loci-engine/loci-engine.exe",
    "resources/loci-build-identity.json",
    "resources/notices/LOCI_LICENSE",
    "resources/notices/LOCI_NOTICE",
    "resources/notices/THIRD_PARTY_NOTICES.md",
    "resources/notices/DYNACELL_NOTICE.txt",
    "resources/notices/FLATBUFFERS_25.12.19_LICENSE",
    "resources/notices/ELECTRON_LICENSE",
    "resources/notices/LICENSES.chromium.html",
}


def package_version(build: int) -> str:
    # Store reserves the last component. Keep the counter independent of
    # the desktop compatibility version, which spans many development builds.
    if type(build) is not int or not 1 <= build <= 9999:
        raise ValueError("Expected a Loci development build number")
    return f"1.0.{build}.0"


def check_identity(app: Path, desktop: Path, revision: str, tree: str) -> int:
    config = json.loads((desktop / "development-build.json").read_text("utf-8"))
    build = config["buildNumber"]
    package_version(build)
    version = json.loads((desktop / "package.json").read_text("utf-8"))["version"]
    actual = json.loads((app / "resources/loci-build-identity.json").read_text("utf-8"))
    if (
        not re.fullmatch("[0-9a-f]{40}", revision)
        or not re.fullmatch("[0-9a-f]{40}", tree)
        or type(actual.get("buildNumber")) is not int
        or actual.get("sourceDirty") is not False
        or actual
        != {
            "schema": "loci.development-build/v1",
            "channel": "development",
            "buildNumber": build,
            "bundleVersion": f"{build}.0.0",
            "compatibilityVersion": version,
            "sourceRevision": revision,
            "sourceTree": tree,
            "sourceDirty": False,
        }
    ):
        raise ValueError(
            "Rebuild the Windows app from the current clean development commit"
        )
    return build


def write_metadata(folder: Path, build: int, icon: Path) -> dict[str, Path]:
    manifest = folder / "AppxManifest.xml"
    manifest.write_text(
        f"""<?xml version="1.0" encoding="utf-8"?>
<Package xmlns="http://schemas.microsoft.com/appx/manifest/foundation/windows10"
 xmlns:uap="http://schemas.microsoft.com/appx/manifest/uap/windows10"
 xmlns:rescap="http://schemas.microsoft.com/appx/manifest/foundation/windows10/restrictedcapabilities"
 IgnorableNamespaces="uap rescap">
  <Identity Name="{IDENTITY}" Publisher="CN=Loci Test Only"
    Version="{package_version(build)}" ProcessorArchitecture="x64" />
  <Properties>
    <DisplayName>Loci Test</DisplayName>
    <PublisherDisplayName>Loci Test Only</PublisherDisplayName>
    <Logo>Assets\\StoreLogo.png</Logo>
  </Properties>
  <Dependencies>
    <TargetDeviceFamily Name="Windows.Desktop" MinVersion="10.0.19041.0" MaxVersionTested="10.0.26100.0" />
  </Dependencies>
  <Resources><Resource Language="en-US" /></Resources>
  <Applications>
    <Application Id="Loci" Executable="Loci.exe" EntryPoint="Windows.FullTrustApplication">
      <uap:VisualElements DisplayName="Loci Test" Description="Loci imaging workbench test package"
        BackgroundColor="transparent" Square44x44Logo="Assets\\Square44x44Logo.png"
        Square150x150Logo="Assets\\Square150x150Logo.png" />
    </Application>
  </Applications>
  <Capabilities><rescap:Capability Name="runFullTrust" /></Capabilities>
</Package>
""",
        encoding="utf-8",
    )
    files = {manifest.name: manifest}
    with Image.open(icon) as image:
        for name, size in LOGOS.items():
            logo = folder / f"{name}.png"
            image.resize((size, size), Image.Resampling.LANCZOS).save(logo)
            files[f"Assets/{logo.name}"] = logo
    return files


def linked(path: Path) -> bool:
    info = path.lstat()
    return stat.S_ISLNK(info.st_mode) or bool(
        getattr(info, "st_file_attributes", 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT
    )


def app_files(app: Path) -> dict[str, Path]:
    files = {}
    if linked(app) or not app.is_dir():
        raise ValueError("Expected an unpacked Windows application directory")
    for item in app.rglob("*"):
        if linked(item):
            raise ValueError("Links are not allowed in the Windows package")
        if item.is_dir():
            continue
        name = item.relative_to(app).as_posix()
        if not item.is_file() or name.split("/")[0].casefold() in {
            "assets",
            "appxmanifest.xml",
            "appxblockmap.xml",
            "appxsignature.p7x",
            "[content_types].xml",
            "update.exe",
        }:
            raise ValueError(f"Unexpected Windows package entry: {name}")
        files[name] = item
    if not REQUIRED.issubset(files) or any(
        files[name].stat().st_size == 0 for name in REQUIRED
    ):
        raise ValueError(
            "Missing required application, worker, notices or build identity"
        )
    return files


def write_mapping(mapping: Path, files: dict[str, Path]) -> None:
    lines = ["[Files]"]
    for name, source in sorted(files.items()):
        if any(char in str(source) + name for char in '\r\n"'):
            raise ValueError("Invalid SDK mapping path")
        lines.append(f'"{source}" "{PureWindowsPath(name)}"')
    mapping.write_text("\n".join(lines) + "\n", encoding="utf-8-sig")


def digest(file: Path) -> str:
    with file.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


BLOCK_MAP = "{http://schemas.microsoft.com/appx/2010/blockmap}"
CONTENT_TYPES = "{http://schemas.openxmlformats.org/package/2006/content-types}"
HASH_METHOD = "http://www.w3.org/2001/04/xmlenc#sha256"


def verify_block_map(archive: ZipFile, files: dict[str, Path]) -> int:
    """Compare the update map to uncompressed 64 KiB slices of the Forge inputs."""
    root = ElementTree.fromstring(archive.read("AppxBlockMap.xml"))
    if root.tag != BLOCK_MAP + "BlockMap" or root.get("HashMethod") != HASH_METHOD:
        raise ValueError("Expected a SHA-256 MSIX block map")
    remaining = set(files)
    count = 0
    for item in root.findall(BLOCK_MAP + "File"):
        name = item.get("Name", "").replace("\\", "/")
        if name not in remaining or item.get("Size") != str(files[name].stat().st_size):
            raise ValueError(f"Unexpected or mismatched block map entry: {name}")
        remaining.remove(name)
        with files[name].open("rb") as source:
            for block in item.findall(BLOCK_MAP + "Block"):
                chunk = source.read(64 * 1024)
                expected = base64.b64encode(hashlib.sha256(chunk).digest()).decode(
                    "ascii"
                )
                if not chunk or block.get("Hash") != expected:
                    raise ValueError(f"Incorrect MSIX block hash: {name}")
                count += 1
            if source.read(1):
                raise ValueError(f"Incomplete MSIX block map: {name}")
    # The package manifest is a footprint file. Its bytes, like the payload,
    # are independently verified against the ZIP even if the SDK omits its map.
    if remaining - {"AppxManifest.xml"}:
        raise ValueError("Missing payload in MSIX block map")
    return count


def verify_package(package: Path, files: dict[str, Path]) -> int:
    # Read the SDK output in place. OPC part names can be percent encoded.
    remaining = set(files) | {"AppxBlockMap.xml", "[Content_Types].xml"}
    with ZipFile(package) as archive:
        for entry in archive.infolist():
            name = unquote(entry.filename, errors="strict")
            if name not in remaining or (entry.file_size == 0 and name not in files):
                raise ValueError(
                    f"Unexpected, empty metadata or duplicate MSIX part: {name}"
                )
            remaining.remove(name)
            if name in files:
                source = files[name]
                with archive.open(entry) as stream:
                    actual = hashlib.file_digest(stream, "sha256").hexdigest()
                if entry.file_size != source.stat().st_size or actual != digest(source):
                    raise ValueError(f"MSIX payload mismatch: {name}")
        if remaining:
            raise ValueError(f"Missing MSIX part: {min(remaining)}")
        types = ElementTree.fromstring(archive.read("[Content_Types].xml"))
        if types.tag != CONTENT_TYPES + "Types" or not types.findall(
            CONTENT_TYPES + "Default"
        ):
            raise ValueError("Missing MSIX content types")
        return verify_block_map(archive, files)


def sdk_tool() -> Path:
    root = Path(os.environ["ProgramFiles(x86)"]) / "Windows Kits/10/bin"
    choices = [
        p
        for p in root.glob("*/x64/makeappx.exe")
        if re.fullmatch(r"10\.0\.\d+\.\d+", p.parents[1].name)
    ]
    if not choices:
        raise RuntimeError("Install the Windows 10 or 11 SDK with x64 MakeAppx")
    return max(choices, key=lambda p: tuple(map(int, p.parents[1].name.split("."))))


def main() -> None:
    if os.name != "nt":
        raise SystemExit("Windows x64 and the Windows SDK are required")
    tool = sdk_tool()
    files = app_files(APP)

    def git_id(ref: str) -> str:
        return subprocess.check_output(
            ["git", "rev-parse", "--verify", ref], cwd=ROOT, text=True
        ).strip()

    revision = git_id("HEAD")
    build = check_identity(APP, DESKTOP, revision, git_id("HEAD^{tree}"))
    with tempfile.TemporaryDirectory(prefix="loci-msix-") as temp:
        folder = Path(temp)
        files.update(write_metadata(folder, build, DESKTOP / "assets/loci-mark.png"))
        mapping = folder / "files.txt"
        write_mapping(mapping, files)
        package = folder / "Loci-Test.msix"
        subprocess.run(
            [tool, "pack", "/f", mapping, "/p", package, "/h", "SHA256", "/no"],
            check=True,
        )
        blocks = verify_package(package, files)
        print(
            json.dumps(
                {
                    "scope": "unsigned MSIX packaging only",
                    "identity": IDENTITY,
                    "version": package_version(build),
                    "sourceRevision": revision,
                    "sdk": tool.parents[1].name,
                    "files": len(files),
                    "verifiedBlocks": blocks,
                    "bytes": package.stat().st_size,
                    "sha256": digest(package),
                }
            )
        )


if __name__ == "__main__":
    main()
