"""Explicit, cancellable setup of the Apple silicon PlantSeg Multicut decoder."""

from . import plantseg_decoder_runtime as backend
from .runtime_provision import RuntimeInstaller

installer = RuntimeInstaller(
    name="plantseg",
    backend=backend,
    status=backend.status,
    lock_sha256=backend.LOCK_SHA256,
    wheel_count=47,
    total_bytes=171476687,
    # Keep release cache, interpreter and installed packages, with room for uv staging.
    required_free_bytes=1024**3,
)
plan = installer.plan
progress = installer.progress
provision = installer.provision
cancel = installer.cancel
status = backend.status
