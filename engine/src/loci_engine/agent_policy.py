"""Fail-closed authorization for the local stdio research-agent boundary.

Policies are human-created local files.  An MCP process pins one exact file,
content hash, project identity, and export-directory identity at startup.  It
then rechecks those identities before every tool call; replacing or editing a
policy revokes that running process instead of silently widening its grants.
"""

from __future__ import annotations

import hashlib
import os
import stat
import tempfile
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

from .export import _fsync_directory
from .research_project import ResearchProject, canonical_json, checked_id, parse_json
from .windows_paths import local_io_path, validate_windows_path

POLICY_SCHEMA = "loci.agent-policy/v1"
REMOTE_POLICY_SCHEMA = "loci.agent-policy/v2"
VISION_POLICY_SCHEMA = "loci.agent-policy/v3"
STUDY_POLICY_SCHEMA = "loci.agent-policy/v4"
SESSION_POLICY_SCHEMA = "loci.agent-policy/v5"
TISSUE_POLICY_SCHEMA = "loci.agent-policy/v6"
VOLUME_POLICY_SCHEMA = "loci.agent-policy/v7"
CELLPOSE_POLICY_SCHEMA = "loci.agent-policy/v8"
TABLE_POLICY_SCHEMA = "loci.agent-policy/v9"
TABLE_ONLY_SCHEMA = "loci.agent-policy/v10"
TABLE_ACTION = "experiment_observations_get"
BOUNDARY_SCHEMA = "loci.agent-policy/v11"
BOUNDARY_ACTION = "boundary_counts_get"
INSTRUMENT_SCHEMA = "loci.agent-policy/v12"
PLATE_GROUPS_SCHEMA = "loci.agent-policy/v13"
PLATE_ASSAY_SCHEMA = "loci.agent-policy/v14"
INSTRUMENT_SCHEMAS = {
    INSTRUMENT_SCHEMA: "instrument-view",
    PLATE_GROUPS_SCHEMA: "plate-groups",
    PLATE_ASSAY_SCHEMA: "plate-assay",
}
INSTRUMENT_ACTION = "instrument_comparison_get"
PLATE_ASSAY_ACTION = "plate_assay_get"
RECORD_SCHEMAS = frozenset({TABLE_ONLY_SCHEMA, BOUNDARY_SCHEMA, *INSTRUMENT_SCHEMAS})
STUDY_POLICY_SCHEMAS = frozenset(
    {
        STUDY_POLICY_SCHEMA,
        SESSION_POLICY_SCHEMA,
        TISSUE_POLICY_SCHEMA,
        VOLUME_POLICY_SCHEMA,
        CELLPOSE_POLICY_SCHEMA,
        TABLE_POLICY_SCHEMA,
    }
)
VISION_POLICY_SCHEMAS = frozenset(
    {
        VISION_POLICY_SCHEMA,
        STUDY_POLICY_SCHEMA,
        SESSION_POLICY_SCHEMA,
        TISSUE_POLICY_SCHEMA,
        VOLUME_POLICY_SCHEMA,
        CELLPOSE_POLICY_SCHEMA,
        TABLE_POLICY_SCHEMA,
    }
)
PERMISSION_MODES = frozenset({"inspect_only", "ask_approval", "full_access"})
MAX_POLICY_BYTES = 1024 * 1024
DISCLOSURES = frozenset(
    {"geometry", "source_names", "previews", "measurements", "provenance", "agent_metadata"}
)
OPERATIONS = frozenset(
    {
        "analysis_context",
        "inspect_source",
        "validate_recipe",
        "preview_recipe",
        "submit_recipe",
        "job_status",
        "cancel_job",
        "result",
        "result_view",
        "export_result",
    }
)
LEGACY_OPERATIONS = OPERATIONS
VISION_OPERATIONS = frozenset(
    {"source_image", "source_display", "set_source_display", "export_vision_handoff"}
)
OPERATIONS = LEGACY_OPERATIONS | VISION_OPERATIONS
VOLUME_OPERATIONS = frozenset(
    {
        "volume_view",
        "set_volume_view",
        "volume_view_image",
        "volume_view_request_status",
        "cancel_volume_view_request",
    }
)
STUDY_OPERATIONS = frozenset(
    {
        "review_result",
        "review_history",
        "study_results",
        "validate_action",
        "inspect_action",
        "submit_action",
        "workflow_graph_inspect",
        "workflow_graph_control",
        "agent_task_read",
        "agent_task_write",
        "request_model_setup",
    }
)
_TOP_LEVEL_KEYS = {
    "schema",
    "project",
    "sources",
    "recipes",
    "operations",
    "model_packages",
    "runtimes",
    "export",
    "limits",
    "disclosures",
}
_RUNTIME_KEYS = {
    "engine",
    "numpy",
    "scipy",
    "scikit_image",
    "backend",
    "resolved_device",
}


def _exact_keys(value: Any, expected: set[str], label: str) -> dict[str, Any]:
    if not isinstance(value, dict) or set(value) != expected:
        raise ValueError(f"{label} must contain exactly: {', '.join(sorted(expected))}")
    return value


def _integer(value: Any, label: str, minimum: int, maximum: int) -> int:
    if isinstance(value, bool) or not isinstance(value, int) or not minimum <= value <= maximum:
        raise ValueError(f"{label} must be an integer from {minimum} to {maximum}")
    return value


