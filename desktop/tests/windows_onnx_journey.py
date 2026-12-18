"""Installed Windows ONNX CPU inference, independent oracle, and offline readback QA.

Builds a small, deterministic, pinned-by-construction ONNX segmentation package
(3x3 binomial Conv with exact dyadic float32 weights + bias -> ReLU) and a
calibrated two-channel synthetic OME-TIFF microscopy image, then drives Loci's
actual vetted user-model install, preview, durable adoption, review, atomic
export, and offline readback through the installed frozen worker.

No external models, network downloads, credentials, or user data are used.
The numerical oracle is completely independent of ``loci_engine``.
"""

from __future__ import annotations

import argparse
import base64
import csv
import hashlib
import io
import json
import math
import os
import subprocess
import sys
from pathlib import Path
from typing import Any
from xml.etree import ElementTree

import numpy as np
import onnx
import tifffile
from onnx import TensorProto, helper, numpy_helper
from PIL import Image
from scipy import ndimage as ndi

MODEL_ID = "loci-qa-binomial-conv-cpu"
MODEL_VERSION = "1.0.0"
OPSET_VERSION = 18
TILE_YX = (16, 16)
HALO_YX = (4, 4)
CORE_YX = (8, 8)
PIXEL_SCALE_UM = 0.25
IMAGE_SHAPE_YX = (28, 36)
EXPECTED_TILE_COUNT = 20  # ceil(28 / 8) * ceil(36 / 8) == 4 * 5
PROBABILITY_THRESHOLD = 0.5
WORKING_BYTES = 256 * 1024**2
SUBPROCESS_TIMEOUT_SECONDS = 180

# Exact dyadic 3x3 binomial kernel [1,2,1]^T [1,2,1] / 16 and bias -1/16.
# With inputs in exact multiples of 1/16 in [0, 1], every product is an exact
# multiple of 1/256, so Conv + bias + ReLU is exact in IEEE-754 float32 on any
# CPU architecture and SIMD summation order.
CONV_KERNEL = np.array(
    [
        [1.0, 2.0, 1.0],
        [2.0, 4.0, 2.0],
        [1.0, 2.0, 1.0],
    ],
    dtype=np.float32,
).reshape(1, 1, 3, 3) / np.float32(16.0)
CONV_BIAS = np.array([-1.0 / 16.0], dtype=np.float32)

# Probe points (y, x) on the 28x36 plane:
# - interior of Object 1 (label 1)
# - interior of Object 2 (label 2)
# - interior of sub-threshold decoy block (label 0)
# - isolated 1-pixel bright impulse suppressed by the 3x3 Conv (label 0)
PROBE_OBJECT_1_YX = (7, 8)
PROBE_OBJECT_2_YX = (17, 25)
PROBE_DECOY_YX = (20, 6)
PROBE_IMPULSE_YX = (3, 27)

_STRIPPED_PYTHON_ENV_KEYS = frozenset(
    {
        "PYTHONHOME",
        "PYTHONPATH",
        "PYTHONSTARTUP",
        "PYTHONUSERBASE",
        "PYTHONEXECUTABLE",
        "PYTHONWARNINGS",
        "VIRTUAL_ENV",
        "CONDA_PREFIX",
        "CONDA_DEFAULT_ENV",
        "UV_PROJECT_ENVIRONMENT",
        "UV_PYTHON",
    }
)


def require(condition: bool, message: str) -> None:
    if not condition:
        raise RuntimeError(message)


def sha256_bytes(payload: bytes) -> str:
    return hashlib.sha256(payload).hexdigest()


def sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        while chunk := stream.read(1024 * 1024):
            digest.update(chunk)
    return digest.hexdigest()


def canonical_json(value: Any) -> str:
    return json.dumps(value, sort_keys=True, separators=(",", ":"), allow_nan=False)


def array_sha256(array: np.ndarray) -> str:
    contiguous = np.ascontiguousarray(array)
    digest = hashlib.sha256()
    digest.update(
        canonical_json({"shape": list(contiguous.shape), "dtype": str(contiguous.dtype)}).encode()
    )
    digest.update(contiguous.tobytes(order="C"))
    return digest.hexdigest()


def package_sha256(package_dir: Path) -> str:
    entries = sorted(package_dir.iterdir(), key=lambda item: item.name)
    digest = hashlib.sha256()
    for entry in entries:
        require(entry.is_file() and not entry.is_symlink(), f"Unexpected package entry: {entry}")
        digest.update(f"{entry.name}\0{sha256_file(entry)}\n".encode())
    return digest.hexdigest()


def analytic_conv_relu_2d(plane: np.ndarray, *, pad_mode: str) -> np.ndarray:
    """Independent exact 3x3 binomial Conv + bias + ReLU oracle.

    pad_mode='constant' matches ONNX Conv pads=[1,1,1,1] (zero-padding) on a
    single tile; pad_mode='edge' matches halo-cropped tiled inference when the
    tile halo (>= 1) is edge-padded around the whole image.
    """
    source = np.ascontiguousarray(plane, dtype=np.float32)
    require(source.ndim == 2, "Expected 2D plane")
    padded = np.pad(source, ((1, 1), (1, 1)), mode=pad_mode)
    acc = np.zeros_like(source, dtype=np.float64)
    kernel = CONV_KERNEL[0, 0].astype(np.float64)
    h, w = source.shape
    for dy in range(3):
        for dx in range(3):
            acc += kernel[dy, dx] * padded[dy : dy + h, dx : dx + w].astype(np.float64)
    acc += float(CONV_BIAS[0])
    out = np.maximum(acc, 0.0).astype(np.float32)
    require(bool(np.isfinite(out).all()), "Oracle produced non-finite values")
    require(bool(np.all((out >= 0.0) & (out <= 1.0))), "Oracle values escaped [0, 1]")
    return np.ascontiguousarray(out)


def build_synthetic_channels() -> np.ndarray:
    """Create a deterministic 2-channel calibrated float32 image (CYX = 2, 28, 36)."""
    height, width = IMAGE_SHAPE_YX
    signal = np.full((height, width), np.float32(1.0 / 16.0), dtype=np.float32)

    # Object 1: asymmetric L-shape crossing tile boundaries y=8 and x=8.
    signal[5:11, 6:13] = np.float32(14.0 / 16.0)
    signal[5:7, 11:13] = np.float32(1.0 / 16.0)

    # Object 2: larger notched shape crossing tile boundaries y=16 and x=24.
    signal[14:22, 21:28] = np.float32(1.0)
    signal[20:22, 21:24] = np.float32(1.0 / 16.0)

    # Sub-threshold decoy block: stays at 0.3125 < 0.5 after Conv + ReLU.
    signal[18:24, 4:10] = np.float32(6.0 / 16.0)

    # Isolated 1-pixel impulse: 1.0 under Identity, 0.234375 < 0.5 under 3x3 Conv.
    signal[PROBE_IMPULSE_YX] = np.float32(1.0)

    # Channel 1: independent raw marker with asymmetric Y/X linear ramp.
    yy, xx = np.indices((height, width), dtype=np.float32)
    marker = (np.float32(10.0) + np.float32(0.5) * yy + np.float32(0.25) * xx).astype(np.float32)
    return np.ascontiguousarray(np.stack((signal, marker), axis=0), dtype=np.float32)


