"""Path-redacted recipe and study interchange.

Study archives contain canonical JSON records and content-addressed NPY arrays.
Version 3 may include explicitly selected CytAssist originals. Archives omit
source locators, managed model packages, remote
credentials, live method authority, SQLite files, or pickle data. Bounded controlled
method packages are retained as inert, validated bytes; import never executes them.
Import rebuilds the database instead of trusting an archived database.
"""

from __future__ import annotations

import hashlib
import os
import re
import shutil
import sqlite3
import stat
import struct
import tempfile
import zipfile
from contextlib import ExitStack, contextmanager, suppress
from dataclasses import asdict
from pathlib import Path, PurePosixPath
from typing import TYPE_CHECKING, Any

import numpy as np

from . import cytassist_portability as cyt_port
from . import indexed_portability as indexed
from .export import _fsync_directory, _rename_noreplace
from .file_fingerprint import _sha256_stream
from .research_project import (
    ARRAY_NAME_PATTERN,
    DEFAULT_DISK_BUDGET,
    MAX_ARTIFACT_BYTES,
    MAX_JSON_BYTES,
    SHA_PATTERN,
    ResearchProject,
    canonical_json,
    checked_id,
    checked_text,
    is_absolute_path_text,
    metadata_prefix_bounds,
    parse_json,
    timestamp,
)
from .research_recipe_guide import require_reusable_recipe
from .research_review import (
    MAX_REVIEW_EVENTS,
    REVIEW_SCHEMA,
    event_key,
    validate_review,
    validate_review_history,
)
from .working_result import _sha256_file_stable

if TYPE_CHECKING:
    from .workbench import Workbench

RECIPE_SCHEMA = "loci.recipe-interchange/v1"
PROJECT_SCHEMA = "loci.study-interchange/v1"
REVIEW_PROJECT_SCHEMA = "loci.study-interchange/v2"
MAX_ARCHIVE_MEMBERS = 4096
MAX_INDEXED_METADATA_BYTES = 32 << 20
MAX_ARCHIVE_BYTES = 32 * 1024**3
_RECORD_KINDS = frozenset(
    {
        "sample",
        "study_design",
        "recipe",
        "display",
        "channels",
        "annotations",
        "spotiflow_points",
        "organoidtracker_graph",
        "lineage_review",
        "organoidtracker_positions",
        "tracks",
        "selection",
        "policy",
        "model",
        "model_preview",
        "comparison",
        "workspace",
        "workflow",
        "workflow_run",
        "workflow_export",
        "population_group",
        "exploration",
        "intensity_report",
        "observation_table",
        "observation_population",
        "volume_regions",
        "volume_spheres",
        "observation_contrast",
        "boundary_comparison",
        "visium_region",
        "instrument_run",
        "observation_polygon",
        "observation_pca",
        "spatial_density_report",
        "wound_closure_report",
        "controlled_method",
        "cytassist_section",
        "cytassist_view",
        "cytassist_count",
    }
)
_MEMBER_PATTERN = re.compile(
    r"^(?:sources|results|jobs|reviews|review-history)/[a-f0-9]{32}\.json$"
    r"|^documents/[a-z][a-z0-9_-]{0,31}/[a-f0-9]{32}\.json$"
    r"|^cytassist-originals/[a-f0-9]{64}\.(?:png|csv|json|h5)$"
    r"|^indexes/[a-f0-9]{64}\.jsonl$"
    r"|^artifacts/[a-f0-9]{64}\.npy$"
)


def _sha256_bytes(value: bytes) -> str:
    return hashlib.sha256(value).hexdigest()


def _reject_absolute_strings(value: Any, location: str) -> None:
    if isinstance(value, str):
        # WindowsPath does not consider /Users/... absolute without a drive.
        if value.startswith("/") or is_absolute_path_text(value):
            raise ValueError(f"{location} contains an absolute path that cannot be interchanged")
    elif isinstance(value, list):
        for index, item in enumerate(value):
            _reject_absolute_strings(item, f"{location}[{index}]")
    elif isinstance(value, dict):
        for key, item in value.items():
            _reject_absolute_strings(item, f"{location}.{key}")


@contextmanager
def _windows_destination(target, label):
    from .windows_files import directory
    from .windows_paths import validate_windows_path

    validate_windows_path(target)
    with directory(target.parent) as parent:
        try:
            target.lstat()
        except FileNotFoundError:
            pass
        else:
            raise ValueError(f"{label} destination must be absent")
        # This preflight is for feedback only. Publication still refuses replacement.
        yield parent


@contextmanager
def _input_file(path):
    if os.name == "nt":
        from .windows_files import directory, open_regular

        with (
            directory(path.parent) as parent,
            os.fdopen(open_regular(parent.fd, path.name), "rb") as stream,
        ):
            yield stream
            if os.fstat(stream.fileno()).st_nlink != 1:
                raise ValueError("Interchange input acquired another link")
            parent.verify()
    else:
        with path.open("rb") as stream:
            yield stream


def _atomic_write(destination: str | Path, encoded: bytes) -> tuple[Path, str]:
    target = Path(destination).expanduser()
    if not target.is_absolute():
        raise ValueError("Interchange destination must be absolute")
    if os.name == "nt":
        from .windows_files import staged_file

        digest = _sha256_bytes(encoded)
        with (
            _windows_destination(target, "Interchange") as parent,
            staged_file(
                parent.fd, target.name, expected=(len(encoded), digest), check=parent.verify
            ) as fd,
            os.fdopen(fd, "wb", closefd=False) as stream,
        ):
            stream.write(encoded)
        return target, digest
    parent = target.parent.resolve(strict=True)
    target = parent / target.name
    if target.exists() or target.is_symlink():
        raise ValueError("Interchange destination must be absent")
    parent_identity = (parent.stat().st_dev, parent.stat().st_ino)
    descriptor, temporary = tempfile.mkstemp(prefix=".loci-interchange-", dir=parent)
    temporary_path = Path(temporary)
    try:
        with os.fdopen(descriptor, "wb") as stream:
            stream.write(encoded)
            stream.flush()
            os.fsync(stream.fileno())
        current = parent.stat()
        if (current.st_dev, current.st_ino) != parent_identity:
            raise ValueError("Interchange destination directory changed before publication")
        _rename_noreplace(temporary_path, target)
        _fsync_directory(parent)
    finally:
        with suppress(FileNotFoundError):
            temporary_path.unlink()
    return target, _sha256_bytes(encoded)


def _source_binding(source: dict[str, Any]) -> dict[str, Any]:
    return {
        "source_id": source["id"],
        "source_sha256": source["sha256"],
        "source_kind": source.get("source_kind", "native"),
        "name": source["name"],
    }


def _portable_recipe(validated: dict[str, Any]) -> tuple[dict[str, Any], dict[str, Any]]:
    require_reusable_recipe(validated["recipe"])
    recipe = {key: value for key, value in validated["recipe"].items() if key != "references"}
    bindings = {"primary": validated["source_id"]}
    portable_references = {}
    for role, reference in validated["recipe"].get("references", {}).items():
        bindings[role] = reference["source_id"]
        portable_references[role] = {
            "binding": role,
            "selection": reference["selection"],
        }
    if portable_references:
        recipe["references"] = portable_references
    template = {"selection": validated["selection"], "recipe": recipe}
    return template, bindings


def export_recipe(
    workbench: Workbench,
    recipe_id: str,
    source_id: str,
    destination: str | Path,
) -> dict[str, Any]:
    """Export one saved recipe as a source-role template, without source paths."""

    recipe_id = checked_id(recipe_id)
    documents = [item for item in workbench.project.documents("recipe") if item["id"] == recipe_id]
    if len(documents) != 1:
        raise ValueError("Saved recipe is not part of this study")
    document = documents[0]
    data = document.get("data")
    if not isinstance(data, dict):
        raise ValueError("Saved recipe record is invalid")
    allowed = {"name", "recipe", "selection", "recipe_sha256", "interchange"}
    if set(data) - allowed or "name" not in data or "recipe" not in data:
        raise ValueError("Saved recipe record contains unsupported fields")
    checked_text(data["name"], "Recipe name")
    validated = workbench.validate_recipe(
        {
            "source_id": checked_id(source_id),
            "selection": data.get("selection"),
            "recipe": data["recipe"],
        }
    )
    if data.get("recipe_sha256") not in {None, validated["recipe_sha256"]}:
        raise ValueError("Saved recipe digest is stale for its validated settings")
    template, role_ids = _portable_recipe(validated)
    bindings = {
        role: _source_binding(workbench.project.source(bound_id, verify=True))
        for role, bound_id in role_ids.items()
    }
    template_sha256 = _sha256_bytes(canonical_json(template).encode())
    package = {
        "schema": RECIPE_SCHEMA,
        "name": data["name"],
        "recipe_id": recipe_id,
        "recipe_revision": document["revision"],
        "template": template,
        "template_sha256": template_sha256,
        "original_bindings": bindings,
        "source_reuse": "explicit-role-remap-and-revalidation-required",
    }
    _reject_absolute_strings(package, "recipe package")
    encoded = (canonical_json(package) + "\n").encode()
    target, digest = _atomic_write(destination, encoded)
    return {
        "schema": RECIPE_SCHEMA,
        "export_name": target.name,
        "package_sha256": digest,
        "template_sha256": template_sha256,
        "roles": sorted(bindings),
    }


def _read_json_file(path: str | Path, maximum: int, expected_sha256: str | None) -> dict[str, Any]:
    source = Path(path).expanduser()
    if os.name == "nt":
        with _input_file(source) as stream:
            encoded = stream.read(maximum + 1)
            if len(encoded) > maximum:
                raise ValueError("Interchange JSON exceeds its byte bound")
            digest = _sha256_bytes(encoded)
            if expected_sha256 is not None and digest != expected_sha256:
                raise ValueError("Interchange JSON failed its expected SHA-256")
            stream.seek(0)
            if _sha256_stream(stream) != (digest, len(encoded)):
                raise ValueError("Interchange JSON changed while it was read")
    else:
        encoded = _read_plain_json(source, maximum, expected_sha256)
    try:
        return parse_json(encoded.decode("utf-8"))
    except UnicodeDecodeError as exc:
        raise ValueError("Interchange JSON is not valid UTF-8") from exc


def _read_plain_json(source, maximum, expected_sha256):
    if not source.is_absolute() or source.is_symlink() or not source.is_file():
        raise ValueError("Interchange input must be an explicitly selected plain file")
    try:
        digest, size = _sha256_file_stable(source, reject_symlink=True)
    except (OSError, RuntimeError, ValueError) as exc:
        raise ValueError("Interchange JSON is not a stable plain file") from exc
    if size > maximum:
        raise ValueError("Interchange JSON exceeds its byte bound")
    if expected_sha256 is not None and digest != expected_sha256:
        raise ValueError("Interchange JSON failed its expected SHA-256")
    before = source.lstat()
    flags = os.O_RDONLY | getattr(os, "O_CLOEXEC", 0) | getattr(os, "O_NOFOLLOW", 0)
    descriptor = os.open(source, flags)
    try:
        opened = os.fstat(descriptor)
        if (
            not stat.S_ISREG(opened.st_mode)
            or (opened.st_dev, opened.st_ino) != (before.st_dev, before.st_ino)
            or opened.st_size != size
        ):
            raise ValueError("Interchange JSON changed before it could be read")
        with os.fdopen(descriptor, "rb", closefd=False) as stream:
            encoded = stream.read(maximum + 1)
        after = os.fstat(descriptor)
        if (
            len(encoded) != size
            or len(encoded) > maximum
            or (after.st_dev, after.st_ino, after.st_size, after.st_mtime_ns)
            != (opened.st_dev, opened.st_ino, opened.st_size, opened.st_mtime_ns)
            or _sha256_bytes(encoded) != digest
        ):
            raise ValueError("Interchange JSON changed while it was read")
    finally:
        os.close(descriptor)
    try:
        stable_after = _sha256_file_stable(source, reject_symlink=True)
    except (OSError, RuntimeError, ValueError) as exc:
        raise ValueError("Interchange JSON changed after it was read") from exc
    if stable_after != (digest, size):
        raise ValueError("Interchange JSON changed after it was read")
    return encoded


