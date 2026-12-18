"""Bounded CPU inference for the released OrganoidTracker nuclear position model.

The model file is pinned byte-for-byte. Only numeric HDF5 arrays are read from
its Keras container. The inference graph is defined here and uses PyTorch
without loading Keras objects, the training optimizer, or upstream Python.
"""

from __future__ import annotations

import hashlib
import io
import math
import os
import platform
import secrets
import stat
import threading
from contextlib import contextmanager, suppress
from dataclasses import dataclass
from importlib import metadata
from itertools import product
from pathlib import Path
from zipfile import ZipFile

import numpy as np

from . import cpu_torch
from . import organoid_positions_spec as spec
from .cellpose_backend import _default_model_home

CHECKPOINT_FILENAME = "model.keras"
_MODEL_FOLDER = "organoid-positions-18479952"
_RUNTIME_GATE = threading.Lock()
_RUNTIME_PACKAGES = {
    "torch": "torch_version",
    "h5py": "h5py_version",
    "numpy": "numpy_version",
    "scipy": "scipy_version",
    "scikit-image": "scikit_image_version",
}
_DTYPES = (np.dtype("u1"), np.dtype("<u2"), np.dtype("<f4"))


@dataclass(frozen=True, slots=True)
class OrganoidPositionsInference:
    """Native integer ZYX positions and the identity of their completed inference."""

    points_zyx: np.ndarray
    runtime: dict


def managed_model_path() -> Path:
    return _default_model_home() / _MODEL_FOLDER / CHECKPOINT_FILENAME


