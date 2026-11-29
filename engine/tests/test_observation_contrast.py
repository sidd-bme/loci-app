"""Hand-calculated within-replicate contrasts and historical storage behavior."""

import copy

import pytest
from test_experiment_intensity import sample
from test_experiment_intensity import study as study  # noqa: F401
from test_experiment_observations import CREATE, creation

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
