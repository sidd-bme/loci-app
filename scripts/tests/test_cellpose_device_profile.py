"""Independent comparisons for runtime qualification, without any model download."""

from pathlib import Path
from runpy import run_path

import numpy as np
import pytest

profile = run_path(str(Path(__file__).parents[1] / "qa" / "cellpose_device_profile.py"))
compare = profile["compare"]


def test_separate_id_permutation_and_boundary_shift():
    raw = np.arange(256**2, dtype=np.uint16).reshape(256, 256)
    reference = np.zeros(raw.shape, np.uint32)
    reference[:10, :10], reference[50:60, 67:77] = 1, 2
    moved = np.array([0, 7, 4], np.uint32)[reference]
    same = compare(reference, moved, raw)
    assert same["id_pixels_changed"] == 200
    assert same["pixels_changed_after_assignment"] == same["foreground_pixels_changed"] == 0
    assert same["scores"]["matches75"] == 2
    assert same["reference_sha256"] != same["candidate_sha256"]
    moved[0, 1] = 0
    moved[50, 67] = 7
    changed = compare(reference, moved, raw)
    assert changed["pixels_changed_after_assignment"] == 2
    assert changed["foreground_pixels_changed"] == 1
    first, second = changed["matched_objects"]
    assert first["candidate"]["sum"] - first["reference"]["sum"] == int(raw[50, 67]) - 1
    assert first["iou"] == 99 / 101
    assert second["iou"] == 99 / 100
    assert second["candidate"]["id"] == 4
    assert changed["scores"]["splits"] == changed["scores"]["merges"] == 1


def test_empty_unmatched_and_invalid():
    raw = np.zeros((256, 256), dtype=np.uint16)
    empty = raw.astype(np.uint32)
    present = empty.copy()
    present[:10, :4] = 5
    for ref, pred in [(empty, present), (present, empty)]:
        out = compare(ref, pred, raw)
        assert out["matched_objects"] == []
        assert out["pixels_changed_after_assignment"] == 40
    assert compare(empty, empty, raw)["scores"]["foreground_iou"] is None
    with pytest.raises(ValueError):
        compare(present.T, present.astype(np.float64), raw)
    with pytest.raises(ValueError):
        compare(empty, empty, raw[:10])


def test_unregistered_field_refused_before_decode(tmp_path):
    wrong = tmp_path / "wrong.ome.tif"
    wrong.write_bytes(b"not an image")
    with pytest.raises(ValueError, match="canonical public"):
        profile["_read_field"](wrong)


def test_profile_uses_same_typed_digest_as_the_study():
    from loci_engine.research_cellpose import _array_sha256

    for kind in ("<u4", "<f4", "uint8", ">u2"):
        a = np.arange(3 * 4 * 5).reshape(3, 4, 5).astype(kind)[:, ::-1, ::2]
        assert profile["_array_sha256"](a) == _array_sha256(a)


def test_isolated_cuda_qualification_command(tmp_path):
    import subprocess
    import sys

    script = Path(__file__).parents[1] / "qa" / "windows_cuda_probe.py"
    build = run_path(str(script))["_task_args"]
    root = tmp_path / "verified site"
    output = tmp_path / "data with spaces"
    assets = tmp_path / "input"
    for mode in ("cpsam", "cpsam_v2", "torch", "onnx"):
        cmd = build(mode, root, assets, output, "float32")
        assert Path(cmd[0]) == root / "python" / "python.exe"
        assert cmd[1:7] == ["-I", "-B", "-S", "-X", "utf8", "-c"]
        assert cmd[8] == str(root / "site")
        # Exercise the exact runpy boot code with a local stand-in. No CUDA
        # hardware or wheel imports needed to validate child argv or isolation.
        demo = tmp_path / "entry point.py"
        demo.write_text(
            "import sys\n"
            "assert sys.flags.isolated and sys.flags.no_site\n"
            "def _offline(*_): pass\n"
            "def _probe(mode): print(mode)\n"
            "if __name__ == '__main__': print(sys.argv[2])\n",
            encoding="utf8",
        )
        cmd[0], cmd[10] = sys.executable, str(demo)
        child = subprocess.run(cmd, capture_output=True, text=True, check=True)
        expected = str(assets / mode) if mode.startswith("cpsam") else mode
        assert child.stdout.strip() == expected
    with pytest.raises(ValueError):
        build("cpsam", root, Path("relative"), output, "float32")
