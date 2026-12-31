"""Fixed, offline compute-node programs. No local source files are needed at runtime.

The caller supplies a private, version-specific root, independently authenticated
manifest and base-interpreter digests, and (on verification) the previously saved
runtime digest. Run under the approved *base* Python with -I -B. The scripts share
the same validation code but the read-only verifier contains no installation path.
"""

from .compute_bundle import STARTUP_HOOKS, TRAINING_PINS, TRAINING_SCHEMA

_COMMON = (
    f"PINS = {TRAINING_PINS!r}\nHOOKS = {STARTUP_HOOKS!r}\nTRAINING = {TRAINING_SCHEMA!r}\n"
    + r"""
from collections import deque
from concurrent.futures import ThreadPoolExecutor
import fcntl
import hashlib
import json
import os
from pathlib import Path
import re
import signal
import stat
import sys

HEX = re.compile("[a-f0-9]{64}")
WHEEL = re.compile(r"([A-Za-z0-9][A-Za-z0-9_]*)-([A-Za-z0-9.]+(?:\+(?:cpu|cu126))?)-"
                   r"(?:[A-Za-z0-9_.]+-){2}"
                   r"[A-Za-z0-9_.]+\.whl")
ENGINE = "loci_engine-0.2.0-py3-none-any.whl"
OWNER = os.getuid()
BASE = Path(sys.executable)
MAX_INVENTORY = 64 << 20

# Re-exec the exact base with the venv's argv[0]. This avoids copying a binary
# dependent on libraries beside the base, and leaves no symlink in the inventory.
# -B prevents discovery, scheduler and worker calls from adding bytecode later.
LAUNCHER = ("#!" + str(BASE) + " -IBS\n"
            "import os, sys\n"
            "os.execv(sys.executable, [os.path.abspath(sys.argv[0]), '-IB', *sys.argv[1:]])\n"
            ).encode()


class Refusal(Exception):
    pass


def require(condition, message="Invalid offline worker files."):
    if not condition:
        raise Refusal(message)


def unique(pairs):
    obj = dict(pairs)
    require(len(obj) == len(pairs))
    return obj


def identity(info):
    return (info.st_dev, info.st_ino, info.st_mode, info.st_size,
            info.st_mtime_ns, info.st_ctime_ns, info.st_uid, info.st_nlink)


def directory(path, private=False):
    info = path.lstat()
    require(stat.S_ISDIR(info.st_mode) and info.st_uid == OWNER)
    require(not info.st_mode & (0o077 if private else 0o022))
    return info


def plain(path, limit, *, capture=False, base=False, size=None, scanned=None):
    before = path.lstat() if scanned is None else scanned
    require(stat.S_ISREG(before.st_mode) and not before.st_mode & 0o6022)
    require(before.st_uid in (0, OWNER) if base else
            before.st_uid == OWNER and before.st_nlink == 1)
    require(0 <= before.st_size <= limit and (size is None or size == before.st_size))
    with os.fdopen(os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK), "rb") as f:
        require(identity(before) == identity(os.fstat(f.fileno())))
        digest = hashlib.sha256()
        data = bytearray()
        remaining = before.st_size
        while remaining:
            chunk = f.read(min(remaining, 1 << 20))
            require(chunk)
            remaining -= len(chunk)
            digest.update(chunk)
            if capture:
                data.extend(chunk)
        require(not f.read(1) and identity(before) == identity(os.fstat(f.fileno())))
    require(identity(before) == identity(path.lstat()))
    return digest.hexdigest(), data


def platform_check():
    require(sys.platform == "linux" and os.uname().machine == "x86_64"
            and os.path.samefile("/proc/self/exe", BASE), "Unsupported compute node.")
    libc, version = os.confstr("CS_GNU_LIBC_VERSION").split()
    require(libc == "glibc", "Unsupported compute node.")
    return tuple(map(int, version.split(".")))


def validate_base(base_sha):
    require(HEX.fullmatch(base_sha) and sys.flags.isolated and sys.dont_write_bytecode
            and sys.prefix == sys.base_prefix and sys.implementation.name == "cpython"
            and (3, 11) <= sys.version_info[:2] <= (3, 13)
            and BASE.is_absolute() and BASE.resolve(strict=True) == BASE
            and re.fullmatch(r"/[A-Za-z0-9._/-]+", str(BASE))
            and plain(BASE, 256 << 20, base=True)[0] == base_sha,
            "Base Python identity mismatch.")


def manifest(root, manifest_sha, libc):
    digest, raw = plain(root / "manifest.json", 64 << 10, capture=True)
    require(digest == manifest_sha, "Bundle manifest identity mismatch.")
    doc = json.loads(raw.decode("utf-8"), object_pairs_hook=unique)
    require(type(doc) is dict)
    training = doc.get("schema") == TRAINING
    keys = {"schema", "python", "arch", "glibc", "engine_version", "wheels"}
    require(set(doc) == (keys | {"training"} if training else keys))
    if training:
        require(doc["training"] in PINS and doc["python"] == "3.13" and doc["glibc"] == "2.34")
    else:
        require(doc["schema"] == "loci.compute-bundle/v1")
    require(doc["engine_version"] == "0.2.0"
            and doc["arch"] == "x86_64"
            and doc["python"] == f"{sys.version_info.major}.{sys.version_info.minor}"
            and doc["glibc"] in ("2.28", "2.34")
            and tuple(map(int, doc["glibc"].split("."))) <= libc,
            "Incompatible worker bundle.")
    wheels = doc["wheels"]
    require(type(wheels) is list and 2 <= len(wheels) <= 128)
    if training:
        deps = [item for item in wheels if item["name"] != ENGINE]
        pin = json.dumps(deps, sort_keys=True, separators=(",", ":")).encode("ascii")
        require(hashlib.sha256(pin).hexdigest() == PINS[doc["training"]])
    folder = root / "wheels"
    directory(folder, private=True)
    names = []
    versions = {}
    total = 0
    for item in wheels:
        require(type(item) is dict and set(item) == {"name", "size", "sha256"})
        name, size = item["name"], item["size"]
        match = WHEEL.fullmatch(name)
        require(training or "+" not in name)
        require(match and len(name) <= 240 and HEX.fullmatch(item["sha256"])
                and type(size) is int and 0 < size <=
                (16 << 20 if name == ENGINE else (896 if training else 128) << 20))
        total += size
        dist = re.sub("_+", "-", match[1]).lower()
        require(total <= (4 << 30 if training else 512 << 20) and dist not in versions)
        versions[dist] = match[2]
        names.append(name)
    require(names == sorted(names) and ENGINE in names)
    if training:
        require(versions.get("torch") == "2.13.0+" + doc["training"])
    return wheels, versions, training


def bundle(root, manifest_sha, libc):
    wheels, versions, training = manifest(root, manifest_sha, libc)
    folder = root / "wheels"
    expected = {row["name"] for row in wheels}
    for path in folder.iterdir():
        require(path.name in expected)
        expected.remove(path.name)
    require(not expected)
    for item in wheels:
        digest, _ = plain(folder / item["name"], item["size"], size=item["size"])
        require(digest == item["sha256"], "Wheel identity mismatch.")
    return wheels, versions, training


def inventory(runtime, manifest_sha, base_sha, training, *, create=False):
    directory(runtime, private=True)
    marker = runtime / "inventory.json"
    rows = []
    files = size = 0
    pending = deque()

    def collect():
        name, mode, length, future = pending.popleft()
        digest, _ = future.result()
        rows.append([name, mode, length, digest])

    def walk(folder):
        nonlocal files, size
        before = directory(folder)
        with os.scandir(folder) as entries:
            for entry in entries:
                path = Path(entry.path)
                if path == marker:
                    continue
                name = str(path.relative_to(runtime))
                require(len(rows) + len(pending) < 120000 and len(name) <= 2048)
                info = path.lstat()
                mode = stat.S_IMODE(info.st_mode)
                if stat.S_ISDIR(info.st_mode):
                    rows.append([name, mode])
                    walk(path)
                else:
                    size += info.st_size
                    require(size <= (10 if training else 4) << 30)
                    # Bind the descriptor and closing path to this exact scan, including mode.
                    future = pool.submit(plain, path, 1 << 30, scanned=info)
                    pending.append((name, mode, info.st_size, future))
                    files += 1
                    if len(pending) == 8:
                        collect()
        while pending:
            collect()
        require(identity(before) == identity(folder.lstat()))

    # Overlap small file reads on shared storage. Bound work across the entire tree
    # and join readers before publishing, unlocking or removing an installation.
    with ThreadPoolExecutor(max_workers=4) as pool:
        walk(runtime)
    launcher = runtime / "bin/python"
    require(launcher.lstat().st_mode & stat.S_IXUSR
            and plain(launcher, 4096, capture=True)[1] == LAUNCHER
            and (runtime / "pyvenv.cfg").is_file(), "Installed worker changed.")
    document = {"schema": "loci.compute-inventory/v1", "manifest_sha256": manifest_sha,
                "base_python": str(BASE), "base_sha256": base_sha, "entries": sorted(rows)}
    data = json.dumps(document, sort_keys=True, separators=(",", ":")).encode("ascii")
    require(len(data) <= MAX_INVENTORY)
    digest = hashlib.sha256(data).hexdigest()
    if create:
        with marker.open("xb") as f:
            f.write(data)
            f.flush()
            os.fsync(f.fileno())
    require(stat.S_IMODE(marker.lstat().st_mode) == 0o600
            and plain(marker, MAX_INVENTORY)[0] == digest, "Installed worker changed.")
    return {"schema": "loci.compute-install/v1", "runtime_sha256": digest,
            "installed_bytes": size + len(data), "files": files + 1, "reused": not create}


def run(prepare):
    require(len(sys.argv) == (4 if prepare else 5))
    location, manifest_sha, base_sha = sys.argv[1:4]
    root = Path(location)
    require(HEX.fullmatch(manifest_sha) and re.fullmatch(r"/[A-Za-z0-9._/-]+", location)
            and len(root.parts) >= 4 and str(root.resolve(strict=True)) == location)
    validate_base(base_sha)
    libc = platform_check()
    info = directory(root, private=True)
    fd = os.open(root, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        require(os.path.samestat(info, os.fstat(fd)))
        try:
            mode = fcntl.LOCK_EX if prepare else fcntl.LOCK_SH
            fcntl.flock(fd, mode | fcntl.LOCK_NB)
        except OSError:
            raise Refusal("Worker directory lock unavailable.")
        require(os.path.samestat(info, directory(root, private=True)))
        for path in root.iterdir():
            require(path.name in {"manifest.json", "wheels", "runtime"},
                    "Unexpected or incomplete worker installation.")
        wheels, versions, training = bundle(root, manifest_sha, libc)
        runtime = root / "runtime"
        if os.path.lexists(runtime):
            receipt = inventory(runtime, manifest_sha, base_sha, training)
            if not prepare:
                require(receipt["runtime_sha256"] == sys.argv[4], "Installed worker changed.")
            return receipt
        require(prepare, "Verified worker is missing.")
        return prepare(root, wheels, versions, training, manifest_sha, base_sha, libc, fd)
    finally:
        os.close(fd)


def cancel(*_):
    raise Refusal("Worker preparation interrupted.")


def main(prepare):
    os.umask(0o077)
    try:
        for sig in (signal.SIGTERM, signal.SIGINT, signal.SIGHUP):
            signal.signal(sig, cancel)
        result = run(prepare)
        print(json.dumps(result, sort_keys=True, separators=(",", ":")))
    except Refusal as error:
        raise SystemExit(str(error)) from None
    except BaseException:
        raise SystemExit("Offline worker validation failed.") from None
"""
)

