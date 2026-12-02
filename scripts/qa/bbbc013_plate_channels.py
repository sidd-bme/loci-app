"""Check the packaged mapped workflow against two published BBBC013v1 controls.

Supply the original BBBC013_v1_images_bmp.zip and BBBC013_v1_platemap_all.txt
from https://bbbc.broadinstitute.org/BBBC013, frozen app Resources, its expected
full Git source commit, and a fresh output directory. Uses NumPy, Pillow and tifffile; never downloads data.
Images by Ilya Ravkin (CC BY 3.0), Broad Bioimage Benchmark Collection,
Ljosa et al., doi:10.1038/nmeth.2083. Read only four BMP members.
"""

import argparse
import csv
import hashlib
import io
import json
import re
import struct
import subprocess
import uuid
import zipfile
from contextlib import contextmanager
from itertools import pairwise
from pathlib import Path

import numpy as np
import tifffile
from PIL import Image

ARCHIVE_SHA = "c059b569d96f70ad5626fad144867e6ece4353622119c46a8af8f9794f1e7985"
MAP_SHA = "e8db6666271d47962fa7d2abfa3ea965352b8e87bee461f2983d0f667bc7ff08"
WELLS = {"A01": 0, "A12": 150}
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
def native(worker, study, log):
    with (
        log.open("a") as errors,
        subprocess.Popen(
            [worker],
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=errors,
            text=True,
        ) as process,
    ):

        def rpc(method, **params):
            request_id = uuid.uuid4().hex
            if method != "research_create":
                params["project"] = str(study)
            msg = {"id": request_id, "method": method, "params": params}
            process.stdin.write(json.dumps(msg) + "\n")
            process.stdin.flush()
            response = json.loads(process.stdout.readline())
            assert response["id"] == request_id, response
            if "error" in response:
                raise RuntimeError(f"{method}: {response['error']}")
            return response["result"]

        try:
            yield rpc
        finally:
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


def mapped_request(workflow, reference, source):
    roles = {
        "reference_source_id": reference["id"],
        "reference_source_sha256": reference["sha256"],
    }
    for role, index in (("segmentation", 1), ("measurement", 0)):
        channel = {
            "index": index,
            "name": NAMES[index],
            "acquisition_name": NAMES[index],
        }
        roles[role] = {"reference": channel, "assigned": channel}
    return {
        "workflow_id": workflow["id"],
        "workflow_revision": workflow["revision"],
        "definition_sha256": workflow["data"]["definition_sha256"],
        "source_id": source["id"],
        "source_sha256": source["sha256"],
        "selection": SELECTION,
        "channel_roles": roles,
    }


def verify_export(directory, request, original):
    reporter, dna = original
    expected = oracle(dna)
    assert expected.max() > 0
    np.testing.assert_array_equal(
        np.load(directory / "labels.npy"), expected, strict=True
    )
    np.testing.assert_array_equal(
        tifffile.imread(directory / "labels.ome.tif"), expected, strict=True
    )
    np.testing.assert_array_equal(np.load(directory / "image.npy"), dna)
    context = json.loads((directory / "workflow.json").read_text())["workflow"]
    for key, value in request.items():
        assert context[key] == value, key
    result = json.loads((directory / "result.json").read_text())["result"]
    provenance = result["provenance"]
    assert result["source_sha256"] == request["source_sha256"]
    assert provenance["selection"] == SELECTION
    assert provenance["channel_metadata"]["original_names"] == NAMES
    assert (
        provenance["measurement_basis"] == "raw-selected-channel-values-on-result-grid"
    )
    assert (
        provenance["geometry"]["axes"] == "YX"
        and provenance["geometry"]["unit"] == "pixel"
    )
    assert provenance["processing"] == []
    counts = np.bincount(expected.ravel())
    sums = np.bincount(expected.ravel(), weights=reporter.ravel())
    with (directory / "objects.csv").open() as stream:
        rows = list(csv.DictReader(stream))
    assert sorted(int(row["label"]) for row in rows) == list(range(1, len(counts)))
    per_object = []
    for row in rows:
        label = int(row["label"])
        n, total = int(counts[label]), int(sums[label])
        assert int(row["voxel_count"]) == n and float(row["measure"]) == n
        assert row["measure_unit"] == "pixel^2", row["measure_unit"]
        for stat, number in (("mean", total / n), ("sum", total)):
            assert float(row[f"intensity:1: FKHR-GFP:{stat}"]) == number
        per_object.append(
            {
                "label": label,
                "pixels": n,
                "publisher_sum": total,
                "publisher_mean": total / n,
            }
        )
    n, total = int(counts[1:].sum()), int(sums[1:].sum())
    return {
        "objects": len(rows),
        "foreground_pixels": n,
        "reporter_sum": total,
        "reporter_pixel_weighted_mean": total / n,
        "labels_sha256": sha(directory / "labels.npy"),
        "objects_csv_sha256": sha(directory / "objects.csv"),
    }, per_object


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
    study = output / "Controls.loci-study"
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
    originals = {}
    with zipfile.ZipFile(args.archive) as archive:
        for well, dose in WELLS.items():
            originals[well], field = prepare_field(archive, well, output)
            report["fields"][well] = {**field, "wortmannin_nM": dose}
    log = output / "worker.stderr"
    with native(worker, study, log) as rpc:
        rpc("research_create", path=str(study), title="BBBC013 control reproducibility")
        sources = rpc(
            "research_import",
            paths=[str(output / f"{w}.ome.tif") for w in WELLS],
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
        requests = {}
        for well, source in zip(WELLS, sources, strict=True):
            assert source["sha256"] == report["fields"][well]["ome_sha256"]
            req = mapped_request(workflow, sources[0], source)
            preflight = rpc(
                "research_execute", operation="workflow_preflight", request=req
            )
            assert (
                preflight["channel_roles"] == req["channel_roles"]
                and preflight["selection"] == SELECTION
            )
            requests[well] = req
        jobs = {}
        for well, request in requests.items():
            jobs[well] = rpc(
                "research_submit",
                operation="workflow_run",
                request_key=f"bbbc013-{well}",
                request=request,
            )["id"]
    # Reopen the queued native requests in another worker before execution.
    with native(worker, study, log) as rpc:
        for well, job_id in jobs.items():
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
                destination, requests[well], originals[well]
            )
            store(output / f"{well}-publisher-readback.json", objects)
            report["fields"][well].update(
                numbers, job_id=job_id, **binding, request=requests[well]
            )
    with native(worker, study, log) as rpc:
        for job in jobs.values():
            assert (
                rpc(
                    "research_execute",
                    operation="workflow_status",
                    request={"run_id": job},
                )["state"]
                == "exported"
            )
    store(output / "receipt.json", report)
    print(
        json.dumps(
            {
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
            indent=2,
        )
    )


if __name__ == "__main__":
    main()