def write_synthetic_ome_tiff(destination: Path) -> tuple[np.ndarray, str]:
    """Write a calibrated TCZYX float32 OME-TIFF and verify lossless readback."""
    channels = build_synthetic_channels()
    tczyx = channels[None, :, None, :, :]
    destination.parent.mkdir(parents=True, exist_ok=True)
    with destination.open("xb") as output:
        tifffile.imwrite(
            output,
            tczyx,
            ome=True,
            metadata={
                "axes": "TCZYX",
                "UUID": "urn:uuid:7b4f5362-5cb5-4f4c-98fd-6a2444cc91f3",
                "PhysicalSizeX": PIXEL_SCALE_UM,
                "PhysicalSizeY": PIXEL_SCALE_UM,
                "PhysicalSizeXUnit": "µm",
                "PhysicalSizeYUnit": "µm",
                "Channel": {"Name": ["Signal", "Marker"]},
            },
            byteorder="<",
        )
    roundtrip = tifffile.imread(destination)
    require(roundtrip.shape == channels.shape, "OME-TIFF roundtrip shape mismatch")
    require(roundtrip.dtype == np.float32, "OME-TIFF roundtrip dtype mismatch")
    require(np.array_equal(roundtrip, channels), "OME-TIFF roundtrip pixel mismatch")
    return channels, sha256_file(destination)


def build_reference_tensors() -> tuple[np.ndarray, np.ndarray]:
    """Build deterministic (1, 1, 16, 16) float32 reference input and analytic output."""
    tile_y, tile_x = TILE_YX
    ref_in = np.full((tile_y, tile_x), np.float32(1.0 / 16.0), dtype=np.float32)
    ref_in[4:12, 5:11] = np.float32(14.0 / 16.0)
    ref_in[2, 13] = np.float32(1.0)
    ref_in[13, 2] = np.float32(8.0 / 16.0)
    ref_out = analytic_conv_relu_2d(ref_in, pad_mode="constant")
    return (
        np.ascontiguousarray(ref_in.reshape(1, 1, tile_y, tile_x), dtype=np.float32),
        np.ascontiguousarray(ref_out.reshape(1, 1, tile_y, tile_x), dtype=np.float32),
    )


def build_onnx_model_bytes() -> bytes:
    """Construct the small 2-op Conv -> ReLU ONNX graph deterministically."""
    tile_y, tile_x = TILE_YX
    input_info = helper.make_tensor_value_info("raw", TensorProto.FLOAT, [1, 1, tile_y, tile_x])
    output_info = helper.make_tensor_value_info(
        "probability", TensorProto.FLOAT, [1, 1, tile_y, tile_x]
    )
    weight_init = numpy_helper.from_array(CONV_KERNEL, name="binomial_kernel")
    bias_init = numpy_helper.from_array(CONV_BIAS, name="threshold_bias")
    conv_node = helper.make_node(
        "Conv",
        inputs=["raw", "binomial_kernel", "threshold_bias"],
        outputs=["conv_out"],
        kernel_shape=[3, 3],
        strides=[1, 1],
        dilations=[1, 1],
        pads=[1, 1, 1, 1],
    )
    relu_node = helper.make_node("Relu", inputs=["conv_out"], outputs=["probability"])
    graph = helper.make_graph(
        [conv_node, relu_node],
        "loci_qa_binomial_conv_cpu",
        [input_info],
        [output_info],
        initializer=[weight_init, bias_init],
    )
    model = helper.make_model(
        graph,
        producer_name="loci-windows-qa",
        producer_version=MODEL_VERSION,
        opset_imports=[helper.make_opsetid("", OPSET_VERSION)],
    )
    onnx.checker.check_model(model, full_check=True)
    return model.SerializeToString()


def write_onnx_package(
    package_dir: Path, *, tamper_reference_output: bool = False
) -> dict[str, Any]:
    """Write a complete pinned-by-construction Loci ONNX model package."""
    package_dir.mkdir(parents=True, exist_ok=False)
    model_bytes = build_onnx_model_bytes()
    model_path = package_dir / "model.onnx"
    model_path.write_bytes(model_bytes)

    ref_in, ref_out = build_reference_tensors()
    if tamper_reference_output:
        ref_out = np.clip(ref_out + np.float32(0.25), 0.0, 1.0).astype(np.float32)

    ref_in_path = package_dir / "reference-input.npy"
    ref_out_path = package_dir / "reference-output.npy"
    np.save(ref_in_path, ref_in, allow_pickle=False)
    np.save(ref_out_path, ref_out, allow_pickle=False)

    model_sha = sha256_file(model_path)
    ref_in_sha = sha256_file(ref_in_path)
    ref_out_sha = sha256_file(ref_out_path)
    tile_y, tile_x = TILE_YX
    halo_y, halo_x = HALO_YX

    manifest = {
        "schema_version": "loci.model-package/1",
        "id": MODEL_ID,
        "version": MODEL_VERSION,
        "task": "semantic-segmentation",
        "model": {
            "source": "model.onnx",
            "sha256": model_sha,
            "opset_version": OPSET_VERSION,
        },
        "input": {
            "id": "raw",
            "axes": "BCYX",
            "dtype": "float32",
            "shape": [1, 1, tile_y, tile_x],
            "channels": [{"name": "input-0", "source_index": 0}],
            "scale_yx": [PIXEL_SCALE_UM, PIXEL_SCALE_UM],
            "scale_unit": "um",
        },
        "output": {
            "id": "probability",
            "axes": "BCYX",
            "dtype": "float32",
            "shape": [1, 1, tile_y, tile_x],
            "channels": [{"name": "probability-0", "source_index": 0}],
            "scale_yx": [PIXEL_SCALE_UM, PIXEL_SCALE_UM],
            "scale_unit": "um",
            "semantics": "probabilities",
        },
        "preprocessing": [{"id": "ensure_dtype", "kwargs": {"dtype": "float32"}}],
        "tiling": {
            "input_yx": [tile_y, tile_x],
            "halo_yx": [halo_y, halo_x],
            "padding": "edge",
        },
        "postprocessing": [{"id": "ensure_dtype", "kwargs": {"dtype": "float32"}}],
        "labels": {"threshold": PROBABILITY_THRESHOLD, "channel": 0},
        "reference": {
            "input": {"source": "reference-input.npy", "sha256": ref_in_sha},
            "output": {"source": "reference-output.npy", "sha256": ref_out_sha},
            "rtol": 0.0,
            "atol": 0.0,
            "mismatched_elements_per_million": 0,
        },
        "citations": [
            {
                "text": "Loci synthetic 3x3 binomial Conv+ReLU CPU qualification fixture",
                "url": "https://example.test/loci-qa-binomial-conv-cpu",
            }
        ],
        "rights": {
            "license": "CC0-1.0",
            "redistribution": "allowed",
            "commercial_use": "allowed",
            "training_data": "synthetic values only",
        },
        "validation": {
            "status": "unvalidated",
            "summary": "Synthetic engineering qualification fixture; no biological validation.",
        },
    }
    manifest_path = package_dir / "loci-model.json"
    manifest_path.write_text(canonical_json(manifest) + "\n", encoding="utf-8")
    return {
        "model_sha256": model_sha,
        "reference_input_sha256": ref_in_sha,
        "reference_output_sha256": ref_out_sha,
        "metadata_sha256": sha256_file(manifest_path),
        "package_sha256": package_sha256(package_dir),
    }


