"""A private stdio capability for one approved compute setup. No study tools."""

from __future__ import annotations

import asyncio
import hashlib
import os
import re
import secrets
import stat
from contextlib import ExitStack, contextmanager, nullcontext, suppress
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

from . import compute_provision as setup
from .compute_bundle import open_plain
from .research_project import SHA_PATTERN, ResearchProject, canonical_json, checked_id, parse_json
from .research_remote import _document_id

OPERATIONS = {"setup_grant", "setup_pause", "setup_resume", "setup_revoke"}
_SCHEMA = "loci.compute-setup-grant/v1"
_STORE_NAME = "compute-targets-v1.loci-study"
_DENIED = "Setup access is unavailable. Review the exact plan and grant in Loci."
_TOOLS = {
    "inspect_setup": {"request_id"},
    "apply_setup": {"request_id", "id", "plan_sha256"},
    "setup_status": {"request_id"},
}


def _require(condition):
    if not condition:
        raise ValueError(_DENIED)


def _posix_store(root: Path):
    info = root.lstat()
    _require(
        root.name == _STORE_NAME
        and root == root.resolve(strict=True)
        and stat.S_ISDIR(info.st_mode)
        and info.st_uid == os.getuid()
        and not info.st_mode & 0o077
    )
    database = (root / "study.sqlite3").lstat()
    _require(
        stat.S_ISREG(database.st_mode)
        and database.st_uid == os.getuid()
        and database.st_nlink == 1
        and not database.st_mode & 0o077
    )


@contextmanager
def _windows_project(path):
    # The client must never initialize a missing settings store. Scope all
    # handles (including any SSH pins) to one invocation, not an idle server.
    from . import windows_files as files
    from .compute_targets_windows import Settings

    root = path.parent
    _require(
        root.name == _STORE_NAME and re.fullmatch(r"setup-agent-[0-9a-f]{32}\.json", path.name)
    )
    with ExitStack() as stack:
        anchor = stack.enter_context(files.directory(root, private_leaf=True))
        yield Settings(root, stack, anchor)


def _ntfs_identity(project, credential):
    # A copied database retains its project ID, grant and request history.
    # Bind the grant to the original objects, even across server restarts.
    return [
        [info.st_dev, info.st_ino]
        for info in (os.fstat(project.anchor.fd), os.fstat(project.db_fd), credential)
    ]


def _plan(project, grant, *, planned=False):
    # public_plans verifies the digest of the immutable review and private
    # connection together. Mutable upload and queue status stay outside it.
    (plan,) = [p for p in setup.public_plans(project) if p["id"] == grant["id"]]
    _require(
        plan["plan_sha256"] == grant["plan_sha256"]
        and (not planned or plan["state"] == "planned")
        and datetime.fromisoformat(plan["expires_at"]) > datetime.now(UTC)
    )
    return plan


def _load(project, identity):
    key = _document_id("compute-setup-grant", checked_id(identity))
    rows = project.documents("policy", document_id=key)
    if not rows:
        return key, 0, None
    (row,) = rows
    grant = row["data"]
    _require(grant["schema"] == _SCHEMA and grant["id"] == identity and row["id"] == key)
    return key, row["revision"], grant


def _requests(project, grant):
    # A status poll must never invalidate the desktop's pause/revoke revision.
    key = _document_id("compute-setup-requests", checked_id(grant["grant_id"]))
    rows = project.documents("policy", document_id=key)
    if not rows:
        return key, 0, {}
    (row,) = rows
    data = row["data"]
    _require(
        data["schema"] == "loci.compute-setup-requests/v1" and data["grant_id"] == grant["grant_id"]
    )
    return key, row["revision"], data["requests"]


def _public(project, grant):
    expires = datetime.fromisoformat(grant["expires_at"])
    state = grant["state"]
    _require(
        state in {"active", "paused", "revoked"} and SHA_PATTERN.fullmatch(grant["plan_sha256"])
    )
    if state != "revoked" and expires <= datetime.now(UTC):
        state = "expired"
    return dict(
        id=checked_id(grant["id"]),
        plan_sha256=grant["plan_sha256"],
        grant_id=checked_id(grant["grant_id"]),
        state=state,
        expires_at=expires.isoformat(),
        applied="apply_setup" in _requests(project, grant)[2].values(),
    )


