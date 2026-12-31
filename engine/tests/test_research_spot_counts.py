"""Peak positions on the unresampled acquired grid, including cropped coordinates."""

import numpy as np
import pytest
from test_research_stack_spots import _binding, detect, save
from test_research_stack_spots import sample as sample

from loci_engine.research_spot_counts import count


def labelled(sample, mode="volume", *, cutoff=0, changes=None, edit_grid=None):
    w, args = sample
    spots = save(w, args, detect(w, args), cutoff)
    selection = args["selection"].copy()
    # Peaks at source (X=18,Y=11) on Z=4 and 9 have one XY footprint.
    if mode == "footprint":
        selection.pop("z_stop")
        selection["z"] = 6
        grid = np.zeros((27, 39), dtype=np.uint32)
        grid[4, 13] = 7
    else:
        grid = np.zeros((12, 27, 39), dtype=np.uint32)
        grid[2, 4, 13] = 7
        grid[7, 4, 13] = 2**32 - 1
    grid.flat[0] = 55
    if edit_grid:
        edit_grid(grid)
    source = spots["source_id"]
    info = dict(
        selection=selection,
        geometry=w._native_geometry(w._session(source), selection, grid.ndim == 3).to_dict(),
        channel_metadata=w.channel_metadata(source),
        measurements=[{"label": int(i)} for i in np.unique(grid) if i],
    )
    if changes:
        changes(info)
    # A segmentation can retain a processed plane while the spot image must match raw.
    result = w.project.save_result(
        source_id=source,
        kind="segmentation",
        arrays={"image": np.zeros(grid.shape, np.float32), "labels": grid},
        provenance=info,
    )
    return w, dict(mode=mode, spots=_binding(spots), labels=_binding(result))


@pytest.mark.parametrize("mode", ["volume", "footprint"])
def test_same_xy_exact_crop_offsets_in_both_modes(sample, mode):
    w, req = labelled(sample, mode)
    result = w.execute("stack_spots_count", req)
    assert result["mode"] == mode and result["outside"] == 0
    assert [(r["x_px"], r["y_px"], r["z_index"]) for r in result["spots"]["points"]] == [
        (18, 11, 4),
        (18, 11, 9),
    ]
    if mode == "footprint":
        assert result["assignments"] == [7, 7]
        assert result["objects"] == [{"label": 7, "count": 2}, {"label": 55, "count": 0}]
        assert result["labels"]["selection"]["z"] == 6
    else:
        assert result["assignments"] == [7, 2**32 - 1]
        assert result["objects"] == [
            {"label": 7, "count": 1},
            {"label": 55, "count": 0},
            {"label": 2**32 - 1, "count": 1},
        ]
    with pytest.raises(ValueError):
        count(w, dict(req, mode="footprint" if mode == "volume" else "volume"))


@pytest.mark.parametrize(
    "key,value",
    [("x", 6), ("z", 3), ("t", 1), ("level", 1), ("c", 1), ("width", 38), ("y", 8), ("z_stop", 13)],
)
def test_misaligned_grid_refused(sample, key, value):
    w, req = labelled(sample, changes=lambda p: p["selection"].update({key: value}))
    with pytest.raises(ValueError, match="Match the saved"):
        count(w, req)


def test_empty_and_outside_are_different(sample):
    w, req = labelled(sample, edit_grid=lambda a: a.fill(0))
    r = count(w, req)
    assert r["objects"] == [] and r["assignments"] == [0, 0] and r["outside"] == 2
    w, req = labelled(sample, cutoff=1e8)
    r = count(w, req)
    assert r["assignments"] == [] and r["outside"] == 0
    assert [o["count"] for o in r["objects"]] == [0, 0, 0]


