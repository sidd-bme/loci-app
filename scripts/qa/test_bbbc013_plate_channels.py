"""Offline synthetic smoke and fail-closed tests for the BBBC013 plate recovery driver."""

import json
import os
import subprocess
import sys
import tempfile
import unittest
import uuid
from pathlib import Path

import numpy as np
import tifffile

QA_DIR = Path(__file__).resolve().parent
REPO_ROOT = QA_DIR.parents[1]
ENGINE_SRC = REPO_ROOT / "engine" / "src"
if str(QA_DIR) not in sys.path:
    sys.path.insert(0, str(QA_DIR))

import bbbc013_plate_channels as driver  # noqa: E402

SYNTHETIC_SELECTION = {
    "x": 0,
    "y": 0,
    "width": 48,
    "height": 48,
    "z": 0,
    "t": 0,
    "level": 0,
    "c": 1,
}


def worker_command_and_env():
    env = os.environ.copy()
    existing = env.get("PYTHONPATH")
    env["PYTHONPATH"] = (
        f"{ENGINE_SRC}{os.pathsep}{existing}" if existing else str(ENGINE_SRC)
    )
    return [sys.executable, "-m", "loci_engine.worker"], env


def write_synthetic_field(
    directory,
    name,
    *,
    channel_names,
    segmentation_index,
    measurement_index,
    dna_boxes,
    reporter_base,
):
    """Create a small deterministic 2-channel uint8 CYX OME-TIFF with exact objects."""
    height, width = SYNTHETIC_SELECTION["height"], SYNTHETIC_SELECTION["width"]
    dna = np.full((height, width), 10, dtype=np.uint8)
    for y0, y1, x0, x1, value in dna_boxes:
        dna[y0:y1, x0:x1] = value
    # Deterministic non-uniform reporter values across every pixel (0..255).
    yy, xx = np.indices((height, width), dtype=np.int32)
    reporter = ((reporter_base + yy * 3 + xx * 5) % 251).astype(np.uint8)

    planes = [None, None]
    planes[segmentation_index] = dna
    planes[measurement_index] = reporter
    stacked = np.stack(planes)

    path = directory / f"{name}.ome.tif"
    tifffile.imwrite(
        path,
        stacked,
        photometric="minisblack",
        ome=True,
        metadata={"axes": "CYX", "Channel": {"Name": list(channel_names)}},
    )
    np.testing.assert_array_equal(tifffile.imread(path), stacked, strict=True)
    return {
        "name": name,
        "ome_path": path,
        "ome_sha256": driver.sha(path),
        "originals": [reporter, dna],
        "channel_names": list(channel_names),
        "segmentation_index": segmentation_index,
        "measurement_index": measurement_index,
        "expected_objects": int(driver.oracle(dna).max()),
    }


def make_synthetic_plate(directory, *, swap_second_field=False):
    # Boxes sized >= 25 pixels with intensity > 50, plus one sub-threshold and one too-small box.
    field_a_boxes = [
        (2, 8, 3, 9, 120),  # 36 px -> label 1
        (16, 22, 10, 16, 200),  # 36 px -> label 2
        (30, 36, 28, 35, 180),  # 42 px -> label 3
        (40, 44, 2, 6, 150),  # 16 px (< 25) -> excluded
        (2, 8, 36, 42, 50),  # == 50 (not > 50) -> excluded
    ]
    field_b_boxes = [
        (4, 10, 6, 12, 160),  # 36 px -> label 1
        (24, 31, 20, 27, 240),  # 49 px -> label 2
    ]
    second_names = ["DNA", "FKHR-GFP"] if swap_second_field else list(driver.NAMES)
    second_seg, second_meas = (0, 1) if swap_second_field else (1, 0)
    spec_a = write_synthetic_field(
        directory,
        "A01",
        channel_names=driver.NAMES,
        segmentation_index=1,
        measurement_index=0,
        dna_boxes=field_a_boxes,
        reporter_base=17,
    )
    spec_b = write_synthetic_field(
        directory,
        "A12",
        channel_names=second_names,
        segmentation_index=second_seg,
        measurement_index=second_meas,
        dna_boxes=field_b_boxes,
        reporter_base=73,
    )
    assert spec_a["expected_objects"] == 3
    assert spec_b["expected_objects"] == 2
    return [spec_a, spec_b]


