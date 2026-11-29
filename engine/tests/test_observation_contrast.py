"""Hand-calculated within-replicate contrasts and historical storage behavior."""

import copy

import pytest
from test_experiment_intensity import sample
from test_experiment_intensity import study as study  # noqa: F401
from test_experiment_observations import CREATE, creation
from test_intensity_reports import reader as reader  # noqa: F401

from loci_engine.experiment_observations import execute, stored_report
from loci_engine.observation_contrast import KIND, PREFIX
from loci_engine.research_interchange import export_project, import_project
from loci_engine.research_population import _hash
from loci_engine.research_project import ResearchProject, canonical_json


@pytest.fixture
def paired(study):
    project, add, _ = study

    def assign(values, condition, replicate):
        return add(values, condition=condition, replicate=replicate)

    sources = [
        assign([0] * 10, "Before", "A"),
        assign([20], "Before", "A"),
        assign([0], "After", "B"),
        assign([10], "Before", "C"),
        assign([40] * 5, "After", "D"),
        assign([20], "Before", "E"),
        assign([None], "After", "F"),
        assign([99], "After", "A"),
        assign([199], "Before", None),
        assign([299], "After", None),
    ]
    sources.append(assign([90], "Before", "B"))
    ref = execute(project, CREATE, creation(sources))
    ref["report_hash"] = stored_report(project, ref["table_id"])["report_hash"]
    design = {
        "name": "Within-sample response",
        "pairing_basis": "Operator verified matched aliquots in this authored study",
        "reference_condition": "Before",
        "comparison_condition": "After",
        "pairs": [
            {"reference_replicate": left, "comparison_replicate": right}
            for left, right in [("E", "F"), ("A", "B"), ("C", "D")]
        ],
    }
    return project, ref, design, sources


def test_explicit_matching_and_historical_replay(paired, tmp_path):
    project, ref, design, sources = paired

    def run(op, **extra):
        return execute(project, PREFIX + op, ref | extra)

    result = run("preview", design=design)
    assert result["unit"] == "source-intensity"
    assert result["summary"] == {
        "declared_pairs": 3,
        "complete_pairs": 2,
        "mean_difference": 10.0,
        "unpaired_reference": ["B"],
        "unpaired_comparison": ["A"],
        "unassigned_reference_fields": 1,
        "unassigned_comparison_fields": 1,
    }
    assert [
        (
            p["reference_replicate"],
            p["comparison_replicate"],
            p["reference_mean"],
            p["comparison_mean"],
            p["difference"],
        )
        for p in result["pairs"]
    ] == [("A", "B", 10, 0, -10), ("C", "D", 10, 40, 30), ("E", "F", 20, None, None)]
    fields = result["pairs"][0]["reference_fields"]
    assert {(f["field_mean"], f["total_objects"], f["example_label"]) for f in fields} == {
        (0, 10, 1),
        (20, 1, 1),
    }
    assert result["pairs"][2]["comparison_fields"][0]["null_objects"] == 1
    assert result["pairs"][2]["comparison_fields"][0]["example_label"] is None
    digest = result["comparison_sha256"]
    assert run("list")["comparisons"] == []
    assert run("save", design=design, comparison_sha256=digest) == result
    assert run("save", design=design, comparison_sha256=digest) == result
    assert run("list")["comparisons"] == [{"name": design["name"], "comparison_sha256": digest}]
    sample(project, sources[0], condition="Altered", replicate="Different")
    query = ref | {"comparison_sha256": digest}
    assert execute(ResearchProject(project.root), PREFIX + "get", query) == result
    zip_path = tmp_path / "paired.zip"
    receipt = export_project(project, zip_path)
    imported = import_project(
        zip_path, tmp_path / "new", expected_archive_sha256=receipt["archive_sha256"]
    )
    assert execute(imported, PREFIX + "get", query) == result
    # A calibrated label or donor name can repeat; historical source/result keys stay independent.
    for field in fields:
        row = {k: field[k] for k in ("source_id", "result_id", "revision_hash")} | {
            "label": field["example_label"]
        }
        assert (
            execute(
                project, "experiment_observations_get", {"table_id": ref["table_id"], "find": row}
            )["rows"][0]["result_id"]
            == field["result_id"]
        )


def test_no_automatic_pairs_reuse_and_payload_substitution(paired):
    project, ref, design, _ = paired
    for invalid in (
        [],
        [{"reference_replicate": "A", "comparison_replicate": "B"}] * 2,
        [
            {"reference_replicate": "A", "comparison_replicate": "B"},
            {"reference_replicate": "E", "comparison_replicate": "B"},
        ],
        [{"reference_replicate": "A", "comparison_replicate": "unassigned"}],
    ):
        with pytest.raises(ValueError, match="replicate|one-to-one"):
            execute(project, PREFIX + "preview", ref | {"design": design | {"pairs": invalid}})
    with pytest.raises(ValueError, match="two different"):
        execute(
            project,
            PREFIX + "preview",
            ref | {"design": design | {"comparison_condition": "Before"}},
        )
    with pytest.raises(ValueError, match="fingerprint"):
        execute(project, PREFIX + "preview", ref | {"report_hash": "f" * 64, "design": design})
    single = {"pairs": [{"reference_replicate": "E", "comparison_replicate": "F"}]}
    missing = execute(project, PREFIX + "preview", ref | {"design": design | single})
    assert (
        missing["summary"]["complete_pairs"] == 0 and missing["summary"]["mean_difference"] is None
    )
    with pytest.raises(ValueError, match="Preview"):
        execute(
            project,
            PREFIX + "save",
            ref | {"design": design, "comparison_sha256": missing["comparison_sha256"]},
        )
    assert not project.documents(KIND)


