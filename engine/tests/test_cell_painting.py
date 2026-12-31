"""Only native, complete, registered fields can yield cell profiles."""

import hashlib

import numpy as np
import pytest
from test_nimbus_score import _import, _native
from test_nimbus_score import bench as _bench

from loci_engine import zoo_painting, zoo_specialists
from loci_engine.cell_painting import profile_cells, ranked_neighbors

bench = _bench
MODEL = zoo_painting.MODEL


def test_crop_overlap_is_independent_of_rank_and_excludes_touching_windows():
    centers = [[100.5, 210.0], [228.5, 210.0], [0, 222], [101.0, 337.75]]
    out = ranked_neighbors(
        {
            "rows": [
                dict(label=i, center_yx=c, padded_pixels=0, features=[1.0, -1.0])
                for i, c in enumerate(centers, 1)
            ]
        },
        1,
        3,
    )
    assert [(r["label"], r["crop_overlap"]) for r in out["rows"]] == [
        (2, False),
        (3, True),
        (4, True),
    ]


@pytest.fixture
def painted(bench):
    image = np.arange(5 * 128 * 142, dtype=np.uint16).reshape((5, 128, 142))
    source = _native(bench, image, names=["DNA", "ER", "AGP", "Mito", "RNA"])
    labels = np.zeros(image.shape[1:], dtype=np.uint32)
    labels[4:10, 8:11] = 2**31 - 1
    labels[60:69, 70:72] = 513
    labels[17:19, 20:22] = 31
    mask = _import(bench, source, labels)
    request = dict(
        result_id=mask["id"], revision_hash=mask["revision_hash"], channel_indices=[0, 4, 1, 2, 3]
    )
    return bench, source, image, request


@pytest.fixture
def profile(monkeypatch):
    calls = []

    def read(self, *, cancel_check):
        cancel_check()
        assert self.sha256 == MODEL.sha256
        return b"fixture"

    def predict(content, raw, centers, *, channels, cancel_check):
        cancel_check()
        assert content == b"fixture"
        assert channels == MODEL.channels
        features = np.ones((len(centers), 672), dtype=np.float32)
        features[0, :2] = [-5, 0.25]
        features[2] *= -1
        result = zoo_painting.PaintingFeatures(
            features,
            {
                "model": MODEL.profile_id,
                "model_sha256": MODEL.sha256,
                "channels": list(channels),
                "source_sha256": hashlib.sha256(raw).hexdigest(),
                "centers_yx_float64_sha256": hashlib.sha256(centers).hexdigest(),
                "cell_count": len(centers),
                "layer": MODEL.layer,
                "feature_count": 672,
                "padded_pixels": [45, 0, 123],
                "features_sha256": hashlib.sha256(features).hexdigest(),
                "runtime": {"path": "/private/runtime"},
            },
        )
        calls.append((raw, centers, result))
        return result

    monkeypatch.setattr(type(zoo_specialists.profile(MODEL.profile_id).checkpoint), "read", read)
    monkeypatch.setattr(zoo_painting, "predict", predict)
    return calls


@pytest.mark.parametrize("key", ["name", "marker"])
def test_conflicting_declaration_precedes_inference(painted, profile, key):
    from loci_engine.research_channels import save_channels

    w, source, _, request = painted
    channels = w.channel_metadata(source["id"])["channels"]
    channels[1][key] = "RNA"
    save_channels(w.project, dict(source_id=source["id"], expected_revision=0, channels=channels))
    with pytest.raises(ValueError, match="channel declarations|channel names|channel roles"):
        profile_cells(w, request)
    assert not profile


def test_signed_profiles_keep_fractional_centers_channel_order_and_sparse_ids(painted, profile):
    w, source, image, request = painted
    output = profile_cells(w, request)
    raw, centers, result = profile[0]
    np.testing.assert_array_equal(raw, image[request["channel_indices"]])
    np.testing.assert_array_equal(centers, [[17.5, 20.5], [64.0, 70.5], [6.5, 9.0]])
    assert output["source_sha256"] == source["sha256"]
    assert output["features_sha256"] == result.metadata["features_sha256"]
    assert [r["label"] for r in output["rows"]] == [31, 513, 2**31 - 1]
    assert [r["center_yx"] for r in output["rows"]] == centers.tolist()
    assert [r["padded_pixels"] for r in output["rows"]] == [45, 0, 123]
    assert output["rows"][0]["features"][:2] == [-5, 0.25]
    assert "/private" not in str(output)


@pytest.mark.parametrize(
    "payload",
    [
        {"channel_indices": [0, 1, 2, 3, 4]},
        {"channel_indices": [0, 4, 1, 1, 3]},
        {"channel_indices": [False, 4, 1, 2, 3]},
        {"channel_indices": [4, 0, 1, 2, 3]},
        {"channel_indices": [1, 2, 3, 4]},
        {"revision_hash": "0" * 64},
        {"centers_yx": [[0, 0]]},
    ],
)
def test_reject_bad_bindings_before_inference(painted, profile, payload):
    w, _, _, request = painted
    with pytest.raises(ValueError):
        profile_cells(w, request | payload)
    assert not profile


@pytest.mark.parametrize(
    "fault",
    [
        "zero",
        "nan",
        "padded_pixels",
        "layer",
        "model_sha256",
        "features_sha256",
        "centers_yx_float64_sha256",
        "source_sha256",
    ],
)
def test_refuse_changed_receipt_or_vectors(painted, profile, monkeypatch, fault):
    w, _, _, request = painted
    predict = zoo_painting.predict

    def corrupt(*a, **kw):
        result = predict(*a, **kw)
        if fault in {"zero", "nan"}:
            result.features[0] = 0 if fault == "zero" else np.nan
            result.metadata["features_sha256"] = hashlib.sha256(result.features).hexdigest()
        else:
            result.metadata[fault] = "different"
        return result

    monkeypatch.setattr(zoo_painting, "predict", corrupt)
    with pytest.raises(ValueError, match="Invalid Cell Painting"):
        profile_cells(w, request)
