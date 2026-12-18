"""Exercise per-user storage with user-owned files on the hosted Windows runner."""

import ctypes as ct
import os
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


if __name__ == "__main__":
    import pytest

    with user_owned_files():
        raise SystemExit(pytest.main(sys.argv[1:]))
