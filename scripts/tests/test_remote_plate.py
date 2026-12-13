"""No cluster, network, app or external data. Use the worker with a local test transport."""

import hashlib
import json
import os
import sys
import time
from pathlib import Path

import numpy as np
import pytest
import tifffile
from scripts.qa import remote_plate as qa


def test_remote_approval_requires_pinned_training_field_and_matching_free_queue():
    config = {
        "source": {
            "dataset_url": "https://bbbc.broadinstitute.org/BBBC039",
            "sha256": qa.SOURCE,
            "official_split": "training",
            "license": "CC0",
        },
        "profile": {
            "scheduler": "pbspro",
            "queue": "free",
            "account": None,
            "resources": qa.CPU,
            "allow_direct_compute": False,
        },
        "runtime": {"wheel_sha256": "a" * 64},
    }
    assert qa.approved(config, "free")["expected_revision"] == 0
    for queue in [None, "wrong", " free", "free;"]:
        with pytest.raises(AssertionError):
            qa.approved(config, queue)
    for key, item in [
        ("source", {"sha256": "a" * 64}),
        ("source", {"official_split": "test"}),
        ("profile", {"scheduler": "direct"}),
        ("profile", {"account": "charged"}),
        ("profile", {"resources": {**qa.CPU, "gpus": 1}}),
        ("profile", {"allow_direct_compute": True}),
    ]:
        with pytest.raises(AssertionError):
            qa.approved({**config, key: {**config[key], **item}}, "free")


WORKER = """
import os
from dataclasses import replace
from pathlib import Path
from loci_engine import research_remote, worker
from test_research_remote import LocalTransport, TransportState

class Fixture(LocalTransport):
    def submit(self, request):
        with Path(os.environ['QA_COUNTER']).open('a') as f:
            f.write(request.request_key + '\\n')
        identity = super().submit(request)
        return replace(identity, remote_job_id=str(int(request.request_key[:8], 16)) + '.fixture')

research_remote._client_factory = lambda p: Fixture(p, TransportState())
worker.main()
"""


def test_two_field_cold_recovery_and_same_case_rerun(tmp_path, monkeypatch):
    engine = Path(__file__).resolve().parents[2] / "engine"
    monkeypatch.syspath_prepend(str(engine / "tests"))
    monkeypatch.syspath_prepend(str(engine / "src"))
    from test_research_remote import _profile_request

    counter = tmp_path / "calls"
    monkeypatch.setenv("QA_COUNTER", str(counter))
    monkeypatch.setenv("PYTHONPATH", os.pathsep.join(map(str, [engine / "tests", engine / "src"])))
    profile = {**_profile_request(tmp_path), "resources": qa.CPU}
    image = np.zeros((520, 696), dtype=np.uint16)
    for i, (x, y) in enumerate(qa.CROPS):
        image[y : y + 4, x : x + 4] = 1100 + i
        image[y + 4, x + 4] = 1200
    source = tmp_path / "input.tif"
    tifffile.imwrite(source, image)
    monkeypatch.setattr(qa, "SOURCE", qa.sha(source))
    labels = np.zeros((256, 256), dtype="<u4")
    labels[:4, :4] = 1
    labels[4, 4] = 2
    monkeypatch.setattr(qa, "ANCHOR", (2, 17, 18800, hashlib.sha256(labels.tobytes()).hexdigest()))
    paths = qa.fields(source, tmp_path)
    report = {"batch": "a" * 32, "scheduler_id_hashes": {}, "fields": {}, "interruptions": {}}
    receipt = tmp_path / "receipt.json"
    worker = [sys.executable, "-c", WORKER]
    study = tmp_path / "Fields.loci-study"

    def run():
        qa.drive(worker, study, profile, paths, report, receipt, time.monotonic() + 60)

    def lose_connection(seconds):
        assert seconds >= 10
        raise TimeoutError("fixture disconnect")

    monkeypatch.setattr(qa, "sleep", lose_connection)
    with pytest.raises(TimeoutError, match="fixture disconnect"):
        run()
    report = json.loads(receipt.read_text())
    assert set(report["interruptions"]) == {"submitted"}
    assert counter.read_text().splitlines() == [report["requests"][0][0]]
    monkeypatch.setattr(qa, "sleep", lambda _: None)
    run()
    report = json.loads(receipt.read_text())
    assert str(tmp_path) not in receipt.read_text()
    assert report["fields"]["1"]["raw_sum"] == 18816
    assert report["cancelled_before_transfer"] == report["requests"][2][0]
    run()
    assert counter.read_text().splitlines() == [item[0] for item in report["requests"][:2]]
    profile["queue"] = "another"
    with pytest.raises(AssertionError):
        run()
    paths[0].path.write_bytes(b"wrong")
    with pytest.raises(AssertionError):
        qa.fields(source, tmp_path)
    assert len(counter.read_text().splitlines()) == 2
