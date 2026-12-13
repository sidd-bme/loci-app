"""Independent subprocess tests of the training package gate on both profiles."""

import importlib.util
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]
CHECK = ROOT / "scripts" / "qa" / "verify_training_worker.py"


@pytest.fixture
def gate(monkeypatch):
    monkeypatch.syspath_prepend(str(ROOT / "engine" / "src"))
    pytest.importorskip("numpy")
    pytest.importorskip("scipy")
    spec = importlib.util.spec_from_file_location("verify_training_worker", CHECK)
    assert spec and spec.loader
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module.verify


def _entry(core=False):
    return [
        sys.executable,
        "-B",
        "-c",
        "import runpy,sys;"
        "sys.frozen=True;"
        "sys.path.insert(0,sys.argv.pop(1));"
        + ("sys.modules['torch']=None;" if core else "")
        + "sys.argv=sys.argv[1:];runpy.run_path(sys.argv[0],run_name='__main__')",
        str(ROOT / "engine" / "src"),
        str(ROOT / "engine" / "loci_engine_entry.py"),
    ]


def test_builders_exercise_their_actual_training_entry():
    for extension in ("sh", "ps1"):
        script = (ROOT / "scripts" / f"build-engine.{extension}").read_text(
            encoding="utf-8"
        )
        assert "qa/verify_training_worker.py" in script


def test_gate_refuses_an_unsupported_dispatch_or_silent_noop(gate):
    for profile in ("core", "full"):
        for code in (0, 1):
            with pytest.raises((FileNotFoundError, RuntimeError)):
                gate([sys.executable, "-c", f"raise SystemExit({code})"], profile)


def test_gate_requires_runtime_missing_on_core(gate):
    gate(_entry(core=True), "core")
    with pytest.raises(RuntimeError, match="runtime"):
        gate(_entry(core=True), "full")


def test_gate_verifies_the_full_optimizer_and_selected_weights(gate):
    torch = pytest.importorskip("torch")
    if torch.__version__.split("+")[0] != "2.13.0":
        pytest.skip("Requires the optional pinned training worker")
    gate(_entry(), "full")
    with pytest.raises(RuntimeError, match="core training check failed"):
        gate(_entry(), "core")
