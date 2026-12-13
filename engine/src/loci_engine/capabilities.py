"""Path-free module inventory for the worker answering the request.

Discovery is deliberately weaker than a runtime self-test. Nothing here imports
an optional backend, opens a study or a checkpoint, or contacts a remote target.
"""

from __future__ import annotations

import importlib.util
from typing import Any

from .models import ENGINE_VERSION

_TORCH = ("torch", "torchvision", "cellpose")
# Probe external packages at their top level only. Dotted lookups can import
# parent packages. The remote client belongs to the already-loaded Loci package.
_REQUIREMENTS = {
    "core": (
        "Viewer, readers and annotations",
        ("numpy", "PIL", "cv2", "tifffile", "imagecodecs", "roifile", "mcp"),
        "unchecked",
    ),
    "cell-analysis": (
        "Classical segmentation",
        ("numpy", "scipy", "skimage"),
        "unchecked",
    ),
    "pathology-large-2d": (
        "Pathology and large images",
        ("tifffile", "imagecodecs", "openslide", "openslide_bin"),
        "unchecked",
    ),
    "scientific-volumes": (
        "Scientific volumes",
        ("h5py", "tifffile", "SimpleITK", "zarr", "numcodecs"),
        "unchecked",
    ),
    "remote-compute": (
        "Remote compute client",
        ("loci_engine.remote_compute", "loci_engine.research_remote"),
        "target-required",
    ),
    "onnx": ("ONNX CPU runtime", ("onnx", "onnxruntime", "yaml"), "model-required"),
    "local-torch": ("Local Torch and Cellpose", _TORCH, "model-required"),
    "livecell": ("LIVECell decoder", ("torch", "bioimage_cpp"), "model-required"),
}


def _module_present(name: str) -> bool | None:
    try:
        spec = importlib.util.find_spec(name)
        if spec is None:
            return False
        # An empty package directory can still yield a namespace spec.
        return True if spec.loader is not None else None
    except (ImportError, AttributeError, OSError, ValueError):
        # Discovery failures may contain local paths. They cannot confirm absence.
        return None


def capability_inventory() -> dict[str, Any]:
    """Report installed module groups separately from execution and authority."""
    modules = dict.fromkeys(name for _, required, _ in _REQUIREMENTS.values() for name in required)
    present = {name: _module_present(name) for name in modules}
    capabilities = []
    for identifier, (name, required, execution) in _REQUIREMENTS.items():
        missing = [module for module in required if not present[module]]
        capabilities.append(
            {
                "id": identifier,
                "name": name,
                "installed": not missing,
                "required_modules": list(required),
                "missing_modules": missing,
                "execution": "unavailable" if missing else execution,
            }
        )

    # LIVECell is a platform-specific extension. A partial Torch stack or
    # unverifiable lookup must never identify a worker as a clean core install.
    variant = "incomplete"
    if all(c["installed"] for c in capabilities if c["id"] not in {"local-torch", "livecell"}):
        if all(present[name] for name in _TORCH):
            variant = "full"
        elif all(present[name] is False for name in _TORCH):
            variant = "core"
    return {
        "schema": "loci.capability-inventory/v1",
        "target": "local",
        "engine_version": ENGINE_VERSION,
        "variant": variant,
        "capabilities": capabilities,
        # Neither the active desktop workspace nor task-specific grants are
        # inputs to this local inspection. Null means no decision was made.
        "workspace_enabled": None,
        "agent_granted": None,
    }
