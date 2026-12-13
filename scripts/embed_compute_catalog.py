"""Build a frozen, network-free index of the exact wheels selected by Loci.

Only Loci's own pure-Python wheel and dependency identities enter the app.
Third-party Linux wheels are downloaded from upstream after explicit opt-in.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
from pathlib import Path

if __package__:
    from . import build_compute_bundle as builder
else:
    import build_compute_bundle as builder

bundle = builder.bundle


def pack(wheel: Path, destination: Path) -> None:
    if wheel.name != bundle.ENGINE_WHEEL or os.path.lexists(destination):
        raise ValueError("Choose a new catalog and the matching Loci engine wheel.")
    with bundle.open_plain(wheel, bundle.MAX_ENGINE_BYTES) as src:
        bundle._inspect_archive(src, True)
        src.seek(0)
        engine = src.read(bundle.MAX_ENGINE_BYTES + 1)
    if not 0 < len(engine) <= bundle.MAX_ENGINE_BYTES:
        raise ValueError("Unexpected engine wheel size.")
    packages = builder.export_core()
    catalogs = {}
    for (py, libc), pin in bundle.DEPENDENCY_PINS.items():
        base = builder.select_wheels(packages, py, libc)
        variants = {"core": (base, pin)}
        if (py, libc) == ("3.13", "2.34"):
            for training, expected in bundle.TRAINING_PINS.items():
                variants[training] = (
                    base + builder.training_wheels(training, py, libc),
                    expected,
                )
        for name, (wheels, expected) in variants.items():
            if bundle.dependency_pin([w.record for w in wheels]) != expected:
                raise ValueError("Unreviewed worker dependency set.")
            catalogs[f"{py}-{libc}-{name}"] = sorted(
                [dict(w.record, url=w.url) for w in wheels], key=lambda rec: rec["name"]
            )
    data = json.dumps(
        catalogs, ensure_ascii=True, separators=(",", ":"), sort_keys=True
    )
    with destination.open("x", encoding="ascii") as output:
        # repr of bytes/text only. No wheel contents are imported or extracted.
        print("ENGINE =", repr(engine), file=output)
        print("ENGINE_SHA256 =", repr(hashlib.sha256(engine).hexdigest()), file=output)
        print("INDEX =", repr(data), file=output)


if __name__ == "__main__":
    options = argparse.ArgumentParser(description=__doc__, allow_abbrev=False)
    options.add_argument("--wheel", type=Path, required=True)
    options.add_argument("--output", type=Path, required=True)
    args = options.parse_args()
    pack(args.wheel, args.output)
