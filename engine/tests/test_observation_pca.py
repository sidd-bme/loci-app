"""Independent covariance/eigen and exact-table checks for cell PCA."""

import copy

import numpy as np
import pytest
import tifffile
from test_experiment_intensity import sample
from test_observation_pair import X_CHANNEL, Y_CHANNEL, save_table
from test_observation_pair import fields as fields  # noqa: F401

from loci_engine import experiment_observations as tables
from loci_engine import observation_pca as pca
from loci_engine.research_interchange import export_project, import_project
from loci_engine.research_project import ResearchProject
from loci_engine.workbench import Workbench


def references(project, ids):
    return [
        {"table_id": i, "report_hash": tables.stored_report(project, i)["report_hash"]} for i in ids
    ]


def assert_covariance_fit(raw, model, scores, scale):
    centered = raw - np.mean(raw, axis=0)
    sd = raw.std(axis=0, ddof=1) if scale == "sample-sd" else np.ones(raw.shape[1])
    design = centered / sd
    values, vectors = np.linalg.eigh(np.cov(design, rowvar=False))
    eigen = values[::-1][:2]
    basis = vectors[:, ::-1][:, :2]
    np.testing.assert_allclose(model["means"], raw.mean(axis=0))
    np.testing.assert_allclose(model["scales"], sd)
    np.testing.assert_allclose(model["variance"][:2], eigen)
    np.testing.assert_allclose(model["fraction"][:2], eigen / values.sum())
    for axis in range(2):
        vec = basis[:, axis]
        pivot = np.flatnonzero(np.abs(vec) >= np.max(np.abs(vec)) * (1 - 1e-12))[0]
        if vec[pivot] < 0:
            vec = -vec
        np.testing.assert_allclose(model["loadings"][axis], vec, atol=1e-11)
        np.testing.assert_allclose(scores[:, axis], design @ vec, atol=1e-11)
    np.testing.assert_allclose(
        np.array(model["loadings"]).T @ model["loadings"], basis @ basis.T, atol=1e-12
    )


@pytest.mark.parametrize("scale", ["none", "sample-sd"])
@pytest.mark.parametrize(
    "fields",
    [[([0, 2, 4, 6, 10, 1], [4, 8, 9, 2, 6, 8]), ([1, 0, 5, 8], [0, 6, 2, 9])]],
    indirect=True,
)
def test_exact_tables_portable_replay_denominators_and_scores(fields, scale, tmp_path, monkeypatch):
    project, (a, b) = fields
    inputs = references(
        project, [save_table(project, [a, b], X_CHANNEL), save_table(project, [b, a], Y_CHANNEL)]
    )
    req = {"inputs": inputs, "scaling": scale, "name": "Cell variation"}

    def reject_pixels(*args, **kwargs):
        pytest.fail("PCA decoded source or mask pixels")

    with monkeypatch.context() as patch:
        patch.setattr(project, "load_array", reject_pixels)
        patch.setattr(tifffile.TiffPage, "asarray", reject_pixels)
        out = pca.execute(project, pca.PREFIX + "save", req)
    same_feature = save_table(project, [b, a], X_CHANNEL)
    with pytest.raises(ValueError, match="distinct raw features"):
        pca.execute(
            project,
            pca.PREFIX + "save",
            {**req, "inputs": references(project, [inputs[0]["table_id"], same_feature])},
        )
    for invalid in ([], inputs[:1], inputs * 5, [inputs[0], inputs[0]]):
        with pytest.raises(ValueError, match="2–8|distinct"):
            pca.execute(project, pca.PREFIX + "save", {**req, "inputs": invalid})
    assert out["metadata"]["counts"] == [
        {"null": 1, "missing": 0, "zero": 2},
        {"null": 0, "missing": 1, "zero": 1},
    ]
    assert (out["metadata"]["complete"], out["metadata"]["total"]) == (8, 10)
    values = {
        a["id"]: {1: (0, 4), 4: (6, 2), 5: (10, 6), 6: (1, 8)},
        b["id"]: {1: (1, 0), 2: (0, 6), 3: (5, 2), 4: (8, 9)},
    }
    assert len(out["rows"]) == len(out["points"]) == 8
    targets = [row["target"] for row in out["rows"]]
    assert {(t["result_id"], t["label"]) for t in targets} == {
        (result_id, label) for result_id, labels in values.items() for label in labels
    }
    raw = np.array([values[t["result_id"]][t["label"]] for t in targets])
    assert_covariance_fit(
        raw, out["model"], np.array([[r["pc1"], r["pc2"]] for r in out["rows"]]), scale
    )
    get = {
        "anchor_hash": inputs[0]["report_hash"],
        "analysis_id": out["analysis_sha256"][:32],
        "offset": 0,
    }
    assert pca.execute(ResearchProject(project.root), pca.PREFIX + "get", get) == out
    archive = tmp_path / "pca.loci-project"
    receipt = export_project(project, archive)
    restored = import_project(
        archive, tmp_path / "restored", expected_archive_sha256=receipt["archive_sha256"]
    )
    (doc,) = restored.documents(pca.KIND)
    forged = copy.deepcopy(doc)
    forged["data"]["rows"][0][2] += 0.01
    forged["data"].pop("analysis_sha256")
    digest = pca._hash(forged["data"])
    forged["data"]["analysis_sha256"] = digest
    forged["id"] = digest[:32]
    with pytest.raises(ValueError, match="scores disagree"):
        pca.validate_portable_references(forged, project.documents(tables.KIND))
    with pytest.raises(ValueError, match="identical"):
        wrong = references(project, [inputs[0]["table_id"], save_table(project, [a], Y_CHANNEL)])
        pca.execute(project, pca.PREFIX + "save", {**req, "inputs": wrong})
    sample(project, a, condition="Reassigned")
    with pytest.raises(ValueError, match="stale"):
        pca.execute(project, pca.PREFIX + "get", get)


