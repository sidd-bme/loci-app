import csv
from copy import deepcopy

import numpy as np
import pytest
import tifffile

from loci_engine import research_stack_spots as spots
from loci_engine.research_export import export_research_result
from loci_engine.research_project import ResearchProject
from loci_engine.research_quantification import execute_quantification
from loci_engine.workbench import Workbench


@pytest.fixture
def sample(tmp_path):
    volume = np.full((15, 42, 56), 1024, dtype=np.uint16)
    volume[4, 11, 18] += 3200
    volume[9, 11, 18] += 1600
    volume[3, 1, 1] += 4000  # outside crop
    path = tmp_path / "test.ome.tif"
    tifffile.imwrite(
        path,
        volume,
        ome=True,
        photometric="minisblack",
        metadata={
            "axes": "ZYX",
            "PhysicalSizeX": 0.08,
            "PhysicalSizeY": 0.08,
            "PhysicalSizeZ": 0.24,
            **{f"PhysicalSize{axis}Unit": "µm" for axis in "XYZ"},
        },
    )
    project = ResearchProject.create(tmp_path / "spots.loci-study", "3D spots")
    w = Workbench(project)
    source = w.import_native(str(path))
    region = dict(level=0, x=5, y=7, z=2, z_stop=14, c=0, t=0, width=39, height=27)
    return w, dict(
        source_id=source["id"],
        selection=region,
        output="centers",
        sigma=0.12,
        minimum_distance=0,
        aperture_radius=0.12,
        exclude_border=False,
        raw_threshold=1024.0,
        working_bytes=12 * 39 * 27 * 64,
    )


def detect(w, request):
    return execute_quantification(w, "puncta_preview", request)


def save(w, request, preview, threshold=0):
    return execute_quantification(
        w,
        "puncta_run",
        {
            **request,
            "control": "Reference field",
            "expected_preview_sha256": preview["preview_sha256"],
            "response_threshold": threshold,
        },
    )["result"]


def test_dc_and_scale():
    a = np.full((9, 23, 35), 127, np.uint16)
    sigmas = (0.5, 1.5, 1.5)
    assert np.array_equal(spots._response(a, sigmas), np.zeros_like(a))
    a[4, 11, 10] = 2048
    b = a + 2047
    response = spots._response(a, sigmas)
    np.testing.assert_array_equal(spots._response(b, sigmas), response)
    # Independent center value of a discrete impulse. Each sampled
    # derivative kernel is corrected by its weighted second moment.
    product = 1.0
    moment = 0.0
    for s in sigmas:
        radius = int(4 * s + 0.5)
        x = np.arange(-radius, radius + 1) / s
        g = np.exp(-0.5 * x**2)
        g /= g.sum()
        product *= g[radius]
        moment += np.dot(x**2, g)
    assert response[4, 11, 10] == pytest.approx(product * moment * (2048 - 127), abs=1e-11, rel=0)


def test_stack_survey_selection_and_cold_export(sample, tmp_path):
    w, request = sample
    preview = detect(w, request)
    assert preview["preview"] and not preview["adopted"]
    assert preview["total_peaks"] == 2 and preview["response_floor"] == 0
    a, b = preview["peaks"]
    assert [a["x_px"], a["y_px"], a["z_index"], b["z_index"]] == [18, 11, 4, 9]
    assert (a["raw"], b["raw"]) == (4224, 2624)
    np.testing.assert_allclose(b["world_xyz"], np.array([18, 11, 9]) * [0.08, 0.08, 0.24])
    result = save(w, request, preview, b["response"])
    assert result["object_count"] == 1 and result["kind"] == spots.KIND
    project = ResearchProject(tmp_path / "spots.loci-study")
    cold = project.result(result["id"])
    assert cold["provenance"]["measurements"] == [a]
    assert set(cold["arrays"]) == {"image"}
    project.review(result["id"], result["revision_hash"], "reviewed")
    dest = tmp_path / "export"
    export_research_result(project, result["id"], result["revision_hash"], dest)
    with (dest / "puncta-peaks.csv").open() as f:
        (row,) = csv.DictReader(f)
    assert float(row["raw"]) == 4224 and int(row["z_index"]) == 4
    assert float(row["response"]) == a["response"]


