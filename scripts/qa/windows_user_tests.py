"""Use account-owned files for storage and packaged checks on hosted Windows."""

import ctypes as ct
import os
import subprocess
import sys
from contextlib import contextmanager


@contextmanager
def user_owned_files():
    if sys.platform != "win32" or os.environ.get("LOCI_RUNNER_ENVIRONMENT") != "github-hosted":
        yield
        return

    # An elevated runner can default to the Administrators group as file owner.
    # Change only the test process's default owner. Leave ACLs and privileges alone.
    security = ct.WinDLL("advapi32", use_last_error=True)
    kernel = ct.WinDLL("kernel32", use_last_error=True)
    token = ct.c_void_p()
    token_user, token_owner = 1, 4

    def check(ok):
        if not ok:
            raise ct.WinError(ct.get_last_error())

    def information(kind):
        # Both records start with a PSID that points into the returned buffer.
        data = ct.create_string_buffer(256)
        check(security.GetTokenInformation(token, kind, data, len(data), ct.byref(ct.c_uint32())))
        return data

    def set_owner(data):
        check(security.SetTokenInformation(token, token_owner, data, ct.sizeof(ct.c_void_p)))

    # GetCurrentProcess(), TOKEN_QUERY | TOKEN_ADJUST_DEFAULT
    check(security.OpenProcessToken(ct.c_void_p(-1), 0x0008 | 0x0080, ct.byref(token)))
    try:
        original = information(token_owner)
        user = information(token_user)
        if security.EqualSid(ct.c_void_p.from_buffer(original), ct.c_void_p.from_buffer(user)):
            yield
            return
        print("Using the runner account as the default owner of test files.", flush=True)
        set_owner(user)
        try:
            yield
        finally:
            set_owner(original)
    finally:
        kernel.CloseHandle(token)


def main(args):
    with user_owned_files():
        # Child workers also create private stores during frozen compute
        # discovery and the installed ONNX journey. Keep their real checks.
        if args in (["./scripts/build-engine.ps1"], ["./tests/windows-installed-journey.ps1"]):
            return subprocess.call(["pwsh", "-NoProfile", "-NonInteractive", "-File", *args])
        import pytest

        return pytest.main(args)


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
