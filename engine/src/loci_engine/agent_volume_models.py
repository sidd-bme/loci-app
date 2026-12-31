"""Single-specimen grants for the two native full-volume, display-only previews."""

from __future__ import annotations

import hashlib
import math
import os
import platform
import stat
import struct
import sys
from contextlib import contextmanager
from dataclasses import dataclass, field
from pathlib import Path

from .agent_zoo_spec import MRI, PHASE
from .agent_zoo_spec import VOLUME_MODELS as MODELS
from .research_project import SHA_PATTERN, canonical_json

DECLARATIONS = {PHASE: "healthy-unperturbed-ipsc-phase3d", MRI: "structural-head-mri"}
# Includes the CPU kernel, its checkpoint and the native volume, not just the display planes.
MEMORY_BYTES = 4 << 30


def _artifact(model_id):
    """Mirror the two fixed ManagedCheckpointFile entries in desktop main."""
    from .pinned_checkpoint import PinnedCheckpoint

    if model_id == PHASE:
        from .dynacell import CHECKPOINT_BYTES, CHECKPOINT_SHA256

        return PinnedCheckpoint(PHASE, "nucleus.ckpt", CHECKPOINT_BYTES, CHECKPOINT_SHA256)
    if model_id != MRI:
        raise ValueError("Choose a registered native volume model")
    from . import mindgrab

    # Catalog lookup must not load an ML runtime or probe files or CPU features.
    spec = mindgrab._default_runtime()
    return PinnedCheckpoint(
        f"mindgrab-core-{mindgrab.VERSION}-{spec.platform}",
        spec.archive_name,
        spec.archive_size,
        spec.archive_sha256,
    )


def _host(model_id):
    if model_id == PHASE:
        from .instanseg_spec import runtime_metadata_status

        if (
            not (
                sys.platform in {"darwin", "linux"}
                or (
                    sys.platform == "win32"
                    and sys.maxsize > 2**32
                    and platform.machine().lower() in {"amd64", "x86_64"}
                )
            )
            or not runtime_metadata_status()["ready"]
        ):
            raise PermissionError("DynaCell requires the locked CPU runtime on a supported host")
    else:
        from . import mindgrab

        if mindgrab._host() != mindgrab._default_runtime():
            raise PermissionError("The MindGrab runtime does not match this host")


@contextmanager
def _managed(model_id):
    """Pin the desktop's private sibling of userData/models. Never create or fall back."""
    from .cellpose_backend import MODEL_HOME_ENV
    from .pinned_checkpoint import _local_path
    from .tissue_model_store import _directory, _file

    artifact = _artifact(model_id)
    _host(model_id)
    home = _local_path(os.environ.get(MODEL_HOME_ENV))
    if home.name != "models" or home.is_symlink():
        raise ValueError("The desktop model home is required")
    folder = home.parent / artifact.namespace
    with _directory(folder, private_leaf=True) as directory:
        if os.name == "posix" and stat.S_IMODE(os.fstat(directory.fd).st_mode) != 0o700:
            raise ValueError("The managed volume model folder must be private")
        with _file(directory.fd, artifact.filename, expected_bytes=artifact.size) as (fd, key):
            if os.fstat(fd).st_nlink != 1 or artifact._stream(directory, artifact.filename) != key:
                raise ValueError("The managed volume model file changed")
            # Each kernel independently authenticates the very bytes it loads.
            yield folder / artifact.filename
        directory.verify()


def identity(model_id, *, installed):
    if installed:
        try:
            with _managed(model_id):
                pass
        except (OSError, ValueError):
            raise PermissionError(
                "The managed volume model or CPU runtime is unavailable"
            ) from None
    return _artifact(model_id).sha256


def _runtime(model_id, source, request):
    """Bind the declaration to this source, including the registered series and native grid."""
    from .agent_policy import _RUNTIME_KEYS
    from .workbench import runtime_record

    contract = {
        "model": model_id,
        "checkpoint": identity(model_id, installed=False),
        "declaration": DECLARATIONS[model_id],
        "request": request,
        "metadata_sha256": hashlib.sha256(canonical_json(source["metadata"]).encode()).hexdigest(),
        "platform": [sys.platform, platform.machine()],
        "python": platform.python_version(),
    }
    if model_id == PHASE:
        from .cpu_torch import local_pair
        from .instanseg_spec import EXPECTED_TORCH_GIT_VERSION
        from .research_virtual_stain import PROFILE

        contract.update(
            profile=PROFILE, torch=local_pair(), git=EXPECTED_TORCH_GIT_VERSION, threads=1
        )
    else:
        from . import mindgrab
        from .medical_image import _runtime_identity

        spec = mindgrab._default_runtime()
        contract.update(
            model_version=mindgrab.VERSION,
            executable=spec.binary_sha256,
            member=spec.binary_member,
            platform_id=spec.platform,
            reader=_runtime_identity(),
            threads=2,
            turbo=False,
            border_mm=0,
        )
    record = runtime_record()
    record["backend"] = (
        "volume-cpu:" + hashlib.sha256(canonical_json(contract).encode()).hexdigest()
    )
    return {key: record[key] for key in _RUNTIME_KEYS}


