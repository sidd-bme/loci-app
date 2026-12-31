"""Transactional research records and immutable array artifacts.

The database contains private source locators. Only explicit public receipts
may cross a renderer/agent boundary. No SQL, filesystem path, or executable
operation is accepted from untrusted clients by this storage layer's consumers.
"""

from __future__ import annotations

import hashlib
import io
import json
import math
import os
import re
import sqlite3
import stat
import tempfile
import tokenize
import uuid
from collections.abc import Callable, Sequence
from contextlib import closing, contextmanager, suppress
from dataclasses import asdict
from datetime import UTC, datetime
from pathlib import Path, PurePosixPath, PureWindowsPath
from typing import TYPE_CHECKING, Any

import numpy as np
from numpy.lib import format as np_format

from .export import _fsync_directory, _rename_noreplace
from .file_fingerprint import _sha256_file_stable
from .imagej_calibration import IMAGEJ_TIFF
from .models import ENGINE_VERSION

if TYPE_CHECKING:
    from .zarr_adapter import ZarrAdapter

SCHEMA = 2
SUPPORTED_SCHEMAS = {1, 2}
MAX_JSON_BYTES = 16 * 1024 * 1024
MAX_ARTIFACT_BYTES = 512 * 1024 * 1024
ARRAY_VERIFY_CHUNK_BYTES = 4 * 1024 * 1024
DEFAULT_DISK_BUDGET = 20 * 1024**3
ID_PATTERN = re.compile(r"^[a-f0-9]{32}$")
SHA_PATTERN = re.compile(r"^[a-f0-9]{64}$")
ARRAY_NAME_PATTERN = re.compile(r"^[a-z][a-z0-9_-]{0,63}$")


class SourceLocatorUnavailable(ValueError):
    """No local file is available. Distinct from a failed integrity check."""


def timestamp() -> str:
    return datetime.now(UTC).isoformat()


def canonical_json(value: Any) -> str:
    encoded = json.dumps(value, sort_keys=True, separators=(",", ":"), allow_nan=False)
    if len(encoded) > MAX_JSON_BYTES // 4 and len(encoded.encode()) > MAX_JSON_BYTES:
        raise ValueError("Record exceeds the bounded JSON size; use an artifact for dense results")
    return encoded


def _reject_duplicate_pairs(items: list[tuple[str, Any]]) -> dict[str, Any]:
    result: dict[str, Any] = {}
    for key, item in items:
        if key in result:
            raise ValueError("Duplicate record keys are invalid")
        result[key] = item
    return result


def _reject_json_constant(_value: str) -> None:
    raise ValueError("Non-finite JSON values are invalid")


def parse_json(value: str) -> Any:
    if len(value) > MAX_JSON_BYTES // 4 and len(value.encode()) > MAX_JSON_BYTES:
        raise ValueError("Stored record exceeds the permitted size")
    return json.loads(
        value,
        object_pairs_hook=_reject_duplicate_pairs,
        parse_constant=_reject_json_constant,
    )


def _reject_extended_windows_input(path: str | Path) -> None:
    """Refuse device-namespace prefixes on public Windows path inputs."""
    if os.name == "nt":
        raw = os.fspath(path)
        if isinstance(raw, bytes):
            raw = os.fsdecode(raw)
        if raw.startswith(("\\\\?\\", "\\\\.\\", "//?/", "//./")):
            raise ValueError("Choose a canonical drive-letter path on a fixed local NTFS volume")


def _internal_windows_path(path: Path) -> Path:
    """Return an extended drive-letter path only at internal Windows filesystem boundaries."""
    if os.name == "nt" and path.drive.endswith(":"):
        from .windows_paths import extended_local_path

        return extended_local_path(path)
    return path


def is_absolute_path_text(value: str) -> bool:
    """Return whether ``value`` is a POSIX or Windows absolute path without eager Path allocs."""
    if "/" not in value and "\\" not in value:
        return False
    return PurePosixPath(value).is_absolute() or PureWindowsPath(value).is_absolute()


def metadata_prefix_bounds(prefix: str) -> tuple[str, str]:
    """Return exact half-open ``[low, high)`` bounds for a BINARY SQLite TEXT prefix search."""
    if not prefix:
        raise ValueError("Metadata key prefix must be non-empty")
    last = ord(prefix[-1])
    if last >= 0x10FFFF:
        raise ValueError("Metadata key prefix ends at maximum Unicode code point")
    return prefix, prefix[:-1] + chr(last + 1)


def checked_id(value: Any) -> str:
    if not isinstance(value, str) or not ID_PATTERN.fullmatch(value):
        raise ValueError("Invalid record identity")
    return value


def checked_text(value: Any, name: str, maximum: int = 256, *, empty: bool = False) -> str:
    if not isinstance(value, str) or len(value) > maximum or (not value.strip() and not empty):
        raise ValueError(f"{name} must be text of at most {maximum} characters")
    if any(ord(c) < 32 and c not in "\n\t" for c in value):
        raise ValueError(f"{name} contains control characters")
    return value


def _virtual_stain_binding(record, path=None):
    derivation = record.get("derivation")
    if (
        isinstance(derivation, dict)
        and derivation.get("schema") == "loci.dynacell-derived-source/v1"
    ):
        from .research_virtual_stain import validate_derivation, verify_embedded_record

        if record.get("source_kind") != "native":
            raise ValueError("Virtual stain derivation requires a native source")
        validate_derivation(derivation, record["sha256"], record["metadata"])
        if path is not None:
            verify_embedded_record(path, derivation["record"])


def validate_source_calibration(
    record: dict[str, Any], current_metadata: dict[str, Any] | None = None
) -> None:
    """Preserve the registered calibration policy and reject unverifiable geometry."""
    metadata = record.get("metadata", {})
    if metadata.get("format") in {"LIF", "CZI"} or (current_metadata or {}).get("format") in {
        "LIF", "CZI"
    }:
        selected = metadata.get("selected_series")
        if (
            record.get("source_kind") != "native"
            or metadata.get("sha256") != record.get("sha256")
            or type(selected) is not int
            or type(metadata.get("series_count")) is not int
            or not 0 <= selected < metadata["series_count"]
            or (current_metadata is not None
                and canonical_json(metadata) != canonical_json(current_metadata))
        ):
            raise ValueError("Saved acquisition series or calibration cannot be verified.")
        return
    if IMAGEJ_TIFF in (metadata.get("format"), (current_metadata or {}).get("format")):
        if (
            record.get("source_kind") != "native"
            or metadata.get("physical_calibration") is None
            or metadata.get("sha256") != record.get("sha256")
            or (
                current_metadata is not None
                and canonical_json(metadata) != canonical_json(current_metadata)
            )
        ):
            raise ValueError("Saved ImageJ calibration or native metadata cannot be verified.")
        return
    if record.get("source_kind") != "native":
        return
    if metadata.get("format") in {"PNG", "JPEG", "TIFF", "BigTIFF"}:
        calibrated = metadata.get("physical_calibration") is not None or any(
            level.get("calibration") is not None for level in metadata.get("levels", [])
        )
        if calibrated:
            raise ValueError(
                "This image used print DPI as specimen calibration. Preserve this study "
                "and import the image into a new study to measure in pixels."
            )
    elif metadata.get("format") == "OME-TIFF" and current_metadata is not None:

        def calibration(value):
            return {
                "physical_calibration": value.get("physical_calibration"),
                "levels": [level.get("calibration") for level in value.get("levels", [])],
            }

        if canonical_json(calibration(metadata)) != canonical_json(calibration(current_metadata)):
            raise ValueError(
                "Saved specimen calibration cannot be verified. Preserve this study and "
                "import the image into a new study before analyzing or exporting."
            )


def _plain_source_fingerprint(path: Path, record: dict[str, Any]) -> tuple[str, int]:
    """Verify ImageJ and acquisition metadata on registration and exact-file relink."""
    if record["metadata"].get("format") not in {IMAGEJ_TIFF, "LIF", "CZI"}:
        return _sha256_file_stable(path, reject_symlink=True)

    from .native_image import _file_identity, _inspect_tiff
    from .windows_paths import local_io_path

    # Preserve the descriptor-based hash and symlink checks. Re-read only the
    # headers inside the same identity boundary, without a third file hash.
    local = local_io_path(path)
    before = _file_identity(local)
    fingerprint, size = _sha256_file_stable(path, reject_symlink=True)
    if fingerprint == record["sha256"]:
        if record["metadata"].get("format") == IMAGEJ_TIFF:
            current = _inspect_tiff(local, fingerprint, 0)
        else:
            from .native_acquisition import inspect_acquisition

            current = inspect_acquisition(local, record["metadata"]["selected_series"]).metadata(
                fingerprint
            )
        if local.is_symlink() or _file_identity(local) != before:
            raise ValueError("Image source changed during calibration verification.")
        validate_source_calibration(record, asdict(current))
    return fingerprint, size