@contextmanager
def _model_directory(*, create=False):
    root = managed_model_path().parent
    if os.name == "nt":
        from .windows_files import managed_directory

        with managed_directory(root, create=create) as folder:
            yield folder.fd
        return
    if create:
        root.mkdir(mode=0o700, parents=True, exist_ok=True)
    fd = os.open(root, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        yield fd
    finally:
        os.close(fd)


def _check_cancel(cancel_check):
    if cancel_check is not None and cancel_check():
        raise InterruptedError("OrganoidTracker position detection cancelled.")


def _read_verified(stream, size, sha256, *, collect, cancel_check):
    digest = hashlib.sha256()
    data = bytearray() if collect else None
    remaining = size
    while remaining:
        _check_cancel(cancel_check)
        chunk = stream.read(min(remaining, 1024 * 1024))
        if not chunk:
            break
        digest.update(chunk)
        remaining -= len(chunk)
        if data is not None:
            data.extend(chunk)
    if remaining or stream.read(1) or digest.hexdigest() != sha256:
        raise ValueError("The OrganoidTracker file differs from the pinned author release.")
    return bytes(data) if data is not None else None


def _verified_checkpoint_file(
    path, *, archive_allowed=False, directory=None, cancel_check=None, collect=True
):
    _check_cancel(cancel_check)
    if os.name == "nt":
        from .windows_files import open_path, open_regular

        try:
            fd = open_path(path) if directory is None else open_regular(directory, path)
        except ValueError:
            # Map rejected links to the same public open failure as O_NOFOLLOW.
            raise OSError("A plain unlinked checkpoint is required") from None
    else:
        flags = os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK
        fd = os.open(path, flags, dir_fd=directory)
    with os.fdopen(fd, "rb") as stream:
        before = os.fstat(fd)
        archive = archive_allowed and before.st_size == spec.ARCHIVE_SIZE
        expected_size = spec.ARCHIVE_SIZE if archive else spec.CHECKPOINT_SIZE
        expected_sha = spec.ARCHIVE_SHA256 if archive else spec.CHECKPOINT_SHA256
        if not stat.S_ISREG(before.st_mode) or before.st_size != expected_size:
            raise ValueError(
                "Choose the exact OrganoidTracker v3 positions checkpoint or source ZIP."
            )
        checkpoint = _read_verified(
            stream,
            expected_size,
            expected_sha,
            collect=collect and not archive,
            cancel_check=cancel_check,
        )
        if archive:
            stream.seek(0)
            with ZipFile(stream) as bundle:
                member = bundle.getinfo(spec.CHECKPOINT_MEMBER)
                if member.file_size != spec.CHECKPOINT_SIZE:
                    raise ValueError("Unexpected OrganoidTracker checkpoint size inside the ZIP.")
                with bundle.open(member) as content:
                    checkpoint = _read_verified(
                        content,
                        spec.CHECKPOINT_SIZE,
                        spec.CHECKPOINT_SHA256,
                        collect=collect,
                        cancel_check=cancel_check,
                    )
        after = os.fstat(fd)
        if (before.st_size, before.st_mtime_ns, before.st_ctime_ns) != (
            after.st_size,
            after.st_mtime_ns,
            after.st_ctime_ns,
        ):
            raise ValueError("The OrganoidTracker file changed while it was being read.")
    _check_cancel(cancel_check)
    return checkpoint


def verified_model_bytes(cancel_check=None):
    """Read the verified local model with no reliance on cached path identity."""
    try:
        with _model_directory() as folder_fd:
            return _verified_checkpoint_file(
                CHECKPOINT_FILENAME, directory=folder_fd, cancel_check=cancel_check
            )
    except InterruptedError:
        raise
    except OSError:
        raise ValueError(
            "Install the pinned OrganoidTracker v3 positions checkpoint first."
        ) from None


def _runtime_versions():
    versions = dict.fromkeys(_RUNTIME_PACKAGES)
    for package in versions:
        with suppress(metadata.PackageNotFoundError):
            versions[package] = metadata.version(package)
    return versions


def _supported_platform():
    return os.name == "nt" or (
        os.name == "posix"
        and {os.open, os.rename, os.unlink} <= os.supports_dir_fd
        and all(hasattr(os, name) for name in ("O_DIRECTORY", "O_NOFOLLOW", "O_NONBLOCK"))
    )


def _required_versions():
    return {package: spec.CPU_RUNTIME[key] for package, key in _RUNTIME_PACKAGES.items()}


def model_status():
    """Describe model-file and CPU environment availability without importing Torch."""
    installed = _runtime_versions()
    supported = _supported_platform()
    required = _required_versions()
    runtime_ready = supported and installed == required
    path = managed_model_path()
    try:
        path.lstat()
    except FileNotFoundError:
        present = False
    except OSError:
        present = True
    else:
        present = True
    verified = False
    if supported and present:
        with suppress(ValueError, OSError), _model_directory() as directory:
            _verified_checkpoint_file(CHECKPOINT_FILENAME, directory=directory, collect=False)
            verified = True
    if not supported:
        code = "runtime_unavailable"
        summary = "OrganoidTracker positions require a supported local CPU environment."
    elif not verified:
        code = "model_invalid" if present else "model_missing"
        summary = "Install the verified OrganoidTracker v3 positions checkpoint."
    elif not runtime_ready:
        code = "runtime_unavailable"
        summary = (
            "OrganoidTracker position inference requires the pinned local PyTorch CPU environment."
        )
    else:
        code = "ready"
        summary = (
            "The pinned OrganoidTracker v3 positions checkpoint and CPU environment are available."
        )
    return {
        "ready": verified and runtime_ready,
        "code": code,
        "summary": summary,
        "model": {
            "artifact_id": spec.MODEL_ID,
            "expected_sha256": spec.CHECKPOINT_SHA256,
            "expected_size_bytes": spec.CHECKPOINT_SIZE,
            "present": present,
            "verified": verified,
        },
        "runtime": {
            "ready": runtime_ready,
            "required_version": required["torch"],
            "installed_version": installed["torch"],
        },
    }


def install_organoid_positions_model(path, cancel_check=None):
    """Atomically publish only the pinned position model from a selected local file."""
    if not _supported_platform():
        raise ValueError("OrganoidTracker positions require a supported local CPU environment.")
    source = Path(path)
    if not source.is_absolute():
        raise ValueError("Choose a local OrganoidTracker v3 checkpoint or source ZIP.")
    try:
        data = _verified_checkpoint_file(source, archive_allowed=True, cancel_check=cancel_check)
        with _model_directory(create=True) as directory:
            if os.name == "nt":
                from .windows_files import staged_file

                with (
                    staged_file(
                        directory,
                        CHECKPOINT_FILENAME,
                        replace=True,
                        expected=(spec.CHECKPOINT_SIZE, spec.CHECKPOINT_SHA256),
                        check=lambda: _check_cancel(cancel_check),
                    ) as fd,
                    os.fdopen(fd, "wb", closefd=False) as stream,
                ):
                    stream.write(data)
                return model_status()
            staging = f".install-{secrets.token_hex(16)}"
            flags = os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW
            fd = os.open(staging, flags, 0o600, dir_fd=directory)
            try:
                with os.fdopen(fd, "wb") as stream:
                    stream.write(data)
                    stream.flush()
                    os.fsync(stream.fileno())
                _check_cancel(cancel_check)
                os.replace(staging, CHECKPOINT_FILENAME, src_dir_fd=directory, dst_dir_fd=directory)
                os.fsync(directory)
            finally:
                with suppress(FileNotFoundError):
                    os.unlink(staging, dir_fd=directory)
    except InterruptedError:
        raise
    except OSError:
        raise ValueError("Could not install the selected OrganoidTracker v3 model file.") from None
    return model_status()


def preflight(shape_zyx, dtype, voxel_size_zyx_um):
    """Check the supported single-channel source grid before reading detector values."""
    if (
        not isinstance(shape_zyx, (tuple, list))
        or len(shape_zyx) != 3
        or any(
            type(n) is not int or not minimum <= n <= maximum
            for n, minimum, maximum in zip(shape_zyx, (2, 1, 1), spec.MAX_SHAPE_ZYX, strict=True)
        )
        or np.dtype(dtype).newbyteorder("<") not in _DTYPES
    ):
        raise ValueError(
            "OrganoidTracker requires a scalar uint8, uint16 or float32 volume, "
            "2–64 Z and up to 512 Y and X."
        )
    if (
        not isinstance(voxel_size_zyx_um, (tuple, list))
        or len(voxel_size_zyx_um) != 3
        or any(
            type(value) not in (int, float)
            or not math.isclose(value, reference, rel_tol=0.0, abs_tol=1e-6)
            for value, reference in zip(voxel_size_zyx_um, spec.MODEL_SPACING_ZYX_UM, strict=True)
        )
    ):
        raise ValueError(
            "OrganoidTracker requires the calibrated native 2 × 0.32 × 0.32 µm ZYX grid."
        )
    return tuple(float(value) for value in voxel_size_zyx_um)


def _intensity_window(frames):
    low = min(float(np.quantile(frame, spec.INTENSITY_QUANTILES[0])) for frame in frames)
    high = max(float(np.max(frame)) for frame in frames)
    if not 0 < high - low <= float(np.finfo(np.float32).max):
        raise ValueError("OrganoidTracker requires a nonconstant input intensity window.")
    return low, high


def _normalized_patch(frames, corner, window, shape):
    patch = np.zeros((len(spec.TIME_OFFSETS), *shape), dtype=np.float32)
    ranges = [
        (max(0, start), min(limit, start + length), start)
        for start, length, limit in zip(corner, shape, frames.shape[1:], strict=True)
    ]
    src = tuple(slice(lo, hi) for lo, hi, _ in ranges)
    dest = tuple(slice(lo - start, hi - start) for lo, hi, start in ranges)
    patch[(slice(None), *dest)] = frames[(slice(None), *src)]
    low, high = window
    # Keep the official divide-then-offset order, including out-of-bounds zeros.
    patch /= high - low
    patch -= low / (high - low)
    np.clip(patch, 0, 1, out=patch)
    return patch


def _peak_grid(scores):
    divisor = spec.MID_LAYERS + 1
    depth = (scores.shape[0] - 1) * divisor + 1
    interpolated = np.empty((depth, *scores.shape[1:]), dtype=scores.dtype)
    for index in range(scores.shape[0] - 1):
        lower, upper = scores[index : index + 2].astype(np.float64)
        for step in range(divisor):
            fraction = step / divisor
            interpolated[index * divisor + step] = (1.0 - fraction) * lower + fraction * upper
    interpolated[-1] = scores[-1]
    return interpolated


def _tile_positions(scores, corner, source_shape, accepted_border):
    from skimage.feature import peak_local_max

    peaks = peak_local_max(
        _peak_grid(scores),
        min_distance=spec.PEAK_MIN_DISTANCE,
        threshold_abs=spec.PEAK_THRESHOLD,
        exclude_border=False,
    )
    divisor_scale = np.array((spec.MID_LAYERS + 1, 1, 1))
    lower = np.array(spec.PATCH_BUFFER_ZYX) * divisor_scale
    upper = np.array(scores.shape) * divisor_scale - lower
    peaks = peaks[np.all((lower <= peaks) & (peaks < upper), axis=1)]
    for peak in peaks:
        native_scaled = peak + np.array(corner) * divisor_scale
        if np.any(np.minimum(peak - lower, upper - peak - 1) < spec.PEAK_MIN_DISTANCE):
            z, y, x = (int(v) for v in native_scaled)
            if any(
                (z - bz) ** 2 + (y - by) ** 2 + (x - bx) ** 2 < 2 * spec.PEAK_MIN_DISTANCE**2
                for bz, by, bx in accepted_border
            ):
                continue
            accepted_border.append((z, y, x))
        native = native_scaled // divisor_scale
        if np.all((native >= 0) & (native < source_shape)):
            yield tuple(int(v) for v in native)


_CHANNELS = (16, 64, 128, 256, 256)
_SPATIAL_POOL = (1, 2, 2)
_NORMAL_POOL = (2, 2, 2)
_POINT_KERNEL = (3, 3, 3)
_CONV_WORKSPACE_BYTES = 128 * 1024**2
# Float32 constants in the exact published final smoothing operator.
_SMOOTHING_XY = (
    (0.0706481784582138, 0.08822890371084213, 0.0706481784582138, 0.03627198934555054),
    (0.08822890371084213, 0.11018457263708115, 0.08822890371084213, 0.04529823362827301),
    (0.0706481784582138, 0.08822890371084213, 0.0706481784582138, 0.03627198934555054),
    (0.03627198934555054, 0.04529823362827301, 0.03627198934555054, 0.018622662872076035),
)


def _load_tensors(checkpoint, torch):
    import h5py

    with ZipFile(io.BytesIO(checkpoint)) as bundle:
        member = bundle.getinfo(spec.WEIGHTS_MEMBER)
        if member.file_size != spec.WEIGHTS_SIZE:
            raise ValueError("The OrganoidTracker checkpoint has an invalid numeric tensor store.")
        weights = bundle.read(member)
    with h5py.File(io.BytesIO(weights), "r") as store:
        layers = store["layers"]

        def tensors(name, shapes):
            group = layers[name]["vars"]
            if set(group) != {str(i) for i in range(len(shapes))}:
                raise ValueError(
                    "Unexpected layer tensor names in the verified OrganoidTracker model."
                )
            result = []
            for index, shape in enumerate(shapes):
                tensor = group[str(index)]
                if tensor.shape != shape or tensor.dtype != np.dtype("<f4"):
                    raise ValueError(
                        "Unexpected layer tensor dimensions or dtype in OrganoidTracker."
                    )
                values = tensor[()]
                if not np.isfinite(values).all():
                    raise ValueError("A layer tensor in OrganoidTracker has non-finite values.")
                result.append(torch.from_numpy(values))
            return tuple(result)

        def convolution(name, index, kernel, trailing, bias):
            key = name + (f"_{index}" if index else "")
            weights, bias = tensors(key, ((*kernel, *trailing), (bias,)))
            # Both Keras layouts put the two feature axes after their ZYX kernel.
            return weights.permute(4, 3, 0, 1, 2).contiguous(), bias

        sizes = []
        previous = len(spec.TIME_OFFSETS)
        for index, channels in enumerate(_CHANNELS):
            kernel = (1, 3, 3) if index == 0 else _POINT_KERNEL
            sizes.extend(((kernel, previous, channels), (kernel, channels, channels)))
            previous = channels
        up_channels = (*reversed(_CHANNELS), _CHANNELS[0])
        up_layers = []
        for index, channels in enumerate(up_channels):
            up_layers.append(
                convolution(
                    "conv3d_transpose", index, _POINT_KERNEL, (channels, previous), channels
                )
            )
            input_channels = channels * 2 if index < len(_CHANNELS) else channels
            sizes.extend(
                ((_POINT_KERNEL, input_channels, channels), (_POINT_KERNEL, channels, channels))
            )
            previous = channels
        sizes.append((_POINT_KERNEL, previous, 1))
        conv_layers = [
            convolution("conv3d", index, kernel, (channels_in, channels_out), channels_out)
            for index, (kernel, channels_in, channels_out) in enumerate(sizes)
        ]
        batch_norm = tensors("batch_normalization", ((previous,),) * 4)
    return conv_layers, up_layers, batch_norm


def _conv_same(functional, image, layer, cancel_check, *, relu=True):
    """Limit CPU convolution workspace while retaining the full convolution halo."""
    weights, bias = layer
    kernel = weights.shape[2:]
    radius = tuple(length // 2 for length in kernel)
    depth, height, width = image.shape[2:]
    bytes_per_row = math.prod(kernel) * image.shape[1] * width * image.element_size()
    rows = max(1, _CONV_WORKSPACE_BYTES // bytes_per_row)
    if rows >= depth * height:
        response = functional.conv3d(image, weights, bias, padding=radius)
        return response.relu_() if relu else response
    z_step = max(1, rows // height)
    y_step = min(rows, height)
    output = image.new_empty((1, weights.shape[0], depth, height, width))
    for z0, y0 in product(range(0, depth, z_step), range(0, height, y_step)):
        _check_cancel(cancel_check)
        z1, y1 = min(depth, z0 + z_step), min(height, y0 + y_step)
        rz, ry, rx = radius
        local = image[:, :, max(0, z0 - rz) : z1 + rz, max(0, y0 - ry) : y1 + ry]
        if (z0 == 0 and rz) or (z1 == depth and rz) or (y0 == 0 and ry) or (y1 == height and ry):
            local = functional.pad(
                local,
                (0, 0, ry * (y0 == 0), ry * (y1 == height), rz * (z0 == 0), rz * (z1 == depth)),
            )
        response = functional.conv3d(local, weights, bias, padding=(0, 0, rx))
        output[:, :, z0:z1, y0:y1] = response.relu_() if relu else response
    return output


def _predict_patch(torch, patch, model, cancel_check):
    functional = torch.nn.functional
    convolutions, transposed, normalization = model
    conv = iter(convolutions)
    image = torch.from_numpy(patch[None])
    skip = []
    for pool in (_SPATIAL_POOL, *(_NORMAL_POOL,) * 4):
        image = _conv_same(functional, image, next(conv), cancel_check)
        image = _conv_same(functional, image, next(conv), cancel_check)
        skip.append(image)
        image = functional.max_pool3d(image, pool)
    for strides, (weights, bias) in zip(
        (*(_NORMAL_POOL,) * 4, _SPATIAL_POOL, (1, 1, 1)), transposed, strict=True
    ):
        _check_cancel(cancel_check)
        if not skip:
            # Stride-one transposed convolution is a cross-correlation with the
            # spatial kernel flipped. Process depth slabs to bound its workspace.
            image = _conv_same(
                functional,
                image,
                (weights.transpose(0, 1).flip((2, 3, 4)), bias),
                cancel_check,
                relu=False,
            )
        else:
            image = functional.conv_transpose3d(
                image,
                weights,
                bias,
                stride=strides,
                padding=1,
                output_padding=tuple(stride - 1 for stride in strides),
            )
            image = torch.cat((image, skip.pop()), dim=1)
        image = _conv_same(functional, image, next(conv), cancel_check)
        image = _conv_same(functional, image, next(conv), cancel_check)
    gamma, beta, mean, variance = normalization
    image = functional.batch_norm(image, mean, variance, gamma, beta, eps=0.001)
    image = _conv_same(functional, image, next(conv), cancel_check)
    kernel = image.new_tensor(_SMOOTHING_XY).reshape(1, 1, 1, 4, 4)
    return functional.conv3d(functional.pad(image, (1, 2, 1, 2)), kernel)[0, 0].numpy()


def predict_positions(frames_tzyx, voxel_size_zyx_um, *, progress=None, cancel_check=None):
    """Predict native integer ZYX centers at t from one scalar channel at t and t+1.

    The caller replicates t only when t is the final source time point. The
    context must already be aligned in one native grid with no image offsets.
    """
    _check_cancel(cancel_check)
    if (
        not isinstance(frames_tzyx, np.ndarray)
        or np.ma.isMaskedArray(frames_tzyx)
        or frames_tzyx.ndim != 4
        or frames_tzyx.shape[0] != len(spec.TIME_OFFSETS)
    ):
        raise ValueError(
            "Provide the selected scalar channel at the current and next native time points."
        )
    shape = frames_tzyx.shape[1:]
    spacing = preflight(shape, frames_tzyx.dtype, voxel_size_zyx_um)
    frames = np.array(frames_tzyx, dtype=frames_tzyx.dtype.newbyteorder("<"), order="C", copy=True)
    if not np.isfinite(frames).all():
        raise ValueError("OrganoidTracker detector values must be finite.")
    window = _intensity_window(frames)
    if not _supported_platform():
        raise ValueError("OrganoidTracker positions require a supported local CPU environment.")
    versions = _runtime_versions()
    if versions != _required_versions():
        raise ValueError("OrganoidTracker requires the pinned CPU runtime packages.")
    checkpoint = verified_model_bytes(cancel_check)
    if not _RUNTIME_GATE.acquire(blocking=False):
        raise ValueError("Another OrganoidTracker inference is running in this worker.")
    try:
        import torch

        if (
            str(torch.__version__) != cpu_torch.local_pair()[0]
            or torch.version.cuda is not None
            or torch.version.git_version != spec.TORCH_GIT
        ):
            raise ValueError("OrganoidTracker requires the pinned PyTorch CPU build.")
        threads = torch.get_num_threads()
        torch.set_num_threads(spec.CPU_RUNTIME["threads"])
        try:
            points = _detect(torch, frames, window, checkpoint, progress, cancel_check)
        finally:
            torch.set_num_threads(threads)
    finally:
        _RUNTIME_GATE.release()
    receipt = {
        **spec.receipt_identity(),
        "torch_version": str(torch.__version__),
        "shape_zyx": list(shape),
        "patch_shape_zyx": list(spec.patch_shape_zyx(shape)),
        "input_dtype": frames.dtype.str,
        "voxel_size_zyx_um": list(spacing),
        "intensity_window_detector_values": list(window),
        "torch_build_sha256": hashlib.sha256(torch.__config__.show().encode()).hexdigest(),
        "python": platform.python_version(),
    }
    spec.validate_runtime_receipt(receipt, shape, frames.dtype, spacing)
    return OrganoidPositionsInference(points, receipt)


def _detect(torch, frames, window, checkpoint, progress, cancel_check):
    shape = frames.shape[1:]
    patch_shape = spec.patch_shape_zyx(shape)
    starts = [
        range(-buffer, limit - buffer, size - 2 * buffer)
        for limit, size, buffer in zip(shape, patch_shape, spec.PATCH_BUFFER_ZYX, strict=True)
    ]
    tile_count = math.prod(map(len, starts))
    points = set()
    accepted_border = []
    with torch.inference_mode(), torch.autocast("cpu", enabled=False):
        model = _load_tensors(checkpoint, torch)
        for index, corner in enumerate(product(*starts), 1):
            _check_cancel(cancel_check)
            patch = _normalized_patch(frames, corner, window, patch_shape)
            if not np.isfinite(patch).all():
                raise ValueError("OrganoidTracker input normalization produced non-finite values.")
            scores = _predict_patch(torch, patch, model, cancel_check)
            if scores.shape != patch_shape or not np.isfinite(scores).all() or np.any(scores < 0):
                raise ValueError("OrganoidTracker predicted invalid center responses.")
            points.update(_tile_positions(scores, corner, shape, accepted_border))
            if len(points) > spec.MAX_POINTS:
                raise ValueError("OrganoidTracker exceeded its bounded number of position results.")
            if progress is not None:
                progress(index / tile_count)
    _check_cancel(cancel_check)
    array = np.array(sorted(points), dtype="<i4").reshape(-1, 3)
    return np.frombuffer(array.tobytes(), dtype="<i4").reshape(-1, 3)
