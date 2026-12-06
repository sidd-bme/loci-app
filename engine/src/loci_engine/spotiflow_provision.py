"""Opt-in installation of the pinned Spotiflow CPU environment on Apple silicon."""

from . import spotiflow_inference as backend
from .runtime_provision import RuntimeInstaller

installer = RuntimeInstaller(
    name="spotiflow",
    backend=backend,
    status=backend.spotiflow_status,
    lock_sha256="b0cbac12546505595c99eb15ce38e002a8c880c4c3cef989a9849054e984594c",
    wheel_count=92,
    total_bytes=288728715,
    # Compressed release cache, interpreter, installed wheels and extraction headroom.
    required_free_bytes=2560 * 1024**2,
)
plan = installer.plan
progress = installer.progress
cancel = installer.cancel
provision = installer.provision
