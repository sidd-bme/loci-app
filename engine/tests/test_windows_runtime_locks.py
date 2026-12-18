"""Offline contract checks for Windows x64 CPython 3.12.13 runtime lockfiles."""

import hashlib
from importlib.resources import files
from urllib.parse import urlsplit

import pytest
from packaging.tags import compatible_tags, cpython_tags
from packaging.utils import canonicalize_name, parse_wheel_filename
from packaging.version import Version

from loci_engine import runtime_provision_assets as assets

WIN_CP312_TAGS = frozenset(
    [
        *cpython_tags(python_version=(3, 12), abis=["cp312"], platforms=["win_amd64"]),
        *compatible_tags(python_version=(3, 12), interpreter="cp312", platforms=["win_amd64"]),
    ]
)

EXPECTED_PROFILES = {
    "stardist": {
        "additions": {"colorama": "0.4.6", "tensorflow-intel": "2.16.2"},
        "wheel_count": 59,
        "wheel_bytes": 557562384,
        "lock_sha256": "eabc3b3fd08da01c7bb45cc74f11cc7f5a20f3a93f170fb2ff0f336cad025845",
    },
    "spotiflow": {
        "additions": {"colorama": "0.4.6"},
        "wheel_count": 93,
        "wheel_bytes": 282226912,
        "lock_sha256": "0cf59fcc9ff7faaacdaeba7a42c03ed71107f18e5bb21fed8a66d452294d9681",
    },
    "plantseg": {
        "additions": {"colorama": "0.4.6"},
        "wheel_count": 48,
        "wheel_bytes": 158427071,
        "lock_sha256": "e5382ea5707d36863440ff333dff6bc70aac1bc58669fac80417a48e0d98b62c",
    },
}


def _parse_windows_lock(raw: bytes) -> dict[str, tuple[str, str, int, str, str]]:
    if b"\r" in raw or not raw.endswith(b"\n"):
        raise ValueError("Lockfile must use LF line endings and end with a newline.")
    entries: dict[str, tuple[str, str, int, str, str]] = {}
    seen_files: set[str] = set()
    for line in raw.decode("ascii").splitlines():
        if line.startswith("#"):
            continue
        match = assets.WHEEL.fullmatch(line)
        if match is None:
            raise ValueError(f"Malformed or untrusted lockfile line: {line}")
        digest, size_text, url, filename = match.groups()
        parsed_url = urlsplit(url)
        if (
            parsed_url.scheme != "https"
            or parsed_url.hostname != "files.pythonhosted.org"
            or parsed_url.port not in (None, 443)
            or not parsed_url.path.startswith("/packages/")
            or not parsed_url.path.endswith(f"/{filename}")
        ):
            raise ValueError(f"Untrusted wheel URL: {url}")
        req_spec = line.split(" --hash=", 1)[0]
        pkg_name, version = req_spec.split("==", 1)
        canonical = canonicalize_name(pkg_name)
        if canonical in entries:
            raise ValueError(f"Duplicate package pin: {canonical}")
        if filename in seen_files:
            raise ValueError(f"Duplicate wheel filename: {filename}")
        seen_files.add(filename)

        whl_name, whl_version, _build, tags = parse_wheel_filename(filename)
        if canonicalize_name(whl_name) != canonical:
            raise ValueError(f"Wheel name mismatch: {filename} vs {pkg_name}")
        if whl_version != Version(version):
            raise ValueError(f"Wheel version mismatch: {filename} vs {version}")
        if not any(tag in WIN_CP312_TAGS for tag in tags):
            raise ValueError(f"Wheel not compatible with CPython 3.12 win_amd64: {filename}")
        platforms = {tag.platform for tag in tags}
        if not platforms.issubset({"any", "win_amd64"}):
            raise ValueError(f"Unexpected wheel platform tags {platforms}: {filename}")

        entries[canonical] = (version, digest, int(size_text), url, filename)
    return entries


def _parse_macos_lock(name: str) -> dict[str, tuple[str, str, int, str, str]]:
    raw = files("loci_engine").joinpath(f"{name}-macos-arm64.txt").read_bytes()
    entries: dict[str, tuple[str, str, int, str, str]] = {}
    for line in raw.decode("ascii").splitlines():
        if line.startswith("#"):
            continue
        match = assets.WHEEL.fullmatch(line)
        assert match is not None
        digest, size_text, url, filename = match.groups()
        pkg_name, version = line.split(" --hash=", 1)[0].split("==", 1)
        entries[canonicalize_name(pkg_name)] = (version, digest, int(size_text), url, filename)
    return entries


@pytest.mark.parametrize("profile", sorted(EXPECTED_PROFILES))
def test_windows_lockfiles_match_contract_and_pure_wheels(profile: str) -> None:
    expected = EXPECTED_PROFILES[profile]
    raw = files("loci_engine").joinpath(f"{profile}-windows-x64.txt").read_bytes()
    assert hashlib.sha256(raw).hexdigest() == expected["lock_sha256"]

    win_entries = _parse_windows_lock(raw)
    mac_entries = _parse_macos_lock(profile)

    assert len(win_entries) == expected["wheel_count"]
    assert sum(entry[2] for entry in win_entries.values()) == expected["wheel_bytes"]

    expected_versions = {pkg: entry[0] for pkg, entry in mac_entries.items()}
    expected_versions.update(expected["additions"])
    win_versions = {pkg: entry[0] for pkg, entry in win_entries.items()}
    assert win_versions == expected_versions

    for pkg, mac_entry in mac_entries.items():
        win_entry = win_entries[pkg]
        if mac_entry[4].endswith("-none-any.whl"):
            assert win_entry == mac_entry, f"Pure wheel drifted for {profile}:{pkg}"
        else:
            assert win_entry[4].endswith("-win_amd64.whl")

    if profile == "plantseg":
        names = [entry[4] for entry in win_entries.values()]
        assert "bioimage_cpp-0.10.0-cp312-cp312-win_amd64.whl" in names
        assert "python_elf-0.9.3-py3-none-any.whl" in names
        assert not any(
            name.startswith(("torch-", "tensorflow-", "nifty-", "vigra-")) for name in names
        )


