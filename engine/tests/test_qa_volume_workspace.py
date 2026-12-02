"""Focused harness/oracle checks never claim packaged or actual-host acceptance."""

import copy
import importlib.util
from pathlib import Path

import numpy as np
import pytest
import tifffile

from loci_engine.research_project import ResearchProject
from loci_engine.workbench import Workbench

SPEC = importlib.util.spec_from_file_location(
    "qa_volume_workspace", Path(__file__).resolve().parents[2] / "scripts/qa_volume_workspace.py"
)
QA = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(QA)


@pytest.fixture
def fixture(tmp_path):
    return QA.prepare(tmp_path / "fixture", allow_test_output=True)


def test_fixture_asymmetric_anisotropic_exact_and_prepare_inert(fixture):
    raw, labels = QA.synthetic_arrays()
    root = Path(fixture["output"])
    assert fixture["phase"] == "prepared-not-executed"
    assert not list(root.rglob("study.sqlite3"))
    assert labels.shape == (12, 48, 64) and fixture["target_label"] == 2**32 - 1
    assert np.unique(labels).tolist() == [0, 17, 65536, 2**32 - 1]
    np.testing.assert_array_equal(tifffile.imread(fixture["source"]["path"]), raw)
    np.testing.assert_array_equal(tifffile.imread(fixture["labels"]["path"]), labels)
    np.testing.assert_array_equal(np.load(root / "expected-image.npy"), raw[1, 1, 2:14])
    assert fixture["affine"] == [[0.5, 0, 0, 0], [0, 1.5, 0, 0], [0, 0, 2.5, 5], [0, 0, 0, 1]]
    assert fixture["box_reference"] == {
        "start_xyz": [4, 2, 2],
        "stop_xyz": [32, 24, 12],
        "rows": [[17, 144, 145], [65536, 144, 144], [2**32 - 1, 0, 567]],
    }
    assert fixture["sphere_reference"]["center_source_xyz"] == [22, 16, 6]
    assert fixture["sphere_reference"]["unit"] == "um"
    assert fixture["sphere_reference"]["rows"][1:] == [[65536, 144, 144], [2**32 - 1, 0, 567]]
    first = fixture["sphere_reference"]["rows"][0]
    assert first[0] == 17 and 0 < first[1] < first[2] == 145
    assert fixture["rows"][0]["voxel_count"] == 4 * 6 * 6 + 1
    assert fixture["rows"][-1]["voxel_count"] == 7 * 9 * 9
    assert fixture["rows"][-1]["measure"] == pytest.approx(7 * 9 * 9 * 0.5 * 1.5 * 2.5)
    x, y, z = fixture["probe_source_xyz"]
    assert labels[z - 2, y, x] == fixture["target_label"]
    assert QA.identity(root / "fixture.json") == fixture


@pytest.mark.parametrize("changed", ["source", "labels", "oracle"])
def test_changed_inputs_and_oracles_fail_closed(fixture, changed):
    root = Path(fixture["output"])
    file = root / "expected-labels.npy" if changed == "oracle" else Path(fixture[changed]["path"])
    with file.open("ab") as stream:
        stream.write(b"changed")
    with pytest.raises(AssertionError, match="changed"):
        QA.identity(root / "fixture.json")


def test_preparation_exclusive_and_confined_to_evidence(fixture, tmp_path):
    with pytest.raises(FileExistsError):
        QA.prepare(Path(fixture["output"]), allow_test_output=True)
    with pytest.raises(AssertionError, match="ignored local evidence"):
        QA.prepare(tmp_path / "outside")


def test_preparation_records_canonical_picker_paths_under_linked_evidence(tmp_path):
    root = tmp_path / "evidence"
    root.mkdir()
    linked = tmp_path / "checkout-evidence"
    linked.symlink_to(root, target_is_directory=True)
    prepared = QA.prepare(linked / "synthetic", evidence_root=linked)
    for member in ("source", "labels"):
        path = Path(prepared[member]["path"])
        assert path.parent == root / "synthetic" and path == path.resolve(strict=True)
    with pytest.raises(FileExistsError):
        QA.prepare(linked / "synthetic", evidence_root=linked)
    with pytest.raises(AssertionError, match="ignored local evidence"):
        QA.prepare(tmp_path / "outside", evidence_root=linked)