@pytest.mark.parametrize("mode", ["volume", "footprint"])
def test_scoped_export_replays_after_reopen_and_records_all_labels(sample, mode, tmp_path):
    import csv
    import hashlib
    import io
    import json
    import zipfile

    from loci_engine.research_cli import execute, parser
    from loci_engine.research_spot_counts import export_counts

    w, req = labelled(sample, mode)
    target = tmp_path / "counts.zip"
    old = dict(req, counts_sha256=count(w, req)["counts_sha256"])
    for name in ("labels", "spots"):
        with pytest.raises(ValueError, match="Review both"):
            export_counts(w, old, str(target))
        assert not target.exists()
        w.project.review(req[name]["result_id"], req[name]["revision_hash"], "reviewed")
        with pytest.raises(ValueError, match="changed"):
            export_counts(w, old, str(target))
        old = dict(req, counts_sha256=count(w, req)["counts_sha256"])
    result = count(w, req)
    receipt = export_counts(w, old, str(target))
    assert receipt["sha256"] == hashlib.sha256(target.read_bytes()).hexdigest()
    assert receipt["objects"] == len(result["objects"]) and receipt["peaks"] == 2
    with pytest.raises(ValueError, match="already exists"):
        export_counts(w, old, str(target))
    with zipfile.ZipFile(target) as z:
        manifest = json.loads(z.read("manifest.json"))
        assert manifest["request"] == old and manifest["rule"] == result["rule"]
        assert set(manifest["sha256"]) == set(z.namelist()) - {"manifest.json"}
        for name, digest in manifest["sha256"].items():
            assert hashlib.sha256(z.read(name)).hexdigest() == digest
            assert str(tmp_path).encode() not in z.read(name)
        assert json.loads(z.read("counts.json")) == result
        provenance = json.loads(z.read("provenance.json"))
        for name in ("spots", "labels"):
            assert provenance[name]["history"]["current_sha256"] == result[name]["review_sha256"]

        def rows(path):
            return list(csv.DictReader(io.StringIO(z.read(path).decode())))

        assert [int(r["peak_count"]) for r in rows("objects.csv")] == [
            x["count"] for x in result["objects"]
        ]
        peaks = rows("peaks.csv")
        assert [int(x["object_id"]) for x in peaks] == result["assignments"]
        assert [x["z_index"] for x in peaks] == ["4", "9"]
        assert {x["mode"] for x in peaks} == {mode}
    w.close()
    other = tmp_path / "cli.zip"
    assert (
        execute(
            parser().parse_args(
                [
                    "export-spot-counts",
                    "--project",
                    str(w.project.root),
                    "--request",
                    json.dumps(old),
                    "--destination",
                    str(other),
                ]
            )
        )
        == receipt
    )
    assert other.read_bytes() == target.read_bytes()


def test_count_refuses_unbound_revisions_invented_projection_and_geometry(sample):
    w, req = labelled(sample)
    for bad in (
        {"mode": "flat"},
        {"mode": None},
        {"mode": []},
        {"labels": req["spots"]},
        {"labels": dict(req["labels"], revision_hash="0" * 64)},
        {"spots": dict(req["spots"], revision_hash="0" * 64)},
        {"transform": "trust"},
    ):
        with pytest.raises(ValueError):
            count(w, {**req, **bad})
    w, req = labelled(sample, "footprint", changes=lambda p: p["selection"].update(z=14))
    with pytest.raises(ValueError, match="Reference plane"):
        count(w, req)
    w, req = labelled(sample, "footprint", changes=lambda p: p["geometry"].update(unit="pixel"))
    with pytest.raises(ValueError, match="geometry"):
        count(w, req)


def test_correction_requires_exact_parent_and_fresh_review(sample):
    w, req = labelled(sample)
    key = req["labels"]
    w.project.review(key["result_id"], key["revision_hash"], "reviewed")
    record = w.project.result(key["result_id"])
    arrays = {k: w.project.load_array(d) for k, d in record["arrays"].items()}
    from loci_engine.research_annotations import correct_labels, label_array_sha256
    from loci_engine.workbench import geometry_from_dict

    p = record["provenance"]
    arrays["labels"], audit = correct_labels(
        arrays["labels"],
        geometry_from_dict(p["geometry"]),
        [
            {
                "op": "delete",
                "label": 2**32 - 1,
                "expected_input_sha256": label_array_sha256(arrays["labels"]),
            }
        ],
    )

    def revision(digest):
        correction = dict(
            parent_id=record["id"],
            parent_revision_hash=digest,
            working_memory_limit_bytes=512 * 1024**2,
            **audit,
        )
        return _binding(
            w.project.save_result(
                source_id=record["source_id"],
                kind="corrected-labels",
                parent_id=record["id"],
                provenance={
                    **p,
                    "correction": correction,
                    "measurements": [{"label": 7}, {"label": 55}],
                },
                arrays=arrays,
            )
        )

    child = revision(record["revision_hash"])
    result = count(w, dict(req, labels=child))
    assert result["labels"]["parents"][0]["revision_hash"] == record["revision_hash"]
    assert result["labels"]["review"] == "pending"
    assert result["outside"] == 1 and result["assignments"] == [7, 0]
    assert count(w, req)["outside"] == 0
    with pytest.raises(ValueError, match="revision"):
        count(w, dict(req, labels=revision("0" * 64)))


def test_changed_label_bytes_block_publication(sample, tmp_path, monkeypatch):
    from loci_engine import json_export
    from loci_engine.research_spot_counts import export_counts

    w, req = labelled(sample)
    for k in ("spots", "labels"):
        w.project.review(req[k]["result_id"], req[k]["revision_hash"], "reviewed")
    payload = dict(req, counts_sha256=count(w, req)["counts_sha256"])
    desc = w.project.result(req["labels"]["result_id"])["arrays"]["labels"]
    artifact = w.project._array_artifact_path(desc)
    publish = json_export.publish_bytes

    def change(*a, **kw):
        with artifact.open("r+b") as f:
            f.seek(-1, 2)
            f.write(b"X")
        return publish(*a, **kw)

    monkeypatch.setattr(json_export, "publish_bytes", change)
    target = tmp_path / "never.zip"
    with pytest.raises(ValueError, match="hash|verification|mismatch"):
        export_counts(w, payload, str(target))
    assert not target.exists()
    with pytest.raises(ValueError):
        count(w, req)


