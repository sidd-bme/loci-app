"""Windows OpenSSH import and private, dispatch-lifetime settings handles."""

from __future__ import annotations

import base64
import hashlib
import os
import re
from contextlib import ExitStack, contextmanager
from pathlib import Path, PureWindowsPath

from .research_project import ResearchProject
from .windows_paths import validate_windows_path

_HOST_LIMIT = 4 * 1024**2
_CONFIG_LIMIT = 256 * 1024
_TITLE = "Private compute targets"
# ssh -G itself evaluates Match exec. Never parse a second, unchecked config
# or allow an alias to select executable code or additional trust providers.
_UNSAFE = {
    "match",
    "include",
    "proxycommand",
    "proxyjump",
    "localcommand",
    "remotecommand",
    "knownhostscommand",
    "pkcs11provider",
    "securitykeyprovider",
    "controlmaster",
    "controlpersist",
    "controlpath",
    "verifyhostkeydns",
    "permitlocalcommand",
}


def _check_config(data: bytes):
    try:
        text = data.decode("utf-8-sig")
    except UnicodeError:
        raise ValueError("Use a UTF-8 OpenSSH configuration") from None
    for line in text.split("\n"):
        line = line.strip(" \t\r")
        if not line or line.startswith("#"):
            continue
        keyword = re.split(r"[ \t=]", line, maxsplit=1)[0]
        if (
            not re.fullmatch(r"[a-zA-Z][a-zA-Z0-9]*", keyword)
            or keyword.lower() in _UNSAFE
            or re.search(r"[\x00-\x08\x0a-\x1f\x7f]", line)
        ):
            raise ValueError("Use a simple OpenSSH alias without commands or includes")


def _local(path):
    validate_windows_path(path)
    if not path.name or any(s in str(path) for s in ("\ufffd", "\x7f", "${")):
        raise ValueError("Unsupported OpenSSH local path")
    return path


def _path(value, home):
    # Win32-OpenSSH prints mixed slashes and ~ even for default identities.
    # Don't feed these strings to a POSIX shell lexer or expand environment variables.
    if value.startswith('"') and value.endswith('"'):
        value = value[1:-1]
    if value.startswith(("~/", "~\\")):
        if not value[2:] or type(home)(value[2:]).anchor:
            raise ValueError("Unsupported OpenSSH home path")
        return _local(home / value[2:])
    return _local(type(home)(value))


def known_hosts_paths(value: str, home: PureWindowsPath):
    """Split ssh -G's single list line, including unquoted expanded home paths."""
    if value.lower() == "none":
        return []
    # A drive colon cannot occur within a Windows component. Treat explicit
    # quotes as grouping too. Never choose the longest file that happens to exist.
    parts = re.split(r'(?<=")[ \t]+|(?<![ \t])[ \t]+(?="?(?:[a-zA-Z]:|~)[\\/])', value)
    return [_path(name, home) for name in parts]


def _open(stack, path):
    from . import windows_files as files

    parent = stack.enter_context(files.directory(_local(path).parent))
    fd = files.open_regular(parent.fd, path.name)
    stack.callback(os.close, fd)
    files.check_confidential(fd)
    parent.verify()
    return fd


def _read(fd, limit):
    size = os.fstat(fd).st_size
    if size > limit:
        raise ValueError("The SSH file exceeds the supported import size")
    data = os.read(fd, size + 1)
    if len(data) != size:
        raise ValueError("The SSH file changed while being read")
    return data


@contextmanager
def alias_config():
    """Pass the yielded value to ssh/scp -F and keep this scope through process exit."""
    with ExitStack() as stack:
        try:
            config = Path.home() / ".ssh" / "config"
            try:
                fd = _open(stack, config)
            except FileNotFoundError:
                config = "none"
            else:
                _check_config(_read(fd, _CONFIG_LIMIT))
        except (OSError, RuntimeError, ValueError):
            raise ValueError(
                "Use a local OpenSSH configuration without commands or includes"
            ) from None
        yield config


