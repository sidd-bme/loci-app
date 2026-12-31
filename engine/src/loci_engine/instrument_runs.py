"""Local instrument runs. Keep locators private and the original exports external.

The run hash identifies immutable data and its reader. A separate document
revision serializes changes to the saved selection and exact-file relinks.
Opening a study or listing runs never opens a linked export.
"""

from __future__ import annotations

import hashlib
from contextlib import ExitStack
from dataclasses import dataclass, replace
from datetime import datetime
from pathlib import Path

from . import instrument_plate as plates
from . import instrument_rdes as rdes
from . import instrument_spectra as spectra
from . import nanodrop_reader as reader
from . import rdes_reader, rdml_reader
from .file_fingerprint import open_input, signature
from .quantitative import integer
from .research_project import SHA_PATTERN, canonical_json, parse_json
from .trace_difference import recorded_page

KIND = "instrument_run"
SCHEMA = "loci.instrument-run/v1"
MAX_RUNS = 256
MAX_RECORD_BYTES = 64 * 1024
ENCODINGS = ("utf-8", "utf-8-sig", "utf-16-le", "utf-16-be", "cp1252")
MISSING = "Choose the original export or relink an unchanged copy."
CHANGED = "The export has changed. Open it as a new run or relink the exact original."


def _digest(record):
    return hashlib.sha256(canonical_json(record).encode()).hexdigest()


def _sha(value):
    if not isinstance(value, str) or not SHA_PATTERN.fullmatch(value):
        raise ValueError("Invalid instrument file or run identity")
    return value


def _keys(record, required):
    if not isinstance(record, dict) or set(record) != set(required):
        raise ValueError("Incomplete or unexpected instrument record")


def validate_view(view, lengths, reader_id=None, *, signal_count=0, axes=None):
    """A selection addresses exported rows by ordinal, never by a sample label."""
    fields = {"reading", "compare", "cursor", "window"}
    if reader_id == plates.SPARK:
        fields.add("signal")
    if reader_id in rdes.READERS:
        fields.add("trace")
    if isinstance(view, dict) and "assay" in view:
        from .plate_assay import validate_assay

        if reader_id not in (plates.KALEIDO, plates.SPARK):
            raise ValueError("Assay layouts require an endpoint plate.")
        validate_assay(view["assay"], len(lengths), view.get("signal", 1))
        fields.add("assay")
    if isinstance(view, dict) and "interval" in view:
        if reader_id != plates.GEN5:
            raise ValueError("Measure an interval on a kinetic plate.")
        fields.add("interval")
        interval = view["interval"]
        if not isinstance(interval, list) or len(interval) != 2:
            raise ValueError("Choose a start and end for the plate interval.")
        start = integer(interval[0], "interval start", 0, lengths[0] - 2)
        integer(interval[1], "interval end", start + 1, lengths[0] - 1)
    if isinstance(view, dict) and "groups" in view:
        from .plate_groups import validate_groups

        if reader_id not in plates.READERS:
            raise ValueError("Well groups require a plate reader export")
        validate_groups(view["groups"], len(lengths))
        fields.add("groups")
        if "reference_group" in view:
            if len(view["groups"]) != 2 or view["reference_group"] not in ("1", "2"):
                raise ValueError("Choose two well groups and a valid reference group")
            fields.add("reference_group")
    _keys(view, fields)
    if reader_id == plates.SPARK:
        integer(view["signal"], "plate signal", 1, signal_count)
    last = len(lengths) - 1
    selected = integer(view["reading"], "reading", 0, last)
    if view["compare"] is not None:
        other = integer(view["compare"], "comparison reading", 0, last)
        if selected == other:
            raise ValueError("Choose two different readings to compare")
    n = lengths[selected]
    if reader_id in rdes.READERS:
        if view["trace"] not in rdes.ROLES or not axes or view["trace"] not in axes:
            raise ValueError("Choose a fluorescence trace supplied with this run.")
        n = axes[view["trace"]]
    if view["cursor"] is not None:
        integer(view["cursor"], "reading position", 0, n - 1)
    if view["window"] is not None:
        bounds = view["window"]
        if not isinstance(bounds, list) or len(bounds) != 2:
            raise ValueError("Choose a visible trace range")
        low = integer(bounds[0], "first sample", 0, n - 2)
        integer(bounds[1], "last sample", low + 1, n - 1)