def full_field(sample):
    w, args = sample
    region = dict(args["selection"], x=0, y=0, width=56, height=42, z=0, z_stop=15)
    settings = dict(args, selection=region, working_bytes=64 * 1024**2)
    result = save(w, settings, detect(w, settings))
    return w, settings, result


@pytest.mark.parametrize("mode", ["footprint", "volume"])
def test_native_external_receipt_and_actual_edited_mask(sample, mode, tmp_path):
    import tifffile

    from loci_engine import research_labels_import as importer
    from loci_engine.research_spot_counts import export_counts

    w, args, result = full_field(sample)
    path = tmp_path / "labels.tif"
    labels = np.zeros((42, 56), np.uint16)
    labels[9:14, 17:19] = 19
    labels[3, 3] = 1234
    plane = dict(t=0, c=0, z=0, level=0)
    align = importer.ALIGNMENT
    if mode == "volume":
        labels = np.repeat(labels[None], 15, axis=0)
        plane.update(z_stop=15)
        align = importer.VOLUME_ALIGNMENT
    tifffile.imwrite(
        path,
        labels,
        photometric="minisblack",
        metadata={"axes": "ZYX" if mode == "volume" else "YX"},
    )
    sid = args["source_id"]
    grant = importer.create_import_grant(
        w, str(path), sid, result["source_sha256"], plane, working_bytes=64 * 1024**2
    )
    adopted = importer.import_labels(
        w,
        dict(
            source_id=sid,
            source_sha256=result["source_sha256"],
            grant_id=grant["grant_id"],
            alignment=align,
        ),
    )["result"]
    req = dict(spots=_binding(result), labels=_binding(adopted), mode=mode)
    view = count(w, req)
    assert view["objects"] == [{"label": 19, "count": 2}, {"label": 1234, "count": 0}]
    assert view["outside"] == 1
    record = w.project.result(adopted["id"])
    arrays = {k: w.project.load_array(d) for k, d in record["arrays"].items()}
    p = record["provenance"]
    for key, value in [
        ("labels_sha256", "0" * 64),
        ("source_sha256", "0" * 64),
        ("file_sha256", "/local"),
        ("source_selection", dict(p["selection"], t=3)),
        ("measurement_channel", {"index": 1}),
    ]:
        other = w.project.save_result(
            source_id=sid,
            kind="external-labels",
            arrays=arrays,
            provenance={**p, "external_labels": {**p["external_labels"], key: value}},
        )
        with pytest.raises(ValueError, match="Imported object labels|fingerprint"):
            count(w, dict(req, labels=_binding(other)))
    if mode == "volume":
        base = dict(
            source_id=sid,
            source_sha256=result["source_sha256"],
            **req["labels"],
            t=0,
            label_sha256=view["labels"]["label_sha256"],
            from_label=19,
            to_label=0,
            start_xyz=[18, 11, 4],
            stop_xyz=[19, 12, 5],
        )
        preview = w.execute("volume_relabel_preview", base)
        child = w.execute("volume_relabel", dict(base, output_sha256=preview["output_sha256"]))
        req["labels"] = {k: child[k] for k in ("result_id", "revision_hash")}
        current = count(w, req)
        assert (
            current["outside"] == 2
            and current["labels"]["parents"][0]["external_sha256"]
            == view["labels"]["external_sha256"]
        )
        for k in ("spots", "labels"):
            w.project.review(req[k]["result_id"], req[k]["revision_hash"], "reviewed")
        payload = dict(req, counts_sha256=count(w, req)["counts_sha256"])
        export_counts(w, payload, str(tmp_path / "reviewed.zip"))
        w.project._array_artifact_path(record["arrays"]["labels"]).unlink()
        with pytest.raises((ValueError, OSError)):
            export_counts(w, payload, str(tmp_path / "broken.zip"))
        assert not (tmp_path / "broken.zip").exists()


