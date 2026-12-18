"""The Windows reference supplements the Mac C replay. Both stay byte-exact."""

import numpy as np
import pytest

from scripts.qa import verify_care_planaria_native as qa


@pytest.fixture
def references(monkeypatch, tmp_path):
    raw = np.arange(np.prod(qa.SHAPE), dtype="<u2").reshape(qa.SHAPE)
    baseline = np.stack([raw, raw + 1], axis=-1).astype("<f4")[None]
    native = baseline.copy()
    native[0, 0, 0, 2, 0] = np.nextafter(np.float32(2), np.float32(3))
    for name, values, attr, digest in (
        ("upstream_bzyx2.npy", baseline, "C_REFERENCE_FILE", "DIGEST"),
        ("windows_bzyx2.npy", native, "WINDOWS_REFERENCE_FILE", "WINDOWS_DIGEST"),
    ):
        path = tmp_path / name
        np.save(path, values, allow_pickle=False)
        monkeypatch.setattr(qa, attr, qa.file_hash(path))
        monkeypatch.setattr(
            qa,
            digest,
            {
                "image": qa.array_hash(values[0, ..., 0]),
                "scale": qa.array_hash(values[0, ..., 1]),
                "raw": qa.array_hash(raw),
            },
        )
    return tmp_path, raw


def test_platform_selects_exact_location_and_scale(references):
    mac, delta = qa.references(*references, "darwin")
    assert delta == {}
    windows, delta = qa.references(*references, "win32")
    assert delta["image"]["differing_voxels"] == 1
    assert delta["image"]["max_abs_delta"] == 2**-22
    assert delta["scale"]["differing_voxels"] == 0
    assert windows["raw"] is mac["raw"] is references[1]
    assert (
        qa.array_hash(windows["image"])
        == qa.WINDOWS_DIGEST["image"]
        != qa.DIGEST["image"]
    )


@pytest.mark.parametrize("file", ["upstream_bzyx2.npy", "windows_bzyx2.npy"])
def test_windows_requires_both_verified_replays(references, file):
    folder, raw = references
    path = folder / file
    with path.open("r+b") as stream:
        stream.seek(-1, 2)
        stream.write(b"\xff")
    with pytest.raises(AssertionError, match="reference identity"):
        qa.references(folder, raw, "win32")


def test_no_windows_fallback_or_raw_substitution(references):
    folder, raw = references
    with pytest.raises(AssertionError):
        qa.references(folder, raw + 1, "win32")
    (folder / "windows_bzyx2.npy").unlink()
    with pytest.raises(AssertionError):
        qa.references(folder, raw, "win32")
    qa.references(folder, raw, "darwin")