def import_recipe(
    workbench: Workbench,
    package_path: str | Path,
    bindings: dict[str, str],
    *,
    recipe_id: str | None = None,
    expected_revision: int = 0,
    expected_package_sha256: str | None = None,
    require_exact_sources: bool = False,
) -> dict[str, Any]:
    """Bind a recipe template to explicit local source roles and revalidate it."""

    package = _read_json_file(package_path, MAX_JSON_BYTES, expected_package_sha256)
    required = {
        "schema",
        "name",
        "recipe_id",
        "recipe_revision",
        "template",
        "template_sha256",
        "original_bindings",
        "source_reuse",
    }
    if (
        not isinstance(package, dict)
        or set(package) != required
        or package["schema"] != RECIPE_SCHEMA
    ):
        raise ValueError("Recipe interchange schema or fields are unsupported")
    _reject_absolute_strings(package, "recipe package")
    checked_text(package["name"], "Recipe name")
    if (
        checked_id(package["recipe_id"]) != package["recipe_id"]
        or isinstance(package["recipe_revision"], bool)
        or not isinstance(package["recipe_revision"], int)
        or package["recipe_revision"] < 1
        or package["source_reuse"] != "explicit-role-remap-and-revalidation-required"
    ):
        raise ValueError("Recipe interchange identity or revision is invalid")
    original = package["original_bindings"]
    if not isinstance(bindings, dict):
        raise ValueError("Recipe source bindings must be an object")
    if not isinstance(original, dict) or "primary" not in original:
        raise ValueError("Recipe template requires an explicit primary source binding")
    if set(bindings) != set(original):
        raise ValueError("Map every declared recipe source role exactly once")
    template = package["template"]
    if (
        not isinstance(template, dict)
        or set(template) != {"selection", "recipe"}
        or _sha256_bytes(canonical_json(template).encode()) != package["template_sha256"]
    ):
        raise ValueError("Recipe template failed its canonical digest")
    local_sources: dict[str, dict[str, Any]] = {}
    for role, source_id in bindings.items():
        if not isinstance(role, str) or role not in {"primary", "flatfield", "darkfield"}:
            raise ValueError("Recipe source role is unsupported")
        original_binding = original[role]
        if not isinstance(original_binding, dict) or set(original_binding) != {
            "source_id",
            "source_sha256",
            "source_kind",
            "name",
        }:
            raise ValueError("Original recipe source binding is invalid")
        checked_id(original_binding["source_id"])
        if (
            not isinstance(original_binding["source_sha256"], str)
            or not SHA_PATTERN.fullmatch(original_binding["source_sha256"])
            or original_binding["source_kind"]
            not in {"native", "whole_slide", "ome_zarr", "medical"}
        ):
            raise ValueError("Original recipe source identity is invalid")
        checked_text(original_binding["name"], "Original source name")
        local = workbench.project.source(checked_id(source_id), verify=True)
        if require_exact_sources and (
            local["sha256"] != original_binding["source_sha256"]
            or local.get("source_kind", "native") != original_binding["source_kind"]
        ):
            raise ValueError("Exact recipe restoration requires the original source identity")
        local_sources[role] = local
    portable_recipe = template["recipe"]
    if not isinstance(portable_recipe, dict):
        raise ValueError("Recipe template settings are invalid")
    recipe = {key: value for key, value in portable_recipe.items() if key != "references"}
    portable_references = portable_recipe.get("references", {})
    if not isinstance(portable_references, dict):
        raise ValueError("Recipe template references are invalid")
    if portable_references:
        references = {}
        for role, reference in portable_references.items():
            if (
                role not in {"flatfield", "darkfield"}
                or not isinstance(reference, dict)
                or set(reference) != {"binding", "selection"}
                or reference["binding"] != role
                or role not in local_sources
            ):
                raise ValueError("Recipe reference role or fields are invalid")
            references[role] = {
                "source_id": local_sources[role]["id"],
                "selection": reference["selection"],
            }
        recipe["references"] = references
    validated = workbench.validate_recipe(
        {
            "source_id": local_sources["primary"]["id"],
            "selection": template["selection"],
            "recipe": recipe,
        }
    )
    normalized_template, normalized_ids = _portable_recipe(validated)
    if normalized_template != template or set(normalized_ids) != set(local_sources):
        raise ValueError("Recipe settings or source roles changed during revalidation")
    document_id = checked_id(recipe_id or package["recipe_id"])
    imported_bindings = {
        role: _source_binding(local_sources[role]) for role in sorted(local_sources)
    }
    document = workbench.project.put_document(
        "recipe",
        document_id,
        {
            "name": package["name"],
            "selection": validated["selection"],
            "recipe": validated["recipe"],
            "recipe_sha256": validated["recipe_sha256"],
            "interchange": {
                "schema": RECIPE_SCHEMA,
                "template_sha256": package["template_sha256"],
                "original_bindings": original,
                "imported_bindings": imported_bindings,
                "exact_source_restore": require_exact_sources,
            },
        },
        expected_revision=expected_revision,
    )
    return {
        "recipe": document,
        "template_sha256": package["template_sha256"],
        "recipe_sha256": validated["recipe_sha256"],
        "bindings": imported_bindings,
    }


def _path_redacted_source(record: dict[str, Any]) -> dict[str, Any]:
    public = ResearchProject.public_source(record)
    kind = public.get("source_kind", "native")
    hint: dict[str, Any] = {}
    if kind == "ome_zarr":
        locator = record.get("private_zarr_selection", {})
        hint = {
            "image_group": locator.get("image_group", ""),
            "multiscale_index": locator.get("multiscale_index"),
        }
    elif kind == "medical":
        selection = record.get("private_medical_selection")
        hint = {"selection_kind": "series" if isinstance(selection, list) else "file"}
        if isinstance(selection, list):
            hint["file_count"] = len(selection)
    public["locator_state"] = "relink-required"
    public["relink_hint"] = hint
    return public


def _path_redacted_document(envelope: dict[str, Any]) -> dict[str, Any]:
    output = {**envelope}
    data = envelope.get("data")
    if envelope.get("kind") == "instrument_run":
        from .instrument_runs import validate_record

        validate_record(data, envelope["id"])
        output["data"] = {**data, "private_files": None}
    elif envelope.get("kind") == "model":
        if not isinstance(data, dict):
            raise ValueError("Managed model document is invalid")
        output["data"] = {
            key: value for key, value in data.items() if not key.startswith("private_")
        }
        output["data"]["interchange_state"] = "model-package-not-included"
        output["data"]["recovery"] = "reimport-the-exact-declared-package-before-use"
    elif envelope.get("kind") == "policy":
        if not isinstance(data, dict):
            raise ValueError("Remote policy document is invalid")
        output["data"] = {
            key: value for key, value in data.items() if not key.startswith("private_")
        }
        output["data"]["interchange_state"] = "remote-credentials-and-locators-not-included"
        if data.get("schema") == "loci.remote-run-state/v1":
            output["data"]["interchange"] = {
                "historical": True,
                "original_state": data.get("state"),
                "original_remote_state": data.get("remote_state"),
                "historical_remote_job_id": data.get("remote_job_id"),
            }
            output["data"].update(
                state="interrupted",
                remote_job_id=None,
                remote_state="not-connected-after-interchange",
                cancel_requested=True,
            )
    return output


def _historical_job(record: dict[str, Any]) -> dict[str, Any]:
    output = {key: value for key, value in record.items() if key != "pid"}
    original_state = output.get("state")
    if original_state in {"queued", "running"}:
        stopped_at = (
            output.get("finished_at") or output.get("updated_at") or output.get("created_at")
        )
        output.update(
            state="interrupted",
            cancel_requested=True,
            error="Imported historical job was not resumed",
            finished_at=stopped_at,
            updated_at=stopped_at,
        )
    output["interchange"] = {
        "historical": True,
        "original_state": original_state,
        "external_process_identity_included": False,
    }
    return output


def _database_snapshot(project: ResearchProject, include_cytassist=False) -> dict[str, Any]:
    with project.connection() as connection:
        connection.execute("BEGIN")
        if (
            not include_cytassist
            and connection.execute(
                "SELECT 1 FROM documents WHERE kind='cytassist_section' LIMIT 1"
            ).fetchone()
        ):
            raise ValueError(
                "Portable ZIP export requires explicitly including CytAssist originals. "
                "Use Save study as and keep the verified original files at their linked locations."
            )
        sources = [
            parse_json(row[0])
            for row in connection.execute("SELECT record FROM sources ORDER BY id")
        ]
        documents = []
        for kind, document_id, revision, raw in connection.execute(
            "SELECT kind,id,revision,record FROM documents ORDER BY kind,id"
        ):
            envelope = parse_json(raw)
            # Import reconstructs the indexed columns from the envelope alone.
            # Never turn inconsistent records into apparently healthy copies.
            if (
                not isinstance(envelope, dict)
                or type(revision) is not int
                or type(envelope.get("revision")) is not int
                or (kind, document_id, revision)
                != (envelope.get("kind"), envelope.get("id"), envelope["revision"])
            ):
                raise ValueError("Stored document envelope disagrees with study index")
            documents.append(envelope)
        results = [
            parse_json(row[0])
            for row in connection.execute("SELECT record FROM results ORDER BY id")
        ]
        jobs = [
            parse_json(row[0]) for row in connection.execute("SELECT record FROM jobs ORDER BY id")
        ]
        rev_low, rev_high = metadata_prefix_bounds("review:")
        reviews = [
            parse_json(row[0])
            for row in connection.execute(
                "SELECT value FROM metadata WHERE key>=? AND key<? ORDER BY key",
                (rev_low, rev_high),
            )
        ]
        ev_low, ev_high = metadata_prefix_bounds("review-event:")
        events_by_result: dict[str, list[dict[str, Any]]] = {}
        for ev_key, ev_raw in connection.execute(
            "SELECT key, value FROM metadata WHERE key>=? AND key<? ORDER BY rowid",
            (ev_low, ev_high),
        ):
            if len(ev_key) <= 45 or ev_key[45] != ":":
                raise ValueError("Review history has no current review binding")
            bucket = events_by_result.setdefault(ev_key[13:45], [])
            if len(bucket) <= MAX_REVIEW_EVENTS:
                bucket.append(parse_json(ev_raw))
        histories = {}
        if not set(events_by_result) <= {review["result_id"] for review in reviews}:
            raise ValueError("Review history has no current review binding")
        result_by_id = {result["id"]: result for result in results}
        for review in reviews:
            result = result_by_id.get(review["result_id"])
            if result is None:
                raise ValueError("Review refers to a missing result")
            history = events_by_result.get(result["id"], [])
            if not history and "schema" not in review:
                history = [review]
            validate_review_history(
                history,
                review,
                result_id=result["id"],
                revision_hash=result["revision_hash"],
            )
            if any(item.get("schema") == REVIEW_SCHEMA for item in history):
                histories[result["id"]] = history
        metadata = parse_json(
            connection.execute("SELECT value FROM metadata WHERE key='project'").fetchone()[0]
        )
    return {
        "project": metadata,
        "sources": sources,
        "documents": documents,
        "results": results,
        "jobs": jobs,
        "reviews": reviews,
        "review_histories": histories,
    }


def _zip_info(name: str) -> zipfile.ZipInfo:
    info = zipfile.ZipInfo(name, date_time=(1980, 1, 1, 0, 0, 0))
    info.compress_type = zipfile.ZIP_STORED
    info.create_system = 3
    info.external_attr = (stat.S_IFREG | 0o600) << 16
    return info


