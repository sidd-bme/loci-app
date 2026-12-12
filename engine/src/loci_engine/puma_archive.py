"""Reproduce the approved PUMA fold-4 artifact from the exact original Zenodo ZIP.

The training checkpoint is never deserialized. An independently validated,
hash-bound conversion record identifies the network-only pickle prefix and all
148 tensor storages. The deterministic result must match the existing two-file
installation byte for byte. Only the existing inference worker loads the latter.
"""

import hashlib
import io
import json
import os
import stat
import tempfile
import zipfile
from importlib.resources import files

from .pinned_checkpoint import _local_path
from .tissue_model_profiles import (
    PUMA_CONVERSION_RECEIPT_SHA256,
    PUMA_ORIGINAL_CHECKPOINT_SHA256,
    PUMA_WEIGHTS_SHA256,
)
from .tissue_model_store import (
    CHUNK_BYTES,
    CONVERSION_RECEIPT_BYTES,
    _directory,
    _file,
    import_puma_weights,
)

ARCHIVE_BYTES = 2_515_424_261
ARCHIVE_SHA256 = "fc5646e77754f44c254aa45a1f2ac2aadc0355922a39b7eb6e90b6388aa88f53"
TRAINING_MEMBER = "nnU-net/checkpoint_best.pth"
CHECKPOINT_BYTES = 371_362_102
# The pinned original stores this member as raw DEFLATE. Its payload begins
# immediately after its local ZIP header and the 27-byte UTF-8 member name.
# Fixed offsets keep external ZIP directories out of the parser entirely.
COMPRESSED_OFFSET = 2_170_041_577
COMPRESSED_BYTES = 345_381_307
CHECKPOINT_CRC32 = 2_156_468_714
PREFIX = "checkpoint_best/"


def _copy_checked(stream, target, size, expected_hash, check):
    digest = hashlib.sha256()
    remaining = size
    while remaining:
        check()
        block = stream.read(min(CHUNK_BYTES, remaining))
        if not block:
            raise ValueError("The selected PUMA archive is truncated")
        if target is not None:
            target.write(block)
        digest.update(block)
        remaining -= len(block)
    if stream.read(1) or digest.hexdigest() != expected_hash:
        raise ValueError("The selected file differs from the exact published PUMA artifact")


def _record():
    data = files("loci_engine").joinpath("puma-conversion-receipt.json").read_bytes()
    if (
        len(data) != CONVERSION_RECEIPT_BYTES
        or hashlib.sha256(data).hexdigest() != PUMA_CONVERSION_RECEIPT_SHA256
    ):
        raise ValueError("The installed PUMA conversion record differs from the verified profile")
    return data, json.loads(data)


def _project(checkpoint, output, record, check):
    with (
        zipfile.ZipFile(checkpoint) as source,
        zipfile.ZipFile(output, "x", allowZip64=False) as sink,
    ):
        metadata = source.getinfo(PREFIX + "data.pkl")
        if metadata.file_size != record["data_pickle_bytes"]:
            raise ValueError("Unexpected PUMA training metadata size")
        data = source.read(metadata)
        if hashlib.sha256(data).hexdigest() != record["data_pickle_sha256"]:
            raise ValueError("Unexpected PUMA training metadata identity")
        # Static analysis of this exact metadata established the first complete
        # network_weights entry, including all aliases. Discard optimizer and logs.
        projected = data[: record["cut_offset"]] + b"u."
        names = ["data.pkl", "byteorder", "version"]
        names.extend("data/" + key for key in sorted(record["storage_sizes"], key=int))
        for name in names:
            check()
            member = record["output_members"][name]
            size = member["bytes"]
            info = zipfile.ZipInfo(PREFIX + name, date_time=(1980, 1, 1, 0, 0, 0))
            info.compress_type = zipfile.ZIP_STORED
            info.create_system = 3
            info.external_attr = (stat.S_IFREG | 0o600) << 16
            info.file_size = size
            if name == "data.pkl":
                stream = io.BytesIO(projected)
            else:
                src_info = source.getinfo(info.filename)
                if src_info.file_size != size:
                    raise ValueError("Unexpected PUMA network storage size")
                stream = source.open(src_info)
            with stream, sink.open(info, "w") as destination:
                _copy_checked(stream, destination, size, member["sha256"], check)


def install_original(path, *, cache_root, check):
    """Only a picker-selected, exact-size regular file can provide the original."""
    source = _local_path(path)
    receipt_bytes, record = _record()
    try:
        with tempfile.TemporaryDirectory(prefix="loci-puma-") as tmp:
            directory = _local_path(tmp)
            weights = directory / "network_weights.pth"
            receipt = directory / "conversion-receipt.json"
            with (
                _directory(source.parent) as parent,
                _file(parent.fd, source.name, expected_bytes=ARCHIVE_BYTES) as (fd, _),
                os.fdopen(os.dup(fd), "rb") as stream,
                tempfile.TemporaryFile(dir=directory) as checkpoint,
            ):
                _copy_checked(stream, None, ARCHIVE_BYTES, ARCHIVE_SHA256, check)
                stream.seek(COMPRESSED_OFFSET)
                member = zipfile.ZipInfo(TRAINING_MEMBER)
                member.compress_type = zipfile.ZIP_DEFLATED
                member.compress_size = COMPRESSED_BYTES
                member.file_size = CHECKPOINT_BYTES
                member.CRC = CHECKPOINT_CRC32
                with zipfile.ZipExtFile(stream, "r", member) as decoded:
                    _copy_checked(
                        decoded,
                        checkpoint,
                        CHECKPOINT_BYTES,
                        PUMA_ORIGINAL_CHECKPOINT_SHA256,
                        check,
                    )
                checkpoint.seek(0)
                _project(checkpoint, weights, record, check)
                parent.verify()
            with weights.open("rb") as output:
                _copy_checked(output, None, record["output_bytes"], PUMA_WEIGHTS_SHA256, check)
            with receipt.open("xb") as ref:
                ref.write(receipt_bytes)
            check()
            return import_puma_weights(weights, receipt, cache_root=cache_root, check=check)
    except InterruptedError:
        raise
    except (OSError, zipfile.BadZipFile, KeyError) as exc:
        raise ValueError(
            "Could not read the original PUMA archive or prepare its verified weights"
        ) from exc