def test_count_and_publication_require_original_flatfield(sample, tmp_path):
    import tifffile

    w, args, result = full_field(sample)
    path = tmp_path / "flatfield.ome.tif"
    with tifffile.TiffFile(tmp_path / "test.ome.tif") as tif:
        tifffile.imwrite(
            path,
            np.ones_like(tif.asarray()),
            photometric="minisblack",
            ome=True,
            metadata={
                "axes": "ZYX",
                "PhysicalSizeX": 0.08,
                "PhysicalSizeY": 0.08,
                "PhysicalSizeZ": 0.24,
                **{f"PhysicalSize{axis}Unit": "µm" for axis in "XYZ"},
            },
        )
    ref = w.import_native(str(path))
    plane = dict(t=0, c=0, z=4, level=0)
    seg = w.execute(
        "run_recipe",
        dict(
            source_id=args["source_id"],
            selection=plane,
            recipe={
                "steps": [{"op": "flatfield"}],
                "segmentation": {"method": "components", "threshold": 1500},
                "references": {"flatfield": {"source_id": ref["id"], "selection": plane}},
            },
        ),
    )["result"]
    req = dict(mode="footprint", labels=_binding(seg), spots=_binding(result))
    assert count(w, req)["outside"] == 1
    path.unlink()
    with pytest.raises((OSError, ValueError)):
        count(w, req)


@pytest.mark.parametrize(
    "note",
    [
        "See /Users/reviewer/private/control.tif",
        "Compare with file:///study/data",
        r"Control (C:\data\movie.tif)",
    ],
)
def test_export_refuses_embedded_paths_without_modifying_notes(sample, tmp_path, note):
    from loci_engine.research_quantification import execute_quantification
    from loci_engine.research_spot_counts import export_counts

    w, req = labelled(sample)
    settings = sample[1]
    record = execute_quantification(
        w,
        "puncta_run",
        dict(
            settings,
            control=note,
            response_threshold=0,
            expected_preview_sha256=detect(w, settings)["preview_sha256"],
        ),
    )["result"]
    req["spots"] = _binding(record)
    for k in ("spots", "labels"):
        w.project.review(req[k]["result_id"], req[k]["revision_hash"], "reviewed")
    payload = dict(req, counts_sha256=count(w, req)["counts_sha256"])
    target = tmp_path / "notes.zip"
    with pytest.raises(ValueError, match="local path"):
        export_counts(w, payload, str(target))
    assert not target.exists()
    assert w.project.result(record["id"])["provenance"]["puncta"]["control"] == note


def test_outline_follows_native_pixel_edges_and_disconnected_parts():
    from loci_engine.research_spot_counts import _outline_edges

    rng = np.random.default_rng(51)
    for plane in [
        np.ones((1, 1), bool),
        np.zeros((3, 2), bool),
        np.eye(4, dtype=bool),
        rng.integers(0, 2, (17, 13), dtype=np.uint8).astype(bool),
    ]:
        # The exposed sides are precisely those which survive pair cancellation.
        expected = set()
        for i, j in np.argwhere(plane):
            x, y = int(j) + 11, int(i) + 5
            expected ^= {
                (x, y, x + 1, y),
                (x, y + 1, x + 1, y + 1),
                (x, y, x, y + 1),
                (x + 1, y, x + 1, y + 1),
            }
        actual = []
        for x, y, end_x, end_y in _outline_edges(plane, 11, 5):
            dx, dy = int(end_x > x), int(end_y > y)
            assert dx + dy == 1
            for _ in range(end_x - x + end_y - y):
                actual.append((x, y, x + dx, y + dy))
                x, y = x + dx, y + dy
        assert set(actual) == expected and len(actual) == len(expected)


@pytest.mark.parametrize("mode", ["volume", "footprint"])
def test_open_empty_and_occupied_planes_by_exact_count(sample, mode):
    w, req = labelled(sample, mode)
    data = count(w, req)
    query = dict(
        labels=req["labels"], label_sha256=data["labels"]["label_sha256"], object_id=7, z_index=None
    )

    def read(**kwargs):
        return w.execute("stack_spots_outline", dict(query, **kwargs))

    layer = read()
    assert layer["anchor_xy"] == [18, 11] and layer["pixels"] == 1
    assert layer["z_index"] == (4 if mode == "volume" else 6)
    assert layer["edges"] == [
        [18, 11, 19, 11],
        [18, 12, 19, 12],
        [18, 11, 18, 12],
        [19, 11, 19, 12],
    ]
    assert read(object_id=55)["anchor_xy"] == [5, 7]
    if mode == "volume":
        empty = read(z_index=9)
        assert empty["pixels"] == 0 and empty["edges"] == [] and empty["anchor_xy"] is None
    for bad in (
        {"label_sha256": "0" * 64},
        {"object_id": False},
        {"object_id": 17},
        {"z_index": 1},
        {"z_index": 14},
        {"source": ""},
    ):
        with pytest.raises(ValueError):
            read(**bad)


def test_oversized_outline_declines_instead_of_truncating():
    from loci_engine.research_spot_counts import _outline_edges

    grid = np.zeros((264, 264), bool)
    grid[::2, ::2] = True
    with pytest.raises(ValueError, match="too complex"):
        _outline_edges(grid, 0, 0)
