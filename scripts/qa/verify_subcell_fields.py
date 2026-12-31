"""Offline reconstruction of the three SubCellSeg research blocks, without network access."""

from __future__ import annotations

import csv
import hashlib
import io
import json
from dataclasses import dataclass
from xml.etree import ElementTree

import numpy as np
import tifffile
from numcodecs import blosc

JAM = "figure7_CRISPR_ArhGEF11_controls_individual_2_segment1_eGFP_JAM.TIF"
JAM_SHA = "554dab18a4365c584b6a93263406488cd2ab267c32d214abd72453b1f3eaddfd"
JAM_SIZE = 356_909_024
JAM_SPACING = (0.3, 0.1635, 0.1635)
ALLEN_SPACING = (0.29, 0.1083333333333333, 0.1083333333333333)
SHAPE = (32, 128, 128)


@dataclass(frozen=True)
class Field:
    key: str
    tag: str
    spacing: tuple[float, float, float]
    origin: tuple[int, int, int]
    raw: np.ndarray
    classic: np.ndarray | None = None


def checked(path, size, digest):
    with path.open("rb") as f:
        data = f.read(size + 1)
    if len(data) != size or hashlib.sha256(data).hexdigest() != digest:
        raise ValueError("Unexpected public SubCellSeg fixture")
    return data


def junctions(path):
    # The record identifies a single-channel stack. Confirm the page sequence
    # from MetaMorph positions. TIFF XY units are pixels, so use the deposit.
    with path.open("rb") as stream:
        if (
            path.stat().st_size != JAM_SIZE
            or hashlib.file_digest(stream, "sha256").hexdigest() != JAM_SHA
        ):
            raise ValueError("Wrong Zenodo eGFP-Jam3b stack")
        stream.seek(0)
        with tifffile.TiffFile(stream) as tif:
            if len(tif.pages) != 155 or tif.series[0].shape != (155, 560, 2047):
                raise ValueError("Unexpected eGFP-Jam3b stack dimensions")
            z = []
            raw = np.empty(SHAPE, np.uint16)
            for index, page in enumerate(tif.pages[72:104]):
                root = ElementTree.fromstring(page.description)
                z.append(float(root.find(".//prop[@id='z-position']").attrib["value"]))
                if page.dtype != np.uint16 or page.shape != (560, 2047):
                    raise ValueError("Unexpected eGFP-Jam3b plane")
                raw[index] = page.asarray(maxworkers=1)[195:323, 1758:1886]
    np.testing.assert_allclose(np.diff(z), 0.3, atol=0.010001, rtol=0)
    if (
        hashlib.sha256(raw).hexdigest()
        != "89804873bb94c545340f4e63a77905b365a8cf4d2541ff0136e3074e80087be1"
    ):
        raise ValueError("Unexpected eGFP-Jam3b voxels")
    return Field("jam", "eGFP-Jam3b", JAM_SPACING, (72, 195, 1758), raw)


# Native variance/<FOV>.zarr. Metadata, classic TIFF from the WTC-11 manifest,
# then T0 channels 1 and 4, each Z chunks 1, 2 and 3. Raw crops in the
# single-cell dataset have different sampling. Only the FOV grid is used.
_PINS = {
    "1": (
        (6426, "64a82e0ed99a408681d4c28617245a256c129afbdc01a857da0d0c8653d3d803"),
        (439, "67eb2f2019f01a69f20cf43c252f9c31fa215cb19d3ad592cc9e48690b564f26"),
        (599424, "6f74d56baf35c9bcdeb222f0a62b1795efe2cd455c1a13af190d969640a88332"),
        (9170332, "7768735a671e820eb48e7f5b5d11afb60838815a6570247e7c6d55bed963043c"),
        (9376397, "4a70cb228ddeb86f281a743381f7e3b10ef72ebe6f398357c5eb4fbc4dd31c2f"),
        (8708424, "ca1589a810a2a87bc93ff5096ee5a6a9e668e7a88114c0f339a5ab36667d65aa"),
        (763103, "cc293351fa9e36016a91e61276c84e647f3f2d70b8048e5f35eda515354c3fda"),
        (1051906, "b0995be6fa3e3d5fe330170fe20992c2924920b1b1445c54702cff9130dc3484"),
        (104500, "0613eb249cabfb00bce5e903f393cc65270c4f2631361809881ce4e4dbb50ac9"),
    ),
    "6467": (
        (6429, "487be508657f17bdbd7bd77cede6d1b1471e2de021ef10bd53b92aa78b7796b1"),
        (439, "5265776380f58577c875adca23b34e8645db2acb3649ebe2aaac2c9ba6b94985"),
        (120809, "9acadfc54659733b49b111cf09f55e1a47f76f4dd4fc84cb689a60def1c85e52"),
        (8685505, "6d45218da6b0049b952c8719ea9192add24a6bc90c18b780c121932a1aef9e7c"),
        (8820186, "57579feebfd26a8225d9efb4f1131900b6d4fa009b533dec1e6d3b7648130a65"),
        (8901947, "cbd7c6f8ccb3e0aef067c691978de1b734744a9be7aacdd1911115991a9319f6"),
        (70025, "4be9c0d8219268c2f29311c494f74aa914e8e69f9bf6be3a91b1c03bf6d9dd25"),
        (121529, "5b0c49a3da8d5aeb1f08b02933188f300f3db70f0cec6a0f7650233972d701b9"),
        (164900, "95621e1808a96fafa8dd0883d455490ac71fa2f317f6b060190d598291b7130c"),
    ),
}


