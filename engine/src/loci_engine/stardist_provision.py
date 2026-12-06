"""Opt-in installation of the pinned StarDist CPU environment on Apple silicon."""

from . import tapenade_backend as backend
from .runtime_provision import RuntimeInstaller

installer = RuntimeInstaller(
    name="stardist",
    backend=backend,
    status=backend.tapenade_status,
    lock_sha256="3976f20340ade24622b56cd76cd397c6e6a3bd8591bb5c29cf358ded8ed7e277",
    wheel_count=57,
    total_bytes=432214228,
    # Compressed release cache, interpreter, installed wheels and extraction headroom.
    required_free_bytes=4096 * 1024**2,
)
plan = installer.plan
progress = installer.progress
cancel = installer.cancel
provision = installer.provision