def initial_view(identity=None):
    view = {"reading": 0, "compare": None, "cursor": None, "window": None}
    if identity and "signals" in identity:
        view["signal"] = 1
    if identity and "axes" in identity:
        view["trace"] = rdes.first(identity["axes"])
    return view


def validate_selection(identity, view):
    validate_view(
        view,
        identity["lengths"],
        identity["reader"],
        signal_count=len(identity.get("signals", ())),
        axes=identity.get("axes"),
    )


def _public(identity, view):
    validate_selection(identity, view)
    run = _digest(identity)
    return {
        "identity": identity,
        "sha256": run,
        "view": view,
        "view_sha256": _digest({"run": run, "view": view}),
    }


def validate_record(record, document_id, *, portable=False):
    _keys(record, {"identity", "sha256", "view", "view_sha256", "private_files"})
    identity = record["identity"]
    fields = {"schema", "reader", "members", "lengths"}
    if isinstance(identity, dict) and identity.get("reader") == plates.SPARK:
        fields.add("signals")
        from .spark_reader import validate_signals

        validate_signals(identity.get("signals"))
    if isinstance(identity, dict) and identity.get("reader") in rdes.READERS:
        fields.add("axes")
        if identity["reader"] == rdes.RDML:
            fields.update(("layout", "xml_sha256"))
    _keys(identity, fields)
    is_plate = identity["reader"] in plates.READERS
    is_trace = identity["reader"] in rdes.READERS
    is_rdml = identity["reader"] == rdes.RDML
    if identity["schema"] != SCHEMA or not (
        is_plate or is_trace or identity["reader"] == spectra.READER
    ):
        raise ValueError("Unsupported instrument reader version")
    members = identity["members"]
    allowed = set(rdes.ROLES) if is_trace else {"summary", "spectra"}
    if is_rdml:
        allowed.add("rdml")
        _sha(identity["xml_sha256"])
        if not isinstance(identity["layout"], list):
            raise ValueError("Missing RDML layout")
    if (
        not isinstance(members, dict)
        or not members
        or (set(members) != {"plate"} if is_plate else set(members) - allowed)
    ):
        raise ValueError("Invalid instrument file roles")
    for role, member in members.items():
        _keys(member, {"sha256", "bytes", "encoding"})
        _sha(member["sha256"])
        integer(member["bytes"], "file size", 1, reader.MAX_BYTES)
        encodings = ("utf-8", "utf-8-sig") if is_plate or is_trace else ENCODINGS
        if member["encoding"] not in (("zip-utf8",) if role == "rdml" else encodings):
            raise ValueError("Invalid instrument text encoding")
    lengths = identity["lengths"]
    if not isinstance(lengths, list) or not 1 <= len(lengths) <= reader.MAX_MEASUREMENTS:
        raise ValueError("Unexpected number of instrument readings")
    for length in lengths:
        integer(length, "trace size", 1 if "spectra" in members else 0, reader.MAX_POINTS_PER_TRACE)
    if is_plate:
        plates.validate_shape(identity["reader"], lengths)
    elif is_trace:
        rdes.validate_shape(
            members, lengths, identity["axes"], identity.get("layout") if is_rdml else None
        )
    elif sum(lengths) > reader.MAX_TOTAL_POINTS or ("spectra" not in members and any(lengths)):
        raise ValueError("Invalid number of spectral samples")
    files = record["private_files"]
    if files is not None:
        if portable:
            raise ValueError("A portable instrument run cannot contain private locations")
        _keys(files, members)
        if any(
            not isinstance(p, str) or "\x00" in p or len(p) > 4096 or not Path(p).is_absolute()
            for p in files.values()
        ):
            raise ValueError("Invalid instrument file location")
    expected = _public(identity, record["view"])
    if record != {**expected, "private_files": files} or document_id != expected["sha256"][:32]:
        raise ValueError("Instrument run identity or saved view changed")


