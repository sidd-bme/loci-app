"""Compare two trusted, same-build frozen workers on macOS without launching Electron.

Run with the engine's bundle environment. Supply --full and --core worker directories,
--app pointing to the core Loci.app, --source-commit, --output (a new directory)
and optionally --pack pointing to the compressed full worker. Only comparison.json
is retained. These worker snapshots do not measure UI or cold-disk latency.
"""

from __future__ import annotations

import argparse
import base64
import hashlib
import io
import json
import marshal
import os
import platform
import re
import select
import stat
import subprocess
import sys
import tempfile
import time
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager, nullcontext
from pathlib import Path, PureWindowsPath

import numpy as np
import tifffile
from PIL import Image

SHAPE = (37, 61)
SELECTION = {"x": 0, "y": 0, "width": 61, "height": 37, "c": 0, "t": 0, "z": 0, "level": 0}
RECIPE = {"segmentation": {"method": "components", "threshold": 200}, "measurement_channels": [1]}
MAX_REPLY = 2 * 1024**2
RPC_TIMEOUT = 90


def require(condition, message):
    if not condition:
        raise ValueError(message)


def sha(path):
    require(stat.S_ISREG(path.lstat().st_mode), "Expected a plain file")
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def directory(path):
    require(stat.S_ISDIR(path.lstat().st_mode), "Expected a plain directory")
    return path.resolve(strict=True)


def tree_size(root):
    """Count each inode once per tree, even when two entries are hard links."""
    seen = set()
    pending = [directory(root)]
    logical = allocated = files = links = 0
    while pending:
        path = pending.pop()
        info = path.lstat()
        key = (info.st_dev, info.st_ino)
        if key in seen:
            continue
        seen.add(key)
        allocated += info.st_blocks * 512
        if stat.S_ISDIR(info.st_mode):
            pending.extend(path.iterdir())
        elif stat.S_ISLNK(info.st_mode):
            links += 1
        elif stat.S_ISREG(info.st_mode):
            files += 1
            logical += info.st_size
        else:
            raise ValueError("Unexpected special file in package")
    return {"logical_bytes": logical, "allocated_bytes": allocated, "files": files, "links": links}


def estimates(app, embedded, full, pack=None):
    result = {}
    for metric in ("logical_bytes", "allocated_bytes"):
        shell = app[metric] - embedded[metric]
        require(shell > 0 and full[metric] > 0, "Invalid package sizes")
        baseline = shell + full[metric]
        saving = baseline - app[metric]
        both = app[metric] + full[metric]
        result[metric] = {
            "app_shell": shell,
            "full_replacing_core": baseline,
            "core_saving": saving,
            "core_saving_percent": round(100 * saving / baseline, 3),
            "meets_25_percent_target": 4 * saving >= baseline,
            "core_plus_full": both,
            "core_plus_full_and_cached_pack": both + pack[metric] if pack else None,
        }
    return result


def code_digest(code):
    # These inputs are the trusted, locally built Python modules only. Marshal v4
    # stores object references whose order can depend on interning at build time.
    # Re-encode the entire code object without reference sharing, including
    # constants, names, bytecode, filenames, exception tables and line numbers.
    return hashlib.sha256(marshal.dumps(code, 2)).digest()


def frozen_code(executable):
    """Hash the same application code independently of signing and third-party modules."""
    from PyInstaller.archive.readers import CArchiveReader

    package = CArchiveReader(str(executable))
    archive = package.open_embedded_archive("PYZ.pyz")
    names = sorted(n for n in archive.toc if n == "loci_engine" or n.startswith("loci_engine."))
    require(
        "loci_engine.worker" in names and "loci_engine.capabilities" in names,
        "Worker lacks the module inventory",
    )
    digest = hashlib.sha256(package.extract("loci_engine_entry"))
    for name in names:
        digest.update(name.encode() + b"\0")
        digest.update(code_digest(archive.extract(name)))
    return {
        "sha256": digest.hexdigest(),
        "module_count": len(names),
        "module_encoding": "CPython marshal v2, entry point raw",
    }