def compute_independent_oracle(channels: np.ndarray) -> dict[str, Any]:
    """Independently compute probabilities, labels, and raw channel measurements."""
    signal = channels[0]
    marker = channels[1]
    prob_2d = analytic_conv_relu_2d(signal, pad_mode="edge")
    probabilities = np.ascontiguousarray(prob_2d[None, :, :], dtype=np.float32)

    # Confirm the 1-pixel impulse is genuinely suppressed by the 3x3 Conv.
    impulse_prob = float(prob_2d[PROBE_IMPULSE_YX])
    require(
        math.isclose(impulse_prob, 15.0 / 64.0, rel_tol=0.0, abs_tol=1e-7),
        f"Unexpected impulse probability: {impulse_prob}",
    )
    decoy_prob = float(prob_2d[PROBE_DECOY_YX])
    require(
        math.isclose(decoy_prob, 5.0 / 16.0, rel_tol=0.0, abs_tol=1e-7),
        f"Unexpected decoy probability: {decoy_prob}",
    )

    mask = prob_2d > PROBABILITY_THRESHOLD
    structure = ndi.generate_binary_structure(2, 1)
    labels_raw, count = ndi.label(mask, structure=structure)
    labels = np.ascontiguousarray(labels_raw, dtype=np.uint32)
    require(count == 2, f"Expected exactly 2 oracle objects, got {count}")
    require(int(labels[PROBE_OBJECT_1_YX]) == 1, "Probe 1 did not land in label 1")
    require(int(labels[PROBE_OBJECT_2_YX]) == 2, "Probe 2 did not land in label 2")
    require(int(labels[PROBE_DECOY_YX]) == 0, "Decoy block should be background")
    require(int(labels[PROBE_IMPULSE_YX]) == 0, "Suppressed impulse should be background")

    voxel_area = PIXEL_SCALE_UM**2
    expected_rows: list[dict[str, Any]] = []
    for label_id in range(1, count + 1):
        ys, xs = np.nonzero(labels == label_id)
        ch0 = signal[ys, xs].astype(np.float64)
        ch1 = marker[ys, xs].astype(np.float64)
        expected_rows.append(
            {
                "label": label_id,
                "voxel_count": int(len(ys)),
                "index_axes": "YX",
                "measure_unit": "um^2",
                "measure": float(len(ys) * voxel_area),
                "centroid_index": [float(ys.mean()), float(xs.mean())],
                "intensity": {
                    "source_channel_0": {
                        "sum": float(ch0.sum()),
                        "mean": float(ch0.mean()),
                        "min": float(ch0.min()),
                        "max": float(ch0.max()),
                    },
                    "source_channel_1": {
                        "sum": float(ch1.sum()),
                        "mean": float(ch1.mean()),
                        "min": float(ch1.min()),
                        "max": float(ch1.max()),
                    },
                },
            }
        )

    return {
        "probabilities": probabilities,
        "labels": labels,
        "probabilities_sha256": array_sha256(probabilities),
        "probability_channel_0_sha256": array_sha256(prob_2d),
        "labels_sha256": array_sha256(labels),
        "rows": expected_rows,
        "impulse_probability": impulse_prob,
        "decoy_probability": decoy_prob,
    }


def build_isolated_worker_env(
    qa_root: Path,
    *,
    is_frozen: bool,
    base_env: dict[str, str] | None = None,
    platform_name: str | None = None,
) -> dict[str, str]:
    """Create an isolated worker environment with no inherited Python/dev paths."""
    current = os.environ if base_env is None else base_env
    os_name = os.name if platform_name is None else platform_name
    temp_dir = qa_root / "temp dir"
    cache_dir = qa_root / "cache dir"
    model_home = qa_root / "model home"
    for directory in (temp_dir, cache_dir, model_home):
        directory.mkdir(parents=True, exist_ok=True)

    overridden = {
        "TEMP",
        "TMP",
        "TMPDIR",
        "XDG_CACHE_HOME",
        "LOCI_MODEL_HOME",
        "CELLPOSE_LOCAL_MODELS_PATH",
        "ORT_DISABLE_TELEMETRY",
        "PYTHONDONTWRITEBYTECODE",
    }
    if is_frozen and os_name == "nt":
        overridden.add("PATH")
    homes = {}
    if os_name == "nt":
        home = qa_root / "home"
        homes = {
            "HOME": home,
            "USERPROFILE": home,
            "APPDATA": home / "Roaming",
            "LOCALAPPDATA": home / "Local",
        }
        for directory in set(homes.values()):
            directory.mkdir(parents=True, exist_ok=True)
        overridden.update(homes)
    env = {
        key: value
        for key, value in current.items()
        if key.upper() not in _STRIPPED_PYTHON_ENV_KEYS and key.upper() not in overridden
    }
    if not is_frozen:
        for key, value in current.items():
            if key.upper() == "PYTHONPATH":
                env["PYTHONPATH"] = value
                break

    env.update({key: str(value) for key, value in homes.items()})
    env["TEMP"] = str(temp_dir)
    env["TMP"] = str(temp_dir)
    env["TMPDIR"] = str(temp_dir)
    env["XDG_CACHE_HOME"] = str(cache_dir)
    env["LOCI_MODEL_HOME"] = str(model_home)
    env["CELLPOSE_LOCAL_MODELS_PATH"] = str(model_home)
    env["ORT_DISABLE_TELEMETRY"] = "1"
    env["PYTHONDONTWRITEBYTECODE"] = "1"

    if is_frozen and os_name == "nt":
        # Strip developer tools, virtualenvs, and system Python from PATH so the
        # installed frozen worker must resolve ONNX Runtime and native DLLs only
        # from its own installed payload plus standard Windows system folders.
        system_root = next(
            (value for key, value in current.items() if key.upper() == "SYSTEMROOT" and value),
            r"C:\Windows",
        )
        env["PATH"] = ";".join(
            [
                f"{system_root}\\System32",
                system_root,
                f"{system_root}\\System32\\Wbem",
            ]
        )
    return env


