"""A cold comparison should not resolve optional image or model runtimes."""

import subprocess
import sys


def test_browsing_a_study_and_training_history_avoids_native_compute_and_media(tmp_path):
    result = subprocess.run(
        [
            sys.executable,
            "-B",
            "-c",
            """
import sys
from pathlib import Path
from loci_engine.research_project import ResearchProject
from loci_engine.workbench import Workbench

wb = Workbench(ResearchProject.create(Path(sys.argv[1]), "Cold start"))
try:
    library = wb.execute("training_library", {})
    assert library["datasets"] == library["models"] == library["runs"] == []
    # Comparison navigation reads saved reviews and calibration receipts.
    from loci_engine import training_models, training_calibration
    unnecessary = sorted(set(sys.modules).intersection({
        "torch", "onnx", "onnxruntime", "scipy", "skimage", "cv2", "cellpose",
    }))
    if unnecessary:
        raise RuntimeError(unnecessary)
    # Media codecs should still be deferred when helpers are imported.
    from loci_engine import io, render
    if "cv2" in sys.modules:
        raise RuntimeError("OpenCV imported before decode or resize")
finally:
    wb.close()
""",
            str(tmp_path / "Review.loci-study"),
        ],
        capture_output=True,
        text=True,
        check=False,
        timeout=30,
    )
    assert result.returncode == 0, result.stderr


def test_telemetry_disabled_before_the_first_optional_import():
    """A binding-level opt out alone is too late for the native uploader."""
    result = subprocess.run(
        [
            sys.executable,
            "-B",
            "-c",
            """
import importlib.abc
import os
import sys

assert "onnxruntime" not in sys.modules
os.environ["ORT_DISABLE_TELEMETRY"] = "0"

class Probe(importlib.abc.MetaPathFinder):
    def find_spec(self, fullname, path, target=None):
        if fullname == "onnxruntime":
            assert os.environ.get("ORT_DISABLE_TELEMETRY") == "1"
            raise InterruptedError("checked before native initialization")
        return None

sys.meta_path.insert(0, Probe())
from loci_engine import training_graph

assert os.environ.get("ORT_DISABLE_TELEMETRY") == "1"
try:
    training_graph._import_onnxruntime()
except InterruptedError:
    pass
else:
    raise AssertionError("The probe did not run")
""",
        ],
        text=True,
        capture_output=True,
        timeout=30,
        check=False,
    )
    assert result.returncode == 0, result.stderr
