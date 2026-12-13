"""Opt-in packaged recovery QA on two crops of public BBBC039 training A18_s1.

Use the classical-recovery config and a separately approved free PBS Pro queue.
LOCI_REMOTE_QA_CONFIG=/private/config.json LOCI_REMOTE_QA_APPROVED_QUEUE=QUEUE \
  python scripts/qa/remote_plate.py --resources APP/Contents/Resources \
  --source-commit FULL_SHA --output FRESH_DIRECTORY --submit
To continue the exact same case, keep all inputs and add --resume. Never point
this at an existing user study. This is a transfer and analysis consistency
test using related fields, not a biological accuracy test.
"""

from __future__ import annotations

import argparse
import hashlib
import io
import json
import os
import re
import runpy
import sqlite3
import time
import uuid
from dataclasses import dataclass
from pathlib import Path
from time import sleep

import numpy as np
import tifffile

if __package__:
    from .bbbc013_plate_channels import native, sha
else:
    from bbbc013_plate_channels import native, sha

SOURCE = "c118bfba48188ad76d17c36135384f7658bf98c4399d97a037b3cd0623ce78ff"
ANCHOR = (13, 3476, 4413713, "e22fb8f7eb180d0fbc849fb510209107b2b680a1120317315d6ddfa2b140b468")
CPU = {"cpus": 1, "memory_mb": 4096, "wall_minutes": 5, "gpus": 0}
CROPS = ((0, 0), (256, 0), (0, 256))
SELECTION = {"x": 0, "y": 0, "width": 256, "height": 256, "z": 0, "t": 0, "level": 0, "c": 0}
VERIFY = runpy.run_path(str(Path(__file__).with_name("compute-workbench.py")))


def digest(value):
    encoded = json.dumps(value, sort_keys=True, separators=(",", ":"), allow_nan=False)
    return hashlib.sha256(encoded.encode()).hexdigest()


def write(path, value):
    temp = path.with_suffix(".tmp")
    with temp.open("w") as stream:
        json.dump(value, stream, indent=2, allow_nan=False)
        stream.write("\n")
        stream.flush()
        os.fsync(stream.fileno())
    temp.replace(path)


def approved(config, queue):
    if not __debug__:
        raise RuntimeError("This driver requires enabled assertions")
    source, target = config["source"], config["profile"]
    assert source["license"] == "CC0" and source["official_split"] == "training"
    assert re.fullmatch(r"https://bbbc\.broadinstitute\.org/BBBC039/?", source["dataset_url"])
    assert source["sha256"] == SOURCE
    assert queue and re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._-]{0,127}", queue)
    assert target["scheduler"] == "pbspro" and target["queue"] == queue
    assert target["account"] is None and target["allow_direct_compute"] is False
    assert digest(target["resources"]) == digest(CPU)
    assert re.fullmatch("[0-9a-f]{64}", config["runtime"]["wheel_sha256"])
    return {**target, "expected_revision": 0}


def profile_hash(profile):
    public = ("alias", "scheduler", "resources")
    return digest(
        {
            **{key: profile[key] for key in public},
            "private_profile": {
                k: v for k, v in profile.items() if k not in (*public, "expected_revision")
            },
        }
    )


@dataclass(frozen=True)
class Crop:
    path: Path
    sha256: str

    def verify(self):
        assert not self.path.is_symlink()
        assert sha(self.path) == self.sha256


def fields(path, root):
    # Read once. Never feed unverified bytes to a reader or transfer the parent.
    with path.open("rb") as source:
        raw = source.read(16 * 1024**2)
        assert not source.read(1)
    assert hashlib.sha256(raw).hexdigest() == SOURCE
    image = tifffile.imread(io.BytesIO(raw))
    assert image.shape == (520, 696) and image.dtype == np.uint16
    paths = []
    for index, (x, y) in enumerate(CROPS):
        crop = np.ascontiguousarray(image[y : y + 256, x : x + 256])
        if index < 2:
            labels = oracle(crop)
            assert labels.max() > 0
            if index == 0:
                assert anchor(crop, labels) == ANCHOR
        path = root / f"A18_s1_{index + 1}.tif"
        # Pin every byte, including metadata, before transferring local files.
        buf = io.BytesIO()
        tifffile.imwrite(buf, crop, metadata=None, software="Loci QA", photometric="minisblack")
        if not path.exists():
            with path.open("xb") as stream:
                stream.write(buf.getvalue())
        field = Crop(path, hashlib.sha256(buf.getvalue()).hexdigest())
        field.verify()
        paths.append(field)
    assert len({p.sha256 for p in paths}) == len(paths)
    return paths