def _sha256(value: Any, label: str) -> str:
    if (
        not isinstance(value, str)
        or len(value) != 64
        or any(character not in "0123456789abcdef" for character in value)
    ):
        raise ValueError(f"{label} must be a lowercase SHA-256 digest")
    return value


def _text(value: Any, label: str, maximum: int = 256) -> str:
    if not isinstance(value, str) or not value or len(value) > maximum:
        raise ValueError(f"{label} must be non-empty text of at most {maximum} characters")
    if any(ord(character) < 32 for character in value):
        raise ValueError(f"{label} contains control characters")
    return value


def table_only_grants() -> dict[str, Any]:
    """The complete authority of a v10 policy, independent of study presets."""
    return {
        "permission_mode": "inspect_only",
        "operations": ["inspect_action", "validate_action"],
        "actions": [TABLE_ACTION],
        "disclosures": ["measurements"],
        "sources": [],
        "recipes": [],
        "model_packages": [],
        "runtimes": [],
        "export": None,
        "remote_grants": [],
        "experimental_recipes": [],
    }


def boundary_grants() -> dict[str, Any]:
    """No source, recipe, export or general action access."""
    return {**table_only_grants(), "actions": [BOUNDARY_ACTION]}


def instrument_grants() -> dict[str, Any]:
    return {**table_only_grants(), "actions": [INSTRUMENT_ACTION]}


def plate_assay_grants() -> dict[str, Any]:
    return {**table_only_grants(), "actions": [PLATE_ASSAY_ACTION]}


def check_instrument_pin(pin: Any, *, scope: str | None = None) -> None:
    fields = {"sha256", "revision", "view_sha256"}
    if scope is not None:
        fields.add("scope")
    _exact_keys(pin, fields, "saved instrument view")
    if scope is not None and (
        scope not in ("plate-groups", "plate-assay") or pin["scope"] != scope
    ):
        raise ValueError("Choose only the granted saved plate result")
    _sha256(pin["sha256"], "run hash")
    _integer(pin["revision"], "saved run revision", 1, 2**53 - 1)
    _sha256(pin["view_sha256"], "view hash")


def _validate_delegation(value: Any, *, record_schema=None) -> dict[str, Any]:
    grant = _exact_keys(value, {"id", "client_id", "expires_at", "result_scope"}, "delegation")
    checked_id(grant["id"])
    _text(grant["client_id"], "declared client identity")
    if record_schema in INSTRUMENT_SCHEMAS:
        expected = INSTRUMENT_SCHEMAS[record_schema]
        if (
            grant["client_id"] != "other"
            or grant["result_scope"] != expected
            or not grant["expires_at"]
        ):
            raise ValueError("Instrument access requires one expiring saved view grant")
    elif record_schema == BOUNDARY_SCHEMA:
        if grant["result_scope"] != "boundary-counts" or not grant["expires_at"]:
            raise ValueError("Boundary counts require one expiring comparison grant")
    elif record_schema == TABLE_ONLY_SCHEMA:
        if grant["result_scope"] != "saved-table":
            raise ValueError("Table-only access must be scoped to one saved table")
    elif grant["result_scope"] not in ("pinned-recipes", "granted-sources"):
        raise ValueError("Choose pinned-recipes or granted-sources for result access")
    expires = grant["expires_at"]
    if expires is not None:
        try:
            deadline = datetime.fromisoformat(_text(expires, "delegation expiry", 64))
        except ValueError as exc:
            raise ValueError("Delegation expiry must be an ISO timestamp with a timezone") from exc
        if deadline.tzinfo is None:
            raise ValueError("Delegation expiry must include a timezone")
        now = datetime.now(UTC)
        if record_schema in INSTRUMENT_SCHEMAS and deadline > now + timedelta(hours=1):
            raise ValueError("Share a saved instrument view for up to one hour")
        if deadline <= now:
            raise PermissionError("The study delegation has expired")
    return grant


def _unique_integers(value: Any, label: str, maximum: int = 1_000_000) -> tuple[int, ...]:
    if not isinstance(value, list) or not value or len(value) > 4096:
        raise ValueError(f"{label} must be a non-empty bounded integer list")
    checked = tuple(_integer(item, label, 0, maximum) for item in value)
    if tuple(sorted(set(checked))) != checked:
        raise ValueError(f"{label} must be sorted and contain no duplicates")
    return checked


def _directory_id(path: Path) -> tuple[int, int]:
    if os.name == "nt":
        from .windows_files import directory

        # Never resolve a junction before checking the user's exact grant.
        with directory(path) as pinned:
            details = os.fstat(pinned.fd)
    else:
        details = path.lstat()
    if not stat.S_ISDIR(details.st_mode):
        raise ValueError("The authorized path must be a plain directory")
    return details.st_dev, details.st_ino


def _same_directory(path: Path, expected: tuple[int, int] | None) -> bool:
    try:
        return _directory_id(path) == expected
    except (OSError, ValueError):
        return False


def _plain_directory(value: Any, label: str) -> tuple[Path, tuple[int, int]]:
    path = Path(_text(value, label, 4096)).expanduser()
    if not path.is_absolute():
        raise ValueError(f"{label} must be an existing absolute plain directory")
    if os.name != "nt":
        if path.is_symlink() or not path.is_dir():
            raise ValueError(f"{label} must be an existing absolute plain directory")
        path = path.resolve(strict=True)
    return path, _directory_id(path)