def public_grants(project: ResearchProject) -> list[dict]:
    return [
        _public(project, row["data"])
        for row in project.documents("policy")
        if row["data"].get("schema") == _SCHEMA
        and row["id"] == _document_id("compute-setup-grant", checked_id(row["data"]["id"]))
    ]


def _path(project, grant_id):
    return project.root / f"setup-agent-{checked_id(grant_id)}.json"


@contextmanager
def _publish_config(project, grant, raw):
    path = _path(project, grant["grant_id"])
    if os.name == "nt":
        from . import windows_files as files

        anchor = project.anchor
        expected = (len(raw), grant["config_sha256"])
        with files.staged_file(anchor.fd, path.name, expected=expected, check=anchor.verify) as fd:
            files.check_confidential(fd)
            _require(os.write(fd, raw) == len(raw))
            created = os.fstat(fd)
        try:
            # Hold the published credential against changes through registration.
            with open_plain(path, 1024) as stream:
                files.check_confidential(stream.fileno())
                _require(os.path.samestat(created, os.fstat(stream.fileno())))
                _require(secrets.compare_digest(stream.read(1025), raw))
                grant["ntfs"] = _ntfs_identity(project, created)
                yield
        except BaseException:
            with suppress(OSError, ValueError):
                files.remove_owned(anchor.fd, path.name, created)
            raise
        return

    fd = os.open(path, os.O_CREAT | os.O_EXCL | os.O_WRONLY | os.O_NOFOLLOW, 0o600)
    try:
        with os.fdopen(fd, "wb") as stream:
            os.fchmod(stream.fileno(), 0o600)
            stream.write(raw)
            stream.flush()
            os.fsync(stream.fileno())
        yield
    except Exception:
        path.unlink(missing_ok=True)
        raise


def _remove_config(project, grant):
    path = _path(project, grant["grant_id"])
    if os.name == "nt":
        from . import windows_files as files

        info = files.file_info(project.anchor.fd, path.name)
        _require(grant.get("ntfs") == _ntfs_identity(project, info))
        files.remove_owned(project.anchor.fd, path.name, info)
    else:
        path.unlink(missing_ok=True)


def _desktop(project, operation, request):
    if os.name == "nt":
        from .compute_targets_windows import Settings

        _require(isinstance(project, Settings) and project.root.name == _STORE_NAME)
        project._check_layout()
    else:
        _posix_store(project.root)
    _require(project.meta["title"] == "Private compute targets")
    granting = operation == "setup_grant"
    _require(
        operation in OPERATIONS
        and type(request) is dict
        and set(request) == {"id", "plan_sha256", "approved" if granting else "grant_id"}
        and SHA_PATTERN.fullmatch(request["plan_sha256"])
    )
    key, revision, old = _load(project, request["id"])
    if granting:
        _require(request["approved"] is True)
        if old:
            prior = _public(project, old)
            _require(prior["state"] in {"expired", "revoked"} and not prior["applied"])
        plan = _plan(project, request, planned=True)
        expires = min(
            datetime.fromisoformat(plan["expires_at"]), datetime.now(UTC) + timedelta(minutes=15)
        )
        grant_id = secrets.token_hex(16)
        raw = canonical_json(
            dict(
                grant_id=grant_id,
                id=plan["id"],
                plan_sha256=plan["plan_sha256"],
                expires_at=expires.isoformat(),
                token=secrets.token_hex(32),
                project_id=project.meta["project_id"],
            )
        ).encode()
        grant = dict(
            schema=_SCHEMA,
            id=plan["id"],
            plan_sha256=plan["plan_sha256"],
            grant_id=grant_id,
            state="active",
            expires_at=expires.isoformat(),
            config_sha256=hashlib.sha256(raw).hexdigest(),
            epoch=0,
        )
        with _publish_config(project, grant, raw):
            project.put_document(
                "policy",
                key,
                grant,
                expected_revision=revision,
                publication_guard=lambda: _plan(project, grant, planned=True),
            )
    else:
        _require(old is not None and all(old[k] == v for k, v in request.items()))
        state = _public(project, old)["state"]
        allowed, next_state = {
            "setup_pause": ({"active"}, "paused"),
            "setup_resume": ({"paused"}, "active"),
            "setup_revoke": ({"active", "paused", "expired"}, "revoked"),
        }[operation]
        _require(state in allowed)
        if next_state == "active":
            _plan(project, old)
        grant = dict(old, state=next_state, epoch=old["epoch"] + 1)
        project.put_document("policy", key, grant, expected_revision=revision)
    if old and (granting or operation == "setup_revoke"):
        # A revoked or replaced credential is already unusable in the database.
        with suppress(OSError, ValueError):
            _remove_config(project, old)
    return {"grant": _public(project, grant)}