class ResearchProject:
    """A versioned .loci-study directory; all database writes are transactions."""

    def __init__(self, directory: str | Path):
        self._morphometrics_validation_cache: dict[str, None] = {}
        self._spot_validation_cache: dict[str, None] = {}
        self._read_identity(directory)
        # Ordinary native opens still validate scientific snapshots. A policy
        # heartbeat only needs the separately checked directory/schema/project
        # identity; actual scientific readers enforce their own full contracts.
        for document in self.documents("intensity_report"):
            from .research_intensity_reports import load as load_intensity_report

            load_intensity_report(self, document["id"])

        # Validation opens its own connections. Release the enumeration cursor
        # first so a pending writer can commit before those reads begin.
        with self.connection() as connection:
            observation_tables = connection.execute(
                "SELECT id FROM documents WHERE kind='observation_table'"
            ).fetchall()
            boundary_ids = connection.execute(
                "SELECT kind, id, revision FROM documents "
                "WHERE kind IN ('boundary_comparison','visium_region')"
            ).fetchall()
            has_instruments = connection.execute(
                "SELECT 1 FROM documents WHERE kind='instrument_run' LIMIT 1"
            ).fetchone()
            has_polygons = connection.execute(
                "SELECT 1 FROM documents WHERE kind='observation_polygon' LIMIT 1"
            ).fetchone()
            pca_ids = connection.execute(
                "SELECT id FROM documents WHERE kind='observation_pca'"
            ).fetchall()
            orphan = connection.execute(
                """SELECT population.kind FROM documents AS population
                   WHERE population.kind IN ('observation_population','observation_contrast')
                   AND NOT EXISTS (
                     SELECT 1 FROM documents AS cell_table WHERE cell_table.kind='observation_table'
                     AND cell_table.id=json_extract(population.record, '$.data.table_id')
                   ) LIMIT 1"""
            ).fetchone()
        if has_instruments:
            from .instrument_runs import catalog as instrument_catalog

            instrument_catalog(self)
        if orphan:
            if orphan[0] == "observation_contrast":
                raise ValueError("Paired comparison is missing its observation table")
            raise ValueError("Saved cell population is missing its observation table")
        for (identity,) in observation_tables:
            from .experiment_observations import load as load_observation_table
            from .observation_contrast import validate_table as validate_contrasts
            from .observation_populations import validate_table_populations

            report = load_observation_table(self, identity)
            validate_table_populations(self, report)
            validate_contrasts(self, report)

        for (identity,) in pca_ids:
            from .observation_pca import KIND as PCA_KIND
            from .observation_pca import validate_retained as validate_pca

            (doc,) = self.documents(PCA_KIND, document_id=identity)
            if doc["id"] != identity or doc["kind"] != PCA_KIND:
                raise ValueError("Stored PCA envelope disagrees with its identity")
            validate_pca(self, doc)

        for kind, key, revision in boundary_ids:
            from .boundary_study import validate_envelope

            (row,) = self.documents(kind, document_id=key)
            if revision != 1:
                raise ValueError("Saved field disagrees with its study index")
            validate_envelope(row, kind, key)

        if has_polygons:
            from .observation_polygon import validate_native as validate_polygons

            validate_polygons(self)

        for document in self.documents("spatial_density_report"):
            from .research_spatial_density import load as load_spatial_density

            load_spatial_density(self, document["id"], verify_arrays=False)

        for document in self.documents("wound_closure_report"):
            from .research_wound_closure import load as load_wound_closure

            load_wound_closure(self, document["id"], verify_arrays=False)

    @classmethod
    def search_saved_results(cls, directory, request, *, check=None):
        """Read just the identity-checked catalog in an isolated desktop reader.

        A search hit locates a revision. It cannot authorize a read, publication,
        model or review. Do not cache or return the partially opened project.
        A native open and all scientific readers keep their full validation.
        """
        from .research_result_search import search_page

        candidate = cls.__new__(cls)
        candidate._locate_study(directory)
        return search_page(candidate, request, check=check)

    @classmethod
    def open_readonly_viewer(cls, directory: str | Path) -> ResearchProject:
        """Open a strictly read-only identity-checked study handle for viewer reads.

        Avoids re-validating every unrelated saved report on auxiliary viewer
        processes after the study has already been opened and adopted. SQLite
        ``PRAGMA query_only=ON`` and artifact-write guards block every mutation;
        per-record source/result reads keep full integrity verification.
        """
        candidate = cls.__new__(cls)
        candidate._morphometrics_validation_cache = {}
        candidate._spot_validation_cache = {}
        candidate._verified_source_identities = {}
        candidate._readonly_viewer = True
        candidate._read_identity(directory)
        return candidate

    @classmethod
    def _policy_project_id(cls, directory: str | Path) -> str:
        """Check identity for repeated authority guards without reading reports.

        Return only the validated ID, never an incompletely validated project
        handle. This is not a source/result access or publication authority.
        """
        candidate = cls.__new__(cls)
        candidate._read_identity(directory)
        return candidate.meta["project_id"]

    def _locate_study(self, directory: str | Path) -> None:
        _reject_extended_windows_input(directory)
        requested = Path(directory).expanduser()
        if not requested.is_absolute():
            raise ValueError("Research project location must be absolute")
        if (
            requested.is_symlink()
            or not requested.is_dir()
            or (
                os.name == "nt"
                and requested.lstat().st_file_attributes & stat.FILE_ATTRIBUTE_REPARSE_POINT
            )
        ):
            raise ValueError("Research project must be an existing plain directory")
        self.root = requested.resolve(strict=True)
        self._identity = self._directory_identity(self.root)
        self.database = self.root / "study.sqlite3"
        self.arrays = self.root / "artifacts"
        self._check_layout()

    def _read_identity(self, directory: str | Path) -> None:
        self._locate_study(directory)
        with self.connection() as connection:
            version = connection.execute("PRAGMA user_version").fetchone()[0]
            if version not in SUPPORTED_SCHEMAS:
                raise ValueError(
                    "Unsupported study schema; use its matching Loci version or a backup"
                )
            meta = connection.execute("SELECT value FROM metadata WHERE key='project'").fetchone()
            if meta is None:
                raise ValueError("Study project identity is missing")
            self.meta = parse_json(meta[0])
            checked_id(self.meta["project_id"])
            if self.meta.get("schema") != f"loci.study/v{version}":
                raise ValueError("Study project schema identity is invalid")
            self.schema_version = version

    @staticmethod
    def _initialize_empty(staging: Path, title: str, schema_version: int = SCHEMA) -> None:
        """Create and flush a new study inside an exclusively owned stage."""
        (staging / "artifacts").mkdir(mode=0o700)
        with closing(sqlite3.connect(staging / "study.sqlite3")) as connection, connection:
            connection.executescript(f"""
                PRAGMA user_version={schema_version};
                CREATE TABLE metadata(key TEXT PRIMARY KEY, value TEXT NOT NULL);
                CREATE TABLE sources(id TEXT PRIMARY KEY, record TEXT NOT NULL);
                CREATE TABLE documents(
                    kind TEXT NOT NULL, id TEXT NOT NULL, revision INTEGER NOT NULL,
                    record TEXT NOT NULL, PRIMARY KEY(kind,id));
                CREATE TABLE results(id TEXT PRIMARY KEY, record TEXT NOT NULL);
                CREATE TABLE jobs(
                    id TEXT PRIMARY KEY, request_key TEXT UNIQUE NOT NULL,
                    request_hash TEXT NOT NULL, record TEXT NOT NULL);
            """)
            now = timestamp()
            meta = {
                "schema": f"loci.study/v{schema_version}",
                "project_id": uuid.uuid4().hex,
                "title": title,
                "created_at": now,
                "engine_version": ENGINE_VERSION,
                "disk_budget_bytes": DEFAULT_DISK_BUDGET,
            }
            connection.execute("INSERT INTO metadata VALUES('project',?)", (canonical_json(meta),))
        os.chmod(staging / "study.sqlite3", 0o600)
        # Windows rejects fsync on a read-only CRT descriptor. Open the
        # database read/write after its transaction connection is closed.
        with (staging / "study.sqlite3").open("rb+") as stream:
            os.fsync(stream.fileno())
        _fsync_directory(staging)

    @classmethod
    def create(
        cls, directory: str | Path, title: str, *, schema_version: int = SCHEMA
    ) -> ResearchProject:
        _reject_extended_windows_input(directory)
        requested = Path(directory).expanduser()
        if not requested.is_absolute():
            raise ValueError("Study destination must be absolute")
        checked_text(title, "Study title")
        if type(schema_version) is not int or schema_version not in SUPPORTED_SCHEMAS:
            raise ValueError("Unsupported study schema version")
        parent = requested.parent.resolve(strict=True)
        destination = parent / requested.name
        if destination.exists() or destination.is_symlink():
            raise ValueError(
                "Choose an absent study destination; existing work is never overwritten"
            )
        staging = Path(tempfile.mkdtemp(prefix=".loci-study-", dir=parent))
        try:
            cls._initialize_empty(staging, title, schema_version)
            _rename_noreplace(staging, destination)
            _fsync_directory(parent)
        except BaseException:
            # Only the positively created staging directory is cleanup-owned.
            for entry in (staging / "study.sqlite3", staging / "artifacts"):
                with suppress(OSError):
                    entry.rmdir() if entry.is_dir() else entry.unlink()
            with suppress(OSError):
                staging.rmdir()
            raise
        return cls(destination)

    @staticmethod
    def _directory_identity(directory: Path) -> tuple[int, int]:
        value = directory.lstat()
        if not stat.S_ISDIR(value.st_mode) or (
            os.name == "nt" and value.st_file_attributes & stat.FILE_ATTRIBUTE_REPARSE_POINT
        ):
            raise ValueError("Study directory was replaced or linked")
        return value.st_dev, value.st_ino

    def _check_layout(self) -> None:
        if self._directory_identity(self.root) != self._identity:
            raise ValueError("Study directory identity changed")
        if (
            self.arrays.is_symlink()
            or not self.arrays.is_dir()
            or (
                os.name == "nt"
                and self.arrays.lstat().st_file_attributes & stat.FILE_ATTRIBUTE_REPARSE_POINT
            )
        ):
            raise ValueError("Study artifact directory is missing or linked")
        for suffix in ("", "-wal", "-shm", "-journal"):
            file = Path(str(self.database) + suffix)
            try:
                st = file.lstat()
            except FileNotFoundError:
                continue
            if (
                stat.S_ISLNK(st.st_mode)
                or not stat.S_ISREG(st.st_mode)
                or (
                    os.name == "nt"
                    and (
                        st.st_nlink != 1
                        or st.st_file_attributes & stat.FILE_ATTRIBUTE_REPARSE_POINT
                    )
                )
            ):
                raise ValueError("Study database or journal is not a plain file")
        if not self.database.is_file():
            raise ValueError("Study database is missing")

    @contextmanager
    def connection(self, *, timeout: float = 10.0):
        self._check_layout()
        readonly = getattr(self, "_readonly_viewer", False)
        connection = sqlite3.connect(self.database, timeout=timeout)
        try:
            connection.execute("PRAGMA trusted_schema=OFF")
            connection.execute("PRAGMA foreign_keys=ON")
            connection.execute("PRAGMA synchronous=FULL")
            if readonly:
                connection.execute("PRAGMA query_only=ON")
            if hasattr(self, "schema_version"):
                version = connection.execute("PRAGMA user_version").fetchone()[0]
                meta = connection.execute(
                    "SELECT value FROM metadata WHERE key='project'"
                ).fetchone()
                current = parse_json(meta[0]) if meta is not None else {}
                if (
                    version != self.schema_version
                    or current.get("schema") != f"loci.study/v{version}"
                ):
                    raise ValueError("Study schema changed after opening")
                if current.get("project_id") != self.meta["project_id"]:
                    raise ValueError("Active project changed identity. Reopen the study.")
            yield connection
            self._check_layout()
            if not readonly:
                connection.commit()
        except BaseException:
            connection.rollback()
            raise
        finally:
            connection.close()

    def summary(self) -> dict[str, Any]:
        with self.connection() as connection:
            return {**self.meta, "counts": self._counts(connection)}

    @staticmethod
    def _counts(connection):
        counts = {
            table: connection.execute(f"SELECT count(*) FROM {table}").fetchone()[0]
            for table in ("sources", "results", "jobs")
        }
        fields = connection.execute(
            "SELECT count(*) FROM documents WHERE kind='boundary_comparison'"
        ).fetchone()[0]
        if fields:
            counts["boundary_comparisons"] = fields
        regions = connection.execute(
            "SELECT count(*) FROM documents WHERE kind='visium_region'"
        ).fetchone()[0]
        if regions:
            counts["visium_regions"] = regions
        runs = connection.execute(
            "SELECT count(*) FROM documents WHERE kind='instrument_run'"
        ).fetchone()[0]
        if runs:
            counts["instrument_runs"] = runs
        return counts

    def _use_imagej_calibration(self, path: str) -> bool:
        """Repeat imports of plain TIFFs use their saved pixel policy, even on a cold open."""
        with self.connection() as connection:
            row = connection.execute(
                "SELECT json_extract(record, '$.metadata.format') FROM sources "
                "WHERE json_extract(record, '$.private_path')=? LIMIT 1",
                (str(Path(path).resolve(strict=True)),),
            ).fetchone()
        return row is None or row[0] not in {"TIFF", "BigTIFF"}

    def register_source(
        self,
        path: str | Path,
        fingerprint: str,
        metadata: dict[str, Any],
        *,
        name: str | None = None,
        source_kind: str = "native",
        derivation: dict[str, Any] | None = None,
        relative_path: str | None = None,
        publication_guard: Callable[[], None] | None = None,
    ) -> dict[str, Any]:
        """Caller inspected pixels; registration independently verifies the source."""
        _reject_extended_windows_input(path)
        source = Path(path)
        if source_kind not in {"native", "whole_slide"}:
            raise ValueError("Unknown plain-file source reader")
        binding = {"source_kind": source_kind, "metadata": metadata, "sha256": fingerprint}
        validate_source_calibration(binding)
        if not source.is_absolute() or source.is_symlink() or not source.is_file():
            raise ValueError("Source must be an explicitly selected plain local file")
        source = source.resolve(strict=True)
        if source.is_relative_to(self.root):
            raise ValueError("Raw sources must remain outside the derived study directory")
        if not isinstance(fingerprint, str) or not SHA_PATTERN.fullmatch(fingerprint):
            raise ValueError("Source requires an exact SHA-256 fingerprint")
        actual, size = _plain_source_fingerprint(source, binding)
        if actual != fingerprint:
            raise ValueError("Source changed after inspection; import it again")
        if derivation is not None:
            from .research_vendor import validate_derivation

            derivation = validate_derivation(derivation, fingerprint, metadata)
            if derivation.get("schema") == "loci.dynacell-derived-source/v1":
                from .research_virtual_stain import validate_origin, verify_embedded_record

                if source_kind != "native":
                    raise ValueError("Virtual stain derivation requires a native source")

                validate_origin(
                    derivation["record"], self.source(derivation["record"]["source_id"])
                )
                verify_embedded_record(source, derivation["record"])
        display_name = checked_text(name or source.name, "Source name")
        with self.connection() as connection:
            for row in connection.execute("SELECT record FROM sources"):
                existing = parse_json(row[0])
                if existing.get("private_path") == str(source):
                    if existing["sha256"] != fingerprint:
                        raise ValueError(
                            "This registered source changed; preserve the previous study"
                        )
                    if existing.get("derivation") != derivation:
                        raise ValueError("Registered source has a different conversion derivation")
                    if (
                        metadata.get("format") in {"LIF", "CZI"}
                        and existing["metadata"].get("format") == metadata["format"]
                        and existing["metadata"].get("selected_series")
                        != metadata["selected_series"]
                    ):
                        # One immutable container can own several independent study fields.
                        continue
                    validate_source_calibration(existing, metadata)
                    if publication_guard:
                        publication_guard()
                    return self.public_source(existing)
            record = {
                "id": uuid.uuid4().hex,
                "name": display_name,
                "sha256": fingerprint,
                "size_bytes": size,
                "private_path": str(source),
                "private_relative_path": relative_path or source.name,
                "metadata": metadata,
                "created_at": timestamp(),
                "annotations": {},
                "source_kind": source_kind,
                "identity_kind": "full-file-sha256",
            }
            if derivation is not None:
                record["derivation"] = derivation
            connection.execute(
                "INSERT INTO sources VALUES(?,?)", (record["id"], canonical_json(record))
            )
            if publication_guard:
                publication_guard()
        return self.public_source(record)

    @staticmethod
    def public_source(record: dict[str, Any]) -> dict[str, Any]:
        from .source_browser_location import browser_location_for_source

        _virtual_stain_binding(record)
        public = {
            key: value
            for key, value in record.items()
            if not key.startswith("private_") and key != "browser_location"
        }
        location = browser_location_for_source(record)
        if location is not None:
            public["browser_location"] = location
        return public

    def register_zarr_source(
        self,
        path: str,
        *,
        name: str | None = None,
        image_group: str = "",
        multiscale_index: int | None = None,
    ) -> dict[str, Any]:
        record, adapter = self._register_zarr_source(
            path, name=name, image_group=image_group, multiscale_index=multiscale_index
        )
        adapter.close()
        return record

    def _register_zarr_source(
        self,
        path: str,
        *,
        name: str | None = None,
        image_group: str = "",
        multiscale_index: int | None = None,
    ) -> tuple[dict[str, Any], ZarrAdapter]:
        """Register a strictly opened store and transfer its reader after commit."""
        from .zarr_adapter import ZarrAdapter

        _reject_extended_windows_input(path)
        source = Path(path)
        if not source.is_absolute() or source.is_symlink() or not source.is_dir():
            raise ValueError("Select an explicit plain local OME-Zarr directory")
        source = source.resolve(strict=True)
        if source.is_relative_to(self.root) or self.root.is_relative_to(source):
            raise ValueError("Raw OME-Zarr and derived study directories must be independent")
        adapter = ZarrAdapter(
            str(source), image_group=image_group, multiscale_index=multiscale_index
        )
        try:
            receipt = adapter.opening_receipt
            if (
                receipt.content_manifest_sha256 != adapter.metadata.sha256
                or not SHA_PATTERN.fullmatch(receipt.content_manifest_sha256)
            ):
                raise ValueError("OME-Zarr reader did not provide a verified SHA-256 receipt")
            locator = {
                "path": str(source),
                "image_group": image_group,
                "multiscale_index": multiscale_index,
            }
            with self.connection() as connection:
                for row in connection.execute("SELECT record FROM sources"):
                    existing = parse_json(row[0])
                    if existing.get("private_zarr_selection") == locator:
                        if existing["sha256"] != receipt.content_manifest_sha256:
                            raise ValueError("This registered OME-Zarr source changed")
                        record = existing
                        break
                else:
                    record = {
                        "id": uuid.uuid4().hex,
                        "name": checked_text(name or source.name, "Source name"),
                        "sha256": receipt.content_manifest_sha256,
                        "size_bytes": receipt.source_size_bytes,
                        "private_zarr_selection": locator,
                        "metadata": adapter.public_metadata(),
                        "created_at": timestamp(),
                        "annotations": {},
                        "source_kind": "ome_zarr",
                        "identity_kind": "tree-content-manifest-sha256",
                    }
                    connection.execute(
                        "INSERT INTO sources VALUES(?,?)", (record["id"], canonical_json(record))
                    )
                adapter._bind_registered_source(record, recheck_inventory=True)
            return self.public_source(record), adapter
        except BaseException:
            adapter.close()
            raise

    def register_medical_source(
        self,
        selected: str | Path | list[str],
        *,
        name: str | None = None,
    ) -> dict[str, Any]:
        from .medical_image import inspect_medical

        paths = selected if isinstance(selected, list) else [str(selected)]
        if not paths or len(paths) > 10_000:
            raise ValueError("Medical import requires a bounded explicit file selection")
        canonical = []
        for item in paths:
            _reject_extended_windows_input(item)
            candidate = Path(item)
            if not candidate.is_absolute() or candidate.is_symlink() or not candidate.is_file():
                raise ValueError("Medical sources must be explicitly selected plain files")
            path = candidate.resolve(strict=True)
            if path.is_relative_to(self.root):
                raise ValueError("Raw medical sources must remain outside the derived study")
            canonical.append(str(path))
        selected_value = canonical if isinstance(selected, list) else canonical[0]
        inspection = inspect_medical(selected_value)
        metadata = inspection.to_dict()
        fingerprint = inspection.source_identity.removeprefix("sha256:")
        if not SHA_PATTERN.fullmatch(fingerprint):
            raise ValueError("Medical reader did not provide a verified SHA-256 source identity")
        with self.connection() as connection:
            for row in connection.execute("SELECT record FROM sources"):
                existing = parse_json(row[0])
                if existing.get("private_medical_selection") == selected_value:
                    if existing["sha256"] != fingerprint:
                        raise ValueError("Registered medical source changed")
                    return self.public_source(existing)
            record = {
                "id": uuid.uuid4().hex,
                "name": checked_text(
                    name
                    or ("DICOM series" if isinstance(selected, list) else Path(canonical[0]).name),
                    "Source name",
                ),
                "sha256": fingerprint,
                "size_bytes": inspection.encoded_bytes,
                "private_medical_selection": selected_value,
                "metadata": metadata,
                "created_at": timestamp(),
                "annotations": {},
                "source_kind": "medical",
                "identity_kind": "ordered-medical-source-manifest-sha256",
            }
            connection.execute(
                "INSERT INTO sources VALUES(?,?)", (record["id"], canonical_json(record))
            )
        return self.public_source(record)

    def source(
        self,
        source_id: str,
        *,
        verify: bool = False,
        native_metadata_fields: tuple[str, ...] = (),
        check: Callable[[], None] | None = None,
    ) -> dict[str, Any]:
        with self.connection() as connection:
            row = connection.execute(
                "SELECT record FROM sources WHERE id=?", (checked_id(source_id),)
            ).fetchone()
        if row is None:
            raise ValueError("Source is not registered in this study")
        record = parse_json(row[0])
        _virtual_stain_binding(record)
        if verify:
            validate_source_calibration(record)
            if record.get("locator_state") == "relink-required":
                raise SourceLocatorUnavailable(
                    "Source locator is unavailable after interchange; relink an exact local copy"
                )
            if record.get("source_kind") == "medical":
                from .medical_image import inspect_medical

                inspection = inspect_medical(record["private_medical_selection"])
                actual = inspection.source_identity.removeprefix("sha256:")
                size = inspection.encoded_bytes
            elif record.get("source_kind") == "ome_zarr":
                from .ome_zarr import OMEZarrSession

                locator = record["private_zarr_selection"]
                with OMEZarrSession(
                    locator["path"],
                    image_group=locator["image_group"],
                    multiscale_index=locator["multiscale_index"],
                    strict=True,
                ) as session:
                    receipt = session.opening_receipt
                    if receipt is None:
                        raise ValueError("OME-Zarr verification did not return a strict receipt")
                actual, size = receipt.content_manifest_sha256, receipt.source_size_bytes
            elif (
                record.get("source_kind") == "native"
                and record["metadata"].get("format") in {"OME-TIFF", IMAGEJ_TIFF, "LIF", "CZI"}
            ):
                from .native_image import (
                    NativeImageError,
                    NativeImageSession,
                    NativeSourceChangedError,
                )

                # Consolidate calibrated source verification into a single streaming SHA-256
                # pass while retaining symlink refusal, actual size, stat stability,
                # calibration, requested metadata fields, and cancellation checks.
                source_path = Path(record["private_path"])
                try:
                    if source_path.is_symlink():
                        raise ValueError(
                            "Registered source changed or is unavailable; relink an exact copy"
                        )
                    before = source_path.stat()
                except FileNotFoundError:
                    raise SourceLocatorUnavailable(
                        "Registered source is unavailable. Relink an exact copy."
                    ) from None
                except OSError:
                    raise ValueError(
                        "Registered source changed or is unavailable; relink an exact copy"
                    ) from None
                if not stat.S_ISREG(before.st_mode) or before.st_size != record["size_bytes"]:
                    raise ValueError(
                        "Registered source changed or is unavailable; relink an exact copy"
                    )
                if check is not None:
                    check()
                try:
                    with NativeImageSession(
                        record["private_path"],
                        series=record["metadata"]["selected_series"],
                        expected_sha256=record["sha256"],
                        check=check,
                    ) as session:
                        actual = session.metadata.sha256
                        current_metadata = asdict(session.metadata)
                        if source_path.is_symlink():
                            raise ValueError(
                                "Registered source changed or is unavailable; relink an exact copy"
                            )
                        after = source_path.stat()
                        before_id = (
                            before.st_dev,
                            before.st_ino,
                            before.st_size,
                            before.st_mtime_ns,
                        )
                        after_id = (after.st_dev, after.st_ino, after.st_size, after.st_mtime_ns)
                        if (
                            before_id != after_id
                            or actual != record["sha256"]
                            or after.st_size != record["size_bytes"]
                        ):
                            raise ValueError(
                                "Registered source changed or is unavailable; relink an exact copy"
                            )
                        validate_source_calibration(record, current_metadata)
                        for field in native_metadata_fields:
                            if canonical_json(record["metadata"][field]) != canonical_json(
                                current_metadata[field]
                            ):
                                raise ValueError("Saved metadata disagrees with the native image")
                        _virtual_stain_binding(record, record["private_path"])
                except (NativeImageError, NativeSourceChangedError, OSError) as exc:
                    raise ValueError(
                        "Registered source changed or is unavailable; relink an exact copy"
                    ) from exc
                return record
            else:
                actual, size = _sha256_file_stable(
                    Path(record["private_path"]), reject_symlink=True, check=check
                )
            if actual != record["sha256"] or size != record["size_bytes"]:
                raise ValueError(
                    "Registered source changed or is unavailable; relink an exact copy"
                )
        return record

    def _source_stat_identity(self, record: dict[str, Any]) -> Any:
        kind = record.get("source_kind")
        if kind == "medical":
            from .medical_image import medical_file_identities

            return ("medical", medical_file_identities(record["private_medical_selection"]))
        if kind == "ome_zarr":
            from .ome_zarr import _inventory, _root_dir_identity

            root = Path(record["private_zarr_selection"]["path"])
            root_id = _root_dir_identity(root)
            entries = _inventory(root)
            if _root_dir_identity(root) != root_id:
                raise ValueError("OME-Zarr directory changed during stat check")
            return (
                "ome_zarr",
                root_id,
                tuple(
                    (
                        rel,
                        entry.kind,
                        entry.device,
                        entry.inode,
                        entry.size,
                        entry.mtime_ns,
                        entry.ctime_ns,
                    )
                    for rel, entry in sorted(entries.items())
                ),
            )
        path = Path(record["private_path"])
        if path.is_symlink():
            raise ValueError("Registered source symlink is unsupported")
        st = path.stat()
        if not stat.S_ISREG(st.st_mode):
            raise ValueError("Registered source is not a regular file")
        # A warm path/stat match cannot authorize a different scientific record.
        metadata_identity = None
        if record["metadata"].get("format") in {IMAGEJ_TIFF, "LIF", "CZI"}:
            metadata_identity = hashlib.sha256(canonical_json(record["metadata"]).encode()).digest()
        return (
            "file",
            str(path.resolve(strict=True)),
            metadata_identity,
            st.st_dev,
            st.st_ino,
            st.st_size,
            st.st_mtime_ns,
            getattr(st, "st_ctime_ns", 0),
        )

    def verify_source_identity(
        self,
        source_id: str,
        *,
        check: Callable[[], None] | None = None,
    ) -> dict[str, Any]:
        """ADR-0006 identity-checked navigation with strict fallback on cold or changed sources."""
        record = self.source(source_id, verify=False)
        validate_source_calibration(record)
        if record.get("locator_state") == "relink-required":
            raise SourceLocatorUnavailable(
                "Source locator is unavailable after interchange; relink an exact local copy"
            )
        cache: dict[str, tuple[str, int, Any, Any]] = getattr(
            self, "_verified_source_identities", {}
        )
        if not hasattr(self, "_verified_source_identities"):
            self._verified_source_identities = cache
        try:
            current_stat = self._source_stat_identity(record)
        except Exception:
            cache.pop(source_id, None)
            return self.source(source_id, verify=True, check=check)
        cached = cache.get(source_id)
        expected_key = (
            record["sha256"],
            record["size_bytes"],
            record.get("relinked_at"),
            current_stat,
        )
        if cached == expected_key:
            return record
        cache.pop(source_id, None)
        verified = self.source(source_id, verify=True, check=check)
        try:
            after_stat = self._source_stat_identity(verified)
        except Exception:
            return verified
        if after_stat == current_stat:
            cache[source_id] = (
                verified["sha256"],
                verified["size_bytes"],
                verified.get("relinked_at"),
                after_stat,
            )
        return verified

    def list_sources(self) -> list[dict[str, Any]]:
        with self.connection() as connection:
            return [
                self.public_source(parse_json(row[0]))
                for row in connection.execute("SELECT record FROM sources ORDER BY rowid")
            ]

    def relink(self, source_id: str, candidate: str | Path) -> dict[str, Any]:
        _reject_extended_windows_input(candidate)
        source = self.source(source_id)
        previous = canonical_json(source)
        path = Path(candidate)
        if source.get("source_kind") == "ome_zarr":
            from .ome_zarr import OMEZarrSession

            locator = source["private_zarr_selection"]
            with OMEZarrSession(
                path,
                image_group=locator["image_group"],
                multiscale_index=locator["multiscale_index"],
                strict=True,
            ) as session:
                receipt = session.opening_receipt
                if receipt is None:
                    raise ValueError("OME-Zarr verification did not return a strict receipt")
            actual, size = receipt.content_manifest_sha256, receipt.source_size_bytes
            updated = {
                "private_zarr_selection": {**locator, "path": str(path.resolve(strict=True))}
            }
        elif source.get("source_kind") == "medical":
            from .medical_image import inspect_medical

            if isinstance(source["private_medical_selection"], list):
                raise ValueError("DICOM relinking requires explicit replacement series selection")
            inspection = inspect_medical(str(path))
            actual, size = (
                inspection.source_identity.removeprefix("sha256:"),
                inspection.encoded_bytes,
            )
            updated = {"private_medical_selection": str(path.resolve(strict=True))}
        else:
            if not path.is_absolute() or path.is_symlink() or not path.is_file():
                raise ValueError("Relink requires an explicitly selected plain file")
            actual, size = _plain_source_fingerprint(path, source)
            updated = {"private_path": str(path.resolve(strict=True))}
        if actual != source["sha256"] or size != source["size_bytes"]:
            raise ValueError("Relink rejected: selected bytes do not exactly match the source")
        _virtual_stain_binding(source, path)
        source.update(updated)
        source.pop("locator_state", None)
        source["relinked_at"] = timestamp()
        with self.connection() as connection:
            connection.execute("BEGIN IMMEDIATE")
            current = connection.execute(
                "SELECT record FROM sources WHERE id=?", (source_id,)
            ).fetchone()
            if current is None or canonical_json(parse_json(current[0])) != previous:
                raise ValueError(
                    "The source changed while verifying the replacement; preview it again"
                )
            connection.execute(
                "UPDATE sources SET record=? WHERE id=?", (canonical_json(source), source_id)
            )
        return self.public_source(source)

    def put_document(
        self,
        kind: str,
        document_id: str,
        record: dict[str, Any],
        *,
        expected_revision: int,
        publication_guard: Callable[[], None] | None = None,
    ) -> dict[str, Any]:
        if kind not in {
            "sample",
            "recipe",
            "display",
            "volume_regions",
            "volume_spheres",
            "volume_view",
            "volume_view_presence",
            "volume_view_request",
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
            "training_dataset",
            "training_run",
            "training_result",
            "training_model",
            "training_review",
            "training_offer",
            "training_proposal",
            "training_selection",
            "training_evaluation",
            "training_calibration",
            "comparison",
            "workspace",
            "large_exchange_grant",
            "large_export_grant",
            "data_export_grant",
            "labels_import_grant",
            "controlled_method",
            "controlled_method_authority",
            "controlled_method_output_grant",
            "workflow",
            "workflow_run",
            "workflow_export",
            "population_group",
            "exploration",
            "intensity_report",
            "observation_table",
            "observation_population",
            "observation_contrast",
            "boundary_comparison",
            "visium_region",
            "instrument_run",
            "observation_polygon",
            "observation_pca",
            "cytassist_view",
            "intensity_export_grant",
            "spatial_density_report",
            "spatial_density_export_grant",
            "wound_closure_report",
            "wound_closure_export_grant",
        }:
            raise ValueError("Unsupported study document kind")
        checked_id(document_id)
        if kind in {
            "training_dataset",
            "training_run",
            "training_result",
            "training_model",
            "training_review",
            "training_proposal",
            "training_selection",
            "training_evaluation",
            "training_calibration",
        } and (type(expected_revision) is not int or expected_revision != 0):
            raise ValueError("Training records are immutable")
        if kind == "training_dataset":
            from .training_dataset import verify_dataset

            verify_dataset({"kind": kind, "revision": 1, "data": record})
        if kind == "spotiflow_points":
            from .spotiflow import validate

            if type(expected_revision) is not int or expected_revision != 0:
                raise ValueError("Imported Spotiflow tables are immutable")
            validate(record, self.source(record["source_id"]), document_id)
        if kind == "organoidtracker_positions":
            from .organoid_positions_workbench import validate

            if type(expected_revision) is not int or expected_revision != 0:
                raise ValueError("Saved OrganoidTracker position sets are immutable")
            validate(record, self.source(record["source_id"]), document_id)
        if kind == "organoidtracker_graph":
            from .organoidtracker import validate

            if expected_revision != 0:
                raise ValueError("Imported OrganoidTracker graphs are immutable")
            validate(record, self.source(record["source_id"]), document_id)
        if kind == "controlled_method":
            from .research_methods import validate_package_document

            method = validate_package_document(record)
            if expected_revision != 0 or document_id != method.manifest_sha256[:32]:
                raise ValueError("Controlled method packages are immutable; import a new identity")
        if kind == "observation_table":
            from .experiment_observations import validate_document

            if type(expected_revision) is not int or expected_revision != 0:
                raise ValueError("Observation tables are immutable")
            validate_document(record, document_id, 1)
        if kind == "observation_contrast":
            from .experiment_observations import stored_report
            from .observation_contrast import replay

            if type(expected_revision) is not int or expected_revision != 0:
                raise ValueError("Saved paired comparisons are immutable")
            parent = stored_report(self, record.get("table_id"))
            replay({"id": document_id, "revision": 1, "data": record}, parent)
        if kind == "observation_pca":
            from .observation_pca import validate_retained

            if type(expected_revision) is not int or expected_revision != 0:
                raise ValueError("Saved cell PCA analyses are immutable")
            validate_retained(self, {"id": document_id, "revision": 1, "data": record})
        if kind in {"boundary_comparison", "visium_region"}:
            from .boundary_study import validate_field

            if type(expected_revision) is not int or expected_revision != 0:
                raise ValueError("Saved boundary comparisons are immutable")
            validate_field(kind, record, document_id, 1)
        if kind == "observation_polygon":
            from .observation_polygon import validate_retained

            if type(expected_revision) is not int or expected_revision != 0:
                raise ValueError("Saved cell polygons are immutable")
            validate_retained(self, {"id": document_id, "revision": 1, "data": record})
        if kind == "observation_population":
            from .observation_populations import validate_document

            if type(expected_revision) is not int or expected_revision != 0:
                raise ValueError("Saved cell populations are immutable")
            validate_document(record, document_id, 1)
        if kind == "intensity_report":
            from .experiment_intensity import validate_report

            validate_report(record)
            if expected_revision != 0 or document_id != record["report_hash"][:32]:
                raise ValueError("Intensity reports are immutable; create a new report")
        if kind == "spatial_density_report":
            from .research_spatial_density import validate_report

            validate_report(record)
            if expected_revision != 0 or document_id != record["report_hash"][:32]:
                raise ValueError("Spatial density reports are immutable; create a new report")
        if kind == "instrument_run":
            from .instrument_runs import validate_record

            validate_record(record, document_id)
        if kind == "wound_closure_report":
            from .research_wound_closure import validate_report

            validate_report(record)
            if expected_revision != 0 or document_id != record["report_hash"][:32]:
                raise ValueError("Wound reports are immutable; create a new report")
        if (
            isinstance(expected_revision, bool)
            or not isinstance(expected_revision, int)
            or expected_revision < 0
        ):
            raise ValueError("Expected document revision must be a non-negative integer")
        with self.connection() as connection:
            if (
                kind
                in {
                    "observation_table",
                    "spotiflow_points",
                    "organoidtracker_positions",
                    "lineage_review",
                }
                and publication_guard is not None
            ):
                # Keep bounded table pages until commit so
                # the final guard can verify the previous state on its read connections.
                connection.execute("PRAGMA cache_spill=OFF")
            connection.execute("BEGIN IMMEDIATE")
            existing = connection.execute(
                "SELECT revision FROM documents WHERE kind=? AND id=?", (kind, document_id)
            ).fetchone()
            revision = existing[0] if existing else 0
            if revision != expected_revision:
                raise ValueError("Study document changed; reload before editing")
            if kind == "instrument_run" and not revision:
                from .instrument_runs import check_capacity

                check_capacity(connection)
            if kind == "lineage_review":
                from .lineage_review import validate_append

                validate_append(connection, record, document_id, expected_revision)
            envelope = {
                "id": document_id,
                "kind": kind,
                "revision": revision + 1,
                "updated_at": timestamp(),
                "data": record,
            }
            if publication_guard is not None:
                publication_guard()
            serialized = canonical_json(envelope)
            if kind == "instrument_run":
                from .instrument_runs import MAX_RECORD_BYTES

                if len(serialized.encode()) > MAX_RECORD_BYTES:
                    raise ValueError("Instrument run metadata exceeds the supported limit")
            connection.execute(
                "INSERT OR REPLACE INTO documents VALUES(?,?,?,?)",
                (kind, document_id, revision + 1, serialized),
            )
            if kind == "cytassist_view" and "region" in record["view"]:
                from .cytassist_counts import retain_count

                retain_count(self, connection, record["view"])
            if publication_guard is not None:
                publication_guard()
        return envelope

    @staticmethod
    def _decode_document(kind, document_id, revision, raw):
        doc = parse_json(raw)
        if (
            not isinstance(doc, dict)
            or doc.get("kind") != kind
            or doc.get("id") != document_id
            or type(doc.get("revision")) is not int
            or doc["revision"] != revision
            or revision < 1
        ):
            raise ValueError("Study document does not match its index")
        data = doc.get("data")
        if kind != "instrument_run" and isinstance(data, dict) and "private_files" in data:
            raise ValueError("Unexpected private instrument locations in a study document")
        return doc

    def documents(self, kind: str, *, document_id: str | None = None) -> list[dict[str, Any]]:
        query = "SELECT kind,id,revision,record FROM documents WHERE kind=?"
        parameters = (kind,)
        if document_id is not None:
            query += " AND id=?"
            parameters += (checked_id(document_id),)
        with self.connection() as connection:
            return [
                self._decode_document(*row)
                for row in connection.execute(query + " ORDER BY rowid", parameters)
            ]

    def documents_by_kinds(self, kinds: Sequence[str]) -> dict[str, list[dict[str, Any]]]:
        grouped: dict[str, list[dict[str, Any]]] = {kind: [] for kind in kinds}
        if not grouped:
            return grouped
        placeholders = ",".join("?" for _ in grouped)
        with self.connection() as connection:
            for row in connection.execute(
                "SELECT kind,id,revision,record FROM documents "
                f"WHERE kind IN ({placeholders}) ORDER BY rowid",
                tuple(grouped),
            ):
                grouped[row[0]].append(self._decode_document(*row))
        return grouped

    def _artifact_file_path(self, filename: str) -> Path:
        """Return the internal filesystem path for one validated artifact filename."""
        if os.name == "nt":
            from .windows_paths import validate_component

            validate_component(filename)
        return _internal_windows_path(self.arrays / filename)

    def _iter_artifact_paths(self):
        """Yield internal filesystem paths for entries directly inside ``self.arrays``."""
        return _internal_windows_path(self.arrays).iterdir()

    def artifact_bytes_used(self) -> int:
        """Account for all regular names. A directory stat misses in-place growth."""
        self._check_layout()
        used = 0
        for path in self._iter_artifact_paths():
            try:
                info = path.lstat()
            except FileNotFoundError:
                continue
            if stat.S_ISREG(info.st_mode):
                used += info.st_size
        return used

    def store_array(self, array: np.ndarray) -> dict[str, Any]:
        array = np.asarray(array)
        if array.dtype.kind not in "buif" or not 1 <= array.ndim <= 5:
            raise ValueError("Artifacts require bounded real finite numeric arrays")
        if array.dtype.kind == "f" and not np.isfinite(array).all():
            raise ValueError("Artifacts require bounded real finite numeric arrays")
        return self._store_numeric(
            array.shape,
            str(array.dtype),
            array.nbytes,
            lambda stream: np.save(stream, array, allow_pickle=False),
        )

    def store_label_volume(self, shape, write_values):
        """Stage a single streamed ZYX correction in the ordinary immutable NPY store."""
        if len(shape) != 3 or any(type(n) is not int or n < 1 for n in shape):
            raise ValueError("Invalid volume correction grid")

        def write(stream):
            np_format.write_array_header_1_0(
                stream, {"descr": "<u4", "fortran_order": False, "shape": tuple(shape)}
            )
            start = stream.tell()
            write_values(stream)
            if stream.tell() - start != math.prod(shape) * 4:
                raise ValueError("Incomplete corrected label grid")

        return self._store_numeric(shape, "uint32", math.prod(shape) * 4, write)

    def _store_numeric(self, shape, dtype, nbytes, writer):
        if getattr(self, "_readonly_viewer", False):
            raise PermissionError("Read-only viewer handle cannot modify study artifacts")
        if nbytes > MAX_ARTIFACT_BYTES:
            raise ValueError("Array exceeds the per-artifact byte budget")
        if self.artifact_bytes_used() + nbytes + 4096 > self.meta["disk_budget_bytes"]:
            raise ValueError("Study artifact budget reached; export/archive a completed study")
        descriptor, temporary = tempfile.mkstemp(
            prefix=".array-", dir=_internal_windows_path(self.root)
        )
        temporary_path = Path(temporary)
        try:
            with os.fdopen(descriptor, "wb") as stream:
                writer(stream)
                stream.flush()
                os.fsync(stream.fileno())
            digest, size = _sha256_file_stable(temporary_path, reject_symlink=True)
            target = self._artifact_file_path(digest + ".npy")
            self._check_layout()
            try:
                _rename_noreplace(temporary_path, target)
            except FileExistsError:
                actual, existing_size = _sha256_file_stable(target, reject_symlink=True)
                if actual != digest or existing_size != size:
                    raise ValueError(
                        "Existing content-addressed artifact failed integrity verification"
                    ) from None
            _fsync_directory(self.arrays)
        finally:
            with suppress(FileNotFoundError):
                temporary_path.unlink()
        return {
            "sha256": digest,
            "bytes": size,
            "shape": list(shape),
            "dtype": dtype,
        }

    def _array_artifact_path(self, artifact: dict[str, Any]) -> Path:
        if not isinstance(artifact, dict) or set(artifact) != {
            "sha256",
            "bytes",
            "shape",
            "dtype",
        }:
            raise ValueError("Invalid array artifact descriptor")
        digest = artifact["sha256"]
        if not isinstance(digest, str) or not SHA_PATTERN.fullmatch(digest):
            raise ValueError("Invalid array artifact identity")
        if (
            isinstance(artifact["bytes"], bool)
            or not isinstance(artifact["bytes"], int)
            or not 1 <= artifact["bytes"] <= MAX_ARTIFACT_BYTES + 4096
        ):
            raise ValueError("Array artifact exceeds the read budget")
        shape = artifact["shape"]
        dtype = artifact["dtype"]
        if (
            not isinstance(shape, list)
            or not 1 <= len(shape) <= 5
            or any(
                isinstance(length, bool) or not isinstance(length, int) or length < 0
                for length in shape
            )
            or not isinstance(dtype, str)
            or not dtype
            or len(dtype) > 128
        ):
            raise ValueError("Invalid array artifact descriptor")
        self._check_layout()
        return self._artifact_file_path(digest + ".npy")

    def _open_array_artifact(self, artifact: dict[str, Any]) -> tuple[Path, str, int, np.memmap]:
        file = self._array_artifact_path(artifact)
        digest = artifact["sha256"]
        actual, size = _sha256_file_stable(file, reject_symlink=True)
        if actual != digest or size != artifact["bytes"]:
            raise ValueError("Array artifact hash/size verification failed")
        # mmap checks the actual NPY header without an allocation from an
        # untrusted claimed shape. Object/pickle data is always forbidden.
        array = np.load(file, allow_pickle=False, mmap_mode="r", max_header_size=16384)
        if (
            not isinstance(array, np.memmap)
            or not 1 <= array.ndim <= 5
            or array.nbytes > MAX_ARTIFACT_BYTES
            or array.dtype.kind not in "buif"
            or array.offset + array.nbytes != size
        ):
            raise ValueError("Array artifact header exceeds its dtype or memory contract")
        if list(array.shape) != artifact["shape"] or str(array.dtype) != artifact["dtype"]:
            raise ValueError("Array artifact geometry/dtype disagrees with its manifest")
        return file, digest, size, array

    @staticmethod
    def _array_is_finite_bounded(array: np.ndarray) -> bool:
        if array.dtype.kind in "bui":
            return True
        elements = max(1, ARRAY_VERIFY_CHUNK_BYTES // max(1, array.dtype.itemsize))
        iterator = np.nditer(
            array,
            flags=["external_loop", "buffered", "zerosize_ok"],
            op_flags=["readonly"],
            order="K",
            buffersize=elements,
        )
        return all(bool(np.isfinite(chunk).all()) for chunk in iterator)

    def verify_array(self, artifact: dict[str, Any]) -> None:
        """Verify an array artifact without materializing its numeric payload."""

        file, digest, size, array = self._open_array_artifact(artifact)
        try:
            finite = self._array_is_finite_bounded(array)
        finally:
            mm = getattr(array, "_mmap", None)
            if mm is not None:
                mm.close()
        after, after_size = _sha256_file_stable(file, reject_symlink=True)
        if after != digest or after_size != size or not finite:
            raise ValueError("Array artifact changed or contains invalid numerical values")

    def _read_verified_label_npy_header(
        self, stream: Any, shape: list[int], nbytes: int, expected_size: int
    ) -> bytes:
        # np.save uses NPY 1.0 for plain uint32. Bound the header before
        # reading its declared size, and parse only the authenticated bytes.
        prefix = stream.read(10)
        if len(prefix) != 10 or prefix[:8] != b"\x93NUMPY\x01\x00":
            raise ValueError("Label regions require an NPY 1.0 artifact")
        header_size = int.from_bytes(prefix[8:], "little")
        if header_size > 16384 or 10 + header_size + nbytes != expected_size:
            raise ValueError("Invalid label artifact header size")
        header = stream.read(header_size)
        actual_shape, fortran, dtype = np.lib.format.read_array_header_1_0(
            io.BytesIO(prefix[8:] + header), max_header_size=16384
        )
        if list(actual_shape) != shape or fortran or dtype != np.dtype("<u4"):
            raise ValueError("Label regions require the exact C-order little-endian ZYX grid")
        return prefix + header

    def read_label_region(
        self, artifact: dict[str, Any], starts: list[int], stops: list[int], max_bytes: int
    ) -> tuple[bytes, str]:
        """Copy XYZ half-open bounds from a C-order NPY while hashing its exact byte stream."""
        file = self._array_artifact_path(artifact)
        shape = artifact["shape"]
        nbytes = math.prod(shape) * 4
        if len(shape) != 3 or artifact["dtype"] != "uint32" or nbytes > MAX_ARTIFACT_BYTES:
            raise ValueError("Label regions require a bounded uint32 ZYX artifact")
        if (
            len(starts) != 3
            or len(stops) != 3
            or any(
                not 0 <= start < stop <= n
                for start, stop, n in zip(starts, stops, shape[::-1], strict=True)
            )
        ):
            raise ValueError("Invalid label crop")
        nx, ny, nz = (b - a for a, b in zip(starts, stops, strict=True))
        if nx * ny * nz * 4 > max_bytes:
            raise ValueError("Label crop exceeds the viewer byte bound")
        payload = bytearray(nx * ny * nz * 4)
        file_hash = hashlib.sha256()
        identity = canonical_json({"dtype": "<u4", "shape": artifact["shape"]}).encode()
        label_hash = hashlib.sha256(b"loci-label-array-v1\0" + identity + b"\0")
        # Parse, hash and copy bytes from one descriptor, including the header.
        row = 0
        width = nx * 4
        plane_rows, plane_width = shape[1:]
        before = file.lstat()
        if not stat.S_ISREG(before.st_mode) or before.st_size != artifact["bytes"]:
            raise ValueError("Invalid label artifact file")
        with os.fdopen(os.open(file, os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0)), "rb") as stream:
            opened = os.fstat(stream.fileno())
            if not os.path.samestat(opened, before):
                raise ValueError("Label artifact changed before region read")
            file_hash.update(
                self._read_verified_label_npy_header(stream, shape, nbytes, before.st_size)
            )
            offset = 0
            while offset < nbytes:
                chunk = stream.read(min(1024**2, nbytes - offset))
                if not chunk:
                    raise ValueError("Incomplete label artifact")
                file_hash.update(chunk)
                label_hash.update(chunk)
                end = offset + len(chunk)
                while row < ny * nz:
                    z, y = divmod(row, ny)
                    first = (
                        ((z + starts[2]) * plane_rows + y + starts[1]) * plane_width + starts[0]
                    ) * 4
                    if first >= end:
                        break
                    lo, hi = max(offset, first), min(end, first + width)
                    dest = row * width + lo - first
                    payload[dest : dest + hi - lo] = chunk[lo - offset : hi - offset]
                    if hi < first + width:
                        break
                    row += 1
                offset = end
            if stream.read(1) or file_hash.hexdigest() != artifact["sha256"]:
                raise ValueError("Label artifact hash changed during region read")
            after = file.lstat()
            if not os.path.samestat(opened, after) or before.st_mtime_ns != after.st_mtime_ns:
                raise ValueError("Label artifact replaced during region read")
        return bytes(payload), label_hash.hexdigest()

    def scan_label_volume(
        self,
        artifact: dict[str, Any],
        visitor: Callable[[int, np.ndarray], None] | None = None,
        *,
        chunk_bytes: int = 1024**2,
        guard: Callable[[], None] | None = None,
    ) -> str:
        """Stream a C-order <u4 ZYX NPY 1.0 artifact, verifying full-file and label hashes."""
        file = self._array_artifact_path(artifact)
        shape = artifact["shape"]
        nbytes = math.prod(shape) * 4
        if (
            len(shape) != 3
            or any(type(length) is not int or length < 1 for length in shape)
            or artifact["dtype"] != "uint32"
            or not 4 <= nbytes <= MAX_ARTIFACT_BYTES
        ):
            raise ValueError("Label regions require a bounded uint32 ZYX artifact")
        if (
            type(chunk_bytes) is not int
            or chunk_bytes < 4
            or chunk_bytes % 4 != 0
            or chunk_bytes > 16 * 1024**2
        ):
            raise ValueError("Invalid label scan chunk size")
        file_hash = hashlib.sha256()
        identity = canonical_json({"dtype": "<u4", "shape": artifact["shape"]}).encode()
        label_hash = hashlib.sha256(b"loci-label-array-v1\0" + identity + b"\0")
        before = file.lstat()
        if not stat.S_ISREG(before.st_mode) or before.st_size != artifact["bytes"]:
            raise ValueError("Invalid label artifact file")
        buf = bytearray(min(chunk_bytes, nbytes))
        mv = memoryview(buf)
        try:
            with os.fdopen(
                os.open(file, os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0)), "rb"
            ) as stream:
                opened = os.fstat(stream.fileno())
                if not os.path.samestat(opened, before):
                    raise ValueError("Label artifact changed before region read")
                file_hash.update(
                    self._read_verified_label_npy_header(stream, shape, nbytes, before.st_size)
                )
                offset = 0
                while offset < nbytes:
                    if guard is not None:
                        guard()
                    want = min(len(buf), nbytes - offset)
                    filled = 0
                    while filled < want:
                        got = stream.readinto(mv[filled:want])
                        if not got:
                            raise ValueError("Incomplete label artifact")
                        filled += got
                    chunk = mv[:want]
                    file_hash.update(chunk)
                    label_hash.update(chunk)
                    if visitor is not None:
                        values = np.frombuffer(chunk, dtype="<u4")
                        values.setflags(write=False)
                        try:
                            visitor(offset // 4, values)
                        finally:
                            del values
                    del chunk
                    offset += want
                if stream.read(1) or file_hash.hexdigest() != artifact["sha256"]:
                    raise ValueError("Label artifact hash changed during region read")
                after = file.lstat()
                if not os.path.samestat(opened, after) or before.st_mtime_ns != after.st_mtime_ns:
                    raise ValueError("Label artifact replaced during region read")
        finally:
            mv.release()
        if guard is not None:
            guard()
        return label_hash.hexdigest()

    @staticmethod
    def _drain_stream_sha256_bounded(
        stream: Any, file_hash: hashlib._Hash, remaining_budget: int
    ) -> bool:
        """Hash remaining bytes up to ``remaining_budget``; return False if stream exceeds it."""
        left = remaining_budget
        while left > 0:
            chunk = stream.read(min(1024 * 1024, left))
            if not chunk:
                return True
            file_hash.update(chunk)
            left -= len(chunk)
        return not stream.read(1)

    @staticmethod
    def _parse_npy_header(
        stream: Any,
        file_hash: hashlib._Hash,
        expected_size: int,
        artifact: dict[str, Any],
    ) -> tuple[tuple[int, ...], bool, np.dtype, int]:
        magic = stream.read(8)
        file_hash.update(magic)
        if len(magic) != 8 or magic[:6] != np_format.MAGIC_PREFIX:
            raise ValueError("Array artifact header exceeds its dtype or memory contract")
        version = (magic[6], magic[7])
        if version == (1, 0):
            read_header = np_format.read_array_header_1_0
            expected_len_size = 2
        elif version in ((2, 0), (3, 0)):
            read_header = np_format.read_array_header_2_0
            expected_len_size = 4
        else:
            raise ValueError("Array artifact header exceeds its dtype or memory contract")
        len_bytes = stream.read(expected_len_size)
        file_hash.update(len_bytes)
        if len(len_bytes) != expected_len_size:
            raise ValueError("Array artifact header exceeds its dtype or memory contract")
        header_len = int.from_bytes(len_bytes, "little")
        if header_len > 16384:
            raise ValueError("Header length exceeds max_header_size (16384)")
        if 8 + expected_len_size + header_len > expected_size:
            raise ValueError("Array artifact header exceeds its dtype or memory contract")
        header_body = stream.read(header_len)
        file_hash.update(header_body)
        if len(header_body) != header_len:
            raise ValueError("Array artifact hash/size verification failed")
        actual_shape, fortran, dtype = read_header(
            io.BytesIO(len_bytes + header_body), max_header_size=16384
        )
        if (
            not 1 <= len(actual_shape) <= 5
            or any(dim < 0 for dim in actual_shape)
            or dtype.hasobject
            or dtype.subdtype is not None
            or dtype.fields is not None
            or dtype.kind not in "buif"
        ):
            raise ValueError("Array artifact header exceeds its dtype or memory contract")
        nbytes = math.prod(actual_shape) * dtype.itemsize
        if (
            nbytes > MAX_ARTIFACT_BYTES
            or 8 + expected_len_size + header_len + nbytes != expected_size
        ):
            raise ValueError("Array artifact header exceeds its dtype or memory contract")
        if list(actual_shape) != artifact["shape"] or str(dtype) != artifact["dtype"]:
            raise ValueError("Array artifact geometry/dtype disagrees with its manifest")
        return actual_shape, fortran, dtype, nbytes

    def _load_array_via_open_artifact(self, artifact: dict[str, Any]) -> np.ndarray:
        file, digest, size, array = self._open_array_artifact(artifact)
        try:
            output = np.array(array)
        finally:
            mm = getattr(array, "_mmap", None)
            if mm is not None:
                mm.close()
        after, after_size = _sha256_file_stable(file, reject_symlink=True)
        finite = output.dtype.kind != "f" or bool(np.isfinite(output).all())
        if after != digest or after_size != size or not finite:
            raise ValueError("Array artifact changed or contains invalid numerical values")
        output.flags.writeable = False
        return output

    def load_array(self, artifact: dict[str, Any]) -> np.ndarray:
        if (
            "_open_array_artifact" in self.__dict__
            or type(self)._open_array_artifact is not _ORIGINAL_OPEN_ARRAY_ARTIFACT
        ):
            return self._load_array_via_open_artifact(artifact)
        file = self._array_artifact_path(artifact)
        digest = artifact["sha256"]
        expected_size = artifact["bytes"]
        before = file.lstat()
        if stat.S_ISLNK(before.st_mode):
            raise ValueError(f"'{file.name}' must be a regular file, not a symbolic link")
        if not stat.S_ISREG(before.st_mode):
            raise ValueError(f"'{file.name}' must be a regular file")
        if before.st_size != expected_size:
            raise ValueError("Array artifact hash/size verification failed")
        before_identity = (before.st_dev, before.st_ino, before.st_size, before.st_mtime_ns)
        flags = os.O_RDONLY | getattr(os, "O_CLOEXEC", 0) | getattr(os, "O_NOFOLLOW", 0)
        descriptor = os.open(file, flags)
        file_hash = hashlib.sha256()
        try:
            opened = os.fstat(descriptor)
            if (
                not stat.S_ISREG(opened.st_mode)
                or (opened.st_dev, opened.st_ino, opened.st_size, opened.st_mtime_ns)
                != before_identity
            ):
                raise RuntimeError("Array artifact changed before it could be verified")
            with os.fdopen(descriptor, "rb", closefd=False) as stream:
                try:
                    actual_shape, fortran, dtype, nbytes = self._parse_npy_header(
                        stream, file_hash, expected_size, artifact
                    )
                except (ValueError, SyntaxError, tokenize.TokenError) as exc:
                    remaining = max(0, expected_size - stream.tell())
                    within_budget = self._drain_stream_sha256_bounded(stream, file_hash, remaining)
                    if not within_budget or file_hash.hexdigest() != digest:
                        raise ValueError("Array artifact hash/size verification failed") from None
                    if isinstance(exc, ValueError):
                        raise
                    raise ValueError(
                        "Array artifact header exceeds its dtype or memory contract"
                    ) from None
                raw = np.empty(
                    actual_shape[::-1] if fortran else actual_shape, dtype=dtype, order="C"
                )
                if nbytes > 0:
                    mv = memoryview(raw).cast("B")
                    try:
                        offset = 0
                        while offset < nbytes:
                            want = min(1024 * 1024, nbytes - offset)
                            got = stream.readinto(mv[offset : offset + want])
                            if not got:
                                raise ValueError("Array artifact hash/size verification failed")
                            file_hash.update(mv[offset : offset + got])
                            offset += got
                    finally:
                        mv.release()
                if stream.read(1):
                    raise ValueError("Array artifact hash/size verification failed")
            opened_after = os.fstat(descriptor)
            if (
                opened_after.st_dev,
                opened_after.st_ino,
                opened_after.st_size,
                opened_after.st_mtime_ns,
            ) != before_identity:
                raise RuntimeError("Array artifact changed while it was being verified")
        finally:
            os.close(descriptor)
        after = file.lstat()
        if (
            stat.S_ISLNK(after.st_mode)
            or (after.st_dev, after.st_ino, after.st_size, after.st_mtime_ns) != before_identity
        ):
            raise RuntimeError("Array artifact changed while it was being verified")
        if file_hash.hexdigest() != digest:
            raise ValueError("Array artifact hash/size verification failed")
        post_digest, post_size = _sha256_file_stable(file, reject_symlink=True)
        if post_digest != digest or post_size != expected_size:
            raise ValueError("Array artifact changed or contains invalid numerical values")
        if raw.dtype.kind == "f" and not np.isfinite(raw).all():
            raise ValueError("Array artifact changed or contains invalid numerical values")
        raw.flags.writeable = False
        return raw.T if fortran else raw

    def save_result(
        self,
        *,
        source_id: str,
        kind: str,
        arrays: dict[str, np.ndarray],
        provenance: dict[str, Any],
        parent_id: str | None = None,
        corrected_volume: dict[str, Any] | None = None,
        job_id: str | None = None,
        publication_guard: Callable[[], None] | None = None,
    ) -> dict[str, Any]:
        source = self.source(source_id, verify=True)
        if source.get("derivation") is not None:
            from .research_vendor import validate_derivation

            derivation = validate_derivation(
                source["derivation"], source["sha256"], source["metadata"]
            )
            if "source_derivation" in provenance and provenance["source_derivation"] != derivation:
                raise ValueError("Result origin differs from its immutable derived source")
            provenance = {**provenance, "source_derivation": derivation}
        elif "source_derivation" in provenance:
            raise ValueError("Result claims a derivation absent from its registered source")
        if parent_id is not None:
            parent = self.result(parent_id)
            if parent["source_id"] != source_id:
                raise ValueError("Correction parent belongs to another source")
        checked_text(kind, "Result kind", 64)
        if corrected_volume is not None:
            if arrays or parent_id is None or kind != "volume-correction" or job_id is not None:
                raise ValueError("Streamed labels require a volume correction parent")
            image = parent["arrays"]["image"]
            if (
                corrected_volume["shape"] != parent["arrays"]["labels"]["shape"]
                or image["shape"] != corrected_volume["shape"]
                or provenance["parent_result"]
                != {
                    "result_id": parent["id"],
                    "revision_hash": parent["revision_hash"],
                    "source_id": parent["source_id"],
                    "source_sha256": parent["source_sha256"],
                }
                or self.scan_label_volume(corrected_volume)
                != provenance["volume_edit"]["output_sha256"]
            ):
                raise ValueError("Corrected volume differs from the verified edit")
            self.verify_array(image)
            artifacts = {"image": image, "labels": corrected_volume}
        elif (
            not arrays
            or len(arrays) > 16
            or any(not ARRAY_NAME_PATTERN.fullmatch(k) for k in arrays)
        ):
            raise ValueError("Result requires 1-16 named numeric artifacts")
        else:
            artifacts = {key: self.store_array(array) for key, array in arrays.items()}
        # Artifact staging may take seconds. Recheck all scientific inputs at
        # publication, including explicitly bound flat/dark-field references.
        if self.source(source_id, verify=True)["sha256"] != source["sha256"]:
            raise ValueError("Source identity changed during result staging")
        references = provenance.get("references", {})
        if not isinstance(references, dict) or len(references) > 16:
            raise ValueError("Result reference bindings are invalid")
        for reference in references.values():
            if (
                self.source(reference["source_id"], verify=True)["sha256"]
                != reference["source_sha256"]
            ):
                raise ValueError("A bound reference changed during result staging")
        record = {
            "id": uuid.uuid4().hex,
            "schema": "loci.research-result/v1",
            "source_id": source_id,
            "source_sha256": source["sha256"],
            "kind": kind,
            "parent_id": parent_id,
            "created_at": timestamp(),
            "engine_version": ENGINE_VERSION,
            "arrays": artifacts,
            "provenance": provenance,
        }
        from .research_result_extensions import validate_project as validate_extension

        validate_extension(self, record, arrays=arrays, check=publication_guard)
        if kind in {"temporal-tracking", "tracking"} or "tracking" in provenance:
            from .research_temporal import project_inputs

            project_inputs(self, record, verify_arrays=True)
        if kind == "tissue-model-regions" or "tissue_model" in provenance:
            from .research_tissue_models import validate_arrays, validate_source

            validate_source(record, source)
            tissue_parent = self.result(parent_id) if parent_id is not None else None
            validate_arrays(
                record, arrays, parent=tissue_parent, check=publication_guard or (lambda: None)
            )
        if kind == "morphometrics" or "morphometrics" in provenance:
            from .research_morphometrics import (
                project_parents,
                validate_project_arrays,
                validate_source,
            )

            project_parents(self, record)
            validate_source(record, source)
            validate_project_arrays(self, record, arrays=arrays)
        if kind == "perinuclear-enrichment" or "perinuclear" in provenance:
            from .research_perinuclear import validate_record, validate_source

            validate_record(record)
            validate_source(record, source)
        if kind == "spatial-distance-bands" or "spatial" in provenance:
            from .research_spatial import validate_parents

            validate_parents(
                record,
                {
                    b["result_id"]: self.result(b["result_id"])
                    for b in provenance["spatial"]["inputs"].values()
                },
            )
        record["revision_hash"] = hashlib.sha256(canonical_json(record).encode()).hexdigest()
        with self.connection() as connection:
            connection.execute("BEGIN IMMEDIATE")
            if publication_guard is not None:
                publication_guard()
            if kind == "tissue-model-regions" or "tissue_model" in provenance:
                from .research_tissue_integration import project_records

                project_records(self, record, arrays=True, check=publication_guard)
            if job_id is not None:
                job_row = connection.execute(
                    "SELECT record FROM jobs WHERE id=?", (checked_id(job_id),)
                ).fetchone()
                if job_row is None:
                    raise ValueError("Publication job is not part of this study")
                job = parse_json(job_row[0])
                if job["state"] != "running" or job["cancel_requested"]:
                    raise ValueError("Job was cancelled or stopped before publication")
                if job["request"].get("source_id") != source_id:
                    raise ValueError("Publication job belongs to a different source")
                # Inner native checks may reuse exact-job immutable method
                # identities; this mandatory transaction-local full check never
                # does, and also covers callers without a graph guard callback.
                from .research_workflow_graph import guard_node_publication

                if guard_node_publication(self, job) and publication_guard is not None:
                    publication_guard()
                job.update(
                    state="succeeded",
                    progress=1.0,
                    result_ids=[record["id"]],
                    finished_at=timestamp(),
                    updated_at=timestamp(),
                )
                connection.execute(
                    "UPDATE jobs SET record=? WHERE id=?", (canonical_json(job), job_id)
                )
            connection.execute(
                "INSERT INTO results VALUES(?,?)", (record["id"], canonical_json(record))
            )
        return record

    def save_tiled_result(
        self,
        *,
        source_id: str,
        kind: str,
        arrays: dict[str, dict[str, Any]],
        provenance: dict[str, Any],
        object_table: dict[str, Any],
        label_sha256: str,
        parent_id: str | None = None,
        job_id: str | None = None,
        result_id: str | None = None,
        created_at: str | None = None,
        publication_guard: Callable[[], None] | None = None,
    ) -> dict[str, Any]:
        """Atomically publish a fully verified v2 result after artifact staging."""
        if getattr(self, "_readonly_viewer", False):
            raise PermissionError("Read-only viewer handle cannot modify study artifacts")
        if self.schema_version != 2:
            raise ValueError("Tiled results require a new v2 study")
        from .research_tiled_store import (
            iter_object_rows,
            validate_grid,
            validate_object_table_descriptor,
            verify_label_grid_and_collect,
        )

        # Keep the staged record independent of the caller's mutable argument.
        validate_object_table_descriptor(object_table)
        supplied_table = object_table
        object_table = object_table.copy()
        checked_text(kind, "Result kind", 64)
        if (
            not isinstance(arrays, dict)
            or set(arrays) != {"image", "labels"}
            or not isinstance(provenance, dict)
            or any(
                not isinstance(provenance.get(key), dict) or not provenance[key]
                for key in ("geometry", "selection", "runtime")
            )
            or provenance.get("measurement_basis") != "raw-selected-channel-values-on-result-grid"
            or not any(
                isinstance(provenance.get(key), dict) and bool(provenance[key])
                for key in ("recipe", "processing", "segmentation")
            )
            or "measurements" in provenance
        ):
            raise ValueError("Tiled result requires image/labels and complete bounded provenance")
        canonical_json(provenance)
        source = self.source(source_id, verify=True, check=publication_guard)
        if source.get("derivation") is not None:
            from .research_vendor import validate_derivation

            derivation = validate_derivation(
                source["derivation"], source["sha256"], source["metadata"]
            )
            if "source_derivation" in provenance and provenance["source_derivation"] != derivation:
                raise ValueError("Result origin differs from its immutable derived source")
            provenance = {**provenance, "source_derivation": derivation}
        elif "source_derivation" in provenance:
            raise ValueError("Result claims a derivation absent from its registered source")
        if parent_id is not None:
            parent = self.result(parent_id)
            if parent["source_id"] != source_id or parent["schema"] != "loci.research-result/v2":
                raise ValueError("Correction parent is not a matching tiled result")
        image, labels = arrays["image"], arrays["labels"]
        validate_grid(self, image, verify=True, check=publication_guard)
        validate_grid(self, labels, verify=False, check=publication_guard)
        if (
            image["dtype"] not in {"uint8", "uint16"}
            or labels["dtype"] != "uint32"
            or image["shape"] != labels["shape"]
        ):
            raise ValueError("Tiled result image and uint32 labels must share a YX grid")
        if not isinstance(label_sha256, str) or not SHA_PATTERN.fullmatch(label_sha256):
            raise ValueError("Invalid canonical label value hash")
        # Fuse label shard SHA-256 verification, canonical row-major hash, and unique
        # label collection into one pass while preserving exact hash/label/abort semantics.
        actual_label_hash, grid_labels = verify_label_grid_and_collect(
            self, labels, check=publication_guard
        )
        if actual_label_hash != label_sha256:
            raise ValueError("Canonical label values disagree with result receipt")
        # Exhaust the checked stream once, including its closing hash.
        table_labels = {
            row["label"] for row in iter_object_rows(self, object_table, check=publication_guard)
        }
        if len(table_labels) != object_table["count"]:
            raise ValueError("Object table has duplicate labels")
        if grid_labels != table_labels:
            raise ValueError("Object table labels disagree with the effective label grid")
        verified_source = self.source(source_id, verify=True, check=publication_guard)
        if verified_source["sha256"] != source["sha256"]:
            raise ValueError("Source identity changed during result staging")
        references = provenance.get("references", {})
        if not isinstance(references, dict) or len(references) > 16:
            raise ValueError("Result reference bindings are invalid")
        for reference in references.values():
            if (
                not isinstance(reference, dict)
                or self.source(reference["source_id"], verify=True)["sha256"]
                != reference["source_sha256"]
            ):
                raise ValueError("A bound reference changed during result staging")
        record = {
            "id": checked_id(result_id) if result_id is not None else uuid.uuid4().hex,
            "schema": "loci.research-result/v2",
            "source_id": source_id,
            "source_sha256": source["sha256"],
            "kind": kind,
            "parent_id": parent_id,
            "created_at": (
                checked_text(created_at, "Created timestamp", 64)
                if created_at is not None
                else timestamp()
            ),
            "engine_version": ENGINE_VERSION,
            "arrays": arrays,
            "provenance": provenance,
            "object_table": object_table,
            "object_count": object_table["count"],
            "label_sha256": label_sha256,
        }
        record["revision_hash"] = hashlib.sha256(canonical_json(record).encode()).hexdigest()
        with self.connection() as connection:
            connection.execute("BEGIN IMMEDIATE")
            if publication_guard is not None:
                publication_guard()
            validate_object_table_descriptor(supplied_table)
            if supplied_table != object_table:
                raise ValueError("Object table descriptor changed during publication")
            existing_row = connection.execute(
                "SELECT record FROM results WHERE id=?", (record["id"],)
            ).fetchone()
            if existing_row is not None:
                existing = parse_json(existing_row[0])
                existing_canonical = {
                    k: v for k, v in existing.items() if k not in ("created_at", "revision_hash")
                }
                record_canonical = {
                    k: v for k, v in record.items() if k not in ("created_at", "revision_hash")
                }
                if (
                    "provenance" in existing_canonical
                    and isinstance(existing_canonical["provenance"], dict)
                    and "remote_exchange" in existing_canonical["provenance"]
                ):
                    ex_remote = dict(existing_canonical["provenance"]["remote_exchange"])
                    ex_remote.pop("verified_at", None)
                    existing_canonical["provenance"] = {
                        **existing_canonical["provenance"],
                        "remote_exchange": ex_remote,
                    }
                if (
                    "provenance" in record_canonical
                    and isinstance(record_canonical["provenance"], dict)
                    and "remote_exchange" in record_canonical["provenance"]
                ):
                    rec_remote = dict(record_canonical["provenance"]["remote_exchange"])
                    rec_remote.pop("verified_at", None)
                    record_canonical["provenance"] = {
                        **record_canonical["provenance"],
                        "remote_exchange": rec_remote,
                    }
                if existing["revision_hash"] == record["revision_hash"] or canonical_json(
                    existing_canonical
                ) == canonical_json(record_canonical):
                    if job_id is not None:
                        job_row = connection.execute(
                            "SELECT record FROM jobs WHERE id=?", (checked_id(job_id),)
                        ).fetchone()
                        if job_row is not None:
                            job = parse_json(job_row[0])
                            job.update(
                                state="succeeded",
                                progress=1.0,
                                result_ids=[existing["id"]],
                                finished_at=timestamp(),
                                updated_at=timestamp(),
                            )
                            connection.execute(
                                "UPDATE jobs SET record=? WHERE id=?", (canonical_json(job), job_id)
                            )
                    return existing
                raise ValueError(
                    "A result with this identity was already published with different content"
                )
            if job_id is not None:
                job_row = connection.execute(
                    "SELECT record FROM jobs WHERE id=?", (checked_id(job_id),)
                ).fetchone()
                if job_row is None:
                    raise ValueError("Publication job is not part of this study")
                job = parse_json(job_row[0])
                if job["state"] != "running" or job["cancel_requested"]:
                    raise ValueError("Job was cancelled or stopped before publication")
                if job["request"].get("source_id") != source_id:
                    raise ValueError("Publication job belongs to a different source")
                job.update(
                    state="succeeded",
                    progress=1.0,
                    result_ids=[record["id"]],
                    finished_at=timestamp(),
                    updated_at=timestamp(),
                )
                connection.execute(
                    "UPDATE jobs SET record=? WHERE id=?", (canonical_json(job), job_id)
                )
            connection.execute(
                "INSERT INTO results VALUES(?,?)", (record["id"], canonical_json(record))
            )
        return record

    def result(
        self,
        result_id: str,
        *,
        check: Callable[[], None] | None = None,
        verify_scientific_arrays: bool = True,
    ) -> dict[str, Any]:
        """Read a result; metadata-only mode is for internal authority preflight.

        Metadata-only callers must not disclose numerical measurements until
        validate_result_arrays has checked the exact authorized record.
        """
        if check is not None:
            check()
        record = self._result_envelope(result_id)
        return self._validate_result_record(record, check, verify_scientific_arrays)

    def _result_envelope(self, result_id: str) -> dict[str, Any]:
        with self.connection() as connection:
            return self._read_result_envelope(connection, result_id)

    def _read_result_envelope(self, connection: sqlite3.Connection, result_id: str):
        row = connection.execute(
            "SELECT record FROM results WHERE id=?", (checked_id(result_id),)
        ).fetchone()
        if row is None:
            raise ValueError("Result is not part of this study")
        return self._decode_result(result_id, row[0])

    @staticmethod
    def _decode_result(result_id: str, encoded: str) -> dict[str, Any]:
        record = parse_json(encoded)
        if not isinstance(record, dict) or record.get("id") != checked_id(result_id):
            raise ValueError("Result row identity does not match its record")
        unhashed = {k: v for k, v in record.items() if k != "revision_hash"}
        if hashlib.sha256(canonical_json(unhashed).encode()).hexdigest() != record.get(
            "revision_hash"
        ):
            raise ValueError("Result revision record failed integrity verification")
        return record

    def _validate_result_record(
        self, record, check, verify_scientific_arrays, *, tiled_catalog=False
    ):
        schema = record.get("schema")
        if schema == "loci.research-result/v1":
            from .research_result_extensions import validate_project as validate_extension

            validate_extension(self, record, check=check)
            if record.get("kind") == "tissue-model-regions" or "tissue_model" in record.get(
                "provenance", {}
            ):
                from .research_tissue_models import validate_source

                validate_source(record, self.source(record["source_id"]))
            if record.get("kind") in {"temporal-tracking", "tracking"} or "tracking" in record.get(
                "provenance", {}
            ):
                from .research_temporal import project_inputs

                project_inputs(self, record, check=check)
            if record.get("kind") == "morphometrics" or "morphometrics" in record.get(
                "provenance", {}
            ):
                from .research_morphometrics import project_parents, validate_source

                project_parents(self, record, check=check)
                validate_source(record, self.source(record["source_id"]))
            if record.get("kind") == "spatial-distance-bands" or "spatial" in record.get(
                "provenance", {}
            ):
                from .research_spatial import validate_record

                validate_record(record)
            if record.get("kind") == "perinuclear-enrichment" or "perinuclear" in record.get(
                "provenance", {}
            ):
                from .research_perinuclear import validate_record, validate_source

                validate_record(record)
                validate_source(record, self.source(record["source_id"]))
        elif schema == "loci.research-result/v2" and self.schema_version == 2:
            from .research_tiled_store import (
                validate_grid,
                validate_object_table,
                validate_object_table_descriptor,
            )

            if (
                not isinstance(record.get("arrays"), dict)
                or set(record["arrays"]) != {"image", "labels"}
                or not isinstance(record.get("object_table"), dict)
                or type(record.get("object_count")) is not int
                or record["object_count"] != record["object_table"].get("count")
                or not isinstance(record.get("label_sha256"), str)
                or not SHA_PATTERN.fullmatch(record["label_sha256"])
            ):
                raise ValueError("Invalid tiled result record")
            for descriptor in record["arrays"].values():
                validate_grid(self, descriptor)
            image, labels = record["arrays"]["image"], record["arrays"]["labels"]
            if (
                image["dtype"] not in {"uint8", "uint16"}
                or labels["dtype"] != "uint32"
                or image["shape"] != labels["shape"]
            ):
                raise ValueError("Invalid tiled result image/label geometry")
            if tiled_catalog:
                # Browsing discloses a shape and recorded count. The exact
                # result reader still verifies the immutable table bytes.
                validate_object_table_descriptor(record["object_table"])
            else:
                validate_object_table(self, record["object_table"], check=check)
        else:
            raise ValueError("Unsupported research result schema")
        if verify_scientific_arrays:
            self.validate_result_arrays(record, check=check)
        return record

    def validate_result_arrays(self, record, *, check=None, working_bytes=None):
        """Numerically check one exact record after its source access is authorized."""
        from .research_result_extensions import validate_remeasured_array, validator

        if record.get("kind") == "remeasured-labels":
            validate_remeasured_array(record, self.load_array(record["arrays"]["labels"]))
        extension = validator(record)
        if extension is not None:
            extension.validate_project_arrays(
                self, record, check=check, working_bytes=working_bytes
            )
        provenance = record.get("provenance", {})
        if record.get("kind") == "tissue-model-regions" or "tissue_model" in provenance:
            from .research_tissue_integration import project_records

            project_records(self, record, check=check, arrays=True, working_bytes=working_bytes)
        if record.get("kind") == "morphometrics" or "morphometrics" in provenance:
            from .research_morphometrics import validate_project_arrays

            validate_project_arrays(self, record, check=check, working_bytes=working_bytes)
        if record.get("kind") in {"temporal-tracking", "tracking"} or "tracking" in provenance:
            from .research_temporal import project_inputs

            project_inputs(
                self, record, check=check, verify_arrays=True, working_bytes=working_bytes
            )

    def result_binding(self, result_id: str) -> dict[str, str]:
        with self.result_binding_reader() as resolve:
            return resolve(result_id)

    @contextmanager
    def result_binding_reader(self):
        """Reuse one connection for a batch, with a fresh verified SELECT per ID."""
        with self.connection() as connection:

            def resolve(result_id: str) -> dict[str, str]:
                record = self._read_result_envelope(connection, result_id)
                return {"id": record["id"], "revision_hash": record["revision_hash"]}

            yield resolve

    def result_metadata_page(self, *, limit=50, source_id=None, cursor=None):
        from .research_result_browse import metadata_page

        return metadata_page(self, limit=limit, source_id=source_id, cursor=cursor)

    def iter_results(self, *, include=None, defer_native_volume=False):
        """Yield verified records in publication order, filtering on identity before replay."""
        with self.connection() as connection:
            ids = [row[0] for row in connection.execute("SELECT id FROM results ORDER BY rowid")]
        for identity in ids:
            record = self._result_envelope(identity)
            if include is None or include(identity, checked_id(record["source_id"])):
                # A navigation catalog reports recorded metadata only; exact readers
                # continue to replay the model output digest and all raw object statistics.
                scientific_arrays = not (
                    defer_native_volume
                    and record["kind"] in {"tapenade-nuclei-3d", "plantseg-cells-3d"}
                )
                yield self._validate_result_record(record, None, scientific_arrays)

    def list_results(self, source_id: str | None = None) -> list[dict[str, Any]]:
        if source_id is None:
            return list(self.iter_results())
        self.source(source_id)
        return list(self.iter_results(include=lambda _, source: source == source_id))

    def review(
        self,
        result_id: str,
        revision_hash: str,
        disposition: str,
        *,
        actor: str = "human",
        actor_id: str = "local-user",
        authority: dict | None = None,
        reason: str = "",
        coverage: str = "",
        expected_review_sha256: Any = ...,
        check: Callable[[], None] | None = None,
    ) -> dict[str, Any]:
        from .research_review import (
            MAX_REVIEW_EVENTS,
            REVIEW_SCHEMA,
            event_key,
            review_sha256,
            validate_review,
            validate_review_history,
        )

        result = self.result(result_id)
        if result["revision_hash"] != revision_hash:
            raise ValueError("Review must bind to the exact selected result revision")
        key = "review:" + result_id
        with self.connection() as connection:
            connection.execute("BEGIN IMMEDIATE")
            row = connection.execute("SELECT value FROM metadata WHERE key=?", (key,)).fetchone()
            previous = None if row is None else parse_json(row[0])
            history = self._review_events(connection, result_id)
            if not history and previous is not None and "schema" not in previous:
                history = [previous]
            validate_review_history(
                history,
                previous,
                result_id=result_id,
                revision_hash=revision_hash,
            )
            if expected_review_sha256 is not ... and expected_review_sha256 != review_sha256(
                previous
            ):
                raise ValueError("Review changed since it was inspected; refresh before deciding")
            if len(history) >= MAX_REVIEW_EVENTS:
                raise ValueError("Review history exceeds its event bound")
            receipt = validate_review(
                {
                    "schema": REVIEW_SCHEMA,
                    "event_id": uuid.uuid4().hex,
                    "result_id": result_id,
                    "revision_hash": revision_hash,
                    "disposition": disposition,
                    "reviewed_at": timestamp(),
                    "actor": actor,
                    "actor_id": actor_id,
                    "identity_assurance": "declared",
                    "authority": None
                    if authority is None
                    else parse_json(canonical_json(authority)),
                    "reason": reason,
                    "coverage": coverage,
                    "previous_review_sha256": review_sha256(previous),
                }
            )
            if check:
                check()
            if previous is not None and "schema" not in previous:
                connection.execute(
                    "INSERT OR IGNORE INTO metadata VALUES(?,?)",
                    (event_key(previous), canonical_json(previous)),
                )
            connection.execute(
                "INSERT INTO metadata VALUES(?,?)",
                (event_key(receipt), canonical_json(receipt)),
            )
            connection.execute(
                "INSERT OR REPLACE INTO metadata VALUES(?,?)", (key, canonical_json(receipt))
            )
            if check:
                check()
        return receipt

    @staticmethod
    def _review_events(connection: Any, result_id: str) -> list[dict[str, Any]]:
        from .research_review import MAX_REVIEW_EVENTS

        low, high = metadata_prefix_bounds("review-event:" + checked_id(result_id) + ":")
        return [
            parse_json(row[0])
            for row in connection.execute(
                "SELECT value FROM metadata WHERE key>=? AND key<? ORDER BY rowid LIMIT ?",
                (low, high, MAX_REVIEW_EVENTS + 1),
            )
        ]

    def review_history(
        self,
        result_id: str,
        *,
        check: Callable[[], None] | None = None,
    ) -> list[dict[str, Any]]:
        result = self.result(result_id, check=check)
        return self._bound_review_history(result_id, result["revision_hash"])

    def _bound_review_history(self, result_id, revision_hash):
        with self.connection() as connection:
            connection.execute("BEGIN")
            return self._read_bound_review_history(connection, result_id, revision_hash)

    def _read_bound_review_history(self, connection, result_id, revision_hash):
        from .research_review import validate_review_history

        row = connection.execute(
            "SELECT value FROM metadata WHERE key=?",
            ("review:" + result_id,),
        ).fetchone()
        current = None if row is None else parse_json(row[0])
        history = self._review_events(connection, result_id)
        if not history and current is not None and "schema" not in current:
            history = [current]
        return validate_review_history(
            history,
            current,
            result_id=result_id,
            revision_hash=revision_hash,
        )

    def review_state(
        self, result_id: str, *, check: Callable[[], None] | None = None
    ) -> dict[str, Any] | None:
        if check:
            check()
        history = self.review_history(result_id, check=check)
        if check:
            check()
        return history[-1] if history else None

    def submit(
        self,
        operation: str,
        request: dict[str, Any],
        request_key: str,
        *,
        owner: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        if owner is not None:
            if (
                not isinstance(owner, dict)
                or set(owner) != {"policy_sha256", "session_id"}
                or not isinstance(owner["policy_sha256"], str)
                or not SHA_PATTERN.fullmatch(owner["policy_sha256"])
            ):
                raise ValueError("Job owner requires an exact policy and session identity")
            if owner["session_id"] is not None:
                checked_id(owner["session_id"])
        checked_text(request_key, "Submission key", 160)
        checked_text(operation, "Operation", 64)
        fingerprint = hashlib.sha256(
            canonical_json({"operation": operation, "request": request}).encode()
        ).hexdigest()
        with self.connection() as connection:
            connection.execute("BEGIN IMMEDIATE")
            field = None
            retry = re.fullmatch(
                r"loci-batch:([0-9a-f]{32}):(retry|resume):([0-9a-f]{32})", request_key
            )
            if retry:
                # A replacement is a new attempt of the exact same field.
                # An already acknowledged retry is resolved idempotently.
                prior = connection.execute(
                    "SELECT record FROM jobs WHERE id=?", (retry[3],)
                ).fetchone()
                if prior:
                    previous = parse_json(prior[0])
                    field = previous.get("batch_field")
                    if field is not None and (
                        owner is not None
                        or previous.get("owner") is not None
                        or previous["request_hash"] != fingerprint
                        or not previous["request_key"].startswith(f"loci-batch:{retry[1]}:")
                        or previous["state"]
                        not in ({"failed", "cancelled"} if retry[2] == "retry" else {"interrupted"})
                    ):
                        raise ValueError("The previous attempt does not match the requested field")
            return self._insert_job(
                connection, operation, request, request_key, fingerprint, owner, field
            )

    def submit_fields(self, batch_id, fields):
        """Publish all preflighted manual fields in a single durable transaction."""
        checked_id(batch_id)
        identity = hashlib.sha256(
            canonical_json(
                ["loci.field-plan/v1", self.meta["project_id"], [item[2] for item in fields]]
            ).encode()
        ).hexdigest()
        jobs = []
        with self.connection() as connection:
            connection.execute("BEGIN IMMEDIATE")
            for index, (operation, request, field_sha) in enumerate(fields):
                key = f"loci-batch:{batch_id}:initial:{index:05d}"
                fingerprint = hashlib.sha256(
                    canonical_json({"operation": operation, "request": request}).encode()
                ).hexdigest()
                field = {
                    "schema": "loci.batch-field/v1",
                    "plan_sha256": identity,
                    "field_sha256": field_sha,
                    "index": index,
                    "count": len(fields),
                }
                jobs.append(
                    self._insert_job(connection, operation, request, key, fingerprint, None, field)
                )
        return jobs

    def _insert_job(
        self, connection, operation, request, request_key, fingerprint, owner, field=None
    ):
        existing = connection.execute(
            "SELECT request_hash,record FROM jobs WHERE request_key=?", (request_key,)
        ).fetchone()
        if existing:
            if existing[0] != fingerprint:
                raise ValueError("Repeated submission key has different parameters")
            existing_record = parse_json(existing[1])
            if existing_record.get("owner") != owner:
                raise PermissionError("Repeated submission key belongs to a different owner")
            if field is not None and existing_record.get("batch_field") != field:
                raise ValueError("The saved plate has a different field plan")
            return existing_record
        if owner is not None:
            from .agent_sessions import require_session_authority

            require_session_authority(self, **owner, connection=connection)
        record = {
            "id": uuid.uuid4().hex,
            "operation": operation,
            "request": request,
            "request_key": request_key,
            "request_hash": fingerprint,
            "state": "queued",
            "created_at": timestamp(),
            "updated_at": timestamp(),
            "progress": 0,
            "cancel_requested": False,
            "result_ids": [],
            "error": None,
        }
        if field is not None:
            record["batch_field"] = field
        if owner is not None:
            record["owner"] = dict(owner)
        connection.execute(
            "INSERT INTO jobs VALUES(?,?,?,?)",
            (record["id"], request_key, fingerprint, canonical_json(record)),
        )
        return record

    def job(self, job_id: str) -> dict[str, Any]:
        with self.connection() as connection:
            row = connection.execute(
                "SELECT record FROM jobs WHERE id=?", (checked_id(job_id),)
            ).fetchone()
        if row is None:
            raise ValueError("Job is not part of this study")
        return parse_json(row[0])

    def list_jobs(self) -> list[dict[str, Any]]:
        with self.connection() as connection:
            return self._read_jobs(connection)

    @staticmethod
    def _read_jobs(connection):
        return [
            parse_json(row[0])
            for row in connection.execute("SELECT record FROM jobs ORDER BY rowid")
        ]

    def update_job(
        self,
        job_id: str,
        *,
        expected_state: str,
        max_running: int | None = None,
        connection_timeout: float | None = None,
        **changes: Any,
    ) -> dict[str, Any]:
        if max_running is not None and (
            isinstance(max_running, bool)
            or not isinstance(max_running, int)
            or not 1 <= max_running <= 64
        ):
            raise ValueError("Concurrent execution limit must be 1-64")
        allowed = {
            "state",
            "progress",
            "cancel_requested",
            "result_ids",
            "error",
            "pid",
            "started_at",
            "finished_at",
        }
        if set(changes) - allowed:
            raise ValueError("Unsupported job update")
        if "progress" in changes and (
            isinstance(changes["progress"], bool)
            or not isinstance(changes["progress"], (int, float))
            or not 0 <= changes["progress"] <= 1
        ):
            raise ValueError("Job progress must be a finite fraction")
        if "cancel_requested" in changes and not isinstance(changes["cancel_requested"], bool):
            raise ValueError("Cancellation state must be boolean")
        if "pid" in changes and (
            isinstance(changes["pid"], bool)
            or not isinstance(changes["pid"], int)
            or changes["pid"] <= 0
        ):
            raise ValueError("Job process identity must be positive")
        if "result_ids" in changes:
            if not isinstance(changes["result_ids"], list):
                raise ValueError("Job result identities must be a list")
            for result_id in changes["result_ids"]:
                self.result(checked_id(result_id))
        if changes.get("error") is not None:
            checked_text(changes["error"], "Job error", 1000)
        transitions = {
            "queued": {"running", "cancelled", "failed"},
            "running": {"running", "succeeded", "failed", "cancelled", "interrupted"},
            "succeeded": set(),
            "failed": set(),
            "cancelled": set(),
            "interrupted": set(),
        }
        transaction = (
            self.connection()
            if connection_timeout is None
            else self.connection(timeout=connection_timeout)
        )
        with transaction as connection:
            connection.execute("BEGIN IMMEDIATE")
            row = connection.execute(
                "SELECT record FROM jobs WHERE id=?", (checked_id(job_id),)
            ).fetchone()
            if row is None:
                raise ValueError("Job is not part of this study")
            record = parse_json(row[0])
            if record["state"] != expected_state:
                raise ValueError("Job state changed; reload its status")
            state = changes.get("state", expected_state)
            if expected_state == "queued" and state == "running" and max_running is not None:
                running = sum(
                    parse_json(row[0])["state"] == "running"
                    for row in connection.execute("SELECT record FROM jobs")
                )
                if running >= max_running:
                    raise PermissionError("The project execution limit is in use")
            if expected_state not in transitions or state not in transitions[expected_state]:
                raise ValueError("Invalid or terminal job transition")
            record.update(changes, updated_at=timestamp())
            canonical_json(record)
            connection.execute(
                "UPDATE jobs SET record=? WHERE id=?", (canonical_json(record), job_id)
            )
        return record


_ORIGINAL_OPEN_ARRAY_ARTIFACT = ResearchProject._open_array_artifact
