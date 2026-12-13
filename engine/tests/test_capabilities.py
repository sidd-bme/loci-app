"""The local worker inventory is a read-only report, never a grant or model check."""

import json
import subprocess
import sys
from importlib.machinery import ModuleSpec

import pytest

from loci_engine import ENGINE_VERSION, capabilities, cli, worker

TORCH = {"torch", "torchvision", "cellpose"}
CORE = {
    "core",
    "cell-analysis",
    "pathology-large-2d",
    "scientific-volumes",
    "remote-compute",
    "onnx",
}


@pytest.mark.parametrize(
    ("absent", "variant", "unavailable"),
    [
        (set(), "full", set()),
        ({"bioimage_cpp"}, "full", {"livecell"}),
        (TORCH | {"bioimage_cpp"}, "core", {"local-torch", "livecell"}),
        ({"torchvision"}, "incomplete", {"local-torch"}),
        ({"torch"}, "incomplete", {"local-torch", "livecell"}),
        ({"onnxruntime"}, "incomplete", {"onnx"}),
        ({"cv2"}, "incomplete", {"core"}),
        ({"openslide_bin"}, "incomplete", {"pathology-large-2d"}),
        ({"h5py"}, "incomplete", {"scientific-volumes"}),
        ({"loci_engine.remote_compute"}, "incomplete", {"remote-compute"}),
    ],
)
def test_worker_and_cli_report_same_local_modules(
    monkeypatch, capsys, absent, variant, unavailable
):
    monkeypatch.setattr(capabilities, "_module_present", lambda name: name not in absent)
    result = worker.dispatch("capability_inventory", {})
    assert result["schema"] == "loci.capability-inventory/v1"
    assert result["engine_version"] == ENGINE_VERSION
    assert result["target"] == "local"
    assert result["variant"] == variant
    assert result["workspace_enabled"] is None and result["agent_granted"] is None
    items = {item["id"]: item for item in result["capabilities"]}
    assert len(items) == len(result["capabilities"])
    assert items.keys() == CORE | {"local-torch", "livecell"}
    assert set(items["local-torch"]["required_modules"]) == TORCH
    assert set(items["livecell"]["required_modules"]) == {"torch", "bioimage_cpp"}
    assert {key for key, item in items.items() if not item["installed"]} == unavailable
    for key, item in items.items():
        assert set(item["missing_modules"]) == set(item["required_modules"]) & absent
        if key in unavailable:
            assert item["execution"] == "unavailable"
        elif key in {"local-torch", "livecell", "onnx"}:
            assert item["execution"] == "model-required"
        elif key == "remote-compute":
            assert item["execution"] == "target-required"
        else:
            assert item["execution"] == "unchecked"
    assert cli.main(["capabilities", "--json"]) == 0
    output = capsys.readouterr()
    assert output.err == ""
    assert json.loads(output.out) == result


def test_ambiguous_installation_is_incomplete_and_path_free(monkeypatch):
    def find_spec(name):
        if name == "torch":
            raise OSError("Cannot read /private/lib/torch")
        if name == "torchvision":
            return ModuleSpec(name, loader=None)
        return None if name == "cellpose" else ModuleSpec(name, loader=object())

    monkeypatch.setattr(capabilities.importlib.util, "find_spec", find_spec)
    result = capabilities.capability_inventory()
    assert result["variant"] == "incomplete"
    torch = next(item for item in result["capabilities"] if item["id"] == "local-torch")
    assert not torch["installed"]
    assert set(torch["missing_modules"]) == TORCH
    assert "/private" not in json.dumps(result)


def test_inventory_disallows_parameters_and_shows_missing_modules(monkeypatch, capsys):
    with pytest.raises(ValueError, match="capability_inventory"):
        worker.dispatch("capability_inventory", {"install": "local-torch"})
    assert cli.main(["capabilities", "--install", "local-torch", "--json"]) == 2
    assert not capsys.readouterr().out
    monkeypatch.setattr(capabilities, "_module_present", lambda name: name not in TORCH)
    monkeypatch.setenv("COLUMNS", "80")
    assert cli.main(["capabilities", "--plain"]) == 0
    output = capsys.readouterr()
    assert output.err == ""
    assert "Local worker · core" in output.out
    assert "Missing modules" in output.out
    assert "torch, torchvision, cellpose" in output.out
    assert "Module discovery only" in output.out
    assert "task permissions" in output.out


def test_cold_cli_and_worker_do_not_load_runtime_or_study_code():
    script = """import sys
from loci_engine import cli, worker
assert cli.main(["capabilities", "--json"]) == 0
inventory = worker.dispatch("capability_inventory", {})
modules = {module for item in inventory["capabilities"] for module in item["required_modules"]}
modules.update({"loci_engine.workbench", "loci_engine.research_project",
                "loci_engine.model_packages", "loci_engine.cellpose_backend",
                "loci_engine.livecell_backend"})
assert not modules.intersection(sys.modules), modules.intersection(sys.modules)
"""
    result = subprocess.run(
        [sys.executable, "-c", script], capture_output=True, text=True, check=True, timeout=10
    )
    assert not result.stderr
    assert json.loads(result.stdout)["schema"] == "loci.capability-inventory/v1"