def _archive_records(project: ResearchProject, snapshot: dict[str, Any]) -> dict[str, bytes]:
    records: dict[str, bytes] = {}
    for source in snapshot["sources"]:
        source = _path_redacted_source(source)
        records[f"sources/{source['id']}.json"] = canonical_json(source).encode()
    for envelope in snapshot["documents"]:
        # Training records include private permissions, group descriptions and
        # target bindings. The portable format carries derived results only.
        if envelope["kind"].startswith("training_"):
            continue
        if envelope["kind"] in (
            "large_exchange_grant",
            "large_export_grant",
            "data_export_grant",
            "intensity_export_grant",
            "spatial_density_export_grant",
            "wound_closure_export_grant",
            "labels_import_grant",
            "usam_handoff",  # Older development records carry no local export authority.
            "controlled_method_authority",
            "controlled_method_output_grant",
        ):
            continue
        if envelope["kind"] == "study_design":
            _validate_document(envelope, "study_design", checked_id(envelope["id"]))
            if f"sources/{envelope['id']}.json" not in records:
                raise ValueError("Study design has no matching source")
        if envelope["kind"] == "workspace":
            from .research_workspace_records import validate_visibility

            if envelope["id"] != snapshot["project"]["project_id"]:
                raise ValueError("Workspace visibility belongs to a different study")
            validate_visibility(
                envelope["data"],
                {item["id"]: item for item in snapshot["sources"]},
                {item["id"]: item for item in snapshot["results"]},
            )
        if envelope["kind"] == "spotiflow_points":
            from .spotiflow import validate

            if envelope["revision"] != 1:
                raise ValueError("Invalid Spotiflow table revision")
            validate(
                envelope["data"], project.source(envelope["data"]["source_id"]), envelope["id"]
            )
        if envelope["kind"] == "organoidtracker_positions":
            from .organoid_positions_workbench import validate

            data = envelope["data"]
            if envelope["revision"] != 1:
                raise ValueError("Invalid OrganoidTracker position set revision")
            validate(data, project.source(data["source_id"]), envelope["id"])
        if envelope["kind"] == "lineage_review":
            from .lineage_review import validate_portable

            validate_portable(
                envelope, snapshot["documents"], {s["id"]: s for s in snapshot["sources"]}
            )
        if envelope["kind"] == "organoidtracker_graph":
            from .organoidtracker import validate

            data = envelope["data"]
            if envelope["revision"] != 1:
                raise ValueError("OrganoidTracker graph revision is invalid")
            validate(data, project.source(data["source_id"]), envelope["id"])
        if envelope["kind"] in {"intensity_report", "observation_table"}:
            from .research_intensity_reports import references

            report = envelope["data"]
            if envelope["kind"] == "observation_table":
                from .experiment_observations import validate_document

                report = validate_document(report, envelope["id"], envelope["revision"])
            references(project, report, allow_indexed=envelope["kind"] == "observation_table")
        if envelope["kind"] == "observation_contrast":
            from .observation_contrast import validate_portable_references

            validate_portable_references(envelope, snapshot["documents"])
        if envelope["kind"] in {"boundary_comparison", "visium_region"}:
            _validate_document(envelope, envelope["kind"], checked_id(envelope["id"]))
        if envelope["kind"] == "observation_polygon":
            from .observation_polygon import validate_portable_references

            validate_portable_references(envelope, snapshot["documents"])
        if envelope["kind"] == "observation_pca":
            from .observation_pca import validate_portable_references

            validate_portable_references(envelope, snapshot["documents"])
        if envelope["kind"] == "observation_population":
            from .observation_populations import validate_portable_references

            validate_portable_references(envelope, snapshot["documents"])
        if envelope["kind"] == "spatial_density_report":
            from .research_spatial_density import references

            references(project, envelope["data"])
        if envelope["kind"] == "wound_closure_report":
            from .research_wound_closure import references

            references(project, envelope["data"])
        if envelope["data"].get("schema") in {"loci.saved-workflow/v2", "loci.workflow-run/v2"}:
            from .research_workflow_graph import validate_workflow_graph_document

            validate_workflow_graph_document(
                envelope,
                snapshot["sources"],
                snapshot["results"],
                snapshot["documents"],
                snapshot["jobs"],
            )
        if envelope["kind"] in {"volume_regions", "volume_spheres"}:
            from .volume_regions import validate_portable

            validate_portable(
                envelope, project.result(envelope["id"], verify_scientific_arrays=False), project
            )
        if envelope["kind"] == "population_group":
            from .research_groups import validate_group_document

            validate_group_document(
                envelope,
                {item["id"]: item for item in snapshot["sources"]},
                {item["id"]: item for item in snapshot["results"]},
                snapshot["documents"],
            )
        if envelope["kind"] == "exploration":
            from .research_exploration import validate_exploration_document

            validate_exploration_document(
                envelope,
                {item["id"]: item for item in snapshot["sources"]},
                {item["id"]: item for item in snapshot["results"]},
                snapshot["documents"],
            )
        envelope = _path_redacted_document(envelope)
        records[f"documents/{envelope['kind']}/{envelope['id']}.json"] = canonical_json(
            envelope
        ).encode()
    for result in snapshot["results"]:
        records[f"results/{result['id']}.json"] = canonical_json(result).encode()
    for job in snapshot["jobs"]:
        if job["operation"].startswith("training_") and job["operation"] != "training_save":
            continue
        job = _historical_job(job)
        records[f"jobs/{job['id']}.json"] = canonical_json(job).encode()
    for review in snapshot["reviews"]:
        records[f"reviews/{review['result_id']}.json"] = canonical_json(review).encode()
    for result_id, history in snapshot["review_histories"].items():
        records[f"review-history/{result_id}.json"] = canonical_json(history).encode()
    for name, encoded in records.items():
        _reject_absolute_strings(parse_json(encoded.decode()), name)
    return records


def _verify_portable_sources(project: ResearchProject, snapshot: dict[str, Any]) -> None:
    from .organoidtracker import KIND as graph_kind
    from .organoidtracker import SOURCE_FIELDS

    for record in snapshot["documents"]:
        if record["kind"] == "instrument_run":
            from .instrument_runs import load, validate_record

            data = record["data"]
            validate_record(data, record["id"])
            if data["private_files"] is not None:
                load(project, data["sha256"], record["revision"])

    graph_sources = {
        item["data"]["source_id"] for item in snapshot["documents"] if item["kind"] == graph_kind
    }
    for source in snapshot["sources"]:
        if source.get("locator_state") != "relink-required":
            if source["id"] not in graph_sources:
                project.source(source["id"], verify=True)
                continue
            verified = project.source(
                source["id"], verify=True, native_metadata_fields=SOURCE_FIELDS
            )
            if canonical_json(verified) != canonical_json(source):
                raise ValueError("Lineage source changed during portable export")


def export_project(
    project: ResearchProject,
    destination: str | Path,
    *,
    include_cytassist: bool = False,
    include_indexed: bool = False,
    include_boundary_fields: bool = False,
) -> dict[str, Any]:
    """Publish a deterministic, path-redacted study archive at an absent path."""

    if not isinstance(project, ResearchProject):
        raise ValueError("Project export requires an open ResearchProject")
    target = Path(destination).expanduser()
    if not target.is_absolute():
        raise ValueError("Study interchange destination must be absolute")
    with ExitStack() as stack:
        if os.name == "nt":
            from .windows_files import directory, open_database

            parent = stack.enter_context(_windows_destination(target, "Study interchange"))
            root = stack.enter_context(directory(project.root))
            stack.callback(os.close, open_database(root.fd, project.database.name))
            stack.enter_context(directory(project.arrays))
        else:
            target = target.parent.resolve(strict=True) / target.name
            if target.exists() or target.is_symlink():
                raise ValueError("Study interchange destination must be absent")
            parent = target.parent.stat()
        if target == project.root or project.root.is_relative_to(target):
            raise ValueError("Study interchange cannot replace its source study")
        return _export_project(
            project, target, parent, include_cytassist, include_indexed, include_boundary_fields
        )


@contextmanager
def _archive_output(target, parent):
    if os.name == "nt":
        from .windows_files import staged_file

        with (
            staged_file(parent.fd, target.name, check=parent.verify) as fd,
            os.fdopen(fd, "w+b", closefd=False) as stream,
        ):
            yield stream
        return

    descriptor, temporary = tempfile.mkstemp(prefix=".loci-study-export-", dir=target.parent)
    temporary_path = Path(temporary)
    try:
        with os.fdopen(descriptor, "w+b") as stream:
            yield stream
        if not os.path.samestat(parent, target.parent.stat()):
            raise ValueError("Study interchange directory changed before publication")
        _rename_noreplace(temporary_path, target)
        _fsync_directory(target.parent)
    finally:
        with suppress(FileNotFoundError):
            temporary_path.unlink()


@contextmanager
def _scratch_directory(parent, prefix):
    if os.name == "nt":
        from .windows_files import directory
        from .windows_paths import extended_local_path

        # TemporaryDirectory recursively removes its own path on exit. Its
        # children can cross MAX_PATH even when the scratch root is short.
        # Retain ordinary names at the study and directory-handle boundaries.
        with tempfile.TemporaryDirectory(prefix=prefix, dir=extended_local_path(parent)) as scratch:
            path = parent / Path(scratch).name
            with directory(path):
                yield path
        return
    with tempfile.TemporaryDirectory(prefix=prefix, dir=parent) as scratch:
        yield Path(scratch)


def _artifact_identity(path):
    if os.name == "nt":
        with _input_file(path) as stream:
            return _sha256_stream(stream)
    return _sha256_file_stable(path, reject_symlink=True)


