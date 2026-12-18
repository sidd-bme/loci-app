"""Build the two fixed Windows CUDA entry points from this engine's own sources."""

import io
import sys
import zipfile
from pathlib import Path

# Deliberately exclude RPC, study, SSH, installer and UI code. The Windows
# bundle embeds these sources in its PYZ. Never load a script from the model
# store, the study or the working directory.
MODULES = (
    "__init__",
    "cellpose_backend",
    "compute_resources",
    "cuda_worker",
    "large_components",
    "models",
    "profiles",
    "quantitative",
    "segment",
    "training_checkpoint",
    "training_config",
    "training_cpsam_data",
    "training_cpsam_torch",
    "training_driver",
    "training_files",
    "training_fit",
    "training_graph",
    "training_network",
    "training_pixels",
    "training_tensors",
    "volume_components",
    "windows_files",
    "windows_paths",
)


def sources():
    if getattr(sys, "frozen", False):
        from _loci_cuda_payload import PROGRAM

        return PROGRAM

    data = io.BytesIO()
    with zipfile.ZipFile(data, "w") as bundle:
        for name in MODULES:
            source = Path(__file__).with_name(name + ".py").read_text(encoding="utf-8")
            entry = zipfile.ZipInfo(f"loci_engine/{name}.py")
            bundle.writestr(entry, source.encode(), compress_type=zipfile.ZIP_DEFLATED)
    return data.getvalue()


if __name__ == "__main__":
    destination = Path(sys.argv[1])
    destination.mkdir(parents=True, exist_ok=True)
    (destination / "_loci_cuda_payload.py").write_text(f"PROGRAM = {sources()!r}\n", "ascii")