def test_cutoff_includes_no_ties_and_rejects_a_different_preview(sample):
    w, request = sample
    preview = detect(w, request)
    with pytest.raises(ValueError, match="Preview again"):
        save(w, {**request, "minimum_distance": 0.09}, preview)
    assert save(w, request, preview, preview["peaks"][0]["response"])["object_count"] == 0
    with pytest.raises(ValueError, match="memory budget"):
        detect(w, {**request, "working_bytes": request["working_bytes"] - 1})
    with pytest.raises(ValueError, match="two native"):
        detect(w, {**request, "selection": {**request["selection"], "z_stop": 3}})
    with pytest.raises(ValueError, match="sigma"):
        detect(w, {**request, "sigma": 0.08})
    with pytest.raises(ValueError, match="raw_threshold|raw threshold"):
        detect(w, {**request, "raw_threshold": float("nan")})


def test_replay_does_not_trust_an_edited_spot_table(sample):
    w, request = sample
    preview = detect(w, request)
    result = save(w, request, preview)
    record = w.project.result(result["id"])
    arrays = {"image": w.project.load_array(record["arrays"]["image"])}
    for key, value in [("x_px", 19), ("raw", 12345), ("response", 2000), ("z_index", True)]:
        altered = deepcopy(record)
        altered["provenance"]["measurements"][0][key] = value
        with pytest.raises(ValueError):
            spots.validate_arrays(altered, arrays)
    changed = deepcopy(record)
    changed["provenance"]["measurements"][0]["raw"] += 1e-9
    with pytest.raises(ValueError, match="original voxels"):
        spots.validate_arrays(changed, arrays)
    for field in ("engine", "resolved_device", "scientific_validation", "numpy"):
        invalid = deepcopy(record)
        invalid["provenance"]["runtime"][field] = None
        with pytest.raises(ValueError, match="runtime"):
            spots.validate_record(invalid)
    changed = deepcopy(record)
    changed["provenance"]["measurements"].pop()
    with pytest.raises(ValueError, match="original voxels"):
        spots.validate_arrays(changed, arrays)
    changed = deepcopy(record)
    changed["kind"] = "puncta-quantification"
    with pytest.raises(ValueError, match="immutable|Invalid"):
        from loci_engine.research_result_extensions import validate_project

        validate_project(w.project, changed)


def test_dense_stack_removes_whole_tied_tier(sample, monkeypatch):
    w, request = sample
    monkeypatch.setattr(spots, "MAX_POINTS", 1)
    preview = detect(w, request)
    assert preview["total_peaks"] == 1 and preview["response_floor"] > 0
    with pytest.raises(ValueError, match="at least"):
        save(w, request, preview, 0)
    assert save(w, request, preview, preview["response_floor"])["object_count"] == 1


def test_verified_pages_still_check_bytes_and_never_authorize_supplied_pixels(sample, monkeypatch):
    w, request = sample
    result = save(w, request, detect(w, request))
    project = w.project
    project._spot_validation_cache.clear()
    calls = []
    survey = spots._survey

    def observe(*args, **kwargs):
        calls.append(1)
        return survey(*args, **kwargs)

    monkeypatch.setattr(spots, "_survey", observe)
    first = project.result(result["id"])
    assert project.result(result["id"]) == first
    assert len(calls) == 1
    image = first["arrays"]["image"]
    fake = np.zeros(image["shape"], dtype=image["dtype"])
    with pytest.raises(ValueError, match="original voxels"):
        spots.validate_project_arrays(project, first, arrays={"image": fake})
    with pytest.raises(ValueError, match="budget"):
        spots.validate_project_arrays(project, first, working_bytes=1024)
    assert len(calls) == 2
    path = project._array_artifact_path(image)
    data = bytearray(path.read_bytes())
    data[-1] ^= 1
    path.write_bytes(data)
    with pytest.raises(ValueError, match="verification failed"):
        project.result(result["id"])


