"""Bound repeated serialization without relaxing checks of the original study."""

import csv
import hashlib
import io
from collections import Counter

import pytest
from test_research_spatial_density import density as density

from loci_engine import research_spatial_density as dispatcher
from loci_engine import spatial_density
from loci_engine.research_project import canonical_json


def test_binding_and_byte_budget_share_one_encoding_per_record_per_resolution(density, monkeypatch):
    wb, request, results, parents = density
    originals = {
        record["id"]: hashlib.sha256(canonical_json(record).encode()).hexdigest()
        for record in results + parents
    }
    encodings = Counter()

    def count(value):
        if isinstance(value, dict) and value.get("schema") == "loci.research-result/v1":
            encodings[value["id"]] += 1
        return canonical_json(value)

    monkeypatch.setattr(dispatcher, "canonical_json", count)
    report = dispatcher.preview(wb.project, request)
    assert {b["id"]: b["record_sha256"] for b in report["result_bindings"]} == originals
    assert encodings == Counter(originals.keys())
    encodings.clear()
    assert dispatcher.references(wb.project, report) == report
    assert encodings == Counter(originals.keys())

    # A changed dependency with a valid new revision still invalidates its field.
    parent = wb.project.result(parents[0]["id"])
    del parent["revision_hash"]
    parent["provenance"]["changed"] = True
    parent["revision_hash"] = hashlib.sha256(canonical_json(parent).encode()).hexdigest()
    with wb.project.connection() as connection:
        connection.execute(
            "UPDATE results SET record=? WHERE id=?", (canonical_json(parent), parent["id"])
        )
    with pytest.raises(ValueError, match="stale or mismatched"):
        dispatcher.references(wb.project, report)


def test_cell_stream_is_byte_exact_and_rechecks_records_each_pass(density, monkeypatch):
    wb, request, results, _ = density
    report = dispatcher.preview(wb.project, request)
    expected = io.StringIO(newline="")
    writer = csv.writer(expected, lineterminator="\n")
    writer.writerow(dispatcher.CELL_COLUMNS)
    for row in dispatcher._iter_cells(wb.project, report):
        writer.writerow(canonical_json(row[key]) for key in dispatcher.CELL_COLUMNS)

    encoded_ids = []

    def count(value):
        if isinstance(value, str) and value == results[1]["id"]:
            encoded_ids.append(value)
        return canonical_json(value)

    monkeypatch.setattr(dispatcher, "canonical_json", count)
    assert b"".join(dispatcher._cell_chunks(wb.project, report)) == expected.getvalue().encode()
    assert encoded_ids == [results[1]["id"]]  # Three cells share the same field identity.
    with wb.project.connection() as connection:
        connection.execute("DELETE FROM results WHERE id=?", (results[1]["id"],))
    with pytest.raises(ValueError, match="not part of this study"):
        list(dispatcher._cell_chunks(wb.project, report))


def test_save_reuses_only_pure_comparisons_and_next_read_reprojects(density, monkeypatch):
    wb, request, results, _ = density
    opaque = dispatcher.execute(wb.project, "spatial_density_preview", request)
    token = {key: opaque[key] for key in ("preview_id", "preview_hash")}
    projections, bundles = Counter(), Counter()
    project_field = spatial_density.project_spatial_density_field
    verify = dispatcher._verify_arrays

    def project(field):
        projections[field["result"]["id"]] += 1
        return project_field(field)

    def verify_arrays(project, records, check):
        bundles.update(r["id"] for r in records if "spatial" in r["provenance"])
        return verify(project, records, check)

    monkeypatch.setattr(spatial_density, "project_spatial_density_field", project)
    monkeypatch.setattr(dispatcher, "_verify_arrays", verify_arrays)
    saved = dispatcher.execute(wb.project, "spatial_density_save", token)
    assert projections == Counter(r["id"] for r in results)
    assert all(bundles[identity] >= 3 for identity in projections)
    assert dispatcher.load(wb.project, saved["report_id"]) == saved["report"]
    assert projections == Counter({r["id"]: 2 for r in results})


@pytest.mark.parametrize("tamper", ["record", "array"])
def test_export_rechecks_originals_after_staging(density, monkeypatch, tmp_path, tamper):
    wb, request, results, _ = density
    opaque = dispatcher.execute(wb.project, "spatial_density_preview", request)
    token = {key: opaque[key] for key in ("preview_id", "preview_hash")}
    saved = dispatcher.execute(wb.project, "spatial_density_save", token)
    plan = dispatcher.plan(wb.project, saved["report_id"])
    target = tmp_path / "must-not-publish"
    verify = dispatcher._verify_files

    def drift(*args):
        verify(*args)
        record = wb.project.result(results[0]["id"])
        if tamper == "array":
            path = wb.project.arrays / (record["arrays"]["labels"]["sha256"] + ".npy")
            data = bytearray(path.read_bytes())
            data[-1] ^= 1
            path.write_bytes(data)
        else:
            del record["revision_hash"]
            record["provenance"]["changed"] = True
            record["revision_hash"] = hashlib.sha256(canonical_json(record).encode()).hexdigest()
            with wb.project.connection() as connection:
                connection.execute(
                    "UPDATE results SET record=? WHERE id=?", (canonical_json(record), record["id"])
                )

    monkeypatch.setattr(dispatcher, "_verify_files", drift)
    with pytest.raises(
        ValueError, match="projection differs" if tamper == "record" else "hash/size"
    ):
        dispatcher.publish(wb.project, saved["report_id"], plan, target)
    assert not target.exists()
    assert not list(tmp_path.glob(".loci-spatial-density-*"))