def _export_project(
    project, target, parent, include_cytassist, include_indexed, include_boundary_fields
):
    if type(include_cytassist) is not bool:
        raise ValueError("CytAssist inclusion must be explicitly selected")
    snapshot = _database_snapshot(project, include_cytassist)
    fields = any(
        item["kind"] in {"boundary_comparison", "visium_region"} for item in snapshot["documents"]
    )
    if type(include_boundary_fields) is not bool or (fields and not include_boundary_fields):
        raise ValueError(
            "Include saved field images, masks, detections, counts and notes to export this study "
            "(CLI: --include-boundary-fields)."
        )
    originals = cyt_port.originals(project, snapshot["documents"]) if include_cytassist else {}
    if include_cytassist and not originals:
        raise ValueError("This study has no registered CytAssist sections")
    if type(include_indexed) is not bool:
        raise ValueError("Indexed crop inclusion must be explicitly selected")
    tables = indexed.indexes(snapshot["results"], project.meta["disk_budget_bytes"])
    if tables and not include_indexed:
        raise ValueError(
            "Select Include indexed result crops to export the raw crops, labels and measurements"
        )
    _verify_portable_sources(project, snapshot)
    parents = {r["id"]: r for r in snapshot["results"]}
    if include_cytassist:
        from .cytassist_counts import verify_archived_counts
        from .cytassist_view import get_view

        verify_archived_counts(project, snapshot["documents"])
        get_view(project)
    records = _archive_records(project, snapshot)
    if tables and sum(map(len, records.values())) > MAX_INDEXED_METADATA_BYTES:
        raise ValueError("Indexed study metadata exceeds the portable budget")
    artifacts: dict[str, Path] = {}
    perinuclear_parents = {}
    for result in snapshot["results"]:
        project.result(result["id"])
        if "morphometrics" in result["provenance"]:
            from .research_morphometrics import project_parents, validate_source

            project_parents(project, result)
            validate_source(result, project.source(result["source_id"]))
        if "perinuclear" in result["provenance"]:
            from .research_perinuclear import validate_parent, validate_source

            nucleus_parent = project.result(result["provenance"]["parent_result"]["result_id"])
            validate_parent(result, nucleus_parent)
            validate_source(result, project.source(result["source_id"]))
            perinuclear_parents[result["id"]] = nucleus_parent
    # Every persisted scientific scope/budget is preflighted before decoding
    # even a parent artifact from another result in this portable study.
    for result in snapshot["results"]:
        if "morphometrics" in result["provenance"]:
            from .research_morphometrics import validate_arrays

            validate_arrays(
                result,
                {name: project.load_array(item) for name, item in result["arrays"].items()},
            )
        if "spatial" in result["provenance"]:
            from .research_spatial import validate_arrays

            validate_arrays(
                result, {name: project.load_array(item) for name, item in result["arrays"].items()}
            )
        if result["id"] in perinuclear_parents:
            from .research_perinuclear import validate_arrays

            validate_arrays(
                result,
                {name: project.load_array(item) for name, item in result["arrays"].items()},
                parent=perinuclear_parents[result["id"]],
            )
        if result["schema"] == indexed.RESULT:
            indexed.validate_payload(project, result, project.source(result["source_id"]), parents)
            descriptors = indexed.descriptors(result)
        else:
            descriptors = result["arrays"].values()
        for descriptor in descriptors:
            project.verify_array(descriptor)
            artifacts[descriptor["sha256"]] = project.arrays / (descriptor["sha256"] + ".npy")
    for review in snapshot["reviews"]:
        project.review_state(review["result_id"])
    if len(records) + len(artifacts) + len(originals) + len(tables) + 1 > MAX_ARCHIVE_MEMBERS:
        raise ValueError("Study interchange exceeds its member-count bound")
    total = sum(len(value) for value in records.values()) + sum(
        project._artifact_file_path(path.name).stat().st_size for path in artifacts.values()
    )
    total += sum(path.stat().st_size for path, _ in originals.values())
    if total > MAX_ARCHIVE_BYTES or (originals and total > project.meta["disk_budget_bytes"]):
        raise ValueError("Study interchange exceeds its expanded byte bound")
    members = [
        {
            "path": name,
            "sha256": _sha256_bytes(encoded),
            "size_bytes": len(encoded),
            "media_type": "application/json",
        }
        for name, encoded in records.items()
    ]
    for digest, path in artifacts.items():
        actual, size = _artifact_identity(path)
        if actual != digest:
            raise ValueError("A study artifact changed during interchange export")
        members.append(
            {
                "path": f"artifacts/{digest}.npy",
                "sha256": digest,
                "size_bytes": size,
                "media_type": "application/x-npy",
            }
        )
    for name, (path, role) in originals.items():
        members.append(
            {
                "path": name,
                "sha256": Path(name).stem,
                "size_bytes": cyt_port.original_size(path, role),
                "media_type": cyt_port.MEDIA,
            }
        )
    for table in tables.values():
        member = indexed.write_rows(project, table)
        total += member["size_bytes"]
        if total > min(MAX_ARCHIVE_BYTES, project.meta["disk_budget_bytes"]):
            raise ValueError("Indexed archive exceeds the study budget")
        members.append(member)
    members.sort(key=lambda item: item["path"])
    schema = REVIEW_PROJECT_SCHEMA if snapshot["review_histories"] else PROJECT_SCHEMA
    if originals:
        schema = cyt_port.SCHEMA
    if tables:
        schema = indexed.SCHEMA
    manifest = {
        "schema": schema,
        "project": snapshot["project"],
        "members": members,
        **({"boundary_fields_included": True} if fields else {}),
        **({"indexed_result_crops_included": True} if tables else {}),
        "raw_sources_included": bool(originals),
        "source_locators_included": False,
        "managed_model_packages_included": False,
        "active_external_process_identities_included": False,
        "historical_remote_job_identity_evidence": "retained-but-non-resumable",
    }
    _reject_absolute_strings(manifest, "study manifest")
    manifest_bytes = canonical_json(manifest).encode()
    with _archive_output(target, parent) as stream:
        with zipfile.ZipFile(
            stream, "w", compression=zipfile.ZIP_STORED, allowZip64=True
        ) as archive:
            for member in members:
                name = member["path"]
                if name in records:
                    archive.writestr(_zip_info(name), records[name])
                elif name.startswith("indexes/"):
                    with archive.open(_zip_info(name), "w") as output:
                        if indexed.write_rows(project, tables[Path(name).stem], output) != member:
                            raise ValueError("Object index changed during export")
                elif name in originals:
                    with archive.open(_zip_info(name), "w") as output:
                        cyt_port.archive_original(*originals[name], member, output)
                else:
                    source_path = artifacts[Path(name).stem]
                    with (
                        archive.open(
                            _zip_info(name),
                            "w",
                            force_zip64=member["size_bytes"] >= zipfile.ZIP64_LIMIT,
                        ) as output,
                        _input_file(source_path) as source,
                    ):
                        cyt_port.stream_checked(
                            source, output, member["size_bytes"], member["sha256"]
                        )
            archive.writestr(_zip_info("manifest.json"), manifest_bytes)
        if tables:
            # Verify that the streamed rows reproduce even the physical index identity
            # before publishing the ZIP. Keep at most one rebuilt table on disk.
            with _scratch_directory(target.parent, ".loci-index-check-") as scratch:
                # This directory is already private, empty and disposable. Publishing
                # a nested study by path would conflict with the NTFS parent pin.
                ResearchProject._initialize_empty(scratch, "Index verification")
                probe = ResearchProject(scratch)
                with zipfile.ZipFile(stream, "r") as archived:
                    for member in members:
                        if member["media_type"] == indexed.MEDIA:
                            digest = Path(member["path"]).stem
                            with archived.open(member["path"]) as rows:
                                indexed.rebuild(probe, tables[digest], rows, member)
                            probe_file = probe._artifact_file_path(digest + ".sqlite3")
                            probe_file.chmod(0o600)
                            probe_file.unlink()
        stream.flush()
        os.fsync(stream.fileno())
        if os.name == "nt":
            # Hash the locked output before the final source checks and rename.
            stream.seek(0)
            digest, size = _sha256_stream(stream)
            if size != os.fstat(stream.fileno()).st_size:
                raise ValueError("Study archive size changed during export")
        if _database_snapshot(project, include_cytassist) != snapshot:
            raise ValueError("Study records changed during interchange export")
        for artifact_digest, path in artifacts.items():
            if _artifact_identity(path)[0] != artifact_digest:
                raise ValueError("A study artifact changed before interchange publication")
        _verify_portable_sources(project, snapshot)
        for table in tables.values():
            indexed.validate_object_table(project, table)
        if originals and cyt_port.originals(project, snapshot["documents"]) != originals:
            raise ValueError("CytAssist locators changed before export publication")
    if os.name != "nt":
        digest, size = _sha256_file_stable(target, reject_symlink=True)
    return {
        "schema": schema if originals or tables else PROJECT_SCHEMA,
        "export_name": target.name,
        "archive_sha256": digest,
        "archive_bytes": size,
        "member_count": len(members) + 1,
        **({"boundary_fields_included": True} if fields else {}),
        **({"indexed_result_crops_included": True} if tables else {}),
        "raw_sources_included": bool(originals),
    }


def _validate_member(info: zipfile.ZipInfo) -> None:
    mode = info.external_attr >> 16
    path = PurePosixPath(info.filename)
    if (
        info.filename == ""
        or info.is_dir()
        or path.is_absolute()
        or str(path) != info.filename
        or any(part in {"", ".", ".."} for part in path.parts)
        or info.compress_type != zipfile.ZIP_STORED
        or info.compress_size != info.file_size
        or info.flag_bits != 0
        or info.create_system != 3
        or not stat.S_ISREG(mode)
        or stat.S_IMODE(mode) != 0o600
        or info.date_time != (1980, 1, 1, 0, 0, 0)
        or not _valid_zip_extra(info.extra)
        or info.comment
    ):
        raise ValueError("Study archive contains an unsafe or non-canonical member")
    if info.filename != "manifest.json" and not _MEMBER_PATTERN.fullmatch(info.filename):
        raise ValueError("Study archive contains an unsupported member path")


def _valid_zip_extra(encoded: bytes) -> bool:
    """Allow only the standard ZIP64 sizes/offset metadata needed by large studies."""

    offset = 0
    seen_zip64 = False
    while offset < len(encoded):
        if len(encoded) - offset < 4:
            return False
        identifier, size = struct.unpack_from("<HH", encoded, offset)
        offset += 4
        if offset + size > len(encoded) or identifier != 0x0001 or seen_zip64:
            return False
        if size not in {8, 16, 24, 28}:
            return False
        seen_zip64 = True
        offset += size
    return offset == len(encoded)


def _read_member(archive: zipfile.ZipFile, info: zipfile.ZipInfo, maximum: int) -> bytes:
    if info.file_size < 0 or info.file_size > maximum:
        raise ValueError("Study archive member exceeds its byte bound")
    with archive.open(info, "r") as stream:
        encoded = stream.read(maximum + 1)
    if len(encoded) != info.file_size or len(encoded) > maximum:
        raise ValueError("Study archive member size changed while reading")
    return encoded


def _valid_descriptor(value: Any) -> dict[str, Any]:
    if not isinstance(value, dict) or set(value) != {"sha256", "bytes", "shape", "dtype"}:
        raise ValueError("Result array artifact descriptor is invalid")
    digest = value["sha256"]
    if not isinstance(digest, str) or not SHA_PATTERN.fullmatch(digest):
        raise ValueError("Result array artifact identity is invalid")
    if (
        isinstance(value["bytes"], bool)
        or not isinstance(value["bytes"], int)
        or not 1 <= value["bytes"] <= MAX_ARTIFACT_BYTES + 4096
        or not isinstance(value["shape"], list)
        or not 1 <= len(value["shape"]) <= 5
        or any(
            isinstance(item, bool) or not isinstance(item, int) or item <= 0
            for item in value["shape"]
        )
        or not isinstance(value["dtype"], str)
    ):
        raise ValueError("Result array artifact geometry or size is invalid")
    return value


def _validate_source(record: Any, expected_id: str) -> dict[str, Any]:
    if not isinstance(record, dict) or record.get("id") != expected_id:
        raise ValueError("Interchanged source identity is invalid")
    checked_id(record["id"])
    checked_text(record.get("name"), "Source name")
    if not isinstance(record.get("sha256"), str) or not SHA_PATTERN.fullmatch(record["sha256"]):
        raise ValueError("Interchanged source fingerprint is invalid")
    if (
        isinstance(record.get("size_bytes"), bool)
        or not isinstance(record.get("size_bytes"), int)
        or record["size_bytes"] < 0
    ):
        raise ValueError("Interchanged source size is invalid")
    if record.get("source_kind", "native") not in {"native", "whole_slide", "ome_zarr", "medical"}:
        raise ValueError("Interchanged source kind is invalid")
    if record.get("locator_state") != "relink-required" or not isinstance(
        record.get("relink_hint"), dict
    ):
        raise ValueError("Interchanged source must explicitly require relinking")
    if not isinstance(record.get("metadata"), dict):
        raise ValueError("Interchanged source metadata is invalid")
    if "derivation" in record:
        from .research_vendor import validate_derivation

        validate_derivation(record["derivation"], record["sha256"], record["metadata"])
        if (
            record["derivation"].get("schema") == "loci.dynacell-derived-source/v1"
            and record.get("source_kind") != "native"
        ):
            raise ValueError("Virtual stain derivation requires a native source")
    metadata_identity = record["metadata"].get("sha256")
    if metadata_identity is not None and metadata_identity != record["sha256"]:
        raise ValueError("Interchanged source metadata fingerprint is inconsistent")
    if any(key.startswith("private_") for key in record):
        raise ValueError("Interchanged source contains a private locator")
    if "browser_location" in record:
        from .source_browser_location import validate_browser_location

        validate_browser_location(record["browser_location"])
    _reject_absolute_strings(record, "source record")
    return record


def _validate_document(record: Any, kind: str, expected_id: str) -> dict[str, Any]:
    if (
        kind not in _RECORD_KINDS
        or not isinstance(record, dict)
        or record.get("kind") != kind
        or record.get("id") != expected_id
        or isinstance(record.get("revision"), bool)
        or not isinstance(record.get("revision"), int)
        or record["revision"] < 1
        or not isinstance(record.get("data"), dict)
    ):
        raise ValueError("Interchanged document envelope is invalid")
    _reject_absolute_strings(record, "document record")
    if kind == "instrument_run":
        from .instrument_runs import validate_record

        if set(record) != {"kind", "id", "revision", "updated_at", "data"}:
            raise ValueError("Invalid instrument run envelope")
        validate_record(record["data"], expected_id, portable=True)
    if kind == "study_design":
        from .study_design import validate

        if set(record) != {"kind", "id", "revision", "updated_at", "data"}:
            raise ValueError("Invalid study design document envelope")
        validate(record["data"])
    if kind == "observation_table":
        from .experiment_observations import validate_document

        validate_document(record["data"], expected_id, record["revision"])
    if kind == "observation_contrast":
        from .observation_contrast import validate_document

        validate_document(record["data"], expected_id, record["revision"])
    if kind in {"boundary_comparison", "visium_region"}:
        from .boundary_study import validate_envelope

        validate_envelope(record, kind, expected_id)
    if kind == "observation_polygon":
        from .observation_polygon import validate_document

        validate_document(record["data"], expected_id, record["revision"])
    if kind == "observation_pca":
        from .observation_pca import validate_document

        validate_document(record["data"], expected_id, record["revision"])
    if kind == "observation_population":
        from .observation_populations import validate_document

        validate_document(record["data"], expected_id, record["revision"])
    if kind == "intensity_report":
        from .experiment_intensity import validate_report

        report = validate_report(record["data"])
        if record["revision"] != 1 or expected_id != report["report_hash"][:32]:
            raise ValueError("Intensity report document identity is invalid")
    if kind == "spatial_density_report":
        from .research_spatial_density import validate_report

        report = validate_report(record["data"])
        if record["revision"] != 1 or expected_id != report["report_hash"][:32]:
            raise ValueError("Spatial density report document identity is invalid")
    if kind == "wound_closure_report":
        from .research_wound_closure import validate_report

        report = validate_report(record["data"])
        if record["revision"] != 1 or expected_id != report["report_hash"][:32]:
            raise ValueError("Wound report document identity is invalid")
    if kind == "model" and record["data"].get("interchange_state") != "model-package-not-included":
        raise ValueError("Interchanged managed model must declare its unavailable package")
    if kind == "policy" and record["data"].get("interchange_state") != (
        "remote-credentials-and-locators-not-included"
    ):
        raise ValueError("Interchanged remote policy must declare unavailable credentials")
    return record