def test_oracle_checks_actual_import_correction_and_raw_measurements(fixture, tmp_path):
    from loci_engine.research_labels_import import create_import_grant

    wb = Workbench(ResearchProject.create(tmp_path / "study", "Harness unit check"))
    try:
        source = wb.import_native(fixture["source"]["path"])
        grant = create_import_grant(
            wb, fixture["labels"]["path"], source["id"], source["sha256"], fixture["selection"]
        )
        parent = wb.execute(
            "labels_import",
            {
                "source_id": source["id"],
                "source_sha256": source["sha256"],
                "grant_id": grant["grant_id"],
                "alignment": "same-native-zyx-grid",
            },
        )["result"]
        reference = fixture["box_reference"]
        region_request = {
            "result_id": parent["id"],
            "revision_hash": parent["revision_hash"],
            "source_id": source["id"],
            "source_sha256": source["sha256"],
            "t": fixture["selection"]["t"],
            "label_sha256": fixture["numerical_label_sha256"],
        }
        for rule in ("any", "full"):
            box = {key: reference[key] for key in ("start_xyz", "stop_xyz")}
            membership = wb.execute(
                "volume_region_inspect",
                {
                    **region_request,
                    "box": {**box, "name": "Edge reference", "rule": rule},
                },
            )
            assert membership["rows"] == [
                {
                    "label": label,
                    "inside": inside,
                    "total": total,
                    "included": inside > 0 if rule == "any" else inside == total,
                }
                for label, inside, total in reference["rows"]
            ]
        info = wb.execute(
            "correction_info", {"result_id": parent["id"], "revision_hash": parent["revision_hash"]}
        )
        child = wb.execute(
            "correct_result",
            {
                "result_id": parent["id"],
                "revision_hash": parent["revision_hash"],
                "operations": [
                    {
                        "op": "delete",
                        "label": fixture["target_label"],
                        "expected_input_sha256": info["label_sha256"],
                    }
                ],
            },
        )["result"]
        result = QA.verify(
            Path(fixture["output"]) / "fixture.json", wb.project.root, parent["id"], child["id"]
        )
        assert result["status"] == "passed" and result["scientific_validation"] is False
        wrong = wb.execute(
            "correct_result",
            {
                "result_id": parent["id"],
                "revision_hash": parent["revision_hash"],
                "operations": [
                    {"op": "delete", "label": 17, "expected_input_sha256": info["label_sha256"]}
                ],
            },
        )["result"]
        with pytest.raises(AssertionError):
            QA.verify(
                Path(fixture["output"]) / "fixture.json",
                wb.project.root,
                parent["id"],
                wrong["id"],
            )
        actual = wb.project.result(parent["id"])["provenance"]["measurements"]
        changed = copy.deepcopy(actual)
        changed[-1]["intensity"][next(iter(changed[-1]["intensity"]))]["mean"] += 1
        with pytest.raises(AssertionError):
            QA.compare_rows(changed, fixture["rows"])
    finally:
        wb.close()


def test_biological_preparation_requires_local_rights_and_hashes(tmp_path):
    public = tmp_path / "public"
    public.mkdir()
    QA.write(
        public / "source-rights-and-gaps.json", {"cellseg3d": {"api_license": {"id": "unknown"}}}
    )
    with pytest.raises(AssertionError, match="rights"):
        QA.public_arrays("cellseg3d", public=public)
    altered = tmp_path / "c5image.tif"
    altered.write_bytes(b"Changed or substituted public input")
    with pytest.raises(AssertionError, match="fingerprint"):
        QA.pinned(altered)


@pytest.mark.parametrize("case", ["synthetic", "kidney"])
def test_saved_membership_export_on_reference_volume(tmp_path, case):
    import hashlib
    import json
    import os

    from loci_engine.research_labels_import import create_import_grant
    from loci_engine.volume_region_export import export_membership

    kidney = Path(os.environ.get("LOCI_QA_KIDNEY_FIXTURES", QA.KIDNEY))
    if case == "kidney" and not kidney.is_dir():
        pytest.skip("Pinned public kidney fixture is unavailable")
    fixture = QA.prepare(tmp_path / "fixture", case, kidney=kidney, allow_test_output=True)
    QA.identity(Path(fixture["output"]) / "fixture.json")
    project = ResearchProject.create(tmp_path / "study", "Saved region export")
    wb = Workbench(project)
    try:
        source = wb.import_native(fixture["source"]["path"])
        grant = create_import_grant(
            wb, fixture["labels"]["path"], source["id"], source["sha256"], fixture["selection"]
        )
        result = wb.execute(
            "labels_import",
            {
                "source_id": source["id"],
                "source_sha256": source["sha256"],
                "grant_id": grant["grant_id"],
                "alignment": "same-native-zyx-grid",
            },
        )["result"]
        query = {
            "result_id": result["id"],
            "revision_hash": result["revision_hash"],
            "source_id": source["id"],
            "source_sha256": source["sha256"],
            "t": fixture["selection"]["t"],
            "label_sha256": fixture["numerical_label_sha256"],
        }
        review = project.review(
            result["id"],
            result["revision_hash"],
            "reviewed",
            reason="Engineering check " + str(tmp_path),
        )
        for shape, prefix in (("box", "volume_region"), ("sphere", "volume_sphere")):
            reference = fixture[shape + "_reference"]
            region = {k: v for k, v in reference.items() if k != "rows"}
            region.update(name="QA " + shape, rule="full")
            bound = {**query, shape: region}
            assert wb.execute(prefix + "_inspect", bound)["saved_region_sha256"] is None
            saved = wb.execute(prefix + "_save", {**bound, "expected_revision": 0})
            export = {
                **bound,
                "expected_revision": 1,
                "saved_region_sha256": saved["saved_region_sha256"],
            }
            file = tmp_path / (shape + ".json")
            receipt = export_membership(wb, export, str(file))
            encoded = file.read_bytes()
            assert receipt["sha256"] == hashlib.sha256(encoded).hexdigest()
            doc = json.loads(encoded)
            assert str(tmp_path).encode() not in encoded
            assert doc["shape"] == shape and doc["region"] == region
            assert doc["review"]["disposition"] == review["disposition"]
            assert doc["binding"]["geometry"]["affine"] == fixture["affine"]
            assert doc["binding"]["source_sha256"] == fixture["source"]["sha256"]
            assert doc["binding"]["label_sha256"] == fixture["numerical_label_sha256"]
            assert doc["provenance"]["external_label_file_sha256"] == fixture["labels"]["sha256"]
            assert doc["rows"] == [
                {"label": label, "inside": n, "total": d, "included": n == d}
                for label, n, d in reference["rows"]
            ]
            assert doc["physical_spacing_xyz"] == [fixture["affine"][i][i] for i in range(3)]
            wb.close()
            wb = Workbench(ResearchProject(project.root))
            again = tmp_path / (shape + "-reopened.json")
            assert export_membership(wb, export, str(again)) == receipt
            assert again.read_bytes() == encoded
            with pytest.raises(ValueError, match="already exists"):
                export_membership(wb, export, str(again))
            refused = tmp_path / "refused.json"
            for invalid in [
                {shape: {**region, "rule": "any"}},
                {"expected_revision": 2},
                {"saved_region_sha256": "0" * 64},
                {"label_sha256": "0" * 64},
                {"destination": str(refused)},
            ]:
                with pytest.raises(ValueError):
                    export_membership(wb, {**export, **invalid}, str(refused))
                assert not refused.exists()
    finally:
        wb.close()