def fixture(path):
    raw = np.zeros((2, *SHAPE), dtype="<u2")
    raw[0, 3:9, 4:16] = 300
    raw[0, 19:30, 23:46] = 900
    raw[1] = 1000 + np.arange(raw[0].size, dtype="<u2").reshape(SHAPE)
    tifffile.imwrite(
        path,
        raw,
        ome=True,
        photometric="minisblack",
        software="Loci QA",
        metadata={
            "axes": "CYX",
            "Channel": {"Name": ["Mask", "Signal"]},
            "UUID": "87fe96a4-ccfe-4a24-85c1-100515c9361c",
            "Creator": "Loci QA",
        },
    )
    np.testing.assert_array_equal(tifffile.imread(path), raw, strict=True)
    return sha(path)


def check_numbers(saved, source, job_id):
    result, rows, job = saved["result"], saved["measurements"], saved["job"]
    expected = np.zeros(SHAPE, dtype="<u4")
    expected[3:9, 4:16] = 1
    expected[19:30, 23:46] = 2
    encoded = io.BytesIO()
    np.save(encoded, expected, allow_pickle=False)
    digest = hashlib.sha256(encoded.getvalue()).hexdigest()
    labels = result["arrays"]["labels"]
    require(
        job["state"] == "succeeded"
        and job["id"] == job_id
        and job["result_ids"] == [result["id"]]
        and result["source_id"] == source["id"]
        and result["source_sha256"] == source["sha256"]
        and labels["sha256"] == digest
        and labels["dtype"] == "uint32"
        and labels["shape"] == list(SHAPE)
        and result["object_count"] == len(rows) == 2,
        "Native label grid, source or job binding mismatch",
    )
    # Closed-form rectangle areas, YX centres and sums over the original second plane.
    for row, (label, count, centre, total) in zip(
        rows, [(1, 72, [5.5, 9.5], 96840), (2, 253, [24.0, 34.0], 631994)], strict=True
    ):
        require(
            row["label"] == label
            and row["index_axes"] == "YX"
            and row["centroid_index"] == centre
            and row["voxel_count"] == row["measure"] == count
            and row["measure_unit"] == "pixel^2"
            and set(row["intensity"]) == {"2: Signal"}
            and row["intensity"]["2: Signal"]["sum"] == total
            and row["intensity"]["2: Signal"]["mean"] == total / count,
            "Native CPU measurements differ from the synthetic geometry or second channel",
        )
    canonical = json.dumps(rows, sort_keys=True, separators=(",", ":"), allow_nan=False)
    return {
        "labels_npy_sha256": digest,
        "measurements_sha256": hashlib.sha256(canonical.encode()).hexdigest(),
        "objects": len(rows),
        "foreground_pixels": int(np.count_nonzero(expected)),
        "signal_sums_by_label": {
            str(row["label"]): row["intensity"]["2: Signal"]["sum"] for row in rows
        },
    }


def _exchange(process, method, payload):
    process.stdin.write(payload)
    process.stdin.flush()
    if sys.platform == "win32":
        # select() on Windows handles sockets, not the frozen worker's stdio.
        reply = process.stdout.readline(MAX_REPLY + 1)
        require(reply.endswith(b"\n") and len(reply) <= MAX_REPLY, f"Invalid response to {method}")
        return reply
    reply = bytearray()
    deadline = time.monotonic() + RPC_TIMEOUT
    while not reply.endswith(b"\n"):
        remaining = deadline - time.monotonic()
        if remaining <= 0 or not select.select([process.stdout], [], [], remaining)[0]:
            raise TimeoutError(f"Worker did not complete {method}")
        chunk = os.read(process.stdout.fileno(), 65536)
        require(chunk and len(reply) + len(chunk) <= MAX_REPLY, f"Invalid response to {method}")
        reply.extend(chunk)
    return reply


