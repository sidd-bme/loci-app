"""Offline CPU replay of the Mariotto v3 comparator. See docs/design/ZOO_SCRATCH.md."""

from __future__ import annotations

import argparse
import csv
import hashlib
import io
import json
import os
import platform
import tempfile
import time
import zipfile
from pathlib import Path
from unittest.mock import patch

import cv2
import numpy as np
import tifffile
import torch
from loci_engine import zoo_scratch as scratch
from loci_engine.pinned_checkpoint import MODEL_HOME_ENV, PinnedCheckpoint
from torch import nn

ARCHIVE = "107e9d7e46fd37424567c84db577b971bcd6f27b72f648e1b3a1938eea01c23f"
CHECKPOINT = "945cc65360591a8f77d07a09ae560c752dfd8c6bf46efa51e3e7bd19efa5d847"
FIELDS = {
    "75ug+ptx1_2_png.rf.miBH5V5VEGJZEqXxEWPw.png": (
        "fe7bd509ed5f01e2962f5fcc8ceb913b3b4947551a399bd960a11c0bad307b5e"
    ),
    "A1 0HR 1_png.rf.F8WfJZAyU8hXcsKytbcA.png": (
        "ca97504ec8ff2f5618b028edf0b43db20c9f7a80ed796eaec29c0845116f4368"
    ),
    "C5 24H 2_png.rf.1BqtMMJEWOuzOCOM43Zl.png": (
        "6f3d628d877fcba0ceeec98c6a8586cd56eb262eded5e6953d7ecec960423269"
    ),
    "Snap-14_18_png.rf.cTI14kZnt7qLocJDEl8J.png": (
        "99cb59ddeb0ac4a1a5c54a57d34e9d827087a67b6abcdcff8fc630058fcb0b0b"
    ),
}
TABLES = {
    "mapping_dataset_v3_poco.csv": (
        "71e088e4731000398af652d9b83a510534883aabe8d2515973a83aa63046f5a7"
    ),
    "seed42-default.csv": ("2ccd3fe80655ce64634bc14aa5ca39558a685e79e984639cbe44a1b4cdaadecd"),
    "seed42-areas.csv": ("ece7f5fbef1ffa4270436e734ecb100cf731625cd5a7e1626e8bfffa19a69680"),
}


# CPU masks in field order at the two published thresholds. Preserve full
# native-grid identity separately from comparisons to the area-only tables.
CPU_MASKS = (
    (
        "8bd34cb3666d627d14edc085d01c680fb5323387aedb81b5dddd802a2dfdce51",
        "1b057465ca8b2c26f48046e15b81fd73c681a98d172b6c9e3c618392f14216fd",
    ),
    (
        "2969ea31134fc11635e5cb855915bc9875598ebacd43690e3a97e2f19c0a094f",
        "9970e6c382eb3ed3aa2312abb6e020a632b97725aa67da3f789fcd483f283169",
    ),
    (
        "e36cd70021a4cd8362de2c968b2dc1945d8feb70af208f6344dbfbfe4120b05d",
        "26f176a62f8cbd7d571307a19b63cd656ddb0234d431e8878b24b5b9d7e9661c",
    ),
    ("5e7ac48a3f902e33cc49a2fd428c5d3838670aa2e809a8bffb1407bd08d10cc1",) * 2,
)


def _hash(data):
    return hashlib.sha256(data).hexdigest()


def _checked(path, digest):
    with path.open("rb") as f:
        data = f.read(4_000_001)
    if len(data) > 4_000_000 or _hash(data) != digest:
        raise ValueError(f"Expected the pinned v3 fixture {path.name}")
    return data


def _tables(root):
    mapping, *areas = [
        list(csv.DictReader(io.StringIO(_checked(root / name, sha).decode("utf8"))))
        for name, sha in TABLES.items()
    ]
    partitions = {}
    for name in ("train", "val", "test"):
        rows = [row for row in mapping if row["partition_v3"] == name]
        partitions[name] = {row["unidade_v3"] for row in rows}
    if (
        list(map(len, partitions.values())) != [102, 25, 25]
        or len(set.union(*partitions.values())) != 152
    ):
        raise ValueError("Unexpected v3 well partition or cross-partition overlap")
    samples = [row for row in mapping if row["arquivo_b"] in FIELDS]
    if (
        len(samples) != 4
        or {row["arquivo_b"] for row in samples} != FIELDS.keys()
        or len({row["unidade_v3"] for row in samples}) != 4
        or any(row["partition_v3"] != "test" or row["recorte_640"] != "0" for row in samples)
    ):
        raise ValueError("Expected four full fields from four v3 test units")
    return [{row["arquivo"]: row for row in table} for table in areas]


class _Conv(nn.Conv2d):
    """Use stock Conv2d on overlapping columns to cap the reference im2col workspace."""

    def forward(self, x):
        if x.numel() <= 2**21:
            return super().forward(x)
        width = x.shape[-1]
        result = x.new_empty(1, self.out_channels, x.shape[-2], width)
        for start in range(0, width, 32):
            stop = min(start + 32, width)
            left = max(0, start - 1)
            strip = super().forward(x[..., left : stop + 1].contiguous())
            result[..., start:stop] = strip[..., start - left : stop - left]
        return result