def check_capacity(connection):
    total = connection.execute("SELECT count(*) FROM documents WHERE kind=?", (KIND,)).fetchone()
    if total[0] >= MAX_RUNS:
        raise ValueError("This study has reached its instrument run limit. Start another study.")


def _documents(project, run=None):
    query = (
        "SELECT CASE WHEN length(CAST(id AS BLOB))=32 THEN id END,revision,"
        "CASE WHEN length(CAST(record AS BLOB))<=? THEN record END "
        "FROM documents WHERE kind=?"
    )
    args = (MAX_RECORD_BYTES, KIND)
    if run is not None:
        query += " AND id=?"
        args += (_sha(run)[:32],)
    docs = []
    with project.connection() as db:
        rows = db.execute(query + " ORDER BY rowid DESC LIMIT ?", (*args, MAX_RUNS + 1))
        for doc_id, revision, raw in rows:
            if len(docs) >= MAX_RUNS or not isinstance(raw, str) or not doc_id:
                raise ValueError("Instrument run metadata exceeds the supported limit")
            doc = parse_json(raw)
            _keys(doc, {"id", "kind", "revision", "updated_at", "data"})
            if (
                doc_id != doc["id"]
                or doc["kind"] != KIND
                or type(doc["revision"]) is not int
                or revision != doc["revision"]
                or revision < 1
            ):
                raise ValueError("Inconsistent saved instrument run")
            stamp = doc["updated_at"]
            if (
                not isinstance(stamp, str)
                or len(stamp) > 40
                or datetime.fromisoformat(stamp).tzinfo is None
            ):
                raise ValueError("Invalid instrument run timestamp")
            validate_record(doc["data"], doc_id)
            if run is not None and doc["data"]["sha256"] != run:
                raise ValueError("Instrument run changed")
            docs.append(doc)
    return docs


def _labels(files):
    # Never persist basenames in the portable record. Foreign paths can
    # contain a different separator, so exclude either kind of parent.
    labels = {}
    for role, path in (files or {}).items():
        leaf = path.replace("\\", "/").rsplit("/", 1)[-1]
        if leaf.isprintable() and leaf not in (".", "..") and len(leaf) <= 255:
            labels[role] = leaf
    return labels


def _receipt(doc):
    info = doc["data"]
    return {
        "revision": doc["revision"],
        "sha256": info["sha256"],
        "reader": info["identity"]["reader"],
        "members": info["identity"]["members"],
        "count": len(info["identity"]["lengths"]),
        **({"signals": info["identity"]["signals"]} if "signals" in info["identity"] else {}),
        "view": info["view"],
        "view_sha256": info["view_sha256"],
        "linked": info["private_files"] is not None,
        "file_labels": _labels(info["private_files"]),
    }


def catalog(project):
    return [_receipt(doc) for doc in _documents(project)]


def _saved(project, run, revision):
    docs = _documents(project, run)
    if type(revision) is not int or not docs or docs[0]["revision"] != revision:
        raise ValueError("The saved run changed. Reopen it from the study.")
    return docs[0]


def _check_files(signatures):
    try:
        for path, sig in signatures.items():
            if signature(path, reader.MAX_BYTES) != sig:
                raise ValueError(CHANGED)
    except OSError:
        raise ValueError(MISSING) from None