def _validate_result(record: Any, expected_id: str, *, allow_indexed=False) -> dict[str, Any]:
    if (
        not isinstance(record, dict)
        or record.get("id") != expected_id
        or record.get("schema")
        not in (
            {"loci.research-result/v1", indexed.RESULT}
            if allow_indexed
            else {"loci.research-result/v1"}
        )
        or not isinstance(record.get("arrays"), dict)
        or not 1 <= len(record["arrays"]) <= 16
        or not isinstance(record.get("provenance"), dict)
    ):
        raise ValueError("Interchanged result record is invalid")
    checked_id(record.get("source_id"))
    if record.get("parent_id") is not None:
        checked_id(record["parent_id"])
    if not isinstance(record.get("source_sha256"), str) or not SHA_PATTERN.fullmatch(
        record["source_sha256"]
    ):
        raise ValueError("Interchanged result source fingerprint is invalid")
    if record["schema"] == indexed.RESULT:
        indexed.validate_record(record)
    else:
        for name, descriptor in record["arrays"].items():
            if not isinstance(name, str) or not ARRAY_NAME_PATTERN.fullmatch(name):
                raise ValueError("Interchanged result artifact name is invalid")
            _valid_descriptor(descriptor)
    unhashed = {key: value for key, value in record.items() if key != "revision_hash"}
    if _sha256_bytes(canonical_json(unhashed).encode()) != record.get("revision_hash"):
        raise ValueError("Interchanged result revision hash is invalid")
    external = record["provenance"].get("external_labels")
    if isinstance(external, dict) and "handoff" in external:
        from .research_usam_handoff import validate_historical_return

        validate_historical_return(record, external)
    _reject_absolute_strings(record, "result record")
    from .research_result_extensions import validator

    extension = validator(record)
    if extension is not None:
        extension.validate_record(record)
    if (
        record.get("kind") in {"temporal-tracking", "tracking"}
        or "tracking" in record["provenance"]
    ):
        from .research_temporal import validate_record

        validate_record(record)
    if record.get("kind") == "morphometrics" or "morphometrics" in record["provenance"]:
        from .research_morphometrics import validate_record

        validate_record(record)
    if record.get("kind") == "tissue-model-regions" or "tissue_model" in record["provenance"]:
        from .research_tissue_models import validate_record

        validate_record(record)
    if record.get("kind") == "spatial-distance-bands" or "spatial" in record["provenance"]:
        from .research_spatial import validate_record

        validate_record(record)
    if record.get("kind") == "perinuclear-enrichment" or "perinuclear" in record["provenance"]:
        from .research_perinuclear import validate_record

        validate_record(record)
    return record


def _validate_job(record: Any, expected_id: str, result_ids: set[str]) -> dict[str, Any]:
    if not isinstance(record, dict) or record.get("id") != expected_id or "pid" in record:
        raise ValueError("Interchanged job identity or process state is invalid")
    checked_id(record["id"])
    if "owner" in record:
        owner = record["owner"]
        if (
            not isinstance(owner, dict)
            or set(owner) != {"policy_sha256", "session_id"}
            or not isinstance(owner["policy_sha256"], str)
            or not SHA_PATTERN.fullmatch(owner["policy_sha256"])
        ):
            raise ValueError("Interchanged job owner is invalid")
        if owner["session_id"] is not None:
            checked_id(owner["session_id"])
    checked_text(record.get("operation"), "Job operation", 64)
    checked_text(record.get("request_key"), "Submission key", 160)
    fingerprint = _sha256_bytes(
        canonical_json(
            {"operation": record["operation"], "request": record.get("request")}
        ).encode()
    )
    if record.get("request_hash") != fingerprint:
        raise ValueError("Interchanged job request fingerprint is invalid")
    if record.get("state") not in {"succeeded", "failed", "cancelled", "interrupted"}:
        raise ValueError("Interchanged jobs must be terminal historical records")
    if not isinstance(record.get("result_ids"), list) or any(
        item not in result_ids for item in record["result_ids"]
    ):
        raise ValueError("Interchanged job result binding is invalid")
    if record.get("interchange", {}).get("historical") is not True:
        raise ValueError("Interchanged job must be marked historical")
    _reject_absolute_strings(record, "job record")
    return record


def _validate_result_crossrefs(
    result: dict[str, Any],
    sources: dict[str, dict[str, Any]],
    results: dict[str, dict[str, Any]],
) -> None:
    from .research_vendor import verify_result_derivation

    provenance = result["provenance"]
    from .research_result_extensions import validate_crossrefs

    validate_crossrefs(result, sources, results)
    if result.get("kind") == "tissue-model-regions" or "tissue_model" in provenance:
        from .research_tissue_models import validate_portable_references

        validate_portable_references(result, results, sources, check=lambda: None)
    if result.get("kind") in {"temporal-tracking", "tracking"} or "tracking" in provenance:
        from .research_temporal import validate_inputs

        validate_inputs(result, results)
    if result.get("kind") == "morphometrics" or "morphometrics" in provenance:
        from .research_morphometrics import validate_parents, validate_source

        validate_parents(result, results)
        validate_source(result, sources[result["source_id"]])
    if "spatial" in provenance:
        from .research_spatial import validate_parents

        validate_parents(result, results)
    if result.get("kind") == "perinuclear-enrichment" or "perinuclear" in provenance:
        from .research_perinuclear import validate_parent, validate_record, validate_source

        validate_record(result)
        parent = results.get(provenance["parent_result"]["result_id"])
        if parent is None:
            raise ValueError("Perinuclear nucleus input is missing")
        validate_parent(result, parent)
        validate_source(result, sources[result["source_id"]])
    if "exploration" in provenance:
        from .research_exploration import validate_exploration_receipt

        receipt = validate_exploration_receipt(provenance["exploration"])
        if (
            receipt["source_id"] != result["source_id"]
            or receipt["source_sha256"] != result["source_sha256"]
            or canonical_json(receipt["selection"]) != canonical_json(provenance.get("selection"))
            or canonical_json(receipt["effective_recipe"])
            != canonical_json(provenance.get("recipe"))
        ):
            raise ValueError(
                "Exploration origin receipt lost its exact result source/context binding"
            )
    verify_result_derivation(sources[result["source_id"]], provenance)
    references = provenance.get("references", {})
    if not isinstance(references, dict) or len(references) > 1000:
        raise ValueError("Result source references are invalid")
    for reference in references.values():
        if not isinstance(reference, dict):
            raise ValueError("Result source reference is invalid")
        source_id = reference.get("source_id")
        source = sources.get(source_id)
        if source is None or reference.get("source_sha256") != source["sha256"]:
            raise ValueError("Result source reference is missing or fingerprint-mismatched")

    result_bindings: list[Any] = []
    temporal = provenance.get("temporal_inputs", [])
    if not isinstance(temporal, list) or len(temporal) > 1000:
        raise ValueError("Result temporal bindings are invalid")
    result_bindings.extend(temporal)
    association = provenance.get("association_inputs", {})
    if not isinstance(association, dict) or len(association) > 32:
        raise ValueError("Result association bindings are invalid")
    result_bindings.extend(association.values())
    result_bindings.extend(
        provenance[key]
        for key in ("parent_result", "fixed_result", "moving_result")
        if key in provenance
    )
    for binding in result_bindings:
        if not isinstance(binding, dict):
            raise ValueError("Result revision binding is invalid")
        if binding.get("missing_reason"):
            continue
        bound = results.get(binding.get("result_id"))
        if (
            bound is None
            or binding.get("revision_hash") != bound["revision_hash"]
            or binding.get("source_id") not in {None, bound["source_id"]}
            or binding.get("source_sha256") not in {None, bound["source_sha256"]}
        ):
            raise ValueError("Result revision reference is missing or stale")

    annotations = provenance.get("annotations", [])
    if not isinstance(annotations, list) or len(annotations) > 1000:
        raise ValueError("Result annotations are invalid")
    if annotations:
        from .research_annotations import roi_from_geojson

        for annotation in annotations:
            if not isinstance(annotation, dict) or not isinstance(annotation.get("geojson"), dict):
                raise ValueError("Result annotation record is invalid")
            roi = roi_from_geojson(annotation["geojson"])
            parent = results.get(annotation.get("parent_result_id"))
            if (
                annotation.get("id") != roi.annotation_id
                or parent is None
                or parent["revision_hash"] != roi.result_sha256
                or parent["source_sha256"] != roi.source_sha256
                or result["source_sha256"] != roi.source_sha256
                or canonical_json(roi.geometry.to_dict())
                != canonical_json(provenance.get("geometry"))
            ):
                raise ValueError("Result annotation lost its source, revision, or geometry binding")


def _validate_document_crossrefs(
    document: dict[str, Any],
    sources: dict[str, dict[str, Any]],
    results: dict[str, dict[str, Any]],
    documents: list[dict[str, Any]],
) -> None:
    kind = document["kind"]
    data = document["data"]
    if kind == "workspace":
        from .research_workspace_records import validate_visibility

        validate_visibility(data, sources, results)
    if kind == "spotiflow_points":
        from .spotiflow import validate

        if document["revision"] != 1 or data.get("source_id") not in sources:
            raise ValueError("Portable Spotiflow binding is invalid")
        validate(data, sources[data["source_id"]], document["id"])
    if kind == "organoidtracker_positions":
        from .organoid_positions_workbench import validate

        if document["revision"] != 1 or data.get("source_id") not in sources:
            raise ValueError("Portable OrganoidTracker position set binding is invalid")
        validate(data, sources[data["source_id"]], document["id"])
    if kind == "lineage_review":
        from .lineage_review import validate_portable

        validate_portable(document, documents, sources)
    if kind == "organoidtracker_graph":
        from .organoidtracker import validate

        if document["revision"] != 1 or data.get("source_id") not in sources:
            raise ValueError("Portable OrganoidTracker binding is invalid")
        validate(data, sources[data["source_id"]], document["id"])
    if kind == "display" and data.get("schema") == "loci.source-view/v1":
        from .source_view_state import validate_view_data

        source = sources.get(document["id"])
        if source is None:
            raise ValueError("Saved view source is missing")
        validate_view_data(data, source)
    if kind == "controlled_method":
        from .research_methods import validate_package_document

        method = validate_package_document(data)
        if document["id"] != method.manifest_sha256[:32] or document["revision"] != 1:
            raise ValueError("Portable controlled-method identity or revision is invalid")
    if kind == "annotations" and data.get("schema") == "loci.source-annotations/v1":
        from .source_annotations import validate_annotation_data

        source = sources.get(document["id"])
        if source is None:
            raise ValueError("Raw annotation source is missing")
        validate_annotation_data(data, source)
    source_scoped = {"sample", "study_design", "display", "channels", "selection"}
    if kind in source_scoped and document["id"] not in sources:
        raise ValueError("Source-scoped document has no matching source")
    if kind == "channels":
        source = sources[document["id"]]
        from .research_channels import validate_declarations

        if data.get("source_sha256") != source["sha256"]:
            raise ValueError("Channel document source fingerprint is stale")
        original = source["metadata"].get("channel_names") or ["Intensity"]
        if (
            set(data) != {"source_sha256", "original_names", "channels"}
            or not isinstance(original, list)
            or data["original_names"] != original
        ):
            raise ValueError("Invalid interchanged channel document")
        validate_declarations(data["channels"], len(original))
    if kind == "selection":
        selected = results.get(data.get("result_id"))
        if (
            selected is None
            or selected["source_id"] != document["id"]
            or selected["revision_hash"] != data.get("revision_hash")
        ):
            raise ValueError("Selection document result revision is stale")
    if kind == "recipe":
        recipe = data.get("recipe")
        if not isinstance(recipe, dict):
            raise ValueError("Recipe document settings are invalid")
        recipe_sha256 = data.get("recipe_sha256")
        if recipe_sha256 is not None and recipe_sha256 != _sha256_bytes(
            canonical_json(recipe).encode()
        ):
            raise ValueError("Recipe document settings digest is stale")
        references = recipe.get("references", {})
        if not isinstance(references, dict) or any(
            not isinstance(reference, dict) or reference.get("source_id") not in sources
            for reference in references.values()
        ):
            raise ValueError("Recipe document source reference is missing")
    if kind == "comparison":
        _validate_comparison_document(document, results)
    if kind in {"intensity_report", "observation_table"}:
        from .experiment_intensity import INDEXED_REPORT_SCHEMA, validate_references

        report = data["report"] if kind == "observation_table" else data
        # Indexed measurements live in separate members. Validate those against
        # the saved table immediately after rebuilding the verified indexes.
        if kind != "observation_table" or report["schema"] != INDEXED_REPORT_SCHEMA:
            validate_references(report, results, sources)
    if kind == "observation_contrast":
        from .observation_contrast import validate_portable_references

        validate_portable_references(document, documents)
    if kind == "observation_polygon":
        from .observation_polygon import validate_portable_references

        validate_portable_references(document, documents)
    if kind == "observation_pca":
        from .observation_pca import validate_portable_references

        validate_portable_references(document, documents)
    if kind == "observation_population":
        from .observation_populations import validate_portable_references

        validate_portable_references(document, documents)
    if kind == "spatial_density_report":
        from .research_spatial_density import validate_portable_references

        validate_portable_references(data, results, sources, documents)

    if kind == "wound_closure_report":
        from .research_wound_closure import preflight_portable_references

        preflight_portable_references(data, results, sources, documents)


