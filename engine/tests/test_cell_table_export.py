"""Export the selected historical document and verify its field joins without Loci."""

import json

import pytest
from test_experiment_intensity import CHANNEL, sample
from test_experiment_intensity import study as study  # noqa: F401
from test_experiment_observations import CREATE, GET, creation
from test_indexed_observations import CHANNEL as INDEXED_CHANNEL
from test_indexed_observations import fields as fields  # noqa: F401
from test_intensity_reports import reader as reader  # noqa: F401
from test_intensity_reports import rehash_manifest, run_readers

from loci_engine import research_intensity_export as export
from loci_engine.experiment_observations import KIND, execute
from loci_engine.research_cli import execute as cli_execute
from loci_engine.research_cli import parser


def test_historical_cell_table_cli_and_reader(study, tmp_path, reader):
    project, add, _ = study

    def remove_mean(record):
        del record["measurements"][3]["intensity"][CHANNEL]["mean"]

    first = add([-1.2345678901234567, 0, None, 9], replicate=None, mutator=remove_mean)
    second = add([33], replicate=None)
    table = execute(project, CREATE, creation([first, second]))
    page = execute(project, GET, table)
    identity = table["table_id"]
    target = tmp_path / "Cell table"
    preview = export.plan(project, identity, input_kind=KIND)
    sample(project, second, condition="Reassigned", replicate="R2", well="B03")
    with pytest.raises(ValueError, match="inputs changed"):
        export.grant(project, identity, preview["plan_hash"], target, input_kind=KIND)
    with pytest.raises(ValueError, match="input kind"):
        export.plan(project, identity, input_kind="latest")
    with pytest.raises(ValueError, match="saved intensity report"):
        export.plan(project, identity)
    args = parser().parse_args(
        [
            "export-cell-table",
            "--project",
            str(project.root),
            "--table-id",
            identity,
            "--destination",
            str(target),
        ]
    )
    receipt = cli_execute(args)
    assert receipt["report_hash"][:32] == identity
    assert not project.documents("intensity_report")
    schema_path = target / "schema.json"
    schema = json.loads(schema_path.read_text())
    metadata = schema["observation_table"]
    assert metadata["features"] == page["features"]
    assert metadata["table_hash"] == receipt["report_hash"]
    provenance = json.loads((target / "provenance.json").read_text())
    assert not provenance["current_input_status_at_export"]["current"]
    assert provenance["bindings"][1]["sample_document"]["data"]["biological_replicate"] is None
    verified = run_readers(target, reader)[0]
    assert verified["object_count"] == 5
    assert verified["conditions"][0]["mean"] is None
    assert verified["conditions"][0]["declared_replicate_count"] == 0
    with pytest.raises((ValueError, FileExistsError)):
        cli_execute(args)
    metadata["bindings"][0]["feature_id"] = metadata["features"][1]["id"]
    schema_path.write_text(json.dumps(schema))
    rehash_manifest(target)
    assert "binding mismatch" in run_readers(target, reader, expected_ok=False)[0]


def test_reviewed_compartment_export_job(tmp_path, reader):
    from test_experiment_intensity import actual_compartment_scene

    from loci_engine.research_jobs import run_job, submit_job

    wb, result, _, _ = actual_compartment_scene(tmp_path)
    try:
        project = wb.project
        table = wb.execute(CREATE, creation([result], compartment="nuclear"))
        identity = table["table_id"]
        target = tmp_path / "Nuclear means"
        preview = export.plan(project, identity, input_kind=KIND)
        grant = export.grant(project, identity, preview["plan_hash"], target, input_kind=KIND)
        job = submit_job(
            wb, {k: grant[k] for k in ("grant_id", "plan_hash")}, "export cells", "intensity_export"
        )
        receipt = run_job(wb, job["id"])
        assert receipt["job"]["state"] == "succeeded"
        assert receipt["report_hash"] == preview["report_hash"]
        assert run_readers(target, reader)[0]["compartment"] == "nuclear"
    finally:
        wb.close()


def test_indexed_table_export_replays_stored_means_and_binds_both_indexes(fields, tmp_path, reader):
    wb, add = fields
    first, _ = add([(0, 0), (5, 6)])
    second, _ = add([(12, 13)])
    table = wb.execute(CREATE, creation([first, second], channel=INDEXED_CHANNEL))
    target = tmp_path / "Indexed cells"
    table_id = table["table_id"]
    plan = export.plan(wb.project, table_id, input_kind=KIND)
    export.publish(wb.project, table_id, plan, target)
    verified = run_readers(target, reader)[0]
    assert verified["report_hash"] == plan["report_hash"]
    assert verified["object_count"] == 3
    schema_path = target / "schema.json"
    schema = json.loads(schema_path.read_text())
    assert schema["schema"] == export.INDEXED_CELL_PACKAGE
    assert schema["observation_table"]["document_schema"] == "loci.experiment-observations/v2"
    bindings = schema["observation_table"]["bindings"]
    for binding, parent in zip(bindings, [first, second], strict=True):
        for field in ("object_table", "label_sha256", "revision_hash", "source_id"):
            assert binding[field] == parent[field]
    report = json.loads((target / "report.json").read_text())
    assert [row["value"] for row in report["observations"]] == [0, 5.5, 12.5]
    bindings[0]["object_table"] = bindings[1]["object_table"]
    schema_path.write_text(json.dumps(schema))
    rehash_manifest(target)
    assert "binding mismatch" in run_readers(target, reader, expected_ok=False)[0]
