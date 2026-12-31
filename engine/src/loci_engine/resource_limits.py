"""Resource limits for an owned, disposable analysis process.

These are resource controls, not a sandbox for arbitrary code. Windows Job
Objects enforce user CPU time and committed memory; Linux uses rlimits. macOS
enforces CPU time and relies on operation preflight for decoded working memory.
"""

from __future__ import annotations

import ctypes
import os
import sys
from typing import Any


class _BasicLimits(ctypes.Structure):
    _fields_ = [
        ("PerProcessUserTimeLimit", ctypes.c_int64),
        ("PerJobUserTimeLimit", ctypes.c_int64),
        ("LimitFlags", ctypes.c_uint32),
        ("MinimumWorkingSetSize", ctypes.c_size_t),
        ("MaximumWorkingSetSize", ctypes.c_size_t),
        ("ActiveProcessLimit", ctypes.c_uint32),
        ("Affinity", ctypes.c_size_t),
        ("PriorityClass", ctypes.c_uint32),
        ("SchedulingClass", ctypes.c_uint32),
    ]


class _IoCounters(ctypes.Structure):
    _fields_ = [
        (name, ctypes.c_uint64)
        for name in (
            "ReadOperationCount",
            "WriteOperationCount",
            "OtherOperationCount",
            "ReadTransferCount",
            "WriteTransferCount",
            "OtherTransferCount",
        )
    ]


class _ExtendedLimits(ctypes.Structure):
    _fields_ = [
        ("BasicLimitInformation", _BasicLimits),
        ("IoInfo", _IoCounters),
        ("ProcessMemoryLimit", ctypes.c_size_t),
        ("JobMemoryLimit", ctypes.c_size_t),
        ("PeakProcessMemoryUsed", ctypes.c_size_t),
        ("PeakJobMemoryUsed", ctypes.c_size_t),
    ]


# Retain the handle until process teardown. Never close an active job as part of
# a reusable worker's request lifecycle: this function is for dedicated CLI jobs.
_WINDOWS_JOBS: list[tuple[Any, Any]] = []

_PROC_PIDTASKINFO = 4
_DARWIN_LIBPROC: Any = None


class _DarwinProcTaskInfo(ctypes.Structure):
    """Exact macOS <sys/proc_info.h> struct proc_taskinfo (96 bytes)."""

    _fields_ = [
        ("pti_virtual_size", ctypes.c_uint64),
        ("pti_resident_size", ctypes.c_uint64),
        ("pti_total_user", ctypes.c_uint64),
        ("pti_total_system", ctypes.c_uint64),
        ("pti_threads_user", ctypes.c_uint64),
        ("pti_threads_system", ctypes.c_uint64),
        ("pti_policy", ctypes.c_int32),
        ("pti_faults", ctypes.c_int32),
        ("pti_pageins", ctypes.c_int32),
        ("pti_cow_faults", ctypes.c_int32),
        ("pti_messages_sent", ctypes.c_int32),
        ("pti_messages_received", ctypes.c_int32),
        ("pti_syscalls_mach", ctypes.c_int32),
        ("pti_syscalls_unix", ctypes.c_int32),
        ("pti_csw", ctypes.c_int32),
        ("pti_threadnum", ctypes.c_int32),
        ("pti_numrunning", ctypes.c_int32),
        ("pti_priority", ctypes.c_int32),
    ]


def _darwin_libproc() -> Any:
    global _DARWIN_LIBPROC
    if _DARWIN_LIBPROC is None:
        lib = ctypes.CDLL("/usr/lib/libproc.dylib")
        lib.proc_pidinfo.argtypes = [
            ctypes.c_int,
            ctypes.c_int,
            ctypes.c_uint64,
            ctypes.c_void_p,
            ctypes.c_int,
        ]
        lib.proc_pidinfo.restype = ctypes.c_int
        _DARWIN_LIBPROC = lib
    return _DARWIN_LIBPROC


def process_rss_bytes(pid: int) -> int | None:
    """Return observed resident memory in bytes without spawning a subprocess.

    Returns ``None`` if the process has exited, is inaccessible, or this host
    lacks an in-process RSS query.
    """
    if isinstance(pid, bool) or not isinstance(pid, int) or pid <= 0:
        return None
    if sys.platform == "darwin":
        try:
            lib = _darwin_libproc()
            info = _DarwinProcTaskInfo()
            size = ctypes.sizeof(info)
            ret = lib.proc_pidinfo(pid, _PROC_PIDTASKINFO, 0, ctypes.byref(info), size)
            if ret == size:
                return int(info.pti_resident_size)
        except OSError:
            return None
        return None
    if sys.platform.startswith("linux"):
        try:
            with open(f"/proc/{pid}/statm", encoding="ascii") as stream:
                parts = stream.read(128).split()
            if len(parts) >= 2 and parts[1].isdigit():
                return int(parts[1]) * os.sysconf("SC_PAGE_SIZE")
        except (OSError, ValueError):
            return None
        return None
    return None