def dispatch(project: ResearchProject, operation: str, request: dict) -> dict:
    """Only the desktop can issue, pause, resume or revoke this capability."""
    try:
        return _desktop(project, operation, request)
    except Exception:
        raise ValueError(_DENIED) from None


def _configuration(path: Path, project=None):
    if os.name == "nt":
        from . import windows_files as files

        project._check_layout()
    else:
        _posix_store(path.parent)
    with open_plain(path, 1024) as stream:
        info = os.fstat(stream.fileno())
        if os.name == "nt":
            files.check_confidential(stream.fileno())
        else:
            _require(stat.S_IMODE(info.st_mode) == 0o600 and info.st_uid == os.getuid())
        raw = stream.read(1025)
    config = parse_json(raw.decode("utf-8"))
    _require(
        set(config) == {"id", "grant_id", "project_id", "token", "plan_sha256", "expires_at"}
        and SHA_PATTERN.fullmatch(config["token"])
        and path.name == f"setup-agent-{checked_id(config['grant_id'])}.json"
    )
    del config["token"]
    if os.name == "nt":
        config["ntfs"] = _ntfs_identity(project, info)
    return config, hashlib.sha256(raw).hexdigest()


def _agent_plan(plan):
    # Omit connection metadata, account, queue IDs, and free-form messages.
    _require(
        plan["state"]
        in {
            "planned",
            "uploading",
            "queued",
            "running",
            "unknown",
            "verified",
            "failed",
            "cancelled",
        }
        and plan["workspace"] in {"home", "scratch"}
        and plan["scheduler"] in {"pbs", "pbspro", "slurm", "direct"}
        and SHA_PATTERN.fullmatch(plan["bundle_sha256"])
    )
    result = {
        k: plan[k]
        for k in ("id", "plan_sha256", "bundle_sha256", "state", "workspace", "scheduler")
    }
    for key in ("total_bytes", "transfer_bytes", "uploaded_bytes", "required_bytes"):
        _require(type(plan[key]) is int and plan[key] >= 0)
        result[key] = plan[key]
    resources = {k: plan["resources"][k] for k in ("cpus", "memory_mb", "wall_minutes", "gpus")}
    training = plan.get("training")
    _require(training in (None, "cpu", "cu126"))
    _require(
        all(type(n) is int and n >= 0 for n in resources.values())
        and resources["gpus"] == (1 if training == "cu126" else 0)
    )
    if training:
        result["training"] = training
    return dict(result, resources=resources)