class MissingPolicyFile(ValueError):
    public_message = "The agent policy file is no longer available."


def _read_plain_policy(path: Path) -> tuple[bytes, tuple[int, int]]:
    if not path.is_absolute():
        raise ValueError("Policy path must be absolute")
    flags = os.O_RDONLY | getattr(os, "O_CLOEXEC", 0) | getattr(os, "O_NOFOLLOW", 0)
    try:
        if os.name == "nt":
            from .windows_files import open_path

            descriptor = open_path(path)
        else:
            descriptor = os.open(path, flags | getattr(os, "O_NONBLOCK", 0))
    except FileNotFoundError as exc:
        raise MissingPolicyFile("Policy must be an accessible plain file") from exc
    except OSError as exc:
        raise ValueError("Policy must be an accessible plain file") from exc
    try:
        before = os.fstat(descriptor)
        if not stat.S_ISREG(before.st_mode) or before.st_nlink != 1:
            raise ValueError("Policy must be one plain, non-linked file")
        if os.name == "nt":
            from .windows_files import check_confidential

            check_confidential(descriptor)
        elif stat.S_IMODE(before.st_mode) != 0o600:
            raise ValueError("Policy file permissions must be 0600")
        if hasattr(os, "getuid") and before.st_uid != os.getuid():
            raise ValueError("Policy file must be owned by the current user")
        if before.st_size > MAX_POLICY_BYTES:
            raise ValueError("Policy exceeds the 1 MiB limit")
        chunks: list[bytes] = []
        remaining = MAX_POLICY_BYTES + 1
        while remaining:
            chunk = os.read(descriptor, min(65536, remaining))
            if not chunk:
                break
            chunks.append(chunk)
            remaining -= len(chunk)
        data = b"".join(chunks)
        after = os.fstat(descriptor)
        if len(data) > MAX_POLICY_BYTES or (
            before.st_dev,
            before.st_ino,
            before.st_size,
            before.st_mtime_ns,
        ) != (after.st_dev, after.st_ino, after.st_size, after.st_mtime_ns):
            raise ValueError("Policy changed while it was being read")
        current = local_io_path(path).lstat()
        if (current.st_dev, current.st_ino) != (after.st_dev, after.st_ino):
            raise ValueError("Policy path changed while it was being read")
        return data, (after.st_dev, after.st_ino)
    finally:
        os.close(descriptor)


@dataclass(frozen=True)
class SourceGrant:
    source_id: str
    sha256: str
    crop: tuple[int, int, int, int]
    t: tuple[int, ...]
    c: tuple[int, ...]
    z: tuple[int, ...]
    level: tuple[int, ...]
    measurement_channels: tuple[int, ...]

    def allows(self, selection: dict[str, Any], measurements: list[int]) -> bool:
        x, y, width, height = self.crop
        selected_x = selection.get("x")
        selected_y = selection.get("y")
        selected_width = selection.get("width")
        selected_height = selection.get("height")
        if not all(
            isinstance(item, int) and not isinstance(item, bool)
            for item in (selected_x, selected_y, selected_width, selected_height)
        ):
            return False
        if (
            selected_x < x
            or selected_y < y
            or selected_width < 1
            or selected_height < 1
            or selected_x + selected_width > x + width
            or selected_y + selected_height > y + height
        ):
            return False
        if selection.get("t") not in self.t or selection.get("c") not in self.c:
            return False
        if selection.get("level") not in self.level or selection.get("z") not in self.z:
            return False
        z_stop = selection.get("z_stop")
        if z_stop is not None:
            if not isinstance(z_stop, int) or isinstance(z_stop, bool):
                return False
            if z_stop <= selection["z"] or any(
                plane not in self.z for plane in range(selection["z"], z_stop)
            ):
                return False
        return all(channel in self.measurement_channels for channel in measurements)


@dataclass(frozen=True)
class RecipeGrant:
    sha256: str
    preview: bool
    run: bool