def _validate_comparison_document(
    document: dict[str, Any], results: dict[str, dict[str, Any]]
) -> None:
    from .study_analysis import compare_runs, summarize_measurements, validate_sample_metadata

    data = document["data"]
    if (
        isinstance(data, dict)
        and isinstance(data.get("receipt"), dict)
        and (data["receipt"].get("schema") == "loci.study-correction-effect/v1")
    ):
        # Complete arithmetic and audit validation occurs after archive arrays
        # have been extracted and hash/header checked; do not trust this branch
        # merely because it has a digest. Existing run receipts retain v1 rules.
        from .research_correction_effect import validate_request

        if set(data) != {"request", "receipt"}:
            raise ValueError("Correction-effect comparison document fields are invalid")
        validate_request(data["request"])
        return
    if set(data) != {"request", "receipt"}:
        raise ValueError("Study comparison document fields are invalid")
    request = data["request"]
    receipt = data["receipt"]
    if (
        not isinstance(request, dict)
        or set(request) != {"left_result_ids", "right_result_ids", "value"}
        or request["value"] != "measure"
        or not isinstance(receipt, dict)
    ):
        raise ValueError("Study comparison request or receipt is invalid")
    if (
        set(receipt)
        != {
            "schema",
            "value",
            "unit",
            "method",
            "run_scope",
            "independent_n_basis",
            "left",
            "right",
            "comparisons",
            "p_values",
            "interpretation",
            "receipt_sha256",
        }
        or receipt.get("schema") != "loci.study-run-comparison/v1"
    ):
        raise ValueError("Study comparison receipt fields are invalid")

    records_by_side: dict[str, list[dict[str, Any]]] = {}
    scopes_by_side: dict[str, dict[str, Any]] = {}
    samples_by_side: dict[str, dict[str, Any]] = {}
    for side, request_key in (("left", "left_result_ids"), ("right", "right_result_ids")):
        result_ids = request[request_key]
        group = receipt.get(side)
        bindings = group.get("bindings") if isinstance(group, dict) else None
        if (
            not isinstance(result_ids, list)
            or not 1 <= len(result_ids) <= 10_000
            or any(not isinstance(result_id, str) for result_id in result_ids)
            or len(set(result_ids)) != len(result_ids)
            or not isinstance(group, dict)
            or set(group) != {"bindings", "summaries", "replicates", "record_audit"}
            or not isinstance(bindings, list)
            or len(bindings) != len(result_ids)
        ):
            raise ValueError("Study comparison result bindings are invalid")
        records = []
        scopes = {}
        samples = {}
        for result_id, binding in zip(result_ids, bindings, strict=True):
            result = results.get(result_id)
            if not isinstance(binding, dict) or result is None:
                raise ValueError("Study comparison result binding is missing")
            provenance = result["provenance"]
            scope = {
                "selection": provenance.get("selection"),
                "geometry": provenance["geometry"],
            }
            review = binding.get("review")
            sample_document = binding.get("sample_document")
            if (
                set(binding)
                != {
                    "result_id",
                    "revision_hash",
                    "source_id",
                    "source_sha256",
                    "review",
                    "sample_document",
                    "scope",
                }
                or binding.get("result_id") != result_id
                or binding.get("revision_hash") != result["revision_hash"]
                or binding.get("source_id") != result["source_id"]
                or binding.get("source_sha256") != result["source_sha256"]
                or binding.get("scope") != scope
                or not isinstance(review, dict)
                or review.get("disposition") not in {"reviewed", "excluded"}
                or not isinstance(sample_document, dict)
                or set(sample_document) != {"revision", "data"}
                or isinstance(sample_document.get("revision"), bool)
                or not isinstance(sample_document.get("revision"), int)
                or sample_document["revision"] < 1
            ):
                raise ValueError("Study comparison result binding is stale or invalid")
            validate_review(review, result_id=result_id, revision_hash=result["revision_hash"])
            metadata = validate_sample_metadata(sample_document.get("data")).to_dict()
            source_id = result["source_id"]
            if source_id in scopes:
                raise ValueError("Study comparison contains a duplicate source")
            scopes[source_id] = scope
            samples[source_id] = sample_document
            records.append(
                {
                    "source_id": source_id,
                    "result_id": result_id,
                    "revision_hash": result["revision_hash"],
                    "review": review,
                    "metadata": metadata,
                    "objects": provenance.get("measurements", []),
                    "method": provenance.get("recipe_sha256")
                    or _sha256_bytes(canonical_json(provenance.get("recipe")).encode()),
                    "run_scope": canonical_json(
                        {
                            "axes": provenance["geometry"]["axes"],
                            "measurement_basis": provenance.get("measurement_basis"),
                        }
                    ),
                    "excluded": review["disposition"] == "excluded",
                }
            )
        records_by_side[side] = records
        scopes_by_side[side] = scopes
        samples_by_side[side] = samples

    if set(request["left_result_ids"]) & set(request["right_result_ids"]):
        raise ValueError("Study comparison groups overlap")
    if scopes_by_side["left"] != scopes_by_side["right"]:
        raise ValueError("Study comparison source scope bindings are incompatible")
    if samples_by_side["left"] != samples_by_side["right"]:
        raise ValueError("Study comparison source sample metadata bindings are incompatible")
    left_summary = summarize_measurements(records_by_side["left"], value=request["value"])
    right_summary = summarize_measurements(records_by_side["right"], value=request["value"])
    comparison = compare_runs(
        records_by_side["left"], records_by_side["right"], value=request["value"]
    )
    expected_receipt = {
        "schema": "loci.study-run-comparison/v1",
        "value": comparison["value"],
        "unit": comparison["unit"],
        "method": left_summary["method"],
        "run_scope": left_summary["run_scope"],
        "independent_n_basis": left_summary["independent_n_basis"],
        "left": {
            "bindings": receipt["left"]["bindings"],
            "summaries": left_summary["summaries"],
            "replicates": left_summary["replicates"],
            "record_audit": left_summary["record_audit"],
        },
        "right": {
            "bindings": receipt["right"]["bindings"],
            "summaries": right_summary["summaries"],
            "replicates": right_summary["replicates"],
            "record_audit": right_summary["record_audit"],
        },
        "comparisons": comparison["comparisons"],
        "p_values": comparison["p_values"],
        "interpretation": comparison["interpretation"],
    }
    expected_receipt["receipt_sha256"] = _sha256_bytes(canonical_json(expected_receipt).encode())
    if receipt != expected_receipt:
        raise ValueError("Study comparison receipt is not reproducible from its exact bindings")
    if document["id"] != expected_receipt["receipt_sha256"][:32]:
        raise ValueError("Study comparison document identity is invalid")


def _load_npy_file(path: Path, descriptor: dict[str, Any]) -> None:
    array = np.load(path, allow_pickle=False, mmap_mode="r", max_header_size=16384)
    try:
        if (
            array.dtype.kind not in "buif"
            or array.nbytes > MAX_ARTIFACT_BYTES
            or list(array.shape) != descriptor["shape"]
            or str(array.dtype) != descriptor["dtype"]
            or not np.isfinite(array).all()
        ):
            raise ValueError("Interchanged NPY artifact violates its numerical contract")
    finally:
        # A traceback retaining the mapping would prevent NTFS rollback.
        mm = getattr(array, "_mmap", None)
        if mm is not None:
            mm.close()
        del array


@contextmanager
def _import_stage(archive_path, target, expected):
    if os.name == "nt":
        from .windows_files import directory, flush_tree, open_regular, staged_tree

        with (
            directory(archive_path.parent) as source,
            os.fdopen(open_regular(source.fd, archive_path.name), "rb") as stream,
        ):
            size = os.fstat(stream.fileno()).st_size
            if size > MAX_ARCHIVE_BYTES:
                raise ValueError("Study archive exceeds its byte bound")
            digest, read = _sha256_stream(stream)
            if read != size or (expected is not None and digest != expected):
                raise ValueError("Study archive failed its expected SHA-256")
            stream.seek(0)
            with (
                _windows_destination(target, "Imported study"),
                staged_tree(target, ".loci-study-import-", max_depth=1) as (location, fd),
            ):
                # Study paths and SQLite URIs use ordinary drive-letter names.
                stage = target.parent / location.name
                if not os.path.samestat(stage.lstat(), os.fstat(fd)):
                    raise ValueError("Imported study staging directory changed")
                yield stream, stage, None, target
                flush_tree(location, fd, max_depth=1)
                source.verify()
                stream.seek(0)
                if (
                    _sha256_stream(stream) != (digest, size)
                    or os.fstat(stream.fileno()).st_nlink != 1
                ):
                    raise ValueError("Study archive changed during import")
        return

    if not archive_path.is_absolute() or archive_path.is_symlink() or not archive_path.is_file():
        raise ValueError("Study archive must be an explicitly selected plain file")
    archive_digest, archive_size = _sha256_file_stable(archive_path, reject_symlink=True)
    if archive_size > MAX_ARCHIVE_BYTES:
        raise ValueError("Study archive exceeds its byte bound")
    if expected is not None and archive_digest != expected:
        raise ValueError("Study archive failed its expected SHA-256")
    if not target.is_absolute():
        raise ValueError("Imported study destination must be absolute")
    parent = target.parent.resolve(strict=True)
    target = parent / target.name
    if target.exists() or target.is_symlink():
        raise ValueError("Imported study destination must be absent")
    parent_identity = (parent.stat().st_dev, parent.stat().st_ino)
    wrapper = Path(tempfile.mkdtemp(prefix=".loci-study-import-", dir=parent))
    stage = wrapper / "study.loci-study"
    try:
        yield archive_path, stage, wrapper, target
        if _sha256_file_stable(archive_path, reject_symlink=True)[0] != archive_digest:
            raise ValueError("Study archive changed during import")
        current = parent.stat()
        if (current.st_dev, current.st_ino) != parent_identity:
            raise ValueError("Imported study destination directory changed")
        _fsync_directory(stage)
        _rename_noreplace(stage, target)
        _fsync_directory(parent)
    finally:
        if wrapper.exists() and not wrapper.is_symlink():
            shutil.rmtree(wrapper)


def _creation_order(record):
    # Earlier archives carry UTC creation stamps but no SQLite row numbers.
    stamp = record.get("created_at")
    return (stamp if isinstance(stamp, str) else "", record["id"])


def _result_history(by_id):
    """Restore chronological browsing, keeping a correction after its parent."""
    # ZIP names are sorted by random ID. Never infer "newest" from that order.
    # Clocks can move backwards or tie. Emit each missing ancestor first, once.
    published = set()
    for item in sorted(by_id.values(), key=_creation_order):
        branch = []
        seen = set()
        while item["id"] not in published:
            if item["id"] in seen:
                raise ValueError("Interchanged result parent cycle")
            seen.add(item["id"])
            branch.append(item)
            if item["parent_id"] is None:
                break
            item = by_id[item["parent_id"]]  # already checked for source and presence
        published.update(seen)
        yield from reversed(branch)


