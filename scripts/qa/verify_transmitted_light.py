"""Independent, read-only check of the packaged EVICAN PC3 engineering fixture."""

import hashlib
import json
import sqlite3
import sys
from contextlib import closing
from pathlib import Path

import numpy as np
from PIL import Image

SOURCE = "95c6f41ee2a89c4bdf471ea48e51b25fe6bdaf2694e51158a098ec4206451c97"
# Canonical row-major int64 raster from the independent single-component input run.
LABELS = "13ca3dfb7c2eee82ac20c10f70bfd75da3c921965a3ef7a62de395850839eac4"


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def verify(source, folder):
    assert digest(source) == SOURCE
    with Image.open(source) as rgb:
        pixels = np.asarray(rgb)
    assert pixels.shape == (1292, 864, 3) and np.all(pixels == pixels[:, :, :1])
    # All three encoded components are identical in this particular file.
    expected = pixels[:, :, 0].astype(np.float64) / 255
    db = (folder / "study.sqlite3").resolve(strict=True)
    with closing(sqlite3.connect(db.as_uri() + "?mode=ro", uri=True)) as conn:
        assert conn.execute("PRAGMA integrity_check").fetchone() == ("ok",)
        (result,) = [json.loads(row[0]) for row in conn.execute("SELECT record FROM results")]
        jobs = [json.loads(row[0]) for row in conn.execute("SELECT record FROM jobs")]
    assert result["source_sha256"] == SOURCE and result["kind"] == "segmentation"
    provenance = result["provenance"]
    (producer,) = [job for job in jobs if job["operation"] == "run_recipe"]
    assert producer["id"] == provenance["job_id"] and producer["state"] == "succeeded"
    assert producer["result_ids"] == [result["id"]]
    assert provenance["selection"] == dict(x=0, y=0, width=864, height=1292, z=0, c=0, t=0, level=0)
    recipe = provenance["recipe"]
    assert recipe["input_transform"] == "rgb_intensity" and recipe["measurement_channels"] == []
    assert recipe["segmentation"] == dict(
        method="transmitted_light",
        modality="brightfield",
        polarity="dark",
        diameter_px=210,
        sensitivity=0,
        exclude_border=False,
        add_seeds=[],
        remove_seeds=[],
    )
    assert provenance["segmentation"]["algorithm_version"] == "loci.transmitted-light/v1"
    assert provenance["geometry"]["axes"] == "YX"

    def read(key):
        sha = result["arrays"][key]["sha256"]
        assert len(sha) == 64 and all(c in "0123456789abcdef" for c in sha)
        root = (folder / "artifacts").resolve(strict=True)
        file = root / (sha + ".npy")
        assert root.parent == folder.resolve() and not file.is_symlink() and digest(file) == sha
        return np.load(file, allow_pickle=False)

    np.testing.assert_allclose(read("rgb_intensity"), expected, atol=1e-14, rtol=0)
    labels = read("labels")
    assert labels.shape == expected.shape and labels.dtype == np.uint32
    assert hashlib.sha256(labels.astype("<i8").tobytes()).hexdigest() == LABELS
    rows = provenance["measurements"]
    assert len(rows) == 6 and {row["label"] for row in rows} == set(range(1, 7))
    for row in rows:
        values = expected[labels == row["label"]]
        assert values.size == row["voxel_count"]
        assert list(row["intensity"]) == ["RGB-DERIVED:rgb_intensity"]
        stats = row["intensity"]["RGB-DERIVED:rgb_intensity"]
        np.testing.assert_allclose(
            [stats[k] for k in ("mean", "sum", "std_population", "min", "max")],
            [values.mean(), values.sum(), values.std(), values.min(), values.max()],
            rtol=1e-12,
            atol=1e-14,
        )
    return dict(
        id=result["id"],
        revision_hash=result["revision_hash"],
        objects=len(rows),
        labels_i64_sha256=LABELS,
        source_sha256=SOURCE,
    )


if __name__ == "__main__":
    if not __debug__:
        raise RuntimeError("Assertions are required for the readback")
    print(json.dumps(verify(Path(sys.argv[1]), Path(sys.argv[2]))))