@dataclass(frozen=True)
class AgentPolicy:
    path: Path
    content_sha256: str
    file_identity: tuple[int, int]
    project_path: Path
    project_directory_identity: tuple[int, int]
    project_id: str
    sources: dict[str, SourceGrant]
    recipes: dict[str, RecipeGrant]
    operations: frozenset[str]
    model_packages: tuple[tuple[str, str], ...]
    runtimes: tuple[dict[str, str], ...]
    export_root: Path | None
    export_root_identity: tuple[int, int] | None
    export_filenames: frozenset[str]
    cpu_seconds: int
    memory_bytes: int
    concurrency: int
    disclosures: frozenset[str]
    remote_grants: dict[str, dict[str, Any]] = field(default_factory=dict)
    schema: str = POLICY_SCHEMA
    experimental_recipes: dict[str, dict[str, Any]] = field(default_factory=dict)
    delegation: dict[str, Any] | None = None
    actions: frozenset[str] = field(default_factory=frozenset)
    export_new_names: bool = False
    permission_mode: str | None = None
    tissue_outputs: tuple[dict[str, Any], ...] | None = None
    volume_views: dict[str, Any] | None = None
    saved_table_sha256: str | None = None
    boundary_sha256: str | None = None
    instrument_view: dict[str, Any] | None = None
    cellpose_scope: dict[str, Any] | None = None

    @property
    def remote_tools(self) -> frozenset[str]:
        """Discovery only. Each call still authorizes its own exact grant key."""
        return frozenset(
            f"remote_{operation}"
            for grant in self.remote_grants.values()
            for operation in grant["operations"]
        )

    @property
    def table_only(self) -> bool:
        return self.schema == TABLE_ONLY_SCHEMA

    @property
    def boundary_only(self) -> bool:
        return self.schema == BOUNDARY_SCHEMA

    @property
    def instrument_only(self) -> bool:
        return self.schema in INSTRUMENT_SCHEMAS

    @property
    def record_only(self) -> bool:
        return self.schema in RECORD_SCHEMAS

    def check_delegation(self) -> None:
        if self.delegation is not None:
            _validate_delegation(self.delegation, record_schema=self.schema)

    def recheck(self) -> None:
        self.check_delegation()
        encoded, identity = _read_plain_policy(self.path)
        if (
            identity != self.file_identity
            or hashlib.sha256(encoded).hexdigest() != self.content_sha256
        ):
            raise PermissionError("The pinned policy was changed or replaced; restart is required")
        if not _same_directory(self.project_path, self.project_directory_identity):
            raise PermissionError("The authorized project directory changed")
        if ResearchProject._policy_project_id(self.project_path) != self.project_id:
            raise PermissionError("The policy project identity no longer matches")
        if self.export_root is not None and not _same_directory(
            self.export_root, self.export_root_identity
        ):
            raise PermissionError("The authorized export root changed")

    def require_operation(self, operation: str) -> None:
        if operation not in self.operations:
            raise PermissionError("The pinned policy does not allow this operation")

    def allows_export_name(self, filename: Any) -> bool:
        try:
            checked = _text(filename, "export filename", 80)
        except ValueError:
            return False
        return (
            self.export_root is not None
            and checked not in {".", ".."}
            and not any(character in checked for character in ("/", "\\"))
            and (checked in self.export_filenames or self.export_new_names)
        )

    def require_disclosure(self, category: str) -> None:
        if category not in self.disclosures:
            raise PermissionError(f"The pinned policy does not allow {category} disclosure")

    def require_runtime(self, runtime: dict[str, Any]) -> None:
        identity = {key: runtime.get(key) for key in _RUNTIME_KEYS}
        if identity not in self.runtimes:
            raise PermissionError("The active analysis runtime is outside the pinned policy")

    def require_model(self, model: dict[str, Any] | None) -> None:
        if model is None:
            return
        if not isinstance(model, dict):
            raise PermissionError("The result model identity is outside the pinned policy")
        if model.get("schema_version") == "loci.model-package/1":
            from .research_models import is_verified_agent_model_package

            if not is_verified_agent_model_package(model):
                raise PermissionError("The result model identity is outside the pinned policy")
            identity = (model.get("id"), model.get("package_sha256"))
        else:
            package_id = model.get("package_id", model.get("id", model.get("artifact_id")))
            identity = (package_id, model.get("sha256"))
        if identity not in self.model_packages:
            raise PermissionError("The result model identity is outside the pinned policy")

    def source_grant(self, project: ResearchProject, source_id: str) -> SourceGrant:
        grant = self.sources.get(checked_id(source_id))
        if grant is None:
            raise PermissionError("The source identity is outside the pinned policy")
        source = project.source(source_id, verify=True)
        if source["sha256"] != grant.sha256:
            raise PermissionError("The source identity is outside the pinned policy")
        return grant

    def require_tissue_output(self, request: dict[str, Any]) -> None:
        # Earlier policies intentionally grant outputs within their source crop.
        # A v6 output list is separate authority from the full-context read grant.
        if self.tissue_outputs is not None and not any(
            request["source_id"] == grant["source_id"]
            and request["source_sha256"] == grant["source_sha256"]
            and request["output_selection"] == grant["output_selection"]
            for grant in self.tissue_outputs
        ):
            raise PermissionError("The exact tissue output selection is outside the pinned policy")


def _validate_tissue_outputs(document, project, sources):
    from .research_tissue_models import _selection

    outputs = document["tissue_outputs"]
    if not isinstance(outputs, list):
        raise ValueError("Tissue outputs must be an explicit list")
    identities = set()
    for item in outputs:
        value = _exact_keys(
            item, {"source_id", "source_sha256", "output_selection"}, "tissue output grant"
        )
        source_id = checked_id(value["source_id"])
        digest = _sha256(value["source_sha256"], "tissue output source SHA-256")
        selection = _selection(value["output_selection"])
        grant = sources.get(source_id)
        if grant is None or digest != grant.sha256 or not grant.allows(selection, []):
            raise ValueError("Tissue output grant is outside its exact source grant")
        source = project.source(source_id)
        metadata = source.get("metadata", {})
        dimensions = metadata.get("dimensions", {})
        if (
            source.get("source_kind") != "native"
            or metadata.get("sample_semantics") not in {"RGB", "RGBA"}
            or any(type(dimensions.get(axis)) is not int for axis in ("x", "y", "z", "t"))
            or selection["x"] + selection["width"] > dimensions["x"]
            or selection["y"] + selection["height"] > dimensions["y"]
            or selection["z"] >= dimensions["z"]
            or selection["t"] >= dimensions["t"]
        ):
            raise ValueError("Tissue output grant exceeds its registered native RGB source")
        identity = canonical_json(value)
        if identity in identities:
            raise ValueError("Tissue output grants must be unique")
        identities.add(identity)


