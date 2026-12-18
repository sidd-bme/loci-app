"""Reproduce the public stack used by the packaged imaging and volume journeys.

Use the locked engine environment and the original 2018 kidney TIFF by
Genevieve Buckley, Monash Micro Imaging (CC0). See docs/media/README.md.
Input: https://gitlab.com/scikit-image/data/-/raw/2cdc5ce89b334d28f06a58c9f0ca21aa6992a5ba/kidney-tissue-fluorescence.tif
"""

from __future__ import annotations

import argparse
import hashlib
import io
from pathlib import Path

import numpy as np
import tifffile

SOURCE = "80c0799bc58b08cf6eaa53ecd202305eb42fd7bc73746cb6c5064dbeae7e8476"
OME = "83f9df040b58d0d4ee175730e3087216bb313cb4d450c59ac5d612525c6c9564"


def prepare(source: Path, destination: Path) -> None:
    with source.open("rb") as stream:
        data = stream.read(25_219_204 + 1)
    if hashlib.sha256(data).hexdigest() != SOURCE:
        raise ValueError("Expected the original scikit-image kidney TIFF.")
    with tifffile.TiffFile(io.BytesIO(data)) as image:
        series = image.series[0]
        if series.axes != "ZCYX" or series.shape != (16, 3, 512, 512):
            raise ValueError("Unexpected kidney axes or dimensions.")
        pixels = series.asarray()
    # Preserve the original fixture's OME UUID so all packaged journeys
    # compare the same bytes on both platforms.
    output = io.BytesIO()
    tifffile.imwrite(
        output,
        np.ascontiguousarray(pixels.transpose(1, 0, 2, 3)),
        ome=True,
        photometric="minisblack",
        tile=(128, 128),
        compression="zlib",
        metadata={
            "UUID": "301c393e-ab25-11f1-9644-65f23b368c57",
            "axes": "CZYX",
            "PhysicalSizeX": 1.24,
            "PhysicalSizeY": 1.24,
            "PhysicalSizeZ": 1.25,
            "PhysicalSizeXUnit": "µm",
            "PhysicalSizeYUnit": "µm",
            "PhysicalSizeZUnit": "µm",
            "Channel": {"Name": ["450 nm emission", "515 nm emission", "605 nm emission"]},
        },
    )
    if hashlib.sha256(output.getbuffer()).hexdigest() != OME:
        raise ValueError("Fixture bytes changed. Check the locked tifffile and codec versions.")
    output.seek(0)
    with tifffile.TiffFile(output) as check:
        if check.series[0].axes != "CZYX":
            raise ValueError("Unexpected output axis order.")
        np.testing.assert_array_equal(check.asarray().transpose(1, 0, 2, 3), pixels, strict=True)
    with destination.open("xb") as stream:
        stream.write(output.getbuffer())


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path)
    parser.add_argument("destination", type=Path)
    args = parser.parse_args()
    prepare(args.source, args.destination)
    print(OME)
