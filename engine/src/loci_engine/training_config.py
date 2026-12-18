"""Versioned private-training settings shared by the desktop, MCP and batch trainer."""

from __future__ import annotations

import hashlib
import json
import math

ADAPTER = "loci.cells-resunet/v1"
CPSAM = "cpsam_neck"
ARCHITECTURES = {"compact": (8, 3), "large": (24, 4)}
DEFAULTS = {
    "architecture": "compact",
    "device": "cpu",
    "epochs": 12,
    "patch_size": 256,
    "patches_per_field": 4,
    "batch_size": 4,
    "learning_rate": 0.001,
    "seed": 2026,
    "patience": 4,
    "downsample": 1,
    "diameter_px": 32,
    "min_area_px": 40,
    "augment": True,
    "working_bytes": 2 * 1024**3,
}
OPTIMIZER = {
    "name": "AdamW",
    "betas": [0.9, 0.999],
    "eps": 1e-8,
    "weight_decay": 0.01,
    "clip_norm": 5.0,
    "precision": "float32",
    "schedule": "constant",
}
TRANSFORM = "scalar-p1-p99-area-nearest/v1"
# V1 used study-local result IDs. V2 fixes the pre-shuffle order from the
# exact prepared image and instance arrays, irrespective of study identity.
LEGACY_SAMPLER = "uniform-field-cell-and-background-dihedral/v1"
SAMPLER = "uniform-field-cell-and-background-dihedral/v2"
SAMPLERS = (LEGACY_SAMPLER, SAMPLER)
DECODER = "loci.boundary-centroid-watershed/v1"


def training_threads(config, system, machine, torch_version):
    """Bound intra-op parallelism for the large frozen encoder on local Windows CPUs."""
    if (
        config["architecture"] == CPSAM
        and config["device"] == "cpu"
        and system == "win32"
        and machine.lower() in {"amd64", "x86_64"}
        and torch_version == "2.13.0+cpu"
    ):
        return 4
    return 1


def exact_keys(value: object, expected: set[str], name: str) -> None:
    """Every field of a versioned training request must be explicit, including nulls."""
    if type(value) is not dict or set(value) != expected:
        raise ValueError(f"Missing or unknown {name} fields")


def digest(value) -> str:
    return hashlib.sha256(
        json.dumps(
            value, ensure_ascii=True, allow_nan=False, sort_keys=True, separators=(",", ":")
        ).encode()
    ).hexdigest()


def adapter(architecture):
    if architecture == CPSAM:
        from .training_cpsam_data import ADAPTER as transfer

        return transfer
    if architecture not in tuple(ARCHITECTURES):
        raise ValueError("Unknown training architecture")
    return ADAPTER


def pretrained_contract():
    """Use only the original April 2025 checkpoint and a private adaptation."""
    from .training_cpsam_data import FROZEN, LAYERS, ORIGINAL

    return {
        "profile": ORIGINAL.profile_id,
        "sha256": ORIGINAL.sha256,
        "bytes": ORIGINAL.size_bytes,
        "fixed": FROZEN,
        "trainable": LAYERS,
        "use": "private-research",
    }


def settings(value: object) -> dict:
    """Require a fully resolved recipe. Missing fields must not pick up future defaults."""
    transfer = type(value) is dict and value.get("architecture") == CPSAM
    expected = set(DEFAULTS) | ({"pretrained"} if transfer else set())
    if type(value) is not dict or set(value) not in (
        expected,
        expected | {"foreground_threshold"},
    ):
        raise ValueError("Review all training settings")
    if "foreground_threshold" in value:
        cut = value["foreground_threshold"]
        if type(cut) not in (int, float) or not 0.05 <= cut <= 0.95:
            raise ValueError("Choose a foreground threshold between 0.05 and 0.95")
    if transfer and (
        digest(value["pretrained"]) != digest(pretrained_contract()) or value["patch_size"] != 256
    ):
        raise ValueError("Confirm the original Cellpose-SAM checkpoint and 256-pixel patches")
    if value["architecture"] not in (*ARCHITECTURES, CPSAM) or value["device"] not in (
        "cpu",
        "cuda",
    ):
        raise ValueError("Choose a supported cell architecture and target")
    for key, low, high in (
        ("seed", 0, 2**31 - 1),
        ("epochs", 1, 1000),
        ("batch_size", 1, 64),
        ("patches_per_field", 1, 512),
        ("diameter_px", 6, 1024),
        ("min_area_px", 1, 1_000_000),
        ("patience", 0, 1000),
        ("working_bytes", 64 * 1024**2, 512 * 1024**3),
    ):
        if type(value[key]) is not int or not low <= value[key] <= high:
            raise ValueError(f"Choose {key} between {low} and {high}")
    for key, allowed in (("patch_size", (64, 128, 256, 512)), ("downsample", (1, 2, 4))):
        if type(value[key]) is not int or value[key] not in allowed:
            raise ValueError(f"Unsupported {key} for this trainer")
    if type(value["augment"]) is not bool:
        raise ValueError("Confirm whether to augment training images")
    rate = value["learning_rate"]
    if type(rate) not in (int, float) or not 1e-7 <= rate <= 0.1 or not math.isfinite(rate):
        raise ValueError("Learning rate must be between 0.0000001 and 0.1")
    if value["diameter_px"] < 6 * value["downsample"]:
        raise ValueError("Choose a finer grid to keep at least six pixels across a cell")
    return dict(value)


def budget(config: dict, height: int, width: int, fields: int) -> dict:
    """Planning estimate. Device availability is advisory, explicit caps are binding."""
    config = settings(config)
    p = height * width
    grid = math.ceil(width / config["downsample"]) * math.ceil(height / config["downsample"])
    batch = config["batch_size"] * config["patch_size"] ** 2
    if config["architecture"] == CPSAM:
        # One verified encoder plus trainable neck and Adam state. Bound
        # attention to one tile. Include staging for CPU to GPU transfer.
        fixed = (2560 if config["device"] == "cuda" else 1280) * 1024**2
        activations = 512 * 1024**2 + batch * 640
    else:
        width0, _ = ARCHITECTURES[config["architecture"]]
        fixed = (32 if width0 == 8 else 256) * 1024**2
        activations = batch * width0 * 160
    workspace = p * 24 + grid * 128 + fixed + activations
    samples = fields * config["patches_per_field"]
    steps = math.ceil(samples / config["batch_size"])
    return {
        "peak_estimate_bytes": workspace,
        "parameters_and_optimizer_bytes": fixed,
        "samples_per_epoch": samples,
        "steps_per_epoch": steps,
        "max_steps": steps * config["epochs"],
        "max_epochs": config["epochs"],
    }


def require_budget(config: dict, rows: list[dict]) -> dict:
    active = [r for r in rows if r["split"] != "test"]
    train_count = sum(r["split"] == "train" for r in active)
    if not train_count:
        raise ValueError("Choose at least one training field")
    largest = max(active, key=lambda r: r["height"] * r["width"])
    estimate = budget(config, largest["height"], largest["width"], train_count)
    if estimate["peak_estimate_bytes"] > config["working_bytes"]:
        raise ValueError("Increase the training allowance or reduce the patch or batch size")
    if estimate["max_steps"] > 10_000_000:
        raise ValueError("Choose a smaller training plan")
    return estimate
