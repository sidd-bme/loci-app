"""Conditional desktop activity against independent connections to synthetic studies."""

from __future__ import annotations

import json
import os

import pytest

from loci_engine import research_activity, research_rpc
from loci_engine.research_project import ResearchProject
from loci_engine.workbench import Workbench


@pytest.fixture
def study(tmp_path, monkeypatch):
    project = ResearchProject.create(tmp_path / "activity.loci-study", "Synthetic activity")
    monkeypatch.setattr(research_rpc, "_ACTIVE", None)
    params = {"project": str(project.root), "project_id": project.meta["project_id"]}

    def read(cursor=None, **kwargs):
        return research_rpc.dispatch_research(
            "research_activity", {**params, "cursor": cursor, **kwargs}
        )

    yield project, read
    if research_rpc._ACTIVE:
        research_rpc._ACTIVE.close()


def running(project, key="job"):
    job = project.submit("test", {"payload": "not in the activity signal"}, key)
    return project.update_job(job["id"], expected_state="queued", state="running", pid=os.getpid())


def test_idle_progress_and_dropped_reply_only_read_active_jobs(study, monkeypatch):
    project, read = study
    first = running(project)
    second = running(project, "other")
    baseline = read()
    assert baseline["kind"] == "snapshot"
    token = baseline["cursor"]
    with monkeypatch.context() as patch:

        def no_history(*args, **kwargs):
            pytest.fail("Activity probe rebuilt study history")

        patch.setattr(Workbench, "navigation_snapshot", no_history)
        patch.setattr(ResearchProject, "list_jobs", no_history)
        assert read(token) == {
            "kind": "idle",
            "project_id": project.meta["project_id"],
            "cursor": token,
        }
        for value in (0.1, 0.25, 0.5):
            latest = project.update_job(first["id"], expected_state="running", progress=value)
        progress = read(token)
        assert progress["kind"] == "progress"
        assert progress["changes"] == [
            {k: latest[k] for k in ("id", "progress", "updated_at", "request_hash")}
        ]
        assert "pid" not in json.dumps(progress) and len(json.dumps(progress)) < 512
        assert read(progress["cursor"])["kind"] == "idle"
    # A client that missed this progress reply cannot keep applying deltas.
    reset = read(token)
    assert reset["kind"] == "snapshot" and reset["cursor"] != token
    assert [job["progress"] for job in reset["snapshot"]["jobs"]] == [0.5, 0]
    project.update_job(second["id"], expected_state="running", cancel_requested=True)
    cancelled = read(reset["cursor"])
    assert cancelled["kind"] == "snapshot" and cancelled["snapshot"]["jobs"][1]["cancel_requested"]
    project.update_job(second["id"], expected_state="running", state="cancelled")
    assert read(cancelled["cursor"])["snapshot"]["jobs"][1]["state"] == "cancelled"


def test_write_during_snapshot_and_new_worker_reconcile(study, monkeypatch):
    project, read = study
    original = Workbench.navigation_snapshot

    def racing_snapshot(self):
        snapshot = original(self)
        running(project)
        return snapshot

    with monkeypatch.context() as patch:
        patch.setattr(Workbench, "navigation_snapshot", racing_snapshot)
        before = read()
    assert before["snapshot"]["jobs"] == []
    after = read(before["cursor"])
    assert after["snapshot"]["jobs"][0]["state"] == "running"
    assert read(after["cursor"])["kind"] == "idle"
    research_rpc._ACTIVE.close()
    research_rpc._ACTIVE = None
    reopened = read(after["cursor"])
    assert reopened["kind"] == "snapshot" and reopened["cursor"] != after["cursor"]
    assert reopened["snapshot"] == after["snapshot"]


def test_periodic_recovery_and_process_loss_without_a_write(study, monkeypatch):
    project, read = study
    running(project)
    start = read()
    watch = research_rpc._ACTIVE.activity_cursor
    watch.refresh_at = 0
    refreshed = read(start["cursor"])
    assert refreshed["kind"] == "snapshot"
    monkeypatch.setattr(research_activity, "process_alive", lambda pid: False)
    monkeypatch.setattr("loci_engine.research_jobs.process_alive", lambda pid: False)
    interrupted = read(refreshed["cursor"])
    assert interrupted["snapshot"]["jobs"][0]["state"] == "interrupted"


def test_activity_is_scoped_and_bounded(study):
    project, read = study
    with pytest.raises(ValueError, match="another study"):
        read(project_id="0" * 32)
    for bad in ("", "0" * 33, 1, {}):
        with pytest.raises(ValueError):
            read(bad)
    with pytest.raises(ValueError):
        read(operation="approve_request")
    for n in range(research_activity.MAX_ACTIVE_JOBS + 1):
        project.submit("test", {}, str(n))
    fallback = read()
    assert fallback["kind"] == "snapshot" and fallback["cursor"] is None
    assert len(fallback["snapshot"]["jobs"]) == research_activity.MAX_ACTIVE_JOBS + 1


def test_oversize_request_stays_out_of_fast_path(study):
    project, read = study
    project.submit("test", {"payload": "a" * research_activity.MAX_ACTIVE_BYTES}, "large")
    assert read()["cursor"] is None