def test_preview_digest_still_binds_empty_results_to_source_planes(sample):
    w, request = sample
    preview = detect(w, request)
    result = save(w, request, preview, preview["peaks"][0]["response"])
    record = w.project.result(result["id"])
    assert not record["provenance"]["measurements"]
    arrays = {"image": w.project.load_array(record["arrays"]["image"])}
    for field in ("selection", "puncta"):
        altered = deepcopy(record)
        if field == "selection":
            altered["provenance"][field]["t"] = 1
        else:
            altered["provenance"][field]["preview_sha256"] = "0" * 64
        with pytest.raises(ValueError, match="spot preview"):
            spots.validate_arrays(altered, arrays)
    arrays["image"] = arrays["image"].copy()
    arrays["image"][0, 0, 0] += 1
    with pytest.raises(ValueError, match="spot preview"):
        spots.validate_arrays(record, arrays)


def test_strict_cutoffs_on_float32_and_translated_boundary():
    raw = np.zeros((7, 19, 21), dtype=np.float32)
    raw[3, 8, 8] = raw[3, 8, 12] = 1
    config = {
        "sigma": 0.04,
        "raw_threshold": 0.99999999,
        "minimum_distance": 0.32,
        "exclude_border": False,
        "aperture_radius": 0.04,
    }
    for origin in (0.0, 3.0, 1e5):
        affine = np.diag([0.08, 0.08, 0.08, 1.0])
        affine[0, 3] = origin
        geom = spots.Geometry("ZYX", tuple(map(tuple, affine)), "um")
        assert len(spots._survey(raw, geom, config)[1]) == 2
        assert len(spots._survey(raw, geom, dict(config, minimum_distance=0.32000001))[1]) == 1
        assert not spots._survey(raw, geom, dict(config, raw_threshold=1.0))[1]


def test_probe_one_acquired_column_on_exact_source(sample):
    w, request = sample
    s = request["selection"]
    sid = request["source_id"]
    pick = dict(
        source_id=sid,
        source_sha256=w.project.source(sid)["sha256"],
        series=0,
        selection=dict(s, x=18, y=11, width=1, height=1),
    )
    data = w.execute("viewer_stack_profile", pick)
    assert data["values"] == [
        1024,
        1024,
        4224,
        1024,
        1024,
        1024,
        1024,
        2624,
        1024,
        1024,
        1024,
        1024,
    ]
    for changed in (dict(source_sha256="0" * 64), dict(selection=s), dict(series=1)):
        with pytest.raises(ValueError):
            w.execute("viewer_stack_profile", {**pick, **changed})


def _binding(result):
    return dict(result_id=result["id"], revision_hash=result["revision_hash"])


def _saved_pair(sample):
    w, settings = sample
    preview = detect(w, settings)
    a = save(w, settings, preview)
    b = save(w, settings, preview, preview["peaks"][1]["response"])
    return w, dict(a=_binding(a), b=_binding(b), unit="um", radius=0)


def test_spot_pairing_counts_ambiguity_on_both_sides_and_uses_physical_z():
    from loci_engine.research_spot_comparison import _pairs

    def point(z, x):
        return dict(z_index=z, x_px=x, y_px=0)

    left = [point(8, 20), point(3, 9), point(3, 2), point(10, 0)]
    right = [point(3, 3), point(2, 9), point(8, 20), point(3, 1), point(10, 2)]
    spacing = (0.24, 0.08, 0.08)
    exact = _pairs(left, right, spacing, 0)
    assert [row["state"] for row in exact] == ["same", *(["only_a"] * 3), *(["only_b"] * 4)]
    assert exact[0]["b"] == 3
    rows = _pairs(left, right, spacing, 0.16)
    assert [row["state"] for row in rows] == [
        "same",
        "only_a",
        "crowded",
        "near",
        "crowded",
        "only_b",
        "crowded",
    ]
    assert [row["distance"] for row in rows] == [0, None, None, 0.16, None, None, None]
    assert [row["candidates"] for row in rows] == [1, 0, 2, 1, 1, 0, 1]
    assert _pairs(left, right, spacing, 0.24)[1] == dict(
        a=2, b=2, state="near", distance=0.24, candidates=1
    )
    assert _pairs([], [], spacing, 0) == []
    assert [r["b"] for r in _pairs([], right, spacing, 0)] == [1, 2, 3, 4, 5]
    assert [r["a"] for r in _pairs(left, [], spacing, 0)] == [1, 2, 3, 4]
    # The second point is close to an exact pair. Do not assign it to a
    # different candidate or force a match using the response rank.
    dense = [point(0, x) for x in range(69)]
    assert all(
        r["state"] == "crowded" and r["candidates"] == 69 for r in _pairs(dense, dense, spacing, 10)
    )


