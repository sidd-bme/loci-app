"""Optional local preparation of pinned Linux workers.

The frozen app carries its own pure-Python engine and a small index. Network
egress needs an explicit, version-bound approval from the desktop. SSH,
scheduler submission and assistant permissions are separate operations.
"""

from __future__ import annotations

import hashlib
import json
import os
import re
import shutil
import ssl
import stat
import sys
import urllib.request
from contextlib import contextmanager
from dataclasses import dataclass
from http.client import HTTPException
from pathlib import Path

from . import compute_bundle as bundle

OPERATIONS = {"worker_offer", "worker_download", "worker_clear", "plan_downloaded"}
_KEYS = {"python", "glibc", "profile"}
_PYPI = re.compile(
    r"https://files\.pythonhosted\.org/packages/[0-9a-f]{2}/[0-9a-f]{2}/[0-9a-f]{60}/"
    r"([A-Za-z0-9][A-Za-z0-9._-]+\.whl)"
)
_CHUNK = 16 << 20
_LIMIT = 512 << 10
_HASH = re.compile("[0-9a-f]{64}")
_RESERVED = 32 << 20


def _require(value, message="Check the guided worker selection."):
    if not value:
        raise bundle.BundleError(message)


def available():
    return _embedded() is not None


def _embedded():
    if not getattr(sys, "frozen", False):
        return None
    if sys.platform == "win32":
        from .runtime_windows import supported

        if not supported():
            return None
    elif sys.platform != "darwin":
        return None
    try:
        import _loci_compute_catalog as catalog
    except ModuleNotFoundError:
        return None
    return catalog


@dataclass(frozen=True)
class Selection:
    data: bytes
    sha256: str
    records: tuple[dict, ...]
    urls: dict[str, str]
    engine: bytes


def _source(name, url):
    match = _PYPI.fullmatch(url)
    if match and name == match[1]:
        return True
    return any(
        name == f"torch-2.13.0+{option}-cp313-cp313-manylinux_2_28_x86_64.whl"
        and url == f"https://download-r2.pytorch.org/whl/{option}/" + name.replace("+", "%2B")
        for option in ("cpu", "cu126")
    )


def _select(catalog, options: dict) -> Selection:
    profile, py, libc = (options[k] for k in ("profile", "python", "glibc"))
    _require(all(type(v) is str for v in (profile, py, libc)))
    _require((py, libc) in bundle.DEPENDENCY_PINS and profile in ("core", "cpu", "cu126"))
    _require(
        isinstance(catalog.ENGINE, bytes) and 0 < len(catalog.ENGINE) <= bundle.MAX_ENGINE_BYTES
    )
    _require(hashlib.sha256(catalog.ENGINE).hexdigest() == catalog.ENGINE_SHA256)
    _require(type(catalog.INDEX) is str and len(catalog.INDEX) <= _LIMIT)
    records = json.loads(catalog.INDEX, object_pairs_hook=bundle._unique_object).get(
        f"{py}-{libc}-{profile}"
    )
    _require(records, "There is no compatible worker for this Python and Linux version.")
    urls = {}
    for record in records:
        url = record.pop("url")
        _require(_source(record["name"], url), "Unrecognized worker source.")
        urls[record["name"]] = url
    records.append(
        dict(name=bundle.ENGINE_WHEEL, size=len(catalog.ENGINE), sha256=catalog.ENGINE_SHA256)
    )
    records.sort(key=lambda record: record["name"])
    manifest = dict(
        schema=bundle.SCHEMA,
        python=py,
        arch="x86_64",
        glibc=libc,
        engine_version=bundle.ENGINE_VERSION,
        wheels=records,
    )
    if profile != "core":
        manifest.update(schema=bundle.TRAINING_SCHEMA, training=profile)
    data = (json.dumps(manifest, sort_keys=True, indent=2) + "\n").encode()
    digest = hashlib.sha256(data).hexdigest()
    bundle._manifest(data, digest)
    records.append(dict(name="manifest.json", size=len(data), sha256=digest))
    return Selection(data, digest, tuple(records), urls, catalog.ENGINE)


def _folder(project, digest):
    _require(_HASH.fullmatch(digest))
    return project.root / ("local-bundle-" + digest)


@contextmanager
def _lock(project):
    if os.name == "nt":
        from .compute_download_windows import lock

        with lock(project):
            yield
        return

    import fcntl

    fd = os.open(project.root, os.O_RDONLY | os.O_NOFOLLOW | os.O_DIRECTORY)
    try:
        fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        _require(os.path.samestat(os.fstat(fd), project.root.lstat()))
        yield
        _require(os.path.samestat(os.fstat(fd), project.root.lstat()))
    finally:
        os.close(fd)