@dataclass
class Acquisition:
    identity: dict
    files: dict
    signatures: dict
    readings: list
    plate: plates.Plate | None = None
    additional: tuple[plates.Plate, ...] = ()
    fluorescence: rdes.Run | None = None

    @property
    def blocks(self):
        return (self.plate, *self.additional) if self.plate else ()

    def plate_for(self, view):
        """Resolve the saved signal before reading values from the common layout."""
        validate_selection(self.identity, view)
        if "signal" not in view:
            return self.plate
        if self.identity["signals"] != [p.settings for p in self.blocks]:
            raise ValueError("Signal settings no longer match this acquisition")
        return self.blocks[view["signal"] - 1]

    @property
    def sha256(self):
        return _digest(self.identity)

    @staticmethod
    def _summaries(plate, view):
        summaries = {}
        if plate is None:
            return summaries
        if "assay" in view:
            from .plate_assay import analyze

            summaries["assay"] = analyze(plate, view["assay"])
        if "interval" in view:
            summaries["interval"] = plate.interval_summaries(*view["interval"])
        if len(plate.times) >= 2:
            from .plate_interval import suggest_complete_interval

            groups = view.get("groups")
            if groups:
                selected_indices = []
                for key in sorted(groups):
                    omitted = set(groups[key]["omit"])
                    selected_indices.extend(
                        idx for idx in groups[key]["wells"] if idx not in omitted
                    )
                scope = "retained group wells"
            else:
                selected_indices = [view["reading"]]
                if view.get("compare") is not None:
                    selected_indices.append(view["compare"])
                scope = "selected wells"
            if selected_indices:
                summaries["complete_interval_suggestion"] = {
                    **suggest_complete_interval(plate.wells, selected_indices),
                    "scope": scope,
                }
        if "groups" not in view:
            return summaries
        groups = view["groups"]
        summaries["groups"] = plate.group_summaries(groups)
        if "reference_group" in view:
            summaries["difference"] = plate.group_difference(groups, view["reference_group"])
        return summaries

    def page(self, view=None, *, index=True):
        view = initial_view(self.identity) if view is None else view
        record = _public(self.identity, view)
        selected, comparison = view["reading"], view["compare"]
        base = {
            "sha256": record["sha256"],
            "reader": self.identity["reader"],
            "members": self.identity["members"],
            "view": view,
            "view_sha256": record["view_sha256"],
            "file_labels": _labels(self.files),
        }
        if self.fluorescence:
            return {**base, **self.fluorescence.details(view)}
        block = self.plate_for(view)
        # A different endpoint block shares wells, never values or the colour scale.
        # Always return its small complete index, including on a saved-view replay.
        index = index or "signals" in self.identity or "assay" in view
        readings = block.wells if block else self.readings
        plate = block.page(index=index) if block else None
        if plate is not None:
            if "signals" in self.identity:
                plate["signals"] = [
                    {
                        "settings": p.settings,
                        "current": p.wells[selected].endpoint(),
                        "comparison": p.wells[comparison].endpoint()
                        if comparison is not None
                        else None,
                        "overflow": sum(w.cells[0].state == "overflow" for w in p.wells),
                        "missing": sum(w.cells[0].state == "missing" for w in p.wells),
                    }
                    for p in self.blocks
                ]
            plate.update(self._summaries(block, view))
        return {
            **base,
            **({"plate": plate} if plate is not None else {}),
            "readings": [r.label() for r in readings] if index else None,
            "current": readings[selected].detail(),
            "comparison": readings[comparison].detail() if comparison is not None else None,
        }

    def check(self):
        _check_files(self.signatures)

    def store(self, project, view, expected_revision=0):
        record = {**_public(self.identity, view), "private_files": self.files}
        # A view that cannot be computed must never replace a readable one.
        self._summaries(self.plate_for(view), view)
        return _receipt(
            project.put_document(
                KIND,
                record["sha256"][:32],
                record,
                expected_revision=expected_revision,
                publication_guard=self.check,
            )
        )