VERIFY_SCRIPT = _COMMON + "\nmain(None)\n"

INSTALL_SCRIPT = (
    _COMMON
    + r'''
try:
    import shutil
    import subprocess
    import tempfile
    import venv
    import zipfile
except ImportError:
    raise SystemExit("Worker preparation prerequisites unavailable.") from None


def check_space(root, wheels, training):
    expanded = count = 0
    for item in wheels:
        hook = HOOKS.get(item["name"]) if training else None
        with zipfile.ZipFile(root / "wheels" / item["name"]) as archive:
            require(0 < len(archive.infolist()) <= 32768)
            names = set()
            for entry in archive.infolist():
                name = entry.filename
                parts = name.removesuffix("/").split("/")
                kind = stat.S_IFMT(entry.external_attr >> 16)
                expanded += entry.file_size
                count += 1
                require(name == entry.orig_filename and name not in names and len(name) <= 1024
                        and name.isprintable() and "\\" not in name and ":" not in name
                        and all(part not in ("", ".", "..") for part in parts)
                        and (not name.endswith(".pth") or
                            (hook and name == hook[0] and entry.file_size == hook[1]
                             and hashlib.sha256(archive.read(entry)).hexdigest() == hook[2]))
                        and parts[-1] not in {"sitecustomize.py", "usercustomize.py"}
                        and kind in (0, stat.S_IFDIR if entry.is_dir() else stat.S_IFREG)
                        and not entry.flag_bits & 1
                        and entry.compress_type in (zipfile.ZIP_STORED, zipfile.ZIP_DEFLATED)
                        and expanded <= (9 if training else 2) << 30 and count <= 100000)
                names.add(name)
            require(not hook or hook[0] in names)
    needed = expanded + count * 8192 + (128 << 20)
    require(shutil.disk_usage(root).free >= needed, "Insufficient free space for worker.")


class WorkerEnvironment(venv.EnvBuilder):
    def setup_python(self, context):
        path = Path(context.bin_path) / "python"
        with path.open("xb") as stream:
            stream.write(LAUNCHER)
        path.chmod(0o700)

    def setup_scripts(self, context):
        # This environment is only used through the isolated module launcher.
        pass


SELF_TEST = r"""
from importlib.metadata import distributions
import json, re, sys

def check(value):
    if not value:
        raise SystemExit(1)

expected = json.loads(sys.argv[1])
check(sys.prefix == sys.argv[2] and sys.prefix != sys.base_prefix)
check(sys.flags.isolated and sys.dont_write_bytecode)
found = {}
for dist in distributions():
    name = re.sub("[-_.]+", "-", dist.metadata["Name"]).lower()
    check(name not in found and (name in expected or name in {"pip", "setuptools"}))
    found[name] = dist.version
check(all(found.get(name) == version for name, version in expected.items()))

from loci_engine import ENGINE_VERSION, remote_worker
check(ENGINE_VERSION == expected["loci-engine"])
try:
    remote_worker.run_manifest("invalid")
except remote_worker.RemoteWorkerError as error:
    check(str(error) == "Remote worker requires an absolute request.json path")
else:
    raise SystemExit(1)
"""


def disable_hooks(stage, wheels):
    # Do not invoke a freshly populated interpreter so long as any startup
    # directive is active. Only two byte-exact hooks are allowed in these pins.
    site = stage / "lib/python3.13/site-packages"
    directory(site)
    disabled = stage / "disabled-startup"
    disabled.mkdir(mode=0o700)
    expected = {HOOKS[item["name"]][0]: HOOKS[item["name"]][1:]
                for item in wheels if item["name"] in HOOKS}
    require({p.name for p in site.glob("*.pth")} == set(expected))
    for name, (size, sha) in expected.items():
        path = site / name
        require(plain(path, size, size=size)[0] == sha)
        path.rename(disabled / (name + ".disabled"))
    require(not any(site.glob("*.pth")))


def build(stage, temp, root, wheels, versions, training):
    WorkerEnvironment().create(stage)
    # CPython creates this alias on 64-bit Linux even with symlinks=False.
    alias = stage / "lib64"
    if alias.is_symlink():
        require(os.readlink(alias) == "lib")
        alias.unlink()
        alias.mkdir()
    launcher = stage / "bin/python"
    env = {"PATH": "/usr/bin:/bin", "HOME": str(temp), "TMPDIR": str(temp),
           "PIP_CONFIG_FILE": os.devnull, "OPENBLAS_NUM_THREADS": "1", "OMP_NUM_THREADS": "1"}

    def execute(reason, *args, help_check=False):
        require(plain(launcher, len(LAUNCHER), capture=True)[1] == LAUNCHER)
        with tempfile.TemporaryFile(dir=temp) as output:
            child = subprocess.Popen([launcher, *args], env=env, cwd=temp, start_new_session=True,
                                     stdin=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                                     stdout=output if help_check else subprocess.DEVNULL)
            try:
                require(child.wait(timeout=600) == 0, reason)
            finally:
                if child.poll() is None:
                    try:
                        os.killpg(child.pid, signal.SIGKILL)
                    except ProcessLookupError:
                        pass
                    child.wait()
            if help_check:
                output.seek(0)
                data = output.read(65537)
                require(len(data) <= 65536 and b"remote-worker" in data and b"--request" in data,
                        reason)

    # Check isolation before allowing ensurepip to write anything.
    execute("Cannot isolate base Python.", "-c",
            "import sys; sys.exit(sys.prefix != sys.argv[1] or sys.prefix == sys.base_prefix)",
            str(stage))
    execute("Offline pip bootstrap failed.", "-m", "ensurepip")
    requirements = temp / "wheels.txt"
    with requirements.open("x", encoding="ascii") as stream:
        for item in wheels:
            uri = (root / "wheels" / item["name"]).as_uri()
            stream.write(uri + " --hash=sha256:" + item["sha256"] + "\n")
    pip = ("-m", "pip", "--isolated", "--no-input", "--no-cache-dir",
           "--disable-pip-version-check")
    execute("Offline wheel installation failed.", *pip, "install", "--no-index", "--no-deps",
            "--no-compile", "--only-binary=:all:", "--force-reinstall", "--require-hashes",
            "--no-warn-script-location", "-r", requirements)
    if training:
        disable_hooks(stage, wheels)
    execute("Offline worker dependencies failed.", *pip, "check")
    # Discard pip's entry-point wrappers. Their shebangs refer to the staging
    # path, and this worker only supports the module interface via bin/python.
    for path in launcher.parent.iterdir():
        if path != launcher:
            require(stat.S_ISREG(path.lstat().st_mode))
            path.unlink()
    execute("Worker self-test failed.", "-c", SELF_TEST, json.dumps(versions), str(stage))
    execute("Worker CLI self-test failed.", "-m", "loci_engine.research_cli",
            "remote-worker", "--help", help_check=True)


def prepare(root, wheels, versions, training, manifest_sha, base_sha, libc, fd):
    check_space(root, wheels, training)
    with tempfile.TemporaryDirectory(prefix=".install-", dir=root) as scratch:
        scratch = Path(scratch)
        stage = scratch / "runtime"
        build(stage, scratch, root, wheels, versions, training)
        receipt = inventory(stage, manifest_sha, base_sha, training, create=True)
        validate_base(base_sha)
        bundle(root, manifest_sha, libc)
        require(os.path.samestat(os.fstat(fd), directory(root, private=True)))
        require(not os.path.lexists(root / "runtime"), "Worker destination already exists.")
        # Same filesystem, under the root lock. rename cannot replace a populated
        # directory. No later cleanup targets the published runtime.
        os.rename(stage, "runtime", dst_dir_fd=fd)
        os.fsync(fd)
    return receipt


main(prepare)
'''
)
