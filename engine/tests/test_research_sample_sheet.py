"""Synthetic exact-ID CSV ingestion; no laboratory data or image reader needed."""

import copy
import csv
import hashlib
import io
import sqlite3

import pytest

import loci_engine.research_sample_sheet as sheet
from loci_engine.research_project import ResearchProject, canonical_json


@pytest.fixture
def fixture(tmp_path):
    project = ResearchProject.create(tmp_path / "study.loci-study", "Synthetic study")
    sources = []
    for index in range(2):
        path = tmp_path / f"raw-{index}.bin"
        path.write_bytes(f"synthetic immutable source {index}".encode())
        source = project.register_source(
            path, hashlib.sha256(path.read_bytes()).hexdigest(), {"axes": "YX"}
        )
        sources.append((path, source))
    return project, sources


def csv_text(project, sources, **overrides):
    stream = io.StringIO(newline="")
    writer = csv.writer(stream, lineterminator="\n")
    writer.writerow(sheet.COLUMNS)
    for index, (_, source) in enumerate(sources):
        data = dict(
            zip(
                sheet.COLUMNS,
                [
                    source["id"],
                    project.meta["title"],
                    f"sample {index}",
                    "control",
                    f"R{index}",
                    "",
                    "",
                ],
                strict=True,
            )
        )
        data.update(overrides)
        writer.writerow([data[field] for field in sheet.COLUMNS])
    return stream.getvalue()


def test_template_current_values_and_no_paths(fixture):
    project, sources = fixture
    template = sheet.template(project)
    rows = list(csv.DictReader(io.StringIO(template["csv_text"])))
    assert template["source_count"] == 2
    assert {r["source_id"] for r in rows} == {source["id"] for _, source in sources}
    assert all(r["sample"] == "" and r["study"] == project.meta["title"] for r in rows)
    assert str(project.root.parent) not in canonical_json(template)
    assert project.documents("sample") == []
    assert not sheet.preview(project, template["csv_text"])["can_apply"]
    sheet.apply(project, sheet.preview(project, csv_text(project, sources)))
    current = list(csv.DictReader(io.StringIO(sheet.template(project)["csv_text"])))
    assert {row["sample"] for row in current} == {"sample 0", "sample 1"}


def test_unicode_quoting_nulls_and_source_immutability(fixture):
    project, sources = fixture
    label = 'α, "quoted"\nsecond line\tβ'
    text = csv_text(project, sources, sample=label, condition="-signed", biological_replicate="")
    before = [path.read_bytes() for path, _ in sources]
    preview = sheet.preview(project, text)
    assert preview["can_apply"]
    assert all(
        r["before"] is None and r["after"]["biological_replicate"] is None for r in preview["rows"]
    )
    receipt = sheet.apply(project, preview)
    assert receipt["applied_count"] == 2
    assert all(
        d["data"]["sample"] == label and d["data"]["condition"] == "-signed"
        for d in receipt["documents"]
    )
    assert [path.read_bytes() for path, _ in sources] == before
    assert [d["revision"] for d in project.documents("sample")] == [1, 1]
    assert str(project.root.parent) not in canonical_json(preview)


@pytest.mark.parametrize("conflicting", [False, True])
def test_duplicate_rows_block_all_updates(fixture, conflicting):
    project, sources = fixture
    text = csv_text(project, sources[:1])
    duplicate = csv_text(project, sources[:1], condition="drug" if conflicting else "control")
    preview = sheet.preview(project, text + duplicate.split("\n", 1)[1])
    issue = "Conflicting duplicate source_id" if conflicting else "Duplicate source_id"
    assert not preview["can_apply"]
    assert all(issue in row["issues"] for row in preview["rows"])
    with pytest.raises(ValueError, match="validation failed"):
        sheet.apply(project, preview)
    assert project.documents("sample") == []