def rpc(process, method, **params):
    # Exactly one outstanding request and bounded response per worker.
    request = {"id": method, "method": method, "params": params}
    payload = json.dumps(request).encode() + b"\n"
    if sys.platform == "win32":
        with ThreadPoolExecutor(max_workers=1) as pool:
            pending = pool.submit(_exchange, process, method, payload)
            try:
                reply = pending.result(timeout=RPC_TIMEOUT)
            except TimeoutError as exc:
                raise TimeoutError(f"Worker did not complete {method}") from exc
            finally:
                # Release blocked pipe I/O before the executor joins its thread.
                if not pending.done() and process.poll() is None:
                    process.kill()
                    process.wait(timeout=15)
    else:
        reply = _exchange(process, method, payload)
    response = json.loads(reply)
    require(
        response.get("id") == method
        and "error" not in response
        and isinstance(response.get("result"), dict),
        f"Worker failed {method}",
    )
    return response["result"]


def _worker_environment(root):
    env = {
        "PATH": "/usr/bin:/bin",
        "HOME": str(root),
        "TMPDIR": str(root),
        "LOCI_MODEL_HOME": str(root / "models"),
        "PYTHONDONTWRITEBYTECODE": "1",
        "HF_HUB_OFFLINE": "1",
        "TRANSFORMERS_OFFLINE": "1",
        "ORT_DISABLE_TELEMETRY": "1",
    }
    if sys.platform == "win32":
        system = PureWindowsPath(os.environ.get("SYSTEMROOT", ""))
        require(system.is_absolute() and len(system.drive) == 2, "Expected local SystemRoot")
        system32 = system / "System32"
        for folder in ("Roaming", "Local", "tmp", "cache"):
            (root / folder).mkdir()
        env.update(
            SystemRoot=str(system),
            WINDIR=str(system),
            PATH=f"{system32};{system};{system32 / 'Wbem'}",
            USERPROFILE=str(root),
            APPDATA=str(root / "Roaming"),
            LOCALAPPDATA=str(root / "Local"),
            TEMP=str(root / "tmp"),
            TMP=str(root / "tmp"),
            TMPDIR=str(root / "tmp"),
            XDG_CACHE_HOME=str(root / "cache"),
            PYTHONUTF8="1",
        )
    return env


@contextmanager
def worker(command, root):
    start = time.perf_counter_ns()
    profile = (
        tempfile.TemporaryDirectory(dir=root) if sys.platform == "win32" else nullcontext(root)
    )
    with (
        profile as home,
        subprocess.Popen(
            command,
            cwd=root,
            env=_worker_environment(Path(home)),
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,
        ) as process,
    ):
        try:
            yield process, start
            process.stdin.close()
            require(process.wait(timeout=15) == 0, "Worker exited abnormally")
        finally:
            if process.poll() is None:
                process.kill()
                process.wait(timeout=15)


def rss(process):
    kib = subprocess.check_output(["/bin/ps", "-o", "rss=", "-p", str(process.pid)], timeout=10)
    require(int(kib) > 0 and process.poll() is None, "Idle worker RSS unavailable")
    return int(kib) * 1024


