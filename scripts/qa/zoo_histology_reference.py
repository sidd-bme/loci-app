"""Stand-alone publisher oracles, never imported by Loci. Run in isolated QA environments.

The only TorchScript call is for the exact authenticated InstanSeg reference.
No pickle or model-supplied Python is read by the Loci implementations.
"""

from __future__ import annotations

import argparse
import hashlib
import io
import json
import sys
import tempfile
from pathlib import Path
from zipfile import ZipFile

import numpy as np

STAR = "f1696ef0631bd7e1c0e5c0d3017e2b4c6a95e284c6aab9c22fc2f08317817b28"
INSTA = "427aa9cfe961b6d0012e2abf6befc6a9f76398db5d28dc2302ad911327d1c448"
PAYLOAD = "0c724da169d507d8dd2e206ad3675a0b1566824eee6e20ad9a0ba916311d9dd0"
TIFFS = {
    "primary_roi_001": "fc176791fe79f26dafcaa965a00329c52c831b0d398a19a110d1e3f05a625664",
    "primary_roi_002": "66d65d9b57c92f176ef3dfdc7b144da19571cd2725762f3997a3bfdceb39cd5a",
    "primary_roi_042": "fd279f2d6a307f5553edb70e17f3dde1192eab3e764742c5b62e43ac495cc029",
    "metastatic_roi_001": "dc07459d37e79b0d070f6c34fb2f7a04db7fa115aa61654d5519fe75d482c61d",
    "metastatic_roi_002": "8a829dbd7393ef66cb100aea913ebf86ce18cf5d51f8555eb4d6c7c3fc824266",
    "metastatic_roi_042": "ea68a262192413b3b6430287ff478758b195e47d7cc7fb2e652071c632c4835e",
    # Separate fields reserved before native-resolution review.
    "metastatic_roi_003": "c8eaeae889199740b1d454bbd322ceefbf07be1953ba9286092f4b0bc5288d6c",
    "metastatic_roi_004": "34e24fca74ae1f3f23005a62e0e47e2af33d22eee2191340cbb4f102810f8659",
    "metastatic_roi_005": "b2ee16cf0f71ae982d219d316f4ecb18838ac41da41cfa55403fee2cd58a2926",
    "primary_roi_003": "7cac1a0c5f2997ae146eab8e24cc675f88c960f0ecc7db8dbfe3a33feb510ec3",
    "primary_roi_004": "34d13bdc3b05a9ab580f3edc63e826f38f1e1c10bafeacacb0d7573096226166",
    "primary_roi_005": "d0ee8ba27a0067b08d332987b8a8507868141511672bc483de725304ead2207b",
}


def checked(path, size, expected):
    with path.open("rb") as src:
        data = src.read(size + 1)
    if len(data) != size or hashlib.sha256(data).hexdigest() != expected:
        raise ValueError(f"Unexpected reference input {path.name}")
    return io.BytesIO(data)


def field(assets, name):
    import tifffile

    path = assets / f"training_set_{name}.tif"
    with tifffile.TiffFile(checked(path, 4_194_606, TIFFS[name])) as tif:
        page = tif.pages[0]
        if page.tags["ResolutionUnit"].value != 3 or page.photometric != 2:
            raise ValueError("Expected RGB with pixels per centimetre")
        yx = []
        for axis in "YX":
            num, den = page.tags[f"{axis}Resolution"].value
            yx.append(10000 * den / num)
        rgba = page.asarray()
        if rgba.shape != (1024, 1024, 4) or not np.all(rgba[..., 3] == 255):
            raise ValueError("Expected opaque native TIFF RGBA")
        return rgba[..., :3].copy(), yx


