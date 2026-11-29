"""Measure the native CytAssist path or exercise cancellation over worker stdio."""

import argparse
import json
import os
import platform
import resource
import select
import sqlite3
import subprocess
import sys
import tempfile
import time
import tracemalloc
from contextlib import closing
from pathlib import Path
from threading import Event, Thread

import h5py
from cytassist_oracle import FEATURES, FILES, PRIMARY, REFERENCE, sha256
from loci_engine import research_rpc
from loci_engine.research_cytassist import MAX_CATALOG_BYTES, ROLE_LIMITS
from loci_engine.research_project import ResearchProject

MIB = 1 << 20


def prepare(root, temporary):
    project = ResearchProject.create(temporary / "Resources.loci-study", "CytAssist resource QA")
    requests = []
    dimensions = []
    for index, reference in enumerate(REFERENCE, 1):
        paths = {role: root / f"section-{index}" / name for role, name in FILES.items()}
        hashes = {role: sha256(path) for role, path in paths.items()}
        assert tuple(hashes.values()) == reference["sha256"]
        image = project.register_source(
            paths["hires_image"], hashes["hires_image"], {"format": "PNG"}
        )
        paths["scalefactors"] = paths.pop("scale_factors")
        requests.append(
            {
                "project": str(project.root),
                "source_id": image["id"],
                "library_id": f"CytAssist_FFPE_Mouse_Brain_Rep{index}",
                "section_id": f"section-{index}",
                "sample_id": f"Coronal section {index}",
                "space_ranger_version": "2.0.0",
                **{f"{role}_path": str(paths[role]) for role in ROLE_LIMITS},
            }
        )
        with h5py.File(paths["matrix"], "r") as file, paths["positions"].open("rb") as rows:
            shapes = file["matrix/shape"][:]
            dimensions.append(
                {
                    "section": index,
                    "features": int(shapes[0]),
                    "filtered_observations": int(shapes[1]),
                    "nnz": file["matrix/data"].shape[0],
                    "position_rows": sum(1 for _ in rows) - 1,
                    "hires_wh": reference["size"],
                    "input_sha256": hashes,
                }
            )
    return project, requests, dimensions


def rss_peak_bytes():
    return resource.getrusage(resource.RUSAGE_SELF).ru_maxrss * (
        1 if sys.platform == "darwin" else 1024
    )


def current_rss_bytes():
    return 1024 * int(
        subprocess.check_output(["ps", "-o", "rss=", "-p", str(os.getpid())], text=True).strip()
    )


def measured_run(project, requests, dimensions, trace):
    # Initialize the research stack before baseline. Close the project session
    # before the cold-open phase, with no verified-input memo entries for it.
    def call(action, **request):
        return research_rpc.dispatch_research("research_cytassist_" + action, request)

    call("list", project=str(project.root))
    stages = {}
    if trace:
        tracemalloc.start(1)

    def stage(name, run):
        samples = []
        if trace:
            tracemalloc.reset_peak()
            baseline = tracemalloc.get_traced_memory()[0]
            started = time.perf_counter()
            result = run()
            current, peak = tracemalloc.get_traced_memory()
            elapsed = time.perf_counter() - started
        else:
            baseline = current_rss_bytes()
            stop = Event()
            sampling_errors = []

            def sample():
                try:
                    while not stop.wait(0.025):
                        samples.append(current_rss_bytes())
                except (OSError, ValueError, subprocess.SubprocessError) as exc:
                    sampling_errors.append(exc)

            sampler = Thread(target=sample)
            sampler.start()
            started = time.perf_counter()
            try:
                result = run()
            finally:
                elapsed = time.perf_counter() - started
                stop.set()
                sampler.join()
            if sampling_errors:
                raise sampling_errors[0]
            assert samples, f"No periodic RSS sample during {name}"
            current = current_rss_bytes()
            peak = max([baseline, current, *samples])
        stages[name] = {
            "elapsed_s": elapsed,
            "baseline_bytes": baseline,
            "peak_bytes": peak,
            "peak_minus_baseline_bytes": peak - baseline,
            "end_bytes": current,
        }
        if trace:
            assert peak - baseline < 256 * MIB
        else:
            stages[name].update(periodic_samples=len(samples), lifetime_hwm_bytes=rss_peak_bytes())
        return result

    sections = [
        stage(f"import_section_{i}", lambda req=req: call("import", **req)["section"])
        for i, req in enumerate(requests, 1)
    ]
    research_rpc._ACTIVE.close()
    research_rpc._ACTIVE = None

    def browse(feature):
        totals = [0, 0]
        # Same page size the renderer requests, alternating independent section
        # identities at each offset with one feature shared across the panes.
        for offset in range(0, max(section["position_count"] for section in sections), 1000):
            for i, section in enumerate(sections):
                if offset >= section["position_count"]:
                    continue
                result = call(
                    "gene",
                    project=str(project.root),
                    id=section["id"],
                    feature_id=feature,
                    offset=offset,
                    limit=1000,
                )
                assert result["total"] == section["position_count"]
                assert (
                    result["section_id"] == section["section_id"]
                    and result["feature_id"] == feature
                )
                totals[i] += sum(row["umi"] or 0 for row in result["rows"])
                assert all(
                    (row["state"] == "measured") == (row["umi"] is not None)
                    for row in result["rows"]
                )
                if result["next_offset"] is None:
                    assert totals[i] == result["summary"]["total_umi"]
        return totals

    def reopen():
        got = call("list", project=str(project.root))["sections"]
        assert sorted(got, key=lambda section: section["id"]) == sorted(
            sections, key=lambda s: s["id"]
        )
        return browse(PRIMARY)

    assert stage("cold_reopen_and_browse", reopen) == [104724, 64296]
    results = stage(
        "repeated_feature_switches",
        lambda: [browse(feature) for feature in [*FEATURES, PRIMARY]],
    )
    assert results[0] == results[-1] == [104724, 64296]
    if trace:
        tracemalloc.stop()
    with closing(sqlite3.connect(project.database)) as db:
        for dimension, section in zip(dimensions, sections, strict=True):
            catalog_bytes = db.execute(
                "SELECT length(payload) FROM cytassist_blocks WHERE section=? AND stripe=-1",
                (section["id"],),
            ).fetchone()[0]
            assert catalog_bytes <= MAX_CATALOG_BYTES
            # Sparse blocks store 8 bytes (column/count) per entry after the
            # little-endian uint32 pointer vector for each feature group.
            stripes = db.execute(
                """SELECT sum(length(payload)) FROM cytassist_blocks
                WHERE section=? AND stripe>=0 GROUP BY stripe ORDER BY stripe""",
                (section["id"],),
            ).fetchall()
            groups = (dimension["features"] + 127) // 128
            stripe_entries = [
                (size - 4 * (dimension["features"] + groups)) // 8 for (size,) in stripes
            ]
            assert sum(stripe_entries) == dimension["nnz"] and max(stripe_entries) <= 512_000
            dimension.update(catalog_bytes=catalog_bytes, max_stripe_entries=max(stripe_entries))
    return {
        "schema": "loci.cytassist-source-resources/v1",
        "mode": "tracemalloc" if trace else "RSS",
        "environment": {
            "platform": platform.platform(),
            "python": platform.python_version(),
            "h5py": h5py.__version__,
            "hdf5": h5py.version.hdf5_version,
        },
        "peak_definition": (
            "Tracemalloc peak live traced bytes; baseline = traced live bytes at phase start."
            if trace
            else "Peak process RSS sampled every 25 ms plus ps time, including phase boundaries. "
            "OS process-lifetime RSS high-water mark reported separately."
        ),
        "stages": stages,
        "dimensions": dimensions,
        "switch_totals": results,
    }