def oracle(raw):
    """Four-connected row-major flood fill independent of both Loci and scipy."""
    pending = np.pad(raw > 1000, 1)
    labels = np.zeros(pending.shape, dtype=np.uint32)
    count = 0
    for row, col in zip(*np.nonzero(pending), strict=True):
        if not pending[row, col]:
            continue
        count += 1
        queue = [(row, col)]
        pending[row, col] = False
        for y, x in queue:
            labels[y, x] = count
            for i, j in ((y - 1, x), (y + 1, x), (y, x - 1), (y, x + 1)):
                if pending[i, j]:
                    pending[i, j] = False
                    queue.append((i, j))
    return labels[1:-1, 1:-1]


def anchor(raw, labels):
    return (
        int(labels.max()),
        int(np.count_nonzero(labels)),
        int(raw[labels != 0].sum()),
        hashlib.sha256(labels.astype("<u4").tobytes()).hexdigest(),
    )


def task(source):
    return {
        "operation": "run_recipe",
        "source": {"id": source["id"], "sha256": source["sha256"]},
        "request": {
            "source_id": source["id"],
            "selection": SELECTION,
            "recipe": {
                "steps": [],
                "segmentation": {
                    "method": "components",
                    "threshold": 1000,
                    "min_size": 0,
                    "exclude_border": False,
                },
                "measurement_channels": [0],
                "gates": [],
                "working_bytes": 64 * 1024**2,
            },
        },
    }


def execute(rpc, operation, **request):
    return rpc("research_execute", operation=f"remote_{operation}", request=request)


def open_batch(rpc, study, paths, profile, report):
    assert hasattr(rpc, "interrupt")
    for field in paths:
        field.verify()
    if not study.exists():
        assert "project_id" not in report
        rpc("research_create", path=str(study), title="BBBC039 field recovery")
    snap = rpc("research_snapshot")
    project = snap["project"]["project_id"]
    assert report.setdefault("project_id", project) == project
    sources = snap["sources"]
    if not sources:
        assert "plan_sha256" not in report
        sources = rpc(
            "research_import",
            paths=[str(p.path) for p in paths],
            kind="files",
            include_import_receipt=True,
        )["imported_sources"]
    assert len(sources) == 3
    by_hash = {s["sha256"]: s for s in sources}
    if not execute(rpc, "profile_list")["profiles"]:
        assert "plan_sha256" not in report
        execute(rpc, "profile_save", **profile)
    analysis = {
        "project_id": project,
        "alias": profile["alias"],
        "request_key": report["batch"],
        "fieldwise": True,
        "device": "cpu",
        "allow_cpu_fallback": False,
        "rights_basis": None,
        "tasks": [task(by_hash[field.sha256]) for field in paths],
    }
    plan = execute(rpc, "analysis_plan", **analysis)["plan"]
    assert plan["schema"] == "loci.compute-field-plan/v1" and plan["task_count"] == 3
    assert plan["profile_sha256"] == profile_hash(profile)
    assert plan["resources"] == CPU and plan["request_sha256"] == digest(analysis)
    assert [s["sha256"] for s in plan["sources"]] == [field.sha256 for field in paths]
    assert report.setdefault("plan_sha256", plan["plan_sha256"]) == plan["plan_sha256"]
    # Refuse to recreate a missing local journal after the first authorization.
    existing = execute(rpc, "run_list")["runs"]
    assert len(existing) in ((3,) if "requests" in report else (0, 3))
    execute(
        rpc,
        "analysis_start",
        analysis=analysis,
        plan_sha256=plan["plan_sha256"],
        transfer_authorized=True,
        retrieval_authorized=True,
        attachment_authorized=True,
    )
    runs = sorted(execute(rpc, "run_list")["runs"], key=lambda run: run["batch"]["index"])
    assert len(runs) == len({r["request_key"] for r in runs}) == 3
    requests = []
    for index, run in enumerate(runs):
        batch = run["batch"]
        assert (batch["id"], batch["index"], batch["count"]) == (report["batch"], index, 3)
        assert run["automatic"] and run["profile_sha256"] == plan["profile_sha256"]
        assert run["source_ids"] == [analysis["tasks"][index]["source"]["id"]]
        assert run["scheduler"] == "pbspro" and run["resources"] == CPU
        requests.append([run["request_key"], run["request_sha256"]])
    assert report.setdefault("requests", requests) == requests
    if not existing:
        assert all(r["state"] == "prepared" and r["remote_job_id"] is None for r in runs)
    return runs


