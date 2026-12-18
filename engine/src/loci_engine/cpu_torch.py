"""Exact CPU wheel identities. Reading a receipt never probes the reader's runtime."""

import sys
from collections.abc import Mapping

BASE = ("2.13.0", "0.28.0")
WINDOWS = ("2.13.0+cpu", "0.28.0+cpu")
PAIRS = (BASE, WINDOWS)


# The locked Windows PyPI wheels have unsuffixed dist-info versions. The
# modules report +cpu when loaded. Never derive one check by stripping a
# suffix from the other, nor import Torch to display package availability.
def local_pair() -> tuple[str, str]:
    """Versions of the loaded modules, also recorded in scientific receipts."""
    return WINDOWS if sys.platform == "win32" else BASE


def receipt_pair(torch: object) -> tuple[str, str] | None:
    return next((pair for pair in PAIRS if pair[0] == torch), None)


def versions(base: Mapping[str, str], pair: tuple[str, str]) -> dict[str, str]:
    """Keep the model's other pins and include torchvision only where required."""
    result = {**base, "torch": pair[0]}
    if "torchvision" in base:
        result["torchvision"] = pair[1]
    return result
