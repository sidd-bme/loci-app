"""Recreate WTC11_41_44212_5751/pair.ome.tif for local noncommercial QA.

With --download, retrieve only the two pinned DynaCell v1 test field shards
(44,820,307 bytes). Use the locked engine Python and an existing private
directory. No weights, model execution, redistribution or replacement.
Allen Institute, Viana et al. https://doi.org/10.1038/s41586-022-05563-7
https://www.allencell.org/terms-of-use.html
"""

import argparse
import hashlib
import tempfile
from contextlib import closing
from http.client import HTTPSConnection
from pathlib import Path

import numpy as np
import tifffile
from numcodecs import blosc

HOST = "dynacell.s3.us-west-2.amazonaws.com"
ARCHIVE = "/v1/data/aics-hipsc/test/cell.ozx"
ARCHIVE_BYTES = 7_468_592_820
ETAG = '"00e326c7f6b3170da801af8dd05add87-15"'
# ZIP_STORED payloads at 41/44212/5751/0/c/0/{channel}/0/0/0, in pair order.
SHARDS = (
    (  # 3 Phase3D
        1_991_901_207,
        35_563_782,
        "541baeebf5c3952399d859dada797fcef07d24f5c120be17a105d5d11cae1c8f",
    ),
    (  # 1 Nuclei
        1_970_576_334,
        9_256_525,
        "29c97e80755232249aaf0fe467b6b3fa28413427671bdf97eeed8131fc9c63d3",
    ),
)
SHAPE = (2, 40, 512, 512)
VOXEL_SHA = "4a70e151ed6aef71ecfbc1aae39f1be0ce67a823957ba82bb4e61716c6af1cee"
TIFF_BYTES = 83_901_578
TIFF_SHA = "b092ea617136c6395deeea65bbbaca21a16894a6c27d520bfdefa59aeb8b19be"


def download(start, size, digest):
    span = f"{start}-{start + size - 1}"
    expected_range = f"bytes {span}/{ARCHIVE_BYTES}"
    headers = {"Range": f"bytes={span}", "If-Match": ETAG}
    with closing(HTTPSConnection(HOST, timeout=60)) as conn:
        conn.request("GET", ARCHIVE, headers=headers)
        with conn.getresponse() as response:
            if (
                response.status != 206
                or response.getheader("ETag") != ETAG
                or response.getheader("Content-Range") != expected_range
                or response.getheader("Content-Length") != str(size)
                or response.getheader("Transfer-Encoding") is not None
            ):
                raise ValueError("Expected the exact pinned DynaCell archive range")
            data = response.read(size + 1)
    if len(data) != size or hashlib.sha256(data).hexdigest() != digest:
        raise ValueError("DynaCell shard length or SHA-256 mismatch")
    return data


def decode(shard, channel):
    # Pinned Zarr v3 shards have a trailing TCZYX offset/length index + CRC32C.
    # The shard SHA above covers that whole index. Only T0 and Y=X=0 exist.
    payload = memoryview(shard)
    index = np.frombuffer(payload[-16_388:-4], dtype="<u8").reshape(2, 1, 8, 8, 8, 2)
    for z in range(5):
        offset, size = map(int, index[0, 0, z, 0, 0])
        if size < 16 or offset + size > len(payload) - 16_388:
            raise ValueError("Invalid DynaCell chunk extent")
        block = payload[offset : offset + size]
        planes = channel[z * 8 : (z + 1) * 8]
        if int.from_bytes(block[4:8], "little") != planes.nbytes:
            raise ValueError("Unexpected Blosc chunk size")
        blosc.decompress(block, dest=planes)


def prepare(directory):
    target = directory / "pair.ome.tif"
    if target.exists() or target.is_symlink():
        raise FileExistsError(target)
    if not directory.is_dir() or directory.is_symlink():
        raise ValueError("Expected an existing private directory")
    pair = np.empty(SHAPE, dtype="<f4")
    for pin, channel in zip(SHARDS, pair, strict=True):
        decode(download(*pin), channel)
    if hashlib.sha256(pair).hexdigest() != VOXEL_SHA:
        raise ValueError("DynaCell CZYX voxel SHA-256 mismatch")
    # Preserve the original reference's OME identity for exact file replay.
    metadata = {
        "UUID": "urn:uuid:c06b3238-e991-11f1-8f6f-2a3433cb98c5",
        "Creator": "tifffile.py 2026.11.16",
        "Name": "pair.ome",
        "Description": (
            "Allen Institute WTC-11 via DynaCell v1, test cell.ozx field 41/44212/5751. "
            "Native Level 0, publisher T=0. Channel 0 Phase3D is reconstructed phase "
            "in stored units. Channel 1 Nuclei is measured fluorescence in independent "
            "stored units. Spacing from publisher dataset manifest. Local noncommercial research."
        ),
        "axes": "CZYX",
        "Channel": {"Name": ["Phase3D", "Nuclei"]},
        "PhysicalSizeZ": 0.29,
        "PhysicalSizeY": 0.108,
        "PhysicalSizeX": 0.108,
        "PhysicalSizeZUnit": "µm",
        "PhysicalSizeYUnit": "µm",
        "PhysicalSizeXUnit": "µm",
    }
    with tempfile.TemporaryDirectory(dir=directory) as staging:
        pending = Path(staging) / target.name
        tifffile.imwrite(
            pending,
            pair,
            ome=True,
            byteorder="<",
            photometric="minisblack",
            metadata=metadata,
        )
        with pending.open("rb") as stream:
            if (
                pending.stat().st_size != TIFF_BYTES
                or hashlib.file_digest(stream, "sha256").hexdigest() != TIFF_SHA
            ):
                raise ValueError(
                    "OME-TIFF identity mismatch. Use the locked engine Python."
                )
        target.hardlink_to(pending)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__, allow_abbrev=False)
    parser.add_argument("--download", required=True, action="store_true")
    parser.add_argument("directory", type=Path)
    prepare(parser.parse_args().directory)
    print("pair.ome.tif", TIFF_SHA)