def verify(study, run, path, index):
    attachment = run["attachment"]
    assert attachment["request_sha256"] == run["request_sha256"]
    assert attachment["request_key"] == run["request_key"]
    assert attachment["local_review_receipts_created"] is False
    (item,) = attachment["task_results"]
    identity = item["local_result_id"]
    result = VERIFY["record"](study, identity)
    assert result["source_id"] == run["source_ids"][0]
    assert result["provenance"]["selection"] == SELECTION
    checked = VERIFY["check"](study, path, identity, "classical")
    assert checked["remote_attachment"]["request_sha256"] == run["request_sha256"]
    raw = tifffile.imread(path)
    labels = oracle(raw)
    np.testing.assert_array_equal(labels, VERIFY["array"](study, result["arrays"]["labels"]))
    summary = anchor(raw, labels)
    assert checked["objects"] == summary[0]
    if index == 0:
        assert summary == ANCHOR
    return {
        **{
            k: checked[k]
            for k in (
                "result_id",
                "revision_hash",
                "objects",
                "labels_sha256",
                "image_sha256",
                "source_sha256",
                "numerical_fields_checked",
            )
        },
        "origin_xy": list(CROPS[index]),
        "foreground_pixels": summary[1],
        "raw_sum": summary[2],
        "label_grid_sha256": summary[3],
    }


def record_scheduler(report, index, run):
    identity = run["remote_job_id"]
    jobs = report["scheduler_id_hashes"]
    if run["state"] in {"prepared", "staged"}:
        assert identity is None and str(index) not in jobs
        return
    assert identity and jobs.setdefault(str(index), digest(identity)) == digest(identity)
    assert len(set(jobs.values())) == len(jobs)


def transition(rpc, run, project, operation):
    after = execute(
        rpc, operation, project_id=project, alias=run["alias"], request_key=run["request_key"]
    )["run"]
    for key in ("request_key", "request_sha256", "source_ids", "batch", "profile_sha256"):
        assert after[key] == run[key]
    return after


def cancel_pending(rpc, run, report):
    if run["state"] == "prepared":
        assert run["remote_job_id"] is None
        run = transition(rpc, run, report["project_id"], "analysis_cancel")
    assert run["state"] == "cancelled" and run["cancel_requested"] is True
    assert run["remote_job_id"] is run["attachment"] is None
    assert run["retrieval_authorized_at"] is None
    report["cancelled_before_transfer"] = run["request_key"]


def next_checkpoint(rpc, runs, study, paths, report, receipt, deadline):
    """Advance the original request keys only. Return when it is time to force a restart."""
    polling = {"submitted", "queued", "running", "unknown"}
    for index, run in enumerate(runs[:2]):
        if index == 0 and run["state"] != "attached":
            assert runs[1]["state"] == "prepared" and runs[1]["remote_job_id"] is None
        while True:
            state = run["state"]
            assert state in polling | {"prepared", "staged", "finished", "retrieved", "attached"}
            assert not run["cancel_requested"]
            record_scheduler(report, index, run)
            phase = f"field {index + 1} {state}"
            if report.get("last_state") != phase:
                print(phase, flush=True)
                report["last_state"] = phase
                write(receipt, report)
            if index == 0 and state == "submitted" and "submitted" not in report["interruptions"]:
                return "submitted"
            if state == "attached":
                paths[index].verify()
                result = verify(study, run, paths[index].path, index)
                assert report["fields"].setdefault(str(index), result) == result
                if str(index) not in report["interruptions"]:
                    return str(index)
                break
            if time.monotonic() >= deadline:
                raise TimeoutError("Keep the directory and resume this exact case")
            if state in polling:
                sleep(10)
            run = transition(rpc, run, report["project_id"], "analysis_advance")
    return None


