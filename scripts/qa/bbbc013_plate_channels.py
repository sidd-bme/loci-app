"""Check the packaged mapped workflow against two published BBBC013v1 controls.

Supply the original BBBC013_v1_images_bmp.zip and BBBC013_v1_platemap_all.txt
from https://bbbc.broadinstitute.org/BBBC013, frozen app Resources, its expected
full Git source commit, and a fresh output directory. Uses NumPy, Pillow and tifffile;
never downloads data. Images by Ilya Ravkin (CC BY 3.0), Broad Bioimage Benchmark
Collection, Ljosa et al., doi:10.1038/nmeth.2083. Read only four BMP members.

Runs both uninterrupted execution and a deliberate, deterministic interruption after
the first mapped field succeeds (killing the worker before the second field executes,
cold-reopening, and resuming only missing work), then independently verifies that job
identities, channel assignments, label pixels, raw reporter counts (297 + 164 = 461),
and reviewed exports match uninterrupted execution with no duplicate results.
"""

import argparse
import csv
import hashlib
import io
import json
import re
import sqlite3
import struct
import subprocess
import uuid
import zipfile
from contextlib import closing, contextmanager
from itertools import pairwise
from pathlib import Path

import numpy as np
import tifffile
from PIL import Image

ARCHIVE_SHA = "c059b569d96f70ad5626fad144867e6ece4353622119c46a8af8f9794f1e7985"
MAP_SHA = "e8db6666271d47962fa7d2abfa3ea965352b8e87bee461f2983d0f667bc7ff08"
WELLS = {"A01": 0, "A12": 150}
EXPECTED_OBJECTS = {"A01": 297, "A12": 164}
NAMES = ["FKHR-GFP", "DNA"]
SELECTION = {
    "x": 0,
    "y": 0,
    "width": 640,
    "height": 640,
    "z": 0,
    "t": 0,
    "level": 0,
    "c": 1,
}
SEGMENT = {
    "method": "components",
    "threshold": 50,
    "min_size": 25,
    "exclude_border": False,
}