def cancellation_run(command, project, first, temporary):
    # Worker stdio matches the native shell. Observe a nonempty rollback journal
    # before canceling to ensure the operation wrote inside a transaction.
    with (
        tempfile.TemporaryFile() as stderr,
        subprocess.Popen(
            command,
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=stderr,
            text=True,
            bufsize=1,
        ) as process,
    ):

        def send(action, **params):
            process.stdin.write(
                json.dumps(
                    {
                        "id": action,
                        "method": "research_cytassist_" + action,
                        "params": params,
                    }
                )
                + "\n"
            )
            process.stdin.flush()

        def read():
            if not select.select([process.stdout], [], [], 30)[0]:
                raise TimeoutError("No worker response")
            return json.loads(process.stdout.readline())

        try:
            send("list", project=str(project.root))
            assert read()["result"]["sections"] == []
            marker = temporary / "active-import"
            marker.mkdir()
            send("import", **first, _cancel_marker=str(marker))
            journal = project.database.with_name(project.database.name + "-journal")
            deadline = time.monotonic() + 20
            while time.monotonic() < deadline:
                try:
                    if journal.stat().st_size > 0:
                        break
                except FileNotFoundError:
                    pass
                time.sleep(0.001)
            else:
                raise AssertionError("Did not observe an in-progress import transaction")
            started = time.perf_counter()
            marker.rmdir()
            reply = read()
            cancel_ms = 1000 * (time.perf_counter() - started)
            assert reply["error"] == {
                "type": "CytAssistCancelled",
                "message": "CytAssist operation canceled.",
            }
            send("list", project=str(project.root))
            assert read()["result"]["sections"] == []
            with closing(sqlite3.connect(project.database)) as db:
                assert (
                    db.execute(
                        "SELECT name FROM sqlite_schema WHERE name LIKE 'cytassist_%'"
                    ).fetchall()
                    == []
                )
            send("import", **first)
            imported = read()["result"]["section"]
            # A queued/stale page with a revoked marker must not read or
            # reply with expression values, and the next read remains usable.
            page = {
                "project": str(project.root),
                "id": imported["id"],
                "feature_id": PRIMARY,
                "offset": 0,
                "limit": 1000,
            }
            send("gene", **page, _cancel_marker=str(marker))
            assert read()["error"]["type"] == "CytAssistCancelled"
            send("gene", **page)
            assert read()["result"]["summary"]["total_umi"] == 104724
            return {
                "mode": "worker stdio",
                "cancel_ack_ms": cancel_ms,
                "journal_was_nonempty": True,
                "rollback_clean": True,
                "retry_and_current_page_passed": True,
            }
        finally:
            process.stdin.close()
            process.wait(timeout=20)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("fixture_root", type=Path)
    parser.add_argument("--mode", required=True, choices=["trace", "rss", "cancel"])
    parser.add_argument("--worker-executable", type=Path, help="Frozen worker for cancel mode")
    args = parser.parse_args()
    with tempfile.TemporaryDirectory(prefix="loci-cytassist-resource-") as tmp:
        temporary = Path(tmp).resolve()
        project, requests, dimensions = prepare(args.fixture_root.resolve(strict=True), temporary)
        if args.mode == "cancel":
            command = (
                [str(args.worker_executable.resolve(strict=True))]
                if args.worker_executable
                else [sys.executable, "-m", "loci_engine.worker"]
            )
            result = cancellation_run(command, project, requests[0], temporary)
        else:
            result = measured_run(project, requests, dimensions, args.mode == "trace")
    print(json.dumps(result, indent=2, sort_keys=True))


if __name__ == "__main__":
    main()