def _validated_document(
    document: Any,
) -> tuple[
    dict[str, SourceGrant],
    dict[str, RecipeGrant],
    Path,
    tuple[int, int],
    Path | None,
    tuple[int, int] | None,
    frozenset[str],
]:
    instrument = isinstance(document, dict) and document.get("schema") in INSTRUMENT_SCHEMAS
    v11 = isinstance(document, dict) and document.get("schema") == BOUNDARY_SCHEMA
    v10 = isinstance(document, dict) and document.get("schema") == TABLE_ONLY_SCHEMA
    v9 = isinstance(document, dict) and document.get("schema") == TABLE_POLICY_SCHEMA
    v8 = isinstance(document, dict) and (
        document.get("schema") == CELLPOSE_POLICY_SCHEMA or (v9 and "cellpose_scope" in document)
    )
    v7 = isinstance(document, dict) and (
        document.get("schema") == VOLUME_POLICY_SCHEMA
        or ((v8 or v9) and "volume_views" in document)
    )
    v6 = isinstance(document, dict) and (
        document.get("schema") == TISSUE_POLICY_SCHEMA
        or ((v7 or v8 or v9) and "tissue_outputs" in document)
    )
    v5 = isinstance(document, dict) and (
        document.get("schema") == SESSION_POLICY_SCHEMA
        or ((v6 or v7 or v8 or v9) and "permission_mode" in document)
    )
    v4 = isinstance(document, dict) and (
        document.get("schema") == STUDY_POLICY_SCHEMA
        or ((v5 or v6 or v7 or v8 or v9) and "delegation" in document)
    )
    v3 = isinstance(document, dict) and (
        document.get("schema") in {VISION_POLICY_SCHEMA, STUDY_POLICY_SCHEMA}
        or ((v5 or v6 or v7 or v8 or v9) and ("experimental_recipes" in document or v4))
    )
    v2 = isinstance(document, dict) and (
        document.get("schema")
        in {
            REMOTE_POLICY_SCHEMA,
            VISION_POLICY_SCHEMA,
            STUDY_POLICY_SCHEMA,
        }
        or ((v5 or v6 or v7 or v8 or v9) and ("remote_grants" in document or v3))
    )
    extra = (
        ({"remote_grants"} if v2 else set())
        | ({"experimental_recipes"} if v3 else set())
        | ({"delegation", "actions"} if v4 else set())
        | ({"permission_mode"} if v5 else set())
        | ({"tissue_outputs"} if v6 else set())
        | ({"volume_views"} if v7 else set())
        | ({"cellpose_scope"} if v8 else set())
        | ({"saved_table_sha256"} if v9 else set())
    )
    if v10 or v11 or instrument:
        grants, pin = {
            TABLE_ONLY_SCHEMA: (table_only_grants, "saved_table_sha256"),
            BOUNDARY_SCHEMA: (boundary_grants, "boundary_sha256"),
            INSTRUMENT_SCHEMA: (instrument_grants, "instrument_view"),
            PLATE_GROUPS_SCHEMA: (instrument_grants, "instrument_view"),
            PLATE_ASSAY_SCHEMA: (plate_assay_grants, "instrument_view"),
        }[document["schema"]]
        grants = grants()
        extra = set(grants) | {"delegation", pin}
    root = _exact_keys(document, _TOP_LEVEL_KEYS | extra, "policy")
    if v10 or v11 or instrument:
        if any(root[key] != expected for key, expected in grants.items()):
            raise ValueError("A single-record policy cannot grant additional access")
        _validate_delegation(root["delegation"], record_schema=root["schema"])
        if instrument:
            scope = (
                None if root["schema"] == INSTRUMENT_SCHEMA else INSTRUMENT_SCHEMAS[root["schema"]]
            )
            check_instrument_pin(root["instrument_view"], scope=scope)
        if v11:
            _sha256(root["boundary_sha256"], "comparison hash")
    elif root["schema"] not in {POLICY_SCHEMA, REMOTE_POLICY_SCHEMA, *VISION_POLICY_SCHEMAS}:
        raise ValueError("Unsupported policy schema")
    if v9 or v10:
        _sha256(root["saved_table_sha256"], "saved table hash")
    if v9 and not v4:
        raise ValueError("Cells access requires delegated source access")
    if v5 and root["permission_mode"] not in PERMISSION_MODES:
        raise ValueError("Policy permission mode must be inspect_only, ask_approval or full_access")
    if v7:
        from .volume_view_state import PATCH_GROUPS

        grant = _exact_keys(
            root["volume_views"], {"read", "write", "image", "fields"}, "volume view grant"
        )
        if any(type(grant[k]) is not bool for k in ("read", "write", "image")):
            raise ValueError("Volume view grants must be explicit booleans")
        if (
            not isinstance(grant["fields"], list)
            or any(not isinstance(k, str) for k in grant["fields"])
            or len(grant["fields"]) != len(set(grant["fields"]))
            or not set(grant["fields"]) <= PATCH_GROUPS
        ):
            raise ValueError("Volume write fields must be unique supported scene groups")
        if (grant["write"] or grant["image"]) and not grant["read"]:
            raise ValueError("Volume write/image access requires explicit read access")
        if bool(grant["fields"]) != grant["write"]:
            raise ValueError("Volume write access requires explicit field grants")
    project_value = _exact_keys(root["project"], {"path", "id"}, "policy project")
    project_path, project_identity = _plain_directory(project_value["path"], "project path")
    project_id = checked_id(project_value["id"])
    project = ResearchProject(project_path)
    if project.meta["project_id"] != project_id:
        raise ValueError("Policy project identity does not match the selected study")

    if not isinstance(root["sources"], list) or (
        not root["sources"] and not (v10 or v11 or instrument)
    ):
        raise ValueError("Policy requires at least one explicit source grant")
    sources: dict[str, SourceGrant] = {}
    for item in root["sources"]:
        value = _exact_keys(
            item,
            {"id", "sha256", "crop", "t", "c", "z", "level", "measurement_channels"},
            "source grant",
        )
        source_id = checked_id(value["id"])
        crop_value = _exact_keys(value["crop"], {"x", "y", "width", "height"}, "source crop")
        crop = (
            _integer(crop_value["x"], "crop x", 0, 2**31 - 1),
            _integer(crop_value["y"], "crop y", 0, 2**31 - 1),
            _integer(crop_value["width"], "crop width", 1, 2**31 - 1),
            _integer(crop_value["height"], "crop height", 1, 2**31 - 1),
        )
        if source_id in sources:
            raise ValueError("Policy source grants must be unique")
        source = project.source(source_id)
        digest = _sha256(value["sha256"], "source SHA-256")
        if source["sha256"] != digest:
            raise ValueError("Policy source fingerprint does not match the study")
        sources[source_id] = SourceGrant(
            source_id,
            digest,
            crop,
            _unique_integers(value["t"], "allowed T indices"),
            _unique_integers(value["c"], "allowed C indices"),
            _unique_integers(value["z"], "allowed Z indices"),
            _unique_integers(value["level"], "allowed pyramid levels"),
            _unique_integers(value["measurement_channels"], "allowed measurement channels"),
        )

    if not isinstance(root["recipes"], list) or len(root["recipes"]) > 4096:
        raise ValueError("Policy recipes must be a bounded list")
    recipes: dict[str, RecipeGrant] = {}
    for item in root["recipes"]:
        value = _exact_keys(item, {"sha256", "preview", "run"}, "recipe grant")
        digest = _sha256(value["sha256"], "recipe SHA-256")
        if not isinstance(value["preview"], bool) or not isinstance(value["run"], bool):
            raise ValueError("Recipe preview and run grants must be boolean")
        if digest in recipes:
            raise ValueError("Policy recipe grants must be unique")
        recipes[digest] = RecipeGrant(digest, value["preview"], value["run"])

    if not isinstance(root["operations"], list) or len(set(root["operations"])) != len(
        root["operations"]
    ):
        raise ValueError("Policy operations must be a unique list")
    operations = frozenset(root["operations"])
    supported_operations = (
        (OPERATIONS | STUDY_OPERATIONS)
        if v4 or v10 or v11 or instrument
        else OPERATIONS
        if v3 or v7
        else LEGACY_OPERATIONS
    )
    if v7:
        supported_operations |= VOLUME_OPERATIONS
    if not operations <= supported_operations:
        raise ValueError("Policy contains an unsupported agent operation")

    if not isinstance(root["model_packages"], list) or len(root["model_packages"]) > 256:
        raise ValueError("Model package scope must be a bounded list")
    packages: list[tuple[str, str]] = []
    for item in root["model_packages"]:
        value = _exact_keys(item, {"id", "sha256"}, "model package identity")
        packages.append(
            (
                _text(value["id"], "model package identity"),
                _sha256(value["sha256"], "model SHA-256"),
            )
        )
    if len(set(packages)) != len(packages) or len({item[0] for item in packages}) != len(packages):
        raise ValueError("Model package identities must be unique")

    if not isinstance(root["runtimes"], list) or len(root["runtimes"]) > 64:
        raise ValueError("Runtime scope must be a bounded list")
    runtimes: list[dict[str, str]] = []
    for item in root["runtimes"]:
        value = _exact_keys(item, _RUNTIME_KEYS, "runtime identity")
        runtimes.append({key: _text(value[key], f"runtime {key}") for key in _RUNTIME_KEYS})
    if len({canonical_json(value) for value in runtimes}) != len(runtimes):
        raise ValueError("Runtime identities must be unique")

    export_value = root["export"]
    export_root: Path | None = None
    export_identity: tuple[int, int] | None = None
    if export_value is not None:
        value = _exact_keys(
            export_value,
            {"root", "filenames"} | ({"filename_mode"} if v4 else set()),
            "export grant",
        )
        export_root, export_identity = _plain_directory(value["root"], "export root")
        mode = value.get("filename_mode", "listed")
        if mode not in {"listed", "directory"}:
            raise ValueError("Export filename mode must be listed or directory")
        if not isinstance(value["filenames"], list) or not value["filenames"] and mode == "listed":
            raise ValueError("Export grant requires explicit filenames")
        checked_names = []
        for filename in value["filenames"]:
            checked = _text(filename, "export filename", 80)
            if Path(checked).name != checked or "\\" in checked or checked in {".", ".."}:
                raise ValueError("Export filenames must be single safe path components")
            checked_names.append(checked)
        if len(set(checked_names)) != len(checked_names):
            raise ValueError("Export filenames must be unique")

    limits = _exact_keys(root["limits"], {"cpu_seconds", "memory_bytes", "concurrency"}, "limits")
    _integer(limits["cpu_seconds"], "CPU seconds", 1, 86_400)
    _integer(limits["memory_bytes"], "memory bytes", 64 * 1024**2, 8 * 1024**3)
    _integer(limits["concurrency"], "concurrency", 1, 64)

    if not isinstance(root["disclosures"], list) or len(set(root["disclosures"])) != len(
        root["disclosures"]
    ):
        raise ValueError("Policy disclosures must be a unique list")
    disclosures = frozenset(root["disclosures"])
    if not disclosures <= DISCLOSURES:
        raise ValueError("Policy contains an unsupported disclosure category")
    if v4:
        _validate_delegation(root["delegation"])
        from .research_action_registry import ACTION_NAMES

        actions = root["actions"]
        if (
            not isinstance(actions, list)
            or any(not isinstance(item, str) for item in actions)
            or len(set(actions)) != len(actions)
            or not set(actions) <= ACTION_NAMES
        ):
            raise ValueError("Study action grants must name unique supported actions")
        if v9 != (TABLE_ACTION in actions):
            raise ValueError("Cells access requires one explicit saved table grant")
        if actions and (
            root["delegation"]["result_scope"] != "granted-sources"
            or not disclosures >= DISCLOSURES
        ):
            raise ValueError(
                "Research actions require granted-sources scope and all response disclosures"
            )
        if operations & STUDY_OPERATIONS and "agent_metadata" not in disclosures:
            raise ValueError("Delegated review requires explicit agent_metadata disclosure")
    if v2:
        from .agent_remote import validate_grants

        validate_grants(project, root, sources, recipes)
    if v3:
        from .agent_experiments import validate_templates

        validate_templates(project, root, sources)
    if v8:
        from .agent_cellpose import validate_model_scope

        if not v4 or root["delegation"]["result_scope"] != "granted-sources":
            raise ValueError("Cellpose scope requires delegated study sources")
        validate_model_scope(project, root["cellpose_scope"], sources, packages)
    if v6:
        _validate_tissue_outputs(root, project, sources)
    return (
        sources,
        recipes,
        project_path,
        project_identity,
        export_root,
        export_identity,
        disclosures,
    )