@pytest.mark.parametrize(
    "override,expected",
    [
        ({"source_id": "0" * 32}, "Unknown source_id"),
        ({"source_id": " raw-0.bin "}, "Unknown source_id"),
        ({"sample": ""}, "non-empty text"),
        ({"condition": " "}, "non-empty text"),
        ({"study": "Another study"}, "match the open study"),
        ({"biological_replicate": " "}, "non-empty text"),
        ({"well": "x" * 257}, "256 characters"),
        ({"sample": "bad\x00text"}, "control characters"),
    ],
)
def test_bad_row_blocks_every_change(fixture, override, expected):
    project, sources = fixture
    good = csv_text(project, sources[:1])
    bad = csv_text(project, sources[1:], **override)
    preview = sheet.preview(project, good + bad.split("\n", 1)[1])
    assert not preview["can_apply"]
    assert expected in " ".join(preview["rows"][1]["issues"])
    with pytest.raises(ValueError):
        sheet.apply(project, preview)
    assert project.documents("sample") == []


@pytest.mark.parametrize(
    "suffix",
    [
        None,
        "source_id,sample\nx,y\n",
        "",
        '"unterminated',
        'x,bare"quote,x,x,x,x,x\n',
        'x,"closed"trailing,x,x,x,x,x\n',
        "x,too,few\n",
        "x,too,many,fields,to,fit,this,row\n",
        "\n",
    ],
)
def test_malformed_csv_cannot_apply(fixture, suffix):
    project, _ = fixture
    text = "" if suffix is None else ",".join(sheet.COLUMNS) + "\n" + suffix
    preview = sheet.preview(project, text)
    assert not preview["can_apply"]
    with pytest.raises(ValueError):
        sheet.apply(project, preview)
    assert project.documents("sample") == []