@pytest.mark.parametrize(
    ("bad_lock", "match"),
    [
        (
            b"# header\n"
            b"colorama==0.4.6 --hash=sha256:"
            b"4f1d9991f5acc0ca119f9d443620b77f9d6b33703e51011c16baf57afb285fc6  # 25335 "
            b"https://files.pythonhosted.org/packages/d1/d6/"
            b"3965ed04c63042e047cb6a3e6ed1a63a35087b6a609aa3a15ed8ac56c221/"
            b"colorama-0.4.6-py2.py3-none-any.whl\n"
            b"Colorama==0.4.6 --hash=sha256:"
            b"4f1d9991f5acc0ca119f9d443620b77f9d6b33703e51011c16baf57afb285fc6  # 25335 "
            b"https://files.pythonhosted.org/packages/d1/d6/"
            b"3965ed04c63042e047cb6a3e6ed1a63a35087b6a609aa3a15ed8ac56c221/"
            b"colorama-0.4.6-py2.py3-none-any.whl\n",
            "Duplicate package pin",
        ),
        (
            b"colorama==0.4.6 --hash=sha256:bad  # 1 https://files.pythonhosted.org/x.whl\n",
            "Malformed or untrusted",
        ),
        (
            b"colorama==0.4.6 --hash=sha256:"
            b"4f1d9991f5acc0ca119f9d443620b77f9d6b33703e51011c16baf57afb285fc6  # 25335 "
            b"https://evil.example/packages/d1/d6/"
            b"3965ed04c63042e047cb6a3e6ed1a63a35087b6a609aa3a15ed8ac56c221/"
            b"colorama-0.4.6-py2.py3-none-any.whl\n",
            "Malformed or untrusted",
        ),
        (
            b"numpy==2.5.5 --hash=sha256:"
            b"a3856a97e48ed8371c680fb04120b99fbcc29f2076ebe6dc3deb34f77947c5ca  # 5513680 "
            b"https://files.pythonhosted.org/packages/8a/92/"
            b"6de34324a266b73c04ba977db5864b9016500076b26f09078a565f527d34/"
            b"numpy-2.5.5-cp312-cp312-macosx_14_0_arm64.whl\n",
            "not compatible with CPython 3.12 win_amd64",
        ),
        (
            b"numpy==2.5.5 --hash=sha256:"
            b"a3856a97e48ed8371c680fb04120b99fbcc29f2076ebe6dc3deb34f77947c5ca  # 5513680 "
            b"https://files.pythonhosted.org/packages/8a/92/"
            b"6de34324a266b73c04ba977db5864b9016500076b26f09078a565f527d34/"
            b"numpy-2.5.5-cp312-cp312-win32.whl\n",
            "not compatible with CPython 3.12 win_amd64",
        ),
    ],
)
def test_windows_lock_parser_rejects_invalid_entries(bad_lock: bytes, match: str) -> None:
    with pytest.raises(ValueError, match=match):
        _parse_windows_lock(bad_lock)


def test_isolated_cuda_site_is_bound_to_windows_and_expected_wheels():
    from loci_engine import runtime_windows as runtime

    assert runtime.SITE_DIGESTS["cuda"] == (
        "edb810e740b7b9a5e9a27634a3be82d446eb1bfdecafd496ac34c557724b4aa2"
    )
    raw, packages = runtime.manifest("cuda")
    assert len(packages) == 36 and sum(a.size for a in packages) == 2_281_907_144
    assert b"onnxruntime-gpu==1.29.0 " in raw and b"onnxruntime==" not in raw
    cuda = [asset for asset in packages if "pytorch.org/" in asset.url]
    assert [asset.name for asset in cuda] == [
        "torch-2.13.0+cu130-cp312-cp312-win_amd64.whl",
        "torchvision-0.28.0+cu130-cp312-cp312-win_amd64.whl",
    ]
    assert [asset.sha256 for asset in cuda] == [
        "2efab1e83604ca628c6d85b9e188c153690980498d1297081a9dad704919303c",
        "5ae0ff50fcb43a189250a5fdb36a7dc780ea5caff469653cab1e3f32ed5d385c",
    ]
    assert all(asset.url.endswith("/" + asset.name.replace("+", "%2B")) for asset in cuda)
    for line in raw.decode().splitlines():
        if "pytorch.org/" in line:
            assert not assets.WHEEL.fullmatch(line)
            assert not assets._CUDA_WHEEL.fullmatch(line.replace("cu130", "cu132"))
            assert not assets._CUDA_WHEEL.fullmatch(line.replace("pytorch.org", "pytorch.org.test"))