def load_policy(path: str | Path) -> AgentPolicy:
    policy_path = Path(path).expanduser()
    if not policy_path.is_absolute():
        raise ValueError("Policy path must be absolute")
    encoded, identity = _read_plain_policy(policy_path)
    try:
        document = parse_json(encoded.decode("utf-8"))
    except (UnicodeDecodeError, ValueError) as exc:
        raise ValueError("Policy must be strict UTF-8 JSON") from exc
    (
        sources,
        recipes,
        project_path,
        project_identity,
        export_root,
        export_root_identity,
        disclosures,
    ) = _validated_document(document)
    project_value = document["project"]
    limits = document["limits"]
    return AgentPolicy(
        path=policy_path,
        content_sha256=hashlib.sha256(encoded).hexdigest(),
        file_identity=identity,
        project_path=project_path,
        project_directory_identity=project_identity,
        project_id=project_value["id"],
        sources=sources,
        recipes=recipes,
        operations=frozenset(document["operations"]),
        model_packages=tuple(
            (value["id"], value["sha256"]) for value in document["model_packages"]
        ),
        runtimes=tuple(document["runtimes"]),
        export_root=export_root,
        export_root_identity=export_root_identity,
        export_filenames=frozenset(
            [] if document["export"] is None else document["export"]["filenames"]
        ),
        cpu_seconds=limits["cpu_seconds"],
        memory_bytes=limits["memory_bytes"],
        concurrency=limits["concurrency"],
        disclosures=disclosures,
        remote_grants={item["key"]: item for item in document.get("remote_grants", [])},
        schema=document["schema"],
        experimental_recipes={
            item["key"]: item for item in document.get("experimental_recipes", [])
        },
        delegation=document.get("delegation"),
        actions=frozenset(document.get("actions", [])),
        export_new_names=document["export"] is not None
        and document["export"].get("filename_mode") == "directory",
        permission_mode=document.get("permission_mode"),
        tissue_outputs=tuple(document["tissue_outputs"]) if "tissue_outputs" in document else None,
        volume_views=document.get("volume_views"),
        saved_table_sha256=document.get("saved_table_sha256"),
        boundary_sha256=document.get("boundary_sha256"),
        instrument_view=document.get("instrument_view"),
        cellpose_scope=document.get("cellpose_scope"),
    )