def allen_fields(directory):
    header = checked(
        directory / "wtc-metadata.csv.part",
        262144,
        "0b43c0c0f13534503ae6e812b74289389654228257432ff705f28b9d452ebab5",
    )
    later = checked(
        directory / "wtc-metadata-620000000.part",
        32000,
        "50b573c9fddfe9801a97ae131d16c0de4a0497d3c1f44db400ea2c48bcbbb324",
    )
    columns, first = header.splitlines()[:2]
    rows = csv.DictReader([s.decode() for s in (columns, first, later.splitlines()[1])])
    old = blosc.set_nthreads(1)
    try:
        for row, (fov, tag) in zip(rows, (("1", "TOMM20"), ("6467", "TJP1")), strict=True):
            if row["FOVId"] != fov or row["structure_name"] != tag:
                raise ValueError("Unexpected WTC-11 marker")
            yield _allen_block(directory, fov, tag)
    finally:
        blosc.set_nthreads(old)


def _allen_block(directory, fov, tag):
    attrs_pin, grid_pin, ref_pin, *pins = _PINS[fov]
    attrs = json.loads(checked(directory / f"{fov}.zattrs", *attrs_pin))
    grid = json.loads(checked(directory / f"{fov}.zarray", *grid_pin))
    scale = attrs["multiscales"][0]
    channels = attrs["omero"]["channels"]
    if (
        attrs["omero"]["name"] != fov
        or [channels[i]["label"] for i in (1, 4)] != ["Labeled Structure", "SEG_STRUCT"]
        or "".join(a["name"] for a in scale["axes"]) != "tczyx"
        or scale["datasets"][0]["coordinateTransformations"][0]["scale"][2:] != list(ALLEN_SPACING)
        or grid["chunks"] != [1, 1, 15, 624, 924]
        or grid["dtype"] != "<u2"
    ):
        raise ValueError("Unexpected Allen grid")
    classic_bytes = checked(directory / f"{fov}-structure.tiff", *ref_pin)
    with tifffile.TiffFile(io.BytesIO(classic_bytes)) as tif:
        if tif.series[0].axes != "ZYX" or list(tif.series[0].shape) != grid["shape"][2:]:
            raise ValueError("Unexpected WTC-11 classic mask")
        classic = tif.asarray(maxworkers=1)
    raw = np.empty(SHAPE, np.uint16)
    slab = np.empty((15, 624, 924), "<u2")
    for channel in (1, 4):
        for z in (1, 2, 3):
            data = checked(directory / f"{fov}-c{channel}-z{z}", *pins.pop(0))
            if int.from_bytes(data[4:8], "little") != slab.nbytes:
                raise ValueError("Unexpected Z chunk extent")
            blosc.decompress(data, dest=slab)
            start = 15 * z
            if channel == 4:
                np.testing.assert_array_equal(slab, classic[start : start + 15])
            else:
                lo, hi = max(start, 16), min(start + 15, 48)
                raw[lo - 16 : hi - 16] = slab[lo - start : hi - start, 248:376, 398:526]
    mask = classic[16:48, 248:376, 398:526] > 0
    return Field(fov, tag, ALLEN_SPACING, (16, 248, 398), raw, mask)
