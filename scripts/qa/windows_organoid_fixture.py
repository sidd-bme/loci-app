"""Recreate the pinned two-frame OME crop offline with the locked engine Python.

Supply Max Betjes's https://zenodo.org/records/13982844/files/example_data_zenodo.zip
and an existing reference directory with the original organoid-roi-reference.json
and Max Betjes and Rutger Kok's https://zenodo.org/records/18479952/files/models_all.zip
(both deposits CC BY 4.0). Only the movie member is unpacked, temporarily.
The historical oracle describes the calibrated atlas conversion. We read the
same pixels directly from ImageJ and require the identical final TIFF digest.
No model execution, oracle recreation, download or overwrite.
"""

import argparse
import hashlib
import io
import shutil
import tempfile
import uuid
import zipfile
from pathlib import Path

import numpy as np
import tifffile

EXAMPLE = (
    197_906_111,
    "5731fd5ef7f6963b5aec4362e1930c2425aedb4e6455b51d9d457cc5866b81d7",
)
MEMBER = "example_data_zenodo/nd799xy04-stacks_sample.tif"
MOVIE = (
    802_444_442,
    "0d90dc6baa56e6bd9a4a971d9867373b56c53b267589de4ee99d313ad383cabe",
)
MODELS = (
    296_341_241,
    "000604534e8b987c2cb64170f653494061536e307f440c1817425f7a238ff1fd",
)
ORACLE = (1_959, "f7076a36671f84d8293354d5ceefd75bdfec8cb126ecfddb9eefeeba9bb23363")
CROP = (748_137, "f37d782e61c9adf5334ab77208fe8351b41eb002b4642e30c40418c8124de965")


def verify(stream, expected, name):
    if stream.seek(0, 2) != expected[0]:
        raise ValueError(f"Unexpected byte count for {name}")
    stream.seek(0)
    if hashlib.file_digest(stream, "sha256").hexdigest() != expected[1]:
        raise ValueError(f"Unexpected SHA-256 for {name}")
    stream.seek(0)


def crop(movie):
    with tifffile.TiffFile(movie, name="publisher.tif") as tif:
        series = tif.series[0]
        if series.axes != "TZYX" or series.shape != (51, 30, 512, 512):
            raise ValueError("Unexpected publisher axes or shape")
        frames = np.stack(
            [
                tif.pages[i].asarray()[224:288, 128:224].copy()
                for i in range(30 * 30, 32 * 30)
            ]
        ).reshape(2, 30, 64, 96)
    if frames.dtype != np.dtype("<u2"):
        raise ValueError("Expected native uint16 pixels")
    # Match verify_organoid_positions.py reference, including deterministic OME UUID.
    buffer = io.BytesIO()
    tifffile.imwrite(
        buffer,
        frames,
        ome=True,
        photometric="minisblack",
        metadata={
            "axes": "TZYX",
            "UUID": uuid.uuid5(
                uuid.NAMESPACE_URL, hashlib.sha256(frames).hexdigest()
            ).urn,
            "PhysicalSizeZ": 2.0,
            "PhysicalSizeY": 0.32,
            "PhysicalSizeX": 0.32,
            "PhysicalSizeXUnit": "µm",
            "PhysicalSizeYUnit": "µm",
            "PhysicalSizeZUnit": "µm",
            "TimeIncrement": 720.0,
            "TimeIncrementUnit": "s",
            "Channel": {"Name": "H2B-mCherry"},
        },
    )
    verify(buffer, CROP, "crop (use the locked engine tifffile)")
    return buffer.getvalue()


def prepare(example, reference):
    target = reference / "organoid-roi.ome.tif"
    if target.exists() or target.is_symlink():
        raise FileExistsError(target)
    for name, pin in [
        ("organoid-roi-reference.json", ORACLE),
        ("models_all.zip", MODELS),
    ]:
        path = reference / name
        if not path.is_file() or path.is_symlink():
            raise ValueError(f"Expected plain file {name}")
        with path.open("rb") as stream:
            verify(stream, pin, name)
    if not example.is_file() or example.is_symlink():
        raise ValueError("Expected plain example ZIP")
    with example.open("rb") as source:
        verify(source, EXAMPLE, example.name)
        with (
            zipfile.ZipFile(source) as archive,
            tempfile.TemporaryFile(dir=reference) as movie,
        ):
            if archive.getinfo(MEMBER).file_size != MOVIE[0]:
                raise ValueError("Unexpected movie size")
            with archive.open(MEMBER) as member:
                shutil.copyfileobj(member, movie, length=1024 * 1024)
            verify(movie, MOVIE, MEMBER)
            data = crop(movie)
    # Publish complete bytes only, without replacing a concurrently created file.
    with tempfile.TemporaryDirectory(dir=reference) as staging:
        pending = Path(staging) / target.name
        pending.write_bytes(data)
        target.hardlink_to(pending)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("example_zip", type=Path)
    parser.add_argument("reference_directory", type=Path)
    args = parser.parse_args()
    prepare(args.example_zip, args.reference_directory)
    print("organoid-roi.ome.tif", CROP[1])