def drive(worker, study, profile, paths, report, receipt, deadline):
    """Force cold recovery at submission, after first publication and after both."""
    while True:
        with native(worker, study, Path(os.devnull)) as rpc:
            runs = open_batch(rpc, study, paths, profile, report)
            write(receipt, report)
            cancel_pending(rpc, runs[2], report)
            restart = next_checkpoint(rpc, runs, study, paths, report, receipt, deadline)
            if restart is None:
                assert set(report["interruptions"]) == {"submitted", "0", "1"}
                assert len(report["scheduler_id_hashes"]) == 2
                break
            report["interruptions"][restart] = rpc.interrupt()["returncode"]
            write(receipt, report)
    # Independent read-only confirmation includes results hidden from navigation.
    with sqlite3.connect((study / "study.sqlite3").as_uri() + "?mode=ro", uri=True) as db:
        assert db.execute("PRAGMA integrity_check").fetchall() == [("ok",)]
        saved = db.execute("SELECT id FROM results").fetchall()
        assert sorted(identity for (identity,) in saved) == sorted(
            field["result_id"] for field in report["fields"].values()
        )
        keys = db.execute(
            "SELECT key FROM metadata WHERE key LIKE 'remote-attachment:%'"
        ).fetchall()
        assert sorted(key for (key,) in keys) == sorted(
            "remote-attachment:" + request[0] for request in report["requests"][:2]
        )


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--resources", type=Path, required=True)
    parser.add_argument("--source-commit", required=True)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument(
        "--submit",
        action="store_true",
        required=True,
        help="Authorize the two crop transfers, PBS jobs, retrieval and attachment",
    )
    parser.add_argument("--resume", action="store_true")
    args = parser.parse_args()
    import fcntl

    os.umask(0o077)
    config = json.loads(Path(os.environ["LOCI_REMOTE_QA_CONFIG"]).read_text())
    profile = approved(config, os.environ.get("LOCI_REMOTE_QA_APPROVED_QUEUE"))
    identity = json.loads((args.resources / "loci-build-identity.json").read_text())
    assert re.fullmatch("[0-9a-f]{40}", args.source_commit)
    assert identity["sourceRevision"] == args.source_commit and identity["sourceDirty"] is False
    worker = args.resources / "loci-engine/loci-engine"
    binding = {
        "schema": "loci.qa.remote-plate/v1",
        "source_commit": args.source_commit,
        "worker_sha256": sha(worker),
        "driver_sha256": sha(Path(__file__)),
        "profile_sha256": profile_hash(profile),
        "declared_runtime_wheel_sha256": config["runtime"]["wheel_sha256"],
        "source_sha256": SOURCE,
        "dataset": "BBBC039 CC0 training A18_s1",
        "related_crops_xy": [list(p) for p in CROPS],
    }
    root = args.output.resolve()
    if not args.resume:
        root.mkdir(mode=0o700)
    with (root / "case.lock").open("r+" if args.resume else "x") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        receipt = root / "receipt.json"
        if args.resume:
            report = json.loads(receipt.read_text())
            assert report["binding"] == binding
            report["status"] = "incomplete"
        else:
            report = {
                "binding": binding,
                "batch": uuid.uuid4().hex,
                "status": "incomplete",
                "scheduler_id_hashes": {},
                "fields": {},
                "interruptions": {},
            }
        write(receipt, report)
        paths = fields(Path(config["source"]["path"]), root)
        study = root / "Fields.loci-study"
        drive(worker, study, profile, paths, report, receipt, time.monotonic() + 30 * 60)
        assert sha(worker) == binding["worker_sha256"]
        for field in paths:
            field.verify()
        assert sha(Path(config["source"]["path"])) == SOURCE
        report["status"] = "passed"
        write(receipt, report)
        print("Two verified fields, one unsubmitted cancellation, three cold recoveries.")


if __name__ == "__main__":
    try:
        main()
    except Exception as exc:
        # Never echo subprocess errors, target config, host, user names or paths.
        line = exc.__traceback__
        while line.tb_next:
            line = line.tb_next
        raise SystemExit(
            f"Remote plate stopped ({type(exc).__name__}, line {line.tb_lineno}). "
            "Retain this case and use --resume if its binding still matches."
        ) from None