def _windows_process_alive(pid: int, kernel: Any = None) -> bool:
    if kernel is None:
        kernel = ctypes.WinDLL("kernel32", use_last_error=True)
    kernel.OpenProcess.argtypes = [ctypes.c_uint32, ctypes.c_int, ctypes.c_uint32]
    kernel.OpenProcess.restype = ctypes.c_void_p
    kernel.GetExitCodeProcess.argtypes = [ctypes.c_void_p, ctypes.POINTER(ctypes.c_uint32)]
    kernel.GetExitCodeProcess.restype = ctypes.c_int
    kernel.CloseHandle.argtypes = [ctypes.c_void_p]
    kernel.CloseHandle.restype = ctypes.c_int
    handle = kernel.OpenProcess(0x1000, False, pid)  # QUERY_LIMITED_INFORMATION only.
    if not handle:
        # Access denied cannot establish that a process has gone away.
        error = ctypes.get_last_error()
        if error == 5:
            return True
        if error == 87:  # invalid parameter: no such PID
            return False
        raise OSError("Cannot inspect the execution process identity")
    try:
        code = ctypes.c_uint32()
        if not kernel.GetExitCodeProcess(handle, ctypes.byref(code)):
            raise OSError("Cannot inspect the execution process status")
        return code.value == 259  # STILL_ACTIVE
    finally:
        kernel.CloseHandle(handle)


def process_alive(pid: int) -> bool:
    """Read-only liveness; os.kill(pid, 0) is unsafe on Windows."""
    if os.name == "nt":
        return _windows_process_alive(pid)
    try:
        os.kill(pid, 0)
        return True
    except ProcessLookupError:
        return False
    except PermissionError:
        return True


def _windows_limits(cpu: int | None, memory: int | None, kernel: Any = None) -> None:
    if kernel is None:
        kernel = ctypes.WinDLL("kernel32", use_last_error=True)
    signatures = {
        "CreateJobObjectW": ([ctypes.c_void_p, ctypes.c_wchar_p], ctypes.c_void_p),
        "SetInformationJobObject": (
            [ctypes.c_void_p, ctypes.c_int, ctypes.c_void_p, ctypes.c_uint32],
            ctypes.c_int,
        ),
        "GetCurrentProcess": ([], ctypes.c_void_p),
        "AssignProcessToJobObject": ([ctypes.c_void_p, ctypes.c_void_p], ctypes.c_int),
        "CloseHandle": ([ctypes.c_void_p], ctypes.c_int),
    }
    for name, (arguments, result) in signatures.items():
        function = getattr(kernel, name)
        function.argtypes, function.restype = arguments, result
    handle = kernel.CreateJobObjectW(None, None)
    if not handle:
        raise OSError("Cannot create the Windows analysis resource limit job")
    limits = _ExtendedLimits()
    if cpu is not None:
        limits.BasicLimitInformation.LimitFlags |= 0x00000002
        limits.BasicLimitInformation.PerProcessUserTimeLimit = cpu * 10_000_000
    if memory is not None:
        limits.BasicLimitInformation.LimitFlags |= 0x00000100
        limits.ProcessMemoryLimit = memory
    try:
        if not kernel.SetInformationJobObject(
            handle, 9, ctypes.byref(limits), ctypes.sizeof(limits)
        ):
            raise OSError("Cannot enforce the Windows analysis resource limits")
        if not kernel.AssignProcessToJobObject(handle, kernel.GetCurrentProcess()):
            raise OSError("Cannot attach analysis to its Windows resource limit job")
    except BaseException:
        kernel.CloseHandle(handle)
        raise
    _WINDOWS_JOBS.append((kernel, handle))


def apply_process_limits(
    cpu: int | None, memory: int | None, *, local_tissue: bool = False
) -> dict[str, Any]:
    """Apply limits once in a disposable process; inability to enforce fails."""
    if cpu is not None and (type(cpu) is not int or not 1 <= cpu <= 86400):
        raise ValueError("CPU limit must be 1-86400 seconds")
    if local_tissue and type(memory) is int and memory > 8 * 1024**3:
        from .local_memory import require_local_allowance

        require_local_allowance(memory)
    elif memory is not None and (
        type(memory) is not int or not 64 * 1024**2 <= memory <= 8 * 1024**3
    ):
        raise ValueError("Memory limit must be 64 MiB through 8 GiB")
    if cpu is None and memory is None:
        return {"cpu": "none", "memory": "operation-preflight"}
    if os.name == "nt":
        _windows_limits(cpu, memory)
        return {"cpu": "windows-job-user-time", "memory": "windows-job-commit"}
    if os.name == "posix":
        import resource

        if cpu is not None:
            resource.setrlimit(resource.RLIMIT_CPU, (cpu, cpu))
        if memory is not None and sys.platform.startswith("linux"):
            resource.setrlimit(resource.RLIMIT_AS, (memory, memory))
        return {
            "cpu": "posix-rlimit-cpu" if cpu else "none",
            "memory": "linux-rlimit-as"
            if memory and sys.platform.startswith("linux")
            else "operation-preflight",
        }
    raise ValueError("This host has no implemented process resource limits")