class Settings(ResearchProject):
    def __init__(self, root, stack, anchor):
        from . import windows_files as files

        self.expected_draft = None
        self.stack = stack
        self.anchor = anchor
        files.check_confidential(anchor.fd)
        self.db_fd = files.open_database(anchor.fd, "study.sqlite3")
        stack.callback(os.close, self.db_fd)
        files.check_confidential(self.db_fd)
        stack.enter_context(files.directory(root / "artifacts"))
        super().__init__(root)
        if self.meta["title"] != _TITLE or self.root != root:
            raise ValueError("Choose the private compute settings directory")

    def _check_layout(self):
        from . import windows_files as files

        self.anchor.verify()
        files.check_confidential(self.anchor.fd)
        files.check_confidential(self.db_fd)
        if os.fstat(self.db_fd).st_nlink != 1 or not os.path.samestat(
            os.fstat(self.db_fd), self.database.lstat()
        ):
            raise ValueError("The compute settings database changed")
        # SQLite needs its own writable handle and owns journal lifetimes.
        for suffix in ("-wal", "-shm", "-journal"):
            try:
                fd = files.open_database(self.anchor.fd, "study.sqlite3" + suffix)
            except FileNotFoundError:
                continue
            try:
                files.check_confidential(fd)
            finally:
                os.close(fd)
        super()._check_layout()

    @contextmanager
    def connection(self, *, timeout=10.0):
        with super().connection(timeout=timeout) as connection:
            yield connection
            # Recheck in the save transaction, after local OpenSSH commands
            # have run and while other imports cannot replace this revision.
            if (
                self.expected_draft
                and connection.in_transaction
                and not connection.execute(
                    "SELECT 1 FROM documents WHERE kind='policy' AND id=? AND revision=?",
                    self.expected_draft,
                ).fetchone()
            ):
                raise ValueError("SSH import changed; import the alias again")

    def sources(self, values):
        home = Path.home()
        paths = [path for value in values for path in known_hosts_paths(value, home)]
        if len(paths) > 16:
            raise ValueError("Too many OpenSSH host files")
        for source in paths:
            try:
                fd = _open(self.stack, source)
            except FileNotFoundError:
                continue
            if os.fstat(fd).st_size > _HOST_LIMIT:
                raise ValueError("The SSH host file exceeds the supported import size")
            yield source

    def study_files(self, connection, *, managed):
        path = _local(Path(connection["known_hosts_file"]))
        fd = _open(self.stack, path)
        if os.fstat(fd).st_size > _HOST_LIMIT:
            raise ValueError("The SSH host file exceeds the supported import size")
        if managed:
            verify_pin(_read(fd, _HOST_LIMIT), path.name, connection)
        if connection["identity_file"] is not None:
            _open(self.stack, Path(connection["identity_file"]))
        return path

    def identity(self, values):
        selected = None
        for value in values:
            if value.lower() == "none":
                continue
            path = _path(value, Path.home())
            try:
                _open(self.stack, path)
            except FileNotFoundError:
                continue
            if selected is None:
                selected = path
        return selected

    def pin(self, content, *, create=True):
        from . import windows_files as files

        hosts = self.stack.enter_context(
            files.directory(self.root / "ssh-hosts", create_leaf=create, private_leaf=True)
        )
        files.check_confidential(hosts.fd)
        digest = hashlib.sha256(content).hexdigest()
        path = hosts.path / digest
        try:
            fd = _open(self.stack, path)
        except FileNotFoundError:
            if not create:
                raise ValueError("SSH host identity has changed. Import the alias again.") from None
            with files.staged_file(
                hosts.fd, digest, expected=(len(content), digest), check=hosts.verify
            ) as stage:
                if os.write(stage, content) != len(content):
                    raise ValueError("Could not save the host key") from None
            fd = _open(self.stack, path)
        if _read(fd, _HOST_LIMIT) != content:
            raise ValueError("The saved host identity changed")
        return path

    def verify_connection(self, connection):
        from . import windows_files as files

        path = _local(Path(connection["known_hosts_file"]))
        if path.parent != self.root / "ssh-hosts" or not re.fullmatch("[a-f0-9]{64}", path.name):
            raise ValueError("Invalid saved SSH pin location")
        hosts = self.stack.enter_context(files.directory(path.parent, private_leaf=True))
        files.check_confidential(hosts.fd)
        data = _read(_open(self.stack, path), _HOST_LIMIT)
        verify_pin(data, path.name, connection)
        if connection["identity_file"] is not None:
            _open(self.stack, Path(connection["identity_file"]))


def verify_pin(data, digest, connection):
    fields = data.split()
    if (
        hashlib.sha256(data).hexdigest() != digest
        or len(fields) != 3
        or fields[0] != connection["known_host"].encode()
        or fields[1] not in (b"ssh-ed25519", b"ecdsa-sha2-nistp256", b"ssh-rsa")
        or data != b" ".join(fields) + b"\n"
    ):
        raise ValueError("The saved host identity changed")
    key = base64.b64decode(fields[2], validate=True)
    fingerprint = base64.b64encode(hashlib.sha256(key).digest()).decode().rstrip("=")
    if "SHA256:" + fingerprint != connection["host_key_sha256"]:
        raise ValueError("The saved host fingerprint changed")


@contextmanager
def store(directory):
    from . import windows_files as files

    try:
        with ExitStack() as stack:
            root = _local(Path(directory))
            parent = stack.enter_context(files.directory(root.parent))
            try:
                parent.child(root.name)
            except FileNotFoundError:
                # Keep the parent pinned. MoveFileEx reopens the destination
                # parent for write, which conflicts with that pin. Publish by
                # handle in the same directory with a private ACL from birth.
                with files.staged_tree(root, ".loci-compute-", max_depth=1) as (stage, _):
                    ResearchProject._initialize_empty(stage, _TITLE)
                    parent.verify()
                parent.child(root.name)
            parent.verify()
            yield Settings(root, stack, parent)
    except InterruptedError:
        raise InterruptedError("Compute settings operation interrupted") from None
    except OSError:
        raise ValueError("Private compute settings or SSH files are unavailable") from None