def instanseg(assets, output):
    import torch

    if torch.__version__ != "2.13.0" or torch.version.git_version != (
        "cf30153c4c131c8164ee7798e5022d810682e2cb"
    ):
        raise ValueError("Use the locked Apple silicon QA runtime")
    torch.set_num_threads(1)
    torch.set_num_interop_threads(1)
    torch.use_deterministic_algorithms(True)
    with ZipFile(
        checked(assets / "brightfield_nuclei.zip", 15_054_316, INSTA)
    ) as archive:
        payload = archive.read("instanseg.pt")
    if len(payload) != 15_792_317 or hashlib.sha256(payload).hexdigest() != PAYLOAD:
        raise ValueError("Wrong TorchScript reference")
    model = torch.jit.load(io.BytesIO(payload), map_location="cpu").eval()
    if model.cells_and_nuclei or model.pixel_size != 0.5:
        raise ValueError("Unexpected graph")
    # 293 parameters/buffers + six aliases of the pixel classifier. Includes counters.
    with ZipFile(io.BytesIO(payload)) as numeric:
        state = list(model.state_dict().values())
        if len(state) != 299:
            raise ValueError("Incorrect weight count")
        for i, value in enumerate(state, 1):
            index = i if i <= 293 else i - 6
            if numeric.read(f"instanseg/data/{index}") != value.numpy().tobytes():
                raise ValueError(f"Storage order mismatch at {index}")
    for name in TIFFS:
        rgb, spacing = field(assets, name)
        size = [round(1024 * s / 0.5) for s in spacing]
        raw = torch.from_numpy(rgb.copy()).permute(2, 0, 1).contiguous()[None].float()
        image = torch.nn.functional.interpolate(
            raw, size=size, mode="bilinear", align_corners=False
        )
        lo, hi = np.percentile(image.numpy(), (0.1, 99.9), axis=(2, 3), keepdims=True)
        x = (image - torch.tensor(lo).float()) / (
            torch.tensor(hi).float() - torch.tensor(lo).float() + 1e-6
        )
        with torch.inference_mode():
            labels = model(x)[0, 0].numpy()
        save(output, name, labels)
    return {
        "torch": torch.__version__,
        "payload": PAYLOAD,
        "verified_graph_tensors": len(state),
    }


def stardist(assets, output):
    import csbdeep
    import stardist
    import tensorflow as tf
    from csbdeep.utils import normalize
    from stardist.models import StarDist2D

    if (tf.__version__, csbdeep.__version__, stardist.__version__) != (
        "2.16.2",
        "0.8.2",
        "0.9.2",
    ):
        raise ValueError("Use Loci's locked StarDist QA runtime")
    tf.config.set_visible_devices([], "GPU")
    tf.config.threading.set_intra_op_parallelism_threads(1)
    tf.config.threading.set_inter_op_parallelism_threads(1)
    tf.config.experimental.enable_op_determinism()
    tf.keras.utils.set_random_seed(0)
    with tempfile.TemporaryDirectory(dir=output) as tmp:
        root = Path(tmp)
        with ZipFile(
            checked(assets / "python_2D_versatile_he.zip", 5_294_730, STAR)
        ) as z:
            for member in ("config.json", "thresholds.json", "weights_best.h5"):
                (root / member).write_bytes(z.read(member))
        model = StarDist2D(None, name=root.name, basedir=str(root.parent))
        for name in TIFFS:
            image, _ = field(assets, name)
            x = normalize(image, 1, 99.8, axis=None)
            labels, polygons = model.predict_instances(
                x, n_tiles=(2, 2, 1), show_tile_progress=False, verbose=False
            )
            np.save(output / f"{name}.points.npy", polygons["points"])
            np.save(output / f"{name}.scores.npy", polygons["prob"])
            if name == "primary_roi_042":
                prob, dist = model.predict(
                    x, n_tiles=(2, 2, 1), show_tile_progress=False
                )
                np.save(output / f"{name}.prob.npy", prob)
                np.save(output / f"{name}.dist.npy", dist)
            save(output, name, labels)
    return {
        "tensorflow": tf.__version__,
        "csbdeep": csbdeep.__version__,
        "stardist": stardist.__version__,
        "archive": STAR,
        "n_tiles": [2, 2, 1],
    }


def save(output, name, labels):
    if not np.all(np.isfinite(labels)) or not np.array_equal(
        labels.astype(np.uint32), labels
    ):
        raise ValueError("Bad publisher labels")
    native = [
        np.floor((np.arange(1024) + 0.5) * (n / 1024)).astype(int) for n in labels.shape
    ]
    full = labels[np.ix_(*native)].astype(np.uint32)
    np.save(output / f"{name}.npy", full, allow_pickle=False)
    print(
        name,
        np.count_nonzero(np.unique(full)),
        hashlib.sha256(full).hexdigest(),
        flush=True,
    )


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("model", choices=["instanseg", "stardist"])
    ap.add_argument("assets", type=Path)
    ap.add_argument("output", type=Path)
    args = ap.parse_args()
    if not sys.flags.isolated:
        ap.error("Use python -I in an isolated environment")

    def offline(event, _):
        if event in {"socket.connect", "socket.getaddrinfo", "urllib.Request"}:
            raise PermissionError("QA references are offline")

    sys.addaudithook(offline)
    args.output.mkdir()
    if args.model == "instanseg":
        versions = instanseg(args.assets, args.output)
    else:
        versions = stardist(args.assets, args.output)
    (args.output / "runtime.json").write_text(
        json.dumps(
            {**versions, "numpy": np.__version__, "python": sys.version, "threads": 1},
            indent=2,
            allow_nan=False,
        )
    )


if __name__ == "__main__":
    main()
