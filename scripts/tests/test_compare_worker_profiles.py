"""Small synthetic checks only. No frozen bundle or desktop is opened."""

import importlib.util
import json
import os
import sys
from pathlib import Path
from types import SimpleNamespace

import pytest

DRIVER = Path(__file__).resolve().parents[1] / "qa" / "compare_worker_profiles.py"
spec = importlib.util.spec_from_file_location("compare_worker_profiles", DRIVER)
comparison = importlib.util.module_from_spec(spec)
spec.loader.exec_module(comparison)


@pytest.fixture
def windows_pipe(monkeypatch, tmp_path):
    """Exercise the Windows I/O branch over actual anonymous pipes on any test host."""
    monkeypatch.setattr(comparison, "sys", SimpleNamespace(platform="win32"))
    monkeypatch.setenv("SYSTEMROOT", os.environ.get("SYSTEMROOT", r"C:\Windows"))
    monkeypatch.setenv("HF_TOKEN", "private")
    monkeypatch.setenv("HTTPS_PROXY", "https://private.invalid")
    monkeypatch.setenv("LOCI_MODEL_HOME", "unrelated")

    def start(script):
        return comparison.worker([sys.executable, "-I", "-S", "-u", "-c", script], tmp_path)

    return start


def test_windows_rpc_persistent_worker_and_isolated_environment(windows_pipe, tmp_path):
    script = """
import json, os, sys
for line in sys.stdin:
    request = json.loads(line)
    data = {key: os.environ.get(key) for key in request["params"]["keys"]}
    data["text"] = "x" * 100_000
    print(json.dumps({"id": request["id"], "result": data}))
"""
    with windows_pipe(script) as (process, _):
        keys = ["USERPROFILE", "TEMP", "LOCI_MODEL_HOME", "HF_HUB_OFFLINE", "ORT_DISABLE_TELEMETRY"]
        result = comparison.rpc(process, "first", keys=keys)
        assert result.pop("text") == "x" * 100_000
        profile = Path(result["USERPROFILE"])
        assert profile.parent == tmp_path
        assert Path(result["TEMP"]) == profile / "tmp"
        assert Path(result["LOCI_MODEL_HOME"]) == profile / "models"
        assert result["HF_HUB_OFFLINE"] == result["ORT_DISABLE_TELEMETRY"] == "1"
        forbidden = ["HF_TOKEN", "HTTPS_PROXY", "PYTHONPATH"]
        after = comparison.rpc(process, "second", keys=forbidden)
        assert all(after[key] is None for key in forbidden)
    assert process.returncode == 0
    assert not profile.exists()


@pytest.mark.parametrize(
    "script, error",
    [
        ("print('x' * 1024)", "Invalid response"),
        ("sys.stdout.write('{}')", "Invalid response"),
        ('print(\'{"id":"other","result":{}}\')', "Worker failed"),
    ],
)
def test_windows_rpc_rejects_oversize_partial_and_wrong_id(
    windows_pipe, monkeypatch, script, error
):
    monkeypatch.setattr(comparison, "MAX_REPLY", 128)
    with (
        pytest.raises(ValueError, match=error),
        windows_pipe("import sys; sys.stdin.readline(); " + script) as (process, _),
    ):
        comparison.rpc(process, "first")
    assert process.returncode is not None


def test_windows_rpc_reaps_stalled_worker_and_removes_profile(windows_pipe, monkeypatch, tmp_path):
    monkeypatch.setattr(comparison, "RPC_TIMEOUT", 0.1)
    with (
        pytest.raises(TimeoutError, match="did not complete stalled"),
        windows_pipe("import sys; sys.stdin.readline(); sys.stdin.readline()") as (process, _),
    ):
        comparison.rpc(process, "stalled")
    assert process.returncode is not None
    assert not list(tmp_path.iterdir())


def test_code_digest_ignores_reference_sharing_but_retains_identity_and_logic():
    base = compile("def f(): return 51", "example.py", "exec")
    digest = comparison.code_digest
    assert digest(base) == digest(compile("def f(): return 51", "example.py", "exec"))
    assert digest(base) != digest(compile("def f(): return 52", "example.py", "exec"))
    assert digest(base) != digest(compile("def f(): return 51", "other.py", "exec"))
    value = "some dynamically created reference " * 2
    copies = (value.encode().decode(), value.encode().decode())
    assert copies[0] is not copies[1]
    assert digest(base.replace(co_consts=copies)) == digest(base.replace(co_consts=(value, value)))


def test_tree_counts_inodes_and_never_follows_links(tmp_path):
    root = tmp_path / "tree"
    root.mkdir()
    data = root / "sparse"
    with data.open("wb") as stream:
        stream.truncate(1024**2)
    os.link(data, root / "duplicate")
    (root / "parent").symlink_to(tmp_path, target_is_directory=True)
    (tmp_path / "outside").write_bytes(b"unrelated")
    (root / "dead").symlink_to(tmp_path / "absent")
    measured = comparison.tree_size(root)
    expected = (root, data, root / "parent", root / "dead")
    assert measured == {
        "logical_bytes": 1024**2,
        "allocated_bytes": sum(path.lstat().st_blocks * 512 for path in expected),
        "files": 1,
        "links": 2,
    }
    with pytest.raises(ValueError, match="plain directory"):
        comparison.tree_size(root / "parent")


