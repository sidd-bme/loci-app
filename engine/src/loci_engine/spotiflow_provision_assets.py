"""Publisher-pinned artifacts for the CPython 3.12.13 Apple silicon runtime."""

import hashlib
import os
import re
import ssl
import tempfile
import urllib.error
import urllib.request
from dataclasses import dataclass
from importlib.resources import files
from urllib.parse import urlsplit

LOCK_SHA256 = "b0cbac12546505595c99eb15ce38e002a8c880c4c3cef989a9849054e984594c"


@dataclass(frozen=True)
class Asset:
    name: str
    size: int
    sha256: str
    url: str


# Official GitHub release asset SHA-256 and byte length. The interpreter is the
# exact file identified by uv 0.11.7's cpython-3.12.13-darwin-aarch64-none row.
UV = Asset(
    "uv-aarch64-apple-darwin.tar.gz",
    20839135,
    "66e37d91f839e12481d7b932a1eccbfe732560f42c1cfb89faddfa2454534ba8",
    "https://github.com/astral-sh/uv/releases/download/0.11.7/uv-aarch64-apple-darwin.tar.gz",
)
PYTHON = Asset(
    "cpython-3.12.13+20260414-aarch64-apple-darwin-install_only_stripped.tar.gz",
    17757178,
    "38f71c324ae14ee5ef844c62e06b6faa5ba3040c898b4c1d03b8b6e88794356b",
    "https://github.com/astral-sh/python-build-standalone/releases/download/20260414/"
    "cpython-3.12.13%2B20260414-aarch64-apple-darwin-install_only_stripped.tar.gz",
)
UV_BINARY_SHA256 = "40a78912c850286ea5756211f1f88c0928fb15b788869d46d4355cd4ac556023"
WHEEL = re.compile(
    r"[\w.-]+==[\w.]+ --hash=sha256:([a-f0-9]{64})  # ([1-9][0-9]+) "
    r"(https://files\.pythonhosted\.org/packages/[a-f0-9]{2}/[a-f0-9]{2}/[a-f0-9]{60}/"
    r"([\w.+-]+\.whl))"
)


def manifest():
    raw = files("loci_engine").joinpath("spotiflow-macos-arm64.txt").read_bytes()
    if hashlib.sha256(raw).hexdigest() != LOCK_SHA256:
        raise ValueError(
            "The packaged Spotiflow wheel manifest differs from its reviewed identity."
        )
    wheels = []
    for line in raw.decode("ascii").splitlines():
        if line.startswith("#"):
            continue
        match = WHEEL.fullmatch(line)
        if match is None:
            raise ValueError("Invalid Spotiflow wheel manifest.")
        digest, size, url, name = match.groups()
        wheels.append(Asset(name, int(size), digest, url))
    if len({w.name for w in wheels}) != len(wheels) or len(wheels) != 92:
        raise ValueError("Incomplete Spotiflow wheel manifest.")
    return raw, [UV, PYTHON, *wheels]


class _ReleaseRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        target = urlsplit(newurl)
        if (
            target.scheme != "https"
            or target.port not in (None, 443)
            or target.username is not None
            or target.password is not None
            or target.hostname
            not in {
                "github.com",
                "release-assets.githubusercontent.com",
                "objects.githubusercontent.com",
                "files.pythonhosted.org",
            }
        ):
            raise ValueError("Spotiflow setup received an unexpected download destination.")
        return super().redirect_request(req, fp, code, msg, headers, newurl)


def _open(url):
    # Use the macOS system CA bundle even in a relocated, frozen interpreter.

    opener = urllib.request.build_opener(
        urllib.request.ProxyHandler({}),
        _ReleaseRedirect(),
        urllib.request.HTTPSHandler(context=ssl.create_default_context(cafile="/etc/ssl/cert.pem")),
    )
    return opener.open(
        urllib.request.Request(url, headers={"User-Agent": "Loci-runtime-provision/1"}), timeout=12
    )


def _verified(file, asset, check):
    import stat

    try:
        with os.fdopen(os.open(file, os.O_RDONLY | os.O_NONBLOCK | os.O_NOFOLLOW), "rb") as src:
            info = os.fstat(src.fileno())
            if not stat.S_ISREG(info.st_mode) or info.st_size != asset.size:
                return False
            digest = hashlib.sha256()
            for _ in range((asset.size + 1048575) // 1048576):
                check()
                digest.update(src.read(1048576))
            return not src.read(1) and digest.hexdigest() == asset.sha256
    except FileNotFoundError:
        return False


def acquire(asset, cache, check, progress):
    file = cache / asset.name
    if _verified(file, asset, check):
        progress(asset.size)
        return
    check()
    tmp = None
    try:
        with tempfile.NamedTemporaryFile(prefix=".part-", dir=cache, delete=False) as dst:
            tmp = dst.name
            digest = hashlib.sha256()
            count = 0
            with _open(asset.url) as src:
                while True:
                    check()
                    chunk = src.read(min(256 * 1024, asset.size + 1 - count))
                    if not chunk:
                        break
                    count += len(chunk)
                    if count > asset.size:
                        raise ValueError("Spotiflow download exceeded the published file size.")
                    digest.update(chunk)
                    dst.write(chunk)
                    progress(count)
            if count != asset.size or digest.hexdigest() != asset.sha256:
                raise ValueError("Spotiflow download differs from its publisher fingerprint.")
            dst.flush()
            os.fsync(dst.fileno())
        check()
        os.replace(tmp, file)
    finally:
        if tmp is not None:
            from pathlib import Path

            Path(tmp).unlink(missing_ok=True)