class BBBC013PlateRecoveryTests(unittest.TestCase):
    def test_oracle_threshold_connectivity_and_expected_counts(self):
        self.assertEqual(driver.EXPECTED_OBJECTS, {"A01": 297, "A12": 164})
        self.assertEqual(sum(driver.EXPECTED_OBJECTS.values()), 461)

        dna = np.zeros((20, 20), dtype=np.uint8)
        # 5x5 block > 50 -> label 1 (25 px)
        dna[1:6, 2:7] = 51
        # Diagonal touching 5x5 block -> separate 4-connected component -> label 2
        dna[6:11, 7:12] = 90
        # 4x6 block -> 24 px (< 25) -> excluded
        dna[13:17, 1:7] = 255
        # 6x6 block at exact threshold 50 -> excluded (strict > 50)
        dna[13:19, 12:18] = 50
        labels = driver.oracle(dna)
        self.assertEqual(labels.dtype, np.uint32)
        self.assertEqual(int(labels.max()), 2)
        self.assertEqual(int((labels == 1).sum()), 25)
        self.assertEqual(int((labels == 2).sum()), 25)

    def test_synthetic_plate_interruption_resume_matches_uninterrupted(self):
        worker_cmd, env = worker_command_and_env()
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            inputs = root / "inputs"
            inputs.mkdir()
            specs = make_synthetic_plate(inputs, swap_second_field=False)

            uninterrupted_dir = root / "uninterrupted"
            uninterrupted_dir.mkdir()
            uninterrupted = driver.run_uninterrupted_plate(
                worker_cmd,
                uninterrupted_dir,
                specs,
                selection=SYNTHETIC_SELECTION,
                env=env,
            )
            interrupted = driver.run_interrupted_plate(
                worker_cmd,
                root / "interrupted-resume",
                specs,
                selection=SYNTHETIC_SELECTION,
                env=env,
            )
            comparison = driver.compare_plate_runs(
                uninterrupted, interrupted, expected_total_objects=5
            )
            self.assertTrue(comparison["equal"])
            self.assertEqual(comparison["total_objects"], 5)
            self.assertNotEqual(interrupted["interruption"]["returncode"], 0)
            self.assertEqual(interrupted["resumed_wells"], ["A12"])
            self.assertEqual(interrupted["final_db"]["job_count"], 2)
            self.assertEqual(interrupted["final_db"]["result_count"], 2)

            # Verify verify_export fails closed if expected_objects disagrees.
            with self.assertRaises(AssertionError):
                driver.verify_export(
                    interrupted["exports"]["A12"],
                    interrupted["fields"]["A12"]["request"],
                    specs[1]["originals"],
                    channel_names=specs[1]["channel_names"],
                    expected_objects=specs[1]["expected_objects"] + 1,
                    expected_job_id=interrupted["fields"]["A12"]["job_id"],
                )

            # Verify compare_exports fails closed if channel_roles or labels diverge.
            wf_path = interrupted["exports"]["A12"] / "workflow.json"
            wf_orig = wf_path.read_text()
            wf_doc = json.loads(wf_orig)
            wf_doc["workflow"]["channel_roles"]["measurement"]["assigned"]["name"] = (
                "WRONG-CHANNEL"
            )
            wf_path.write_text(json.dumps(wf_doc))
            with self.assertRaises(AssertionError):
                driver.compare_exports(
                    uninterrupted["exports"]["A12"], interrupted["exports"]["A12"]
                )
            wf_path.write_text(wf_orig)

            tampered_labels = interrupted["exports"]["A12"] / "labels.npy"
            arr = np.load(tampered_labels)
            arr[0, 0] = 99
            np.save(tampered_labels, arr)
            with self.assertRaises(AssertionError):
                driver.compare_exports(
                    uninterrupted["exports"]["A12"], interrupted["exports"]["A12"]
                )

    def test_swapped_channel_plate_survives_interruption_and_matches_uninterrupted(self):
        worker_cmd, env = worker_command_and_env()
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            inputs = root / "inputs"
            inputs.mkdir()
            specs = make_synthetic_plate(inputs, swap_second_field=True)

            uninterrupted_dir = root / "uninterrupted"
            uninterrupted_dir.mkdir()
            uninterrupted = driver.run_uninterrupted_plate(
                worker_cmd,
                uninterrupted_dir,
                specs,
                selection=SYNTHETIC_SELECTION,
                env=env,
            )
            interrupted = driver.run_interrupted_plate(
                worker_cmd,
                root / "interrupted-resume",
                specs,
                selection=SYNTHETIC_SELECTION,
                env=env,
            )
            comparison = driver.compare_plate_runs(
                uninterrupted, interrupted, expected_total_objects=5
            )
            self.assertTrue(comparison["equal"])
            roles_a12 = interrupted["fields"]["A12"]["request"]["channel_roles"]
            self.assertEqual(roles_a12["segmentation"]["reference"]["index"], 1)
            self.assertEqual(roles_a12["segmentation"]["assigned"]["index"], 0)
            self.assertEqual(roles_a12["measurement"]["reference"]["index"], 0)
            self.assertEqual(roles_a12["measurement"]["assigned"]["index"], 1)

    def test_duplicate_delivery_is_idempotent_and_never_duplicates_results(self):
        worker_cmd, env = worker_command_and_env()
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            specs = make_synthetic_plate(root, swap_second_field=False)
            study = root / "Duplicate.loci-study"
            log = root / "worker.stderr"
            batch_id = uuid.uuid4().hex

            with driver.native(worker_cmd, study, log, env=env) as rpc:
                rpc("research_create", path=str(study), title="Duplicate delivery")
                sources = rpc(
                    "research_import",
                    paths=[str(spec["ome_path"]) for spec in specs],
                    kind="files",
                    include_import_receipt=True,
                )["imported_sources"]
                workflow = rpc(
                    "research_execute",
                    operation="workflow_save",
                    request={
                        "expected_revision": 0,
                        "workflow_id": uuid.uuid4().hex,
                        "definition": driver.definition(),
                    },
                )["workflow"]
                requests = driver._preflight_fields(
                    rpc, workflow, sources, specs, SYNTHETIC_SELECTION
                )
                key_a01 = f"loci-batch:{batch_id}:initial:00000"
                key_a12 = f"loci-batch:{batch_id}:initial:00001"
                job_a01 = rpc(
                    "research_submit",
                    operation="workflow_run",
                    request_key=key_a01,
                    request=requests["A01"],
                )
                job_a12 = rpc(
                    "research_submit",
                    operation="workflow_run",
                    request_key=key_a12,
                    request=requests["A12"],
                )
                first_run = rpc("research_run", job_id=job_a01["id"])
                self.assertEqual(first_run["job"]["state"], "succeeded")
                rpc.interrupt()

            with driver.native(worker_cmd, study, log, env=env) as rpc:
                # Duplicate submission with exact same key & request returns original job.
                dup_job = rpc(
                    "research_submit",
                    operation="workflow_run",
                    request_key=key_a01,
                    request=requests["A01"],
                )
                self.assertEqual(dup_job["id"], job_a01["id"])
                self.assertEqual(dup_job["state"], "succeeded")
                self.assertEqual(dup_job["result_ids"], [first_run["result"]["id"]])

                # Same key with different parameters must fail closed.
                with self.assertRaisesRegex(
                    RuntimeError, "Repeated submission key has different parameters"
                ):
                    rpc(
                        "research_submit",
                        operation="workflow_run",
                        request_key=key_a01,
                        request=requests["A12"],
                    )

                # Re-running a succeeded job returns the existing result with no duplicate.
                replay = rpc("research_run", job_id=job_a01["id"])
                self.assertEqual(replay["job"]["id"], job_a01["id"])
                self.assertEqual(replay["result"]["id"], first_run["result"]["id"])
                self.assertEqual(
                    replay["result"]["revision_hash"],
                    first_run["result"]["revision_hash"],
                )

                # Resume remaining queued field.
                second_run = rpc("research_run", job_id=job_a12["id"])
                self.assertEqual(second_run["job"]["state"], "succeeded")

            db = driver.study_db_state(study)
            self.assertEqual(len(db["jobs"]), 2)
            self.assertEqual(len(db["results"]), 2)
            self.assertEqual(len(db["workflow_runs"]), 2)

    def test_mutated_second_field_refuses_resume_without_corrupting_first(self):
        worker_cmd, env = worker_command_and_env()
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            specs = make_synthetic_plate(root, swap_second_field=False)
            study = root / "Mutated.loci-study"
            log = root / "worker.stderr"
            batch_id = uuid.uuid4().hex

            with driver.native(worker_cmd, study, log, env=env) as rpc:
                rpc("research_create", path=str(study), title="Mutated input")
                sources = rpc(
                    "research_import",
                    paths=[str(spec["ome_path"]) for spec in specs],
                    kind="files",
                    include_import_receipt=True,
                )["imported_sources"]
                workflow = rpc(
                    "research_execute",
                    operation="workflow_save",
                    request={
                        "expected_revision": 0,
                        "workflow_id": uuid.uuid4().hex,
                        "definition": driver.definition(),
                    },
                )["workflow"]
                requests = driver._preflight_fields(
                    rpc, workflow, sources, specs, SYNTHETIC_SELECTION
                )
                job_a01 = rpc(
                    "research_submit",
                    operation="workflow_run",
                    request_key=f"loci-batch:{batch_id}:initial:00000",
                    request=requests["A01"],
                )
                job_a12 = rpc(
                    "research_submit",
                    operation="workflow_run",
                    request_key=f"loci-batch:{batch_id}:initial:00001",
                    request=requests["A12"],
                )
                first_run = rpc("research_run", job_id=job_a01["id"])
                self.assertEqual(first_run["job"]["state"], "succeeded")
                rpc.interrupt()

            # Mutate the second field's source file on disk before cold reopen.
            second_path = specs[1]["ome_path"]
            second_bytes = bytearray(second_path.read_bytes())
            second_bytes[-1] ^= 0xFF
            second_path.write_bytes(bytes(second_bytes))

            with driver.native(worker_cmd, study, log, env=env) as rpc:
                with self.assertRaises(RuntimeError):
                    rpc("research_run", job_id=job_a12["id"])
                snap = rpc("research_snapshot")
                jobs_by_id = {job["id"]: job for job in snap["jobs"]}
                self.assertEqual(jobs_by_id[job_a01["id"]]["state"], "succeeded")
                self.assertEqual(jobs_by_id[job_a12["id"]]["state"], "failed")
                self.assertEqual(jobs_by_id[job_a12["id"]]["result_ids"], [])
                self.assertEqual(len(snap["results"]), 1)
                self.assertEqual(snap["results"][0]["id"], first_run["result"]["id"])

            db = driver.study_db_state(study)
            self.assertEqual(len(db["jobs"]), 2)
            self.assertEqual(len(db["results"]), 1)

    def test_cli_identity_checks_remain_strict(self):
        script = QA_DIR / "bbbc013_plate_channels.py"
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            resources = root / "Resources"
            resources.mkdir()
            commit = "a" * 40
            # Reject invalid short commit.
            bad_commit = subprocess.run(
                [
                    sys.executable,
                    str(script),
                    "--archive",
                    str(root / "a.zip"),
                    "--platemap",
                    str(root / "p.txt"),
                    "--resources",
                    str(resources),
                    "--output",
                    str(root / "out1"),
                    "--source-commit",
                    "abc123",
                ],
                capture_output=True,
                text=True,
            )
            self.assertNotEqual(bad_commit.returncode, 0)
            self.assertIn("40-character Git commit", bad_commit.stderr)

            # Reject dirty package identity.
            (resources / "loci-build-identity.json").write_text(
                json.dumps({"sourceRevision": commit, "sourceDirty": True})
            )
            dirty = subprocess.run(
                [
                    sys.executable,
                    str(script),
                    "--archive",
                    str(root / "a.zip"),
                    "--platemap",
                    str(root / "p.txt"),
                    "--resources",
                    str(resources),
                    "--output",
                    str(root / "out2"),
                    "--source-commit",
                    commit,
                ],
                capture_output=True,
                text=True,
            )
            self.assertNotEqual(dirty.returncode, 0)
            self.assertIn("Package must be clean", dirty.stderr)


if __name__ == "__main__":
    unittest.main()