class WorkerRunner:
    """Invoke a frozen loci-engine binary or source-mode worker cleanly."""

    def __init__(self, command: list[str], *, cwd: Path, env: dict[str, str]) -> None:
        self.command = list(command)
        self.cwd = cwd
        self.env = dict(env)

    def rpc(
        self,
        method: str,
        params: dict[str, Any],
        *,
        expect_error: str | None = None,
        expect_error_type: str | None = None,
    ) -> dict[str, Any]:
        request_id = f"onnx-qa-{method}"
        payload = json.dumps({"id": request_id, "method": method, "params": params}) + "\n"
        completed = subprocess.run(
            self.command,
            input=payload,
            text=True,
            encoding="utf-8",
            capture_output=True,
            cwd=self.cwd,
            env=self.env,
            timeout=SUBPROCESS_TIMEOUT_SECONDS,
            check=False,
        )
        require(
            completed.returncode == 0,
            f"Worker RPC {method} exited {completed.returncode}: {completed.stderr.strip()}",
        )
        lines = [line for line in completed.stdout.splitlines() if line.strip()]
        require(len(lines) == 1, f"Worker RPC {method} returned {len(lines)} lines, expected 1")
        response = json.loads(lines[0])
        require(response.get("id") == request_id, f"Worker RPC {method} mismatched response id")
        if expect_error is not None or expect_error_type is not None:
            error = response.get("error")
            require(isinstance(error, dict), f"Expected RPC error for {method}, got {response}")
            if expect_error_type is not None:
                require(
                    error.get("type") == expect_error_type,
                    f"Unexpected RPC error type for {method}: {error}",
                )
            if expect_error is not None:
                require(
                    expect_error.lower() in str(error.get("message", "")).lower(),
                    f"RPC error for {method} did not mention {expect_error!r}: {error}",
                )
            return error
        require(
            "error" not in response and isinstance(response.get("result"), dict),
            f"Worker RPC {method} failed: {response.get('error')}",
        )
        return response["result"]

    def cli(
        self,
        *args: str,
        mode: str = "--cli",
        expect_error: str | None = None,
        expect_error_type: str | None = None,
    ) -> dict[str, Any]:
        require(mode in {"--cli", "--loci"}, f"Unsupported CLI mode: {mode}")
        completed = subprocess.run(
            [*self.command, mode, *args],
            text=True,
            encoding="utf-8",
            capture_output=True,
            cwd=self.cwd,
            env=self.env,
            timeout=SUBPROCESS_TIMEOUT_SECONDS,
            check=False,
        )
        if expect_error is not None or expect_error_type is not None:
            require(
                completed.returncode != 0,
                f"Expected nonzero exit for {mode} {args[0]}, got stdout={completed.stdout!r}",
            )
            stderr = completed.stderr.strip()
            parsed_error = _parse_cli_error(stderr)
            require(
                parsed_error is not None,
                f"CLI failure for {mode} {args[0]} emitted non-JSON stderr: {stderr!r}",
            )
            if expect_error_type is not None:
                require(
                    parsed_error.get("type") == expect_error_type,
                    f"Unexpected CLI error type for {args[0]}: {parsed_error}",
                )
            if expect_error is not None:
                require(
                    expect_error.lower() in str(parsed_error.get("message", "")).lower(),
                    f"CLI error for {args[0]} did not mention {expect_error!r}: {parsed_error}",
                )
            return parsed_error
        require(
            completed.returncode == 0,
            f"Worker {mode} {args[0]} exited {completed.returncode}: {completed.stderr.strip()}",
        )
        parsed = json.loads(completed.stdout)
        require(isinstance(parsed, dict), f"Worker {mode} {args[0]} returned non-object JSON")
        return parsed


def _parse_cli_error(stderr: str) -> dict[str, Any] | None:
    for line in reversed(stderr.splitlines()):
        text = line.strip()
        if not text:
            continue
        try:
            payload = json.loads(text)
        except json.JSONDecodeError:
            continue
        if isinstance(payload, dict) and isinstance(payload.get("error"), dict):
            return payload["error"]
    return None


def verify_measurements(
    actual_rows: list[dict[str, Any]], expected_rows: list[dict[str, Any]]
) -> None:
    require(
        len(actual_rows) == len(expected_rows),
        f"Expected {len(expected_rows)} measured objects, got {len(actual_rows)}",
    )
    for actual, expected in zip(actual_rows, expected_rows, strict=True):
        require(actual["label"] == expected["label"], f"Label mismatch: {actual} vs {expected}")
        require(
            actual["voxel_count"] == expected["voxel_count"],
            f"Voxel count mismatch for label {expected['label']}",
        )
        require(actual["index_axes"] == expected["index_axes"], "Unexpected index_axes")
        require(actual["measure_unit"] == expected["measure_unit"], "Unexpected measure_unit")
        require(
            math.isclose(
                float(actual["measure"]), expected["measure"], rel_tol=1e-12, abs_tol=1e-12
            ),
            f"Calibrated area mismatch for label {expected['label']}",
        )
        for axis in (0, 1):
            require(
                math.isclose(
                    float(actual["centroid_index"][axis]),
                    expected["centroid_index"][axis],
                    rel_tol=1e-12,
                    abs_tol=1e-12,
                ),
                f"Centroid axis {axis} mismatch for label {expected['label']}",
            )
        actual_intensity = actual["intensity"]
        require(
            set(actual_intensity) == set(expected["intensity"]),
            f"Measurement channel keys mismatch: {sorted(actual_intensity)}",
        )
        for channel_key, stats in expected["intensity"].items():
            for stat_name, reference_value in stats.items():
                require(
                    math.isclose(
                        float(actual_intensity[channel_key][stat_name]),
                        reference_value,
                        rel_tol=1e-10,
                        abs_tol=1e-10,
                    ),
                    f"Intensity mismatch {channel_key}.{stat_name} for label {expected['label']}",
                )