@dataclass(frozen=True)
class _Plan:
    model: str
    request: dict
    selection: dict
    runtime: dict
    source: dict = field(repr=False)


def _resolve(project, model_id, request):
    if model_id == PHASE:
        from . import research_virtual_stain as stain

        source = stain.preview_source(project, request)
        meta = source["metadata"]
        d = meta["dimensions"]
        z, y, x = shape = [d[k] for k in "zyx"]
        c, t = request["channel"], request["timepoint"]
        cal = meta.get("physical_calibration") or {}
        stain._shape(shape)
        stain._spacing(cal.get("spacing"))
        stain.validate_origin(
            {
                **request,
                "series": meta["selected_series"],
                "end_exclusive_zyx": shape,
                "spacing_zyx_um": cal["spacing"],
            },
            source,
        )
        if meta.get("plane_positions") or meta["levels"][0].get("origin_xyz") is not None:
            raise ValueError("DynaCell needs an axis-aligned native phase field")
    else:
        from . import mindgrab

        source = mindgrab.preview_source(project, request)
        z, y, x = source["metadata"]["shape"]
        c = t = 0
    if source.get("derivation") is not None or source["id"] != request["source_id"]:
        raise ValueError("Select an original registered volume")
    selection = dict(x=0, y=0, width=x, height=y, level=0, z=0, z_stop=z, c=c, t=t)
    return _Plan(model_id, request, selection, _runtime(model_id, source, request), source)


def grant_runtimes(project, validated, grants):
    """Only the researcher can declare the specimen, at setup on one exact full field."""
    selection = validated["selection"]
    for grant in grants:
        model_id = grant["id"]
        if model_id not in DECLARATIONS:
            continue
        source = project.source(validated["source_id"])
        request = {"source_id": source["id"], "source_sha256": source["sha256"]}
        if model_id == PHASE:
            request.update(channel=selection["c"], timepoint=selection["t"], phase_confirmed=True)
        else:
            request.update(
                project_id=project.meta["project_id"], confirmed_structural_head_mri=True
            )
        plan = _resolve(project, model_id, request)
        if selection != plan.selection:
            raise ValueError("Select the whole native field and every Z section for this model")
        yield plan.runtime


def _authorized(policy, project, operation, request):
    from .agent_zoo import require_profile

    model = MODELS[operation]
    require_profile(policy, model, operation)
    grant = policy.source_grant(project, request["source_id"])
    if (
        grant.sha256 != request["source_sha256"]
        or grant.source_id != request["source_id"]
        or len(grant.t) != 1
        or grant.level != (0,)
        or request.get("channel", 0) not in grant.c
        or request.get("timepoint", 0) not in grant.t
    ):
        raise PermissionError("Select the granted volume and timepoint")
    plan = _resolve(project, model, request)
    s = plan.selection
    if (
        len(grant.z) != s["z_stop"]
        or grant.crop != (0, 0, s["width"], s["height"])
        or not grant.allows(s, [])
    ):
        raise PermissionError("The model requires the complete native volume in its grant")
    policy.require_runtime(plan.runtime)
    return plan


def preflight(agent, workbench, operation, request):
    if not agent.session_id:
        raise PermissionError("Connect the assistant that owns this volume preview")
    agent._recheck_session()
    plan = _authorized(agent.policy, workbench.project, operation, request)
    identity(plan.model, installed=True)
    return plan


@dataclass(frozen=True)
class _MindGrabLimits:
    """Include the publisher subprocess in the disposable worker's allowance."""

    memory: int
    cpu: int

    def windows_job(self):
        from .remote_compute_windows import WindowsProcessJob

        # Reserve memory for the reader, native MRI and canonical input in the host.
        return WindowsProcessJob(
            cpu_seconds=min(self.cpu, 1200), memory_bytes=self.memory - (1 << 30)
        )

    def check_child(self, process):
        from .resource_limits import process_rss_bytes

        worker, child = process_rss_bytes(os.getpid()), process_rss_bytes(process.pid)
        if process.poll() is not None:
            return
        if worker is None or child is None or worker + child > self.memory:
            raise PermissionError("MindGrab exceeds the verified memory allowance")

    def check_peak(self):
        import resource

        worker = resource.getrusage(resource.RUSAGE_SELF)
        child = resource.getrusage(resource.RUSAGE_CHILDREN)
        if (
            worker.ru_maxrss + child.ru_maxrss > self.memory
            or worker.ru_utime + worker.ru_stime + child.ru_utime + child.ru_stime > self.cpu
        ):
            raise PermissionError("MindGrab exceeded the worker resource limits")


