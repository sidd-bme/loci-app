"""Prepare TRAINING004 for desktop/tests/tissue-model.qa.mjs without network access.

Use -I -B with --member TRAINING004.deflate --reference DIR --output NEW.tif.
The member is the raw DEFLATE stream of
01_training_dataset_tif_ROIs/training_set_primary_roi_004.tif from Zenodo (CC0).
Request only bytes 331867535-335072549 inclusive from
https://zenodo.org/api/records/15050523/files/01_training_dataset_tif_ROIs.zip/content
or take the same range from the verified 646953540-byte archive, SHA-256
af48b879f8ff7e74b84a7114924881606f13f108aa0f9bcc21d3593b717ee022.

DIR holds the three original 2026-10-30 puma-engine-repaired files. The packaged
journey separately verifies checkpoints.zip and compares all 4096 labels and
24576 probabilities to this same-engine Mac CPU reference (one corner tile).
"""

import argparse
import hashlib
import json
import sys
import zlib
from pathlib import Path

MEMBER = (3_205_015, "af60a3e7cd077ed4a146b5336ff2e02d1f34146ee160c8ff6b3bd9f061b661f7")
SOURCE = (4_194_606, "34d13bdc3b05a9ab580f3edc63e826f38f1e1c10bafeacacb0d7573096226166")
REFERENCES = {
    "RECEIPT": (
        "receipt.json",
        14_557,
        "a599bff208a11a1dd2067492a9231cae8eeaf1d5b8e446df0fc5dc4de34b32b2",
    ),
    "CLASSES": (
        "class_labels.npy",
        4_224,
        "ce6bc9c3e4a8a6b3e090990fcf979157a0676e76c621c8d06b7ef7f9aa79904f",
    ),
    "PROBABILITIES": (
        "probabilities.npy",
        98_432,
        "3e7be44d383ef92f73938d8d243c828fbd58e72aec4d9f209042f48275de9bbe",
    ),
}


def checked(path, size, digest):
    if (
        path.absolute() != path.resolve(strict=True)
        or not path.is_file()
        or path.stat().st_size != size
    ):
        raise ValueError(f"Unexpected path or size for {path.name}")
    with path.open("rb") as stream:
        data = stream.read(size + 1)
    if len(data) != size or hashlib.sha256(data).hexdigest() != digest:
        raise ValueError(f"SHA-256 mismatch for {path.name}")
    return data


def prepare(member, reference, output):
    env = {}
    for key, (name, size, digest) in REFERENCES.items():
        path = reference / name
        checked(path, size, digest)
        env[f"LOCI_QA_TISSUE_REFERENCE_{key}"] = str(path.absolute())

    compressed = checked(member, *MEMBER)
    inflater = zlib.decompressobj(-zlib.MAX_WBITS)
    size, digest = SOURCE
    source = inflater.decompress(compressed, size + 1)
    if (
        not inflater.eof
        or inflater.unused_data
        or len(source) != size
        or hashlib.sha256(source).hexdigest() != digest
    ):
        raise ValueError("Unexpected TRAINING004 data")
    directory = output.parent.resolve(strict=True)
    if output.parent.absolute() != directory:
        raise ValueError("Use a physical output directory")
    repo = Path(__file__).resolve().parents[2]
    if directory.is_relative_to(repo) and not directory.is_relative_to(repo / ".loci"):
        raise ValueError("Keep the TIFF outside source or under .loci")
    with output.open("xb") as stream:
        stream.write(source)
    env["LOCI_QA_TISSUE_SOURCE"] = str(output.absolute())
    return env


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--member", type=Path, required=True)
    parser.add_argument("--reference", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    if not sys.flags.isolated or not sys.dont_write_bytecode:
        parser.error("Use python -I -B")
    print(json.dumps(prepare(args.member, args.reference, args.output)))