def verify_export_bundle(
    export_dir: Path,
    *,
    oracle: dict[str, Any],
    source_sha256: str,
    package_info: dict[str, Any],
    expected_result_id: str,
    expected_revision_hash: str,
    expected_preview_sha256: str,
) -> dict[str, Any]:
    """Independently verify every exported array, CSV row, provenance field, and hash."""
    manifest_path = export_dir / "manifest.json"
    require(manifest_path.is_file(), "Export manifest.json is missing")
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    require(manifest.get("result_id") == expected_result_id, "Manifest result_id mismatch")
    require(manifest.get("revision_hash") == expected_revision_hash, "Manifest revision mismatch")

    listed_names: set[str] = set()
    for member in manifest.get("files", []):
        name = member["name"]
        require(
            Path(name).name == name and "/" not in name and "\\" not in name, f"Unsafe name: {name}"
        )
        member_path = export_dir / name
        require(
            member_path.is_file() and not member_path.is_symlink(), f"Missing export file: {name}"
        )
        require(sha256_file(member_path) == member["sha256"], f"Export SHA-256 mismatch: {name}")
        require(member_path.stat().st_size == member["size_bytes"], f"Export size mismatch: {name}")
        listed_names.add(name)

    for required_file in (
        "probabilities.npy",
        "probabilities.ome.tif",
        "labels.npy",
        "labels.ome.tif",
        "image.npy",
        "image.ome.tif",
        "objects.csv",
        "result.json",
    ):
        require(required_file in listed_names, f"Export omitted required file: {required_file}")

    # 1. Raw probabilities (NPY + OME-TIFF)
    exported_probs = np.load(export_dir / "probabilities.npy", allow_pickle=False)
    require(exported_probs.dtype == np.float32, "Exported probabilities.npy dtype mismatch")
    require(
        np.array_equal(exported_probs, oracle["probabilities"]),
        "Exported probabilities.npy disagrees with independent analytic Conv+ReLU oracle",
    )
    tiff_probs = tifffile.imread(export_dir / "probabilities.ome.tif")
    if tiff_probs.ndim == 2 and oracle["probabilities"].shape[0] == 1:
        with tifffile.TiffFile(export_dir / "probabilities.ome.tif") as handle:
            pixels = ElementTree.fromstring(handle.ome_metadata).find("./{*}Image/{*}Pixels")
            require(pixels is not None and pixels.get("SizeC") == "1", "OME SizeC mismatch")
        tiff_probs = tiff_probs[None, ...]
    require(
        tiff_probs.dtype == np.float32 and np.array_equal(tiff_probs, oracle["probabilities"]),
        "Exported probabilities.ome.tif disagrees with independent oracle",
    )

    # 2. Raw labels (NPY + OME-TIFF) and probability image plane
    exported_labels = np.load(export_dir / "labels.npy", allow_pickle=False)
    require(exported_labels.dtype == np.uint32, "Exported labels.npy dtype mismatch")
    require(
        np.array_equal(exported_labels, oracle["labels"]),
        "Exported labels.npy disagrees with independent connected-components oracle",
    )
    tiff_labels = tifffile.imread(export_dir / "labels.ome.tif")
    require(
        tiff_labels.dtype == np.uint32 and np.array_equal(tiff_labels, oracle["labels"]),
        "Exported labels.ome.tif disagrees with independent oracle",
    )
    exported_image = np.load(export_dir / "image.npy", allow_pickle=False)
    require(
        exported_image.dtype == np.float32
        and np.array_equal(exported_image, oracle["probabilities"][0]),
        "Exported image.npy disagrees with independent channel-0 probabilities",
    )

    # 3. Raw measurements CSV
    with (export_dir / "objects.csv").open(encoding="utf-8", newline="") as stream:
        csv_rows = list(csv.DictReader(stream))
    expected_rows = oracle["rows"]
    require(len(csv_rows) == len(expected_rows), f"CSV row count mismatch: {len(csv_rows)}")
    for row, expected in zip(csv_rows, expected_rows, strict=True):
        require(int(row["label"]) == expected["label"], "CSV label mismatch")
        require(int(row["voxel_count"]) == expected["voxel_count"], "CSV voxel_count mismatch")
        require(row["index_axes"] == expected["index_axes"], "CSV index_axes mismatch")
        require(row["measure_unit"] == expected["measure_unit"], "CSV measure_unit mismatch")
        require(
            math.isclose(float(row["measure"]), expected["measure"], rel_tol=1e-12, abs_tol=1e-12),
            "CSV calibrated area mismatch",
        )
        require(
            math.isclose(
                float(row["centroid_index:0"]),
                expected["centroid_index"][0],
                rel_tol=1e-12,
                abs_tol=1e-12,
            )
            and math.isclose(
                float(row["centroid_index:1"]),
                expected["centroid_index"][1],
                rel_tol=1e-12,
                abs_tol=1e-12,
            ),
            "CSV centroid mismatch",
        )
        for channel_key, stats in expected["intensity"].items():
            for stat_name, reference_value in stats.items():
                column = f"intensity:{channel_key}:{stat_name}"
                require(
                    math.isclose(
                        float(row[column]),
                        reference_value,
                        rel_tol=1e-10,
                        abs_tol=1e-10,
                    ),
                    f"CSV mismatch for {column}",
                )

    # 4. Provenance receipt
    record = json.loads((export_dir / "result.json").read_text(encoding="utf-8"))
    require(
        record["result"]["revision_hash"] == expected_revision_hash, "result.json revision mismatch"
    )
    require(record["review"]["disposition"] == "reviewed", "result.json review mismatch")
    require(record["source"]["sha256"] == source_sha256, "result.json source SHA mismatch")
    provenance = record["result"]["provenance"]
    require(
        provenance["model"]["package_sha256"] == package_info["package_sha256"]
        and provenance["model"]["model"]["sha256"] == package_info["model_sha256"],
        "result.json model provenance mismatch",
    )
    require(
        provenance["runtime"]["backend"] == "onnxruntime"
        and provenance["runtime"]["requested_providers"] == ["CPUExecutionProvider"]
        and provenance["runtime"]["session_providers"] == ["CPUExecutionProvider"],
        "result.json ONNX CPU runtime provenance mismatch",
    )
    require(
        provenance["model_preview"]["sha256"] == expected_preview_sha256,
        "result.json model_preview SHA mismatch",
    )
    require(
        provenance["measurement_basis"].startswith("raw-selected"),
        "result.json measurement_basis mismatch",
    )

    return {
        "compared_probability_pixels": int(exported_probs.size),
        "compared_label_pixels": int(exported_labels.size),
        "csv_rows": len(csv_rows),
        "manifest_files": len(listed_names),
        "channel_0_raw_sums": [
            row["intensity"]["source_channel_0"]["sum"] for row in expected_rows
        ],
        "channel_1_raw_sums": [
            row["intensity"]["source_channel_1"]["sum"] for row in expected_rows
        ],
    }


def _verify_png_data_url(data_url: str, expected_size_xy: tuple[int, int]) -> str:
    prefix = "data:image/png;base64,"
    require(data_url.startswith(prefix), "Expected base64 PNG data URL")
    encoded = base64.b64decode(data_url.removeprefix(prefix), validate=True)
    with Image.open(io.BytesIO(encoded)) as image:
        require(image.format == "PNG", f"Unexpected image format: {image.format}")
        require(image.size == expected_size_xy, f"Unexpected PNG size: {image.size}")
    return sha256_bytes(encoded)


def _verify_result_readback(
    runner: WorkerRunner,
    study: Path,
    *,
    result_id: str,
    revision_hash: str,
    source_sha256: str,
    oracle: dict[str, Any],
) -> dict[str, Any]:
    """Read back a saved result in fresh worker processes and verify pixel labels."""
    snapshot = runner.cli("snapshot", "--project", str(study))
    require(len(snapshot["sources"]) == 1, "Snapshot lost registered source")
    require(snapshot["sources"][0]["sha256"] == source_sha256, "Snapshot source SHA mismatch")
    require(len(snapshot["results"]) == 1, "Snapshot lost saved result")
    summary = snapshot["results"][0]
    require(summary["id"] == result_id, "Snapshot result ID mismatch")
    require(summary["revision_hash"] == revision_hash, "Snapshot revision mismatch")
    require(summary["review"]["disposition"] == "reviewed", "Snapshot lost review disposition")

    result_page = runner.cli(
        "execute",
        "--project",
        str(study),
        "result",
        "--request",
        canonical_json({"result_id": result_id}),
    )
    require(
        result_page["result"]["revision_hash"] == revision_hash, "Result readback revision mismatch"
    )
    verify_measurements(result_page["measurements"], oracle["rows"])

    view = runner.cli(
        "execute",
        "--project",
        str(study),
        "result_view",
        "--request",
        canonical_json({"result_id": result_id}),
    )
    require(view["result_id"] == result_id, "result_view ID mismatch")
    require(view["revision_hash"] == revision_hash, "result_view revision mismatch")
    require(view["shape"] == list(IMAGE_SHAPE_YX), "result_view shape mismatch")
    label_png_sha = _verify_png_data_url(
        view["label_image"], (IMAGE_SHAPE_YX[1], IMAGE_SHAPE_YX[0])
    )

    probes = {
        "object_1": (PROBE_OBJECT_1_YX, 1),
        "object_2": (PROBE_OBJECT_2_YX, 2),
        "decoy_block": (PROBE_DECOY_YX, 0),
        "suppressed_impulse": (PROBE_IMPULSE_YX, 0),
    }
    observed_probes: dict[str, int] = {}
    for name, ((y, x), expected_label) in probes.items():
        lookup = runner.cli(
            "execute",
            "--project",
            str(study),
            "result_label_at",
            "--request",
            canonical_json(
                {
                    "result_id": result_id,
                    "revision_hash": revision_hash,
                    "axis": "z",
                    "index": 0,
                    "u": x,
                    "v": y,
                }
            ),
        )
        require(
            lookup["label"] == expected_label,
            f"result_label_at mismatch for {name} at (y={y}, x={x}): {lookup}",
        )
        observed_probes[name] = lookup["label"]

    return {
        "result_id": result_id,
        "revision_hash": revision_hash,
        "label_png_sha256": label_png_sha,
        "probes": observed_probes,
    }


