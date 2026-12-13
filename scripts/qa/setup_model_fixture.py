"""Write a synthetic Loci ONNX Identity package and a separate grayscale thumbnail."""

from __future__ import annotations

import argparse
import runpy
from pathlib import Path


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("destination", type=Path)
    root = parser.parse_args().destination
    if not root.is_absolute():
        parser.error("Use a new absolute destination directory.")
    # Share the frozen-worker QA's 8 × 8 graph and exact reference tensors.
    # This generator neither imports an inference runtime nor executes the graph.
    fixtures = runpy.run_path(str(Path(__file__).resolve().parents[1] / "qa-frozen-engine.py"))
    root.mkdir(mode=0o700)
    fixtures["_write_onnx_package"](root)
    fixtures["_write_synthetic_png"](root / "thumbnail.png")


if __name__ == "__main__":
    main()