def test_saved_pair_reviewed_zip_reopens_identically_and_preserves_empty_fields(sample, tmp_path):
    import hashlib
    import io
    import json
    import zipfile

    from loci_engine.research_cli import execute, parser
    from loci_engine.research_spot_comparison import export_comparison

    w, req = _saved_pair(sample)
    first = w.execute("stack_spots_compare", req)
    assert first["rows"] == [
        dict(a=1, b=1, state="same", distance=0, candidates=1),
        dict(a=2, b=None, state="only_a", distance=None, candidates=0),
    ]
    assert first["spacing_zyx"] == pytest.approx((0.24, 0.08, 0.08))
    assert first["integer_max"] == 65535
    assert first["a"]["points"][1]["raw"] == 2624
    stale = dict(req, comparison_sha256=first["comparison_sha256"])
    out = tmp_path / "A vs B.zip"
    with pytest.raises(ValueError, match="Review both"):
        export_comparison(w, stale, str(out))
    for k in ("a", "b"):
        w.project.review(req[k]["result_id"], req[k]["revision_hash"], "reviewed")
    with pytest.raises(ValueError, match="changed"):
        export_comparison(w, stale, str(out))
    assert not out.exists()
    view = w.execute("stack_spots_compare", req)
    assert view["comparison_sha256"] != first["comparison_sha256"]
    assert view["rows"] == first["rows"]
    approved = dict(req, comparison_sha256=view["comparison_sha256"])
    with pytest.raises(ValueError, match="changed"):
        export_comparison(w, dict(approved, radius=0.01), str(out))
    receipt = export_comparison(w, approved, str(out))
    assert (
        receipt["rows"] == 2 and receipt["sha256"] == hashlib.sha256(out.read_bytes()).hexdigest()
    )
    with pytest.raises(ValueError, match="already exists"):
        export_comparison(w, approved, str(out))
    other = tmp_path / "CLI.zip"
    assert (
        execute(
            parser().parse_args(
                [
                    "export-spot-comparison",
                    "--project",
                    str(w.project.root),
                    "--request",
                    json.dumps(dict(approved, radius=-0.0)),
                    "--destination",
                    str(other),
                ]
            )
        )
        == receipt
    )
    assert other.read_bytes() == out.read_bytes()
    assert str(tmp_path).encode() not in out.read_bytes()
    with zipfile.ZipFile(out) as z:
        manifest = json.loads(z.read("manifest.json"))
        assert manifest["request"] == approved
        for name, sha in manifest["sha256"].items():
            assert hashlib.sha256(z.read(name)).hexdigest() == sha
        exported = json.loads(z.read("comparison.json"))
        assert exported["rows"] == view["rows"]
        history = json.loads(z.read("provenance.json"))
        assert all(
            history[k]["history"]["current_sha256"] == view[k]["review_sha256"] for k in ("a", "b")
        )
        one, two = csv.DictReader(io.StringIO(z.read("spots.csv").decode()))
        assert float(one["distance"]) == 0 and one["a_z_index"] == "4"
        assert two["a_z_index"] == "9" and two["b_z_index"] == two["distance"] == ""
        assert float(two["a_raw"]) == 2624


