"""Run only in the isolated, hash-locked Spotiflow 0.6.5 environment.

No Loci imports, installation, network or model registry calls. Supply the
two official archives and the Position 1 images from S-BIAD3750 on disk.
"""

import argparse
import hashlib
import json
import os
import tempfile
from pathlib import Path
from zipfile import ZipFile

import numpy as np
import tifffile

ARCHIVES = {
    "synth_3d": ("2468125c8c1a8bb6f6364f439d50ff08e24a15e6fa4c0c2cf43b26667393038b", 0.3),
    "smfish_3d": ("a6c79f767eaddff7e4c85ba370b370ffdb752829ea0a06d7ca71e5556b554775", 0.4),
}
PUBLIC = {
    "sut509": (
        "Y7092_WT_SUT509_q570_1xprobe_SCD_08022022-10_s10_Cy3.tif",
        "6361dcc0dc6f7faa51716fa56b7bb86508c906bbee812963b16d22e5d214998c",
        (slice(None), slice(384, 512), slice(448, 576)),
    ),
    "mdn1": (
        "MMY116_2c_ACT1_MDN1_7_s10_MDN1.tif",
        "57b7cd21da77a56138d1d3a54f0c60cef0b090e50854038748a474a7d80b59b9",
        (slice(None), slice(224, 384), slice(456, 648)),
    ),
}


def checked(path, digest):
    with path.open("rb") as handle:
        if hashlib.file_digest(handle, "sha256").hexdigest() != digest:
            raise ValueError(f"Incorrect public fixture or archive {path.name}")
    return path


def fields(public):
    for key, (name, digest, slices) in PUBLIC.items():
        with tifffile.TiffFile(checked(public / name, digest)) as tif:
            if tif.series[0].axes != "ZYX" or tif.series[0].dtype != np.uint16:
                raise ValueError("Unexpected public fixture grid")
            yield key, tif.asarray()[slices].copy()
    yield "zero", np.zeros((16, 64, 64), np.uint16)
    yield "flat", np.full((13, 41, 72), 402, np.uint16)
    rng = np.random.default_rng(123456)
    yield "noise", rng.poisson(200, size=(16, 64, 64)).astype(np.uint16)
    # Identical source phase across crops. Only the high faces are removed.
    coords = np.indices((16, 64, 96))
    field = rng.normal(50, 1, size=coords.shape[1:])
    for center in ((6.25, 16.75, 23.25), (9.5, 42.75, 66.5)):
        sq = sum(((axis - value) / 1.6) ** 2 for axis, value in zip(coords, center, strict=True))
        field += 500 * np.exp(-0.5 * sq)
    yield "aligned", field.astype(np.float32)
    yield "shifted", field[:15, :62, :95].astype(np.float32)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("archives", type=Path)
    parser.add_argument("public", type=Path)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    os.environ.update(OMP_NUM_THREADS="1", TORCH_FORCE_WEIGHTS_ONLY_LOAD="1")
    import spotiflow
    import torch
    from spotiflow.model import Spotiflow
    from spotiflow.sample_data import test_image_synth_3d

    if (spotiflow.__version__, torch.__version__, np.__version__) != ("0.6.5", "2.13.0", "2.4.6"):
        raise ValueError("Use the locked 0.6.5 reference environment")
    torch.set_num_threads(1)
    torch.set_num_interop_threads(1)
    torch.use_deterministic_algorithms(True)
    images = dict(fields(args.public))
    images["publisher"] = test_image_synth_3d()
    args.output.mkdir(mode=0o700)
    for key, image in images.items():
        np.save(args.output / f"{key}.npy", image, allow_pickle=False)
    for name, (digest, threshold) in ARCHIVES.items():
        path = checked(args.archives / f"{name}.zip", digest)
        with tempfile.TemporaryDirectory(dir=args.output) as folder, ZipFile(path) as archive:
            for member in ("best.pt", "config.yaml", "thresholds.yaml"):
                archive.extract(f"{name}/{member}", folder)
            net = Spotiflow.from_folder(Path(folder) / name, which="best", map_location="cpu")
            if net._prob_thresh != [threshold] or net.config.grid != (2, 2, 2):
                raise ValueError("Reference settings changed")
            for key, image in images.items():
                points, details = net.predict(
                    image,
                    device="cpu",
                    n_tiles=(1, 1, 1),
                    subpix=True,
                    peak_mode="fast",
                    min_distance=1,
                    exclude_border=False,
                    verbose=False,
                )
                np.savez(
                    args.output / f"{name}-{key}.npz",
                    points=points,
                    score=details.prob,
                    heatmap=details.heatmap,
                    flow=details.flow,
                )
                print(name, key, len(points), points[:2].tolist(), flush=True)
            del net
    receipt = {
        "spotiflow": spotiflow.__version__,
        "torch": torch.__version__,
        "numpy": np.__version__,
        "archives": ARCHIVES,
        "sha256": {
            p.name: hashlib.sha256(p.read_bytes()).hexdigest()
            for p in sorted(args.output.glob("*.np*"))
        },
    }
    (args.output / "reference.json").write_text(json.dumps(receipt, indent=2) + "\n")


if __name__ == "__main__":
    main()