def inspect(paths, *, expected=None, cached=None):
    """Rehash all inputs per operation. Reuse decoding only for the exact bytes."""
    if not isinstance(paths, list) or not 1 <= len(paths) <= 2:
        raise ValueError("Choose one export or a matching pair from the same run.")
    if expected is not None:
        _sha(expected)
    signatures = {}
    contents = []
    with ExitStack() as stack:
        for value in paths:
            if not isinstance(value, str) or not value or "\x00" in value:
                raise ValueError("Choose a plain local file")
            path = Path(value)
            try:
                stream, sig = open_input(stack, path, reader.MAX_BYTES)
                data = stream.read(sig[2] + 1)
            except (OSError, RuntimeError, ValueError):
                if expected:
                    raise ValueError(MISSING) from None
                raise ValueError("Choose a plain, nonempty export of at most 8 MiB.") from None
            if len(data) != sig[2]:
                raise ValueError(CHANGED)
            signatures[path] = sig
            contents.append((str(path), data, hashlib.sha256(data).hexdigest()))
    _check_files(signatures)
    actual = {(p, h) for p, _, h in contents}
    if (
        cached is not None
        and len(cached.files) == len(contents)
        and all(
            (cached.files[role], item["sha256"]) in actual
            for role, item in cached.identity["members"].items()
        )
    ):
        acquisition = replace(cached, signatures=signatures)
    else:
        files, members, parsed = {}, {}, {}
        blocks = ()
        for filename, data, digest in contents:
            try:
                document = rdml_reader.recognize(data)
                table = None if document else rdes_reader.recognize(data)
                blocks = () if table or document else plates.recognize(data)
                if document:
                    part = {"role": "rdml", "encoding": "zip-utf8"}
                elif table:
                    part = {"role": table.role, "encoding": table.encoding}
                elif blocks:
                    if len(contents) != 1:
                        raise ValueError("Open one plate export at a time.")
                    part = {
                        "role": "plate",
                        "encoding": "utf-8-sig" if data.startswith(b"\xef\xbb\xbf") else "utf-8",
                    }
                else:
                    part = reader.parse_nanodrop(data)
            except ValueError:
                if expected:
                    raise ValueError(CHANGED) from None
                raise
            role = part["role"]
            if role in members:
                if document:
                    raise ValueError("Choose one RDML file at a time.")
                if table:
                    raise ValueError("Choose one amplification export and one melting export.")
                raise ValueError("Choose at most one summary and one spectrum export.")
            parsed[role] = document or table or part
            files[role] = filename
            members[role] = {"sha256": digest, "bytes": len(data), "encoding": part["encoding"]}
        plate = blocks[0] if blocks else None
        identity = {"schema": SCHEMA, "members": members}
        if "rdml" in parsed or set(parsed).intersection(rdes.ROLES):
            run = rdes.assemble(parsed)
            primary = run.tables[rdes.first(run.tables)]
            identity.update(**run.identity(), lengths=[len(primary.axis)] * len(primary.rows))
            acquisition = Acquisition(identity, files, signatures, [], fluorescence=run)
        elif plate:
            identity.update(reader=plate.reader, lengths=[len(plate.times)] * len(plate.wells))
            if plate.reader == plates.SPARK:
                identity["signals"] = [dict(p.settings) for p in blocks]
            acquisition = Acquisition(identity, files, signatures, plate.wells, plate, blocks[1:])
        else:
            readings = spectra.assemble(parsed)
            identity.update(reader=spectra.READER, lengths=[len(r.points) for r in readings])
            acquisition = Acquisition(identity, files, signatures, readings)
    if expected is not None and acquisition.sha256 != expected:
        raise ValueError(CHANGED)
    acquisition.check()
    return acquisition


def load(project, run, revision, *, cached=None):
    doc = _saved(project, run, revision)
    record = doc["data"]
    paths = record["private_files"]
    if paths is None:
        raise ValueError(MISSING)
    data = inspect(list(paths.values()), expected=run, cached=cached)
    if data.files != paths:
        raise ValueError("The linked file roles have been exchanged. Relink the files.")
    return data, record["view"]