def _resolve_absent_qa_root(qa_root: Path) -> Path:
    require(qa_root.is_absolute(), "QA root must be an absolute path")
    require(
        not qa_root.exists() and not qa_root.is_symlink(),
        f"QA root must be an absent directory: {qa_root}",
    )
    # Resolve existing ancestors (e.g. /var -> /private/var on macOS) so
    # symlink-free checks in setup_models see the canonical local path.
    pending: list[str] = []
    cursor = qa_root
    while not cursor.exists():
        require(not cursor.is_symlink(), f"QA root ancestor is a symlink: {cursor}")
        pending.append(cursor.name)
        parent = cursor.parent
        require(parent != cursor, f"QA root has no existing drive/root: {qa_root}")
        cursor = parent
    resolved = cursor.resolve(strict=True)
    for part in reversed(pending):
        resolved = resolved / part
    require(
        not resolved.exists() and not resolved.is_symlink(),
        f"Resolved QA root already exists: {resolved}",
    )
    return resolved


def run_journey(
    *,
    worker_executable: Path | None,
    source_python: Path | None,
    qa_root: Path,
    receipt_path: Path,
    expected_worker_sha256: str | None = None,
) -> dict[str, Any]:
    require(
        (worker_executable is None) != (source_python is None),
        "Specify exactly one of worker_executable or source_python",
    )
    resolved_qa_root = _resolve_absent_qa_root(qa_root)

    worker_sha_before: str | None = None
    is_frozen = worker_executable is not None
    if worker_executable is not None:
        resolved_worker = worker_executable.resolve(strict=True)
        require(
            resolved_worker.is_file() and not resolved_worker.is_symlink(),
            f"Worker binary must be a plain file: {resolved_worker}",
        )
        require(
            not resolved_qa_root.is_relative_to(resolved_worker.parent),
            "QA root must be outside the installed worker directory",
        )
        worker_sha_before = sha256_file(resolved_worker)
        if expected_worker_sha256 is not None:
            require(
                worker_sha_before == expected_worker_sha256.lower(),
                "Installed worker SHA-256 differs from the verified payload hash",
            )
        command = [str(resolved_worker)]
        cwd = resolved_worker.parent
    else:
        assert source_python is not None
        # Do not resolve symlinks on a virtualenv launcher: CPython locates
        # pyvenv.cfg relative to argv[0] rather than the dereferenced binary.
        python_launcher = source_python.expanduser().absolute()
        require(python_launcher.is_file(), f"Source Python not found: {python_launcher}")
        command = [str(python_launcher), "-B", "-m", "loci_engine.worker"]
        cwd = resolved_qa_root

    resolved_qa_root.mkdir(parents=True, exist_ok=False)

    worker_env = build_isolated_worker_env(resolved_qa_root, is_frozen=is_frozen)
    runner = WorkerRunner(command, cwd=cwd, env=worker_env)

    # Paths with spaces inside the owned QA root exercise Windows quoting and
    # path-handling end to end even when the outer QA root has no spaces.
    package_dir = resolved_qa_root / "model source package"
    tampered_dir = resolved_qa_root / "tampered model package"
    source_path = resolved_qa_root / "input microscopy" / "synthetic conv control.ome.tif"
    library_root = resolved_qa_root / "private model library"
    study_dir = resolved_qa_root / "onnx study.loci-study"
    requests_dir = resolved_qa_root / "request payloads"
    export_parent = resolved_qa_root / "reviewed export parent"
    export_dir = export_parent / "reviewed-export"
    archive_path = resolved_qa_root / "portable archive" / "study offline.loci-study.zip"
    offline_study_dir = resolved_qa_root / "offline reopened.loci-study"
    requests_dir.mkdir(parents=True, exist_ok=False)
    export_parent.mkdir(parents=True, exist_ok=False)
    archive_path.parent.mkdir(parents=True, exist_ok=False)

    stage = "worker health"
    receipt: dict[str, Any] = {
        "schema": "loci.windows-onnx-journey/v1",
        "status": "failed",
        "stage": stage,
        "mode": "frozen-installed" if is_frozen else "source-python",
        "worker_sha256": worker_sha_before,
    }

    try:
        health = runner.rpc("health", {})
        require(health.get("status") == "ready", f"Worker health failed: {health}")
        receipt["engine_version"] = health.get("engine_version")

        stage = "generate fixtures and independent oracle"
        receipt["stage"] = stage
        package_info = write_onnx_package(package_dir)
        write_onnx_package(tampered_dir, tamper_reference_output=True)
        channels, source_sha256 = write_synthetic_ome_tiff(source_path)
        oracle = compute_independent_oracle(channels)
        receipt["package"] = package_info
        receipt["source_sha256"] = source_sha256

        stage = "reject tampered model package"
        receipt["stage"] = stage
        require(
            runner.rpc("setup_model_list", {"library_root": str(library_root)}) == {"models": []},
            "Fresh private model library must be empty",
        )
        tampered_setup_error = runner.rpc(
            "setup_model_import",
            {
                "library_root": str(library_root),
                "path": str(tampered_dir),
                "description": "Tampered reference check",
                "creator": "Loci QA",
                "rights": "CC0-1.0 synthetic fixture only",
            },
            expect_error="reference",
            expect_error_type="_Refusal",
        )
        require(
            runner.rpc("setup_model_list", {"library_root": str(library_root)}) == {"models": []},
            "Tampered package must not enter the private library",
        )
        runner.cli("create", "--project", str(study_dir), "--title", "Installed ONNX CPU QA")
        tampered_cli_error = runner.cli(
            "import-model",
            "--project",
            str(study_dir),
            "--path",
            str(tampered_dir),
            "--working-bytes",
            str(WORKING_BYTES),
            expect_error="reference test failed",
            expect_error_type="ModelPackageError",
        )
        require(
            runner.cli("execute", "--project", str(study_dir), "model_list", "--request", "{}")[
                "models"
            ]
            == [],
            "Tampered CLI import must not create a study model record",
        )

        stage = "vetted user model install"
        receipt["stage"] = stage
        setup_imported = runner.rpc(
            "setup_model_import",
            {
                "library_root": str(library_root),
                "path": str(package_dir),
                "description": "Synthetic 3x3 binomial Conv plus ReLU CPU control",
                "creator": "Loci QA",
                "rights": "CC0-1.0 synthetic fixture only",
            },
        )["model"]
        require(
            setup_imported["status"] == "compatible"
            and setup_imported["package_sha256"] == package_info["package_sha256"]
            and setup_imported["model_sha256"] == package_info["model_sha256"]
            and setup_imported["id"] == MODEL_ID
            and setup_imported["version"] == MODEL_VERSION
            and setup_imported["source_format"] == "loci",
            f"Unexpected setup_model_import receipt: {setup_imported}",
        )
        setup_listed = runner.rpc("setup_model_list", {"library_root": str(library_root)})["models"]
        setup_checked = runner.rpc(
            "setup_model_check",
            {
                "library_root": str(library_root),
                "package_sha256": package_info["package_sha256"],
            },
        )["model"]
        require(
            setup_listed == [setup_imported] and setup_checked == setup_imported,
            "Private library list/check disagreed with setup_model_import",
        )

        library_package = library_root / package_info["package_sha256"] / "package"
        wrong_digest_error = runner.rpc(
            "research_import_model",
            {
                "project": str(study_dir),
                "path": str(library_package),
                "working_bytes": WORKING_BYTES,
                "expected_package_sha256": "0" * 64,
            },
            expect_error="selected registry entry",
            expect_error_type="ValueError",
        )
        adopted_model = runner.rpc(
            "research_import_model",
            {
                "project": str(study_dir),
                "path": str(library_package),
                "working_bytes": WORKING_BYTES,
                "expected_package_sha256": package_info["package_sha256"],
            },
        )
        require(
            str(resolved_qa_root) not in json.dumps(adopted_model),
            "Managed model receipt leaked a local filesystem path",
        )
        qualification = adopted_model["reference_qualification"]
        qual_runtime = qualification["runtime"]
        qual_comparison = qualification["comparison"]
        require(
            qualification["compatible"] is True
            and qual_comparison["mismatched_elements"] == 0
            and qual_comparison["maximum_absolute_error"] == 0.0
            and qual_runtime["backend"] == "onnxruntime"
            and qual_runtime["requested_providers"] == ["CPUExecutionProvider"]
            and qual_runtime["session_providers"] == ["CPUExecutionProvider"]
            and adopted_model["availability"]["state"] == "ready",
            f"Unexpected managed model qualification: {adopted_model}",
        )
        model_id = adopted_model["model_id"]
        listed_models = runner.cli(
            "execute", "--project", str(study_dir), "model_list", "--request", "{}"
        )["models"]
        require(listed_models == [adopted_model], "CLI model_list disagreed with study model")

        stage = "import source and model preview"
        receipt["stage"] = stage
        (source_record,) = runner.cli("import", "--project", str(study_dir), str(source_path))[
            "sources"
        ]
        require(source_record["sha256"] == source_sha256, "Imported source SHA mismatch")
        require(
            source_record["metadata"]["dimensions"]
            == {"x": IMAGE_SHAPE_YX[1], "y": IMAGE_SHAPE_YX[0], "c": 2, "s": 1, "t": 1, "z": 1},
            f"Unexpected imported source dimensions: {source_record['metadata']['dimensions']}",
        )
        source_id = source_record["id"]

        base_preview_request = {
            "model_id": model_id,
            "source_id": source_id,
            "selection": {
                "x": 0,
                "y": 0,
                "width": IMAGE_SHAPE_YX[1],
                "height": IMAGE_SHAPE_YX[0],
                "t": 0,
                "z": 0,
                "level": 0,
            },
            "channel_mapping": [
                {
                    "model_input_index": 0,
                    "model_channel": "input-0",
                    "source_channel": 0,
                }
            ],
            "scale": {"mode": "source"},
            "postprocessing": {
                "probability_channel": 0,
                "threshold": PROBABILITY_THRESHOLD,
                "method": "components",
                "min_size": 0,
                "exclude_border": False,
            },
            "measurement_channels": [0, 1],
            "display": {
                "source_channel": 0,
                "low": 0.0,
                "high": 1.0,
                "gamma": 1.0,
                "color": "#ffffff",
            },
            "working_bytes": WORKING_BYTES,
        }

        bad_scale_file = requests_dir / "bad scale request.json"
        bad_scale_file.write_text(
            canonical_json(
                {
                    **base_preview_request,
                    "scale": {
                        "mode": "override",
                        "scale_yx": [1.0, 1.0],
                        "scale_unit": "um",
                        "declaration": "Intentional mismatch check",
                    },
                }
            ),
            encoding="utf-8",
        )
        scale_mismatch_error = runner.cli(
            "execute",
            "--project",
            str(study_dir),
            "model_preview",
            "--request",
            f"@{bad_scale_file}",
            expect_error="implicit resampling",
            expect_error_type="ValueError",
        )

        preview_file = requests_dir / "preview request.json"
        preview_file.write_text(canonical_json(base_preview_request), encoding="utf-8")
        preview_response = runner.cli(
            "execute",
            "--project",
            str(study_dir),
            "model_preview",
            "--request",
            f"@{preview_file}",
        )
        require(preview_response["adopted"] is False, "Preview must not adopt a result")
        preview = preview_response["preview"]
        require(
            preview["runtime"]["backend"] == "onnxruntime"
            and preview["runtime"]["requested_providers"] == ["CPUExecutionProvider"]
            and preview["runtime"]["session_providers"] == ["CPUExecutionProvider"],
            f"Preview did not run on bounded CPUExecutionProvider: {preview['runtime']}",
        )
        require(
            preview["tiling"]["core_yx"] == list(CORE_YX)
            and preview["preprocessing"][0]["tile_count"] == EXPECTED_TILE_COUNT,
            f"Unexpected tiled execution metadata: {preview['tiling']}, {preview['preprocessing']}",
        )
        require(
            preview["output"]["probabilities_sha256"] == oracle["probabilities_sha256"]
            and preview["output"]["probability_channels"][0]["sha256"]
            == oracle["probability_channel_0_sha256"]
            and preview["output"]["labels_sha256"] == oracle["labels_sha256"]
            and preview["output"]["object_count"] == len(oracle["rows"]),
            "Preview outputs disagreed with independent analytic Conv+ReLU oracle",
        )
        overlay_sha = _verify_png_data_url(
            preview_response["overlay_png"], (IMAGE_SHAPE_YX[1], IMAGE_SHAPE_YX[0])
        )
        require(
            preview["source"]["display"]["png_sha256"] == overlay_sha,
            "Preview overlay PNG digest mismatch",
        )
        verify_measurements(preview_response["measurements"], oracle["rows"])

        stage = "durable model adoption"
        receipt["stage"] = stage
        bad_run_file = requests_dir / "bad run request.json"
        bad_run_file.write_text(
            canonical_json({"preview_id": preview["id"], "preview_sha256": "0" * 64}),
            encoding="utf-8",
        )
        wrong_preview_error = runner.cli(
            "submit",
            "--project",
            str(study_dir),
            "--operation",
            "model_run",
            "--request",
            f"@{bad_run_file}",
            "--request-key",
            "onnx-qa-bad-preview",
            "--run",
            expect_error="exact stored model preview",
            expect_error_type="ValueError",
        )
        require(
            runner.cli("snapshot", "--project", str(study_dir))["results"] == [],
            "Rejected model_run must not publish a result",
        )

        run_file = requests_dir / "adopt run request.json"
        run_file.write_text(
            canonical_json(
                {
                    "preview_id": preview["id"],
                    "preview_sha256": preview["preview_sha256"],
                }
            ),
            encoding="utf-8",
        )
        adopted = runner.cli(
            "submit",
            "--project",
            str(study_dir),
            "--operation",
            "model_run",
            "--request",
            f"@{run_file}",
            "--request-key",
            "onnx-qa-cpu-adopt",
            "--run",
        )
        result = adopted["result"]
        require(
            adopted["adopted"] is True
            and adopted["job"]["state"] == "succeeded"
            and adopted["job"]["result_ids"] == [result["id"]]
            and result["source_id"] == source_id
            and result["source_sha256"] == source_sha256
            and result["preview_id"] == preview["id"]
            and result["preview_sha256"] == preview["preview_sha256"]
            and result["object_count"] == len(oracle["rows"]),
            f"Unexpected adopted model_run receipt: {adopted}",
        )
        verify_measurements(adopted["measurements"], oracle["rows"])
        result_id = result["id"]
        revision_hash = result["revision_hash"]

        stage = "review, atomic export, and independent pixel/measurement readback"
        receipt["stage"] = stage
        unreviewed_export_error = runner.cli(
            "export",
            "--project",
            str(study_dir),
            "--result",
            result_id,
            "--revision",
            revision_hash,
            "--destination",
            str(export_dir),
            expect_error="review",
            expect_error_type="ValueError",
        )
        require(not export_dir.exists(), "Unreviewed export must not create destination directory")

        reviewed = runner.cli(
            "review",
            "--project",
            str(study_dir),
            "--result",
            result_id,
            "--revision",
            revision_hash,
            "--disposition",
            "reviewed",
        )
        require(reviewed["disposition"] == "reviewed", f"Unexpected review response: {reviewed}")

        export_receipt = runner.cli(
            "export",
            "--project",
            str(study_dir),
            "--result",
            result_id,
            "--revision",
            revision_hash,
            "--destination",
            str(export_dir),
        )
        require(
            export_receipt["revision_hash"] == revision_hash
            and export_receipt["export_name"] == export_dir.name,
            f"Export receipt mismatch: {export_receipt}",
        )
        export_verification = verify_export_bundle(
            export_dir,
            oracle=oracle,
            source_sha256=source_sha256,
            package_info=package_info,
            expected_result_id=result_id,
            expected_revision_hash=revision_hash,
            expected_preview_sha256=preview["preview_sha256"],
        )

        stage = "cold study readback"
        receipt["stage"] = stage
        cold_readback = _verify_result_readback(
            runner,
            study_dir,
            result_id=result_id,
            revision_hash=revision_hash,
            source_sha256=source_sha256,
            oracle=oracle,
        )

        stage = "weightless portable offline readback"
        receipt["stage"] = stage
        exported_archive = runner.cli(
            "export-study",
            "--project",
            str(study_dir),
            "--destination",
            str(archive_path),
            "--json",
            mode="--loci",
        )
        require(archive_path.is_file(), "Portable study archive was not created")
        require(
            sha256_file(archive_path) == exported_archive["archive_sha256"],
            "Portable study archive SHA mismatch",
        )
        imported_offline = runner.cli(
            "import-study",
            "--archive",
            str(archive_path),
            "--destination",
            str(offline_study_dir),
            "--json",
            mode="--loci",
        )
        require(
            imported_offline.get("counts", {}).get("results") == 1
            and imported_offline.get("counts", {}).get("sources") == 1,
            f"Offline study summary lost saved result/source: {imported_offline}",
        )
        require(
            not (offline_study_dir / "models").exists(),
            "Weightless portable reopen must not carry model binaries",
        )
        offline_models = runner.cli(
            "execute", "--project", str(offline_study_dir), "model_list", "--request", "{}"
        )["models"]
        require(
            len(offline_models) == 1
            and offline_models[0]["model_id"] == model_id
            and offline_models[0]["availability"]["state"] == "reimport-required",
            f"Expected reimport-required model on offline study: {offline_models}",
        )
        weightless_preview_error = runner.cli(
            "execute",
            "--project",
            str(offline_study_dir),
            "model_preview",
            "--request",
            f"@{preview_file}",
            expect_error="re-import the exact declared package",
            expect_error_type="ValueError",
        )
        offline_readback = _verify_result_readback(
            runner,
            offline_study_dir,
            result_id=result_id,
            revision_hash=revision_hash,
            source_sha256=source_sha256,
            oracle=oracle,
        )

        stage = "final immutability checks"
        receipt["stage"] = stage
        require(
            sha256_file(source_path) == source_sha256,
            "Source microscopy OME-TIFF bytes changed during ONNX journey",
        )
        if worker_executable is not None:
            worker_sha_after = sha256_file(worker_executable.resolve(strict=True))
            require(
                worker_sha_after == worker_sha_before,
                "Installed worker binary changed during ONNX journey",
            )

        receipt.update(
            {
                "status": "passed",
                "stage": "complete",
                "runtime": {
                    "backend": qual_runtime["backend"],
                    "onnx_version": qual_runtime["onnx_version"],
                    "onnxruntime_version": qual_runtime["onnxruntime_version"],
                    "requested_providers": qual_runtime["requested_providers"],
                    "session_providers": qual_runtime["session_providers"],
                    "tile_count": EXPECTED_TILE_COUNT,
                },
                "oracle": {
                    "image_shape_yx": list(IMAGE_SHAPE_YX),
                    "object_count": len(oracle["rows"]),
                    "voxel_counts": [row["voxel_count"] for row in oracle["rows"]],
                    "impulse_probability": oracle["impulse_probability"],
                    "decoy_probability": oracle["decoy_probability"],
                    "probabilities_sha256": oracle["probabilities_sha256"],
                    "labels_sha256": oracle["labels_sha256"],
                },
                "export_verification": export_verification,
                "cold_readback": cold_readback,
                "offline_readback": {
                    **offline_readback,
                    "archive_sha256": exported_archive["archive_sha256"],
                    "model_availability_state": offline_models[0]["availability"]["state"],
                },
                "negative_checks": {
                    "tampered_setup_import": tampered_setup_error["type"],
                    "tampered_cli_import": tampered_cli_error["type"],
                    "wrong_expected_package_sha256": wrong_digest_error["type"],
                    "scale_mismatch": scale_mismatch_error["type"],
                    "wrong_preview_sha256": wrong_preview_error["type"],
                    "unreviewed_export": unreviewed_export_error["type"],
                    "weightless_model_preview": weightless_preview_error["type"],
                },
            }
        )
        return receipt
    except Exception as exc:
        receipt["status"] = "failed"
        receipt["error"] = {"type": type(exc).__name__, "message": str(exc)}
        raise
    finally:
        receipt_path.parent.mkdir(parents=True, exist_ok=True)
        receipt_path.write_text(
            json.dumps(receipt, indent=2, sort_keys=True) + "\n", encoding="utf-8"
        )


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    target = parser.add_mutually_exclusive_group(required=True)
    target.add_argument(
        "--worker",
        type=Path,
        help="Path to the installed frozen loci-engine binary (loci-engine.exe on Windows).",
    )
    target.add_argument(
        "--source-python",
        type=Path,
        help="Path to the project venv Python interpreter for local source-mode verification.",
    )
    parser.add_argument(
        "--qa-root",
        type=Path,
        required=True,
        help="Absent absolute directory under the owned qualification root.",
    )
    parser.add_argument(
        "--receipt",
        type=Path,
        required=True,
        help="Path to write the machine-readable JSON journey receipt.",
    )
    parser.add_argument(
        "--expected-worker-sha256",
        type=str,
        default=None,
        help="Optional lowercase SHA-256 of the installed worker binary to enforce.",
    )
    args = parser.parse_args(argv)
    receipt = run_journey(
        worker_executable=args.worker,
        source_python=args.source_python,
        qa_root=args.qa_root,
        receipt_path=args.receipt,
        expected_worker_sha256=args.expected_worker_sha256,
    )
    print(json.dumps(receipt, indent=2, sort_keys=True))
    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except Exception as exc:
        print(f"Windows installed ONNX journey failed: {exc}", file=sys.stderr)
        raise SystemExit(1) from exc