def _write_posix_policy(destination: Path, encoded: bytes) -> Path:
    parent = destination.parent.resolve(strict=True)
    target = parent / destination.name
    if target.is_symlink() or (target.exists() and not target.is_file()):
        raise ValueError("Policy destination must be absent or a plain file")
    descriptor, temporary_name = tempfile.mkstemp(prefix=".loci-policy-", dir=parent)
    temporary = Path(temporary_name)
    try:
        os.fchmod(descriptor, 0o600)
        with os.fdopen(descriptor, "wb") as stream:
            descriptor = -1
            stream.write(encoded)
            stream.flush()
            os.fsync(stream.fileno())
        os.replace(temporary, target)
        _fsync_directory(parent)
    finally:
        if descriptor >= 0:
            os.close(descriptor)
        if temporary.exists():
            temporary.unlink()
    return target


def write_policy(
    path: str | Path, project: str | Path | ResearchProject, specification: dict[str, Any]
) -> dict[str, Any]:
    """Atomically write a human-supplied policy specification as a private file."""
    study = project if isinstance(project, ResearchProject) else ResearchProject(project)
    instrument = isinstance(specification, dict) and "instrument_view" in specification
    v11 = isinstance(specification, dict) and "boundary_sha256" in specification
    v9 = isinstance(specification, dict) and "saved_table_sha256" in specification
    v10 = (
        v9
        and isinstance(specification.get("delegation"), dict)
        and specification["delegation"].get("result_scope") == "saved-table"
    )
    v8 = isinstance(specification, dict) and "cellpose_scope" in specification
    v7 = isinstance(specification, dict) and "volume_views" in specification
    v6 = isinstance(specification, dict) and "tissue_outputs" in specification
    v5 = isinstance(specification, dict) and "permission_mode" in specification
    v4 = isinstance(specification, dict) and "delegation" in specification
    v3 = isinstance(specification, dict) and ("experimental_recipes" in specification or v4)
    v2 = isinstance(specification, dict) and ("remote_grants" in specification or v3)
    expected = (
        (_TOP_LEVEL_KEYS - {"schema", "project"})
        | ({"remote_grants"} if v2 else set())
        | ({"experimental_recipes"} if v3 else set())
        | ({"delegation"} if v4 else set())
        | ({"actions"} if v4 and "actions" in specification else set())
        | ({"permission_mode"} if v5 else set())
        | ({"tissue_outputs"} if v6 else set())
        | ({"volume_views"} if v7 else set())
        | ({"cellpose_scope"} if v8 else set())
        | ({"saved_table_sha256"} if v9 else set())
    )
    if instrument:
        expected = set(instrument_grants()) | {"instrument_view", "delegation", "limits"}
        delegation = specification.get("delegation")
        scope = delegation.get("result_scope") if isinstance(delegation, dict) else None
        instrument_schema = next(
            (key for key, value in INSTRUMENT_SCHEMAS.items() if value == scope), None
        )
        if instrument_schema is None:
            raise ValueError("Choose one saved instrument view grant")
    elif v11:
        expected = set(boundary_grants()) | {"boundary_sha256", "delegation", "limits"}
    _exact_keys(specification, expected, "policy specification")
    document = {
        "schema": instrument_schema
        if instrument
        else BOUNDARY_SCHEMA
        if v11
        else TABLE_ONLY_SCHEMA
        if v10
        else TABLE_POLICY_SCHEMA
        if v9
        else CELLPOSE_POLICY_SCHEMA
        if v8
        else VOLUME_POLICY_SCHEMA
        if v7
        else TISSUE_POLICY_SCHEMA
        if v6
        else SESSION_POLICY_SCHEMA
        if v5
        else STUDY_POLICY_SCHEMA
        if v4
        else VISION_POLICY_SCHEMA
        if v3
        else REMOTE_POLICY_SCHEMA
        if v2
        else POLICY_SCHEMA,
        "project": {"path": str(study.root), "id": study.meta["project_id"]},
        **specification,
    }
    if v4 and not (v10 or v11 or instrument):
        document.setdefault("actions", [])
        if document["export"] is not None:
            document["export"] = {"filename_mode": "listed", **document["export"]}
    if v3 and not (v10 or v11 or instrument):
        from .agent_experiments import normalize_templates

        document["experimental_recipes"] = normalize_templates(
            study, document["experimental_recipes"]
        )
    _validated_document(document)
    if v2:
        from .research_remote import _load_run

        for grant in document["remote_grants"]:
            if _load_run(study, grant["request_key"])["data"]["state"] != "staged":
                raise PermissionError("New remote policies require a human-staged run")
    encoded = (canonical_json(document) + "\n").encode("utf-8")
    destination = Path(path).expanduser()
    if not destination.is_absolute():
        raise ValueError("Policy destination must be absolute")
    if os.name == "nt":
        from .windows_files import check_confidential, directory, staged_file

        validate_windows_path(destination)
        target = destination
        with (
            directory(target.parent) as parent,
            staged_file(
                parent.fd,
                target.name,
                replace=True,
                check=parent.verify,
                expected=(len(encoded), hashlib.sha256(encoded).hexdigest()),
            ) as fd,
        ):
            check_confidential(fd)
            with os.fdopen(fd, "wb", closefd=False) as stream:
                stream.write(encoded)
    else:
        target = _write_posix_policy(destination, encoded)
    loaded = load_policy(target)
    if loaded.content_sha256 != hashlib.sha256(encoded).hexdigest():
        raise ValueError("Policy changed during publication")
    return {
        "schema": document["schema"],
        "policy_sha256": loaded.content_sha256,
        "project_id": loaded.project_id,
        **(
            {"permission_mode": loaded.permission_mode}
            if loaded.permission_mode is not None
            else {}
        ),
    }