def test_spot_comparison_rejects_wrong_scope_changed_bytes_and_invalid_radii(sample, tmp_path):
    w, req = _saved_pair(sample)

    def compare(**kw):
        return w.execute("stack_spots_compare", {**req, **kw})

    with pytest.raises(ValueError, match="different"):
        compare(b=req["a"])
    with pytest.raises(ValueError, match="exact"):
        compare(b=dict(req["b"], revision_hash="0" * 64))
    with pytest.raises(ValueError, match="unit"):
        compare(unit="pixel")
    for radius in [-1, True, None, float("nan"), float("inf"), "0.2"]:
        with pytest.raises(ValueError, match="radius"):
            compare(radius=radius)
    for key, value in [("z_stop", 13), ("x", 4)]:
        s = sample[1]
        altered = dict(s, selection={**s["selection"], key: value})
        other = save(w, altered, detect(w, altered))
        with pytest.raises(ValueError, match="same original"):
            compare(b=_binding(other))
    path = tmp_path / "test.ome.tif"
    path.write_bytes(path.read_bytes() + b" drift")
    with pytest.raises(ValueError):
        compare()


def test_inclusive_radius_uses_recorded_decimal_spacing_without_an_epsilon():
    from loci_engine.research_spot_comparison import _pairs

    def p(x, y=0):
        return dict(z_index=0, x_px=x, y_px=y)

    spacing = (0.24, 0.1, 0.1)
    # Three 0.1 steps are exactly 0.3 in these recorded units.
    a = [p(10)]
    assert _pairs(a, [p(13)], spacing, 0.3) == [
        dict(a=1, b=1, state="near", distance=0.3, candidates=1)
    ]
    assert _pairs(a, [p(13, 4)], spacing, 0.5)[0]["distance"] == 0.5
    b = [p(10), p(13)]
    assert [r["state"] for r in _pairs(a, b, spacing, 0.3)] == ["crowded"] * 3
    below = float(np.nextafter(0.3, 0))
    assert [r["state"] for r in _pairs(a, b, spacing, below)] == ["same", "only_b"]


def test_spot_export_rechecks_live_voxels_before_publication(sample, tmp_path, monkeypatch):
    from loci_engine import json_export
    from loci_engine.research_spot_comparison import export_comparison

    w, req = _saved_pair(sample)
    for k in ("a", "b"):
        w.project.review(req[k]["result_id"], req[k]["revision_hash"], "reviewed")
    d = w.execute("stack_spots_compare", req)
    publish = json_export.publish_bytes
    source = tmp_path / "test.ome.tif"

    def change(path, data, **kwargs):
        source.write_bytes(source.read_bytes() + b" changed at publication")
        return publish(path, data, **kwargs)

    monkeypatch.setattr(json_export, "publish_bytes", change)
    with pytest.raises(ValueError):
        export_comparison(
            w, dict(req, comparison_sha256=d["comparison_sha256"]), str(tmp_path / "pair.zip")
        )
    assert not (tmp_path / "pair.zip").exists()
    assert not list(tmp_path.glob(".loci-json-*"))


def test_pair_rechecks_signed_float_source_bytes(sample, tmp_path, monkeypatch):
    w, req = sample
    arr = np.zeros((15, 42, 56), dtype=np.float32)
    arr[2, 7, 5] = -0.0
    arr[4, 11, 18] = 3024
    f = tmp_path / "float.ome.tif"
    tifffile.imwrite(f, arr, photometric="minisblack", metadata={"axes": "ZYX"})
    req = {**req, "source_id": w.import_native(str(f))["id"], "sigma": 1.0, "aperture_radius": 1.0}
    survey = detect(w, req)
    a = save(w, req, survey)
    b = save(w, req, survey, 1e6)
    q = dict(a=_binding(a), b=_binding(b), unit="pixel", radius=0)
    assert w.execute("stack_spots_compare", q)["integer_max"] is None
    read = spots._read_stack

    def unsigned(*args):
        raw = read(*args).copy()
        assert np.signbit(raw[0, 0, 0])
        raw[0, 0, 0] = 0.0
        return raw

    monkeypatch.setattr(spots, "_read_stack", unsigned)
    with pytest.raises(ValueError, match="original stack"):
        w.execute("stack_spots_compare", q)