def sha(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def store(path, value):
    path.write_text(json.dumps(value, indent=2, allow_nan=False) + "\n")


def study_db_state(study):
    """Inspect study SQLite tables read-only, independently of the worker process."""
    uri = (Path(study) / "study.sqlite3").resolve().as_uri() + "?mode=ro"
    with closing(sqlite3.connect(uri, uri=True)) as db:
        assert db.execute("pragma integrity_check").fetchall() == [("ok",)]
        jobs = [
            json.loads(row[0])
            for row in db.execute("select record from jobs order by rowid")
        ]
        results = [
            json.loads(row[0])
            for row in db.execute("select record from results order by rowid")
        ]
        workflow_runs = [
            json.loads(row[0])
            for row in db.execute(
                "select record from documents where kind='workflow_run' order by rowid"
            )
        ]
        workflow_exports = [
            json.loads(row[0])
            for row in db.execute(
                "select record from documents where kind='workflow_export' order by rowid"
            )
        ]
    return {
        "jobs": jobs,
        "results": results,
        "workflow_runs": workflow_runs,
        "workflow_exports": workflow_exports,
    }


def prepare_field(archive, well, output):
    """Use a normal BMP reader for OME, and decode publisher bytes separately for the oracle."""
    planes, originals, members = [], [], []
    for channel in (1, 2):
        member = f"BBBC013_v1_images_bmp/Channel{channel}-{well[1:]}-A-{well[1:]}.BMP"
        raw = archive.read(member)
        assert raw[:2] == b"BM"
        offset = struct.unpack_from("<I", raw, 10)[0]
        assert struct.unpack_from("<IiiHHI", raw, 14) == (40, 640, 640, 1, 8, 0)
        assert raw[54:offset] == bytes(v for i in range(256) for v in (i, i, i, 0))
        # Positive BMP height stores bottom row first; 640 byte rows need no padding.
        direct = np.frombuffer(raw[offset:], dtype=np.uint8).reshape(640, 640)[::-1]
        with Image.open(io.BytesIO(raw)) as image:
            decoded = np.array(image)
        np.testing.assert_array_equal(decoded, direct, strict=True)
        originals.append(direct)
        planes.append(decoded)
        members.append(
            {
                "member": member,
                "sha256": hashlib.sha256(raw).hexdigest(),
                "yx_pixels_sha256": hashlib.sha256(direct.tobytes()).hexdigest(),
            }
        )
    target = output / f"{well}.ome.tif"
    tifffile.imwrite(
        target,
        np.stack(planes),
        photometric="minisblack",
        ome=True,
        metadata={"axes": "CYX", "Channel": {"Name": NAMES}},
    )
    np.testing.assert_array_equal(
        tifffile.imread(target), np.stack(originals), strict=True
    )
    return originals, {
        "members": members,
        "ome_sha256": sha(target),
        "ome": target.name,
    }


def oracle(dna):
    """Row-major, four-neighbor flood fill on a padded mask, independently of the engine."""
    pending = np.pad(dna > 50, 1)
    stride = pending.shape[1]
    remaining = bytearray(pending.tobytes())
    labels = np.zeros(pending.size, dtype=np.uint32)
    count = 0
    for index in np.flatnonzero(pending):
        start = int(index)
        if not remaining[start]:
            continue
        remaining[start] = 0
        component = [start]
        for pixel in component:
            for neighbor in (pixel - 1, pixel + 1, pixel - stride, pixel + stride):
                if remaining[neighbor]:
                    remaining[neighbor] = 0
                    component.append(neighbor)
        if len(component) >= 25:
            count += 1
            labels[component] = count
    return labels.reshape(pending.shape)[1:-1, 1:-1]


@contextmanager
def native(worker, study, log, *, env=None):
    command = (
        [str(worker)]
        if isinstance(worker, (str, Path))
        else [str(part) for part in worker]
    )
    interrupted = {}
    failed = False
    with (
        log.open("a") as errors,
        subprocess.Popen(
            command,
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=errors,
            text=True,
            env=env,
        ) as process,
    ):

        def rpc(method, **params):
            request_id = uuid.uuid4().hex
            if method != "research_create":
                params["project"] = str(study)
            msg = {"id": request_id, "method": method, "params": params}
            process.stdin.write(json.dumps(msg) + "\n")
            process.stdin.flush()
            line = process.stdout.readline()
            if not line:
                raise RuntimeError(f"{method}: worker exited before replying")
            response = json.loads(line)
            assert response["id"] == request_id, response
            if "error" in response:
                raise RuntimeError(f"{method}: {response['error']}")
            return response["result"]

        def interrupt():
            """Deterministically kill the worker process and wait for OS exit."""
            pid = process.pid
            process.kill()
            returncode = process.wait(timeout=30)
            assert returncode != 0, f"Expected abnormal exit after kill, got {returncode}"
            interrupted["pid"] = pid
            interrupted["returncode"] = returncode
            return dict(interrupted)

        rpc.interrupt = interrupt

        try:
            yield rpc
        except BaseException:
            failed = True
            raise
        finally:
            if interrupted:
                assert process.poll() is not None and process.returncode != 0
            elif failed:
                if process.poll() is None:
                    process.kill()
                    process.wait(timeout=30)
            else:
                process.stdin.close()
                process.wait(timeout=30)
                assert process.returncode == 0


def definition():
    settings = {
        "source": {},
        "segment": SEGMENT,
        "measure": {"measurement_channels": [0], "gates": []},
        "review": {},
        "export": {},
    }
    nodes = [
        {"id": key, "type": key, "settings": value} for key, value in settings.items()
    ]
    return {
        "schema": "loci.workflow/v1",
        "name": "BBBC013 DNA regions and raw FKHR-GFP",
        "working_bytes": 512 * 1024**2,
        "nodes": nodes,
        "edges": [{"from": a["id"], "to": b["id"]} for a, b in pairwise(nodes)],
    }


def mapped_request(
    workflow,
    reference,
    source,
    *,
    selection=SELECTION,
    reference_names=NAMES,
    assigned_names=None,
    reference_segmentation_index=1,
    reference_measurement_index=0,
    segmentation_index=1,
    measurement_index=0,
):
    target_names = reference_names if assigned_names is None else assigned_names
    roles = {
        "reference_source_id": reference["id"],
        "reference_source_sha256": reference["sha256"],
    }
    for role, ref_idx, assigned_idx in (
        ("segmentation", reference_segmentation_index, segmentation_index),
        ("measurement", reference_measurement_index, measurement_index),
    ):
        ref_channel = {
            "index": ref_idx,
            "name": reference_names[ref_idx],
            "acquisition_name": reference_names[ref_idx],
        }
        assigned_channel = {
            "index": assigned_idx,
            "name": target_names[assigned_idx],
            "acquisition_name": target_names[assigned_idx],
        }
        roles[role] = {"reference": ref_channel, "assigned": assigned_channel}
    return {
        "workflow_id": workflow["id"],
        "workflow_revision": workflow["revision"],
        "definition_sha256": workflow["data"]["definition_sha256"],
        "source_id": source["id"],
        "source_sha256": source["sha256"],
        "selection": {**selection, "c": segmentation_index},
        "channel_roles": roles,
    }


def verify_export_manifest(directory):
    manifest_path = directory / "manifest.json"
    assert manifest_path.is_file() and not manifest_path.is_symlink()
    manifest = json.loads(manifest_path.read_text())
    entries = manifest["files"]
    assert isinstance(entries, list) and entries
    listed = set()
    for item in entries:
        name = item["name"]
        assert Path(name).name == name and name not in listed
        listed.add(name)
        target = directory / name
        assert target.is_file() and not target.is_symlink(), target
        assert target.stat().st_size == item["size_bytes"], name
        assert sha(target) == item["sha256"], name
    actual = {entry.name for entry in directory.iterdir()}
    assert actual == listed | {"manifest.json"}
    return manifest, sorted(listed)


def verify_export(
    directory,
    request,
    original,
    *,
    selection=None,
    channel_names=NAMES,
    expected_objects=None,
    expected_job_id=None,
):
    verify_export_manifest(directory)
    expected_selection = request["selection"] if selection is None else selection
    reporter, dna = original
    expected = oracle(dna)
    assert expected.max() > 0
    if expected_objects is not None:
        assert int(expected.max()) == expected_objects
    np.testing.assert_array_equal(
        np.load(directory / "labels.npy"), expected, strict=True
    )
    np.testing.assert_array_equal(
        tifffile.imread(directory / "labels.ome.tif"), expected, strict=True
    )
    np.testing.assert_array_equal(np.load(directory / "image.npy"), dna)
    workflow_doc = json.loads((directory / "workflow.json").read_text())
    context = workflow_doc["workflow"]
    for key, value in request.items():
        assert context[key] == value, key
    if expected_job_id is not None:
        assert workflow_doc["job_id"] == expected_job_id
    result = json.loads((directory / "result.json").read_text())["result"]
    provenance = result["provenance"]
    assert result["source_sha256"] == request["source_sha256"]
    assert provenance["selection"] == expected_selection
    assert provenance["channel_metadata"]["original_names"] == list(channel_names)
    assert (
        provenance["measurement_basis"] == "raw-selected-channel-values-on-result-grid"
    )
    assert (
        provenance["geometry"]["axes"] == "YX"
        and provenance["geometry"]["unit"] == "pixel"
    )
    assert provenance["processing"] == []
    if expected_job_id is not None:
        assert provenance["job_id"] == expected_job_id
    counts = np.bincount(expected.ravel())
    sums = np.bincount(expected.ravel(), weights=reporter.ravel())
    with (directory / "objects.csv").open() as stream:
        rows = list(csv.DictReader(stream))
    assert sorted(int(row["label"]) for row in rows) == list(range(1, len(counts)))
    if expected_objects is not None:
        assert len(rows) == expected_objects
    assigned_meas = request["channel_roles"]["measurement"]["assigned"]
    column_prefix = f"intensity:{assigned_meas['index'] + 1}: {assigned_meas['name']}"
    per_object = []
    for row in rows:
        label = int(row["label"])
        n, total = int(counts[label]), int(sums[label])
        assert int(row["voxel_count"]) == n and float(row["measure"]) == n
        assert row["measure_unit"] == "pixel^2", row["measure_unit"]
        for stat, number in (("mean", total / n), ("sum", total)):
            assert float(row[f"{column_prefix}:{stat}"]) == number
        per_object.append(
            {
                "label": label,
                "pixels": n,
                "publisher_sum": total,
                "publisher_mean": total / n,
            }
        )
    objects_csv_sha = sha(directory / "objects.csv")
    selected_csv_sha = sha(directory / "selected_measurements.csv")
    if workflow_doc["population"] is None:
        assert selected_csv_sha == objects_csv_sha
    n, total = int(counts[1:].sum()), int(sums[1:].sum())
    return {
        "objects": len(rows),
        "foreground_pixels": n,
        "reporter_sum": total,
        "reporter_pixel_weighted_mean": total / n,
        "labels_sha256": sha(directory / "labels.npy"),
        "image_sha256": sha(directory / "image.npy"),
        "objects_csv_sha256": objects_csv_sha,
        "selected_measurements_csv_sha256": selected_csv_sha,
        "manifest_sha256": sha(directory / "manifest.json"),
    }, per_object


def compare_exports(uninterrupted_dir, interrupted_dir):
    """Independently verify that uninterrupted and resumed exports are scientifically identical."""
    _, files_a = verify_export_manifest(uninterrupted_dir)
    _, files_b = verify_export_manifest(interrupted_dir)
    assert files_a == files_b, (files_a, files_b)

    matched_digests = {}
    for filename in (
        "labels.npy",
        "image.npy",
        "objects.csv",
        "selected_measurements.csv",
    ):
        digest_a = sha(uninterrupted_dir / filename)
        digest_b = sha(interrupted_dir / filename)
        assert digest_a == digest_b, f"{filename}: {digest_a} != {digest_b}"
        matched_digests[filename] = digest_a

    np.testing.assert_array_equal(
        np.load(uninterrupted_dir / "labels.npy"),
        np.load(interrupted_dir / "labels.npy"),
        strict=True,
    )
    np.testing.assert_array_equal(
        tifffile.imread(uninterrupted_dir / "labels.ome.tif"),
        tifffile.imread(interrupted_dir / "labels.ome.tif"),
        strict=True,
    )
    np.testing.assert_array_equal(
        np.load(uninterrupted_dir / "image.npy"),
        np.load(interrupted_dir / "image.npy"),
        strict=True,
    )

    wf_a = json.loads((uninterrupted_dir / "workflow.json").read_text())
    wf_b = json.loads((interrupted_dir / "workflow.json").read_text())
    assert wf_a["schema"] == wf_b["schema"]
    assert wf_a["population"] == wf_b["population"]
    for key in (
        "definition",
        "definition_sha256",
        "recipe_sha256",
        "workflow_revision",
        "selection",
        "source_sha256",
    ):
        assert wf_a["workflow"][key] == wf_b["workflow"][key], key
    roles_a = wf_a["workflow"]["channel_roles"]
    roles_b = wf_b["workflow"]["channel_roles"]
    for key in ("reference_source_sha256", "segmentation", "measurement"):
        assert roles_a[key] == roles_b[key], key

    res_a = json.loads((uninterrupted_dir / "result.json").read_text())
    res_b = json.loads((interrupted_dir / "result.json").read_text())
    for key in ("schema", "raw_source_included", "geometry_authority"):
        assert res_a[key] == res_b[key], key
    assert res_a["result"]["source_sha256"] == res_b["result"]["source_sha256"]
    prov_a = res_a["result"]["provenance"]
    prov_b = res_b["result"]["provenance"]
    for key in (
        "selection",
        "recipe",
        "recipe_sha256",
        "measurement_basis",
        "geometry",
        "processing",
        "measurements",
    ):
        assert prov_a[key] == prov_b[key], key
    ch_a = prov_a["channel_metadata"]
    ch_b = prov_b["channel_metadata"]
    assert ch_a["source_id"] == res_a["result"]["source_id"]
    assert ch_b["source_id"] == res_b["result"]["source_id"]
    for key in ("source_sha256", "original_names", "revision", "channels", "basis"):
        assert ch_a[key] == ch_b[key], key

    return {"files": files_a, "matched_digests": matched_digests}


def _preflight_fields(rpc, workflow, sources, field_specs, selection):
    reference = sources[0]
    ref_spec = field_specs[0]
    requests = {}
    for spec, source in zip(field_specs, sources, strict=True):
        assert source["sha256"] == spec["ome_sha256"]
        req = mapped_request(
            workflow,
            reference,
            source,
            selection=selection,
            reference_names=ref_spec["channel_names"],
            assigned_names=spec["channel_names"],
            reference_segmentation_index=ref_spec["segmentation_index"],
            reference_measurement_index=ref_spec["measurement_index"],
            segmentation_index=spec["segmentation_index"],
            measurement_index=spec["measurement_index"],
        )
        preflight = rpc("research_execute", operation="workflow_preflight", request=req)
        assert (
            preflight["channel_roles"] == req["channel_roles"]
            and preflight["selection"] == req["selection"]
        )
        requests[spec["name"]] = req
    return requests


def run_uninterrupted_plate(
    worker,
    output,
    field_specs,
    *,
    selection=SELECTION,
    title="BBBC013 control reproducibility",
    env=None,
):
    """Run the prior uninterrupted two-field mapped workflow journey and verify outputs."""
    assert len(field_specs) == 2
    study = output / "Controls.loci-study"
    log = output / "worker.stderr"
    with native(worker, study, log, env=env) as rpc:
        rpc("research_create", path=str(study), title=title)
        sources = rpc(
            "research_import",
            paths=[str(spec["ome_path"]) for spec in field_specs],
            kind="files",
            include_import_receipt=True,
        )["imported_sources"]
        workflow = rpc(
            "research_execute",
            operation="workflow_save",
            request={
                "expected_revision": 0,
                "workflow_id": uuid.uuid4().hex,
                "definition": definition(),
            },
        )["workflow"]
        requests = _preflight_fields(rpc, workflow, sources, field_specs, selection)
        jobs = {}
        for spec in field_specs:
            well = spec["name"]
            jobs[well] = rpc(
                "research_submit",
                operation="workflow_run",
                request_key=f"bbbc013-{well}",
                request=requests[well],
            )["id"]
    fields = {}
    per_object = {}
    exports = {}
    # Reopen the queued native requests in another worker before execution.
    with native(worker, study, log, env=env) as rpc:
        for spec in field_specs:
            well = spec["name"]
            job_id = jobs[well]
            result = rpc("research_run", job_id=job_id)
            assert result["job"]["state"] == "succeeded"
            binding = {
                "result_id": result["result"]["id"],
                "revision_hash": result["result"]["revision_hash"],
            }
            rpc("research_review", **binding, disposition="reviewed")
            destination = output / f"{well}-export"
            rpc(
                "research_workflow_export",
                **binding,
                run_id=job_id,
                destination=str(destination),
            )
            numbers, objects = verify_export(
                destination,
                requests[well],
                spec["originals"],
                channel_names=spec["channel_names"],
                expected_objects=spec.get("expected_objects"),
                expected_job_id=job_id,
            )
            store(output / f"{well}-publisher-readback.json", objects)
            fields[well] = {
                **numbers,
                "job_id": job_id,
                **binding,
                "request": requests[well],
            }
            per_object[well] = objects
            exports[well] = destination
    with native(worker, study, log, env=env) as rpc:
        for spec in field_specs:
            status = rpc(
                "research_execute",
                operation="workflow_status",
                request={"run_id": jobs[spec["name"]]},
            )
            assert status["state"] == "exported"
            assert status["export_count"] == 1
    db = study_db_state(study)
    assert len(db["jobs"]) == 2
    assert len(db["results"]) == 2
    assert len(db["workflow_runs"]) == 2
    assert len(db["workflow_exports"]) == 2
    return {
        "study": str(study),
        "fields": fields,
        "per_object": per_object,
        "exports": exports,
    }


def run_interrupted_plate(
    worker,
    output,
    field_specs,
    *,
    selection=SELECTION,
    title="BBBC013 control interrupted recovery",
    env=None,
):
    """Execute one mapped field, kill the worker before the second runs, cold-reopen, and resume."""
    assert len(field_specs) == 2
    output.mkdir(exist_ok=False)
    study = output / "Controls-interrupted.loci-study"
    log = output / "worker.stderr"
    batch_id = uuid.uuid4().hex
    first_spec, second_spec = field_specs
    first_well, second_well = first_spec["name"], second_spec["name"]

    submitted = {}
    with native(worker, study, log, env=env) as rpc:
        rpc("research_create", path=str(study), title=title)
        sources = rpc(
            "research_import",
            paths=[str(spec["ome_path"]) for spec in field_specs],
            kind="files",
            include_import_receipt=True,
        )["imported_sources"]
        workflow = rpc(
            "research_execute",
            operation="workflow_save",
            request={
                "expected_revision": 0,
                "workflow_id": uuid.uuid4().hex,
                "definition": definition(),
            },
        )["workflow"]
        requests = _preflight_fields(rpc, workflow, sources, field_specs, selection)
        tasks = [
            {"operation": "workflow_run", "request": requests[spec["name"]],
             "source": {k: source[k] for k in ("id","sha256")}}
            for spec, source in zip(field_specs, sources, strict=True)
        ]
        plan = rpc("research_submit_batch", batch_id=batch_id, tasks=tasks)
        assert plan["batch_id"] == batch_id and len(plan["jobs"]) == 2
        assert plan == rpc("research_submit_batch", batch_id=batch_id, tasks=tasks)
        assert len({job["batch_field"]["plan_sha256"] for job in plan["jobs"]}) == 1
        for ordinal, (spec, job) in enumerate(zip(field_specs, plan["jobs"], strict=True)):
            assert job["request_key"] == f"loci-batch:{batch_id}:initial:{ordinal:05d}"
            assert job["state"] == "queued" and job["batch_field"]["index"] == ordinal
            assert job["batch_field"]["count"] == len(field_specs)
            submitted[spec["name"]] = job

        # Run ONLY the first mapped field synchronously, then kill the worker before field 2 runs.
        first_run = rpc("research_run", job_id=submitted[first_well]["id"])
        assert first_run["job"]["id"] == submitted[first_well]["id"]
        assert first_run["job"]["state"] == "succeeded"
        assert first_run["job"]["result_ids"] == [first_run["result"]["id"]]
        first_binding = {
            "result_id": first_run["result"]["id"],
            "revision_hash": first_run["result"]["revision_hash"],
        }
        interruption = rpc.interrupt()

    # Independently verify study SQLite state while no worker process is running.
    db_checkpoint = study_db_state(study)
    assert [job["id"] for job in db_checkpoint["jobs"]] == [
        submitted[first_well]["id"],
        submitted[second_well]["id"],
    ]
    assert db_checkpoint["jobs"][0]["state"] == "succeeded"
    assert db_checkpoint["jobs"][0]["result_ids"] == [first_binding["result_id"]]
    assert db_checkpoint["jobs"][1]["state"] == "queued"
    assert db_checkpoint["jobs"][1]["result_ids"] == []
    assert len(db_checkpoint["results"]) == 1
    assert db_checkpoint["results"][0]["id"] == first_binding["result_id"]
    assert db_checkpoint["results"][0]["revision_hash"] == first_binding["revision_hash"]
    assert [doc["id"] for doc in db_checkpoint["workflow_runs"]] == [
        submitted[first_well]["id"]
    ]

    fields = {}
    per_object = {}
    exports = {}
    # Cold reopen in a fresh worker process, reconcile via snapshot, and resume ONLY missing work.
    with native(worker, study, log, env=env) as rpc:
        snap_before = rpc("research_snapshot")
        assert len(snap_before["jobs"]) == 2
        assert [job["id"] for job in snap_before["jobs"]] == [
            submitted[first_well]["id"],
            submitted[second_well]["id"],
        ]
        for well, job in zip((first_well, second_well), snap_before["jobs"], strict=True):
            assert job["request_key"] == submitted[well]["request_key"]
            assert job["request_hash"] == submitted[well]["request_hash"]
            assert job["request"]["task_request"] == requests[well]
            assert (
                job["request"]["workflow_context"]["channel_roles"]
                == requests[well]["channel_roles"]
            )
        assert snap_before["jobs"][0]["state"] == "succeeded"
        assert snap_before["jobs"][0]["result_ids"] == [first_binding["result_id"]]
        assert snap_before["jobs"][1]["state"] == "queued"
        assert snap_before["jobs"][1]["result_ids"] == []
        assert len(snap_before["results"]) == 1
        assert snap_before["results"][0]["id"] == first_binding["result_id"]
        assert snap_before["results"][0]["revision_hash"] == first_binding["revision_hash"]
        first_created_at = snap_before["results"][0]["created_at"]

        first_status = rpc(
            "research_execute",
            operation="workflow_status",
            request={"run_id": submitted[first_well]["id"]},
        )
        assert first_status["state"] == "waiting_review"
        assert first_status["run"]["id"] == submitted[first_well]["id"]
        assert first_status["run"]["data"]["result_id"] == first_binding["result_id"]
        assert (
            first_status["run"]["data"]["revision_hash"]
            == first_binding["revision_hash"]
        )
        assert (
            first_status["run"]["data"]["channel_roles"]
            == requests[first_well]["channel_roles"]
        )

        # Resume strictly missing work discovered from the cold-reopen snapshot.
        pending = [job for job in snap_before["jobs"] if job["state"] != "succeeded"]
        assert len(pending) == 1
        assert pending[0]["id"] == submitted[second_well]["id"]
        assert pending[0]["state"] == "queued"
        second_run = rpc("research_run", job_id=pending[0]["id"])
        assert second_run["job"]["id"] == submitted[second_well]["id"]
        assert second_run["job"]["state"] == "succeeded"
        assert second_run["job"]["result_ids"] == [second_run["result"]["id"]]
        second_binding = {
            "result_id": second_run["result"]["id"],
            "revision_hash": second_run["result"]["revision_hash"],
        }

        snap_after = rpc("research_snapshot")
        assert len(snap_after["jobs"]) == 2
        assert [job["id"] for job in snap_after["jobs"]] == [
            submitted[first_well]["id"],
            submitted[second_well]["id"],
        ]
        # Field 1 job record must remain untouched after resuming only field 2.
        assert snap_after["jobs"][0] == snap_before["jobs"][0]
        assert snap_after["jobs"][1]["state"] == "succeeded"
        assert snap_after["jobs"][1]["request_key"] == submitted[second_well]["request_key"]
        assert snap_after["jobs"][1]["request_hash"] == submitted[second_well]["request_hash"]
        assert snap_after["jobs"][1]["result_ids"] == [second_binding["result_id"]]
        assert len(snap_after["results"]) == 2
        results_by_id = {item["id"]: item for item in snap_after["results"]}
        assert set(results_by_id) == {
            first_binding["result_id"],
            second_binding["result_id"],
        }
        assert results_by_id[first_binding["result_id"]]["revision_hash"] == (
            first_binding["revision_hash"]
        )
        assert results_by_id[first_binding["result_id"]]["created_at"] == first_created_at
        assert results_by_id[second_binding["result_id"]]["revision_hash"] == (
            second_binding["revision_hash"]
        )

        bindings = {first_well: first_binding, second_well: second_binding}
        for spec in field_specs:
            well = spec["name"]
            job_id = submitted[well]["id"]
            binding = bindings[well]
            rpc("research_review", **binding, disposition="reviewed")
            destination = output / f"{well}-export"
            rpc(
                "research_workflow_export",
                **binding,
                run_id=job_id,
                destination=str(destination),
            )
            numbers, objects = verify_export(
                destination,
                requests[well],
                spec["originals"],
                channel_names=spec["channel_names"],
                expected_objects=spec.get("expected_objects"),
                expected_job_id=job_id,
            )
            store(output / f"{well}-publisher-readback.json", objects)
            fields[well] = {
                **numbers,
                "job_id": job_id,
                "request_key": submitted[well]["request_key"],
                "request_hash": submitted[well]["request_hash"],
                **binding,
                "request": requests[well],
            }
            per_object[well] = objects
            exports[well] = destination

    # Final cold reopen to verify durable exported status and channel assignments.
    with native(worker, study, log, env=env) as rpc:
        for spec in field_specs:
            well = spec["name"]
            status = rpc(
                "research_execute",
                operation="workflow_status",
                request={"run_id": submitted[well]["id"]},
            )
            assert status["state"] == "exported"
            assert status["export_count"] == 1
            assert status["run"]["id"] == submitted[well]["id"]
            assert status["run"]["data"]["result_id"] == fields[well]["result_id"]
            assert status["run"]["data"]["revision_hash"] == fields[well]["revision_hash"]
            assert (
                status["run"]["data"]["channel_roles"]
                == requests[well]["channel_roles"]
            )

    db_final = study_db_state(study)
    assert [job["id"] for job in db_final["jobs"]] == [
        submitted[first_well]["id"],
        submitted[second_well]["id"],
    ]
    assert len(db_final["results"]) == 2
    assert {item["id"] for item in db_final["results"]} == {
        first_binding["result_id"],
        second_binding["result_id"],
    }
    assert {doc["id"] for doc in db_final["workflow_runs"]} == {
        submitted[first_well]["id"],
        submitted[second_well]["id"],
    }
    assert len(db_final["workflow_exports"]) == 2
    assert {doc["data"]["run_id"] for doc in db_final["workflow_exports"]} == {
        submitted[first_well]["id"],
        submitted[second_well]["id"],
    }

    return {
        "study": str(study),
        "batch_id": batch_id,
        "interruption": {
            "after_well": first_well,
            "before_well": second_well,
            "method": "sigkill_after_first_field_succeeded",
            **interruption,
            "checkpoint_db": {
                "job_count": len(db_checkpoint["jobs"]),
                "result_count": len(db_checkpoint["results"]),
                "workflow_run_count": len(db_checkpoint["workflow_runs"]),
                "job_states": {
                    first_well: db_checkpoint["jobs"][0]["state"],
                    second_well: db_checkpoint["jobs"][1]["state"],
                },
            },
        },
        "resumed_wells": [second_well],
        "final_db": {
            "job_count": len(db_final["jobs"]),
            "result_count": len(db_final["results"]),
            "workflow_run_count": len(db_final["workflow_runs"]),
            "workflow_export_count": len(db_final["workflow_exports"]),
        },
        "fields": fields,
        "per_object": per_object,
        "exports": exports,
    }


def compare_plate_runs(uninterrupted, interrupted, *, expected_total_objects=None):
    """Compare interrupted-and-resumed plate outputs against uninterrupted execution."""
    wells = list(uninterrupted["fields"])
    assert wells == list(interrupted["fields"])
    per_well = {}
    total_objects = 0
    for well in wells:
        field_u = uninterrupted["fields"][well]
        field_i = interrupted["fields"][well]
        for key in (
            "objects",
            "foreground_pixels",
            "reporter_sum",
            "reporter_pixel_weighted_mean",
            "labels_sha256",
            "image_sha256",
            "objects_csv_sha256",
            "selected_measurements_csv_sha256",
        ):
            assert field_u[key] == field_i[key], (well, key, field_u[key], field_i[key])
        assert uninterrupted["per_object"][well] == interrupted["per_object"][well], well
        export_check = compare_exports(
            uninterrupted["exports"][well], interrupted["exports"][well]
        )
        per_well[well] = {
            "objects": field_i["objects"],
            "foreground_pixels": field_i["foreground_pixels"],
            "reporter_sum": field_i["reporter_sum"],
            "reporter_pixel_weighted_mean": field_i["reporter_pixel_weighted_mean"],
            **export_check,
        }
        total_objects += field_i["objects"]
    if expected_total_objects is not None:
        assert total_objects == expected_total_objects, (
            total_objects,
            expected_total_objects,
        )
    return {"equal": True, "total_objects": total_objects, "fields": per_well}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ("archive", "platemap", "resources", "output"):
        parser.add_argument(f"--{name}", required=True, type=Path)
    parser.add_argument(
        "--source-commit", required=True, help="Expected full packaged Git commit"
    )
    args = parser.parse_args()
    if not re.fullmatch(r"[0-9a-f]{40}", args.source_commit):
        parser.error(
            "--source-commit requires a full, lowercase 40-character Git commit"
        )
    if not __debug__:
        raise RuntimeError("QA checks require Python assertions enabled")
    identity = json.loads((args.resources / "loci-build-identity.json").read_text())
    if (
        identity["sourceRevision"] != args.source_commit
        or identity["sourceDirty"] is not False
    ):
        parser.error("Package must be clean and match the expected source commit")
    assert sha(args.archive) == ARCHIVE_SHA and sha(args.platemap) == MAP_SHA
    doses = [float(s) for s in args.platemap.read_text().splitlines()[1:]]
    assert len(doses) == 96 and [doses[0], doses[11]] == list(WELLS.values())
    output = args.output.resolve()
    output.mkdir(exist_ok=False)
    worker = args.resources / "loci-engine/loci-engine"
    report = {
        "publisher": "https://bbbc.broadinstitute.org/BBBC013",
        "attribution": "BBBC013v1, Ilya Ravkin, CC BY 3.0",
        "qa_driver_sha256": sha(Path(__file__)),
        "archive_sha256": ARCHIVE_SHA,
        "platemap_sha256": MAP_SHA,
        "expected_source_commit": args.source_commit,
        "build": identity,
        "worker_sha256": sha(worker),
        "review": "scripted QA only",
        "biological_replicate_identity": None,
        "units": "pixels; published 8-bit BMP intensities",
        "fields": {},
    }
    field_specs = []
    with zipfile.ZipFile(args.archive) as archive:
        for well, dose in WELLS.items():
            originals, field = prepare_field(archive, well, output)
            report["fields"][well] = {**field, "wortmannin_nM": dose}
            field_specs.append(
                {
                    "name": well,
                    "ome_path": output / field["ome"],
                    "ome_sha256": field["ome_sha256"],
                    "originals": originals,
                    "channel_names": list(NAMES),
                    "segmentation_index": 1,
                    "measurement_index": 0,
                    "expected_objects": EXPECTED_OBJECTS[well],
                }
            )

    uninterrupted = run_uninterrupted_plate(worker, output, field_specs)
    for well in WELLS:
        report["fields"][well].update(uninterrupted["fields"][well])

    interrupted = run_interrupted_plate(
        worker, output / "interrupted-resume", field_specs
    )
    comparison = compare_plate_runs(
        uninterrupted,
        interrupted,
        expected_total_objects=sum(EXPECTED_OBJECTS.values()),
    )
    report["interrupted_resume"] = {
        key: value
        for key, value in interrupted.items()
        if key not in {"per_object", "exports"}
    }
    report["comparison"] = comparison
    store(output / "receipt.json", report)
    print(
        json.dumps(
            {
                **{
                    w: {
                        k: field[k]
                        for k in (
                            "objects",
                            "foreground_pixels",
                            "reporter_sum",
                            "reporter_pixel_weighted_mean",
                        )
                    }
                    for w, field in report["fields"].items()
                },
                "interrupted_resume": {
                    "equal_to_uninterrupted": comparison["equal"],
                    "total_objects": comparison["total_objects"],
                    "worker_exit_code": interrupted["interruption"]["returncode"],
                    "resumed_wells": interrupted["resumed_wells"],
                    "job_count": interrupted["final_db"]["job_count"],
                    "result_count": interrupted["final_db"]["result_count"],
                },
            },
            indent=2,
        )
    )


if __name__ == "__main__":
    main()