def test_utf8_byte_and_row_limits(fixture):
    project, sources = fixture
    for bad in (b"not text", "\ud800", "α" * (sheet.MAX_CSV_BYTES // 2 + 1)):
        with pytest.raises(ValueError):
            sheet.preview(project, bad)
    row = csv_text(project, sources[:1]).split("\n", 1)[1]
    preview = sheet.preview(project, ",".join(sheet.COLUMNS) + "\n" + row * 1001)
    assert "1,000" in preview["errors"][0]
    assert project.documents("sample") == []


def test_stale_metadata_preserves_manual_edit(fixture):
    project, sources = fixture
    preview = sheet.preview(project, csv_text(project, sources))
    manual = project.put_document(
        "sample",
        sources[0][1]["id"],
        {"study": project.meta["title"], "sample": "manual", "condition": "drug"},
        expected_revision=0,
    )
    with pytest.raises(ValueError, match="stale"):
        sheet.apply(project, preview)
    assert project.documents("sample") == [manual]


def test_source_set_change_even_unselected_source_invalidates_preview(fixture, tmp_path):
    project, sources = fixture
    preview = sheet.preview(project, csv_text(project, sources[:1]))
    path = tmp_path / "new.bin"
    path.write_bytes(b"new synthetic source")
    project.register_source(path, hashlib.sha256(path.read_bytes()).hexdigest(), {})
    with pytest.raises(ValueError, match="stale"):
        sheet.apply(project, preview)
    assert project.documents("sample") == []


@pytest.mark.parametrize("symlink", [False, True])
def test_changed_or_symlink_source_bytes_fail_atomically(fixture, tmp_path, symlink):
    project, sources = fixture
    preview = sheet.preview(project, csv_text(project, sources))
    path = sources[1][0]
    if symlink:
        replacement = tmp_path / "replacement.bin"
        replacement.write_bytes(path.read_bytes())
        path.unlink()
        path.symlink_to(replacement)
    else:
        path.write_bytes(b"changed synthetic source")
    with pytest.raises(ValueError, match="source bytes"):
        sheet.apply(project, preview)
    assert project.documents("sample") == []


def test_other_project_and_mutated_identity_refused(fixture, tmp_path):
    project, sources = fixture
    preview = sheet.preview(project, csv_text(project, sources))
    other = ResearchProject.create(tmp_path / "other.loci-study", "Synthetic study")
    with pytest.raises(ValueError, match="stale"):
        sheet.apply(other, preview)
    with project.connection() as connection:
        meta = {**project.meta, "project_id": "f" * 32}
        connection.execute(
            "UPDATE metadata SET value=? WHERE key='project'", (canonical_json(meta),)
        )
    with pytest.raises(ValueError, match="project changed"):
        sheet.apply(project, preview)
    assert other.documents("sample") == []


@pytest.mark.parametrize("rehash", [False, True])
def test_preview_tampering_fails_even_with_recomputed_hash(fixture, rehash):
    project, sources = fixture
    preview = copy.deepcopy(sheet.preview(project, csv_text(project, sources)))
    preview["rows"][0]["after"]["condition"] = "forged"
    if rehash:
        preview["preview_sha256"] = hashlib.sha256(
            canonical_json({k: v for k, v in preview.items() if k != "preview_sha256"}).encode()
        ).hexdigest()
    with pytest.raises(ValueError):
        sheet.apply(project, preview)
    assert project.documents("sample") == []


def test_extra_keys_and_reapplication_rejected(fixture):
    project, sources = fixture
    preview = sheet.preview(project, csv_text(project, sources))
    with pytest.raises(ValueError, match="shape"):
        sheet.apply(project, {**preview, "unexpected": True})
    sheet.apply(project, preview)
    before = project.documents("sample")
    with pytest.raises(ValueError, match="stale"):
        sheet.apply(project, preview)
    assert project.documents("sample") == before


@pytest.mark.parametrize("failure", ["cancel", "write"])
def test_failure_after_first_insert_rolls_back_every_document(fixture, monkeypatch, failure):
    project, sources = fixture
    preview = sheet.preview(project, csv_text(project, sources))
    calls = []
    original_timestamp = sheet.timestamp

    def track_write():
        calls.append(True)
        if failure == "write" and len(calls) == 2:
            raise OSError("synthetic failure")
        return original_timestamp()

    def cancel():
        if failure == "cancel" and calls:
            raise RuntimeError("synthetic failure")

    monkeypatch.setattr(sheet, "timestamp", track_write)
    with pytest.raises((RuntimeError, OSError), match="synthetic failure"):
        sheet.apply(project, preview, publication_guard=cancel)
    assert len(calls) == (1 if failure == "cancel" else 2)
    assert project.documents("sample") == []


def test_apply_holds_write_lock_during_source_verification(fixture, monkeypatch):
    project, sources = fixture
    preview = sheet.preview(project, csv_text(project, sources))
    original_source = project.source
    attempts = []

    def checked_source(*args, **kwargs):
        with (
            sqlite3.connect(project.database, timeout=0) as competitor,
            pytest.raises(sqlite3.OperationalError, match="locked"),
        ):
            competitor.execute("BEGIN IMMEDIATE")
        attempts.append(True)
        return original_source(*args, **kwargs)

    monkeypatch.setattr(project, "source", checked_source)
    sheet.apply(project, preview)
    assert len(attempts) == 4
    assert len(project.documents("sample")) == 2


def test_source_edit_during_staged_publication_rolls_back(fixture, monkeypatch):
    project, sources = fixture
    preview = sheet.preview(project, csv_text(project, sources))
    original_timestamp = sheet.timestamp

    def change_source():
        sources[0][0].write_bytes(b"changed during publication")
        return original_timestamp()

    monkeypatch.setattr(sheet, "timestamp", change_source)
    with pytest.raises(ValueError, match="source bytes"):
        sheet.apply(project, preview)
    assert project.documents("sample") == []


def test_source_record_edit_invalidates_binding(fixture):
    project, sources = fixture
    preview = sheet.preview(project, csv_text(project, sources))
    source = project.source(sources[0][1]["id"])
    source["name"] = "Changed inspectable source label"
    with project.connection() as connection:
        connection.execute(
            "UPDATE sources SET record=? WHERE id=?", (canonical_json(source), source["id"])
        )
    with pytest.raises(ValueError, match="stale"):
        sheet.apply(project, preview)
    assert project.documents("sample") == []


def design_csv(project, sources, **overrides):
    stream = io.StringIO(newline="")
    writer = csv.DictWriter(stream, sheet.DESIGN_COLUMNS, lineterminator="\n")
    writer.writeheader()
    for row in csv.DictReader(io.StringIO(csv_text(project, sources))):
        writer.writerow(
            {
                **row,
                "biological_unit_id": "animal 3",
                "biological_unit_type": "mouse",
                "field": "f2",
                "tissue_section": "s1",
                "treatment": "vehicle",
                "dose": "0",
                "dose_unit": "µg/mL",
                "time": "0",
                "time_unit": "h",
                "technical_replicate_id": "tech 7",
                **overrides,
            }
        )
    return stream.getvalue()


def test_design_reopen_legacy_edits_and_stale_preview(fixture):
    project, sources = fixture
    legacy = csv_text(project, sources)
    sheet.apply(project, sheet.preview(project, legacy))
    original = project.documents("sample")
    extended = design_csv(project, sources)
    pending = sheet.preview(project, extended)
    assert pending["schema"] == "loci.sample-sheet-preview/v2" and pending["can_apply"]
    assert pending["rows"][0]["design_before"] is None
    sheet.apply(project, pending)
    reopened = ResearchProject(project.root)
    assert reopened.documents("sample") == original
    assert sheet.template(reopened)["csv_text"] == sheet.template(project)["csv_text"]
    data = reopened.documents("study_design")[0]["data"]
    assert data["dose"] == data["time"] == 0 and data["dose_unit"] == "µg/mL"
    assert data["technical_replicate_id"] == "tech 7"
    template = sheet.template(reopened, extended=True)
    assert template["schema"] == "loci.sample-sheet-template/v2"
    current = sheet.preview(reopened, template["csv_text"])
    assert current["rows"][0]["design_before"] == current["rows"][0]["design_after"] == data
    with pytest.raises(ValueError, match="stale"):
        sheet.apply(reopened, pending)
    sheet.apply(reopened, sheet.preview(reopened, legacy))
    assert all(d["revision"] == 1 for d in reopened.documents("study_design"))
    missing = sheet.preview(reopened, design_csv(project, sources, dose="", dose_unit=""))
    assert missing["rows"][0]["design_after"]["dose"] is None
    sheet.apply(reopened, missing)
    assert reopened.documents("study_design")[0]["data"]["dose"] is None
    legacy_preview = sheet.preview(reopened, legacy)
    assert "animal 3" not in canonical_json(legacy_preview)
    assert "tech 7" not in canonical_json(reopened.documents("sample"))


def test_inspect_one_source_design_without_opening_images_or_scanning_other_fields(fixture):
    from loci_engine.workbench import Workbench

    project, sources = fixture
    path, source = sources[0]
    other = sources[1][1]
    request = {
        "study_id": project.meta["project_id"],
        "source_id": source["id"],
        "source_sha256": source["sha256"],
    }
    operation = "sample_sheet_source_design"
    wb = Workbench(project)
    try:
        assert wb.execute(operation, request) == {**request, "revision": 0, "design": None}
        sheet.apply(project, sheet.preview(project, design_csv(project, sources[:1])))
        sheet.apply(
            project, sheet.preview(project, design_csv(project, sources[1:], field="other"))
        )
        # Inspect local declarations even with the original image offline.
        path.rename(path.with_suffix(".offline"))
        with project.connection() as connection:
            connection.execute(
                "UPDATE documents SET revision=revision+1 WHERE kind='study_design' AND id=?",
                (other["id"],),
            )
        saved = wb.execute(operation, request)
        assert set(saved) == {*request, "revision", "design"}
        assert saved["revision"] == 1 and saved["design"]["field"] == "f2"
        assert saved["design"]["dose"] == 0 and saved["design"]["dose_unit"] == "µg/mL"
        with pytest.raises(ValueError, match="stored study design identity"):
            wb.execute(
                operation, {**request, "source_id": other["id"], "source_sha256": other["sha256"]}
            )
        for changed in (
            {"study_id": "0" * 32},
            {"source_id": "0" * 32},
            {"source_sha256": "0" * 64},
            {"source_sha256": None},
        ):
            with pytest.raises(ValueError):
                wb.execute(operation, {**request, **changed})
    finally:
        wb.close()


@pytest.mark.parametrize(
    "changes",
    [
        {"time": "nan"},
        {"dose": "1e900"},
        {"time": "1e-900"},
        {"dose": "9007199254740993"},
        {"dose": "1000000000000000100"},
        {"dose_unit": ""},
        {"time": ""},
        {"biological_unit_id": " "},
        {"field": "x" * 257},
    ],
)
def test_invalid_design_blocks_all_rows(fixture, changes):
    project, sources = fixture
    good = design_csv(project, sources[:1])
    bad = design_csv(project, sources[1:], **changes)
    pending = sheet.preview(project, good + bad.split("\n", 1)[1])
    assert not pending["can_apply"] and pending["rows"][1]["issues"]
    with pytest.raises(ValueError, match="validation failed"):
        sheet.apply(project, pending)
    assert project.documents("sample") == project.documents("study_design") == []