class _Pair(nn.Module):
    def __init__(self, inputs, width):
        super().__init__()
        self.net = nn.Sequential(
            _Conv(inputs, width, 3, padding=1, bias=False),
            nn.BatchNorm2d(width),
            nn.ReLU(inplace=True),
            _Conv(width, width, 3, padding=1, bias=False),
            nn.BatchNorm2d(width),
            nn.ReLU(inplace=True),
        )

    def forward(self, x):
        return self.net(x)


class _Reference(nn.Module):
    """Reconstruct named layers from the MIT comparator, independently of storage order."""

    def __init__(self):
        super().__init__()
        self.enc1 = _Pair(3, 64)
        self.enc2 = _Pair(64, 128)
        self.enc3 = _Pair(128, 256)
        self.enc4 = _Pair(256, 512)
        self.bottleneck = _Pair(512, 1024)
        self.pool = nn.MaxPool2d(2)
        for i, width in enumerate((64, 128, 256, 512), 1):
            setattr(self, f"up{i}", nn.ConvTranspose2d(width * 2, width, 2, stride=2))
            setattr(self, f"dec{i}", _Pair(width * 2, width))
        self.head = nn.Conv2d(64, 1, 1)

    def forward(self, x):
        a = self.enc1(x)
        b = self.enc2(self.pool(a))
        c = self.enc3(self.pool(b))
        d = self.enc4(self.pool(c))
        z = self.bottleneck(self.pool(d))
        e = self.dec4(torch.cat([self.up4(z), d], 1))
        f = self.dec3(torch.cat([self.up3(e), c], 1))
        g = self.dec2(torch.cat([self.up2(f), b], 1))
        return self.head(self.dec1(torch.cat([self.up1(g), a], 1)))


def _flatten(nested):
    if isinstance(nested, torch.Tensor):
        yield nested
    else:
        for child in nested:
            yield from _flatten(child)


def _reference(path, pin):
    # The managed installer already verified the archive. Independently read the
    # named ZIP entry and verify its immutable bytes before the restricted CPU load.
    with path.open("rb") as stream:
        if hashlib.file_digest(stream, "sha256").hexdigest() != ARCHIVE:
            raise ValueError("Unexpected archive")
        with zipfile.ZipFile(stream) as archive:
            info = archive.getinfo("runs/segment/unet_comparator_v3/unet_black_seed42/best.pt")
            if info.file_size != 124_230_104 or info.compress_type != zipfile.ZIP_STORED:
                raise ValueError("Unexpected v3 checkpoint layout")
            member = archive.read(info)
    if _hash(member) != CHECKPOINT or scratch._verified_member(pin, lambda: None) != member:
        raise ValueError("The selected run differs from the publisher member")
    ck = torch.load(io.BytesIO(member), map_location="cpu", weights_only=True)
    if (ck["seed"], ck["epoch"], ck["padding"]) != (42, 99, "black"):
        raise ValueError("Unexpected run metadata")
    with torch.device("meta"):
        model = _Reference()
    model.load_state_dict(ck["model"], strict=True, assign=True)
    native = list(_flatten(scratch._weights(member, lambda: None)))
    named = [v for k, v in ck["model"].items() if not k.endswith(".num_batches_tracked")]
    if len(native) != 100 or len(named) != 100:
        raise ValueError("Wrong tensor count")
    for actual, expected in zip(native, named, strict=True):
        torch.testing.assert_close(actual, expected, rtol=0, atol=0, check_stride=True)
    return model.eval()