def _check_dir(path):
    info = path.lstat()
    _require(stat.S_ISDIR(info.st_mode) and info.st_uid == os.getuid() and not info.st_mode & 0o077)
    return info


def _size(path, limit):
    if not os.path.lexists(path):
        return 0
    info = path.lstat()
    _require(
        stat.S_ISREG(info.st_mode)
        and info.st_uid == os.getuid()
        and info.st_nlink == 1
        and info.st_size <= limit
        and not info.st_mode & 0o077,
        "Unexpected file in local worker storage.",
    )
    return info.st_size


def _part(root, record):
    return root / (".pending-" + record["sha256"])


def _sizes(root, selection):
    sizes = {}
    if os.path.lexists(root):
        _check_dir(root)
        for record in selection.records:
            if record["name"] in selection.urls:
                for path in (root / record["name"], _part(root, record)):
                    sizes[path.name] = _size(path, record["size"])
    return sizes


def _size_counts(root, selection, sizes):
    complete = pending = count = 0
    for record in selection.records:
        name = record["name"]
        if name not in selection.urls:
            continue
        size = sizes.get(name, 0)
        part = sizes.get(_part(root, record).name, 0)
        _require((not size or size == record["size"]) and not (size and part))
        count += int(size > 0)
        complete += size
        pending += part
    return complete, pending, count


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        raise bundle.BundleError("Worker source redirected. No new destination was contacted.")


def _fetch(url, start, end, size):
    context = ssl.create_default_context(
        cafile="/etc/ssl/cert.pem" if sys.platform == "darwin" else None
    )
    opener = urllib.request.build_opener(
        urllib.request.ProxyHandler({}), _NoRedirect(), urllib.request.HTTPSHandler(context=context)
    )
    request = urllib.request.Request(
        url, headers={"Range": f"bytes={start}-{end - 1}", "Accept-Encoding": "identity"}
    )
    with opener.open(request, timeout=45) as response:
        expected = end - start
        _require(
            response.geturl() == url
            and response.headers.get("Content-Encoding", "identity") == "identity"
        )
        _require(
            (response.status == 200 and not start and end == size)
            or (
                response.status == 206
                and response.headers.get("Content-Range") == f"bytes {start}-{end - 1}/{size}"
            ),
            "Worker source did not honor the requested range.",
        )
        content = response.read(expected + 1)
        _require(len(content) == expected, "Worker download stopped before all bytes arrived.")
        return content


def _verify(path, record):
    with bundle.open_plain(path, record["size"]) as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest() == record["sha256"]


def _chunk(selection, record, offset):
    name, total = record["name"], record["size"]
    _require(0 <= offset <= total)
    end = min(total, offset + _CHUNK)
    if offset == total:
        return b""
    if name in selection.urls:
        raw = _fetch(selection.urls[name], offset, end, total)
    else:
        raw = (selection.data if name == "manifest.json" else selection.engine)[offset:end]
    _require(len(raw) == end - offset)
    return raw