def observe(command, root, image, digest, variant):
    # Keep the baseline ps call and capability probe out of the first-image timing.
    with worker(command, root) as (process, start):
        health = rpc(process, "health")
        startup = time.perf_counter_ns() - start
        idle = rss(process)
        inventory = rpc(process, "capability_inventory")
        require(
            health["status"] == "ready"
            and inventory["schema"] == "loci.capability-inventory/v1"
            and inventory["target"] == "local"
            and inventory["variant"] == variant
            and inventory["engine_version"] == health["engine_version"],
            f"Expected a ready local {variant} worker",
        )
    study = str(root / "test.loci-study")
    with worker(command, root) as (process, start):
        rpc(process, "research_create", path=study, title="Worker comparison")
        opening = time.perf_counter_ns()
        (source,) = rpc(
            process, "research_import", project=study, kind="files", paths=[str(image)]
        )["sources"]
        require(source["sha256"] == digest, "Unexpected fixture identity")
        defaults = rpc(
            process,
            "research_execute",
            project=study,
            operation="viewer_defaults",
            request={"source_id": source["id"], "auto": True},
        )
        tile = rpc(
            process,
            "research_execute",
            project=study,
            operation="viewer_tile",
            request={
                "source_id": source["id"],
                "selection": SELECTION,
                "channels": defaults["channels"],
            },
        )
        end = time.perf_counter_ns()
        opened = rss(process)
        require(
            defaults["source_sha256"] == tile["source_sha256"] == digest
            and tile["selection"] == SELECTION,
            "First tile source or selection mismatch",
        )
        prefix = "data:image/png;base64,"
        require(tile["image"].startswith(prefix), "Missing native PNG tile")
        png = base64.b64decode(tile["image"][len(prefix) :], validate=True)
        with Image.open(io.BytesIO(png), formats=["PNG"]) as display:
            require(display.size == SHAPE[::-1], "Unexpected tile dimensions")
            rgb = display.convert("RGB").tobytes()
        # Auto range 0..900 on channel 0 maps the native 300 and 900 to 85 and 255.
        expected = np.zeros((*SHAPE, 3), dtype=np.uint8)
        expected[3:9, 4:16] = 85
        expected[19:30, 23:46] = 255
        require(rgb == expected.tobytes(), "Unexpected first tile pixels")
        job = rpc(
            process,
            "research_submit",
            project=study,
            operation="run_recipe",
            request_key="worker-pair",
            request={"source_id": source["id"], "selection": SELECTION, "recipe": RECIPE},
        )
        saved = rpc(process, "research_run", project=study, job_id=job["id"])
        numbers = check_numbers(saved, source, job["id"])
    require(sha(image) == digest, "Worker changed the synthetic fixture")
    return {
        "variant": inventory["variant"],
        "engine_version": inventory["engine_version"],
        "start_to_health_ms": startup / 1e6,
        "idle_after_health_rss_bytes": idle,
        "start_to_first_tile_ms": (end - start) / 1e6,
        "import_to_first_tile_ms": (end - opening) / 1e6,
        "idle_after_tile_rss_bytes": opened,
        "numerical_check": {**numbers, "tile_rgb_sha256": hashlib.sha256(rgb).hexdigest()},
    }


def app_identity(resources, expected):
    file = resources / "loci-build-identity.json"
    info = file.lstat()
    require(stat.S_ISREG(info.st_mode) and info.st_size <= 16384, "Invalid build identity file")
    identity = json.loads(file.read_bytes())
    require(
        re.fullmatch("[0-9a-f]{40}", expected)
        and identity["sourceRevision"] == expected
        and identity["schema"] == "loci.development-build/v1"
        and identity["sourceDirty"] is False
        and re.fullmatch("[0-9a-f]{40}", identity["sourceTree"])
        and type(identity["buildNumber"]) is int
        and 0 < identity["buildNumber"] <= 9999,
        "Expected a clean core app from the supplied full source commit",
    )
    return {
        key: identity[key] for key in ("sourceRevision", "sourceTree", "sourceDirty", "buildNumber")
    }


