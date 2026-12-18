"""Rebuild the public Cellpose comparison field without rescaling any pixel.

Provide the BBBC034 v1 ZIP from the gallery credit, or the historical OME file.
No network requests. The output has fixed metadata and a deterministic UUID.
"""

import argparse
import hashlib
import io
import json
import os
import uuid
import zipfile
from pathlib import Path

import numpy as np
import tifffile

CREDIT = (
    Path(__file__).resolve().parents[2]
    / "desktop/src/renderer/model-zoo/examples/cellpose-sam/credit.json"
)
ARCHIVE_BYTES = 572_167_675
FIELD_SHA = "ded1dd77c403a75616c687216a8d0109ee613951ee67cbe12b19d2ac161d7223"
PITCH_UM = 0.10833333333333334


def _require(valid, message):
    if not valid:
        raise ValueError(message)


def _plane(archive, channel, z):
    matches = [
        info
        for info in archive.infolist()
        if info.filename.rsplit("/", 1)[-1] == channel["sourceFile"]
    ]
    _require(len(matches) == 1, "Expected one stack for each registered channel")
    member = matches[0]
    _require(0 < member.file_size <= 256 << 20, "Invalid source stack size")
    data = archive.read(member)
    _require(hashlib.sha256(data).hexdigest() == channel["sha256"], "Stack digest mismatch")
    with tifffile.TiffFile(io.BytesIO(data)) as tif:
        return tif.pages[z].asarray()


def _canonical(field, credit):
    raw = credit["rawData"]
    _require(list(field.shape) == raw["nativeArrayShape"], "Wrong field shape")
    _require(field.dtype == np.dtype("<u2"), "Expected the original 16-bit samples")
    field = np.ascontiguousarray(field)
    for channel, plane in zip(credit["sourceChannels"], field, strict=True):
        _require(hashlib.sha256(plane).hexdigest() == channel["planeSha256"], "Wrong plane")
    sha = hashlib.sha256(field).hexdigest()
    _require(sha == raw["nativeArraySha256"], "Registered CYX grid changed")
    output = io.BytesIO()
    tifffile.imwrite(
        output,
        field,
        ome=True,
        photometric="minisblack",
        byteorder="<",
        rowsperstrip=field.shape[1],
        software="Loci BBBC034 QA",
        metadata={
            "axes": "CYX",
            "UUID": uuid.uuid5(uuid.NAMESPACE_URL, sha).urn,
            "Creator": "Loci BBBC034 QA",
            "PhysicalSizeX": PITCH_UM,
            "PhysicalSizeXUnit": "µm",
            "PhysicalSizeY": PITCH_UM,
            "PhysicalSizeYUnit": "µm",
            "Channel": {"Name": [c["marker"] for c in credit["sourceChannels"]]},
        },
    )
    return output.getvalue()


def prepare(source, output):
    credit = json.loads(CREDIT.read_text(encoding="utf-8"))
    raw = credit["rawData"]
    with source.open("rb") as stream:
        size = os.fstat(stream.fileno()).st_size
        _require(size in (ARCHIVE_BYTES, raw["sourceOmeTiffBytes"]), "Unexpected input size")
        digest = hashlib.file_digest(stream, "sha256").hexdigest()
        stream.seek(0)
        if size == ARCHIVE_BYTES:
            _require(digest == credit["archiveSha256"], "Wrong BBBC034 v1 ZIP")
            with zipfile.ZipFile(stream) as archive:
                field = np.stack(
                    [
                        _plane(archive, channel, credit["zeroBasedZ"])
                        for channel in credit["sourceChannels"]
                    ]
                )
        else:
            _require(digest == raw["sourceOmeTiffSha256"], "Wrong historical field")
            field = tifffile.imread(stream)
    payload = _canonical(field, credit)
    _require(hashlib.sha256(payload).hexdigest() == FIELD_SHA, "Check the locked tifffile version")
    with output.open("xb") as stream:
        stream.write(payload)
    with output.open("rb") as stream:
        _require(hashlib.file_digest(stream, "sha256").hexdigest() == FIELD_SHA, "Write failed")
        stream.seek(0)
        with tifffile.TiffFile(stream) as tif:
            _require(
                tif.series[0].axes == "CYX" and np.array_equal(tif.asarray(), field),
                "Native output failed readback",
            )
    return {
        "dataset": credit["dataset"],
        "input_sha256": digest,
        "field_sha256": FIELD_SHA,
        "cyx_sha256": raw["nativeArraySha256"],
        "zero_based_z": credit["zeroBasedZ"],
        "attribution": credit["attribution"],
        "license": credit["licenseUrl"],
    }


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path, help="BBBC034_v1_dataset.zip or pinned prebuilt OME")
    parser.add_argument("output", type=Path, help="New .ome.tif file")
    args = parser.parse_args()
    print(json.dumps(prepare(args.source, args.output), indent=2))