class _Session:
    def __init__(self, path: Path):
        self.path = path
        if os.name == "nt":
            with _windows_project(path) as project:
                self.binding, self.digest = _configuration(path, project)
        else:
            self.binding, self.digest = _configuration(path)
            self.project = project = ResearchProject(path.parent)
        self.project_id = self.binding.pop("project_id")
        self.ntfs = self.binding.pop("ntfs", None)
        _require(
            project.meta["project_id"] == self.project_id
            and project.meta["title"] == "Private compute targets"
        )

    def _check(self, project, epoch=None, *, planned=False):
        config, digest = _configuration(self.path, project)
        _require(
            secrets.compare_digest(digest, self.digest)
            and config.get("ntfs") == self.ntfs
            and ResearchProject._policy_project_id(self.path.parent) == self.project_id
        )
        _, _, grant = _load(project, self.binding["id"])
        _require(
            grant
            and secrets.compare_digest(grant["config_sha256"], self.digest)
            and grant.get("ntfs") == self.ntfs
            and all(grant[k] == v for k, v in self.binding.items())
            and grant["state"] == "active"
            and datetime.fromisoformat(grant["expires_at"]) > datetime.now(UTC)
            and (epoch is None or grant["epoch"] == epoch)
        )
        return grant, _plan(project, grant, planned=planned)

    def invoke(self, name, args):
        context = _windows_project(self.path) if os.name == "nt" else nullcontext(self.project)
        with context as project:
            return self._invoke(project, name, args)

    def _invoke(self, project, name, args):
        _require(name in _TOOLS and type(args) is dict and set(args) == _TOOLS[name])
        request_id = checked_id(args["request_id"])
        grant, plan = self._check(project)
        key, revision, requests = _requests(project, grant)
        prior = requests.get(request_id)
        _require(prior is None or prior == name)
        if name == "apply_setup":
            _require(args["id"] == grant["id"] and args["plan_sha256"] == grant["plan_sha256"])
            _require(prior or (plan["state"] == "planned" and name not in requests.values()))

        def guard():
            self._check(project, grant["epoch"])

        if not prior:
            # Commit the request before invoking setup. After a crash or lost
            # reply a replay can only read the latest local state, never submit.
            _require(len(requests) < 1024)
            requests[request_id] = name

            def before_request():
                self._check(project, grant["epoch"], planned=name == "apply_setup")

            project.put_document(
                "policy",
                key,
                {
                    "schema": "loci.compute-setup-requests/v1",
                    "grant_id": grant["grant_id"],
                    "requests": requests,
                },
                expected_revision=revision,
                publication_guard=before_request,
            )
            if name != "inspect_setup" and not (
                name == "setup_status" and plan["state"] == "planned"
            ):
                request = {"id": grant["id"], "plan_sha256": grant["plan_sha256"]}
                if name == "apply_setup":
                    request["approved"] = True
                before_request()
                setup.dispatch(project, name, request, guard=guard)
        current, plan = self._check(project, grant["epoch"])
        return {
            "request_id": request_id,
            "plan": _agent_plan(plan),
            "expires_at": current["expires_at"],
            "applied": _public(project, current)["applied"],
        }


def build_server(path: Path):
    from mcp.server import MCPServer
    from mcp.server.mcpserver.exceptions import ToolError

    session = _Session(path)
    server = MCPServer(
        "loci-compute-setup",
        log_level="CRITICAL",
        instructions="Only one desktop-approved setup. The allocation, training profile and bundle "
        "are fixed. Use a new 32-character "
        "lowercase hexadecimal request_id for each action. Retry with the same ID.",
    )

    async def strict(context, call_next):
        # The SDK otherwise drops unknown tool arguments before validation.
        if context.method == "tools/call":
            params = context.params
            name = params.get("name") if isinstance(params, dict) else None
            args = params.get("arguments") if isinstance(params, dict) else None
            if (
                not isinstance(name, str)
                or name not in _TOOLS
                or type(args) is not dict
                or set(args) != _TOOLS[name]
                or any(type(v) is not str for v in args.values())
            ):
                return {"isError": True, "content": [{"type": "text", "text": _DENIED}]}
        return await call_next(context)

    server.middleware.append(strict)

    def call(name, args):
        try:
            return session.invoke(name, args)
        except Exception:
            raise ToolError(_DENIED) from None

    @server.tool(structured_output=True)
    def inspect_setup(request_id: str) -> dict[str, Any]:
        """Read the exact approved plan and grant expiry without contacting the host."""
        return call("inspect_setup", {"request_id": request_id})

    @server.tool(structured_output=True)
    def apply_setup(request_id: str, id: str, plan_sha256: str) -> dict[str, Any]:
        """Apply the plan from inspect_setup once. Poll setup_status for progress."""
        return call("apply_setup", {"request_id": request_id, "id": id, "plan_sha256": plan_sha256})

    @server.tool(structured_output=True)
    def setup_status(request_id: str) -> dict[str, Any]:
        """Check progress of the granted setup only."""
        return call("setup_status", {"request_id": request_id})

    return server


def serve(path: str):
    try:
        asyncio.run(build_server(Path(path)).run_stdio_async())
    except Exception:
        raise SystemExit(_DENIED) from None