def compare(args):
    app = directory(args.app)
    contents = directory(app / "Contents")
    resources = directory(contents / "Resources")
    build = app_identity(resources, args.source_commit)
    roots = {
        "full": directory(args.full),
        "core": directory(args.core),
        "embedded": directory(resources / "loci-engine"),
    }
    require(
        not roots["full"].is_relative_to(app) and roots["full"] != roots["core"],
        "Expected a distinct full worker outside the core app",
    )
    output = args.output.absolute()
    require(
        not os.path.lexists(output)
        and all(not output.resolve().is_relative_to(folder) for folder in (app, *roots.values())),
        "Choose a fresh output outside all input packages",
    )
    files = {key: root / "loci-engine" for key, root in roots.items()}
    files.update(
        app=directory(contents / "MacOS") / "Loci",
        asar=resources / "app.asar",
        identity=resources / "loci-build-identity.json",
    )
    hashes = {key: sha(file) for key, file in files.items()}
    code = frozen_code(files["core"])
    for key in ("full", "embedded"):
        if hashes[key] != hashes["core"]:
            require(frozen_code(files[key]) == code, "Different embedded Loci worker code")
    sizes = {key: tree_size(root) for key, root in {**roots, "app": app}.items()}
    pack = None
    if args.pack:
        checksum = sha(args.pack)
        info = args.pack.lstat()
        require(info.st_size > 0, "Empty worker pack")
        pack = {
            "logical_bytes": info.st_size,
            "allocated_bytes": info.st_blocks * 512,
            "sha256": checksum,
        }
    output.mkdir(mode=0o700, parents=True)
    runs = {}
    with tempfile.TemporaryDirectory(dir=output) as scratch:
        temp = Path(scratch).resolve()
        image = temp / "worker.ome.tif"
        digest = fixture(image)
        for variant in ("full", "core"):
            home = temp / variant
            home.mkdir(mode=0o700)
            runs[variant] = observe([str(files[variant])], home, image, digest, variant)
        if roots["embedded"] != roots["core"]:
            home = temp / "embedded"
            home.mkdir(mode=0o700)
            with worker([str(files["embedded"])], home) as (process, _):
                inventory = rpc(process, "capability_inventory")
                require(
                    inventory["variant"] == "core"
                    and inventory["engine_version"] == runs["core"]["engine_version"],
                    "The app does not contain the matching core worker",
                )
    for key in ("engine_version", "numerical_check"):
        require(runs["full"][key] == runs["core"][key], f"Worker {key} mismatch")
    require(
        all(sha(file) == hashes[key] for key, file in files.items()), "Package changed during QA"
    )
    report = {
        "schema": "loci.worker-comparison/v1",
        "build": build,
        "host": {
            "platform": sys.platform,
            "macos": platform.mac_ver()[0],
            "arch": platform.machine(),
        },
        "sha256": hashes,
        "shared_frozen_loci_code": code,
        "driver_sha256": sha(Path(__file__)),
        "fixture": {
            "sha256": digest,
            "axes": "CYX",
            "shape": [2, *SHAPE],
            "dtype": "uint16",
            "selection": SELECTION,
            "recipe": RECIPE,
        },
        "observed": {"trees": sizes, "workers": runs, "compressed_worker_pack": pack},
        "estimated": estimates(sizes["app"], sizes["embedded"], sizes["full"], pack),
        "limits": [
            "Full then core. Each uses separate fresh processes for health and imaging.",
            "First image ends at the native tile response. No disk cache flush or GUI timing.",
            "Idle RSS is one ps snapshot for the worker after the named reply.",
            "Logical bytes count plain file data. Each tree counts each inode once.",
            "Allocation sums st_blocks times 512 for files, directories and links.",
            "Estimates assume unchanged shell and allocation. Clones can share storage.",
            "No installer, cache or peak scratch use was measured.",
            "Pack bytes describe the supplied file only. No transfer or signature test.",
            "The app supplies source identity. Matching code leaves build provenance unverified.",
            "Synthetic engineering comparison only. No biological validation.",
        ],
    }
    pending = output / ".comparison.tmp"
    with pending.open("x") as stream:
        json.dump(report, stream, indent=2, allow_nan=False)
        stream.write("\n")
        stream.flush()
        os.fsync(stream.fileno())
    pending.replace(output / "comparison.json")
    return report


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    for option in ("full", "core", "app", "output", "pack"):
        parser.add_argument("--" + option, type=Path, required=option != "pack")
    parser.add_argument("--source-commit", required=True)
    args = parser.parse_args(argv)
    if sys.platform != "darwin":
        parser.error("This driver measures macOS workers only")
    report = compare(args)
    print(json.dumps({"build": report["build"], "estimated": report["estimated"]}))


if __name__ == "__main__":
    main()