def run_owned(workbench, job, guard, check):
    from .native_volume_preview import implementation

    policy = guard.volume_policy
    if (
        policy is None
        or not job["owner"].get("session_id")
        or policy.content_sha256 != job["owner"]["policy_sha256"]
    ):
        raise PermissionError("Volume model execution requires the exact policy worker")
    op = job["operation"]
    request = job["request"]["task_request"]
    plan = _authorized(policy, workbench.project, op, request)
    native = implementation(op)
    with _managed(plan.model) as asset:
        check()
        if plan.model == PHASE:
            from .instanseg_backend import (
                _EXECUTION_LOCK,
                _import_and_verify_runtime,
                _torch_cpu_execution,
            )

            with _EXECUTION_LOCK:
                torch, _ = _import_and_verify_runtime()
                with _torch_cpu_execution(torch):
                    result = native.preview(workbench, request, asset, check)
        else:
            limits = _MindGrabLimits(policy.memory_bytes, policy.cpu_seconds)
            result = native.preview(workbench, request, asset, check, limits=limits)
        check()
    # These are the two established MCP image slots, including when the prediction is continuous.
    result["image"] = result.pop("raw")
    result["label_image"] = result.pop("predicted")
    result.update(_context(plan))
    _validate(plan, result)
    check()
    return result


def _context(plan):
    return {
        "model_id": plan.model,
        "runtime": plan.runtime,
        "selection": plan.selection,
        "declaration": DECLARATIONS[plan.model],
        "plane_roles": (
            {"image": "measured-phase", "label_image": "predicted-nuclear-signal"}
            if plan.model == PHASE
            else {"image": "source-mri", "label_image": "brain-mask-overlay"}
        ),
    }


def _validate(plan, output):
    """Closed, path-free retained view. Never reload a network or reconstruct an extraction."""
    from .agent_vision import validate_png

    selection = plan.selection
    shape = [selection["z_stop"], selection["height"], selection["width"]]
    voxels = math.prod(shape)
    metadata = plan.source["metadata"]
    expected = {**_context(plan), "request": plan.request, "source_z": shape[0] // 2}
    receipt = output.get("receipt")
    if not isinstance(receipt, dict):
        raise ValueError("Missing volume model receipt")
    if plan.model == MRI:
        from . import mindgrab

        spec = mindgrab._default_runtime()
        expected["geometry"] = metadata["geometry"]
        raw = receipt.get("raw_sha256")
        count = receipt.get("brain_voxels")
        try:
            observed = mindgrab._hash_local_file(Path(plan.source["private_medical_selection"]))
        except (OSError, RuntimeError, ValueError):
            raise ValueError("The registered MRI could not be verified") from None
        if (
            type(count) is not int
            or not 0 <= count <= voxels
            or observed != (raw, plan.source["size_bytes"])
        ):
            raise ValueError("MindGrab source or foreground count changed")
        expected["receipt"] = {
            "model": "MindGrab",
            "version": mindgrab.VERSION,
            "platform": spec.platform,
            "archive_sha256": spec.archive_sha256,
            "executable_sha256": spec.binary_sha256,
            "raw_sha256": raw,
            "shape_zyx": shape,
            "brain_voxels": count,
            "mask_pixels_sha256": receipt.get("mask_pixels_sha256"),
        }
        hashes = ("mask_pixels_sha256",)
    else:
        import numpy as np

        from . import research_virtual_stain as stain
        from .cpu_torch import local_pair

        mean, std = receipt.get("mean"), receipt.get("std")
        if (
            type(mean) is not float
            or type(std) is not float
            or not math.isfinite(mean)
            or not math.isfinite(std)
            or np.float32(std) <= 0
        ):
            raise ValueError("Invalid phase population statistics")
        hashes = ("phase_pixels_sha256", "prediction_pixels_sha256")
        expected["receipt"] = {
            "profile": stain.PROFILE,
            "source_id": plan.request["source_id"],
            "source_sha256": plan.request["source_sha256"],
            "series": metadata["selected_series"],
            "channel": selection["c"],
            "timepoint": selection["t"],
            "level": 0,
            "start_zyx": [0, 0, 0],
            "end_exclusive_zyx": shape,
            "spacing_zyx_um": metadata["physical_calibration"]["spacing"],
            "mean": mean,
            "std": std,
            "kernel_mean_float32": float(np.float32(mean)),
            "kernel_std_float32": float(np.float32(std)),
            "population_voxels": voxels,
            **{key: receipt.get(key) for key in hashes},
            "runtime": {
                "device": "cpu",
                "engine": plan.runtime["engine"],
                "numpy": np.__version__,
                "torch": local_pair()[0],
                "python": platform.python_version(),
            },
        }
    if any(
        not isinstance(receipt.get(key), str) or not SHA_PATTERN.fullmatch(receipt[key])
        for key in hashes
    ) or canonical_json(
        {k: v for k, v in output.items() if k not in {"image", "label_image"}}
    ) != canonical_json(expected):
        raise ValueError("The volume preview differs from its native model, specimen or grid")
    scale = min(1.0, 512 / max(shape[1:]))
    size = tuple(max(1, round(d * scale)) for d in shape[:0:-1])
    for key in ("image", "label_image"):
        if struct.unpack_from(">II", validate_png(output.get(key)), 16) != size:
            raise ValueError("The volume preview section changed size")


def verify_preview(job, cached, plan):
    if job.get("preview_output_sha256") != cached["output_sha256"]:
        raise ValueError("Volume preview differs from the completed job")
    _validate(plan, cached["output"])