def import_project(
    archive_path: str | Path,
    destination: str | Path,
    *,
    expected_archive_sha256: str | None = None,
) -> ResearchProject:
    """Verify a study archive, rebuild SQLite, and publish an absent directory."""

    archive_path = Path(archive_path).expanduser()
    target = Path(destination).expanduser()
    try:
        with (
            _import_stage(archive_path, target, expected_archive_sha256) as (
                incoming,
                stage,
                wrapper,
                target,
            ),
            zipfile.ZipFile(incoming, "r", allowZip64=True) as archive,
        ):
            if archive.comment:
                raise ValueError("Study archive comment is unsupported")
            infos = archive.infolist()
            if not 2 <= len(infos) <= MAX_ARCHIVE_MEMBERS:
                raise ValueError("Study archive member count is invalid")
            for info in infos:
                _validate_member(info)
            names = [info.filename for info in infos]
            if (
                len(set(names)) != len(names)
                or names[-1] != "manifest.json"
                or names[:-1] != sorted(names[:-1])
            ):
                raise ValueError("Study archive members are duplicate or non-canonical")
            by_name = {info.filename: info for info in infos}
            manifest = parse_json(
                _read_member(archive, by_name["manifest.json"], MAX_JSON_BYTES).decode("utf-8")
            )
            if not isinstance(manifest, dict) or set(manifest) != {
                *(
                    {"boundary_fields_included"}
                    if manifest.get("boundary_fields_included") is True
                    else set()
                ),
                *(
                    {"indexed_result_crops_included"}
                    if manifest.get("schema") == indexed.SCHEMA
                    else set()
                ),
                "schema",
                "project",
                "members",
                "raw_sources_included",
                "source_locators_included",
                "managed_model_packages_included",
                "active_external_process_identities_included",
                "historical_remote_job_identity_evidence",
            }:
                raise ValueError("Study interchange manifest fields are unsupported")
            if (
                manifest["schema"]
                not in {PROJECT_SCHEMA, REVIEW_PROJECT_SCHEMA, cyt_port.SCHEMA, indexed.SCHEMA}
                or (
                    manifest["schema"] == indexed.SCHEMA
                    and manifest["indexed_result_crops_included"] is not True
                )
                or type(manifest["raw_sources_included"]) is not bool
                or (
                    manifest["schema"] != indexed.SCHEMA
                    and manifest["raw_sources_included"]
                    is not (manifest["schema"] == cyt_port.SCHEMA)
                )
                or manifest["source_locators_included"] is not False
                or manifest["managed_model_packages_included"] is not False
                or manifest["active_external_process_identities_included"] is not False
                or manifest["historical_remote_job_identity_evidence"]
                != "retained-but-non-resumable"
            ):
                raise ValueError("Study interchange manifest violates the portable profile")
            _reject_absolute_strings(manifest, "study manifest")
            project_meta = manifest["project"]
            if (
                not isinstance(project_meta, dict)
                or project_meta.get("schema") not in {"loci.study/v1", "loci.study/v2"}
                or not isinstance(project_meta.get("project_id"), str)
            ):
                raise ValueError("Study project metadata is invalid")
            checked_id(project_meta["project_id"])
            checked_text(project_meta.get("title"), "Study title")
            disk_budget = project_meta.get("disk_budget_bytes", DEFAULT_DISK_BUDGET)
            if (
                isinstance(disk_budget, bool)
                or not isinstance(disk_budget, int)
                or not 1024**2 <= disk_budget <= MAX_ARCHIVE_BYTES
            ):
                raise ValueError("Study disk budget is invalid")
            members = manifest["members"]
            if not isinstance(members, list) or len(members) != len(names) - 1:
                raise ValueError("Study member manifest length is invalid")
            indexes = {}
            originals = {}
            member_paths: list[str] = []
            expected_total = 0
            for member in members:
                if not isinstance(member, dict) or set(member) != {
                    "path",
                    "sha256",
                    "size_bytes",
                    "media_type",
                }:
                    raise ValueError("Study member manifest entry is invalid")
                name = member["path"]
                if not isinstance(name, str) or not _MEMBER_PATTERN.fullmatch(name):
                    raise ValueError("Study member manifest path is invalid")
                if not isinstance(member["sha256"], str) or not SHA_PATTERN.fullmatch(
                    member["sha256"]
                ):
                    raise ValueError("Study member manifest hash is invalid")
                if (
                    isinstance(member["size_bytes"], bool)
                    or not isinstance(member["size_bytes"], int)
                    or not 1
                    <= member["size_bytes"]
                    <= (
                        indexed.MAX_ENCODED_BYTES
                        if member["media_type"] == indexed.MEDIA
                        else MAX_ARTIFACT_BYTES + 4096
                    )
                    or member["media_type"]
                    not in {"application/json", "application/x-npy", cyt_port.MEDIA, indexed.MEDIA}
                ):
                    raise ValueError("Study member manifest size or media type is invalid")
                if name.startswith("indexes/") or member["media_type"] == indexed.MEDIA:
                    if (
                        manifest["schema"] != indexed.SCHEMA
                        or not name.startswith("indexes/")
                        or member["media_type"] != indexed.MEDIA
                    ):
                        raise ValueError("Unexpected portable object index")
                    indexes[Path(name).stem] = member
                if manifest["schema"] in {cyt_port.SCHEMA, indexed.SCHEMA} and name.startswith(
                    "artifacts/"
                ) != (member["media_type"] == "application/x-npy"):
                    raise ValueError("Unexpected artifact media type")
                if (
                    name.startswith(cyt_port.DIRECTORY + "/")
                    or member["media_type"] == cyt_port.MEDIA
                ):
                    if (
                        not manifest["raw_sources_included"]
                        or member["media_type"] != cyt_port.MEDIA
                        or not name.startswith(cyt_port.DIRECTORY + "/")
                    ):
                        raise ValueError("Unexpected CytAssist original member")
                    originals[name] = member
                member_paths.append(name)
                expected_total += member["size_bytes"]
            if (
                manifest["schema"] == indexed.SCHEMA
                and sum(m["size_bytes"] for m in members if m["media_type"] == "application/json")
                > MAX_INDEXED_METADATA_BYTES
            ):
                raise ValueError("Indexed study metadata exceeds the portable budget")
            if member_paths != sorted(set(member_paths)) or member_paths != names[:-1]:
                raise ValueError("Study ZIP members disagree with its manifest")
            if expected_total > min(
                MAX_ARCHIVE_BYTES,
                project_meta.get("disk_budget_bytes", DEFAULT_DISK_BUDGET) + 512 * 1024**2,
            ):
                raise ValueError("Study archive expands beyond its declared project budget")
            sources: list[dict[str, Any]] = []
            documents: list[dict[str, Any]] = []
            results: list[dict[str, Any]] = []
            jobs_raw: list[tuple[dict[str, Any], str]] = []
            reviews: list[dict[str, Any]] = []
            review_histories: dict[str, list[dict[str, Any]]] = {}
            artifact_members: dict[str, tuple[zipfile.ZipInfo, dict[str, Any]]] = {}
            for member in members:
                info = by_name[member["path"]]
                if info.file_size != member["size_bytes"]:
                    raise ValueError("Study archive member size disagrees with its manifest")
                if member["path"] in originals or member["media_type"] == indexed.MEDIA:
                    continue
                if member["media_type"] == "application/json":
                    encoded = _read_member(archive, info, MAX_JSON_BYTES)
                    if _sha256_bytes(encoded) != member["sha256"]:
                        raise ValueError("Study archive JSON member failed its manifest hash")
                    record = parse_json(encoded.decode("utf-8"))
                    parts = PurePosixPath(member["path"]).parts
                    expected_id = Path(parts[-1]).stem
                    if parts[0] == "sources":
                        sources.append(_validate_source(record, expected_id))
                    elif parts[0] == "documents":
                        if (
                            parts[1] in {"cytassist_section", "cytassist_view", "cytassist_count"}
                            and not manifest["raw_sources_included"]
                        ):
                            raise ValueError("Spatial documents require a CytAssist archive")
                        documents.append(_validate_document(record, parts[1], expected_id))
                    elif parts[0] == "results":
                        results.append(
                            _validate_result(
                                record,
                                expected_id,
                                allow_indexed=manifest["schema"] == indexed.SCHEMA,
                            )
                        )
                    elif parts[0] == "jobs":
                        jobs_raw.append((record, expected_id))
                    elif parts[0] == "reviews":
                        if not isinstance(record, dict) or record.get("result_id") != expected_id:
                            raise ValueError(
                                "Interchanged review identity disagrees with its member"
                            )
                        reviews.append(record)
                    elif parts[0] == "review-history":
                        if manifest["schema"] == PROJECT_SCHEMA:
                            raise ValueError("Review histories require study interchange v2")
                        review_histories[expected_id] = record
                else:
                    if not member["path"].startswith("artifacts/"):
                        raise ValueError("NPY member escaped the artifact namespace")
                    artifact_members[Path(member["path"]).stem] = (info, member)
            source_by_id = {item["id"]: item for item in sources}
            result_by_id = {item["id"]: item for item in results}
            if len(source_by_id) != len(sources) or len(result_by_id) != len(results):
                raise ValueError("Study records contain duplicate identities")
            from .source_browser_location import validate_browser_roots

            validate_browser_roots(sources)
            for source in sources:
                derivation = source.get("derivation", {})
                if derivation.get("schema") == "loci.dynacell-derived-source/v1":
                    from .research_virtual_stain import validate_origin

                    record = derivation["record"]
                    validate_origin(record, source_by_id.get(record["source_id"]))
            tables = indexed.indexes(results, disk_budget)
            if set(tables) != set(indexes) or (manifest["schema"] == indexed.SCHEMA) != bool(
                tables
            ):
                raise ValueError("Object indexes must exactly match the indexed result revisions")
            if tables and project_meta["schema"] != "loci.study/v2":
                raise ValueError("Indexed results require a schema 2 study")
            referenced_artifacts: dict[str, dict[str, Any]] = {}
            for result in results:
                source = source_by_id.get(result["source_id"])
                if source is None or source["sha256"] != result["source_sha256"]:
                    raise ValueError("Result source binding is missing or mismatched")
                if result["parent_id"] is not None:
                    parent_result = result_by_id.get(result["parent_id"])
                    if parent_result is None or parent_result["source_id"] != result["source_id"]:
                        raise ValueError("Result parent binding is missing or mismatched")
                descriptors = (
                    indexed.descriptors(result)
                    if result["schema"] == indexed.RESULT
                    else result["arrays"].values()
                )
                for descriptor in descriptors:
                    old = referenced_artifacts.setdefault(descriptor["sha256"], descriptor)
                    if old != descriptor:
                        raise ValueError("One artifact hash has conflicting descriptors")
            for result in results:
                _validate_result_crossrefs(result, source_by_id, result_by_id)
            result_ids = set(result_by_id)
            jobs = [
                _validate_job(record, expected_id, result_ids) for record, expected_id in jobs_raw
            ]
            if manifest.get("boundary_fields_included", False) is not any(
                doc["kind"] in {"boundary_comparison", "visium_region"} for doc in documents
            ):
                raise ValueError("The portable study field declaration is inconsistent.")
            for document in documents:
                if document["kind"] == "workspace" and document["id"] != project_meta["project_id"]:
                    raise ValueError("Workspace visibility belongs to a different study")
                _validate_document_crossrefs(document, source_by_id, result_by_id, documents)
                if document["kind"] in {"workflow", "workflow_run", "workflow_export"}:
                    from .research_workflow import validate_workflow_document

                    if document["data"].get("schema") in {
                        "loci.saved-workflow/v2",
                        "loci.workflow-run/v2",
                    }:
                        from .research_workflow_graph import validate_workflow_graph_document

                        validate_workflow_graph_document(
                            document, source_by_id, result_by_id, documents, jobs
                        )
                    else:
                        validate_workflow_document(document, source_by_id, result_by_id, documents)
                if document["kind"] == "population_group":
                    from .research_groups import validate_group_document

                    validate_group_document(document, source_by_id, result_by_id, documents)
                if document["kind"] == "exploration":
                    from .research_exploration import validate_exploration_document

                    validate_exploration_document(document, source_by_id, result_by_id, documents)
            if set(artifact_members) != set(referenced_artifacts):
                raise ValueError("Study artifact members do not exactly match result records")
            review_by_result = {}
            for review in reviews:
                if (
                    not isinstance(review, dict)
                    or review.get("result_id") not in result_by_id
                    or review.get("revision_hash")
                    != result_by_id[review["result_id"]]["revision_hash"]
                    or review["result_id"] in review_by_result
                ):
                    raise ValueError("Interchanged review is stale or invalid")
                validate_review(
                    review,
                    result_id=review["result_id"],
                    revision_hash=result_by_id[review["result_id"]]["revision_hash"],
                )
                if review.get("schema") == REVIEW_SCHEMA and (
                    manifest["schema"] == PROJECT_SCHEMA
                    or review["result_id"] not in review_histories
                ):
                    raise ValueError("An event review requires its complete decision history")
                review_by_result[review["result_id"]] = review
            for result_id, history in review_histories.items():
                if result_id not in result_by_id or result_id not in review_by_result:
                    raise ValueError("Review history has no current result/review binding")
                validate_review_history(
                    history,
                    review_by_result[result_id],
                    result_id=result_id,
                    revision_hash=result_by_id[result_id]["revision_hash"],
                )
            version = 2 if project_meta["schema"] == "loci.study/v2" else 1
            if os.name == "nt":
                # staged_tree already created the private, exclusively held root.
                ResearchProject._initialize_empty(stage, project_meta["title"], version)
                project = ResearchProject(stage)
            else:
                project = ResearchProject.create(
                    stage, project_meta["title"], schema_version=version
                )
            if (
                tables
                and sum(d["bytes"] for d in tables.values())
                + sum(d["bytes"] for d in referenced_artifacts.values())
                + sum(m["size_bytes"] for m in originals.values())
                > disk_budget
            ):
                raise ValueError("Staged study artifacts exceed the study budget")
            for digest, (info, member) in artifact_members.items():
                if (
                    member["sha256"] != digest
                    or referenced_artifacts[digest]["bytes"] != member["size_bytes"]
                ):
                    raise ValueError("Array member differs from its revision descriptor")
                output = project._artifact_file_path(digest + ".npy")
                hasher = hashlib.sha256()
                written = 0
                with archive.open(info, "r") as source, output.open("xb") as target_stream:
                    for chunk in iter(lambda: source.read(1024 * 1024), b""):
                        written += len(chunk)
                        if written > member["size_bytes"]:
                            raise ValueError("Study artifact expanded beyond its manifest size")
                        hasher.update(chunk)
                        target_stream.write(chunk)
                    target_stream.flush()
                    os.fsync(target_stream.fileno())
                if written != member["size_bytes"] or hasher.hexdigest() != digest:
                    raise ValueError("Study artifact failed its manifest hash")
                _load_npy_file(output, referenced_artifacts[digest])
            for digest, table in tables.items():
                member = indexes[digest]
                with archive.open(member["path"]) as stream:
                    indexed.rebuild(project, table, stream, member)
            _fsync_directory(project.arrays)
            for result in results:
                if "tissue_model" in result["provenance"]:
                    from .research_tissue_models import validate_portable_references

                    validate_portable_references(
                        result,
                        result_by_id,
                        source_by_id,
                        array_loader=project.load_array,
                        check=lambda: None,
                    )
                if "tracking" in result["provenance"]:
                    from .research_temporal import validate_registration_arrays

                    validate_registration_arrays(
                        result, result_by_id, array_loader=project.load_array
                    )
                from .research_result_extensions import validate_remeasured_array, validator

                if result.get("kind") == "remeasured-labels":
                    validate_remeasured_array(
                        result, project.load_array(result["arrays"]["labels"])
                    )
                extension = validator(result)
                if extension is not None:
                    extension.validate_arrays(
                        result,
                        {name: project.load_array(item) for name, item in result["arrays"].items()},
                        parents=result_by_id,
                    )
                if "morphometrics" in result["provenance"]:
                    from .research_morphometrics import validate_arrays

                    validate_arrays(
                        result,
                        {name: project.load_array(item) for name, item in result["arrays"].items()},
                    )
                if "spatial" in result["provenance"]:
                    from .research_spatial import validate_arrays

                    validate_arrays(
                        result,
                        {name: project.load_array(item) for name, item in result["arrays"].items()},
                    )
                if "perinuclear" in result["provenance"]:
                    from .research_perinuclear import validate_arrays

                    validate_arrays(
                        result,
                        {name: project.load_array(item) for name, item in result["arrays"].items()},
                        parent=result_by_id[result["provenance"]["parent_result"]["result_id"]],
                    )
            from .research_correction_effect import validate_document as validate_effect_document

            for document in documents:
                if document["kind"] in {"volume_regions", "volume_spheres"}:
                    from .volume_regions import validate_portable

                    validate_portable(document, result_by_id.get(document["id"]), project)
                if document["kind"] == "wound_closure_report":
                    from .research_wound_closure import validate_portable_references

                    validate_portable_references(
                        document["data"],
                        result_by_id,
                        source_by_id,
                        documents,
                        array_loader=project.load_array,
                    )
                if document["kind"] in {"intensity_report", "observation_table"}:
                    from .research_intensity_reports import validate_reviews

                    report = document["data"]
                    if document["kind"] == "observation_table":
                        from .experiment_intensity import INDEXED_REPORT_SCHEMA, validate_references

                        report = report["report"]
                        if report["schema"] == INDEXED_REPORT_SCHEMA:
                            validate_references(
                                report,
                                result_by_id,
                                source_by_id,
                                project=project,
                                allow_indexed=True,
                            )
                    validate_reviews(
                        report,
                        {
                            result_id: review_histories.get(result_id)
                            or [review_by_result.get(result_id)]
                            for result_id in report["result_ids"]
                        },
                    )
                if document["kind"] == "comparison" and (
                    document["data"].get("receipt", {}).get("schema")
                    == "loci.study-correction-effect/v1"
                ):
                    validate_effect_document(document, result_by_id, project.load_array)
            with project.connection() as connection:
                connection.execute("BEGIN IMMEDIATE")
                for table in ("sources", "documents", "results", "jobs", "metadata"):
                    connection.execute(f"DELETE FROM {table}")
                connection.execute(
                    "INSERT INTO metadata VALUES('project',?)", (canonical_json(project_meta),)
                )
                for source in sorted(sources, key=_creation_order):
                    connection.execute(
                        "INSERT INTO sources VALUES(?,?)", (source["id"], canonical_json(source))
                    )
                for document in documents:
                    if document["kind"] == "cytassist_section":
                        continue
                    connection.execute(
                        "INSERT INTO documents VALUES(?,?,?,?)",
                        (
                            document["kind"],
                            document["id"],
                            document["revision"],
                            canonical_json(document),
                        ),
                    )
                for result in _result_history(result_by_id):
                    connection.execute(
                        "INSERT INTO results VALUES(?,?)", (result["id"], canonical_json(result))
                    )
                for job in sorted(jobs, key=_creation_order):
                    connection.execute(
                        "INSERT INTO jobs VALUES(?,?,?,?)",
                        (
                            job["id"],
                            job["request_key"],
                            job["request_hash"],
                            canonical_json(job),
                        ),
                    )
                for review in reviews:
                    connection.execute(
                        "INSERT INTO metadata VALUES(?,?)",
                        ("review:" + review["result_id"], canonical_json(review)),
                    )
                for history in review_histories.values():
                    for review in history:
                        connection.execute(
                            "INSERT INTO metadata VALUES(?,?)",
                            (event_key(review), canonical_json(review)),
                        )
            project = ResearchProject(stage)
            if manifest["raw_sources_included"]:
                if wrapper is None:
                    # Originals must be outside the study during exact relinking.
                    with _scratch_directory(target.parent, ".loci-originals-") as scratch:
                        cyt_port.restore(project, target, scratch, documents, originals, archive)
                else:
                    cyt_port.restore(project, target, wrapper, documents, originals, archive)
            for result in results:
                checked = project.result(result["id"])
                if checked["schema"] == indexed.RESULT:
                    indexed.validate_payload(
                        project, checked, source_by_id[checked["source_id"]], result_by_id
                    )
                    continue
                for descriptor in checked["arrays"].values():
                    project.load_array(descriptor)
            for review in reviews:
                project.review_state(review["result_id"])
        return ResearchProject(target)
    except (KeyError, UnicodeDecodeError, sqlite3.Error, zipfile.BadZipFile) as exc:
        if isinstance(exc, ValueError):
            raise
        raise ValueError("Study archive is malformed or unreadable") from exc