def _step(root, selection, index):
    record = selection.records[index]
    name = record["name"]
    target = root / name
    if os.path.lexists(target):
        _require(
            _size(target, record["size"]) == record["size"] and _verify(target, record),
            "A saved worker file changed. Clear this download and try again.",
        )
        return index + 1
    part = _part(root, record)
    total = record["size"]
    offset = _size(part, total)
    folder = _check_dir(root)
    previous = part.lstat() if os.path.lexists(part) else None
    raw = _chunk(selection, record, offset)
    end = offset + len(raw)
    fd = os.open(root, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        _require(os.path.samestat(os.fstat(fd), folder))
        flags = os.O_WRONLY | os.O_NOFOLLOW | os.O_NONBLOCK | os.O_APPEND
        if previous is None:
            flags |= os.O_CREAT | os.O_EXCL
        with os.fdopen(os.open(part.name, flags, 0o600, dir_fd=fd), "ab") as stream:
            meta = os.fstat(stream.fileno())
            _require(meta.st_size == offset and stat.S_ISREG(meta.st_mode) and meta.st_nlink == 1)
            if previous is not None:
                _require(bundle._identity(meta) == bundle._identity(previous))
            stream.write(raw)
            stream.flush()
            os.fsync(stream.fileno())
            written = os.fstat(stream.fileno())
            _require(written.st_size == end and written.st_nlink == 1)
        _require(os.path.samestat(folder, _check_dir(root)))
        if end == total:
            ok = _verify(part, record)
            _require(
                bundle._identity(os.stat(part.name, dir_fd=fd, follow_symlinks=False))
                == bundle._identity(written)
            )
            if not ok:
                os.unlink(part.name, dir_fd=fd)
                raise bundle.BundleError("Worker download checksum mismatch. Retry this file.")
            from .training_tensors import _rename_noreplace

            _rename_noreplace(part.name, target.name, src_dir_fd=fd, dst_dir_fd=fd)
            os.fsync(fd)
            return index + 1
    finally:
        os.close(fd)
    return index


def _ensure_unused(project, root):
    from .compute_provision import _plans, _public

    for row in _plans(project):
        data = row["data"]
        if Path(data["private"]["directory"]) == root:
            _require(
                _public(data)["state"] in {"failed", "verified", "cancelled"},
                "Finish or cancel the setup using this worker first.",
            )


def _clear(root, selection):
    if not os.path.lexists(root):
        return
    folder = _check_dir(root)
    files = {}
    for rec in selection.records:
        for path in (root / rec["name"], _part(root, rec)):
            if os.path.lexists(path):
                _size(path, rec["size"])
                files[path.name] = bundle._identity(path.lstat())
    fd = os.open(root, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        _require(os.path.samestat(folder, os.fstat(fd)) and set(os.listdir(fd)) == files.keys())
        for name, identity in files.items():
            _require(bundle._identity(os.stat(name, dir_fd=fd, follow_symlinks=False)) == identity)
            os.unlink(name, dir_fd=fd)
        _require(os.path.samestat(folder, _check_dir(root)))
        root.rmdir()
    finally:
        os.close(fd)


def _offer(project, request, catalog, operation):
    keys = _KEYS
    if operation != "worker_offer":
        keys = keys | {"manifest_sha256", "approved"}
        _require(request.get("approved") is True)
    if operation == "worker_download":
        keys = keys | {"index"}
    _require(set(request) == keys)
    selection = _select(catalog, request)
    if operation != "worker_offer":
        _require(
            request["manifest_sha256"] == selection.sha256,
            "Worker release changed. Review the download again.",
        )
    root = _folder(project, selection.sha256)
    count = len(selection.records)
    index = 0
    if operation == "worker_clear":
        _ensure_unused(project, root)
    if operation == "worker_download":
        index = request["index"]
        _require(type(index) is int and 0 <= index < count)
        if os.name != "nt":
            root.mkdir(mode=0o700, exist_ok=True)
        # On Windows the settings directory pins the fixed local volume.
        # Never follow an unverified cache path for the space check.
        _require(
            shutil.disk_usage(project.root if os.name == "nt" else root).free
            >= _RESERVED + min(_CHUNK, selection.records[index]["size"]),
            "Insufficient storage for the selected worker.",
        )
    if os.name == "nt":
        from .compute_download_windows import update

        index, sizes = update(project, root, selection, operation, index)
    else:
        if operation == "worker_clear":
            _clear(root, selection)
        if operation == "worker_download":
            index = _step(root, selection, index)
        sizes = _sizes(root, selection)
    done, partial, complete = _size_counts(root, selection, sizes)
    network = sum(r["size"] for r in selection.records if r["name"] in selection.urls)
    return dict(
        available=True,
        profile=request["profile"],
        python=request["python"],
        glibc=request["glibc"],
        engine_version=bundle.ENGINE_VERSION,
        manifest_sha256=selection.sha256,
        index=index,
        files=count,
        total_bytes=network,
        cached_bytes=done + partial,
        complete_files=complete,
        available_bytes=shutil.disk_usage(project.root).free,
        required_bytes=network
        - done
        - partial
        + len(selection.data)
        + len(selection.engine)
        + _RESERVED,
    )


def _plan(project, request, catalog):
    from .compute_provision import _PLAN
    from .compute_provision import dispatch as provision

    # The renderer may supply only a platform and the digest already offered.
    fields = (_PLAN - {"bundle_directory"}) | _KEYS
    _require(set(request) == fields)
    selection = _select(catalog, request)
    _require(request["bundle_sha256"] == selection.sha256)
    folder = _folder(project, selection.sha256)
    values = {k: v for k, v in request.items() if k not in _KEYS}
    if request["profile"] != "core":
        values["training"] = request["profile"]
    values["bundle_directory"] = str(folder)
    if os.name == "nt":
        from .compute_download_windows import inventory

        with inventory(folder, selection) as (_, held):
            _require(held.keys() == {record["name"] for record in selection.records})
            return provision(project, "plan_setup", values)
    _check_dir(folder)
    return provision(project, "plan_setup", values)


def dispatch(project, operation, request):
    _require(operation in OPERATIONS)
    catalog = _embedded()
    if catalog is None and operation == "worker_offer":
        return {"available": False}
    _require(catalog is not None, "Use the offline folder for this build.")
    try:
        with _lock(project):
            if operation == "plan_downloaded":
                return _plan(project, request, catalog)
            return _offer(project, request, catalog, operation)
    except (OSError, HTTPException):
        raise bundle.BundleError(
            "Worker download stopped. Check connectivity and local storage."
        ) from None
