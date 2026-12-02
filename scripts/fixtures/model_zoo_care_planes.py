"""Recreate the CARE comparison from an explicitly supplied, pinned demo model and low-light TIFF.

Usage: python model_zoo_care_planes.py SOURCE_DIRECTORY
Requires the CPU TensorFlow 2.16.2 Python runtime, NumPy and tifffile.
Reads local files only. Writes two display planes in care-display-planes.npz.
"""

import argparse
import hashlib
import os
from pathlib import Path
from tempfile import TemporaryDirectory
from zipfile import ZipFile

import numpy as np
import tifffile

DATA_SHA = "d762af2f7ad924ca577e3926dc59fd09b2b6c19ccb8924c0d1451d210697629f"
MODEL_SHA = "429e400ad7da95c34a1c1d636d29a18094e400f3ab5321bbb07e5a04fd488b41"
MEMBERS = {
    "saved_model.pb": "3148f381bff10407d6869cbfcb6e584037f35cf64edb709d224dc241faf2e999",
    "variables/variables.index": "3294f34339ba5d518104d10cda6ef4072aa0866402c15b0b3af3282096637dcb",
    "variables/variables.data-00000-of-00001": "6490cc17f5536f47cde81a82b48b45ed336440ad0142172f2bbc2e254537de06",
}


def verify(path, expected):
    with path.open("rb") as stream:
        if hashlib.file_digest(stream, "sha256").hexdigest() != expected:
            raise ValueError(f"Unexpected SHA-256 for {path.name}")


def main(directory):
    raw_path = directory / "1042.tif"
    model_path = directory / "model-planaria.zip"
    verify(raw_path, DATA_SHA)
    verify(model_path, MODEL_SHA)
    with tifffile.TiffFile(raw_path) as tif:
        assert tif.series[0].axes == "CYX" and tif.series[0].shape == (38, 1024, 1024)
        # The challenge identifies these stacks as 3D. The original ImageJ tag uses C for Z.
        raw = tif.asarray()[11:27, 480:800, 140:460].astype(np.float32)
    ranks = np.floor(
        np.float32(raw.size - 1) * np.array([3, 99.8], np.float32) / 100 + 0.5
    ).astype(int)
    low, high = np.partition(raw.ravel(), ranks)[ranks]
    normalized = np.maximum(0, (raw - low) * (np.float32(1) / (high - low)))
    os.environ["CUDA_VISIBLE_DEVICES"] = "-1"
    os.environ["TF_ENABLE_ONEDNN_OPTS"] = "0"
    import tensorflow as tf

    if tf.__version__ != "2.16.2":
        raise RuntimeError(f"Expected TensorFlow 2.16.2; got {tf.__version__}")
    config = tf.compat.v1.ConfigProto(
        intra_op_parallelism_threads=2,
        inter_op_parallelism_threads=1,
        device_count={"GPU": 0},
    )
    with TemporaryDirectory() as scratch:
        model_dir = Path(scratch)
        with ZipFile(model_path) as archive:
            for name, checksum in MEMBERS.items():
                dest = model_dir / name
                dest.parent.mkdir(exist_ok=True)
                dest.write_bytes(archive.read(name))
                verify(dest, checksum)
        with tf.Graph().as_default(), tf.compat.v1.Session(config=config) as session:
            graph = tf.compat.v1.saved_model.loader.load(
                session, ["serve"], str(model_dir)
            )
            signature = graph.signature_def["serving_default"]
            assert signature.inputs["input"].name == "input_1:0"
            assert signature.outputs["output"].name == "concatenate_3/concat:0"
            result = session.run(
                signature.outputs["output"].name,
                {signature.inputs["input"].name: normalized[None, ..., None]},
            )
    assert result.shape == (1, 16, 320, 320, 2) and np.isfinite(result).all()
    assert (result[..., 1] > 0).all()
    # Discard 16 XY border pixels to give the retained field additional model context.
    np.savez(
        directory / "care-display-planes.npz",
        measured=normalized[8, 16:-16, 16:-16],
        restored=result[0, 8, 16:-16, 16:-16, 0],
    )
    print(f"Input normalization ranks map {low:g} to 0 and {high:g} to 1.")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source_directory", type=Path)
    main(parser.parse_args().source_directory)