def relink_interchanged_source(
    project: ResearchProject,
    source_id: str,
    candidate: str | Path | list[str],
) -> dict[str, Any]:
    """Relink a path-free imported source to exact local bytes."""

    from .windows_paths import local_io_path

    source = project.source(checked_id(source_id))
    if source.get("locator_state") != "relink-required":
        raise ValueError("Source is not awaiting interchange relinking")
    kind = source.get("source_kind", "native")
    hint = source.get("relink_hint", {})
    if kind in {"native", "whole_slide"}:
        if isinstance(candidate, list):
            raise ValueError("Plain-file relinking requires one selected file")
        path = Path(candidate)
        observed = local_io_path(path)
        if not path.is_absolute() or observed.is_symlink() or not observed.is_file():
            raise ValueError("Relink requires an explicitly selected plain file")
        resolved = observed.resolve(strict=True)
        if observed != path:
            if observed != resolved:
                raise ValueError("Relink requires a canonical local path")
        else:
            path = resolved
        if path.is_relative_to(project.root):
            raise ValueError("Raw sources must remain outside the derived study")
        actual, size = _sha256_file_stable(path, reject_symlink=True)
        if kind == "whole_slide":
            from .slide_adapter import SlideAdapter

            session = SlideAdapter(str(path), expected_sha256=source["sha256"])
            try:
                actual_metadata = session.public_metadata()
            finally:
                session.close()
        else:
            from .native_image import NativeImageSession

            session = NativeImageSession(
                path,
                series=source["metadata"]["selected_series"],
                expected_sha256=source["sha256"],
                imagej_calibration=source["metadata"].get("format") not in {"TIFF", "BigTIFF"},
            )
            try:
                actual_metadata = asdict(session.metadata)
            finally:
                session.close()
        private = {"private_path": str(path)}
    elif kind == "ome_zarr":
        if isinstance(candidate, list):
            raise ValueError("OME-Zarr relinking requires one selected directory")
        path = Path(candidate)
        if not path.is_absolute() or path.is_symlink() or not path.is_dir():
            raise ValueError("OME-Zarr relinking requires an explicitly selected directory")
        path = path.resolve(strict=True)
        if path.is_relative_to(project.root) or project.root.is_relative_to(path):
            raise ValueError("OME-Zarr and derived study directories must remain independent")
        from .zarr_adapter import ZarrAdapter

        session = ZarrAdapter(
            str(path),
            image_group=hint.get("image_group", ""),
            multiscale_index=hint.get("multiscale_index"),
            expected_sha256=source["sha256"],
        )
        try:
            receipt = session.verify_strict()
            actual_metadata = session.public_metadata()
        finally:
            session.close()
        actual, size = receipt.content_manifest_sha256, receipt.source_size_bytes
        private = {
            "private_zarr_selection": {
                "path": str(path.resolve(strict=True)),
                "image_group": hint.get("image_group", ""),
                "multiscale_index": hint.get("multiscale_index"),
            }
        }
    elif kind == "medical":
        from .medical_image import inspect_medical

        selected = candidate if isinstance(candidate, list) else str(candidate)
        paths = candidate if isinstance(candidate, list) else [str(candidate)]
        if not paths or any(
            not Path(item).is_absolute() or Path(item).is_symlink() or not Path(item).is_file()
            for item in paths
        ):
            raise ValueError("Medical relinking requires explicit plain local files")
        resolved_paths = [Path(item).resolve(strict=True) for item in paths]
        if any(path.is_relative_to(project.root) for path in resolved_paths):
            raise ValueError("Raw medical sources must remain outside the derived study")
        inspection = inspect_medical(selected)
        actual, size = inspection.source_identity.removeprefix("sha256:"), inspection.encoded_bytes
        actual_metadata = inspection.to_dict()
        private = {
            "private_medical_selection": [str(path) for path in resolved_paths]
            if isinstance(candidate, list)
            else str(Path(candidate).resolve(strict=True))
        }
    else:
        raise ValueError("Imported source kind is unsupported")
    if actual != source["sha256"] or size != source["size_bytes"]:
        raise ValueError("Relink rejected: selected bytes do not exactly match the source")
    saved_metadata = source.get("metadata")
    if (
        isinstance(saved_metadata, dict)
        and "palette" not in saved_metadata
        and actual_metadata.get("palette") is None
    ):
        # Before palette support, non-palette sources omitted this optional key.
        # Compare without that absent/None difference only; never omit a real LUT
        # interpretation or rewrite the saved scientific metadata.
        actual_metadata = {key: value for key, value in actual_metadata.items() if key != "palette"}
    if canonical_json(actual_metadata) != canonical_json(saved_metadata):
        raise ValueError(
            "Relink rejected: inspected shape, calibration, or metadata differs from the study"
        )
    from .research_project import _virtual_stain_binding

    _virtual_stain_binding(source, private.get("private_path"))
    source.pop("locator_state", None)
    source.pop("relink_hint", None)
    source.update(private, relinked_at=timestamp())
    with project.connection() as connection:
        connection.execute(
            "UPDATE sources SET record=? WHERE id=?", (canonical_json(source), source["id"])
        )
    return project.public_source(source)