def test_estimates_distinguish_replacement_and_installation_alongside_core():
    def size(value):
        return {"logical_bytes": value, "allocated_bytes": value * 2}

    result = comparison.estimates(size(75), size(50), size(75), size(12))
    assert result["logical_bytes"] == {
        "app_shell": 25,
        "full_replacing_core": 100,
        "core_saving": 25,
        "core_saving_percent": 25.0,
        "meets_25_percent_target": True,
        "core_plus_full": 150,
        "core_plus_full_and_cached_pack": 162,
    }
    assert result["allocated_bytes"]["core_plus_full"] == 300
    smaller = comparison.estimates(size(76), size(51), size(75))["allocated_bytes"]
    assert not smaller["meets_25_percent_target"]
    assert smaller["core_plus_full_and_cached_pack"] is None


@pytest.fixture
def inputs(tmp_path):
    app = tmp_path / "Loci.app"
    resources = app / "Contents" / "Resources"
    core = resources / "loci-engine"
    full = tmp_path / "full"
    for folder in (full, core, app / "Contents" / "MacOS"):
        folder.mkdir(parents=True)
    (full / "loci-engine").write_bytes(b"full")
    (core / "loci-engine").write_bytes(b"core")
    (app / "Contents" / "MacOS" / "Loci").write_bytes(b"desktop")
    (resources / "app.asar").write_bytes(b"asar")
    (resources / "loci-build-identity.json").write_text(
        json.dumps(
            {
                "schema": "loci.development-build/v1",
                "sourceDirty": False,
                "sourceRevision": "a" * 40,
                "sourceTree": "b" * 40,
                "buildNumber": 107,
            }
        )
    )
    pack = tmp_path / "worker.locipack"
    pack.write_bytes(b"compressed")
    return SimpleNamespace(
        app=app, core=core, full=full, output=tmp_path / "new", source_commit="a" * 40, pack=pack
    )


def test_wrong_build_and_output_aliases_fail_before_starting_a_worker(inputs, monkeypatch):
    monkeypatch.setattr(comparison, "worker", lambda *_: pytest.fail("unexpected worker"))
    with pytest.raises(ValueError, match="clean core app"):
        comparison.compare(SimpleNamespace(**{**vars(inputs), "source_commit": "b" * 40}))
    for destination in (inputs.core / "new", inputs.output.parent):
        with pytest.raises(ValueError, match="fresh output"):
            comparison.compare(SimpleNamespace(**{**vars(inputs), "output": destination}))
    monkeypatch.setattr(comparison, "frozen_code", lambda exe: exe.read_bytes())
    with pytest.raises(ValueError, match="Different embedded"):
        comparison.compare(inputs)
    assert not inputs.output.exists()


@pytest.mark.parametrize("different", [False, True])
def test_only_matching_numerical_outputs_publish_a_compact_report(inputs, monkeypatch, different):
    monkeypatch.setattr(comparison, "frozen_code", lambda _: {"sha256": "e" * 64})

    def observe(command, root, image, digest, variant):
        assert comparison.sha(image) == digest
        assert root.is_relative_to(inputs.output)
        return {
            "engine_version": "0.2.0",
            "variant": variant,
            "numerical_check": {"objects": 3 if different and variant == "full" else 2},
        }

    monkeypatch.setattr(comparison, "observe", observe)
    if different:
        with pytest.raises(ValueError, match="numerical_check"):
            comparison.compare(inputs)
        assert not list(inputs.output.iterdir())
        return
    report = comparison.compare(inputs)
    path = inputs.output / "comparison.json"
    assert list(inputs.output.iterdir()) == [path]
    assert json.loads(path.read_text()) == report
    assert str(inputs.output.parent) not in path.read_text()
    assert (
        report["observed"]["compressed_worker_pack"]["logical_bytes"] == inputs.pack.stat().st_size
    )
    assert report["observed"]["trees"]["app"] == comparison.tree_size(inputs.app)
    with pytest.raises(ValueError, match="fresh output"):
        comparison.compare(inputs)


@pytest.mark.skipif(sys.platform != "darwin", reason="macOS worker RSS snapshots")
def test_real_source_worker_ome_tile_segmentation_and_measurements(tmp_path):
    from loci_engine.capabilities import capability_inventory

    root = tmp_path.resolve()
    path = root / "worker.ome.tif"
    digest = comparison.fixture(path)
    observed = comparison.observe(
        [sys.executable, "-m", "loci_engine.worker"],
        root,
        path,
        digest,
        capability_inventory()["variant"],
    )
    assert observed["idle_after_health_rss_bytes"] > 0
    assert observed["idle_after_tile_rss_bytes"] > 0
    assert observed["start_to_first_tile_ms"] >= observed["import_to_first_tile_ms"] > 0
    assert observed["numerical_check"]["objects"] == 2
    assert observed["numerical_check"]["foreground_pixels"] == 325
    assert observed["numerical_check"]["signal_sums_by_label"] == {"1": 96840, "2": 631994}