def test_eight_native_channels_complete_fit_and_bounded_display(tmp_path):
    project = ResearchProject.create(tmp_path / "study", "Eight features")
    wb = Workbench(project)
    try:
        # 289 disconnected single-pixel supports. C0 serves both segmentation and measurement.
        rng = np.random.default_rng(4096)
        data = np.zeros((8, 36, 36), dtype=np.uint16)
        data[:, 1:35:2, 1:35:2] = rng.integers(10, 500, size=(8, 17, 17))
        path = tmp_path / "eight.ome.tif"
        names = [f"Signal {i}" for i in range(8)]
        tifffile.imwrite(path, data, ome=True, metadata={"axes": "CYX", "Channel": {"Name": names}})
        source = wb.import_native(str(path))
        result = wb.execute(
            "run_recipe",
            {
                "source_id": source["id"],
                "selection": {"c": 0},
                "recipe": {
                    "measurement_channels": list(range(8)),
                    "segmentation": {
                        "method": "components",
                        "threshold": 5,
                        "polarity": "bright",
                        "min_size": 1,
                        "exclude_border": False,
                    },
                },
            },
        )
        result = project.result(result["result"]["id"])
        project.review(result["id"], result["revision_hash"], "reviewed")
        sample(project, result)
        ids = [save_table(project, [result], f"{i + 1}: {name}") for i, name in enumerate(names)]
        refs = references(project, ids)
        out = pca.execute(
            project,
            pca.PREFIX + "save",
            {"name": "Eight channels", "scaling": "sample-sd", "inputs": refs},
        )
        assert (
            out["metadata"]["complete"] == 289
            and len(out["points"]) == 240
            and len(out["rows"]) == 25
        )
        get = {
            "analysis_id": out["analysis_sha256"][:32],
            "anchor_hash": refs[0]["report_hash"],
            "offset": 275,
        }
        tail = pca.execute(project, pca.PREFIX + "get", get)
        assert tail["points"] == out["points"] and len(tail["rows"]) == 14
        raw = data[:, 1:35:2, 1:35:2].reshape(8, -1).T
        scores = np.array(project.documents(pca.KIND)[0]["data"]["rows"])[:, 2:]
        assert_covariance_fit(raw, out["model"], scores, "sample-sd")
    finally:
        wb.close()


def test_rotation_and_reordering_preserve_identifiable_subspace():
    rng = np.random.default_rng(131)
    data = rng.normal(size=(23, 4)) * [9, 3, 1, 0.2]
    rotation, _ = np.linalg.qr(rng.normal(size=(4, 4)))
    m, s, _ = pca._fit(data, "none")
    rotated, s2, _ = pca._fit((data @ rotation)[::-1], "none")
    v = np.asarray(m["loadings"])
    w = np.asarray(rotated["loadings"])
    np.testing.assert_allclose(v.T @ v, rotation @ w.T @ w @ rotation.T, atol=1e-12)
    np.testing.assert_allclose(s @ s.T, (s2 @ s2.T)[::-1, ::-1], atol=1e-11)
    assert_covariance_fit(data, m, s, "none")


@pytest.mark.parametrize(
    "data,reason",
    [
        ([[1, 2], [3, 4]], "three complete"),
        ([[1, 2], [2, 2], [3, 2]], "constant"),
        ([[1, 2], [2, 4], [3, 6]], "rank below two"),
        ([[1, 0], [-1, 0], [0, 1], [0, -1]], "ambiguous"),
        ([[1, 0], [-1, 0], [0, 1 + 1e-10], [0, -1 - 1e-10]], "ambiguous"),
        (np.vstack([np.diag([3, 1, 1]), -np.diag([3, 1, 1])]), "ambiguous"),
    ],
)
def test_unidentifiable_axes(data, reason):
    with pytest.raises(ValueError, match=reason):
        pca._fit(np.array(data, dtype=float), "none")