def test_rehashed_fabrication_rejected_against_retained_fields(paired):
    project, ref, design, _ = paired
    result = execute(project, PREFIX + "preview", ref | {"design": design})
    execute(
        project,
        PREFIX + "save",
        ref | {"design": design, "comparison_sha256": result["comparison_sha256"]},
    )
    doc = project.documents(KIND)[0]
    fabricated = copy.deepcopy(result)
    fabricated["pairs"][0]["reference_fields"][0]["example_label"] = 900
    fabricated["comparison_sha256"] = _hash(
        {k: v for k, v in fabricated.items() if k != "comparison_sha256"}
    )
    doc["data"] = fabricated
    new_id = fabricated["comparison_sha256"][:32]
    old_id = doc["id"]
    doc["id"] = new_id
    with project.connection() as db:
        db.execute(
            "UPDATE documents SET id=?,record=? WHERE kind=? AND id=?",
            (new_id, canonical_json(doc), KIND, old_id),
        )
    with pytest.raises(ValueError, match="differs from its saved table"):
        ResearchProject(project.root)


def test_export_destination_and_saved_binding(paired, tmp_path):
    import hashlib

    from loci_engine.observation_contrast import export_comparison

    project, base, design, _ = paired
    record = execute(project, PREFIX + "preview", base | {"design": design})
    binding = base | {"comparison_sha256": record["comparison_sha256"]}
    path = tmp_path / "comparison.json"
    with pytest.raises(ValueError, match="existing"):
        export_comparison(project, binding, str(path))
    execute(project, PREFIX + "save", binding | {"design": design})
    link = tmp_path / "alias"
    link.symlink_to(tmp_path, target_is_directory=True)
    for invalid in (
        project.root / "inside.json",
        tmp_path / "wrong.csv",
        link / "alias.json",
        "relative.json",
    ):
        with pytest.raises(ValueError):
            export_comparison(project, binding, str(invalid))
    for invalid in (binding | {"report_hash": "a" * 64}, binding | {"destination": str(path)}):
        with pytest.raises(ValueError):
            export_comparison(project, invalid, str(path))
    assert not path.exists()
    receipt = export_comparison(project, binding, str(path))
    raw = (canonical_json(record) + "\n").encode()
    assert path.read_bytes() == raw
    assert receipt == binding | {"basename": path.name, "sha256": hashlib.sha256(raw).hexdigest()}
    with pytest.raises(ValueError, match="already exists"):
        export_comparison(project, binding, str(path))
    assert path.read_bytes() == raw
    private = design | {
        "name": "Another declaration",
        "pairing_basis": "Recorded in /private/QA/sample.csv",
    }
    private_hash = execute(project, PREFIX + "preview", base | {"design": private})[
        "comparison_sha256"
    ]
    binding = base | {"comparison_sha256": private_hash}
    execute(project, PREFIX + "save", binding | {"design": private})
    with pytest.raises(ValueError, match="local path"):
        export_comparison(project, binding, str(tmp_path / "private.json"))
    assert not (tmp_path / "private.json").exists()


def test_exported_comparison_readers(paired, tmp_path, reader):
    import json
    import subprocess

    from loci_engine import research_intensity_export as exporter
    from loci_engine.experiment_observations import KIND as TABLE_KIND
    from loci_engine.observation_contrast import export_comparison

    project, base, design, _ = paired
    record = execute(project, PREFIX + "preview", base | {"design": design})
    binding = base | {"comparison_sha256": record["comparison_sha256"]}
    execute(project, PREFIX + "save", binding | {"design": design})
    path = tmp_path / "comparison.json"
    export_comparison(project, binding, str(path))
    table = tmp_path / "Cells"
    plan = exporter.plan(project, base["table_id"], input_kind=TABLE_KIND)
    exporter.publish(project, base["table_id"], plan, table)

    def read(expected, ok):
        _, prefix, filename = reader
        result = subprocess.run(
            [*prefix, str(table / filename), str(table), str(path), expected],
            capture_output=True,
            text=True,
            timeout=60,
        )
        assert (result.returncode == 0) == ok, result.stdout + result.stderr
        return json.loads(result.stdout)["comparison"] if ok else result.stderr

    assert read(binding["comparison_sha256"], True) == {
        k: record[k] for k in ("design", "comparison_sha256", "unit", "pairs", "summary")
    }
    for mutation in ("table", "mapping", "field", "number", "summary"):
        changed = copy.deepcopy(record)
        if mutation == "table":
            changed["report_hash"] = "a" * 64
            changed["table_id"] = changed["report_hash"][:32]
        elif mutation == "mapping":
            changed["design"]["pairs"][0]["reference_replicate"] = "B"
        elif mutation == "field":
            changed["pairs"][0]["reference_fields"][0]["revision_hash"] = "f" * 64
        elif mutation == "summary":
            changed["summary"]["mean_difference"] += 1
        else:
            changed["pairs"][0]["difference"] += 1
        del changed["comparison_sha256"]
        changed["comparison_sha256"] = _hash(changed)
        path.write_text(canonical_json(changed) + "\n")
        assert "mismatch" in read(changed["comparison_sha256"], False).lower()
        assert "fingerprint" in read(binding["comparison_sha256"], False).lower()
