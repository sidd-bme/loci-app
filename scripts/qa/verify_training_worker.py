"""Exercise the frozen worker's real, supervised training entry point at build time."""

from __future__ import annotations

import argparse
import os
import subprocess
import tempfile
import uuid
from pathlib import Path

import numpy as np
from loci_engine.training_checkpoint import load_weights, restore
from loci_engine.training_config import DEFAULTS, digest
from loci_engine.training_driver import check_progress
from loci_engine.training_files import (
    directory,
    load_json,
    make_plan,
    save_json,
    write_pair,
)
from loci_engine.training_pixels import pixel_hash


def _fixture(inputs: Path) -> dict:
    config = {
        **DEFAULTS,
        "epochs": 1,
        "patch_size": 64,
        "patches_per_field": 1,
        "batch_size": 1,
        "diameter_px": 14,
        "patience": 0,
    }
    y, x = np.indices((64, 64))
    labels = ((x - 20) ** 2 + (y - 39) ** 2 <= 49).astype(np.uint32)
    image = (37 + 2 * x + y + 120 * labels).astype(np.uint16)
    row = {
        "id": "1" * 32,
        "group": "synthetic",
        "split": "train",
        "reference": "reviewed",
        "height": 64,
        "width": 64,
        "objects": 1,
        "image_sha256": pixel_hash(image),
        "labels_sha256": pixel_hash(labels),
    }
    pair = write_pair(inputs, row, config, image, labels)
    plan = make_plan(config, digest(["synthetic", row]), [pair])
    save_json(inputs / "plan.json", plan)
    return plan


def verify(command: list[str], profile: str) -> None:
    if profile not in {"core", "full"}:
        raise ValueError("Choose a supported engine profile")
    with tempfile.TemporaryDirectory(prefix="loci-fit-") as tmp:
        root = Path(tmp).resolve(strict=True)
        output = directory(root, "output", create=True)
        plan = _fixture(directory(root, "inputs", create=True))
        sha = digest(plan)
        token = uuid.uuid4().hex
        env = {
            **os.environ,
            "OMP_NUM_THREADS": "1",
            "OPENBLAS_NUM_THREADS": "1",
            "PYTHONDONTWRITEBYTECODE": "1",
        }
        env.pop("PYTHONPATH", None)
        env.pop("PYTHONHOME", None)
        child = subprocess.run(
            [
                *command,
                "--fit-training-v1",
                str(root),
                sha,
                "start",
                token,
                str(os.getpid()),
            ],
            cwd=root,
            env=env,
            stdin=subprocess.DEVNULL,
            capture_output=True,
            check=False,
            timeout=120,
        )
        error = root / f"error-{token}.json"
        failure = load_json(error) if error.exists() else None
        if profile == "core":
            if (
                child.returncode == 1
                and failure == {"code": "runtime"}
                and not any(
                    (output / n).exists()
                    for n in ("complete.json", "last.json", "weights.safetensors")
                )
                and not any(output.glob("checkpoint-*.safetensors"))
            ):
                return
        elif child.returncode == 0 and failure is None:
            progress = check_progress(load_json(output / "progress.json"), sha)
            result = load_json(output / "complete.json")
            last, tensors = restore(output, plan, result["runtime"], steps_per_epoch=1)
            weights, header = load_weights(
                output / "weights.safetensors", result["model"]["sha256"], "compact"
            )
            if (
                progress["stage"] == "finished"
                and result["plan_sha256"] == header["plan_sha256"] == sha
                and result["steps"] == last["state"]["steps"] == 1
                and result["checkpoint_sha256"] == last["sha256"]
                and result["curve"] == last["state"]["curve"]
                and weights.keys() == tensors["network"].keys()
                and all(
                    np.array_equal(v, tensors["network"][k]) for k, v in weights.items()
                )
                and any(np.any(v) for v in tensors["moment"].values())
            ):
                return
        raise RuntimeError(
            f"Frozen {profile} training check failed (exit {child.returncode}, {failure!r}). "
            + child.stderr[-1024:].decode("utf-8", "replace")
        )


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--profile", required=True, choices=("core", "full"))
    parser.add_argument("executable", type=Path)
    args = parser.parse_args()
    verify([str(args.executable.resolve(strict=True))], args.profile)
    print(f"Verified {args.profile} supervised training dispatch")