def keep(project, data, view):
    saved = _documents(project, data.sha256)
    if saved:
        if saved[0]["data"]["private_files"] != data.files:
            raise ValueError(
                "This run is already in the study. Relink it to change file locations."
            )
        data.check()
        return _receipt(saved[0])
    return data.store(project, view)


def relink(project, run, revision, paths):
    doc = _saved(project, run, revision)
    data = inspect(paths, expected=run)
    return data.store(project, doc["data"]["view"], revision)


def save_view(project, run, revision, view, *, cached=None):
    data, saved = load(project, run, revision, cached=cached)
    validate_selection(data.identity, view)
    if view == saved:
        return _receipt(_saved(project, run, revision))
    return data.store(project, view, revision)


def _create(request):
    """Publish a new managed study and its first verified link together."""
    import shutil
    import tempfile

    from .export import _fsync_directory, _rename_noreplace
    from .research_project import ResearchProject

    _keys(request, {"path", "title", "sha256", "paths", "view"})
    target = Path(request["path"])
    parent = target.parent
    if (
        not target.is_absolute()
        or target.suffix != ".loci-study"
        or parent.resolve(strict=True) != parent
        or target.exists()
        or target.is_symlink()
    ):
        raise ValueError("Choose a new study in an existing local folder.")
    data = inspect(request["paths"], expected=_sha(request["sha256"]))
    staging = Path(tempfile.mkdtemp(prefix=".loci-instrument-", dir=parent))
    identity = ResearchProject._directory_identity(staging)
    try:
        project = ResearchProject.create(staging / "new.loci-study", request["title"])
        receipt = keep(project, data, request["view"])
        _fsync_directory(project.root)
        data.check()
        _rename_noreplace(project.root, target)
        _fsync_directory(parent)
        return {"project_id": project.meta["project_id"], "receipt": receipt}
    finally:
        if staging.exists() and ResearchProject._directory_identity(staging) == identity:
            shutil.rmtree(staging)


def dispatch(workbench, action, request):
    """Trusted worker boundary. Paths only come from the main process picker."""
    if action == "create":
        return _create(request)
    if action == "preview":
        _keys(request, {"paths", "expected", "view"})
        data = inspect(request["paths"], expected=request["expected"])
        return recorded_page(data, data.page(request["view"], index=request["view"] is None))

    project = workbench.project
    params = dict(request)
    if params.pop("project_id", None) != project.meta["project_id"]:
        raise ValueError("The study changed. Open this run again.")
    if action in ("export", "verify"):
        from . import instrument_export

        if action == "export":
            _keys(params, {"sha256", "revision", "view_sha256", "destination"})
            return instrument_export.export(
                project,
                params["sha256"],
                params["revision"],
                params["destination"],
                expected_view=_sha(params["view_sha256"]),
            )
        _keys(params, {"sha256", "revision", "source"})
        return instrument_export.verify(
            project, params["sha256"], params["revision"], params["source"]
        )
    if action == "list":
        _keys(params, set())
        return {"runs": catalog(project)}
    if action == "add":
        _keys(params, {"paths", "sha256", "view"})
        data = inspect(params["paths"], expected=_sha(params["sha256"]))
        result = keep(project, data, params["view"])
        workbench.instrument = data
        return result
    if action == "read":
        _keys(params, {"sha256", "revision", "view"})
        data, saved = load(
            project, params["sha256"], params["revision"], cached=workbench.instrument
        )
        view = params["view"]
        page = data.page(saved if view is None else view, index=view is None)
        workbench.instrument = data
        return recorded_page(data, page)
    if action == "pin":
        _keys(params, {"sha256", "revision", "view"})
        return save_view(
            project,
            params["sha256"],
            params["revision"],
            params["view"],
            cached=workbench.instrument,
        )
    if action == "relink":
        _keys(params, {"sha256", "revision", "paths"})
        result = relink(project, params["sha256"], params["revision"], params["paths"])
        workbench.instrument = None
        return result
    raise ValueError("Unknown instrument action")