def test_synthetic_large_fixture_imports_natively_and_exports_streamed_regions(
    tmp_path, monkeypatch
):
    import hashlib
    import json

    from loci_engine.research_labels_import import create_import_grant
    from loci_engine.volume_region_export import export_membership

    fixture = QA.prepare(tmp_path / "fixture", "synthetic-large", allow_test_output=True)
    QA.identity(Path(fixture["output"]) / "fixture.json")
    assert fixture["shape_zyx"] == [34, 512, 512]
    assert fixture["working_bytes"] == 2 * 1024**3
    project = ResearchProject.create(tmp_path / "study", "Large native region QA")
    wb = Workbench(project)
    try:
        source = wb.import_native(fixture["source"]["path"])
        grant = create_import_grant(
            wb,
            fixture["labels"]["path"],
            source["id"],
            source["sha256"],
            fixture["selection"],
            working_bytes=fixture["working_bytes"],
        )
        result = wb.execute(
            "labels_import",
            {
                "source_id": source["id"],
                "source_sha256": source["sha256"],
                "grant_id": grant["grant_id"],
                "alignment": "same-native-zyx-grid",
            },
        )["result"]
        verified = QA.verify(
            Path(fixture["output"]) / "fixture.json", wb.project.root, result["id"]
        )
        assert verified["status"] == "passed"
        monkeypatch.setattr(wb.project, "load_array", lambda *_: pytest.fail("no full load"))
        query = {
            "result_id": result["id"],
            "revision_hash": result["revision_hash"],
            "source_id": source["id"],
            "source_sha256": source["sha256"],
            "t": fixture["selection"]["t"],
            "label_sha256": fixture["numerical_label_sha256"],
        }
        for shape, prefix in (("box", "volume_region"), ("sphere", "volume_sphere")):
            reference = fixture[shape + "_reference"]
            region = {k: v for k, v in reference.items() if k != "rows"}
            region.update(name="QA large " + shape, rule="full")
            bound = {**query, shape: region}
            saved = wb.execute(prefix + "_save", {**bound, "expected_revision": 0})
            export_req = {
                **bound,
                "expected_revision": 1,
                "saved_region_sha256": saved["saved_region_sha256"],
            }
            first_file = tmp_path / f"large-{shape}-1.json"
            receipt = export_membership(wb, export_req, str(first_file))
            encoded = first_file.read_bytes()
            assert receipt["sha256"] == hashlib.sha256(encoded).hexdigest()
            doc = json.loads(encoded)
            assert doc["rows"] == [
                {"label": label, "inside": n, "total": d, "included": n == d}
                for label, n, d in reference["rows"]
            ]
            wb.close()
            wb = Workbench(ResearchProject(project.root))
            monkeypatch.setattr(wb.project, "load_array", lambda *_: pytest.fail("no full load"))
            second_file = tmp_path / f"large-{shape}-2.json"
            assert export_membership(wb, export_req, str(second_file)) == receipt
            assert second_file.read_bytes() == encoded
    finally:
        wb.close()
