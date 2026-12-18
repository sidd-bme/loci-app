"""Host RAM affects new local inference only. No large allocations."""

import pytest

from loci_engine import local_memory as ram
from loci_engine import resource_limits

GIB = 1024**3


@pytest.mark.parametrize(
    ("installed", "limit"),
    [(None, 8), (0, 8), (8, 8), (12, 10), (16, 14), (31.4, 28), (64, 57), (2048, 1024)],
)
def test_host_limits(monkeypatch, installed, limit):
    monkeypatch.setattr(
        ram, "installed_memory", lambda: None if installed is None else int(installed * GIB)
    )
    assert ram.local_allowance_limit() == limit * GIB
    ram.require_local_allowance(limit * GIB)
    with pytest.raises(ValueError):
        ram.require_local_allowance(limit * GIB + 1)


def test_extended_windows_limit_is_applied_only_to_native_tissue(monkeypatch):
    from types import SimpleNamespace

    limits = []
    monkeypatch.setattr(ram, "installed_memory", lambda: 32 * GIB)
    monkeypatch.setattr(resource_limits, "os", SimpleNamespace(name="nt"))
    monkeypatch.setattr(resource_limits, "_windows_limits", lambda *args: limits.append(args))
    with pytest.raises(ValueError, match="8 GiB"):
        resource_limits.apply_process_limits(600, 12 * GIB)
    with pytest.raises(ValueError, match="up to 28 GiB"):
        resource_limits.apply_process_limits(600, 30 * GIB, local_tissue=True)
    resource_limits.apply_process_limits(600, 12 * GIB, local_tissue=True)
    assert limits == [(600, 12 * GIB)]