def _field(root, name, reference, pin, areas, output, expected_masks):
    png = np.frombuffer(_checked(root / name, FIELDS[name]), np.uint8)
    bgr = cv2.imdecode(png, cv2.IMREAD_COLOR)
    raw = cv2.imdecode(png, cv2.IMREAD_UNCHANGED)
    if raw.ndim == 3:
        if not np.all(raw == raw[..., :1]):
            raise ValueError("A color field cannot be reduced to one scalar channel")
        raw = raw[..., 0].copy()
    raw.setflags(write=False)
    before = _hash(raw)
    h, w = bgr.shape[:2]
    scale = min(640 / h, 640 / w)
    nw, nh = round(w * scale), round(h * scale)
    top, left = (640 - nh) // 2, (640 - nw) // 2
    if (h, w, nh, nw, top, left) != (2056, 2452, 537, 640, 51, 0):
        raise ValueError("Unexpected native grid or letterbox")
    canvas = np.zeros((640, 640, 3), np.uint8)
    visible = np.s_[top : top + nh, left : left + nw]
    canvas[visible] = cv2.resize(bgr, (nw, nh), interpolation=cv2.INTER_LINEAR)
    x = torch.from_numpy(canvas.transpose(2, 0, 1).copy()).float().div_(255).unsqueeze(0)
    logits = reference(x)
    probability = logits.sigmoid()[0, 0].numpy()
    expected = cv2.resize(probability[visible], (w, h), interpolation=cv2.INTER_NEAREST)
    forward = scratch._forward
    observed = {}

    def capture(values, weights, check):
        torch.testing.assert_close(values, x, rtol=0, atol=0, check_stride=True)
        result = forward(values, weights, check)
        observed["logits"] = float((result - logits).abs().max())
        torch.testing.assert_close(result, logits, rtol=0, atol=2e-4)
        return result

    start = time.perf_counter()
    with patch.object(scratch, "_forward", capture):
        scores = scratch.predict(scratch.MODEL.profile_id, pin, raw)["gap"]
    elapsed = time.perf_counter() - start
    if _hash(raw) != before or scores.dtype != np.float32 or scores.shape != raw.shape:
        raise ValueError("The native grid, source pixels or result type changed")
    delta = np.abs(scores - expected)
    if not np.isfinite(delta).all() or delta.max() > 2e-5 or delta.mean() > 1e-6:
        raise ValueError(f"Score mismatch on {name} ({delta.max()}, {delta.mean()})")
    masks = {}
    for level, table, digest in zip((0.50, 0.65), areas, expected_masks, strict=True):
        binary = (probability > level).astype(np.uint8)
        mask = cv2.resize(binary[visible], (w, h), interpolation=cv2.INTER_NEAREST)
        np.testing.assert_array_equal(scores > level, mask)
        counts = int(mask.sum()), int(cv2.connectedComponentsWithStats(mask, connectivity=8)[0] - 1)
        row = table[name]
        if _hash(mask) != digest or counts[1] != int(row["n_instancias"]):
            raise ValueError(f"CPU mask or component regression at {level} on {name}")
        masks[str(level)] = {
            "pixels": counts[0],
            "components": counts[1],
            "sha256": digest,
            "published_pixels": int(row["area_px"]),
            "pixel_delta": counts[0] - int(row["area_px"]),
        }
    if name == next(iter(FIELDS)):
        for stem, array in (("raw", raw), ("gap", scores)):
            path = output / f"{stem}.tif"
            tifffile.imwrite(
                path,
                array,
                photometric="minisblack",
                metadata={"axes": "YX"},
                resolutionunit="NONE",
            )
            np.testing.assert_array_equal(tifffile.imread(path), array)
    return {
        "source": name,
        "source_sha256": FIELDS[name],
        "pixels_sha256": before,
        "input_sha256": _hash(x.numpy()),
        "max_logit_error": observed["logits"],
        "max_score_error": float(delta.max()),
        "mean_score_error": float(delta.mean()),
        "gap_sha256": _hash(scores),
        "masks": masks,
        "native_seconds": elapsed,
    }


@torch.inference_mode()
def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("fixtures", type=Path)
    parser.add_argument("output", type=Path)
    parser.add_argument("--require-publisher-counts", action="store_true")
    args = parser.parse_args()
    root, output = args.fixtures.resolve(), args.output.resolve()
    output.mkdir()
    torch.set_num_threads(1)
    cv2.setNumThreads(0)
    areas = _tables(root)
    model = scratch.MODEL
    pin = PinnedCheckpoint(model.profile_id, model.filename, model.bytes, model.sha256)
    receipt = {
        "model": model.profile_id,
        "archive_sha256": ARCHIVE,
        "member_sha256": CHECKPOINT,
        "tables": TABLES,
        "shape_yx": [2056, 2452],
        "calibration": "pixels",
        "runtime": {
            "python": platform.python_version(),
            "platform": platform.system(),
            "machine": platform.machine(),
            "torch": str(torch.__version__),
            "torch_git": torch.version.git_version,
            "numpy": np.__version__,
            "opencv": cv2.__version__,
            "tifffile": tifffile.__version__,
        },
        "fields": [],
    }
    with (
        tempfile.TemporaryDirectory(dir=output) as home,
        patch.dict(os.environ, {MODEL_HOME_ENV: home}),
    ):
        pin.install(root / model.filename)
        if not pin.ready():
            raise ValueError("Managed checkpoint was not installed")
        reference = _reference(root / model.filename, pin)
        for name, expected_masks in zip(FIELDS, CPU_MASKS, strict=True):
            result = _field(root, name, reference, pin, areas, output, expected_masks)
            print(json.dumps(result), flush=True)
            receipt["fields"].append(result)
    receipt["cpu_reference_masks_exact"] = True
    receipt["publisher_counts_exact"] = all(
        mask["pixel_delta"] == 0 for field in receipt["fields"] for mask in field["masks"].values()
    )
    (output / "receipt.json").write_text(json.dumps(receipt, indent=2) + "\n", encoding="utf8")
    if not receipt["publisher_counts_exact"]:
        print("Published area totals differ. See pixel_delta in receipt.json.")
        if args.require_publisher_counts:
            raise ValueError("CPU mask counts differ from the publisher's archived counts")


if __name__ == "__main__":
    main()
