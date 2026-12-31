"""Independent measurements, binding, numerical and publication regression oracles."""

from __future__ import annotations

import errno
import hashlib
import io
import math
import os
import subprocess
import sys
import xml.etree.ElementTree as ET

import numpy as np
import pytest
import tifffile
from PIL import Image

from loci_engine import research_statistics_figure as figure
from loci_engine.quantitative import Geometry, measure_objects
from loci_engine.research_population import intensity_metric_id, population_query, query_population
from loci_engine.research_project import ResearchProject, canonical_json
from loci_engine.workbench import Workbench

BINDING = {
    "source_id": "a" * 32,
    "source_sha256": "b" * 64,
    "result_id": "c" * 32,
    "revision_hash": "d" * 64,
}
CHANNEL = 'actual μ/µ²³ & <channel> "raw"'
MEAN = intensity_metric_id(CHANNEL, "mean")


def row(label=1, measure=1, intensity=5):
    return {
        "label": label,
        "voxel_count": 1,
        "measure": measure,
        "measure_kind": "area",
        "measure_unit": "um^2",
        "centroid_index": [0, 0],
        "index_axes": "YX",
        "bbox_start": [0, 0],
        "bbox_stop_exclusive": [1, 1],
        "intensity": {CHANNEL: {"mean": intensity}},
    }


def request_for(population, **patch):
    return {
        "schema_version": "loci.statistics-figure-request/v1",
        **{key: population[key] for key in figure.BINDINGS},
        "query": population["query"],
        "chart": "histogram",
        "domain": {"mode": "full"},
        "width_mm": 85,
        "height_mm": 65,
        "preset": "publication-monochrome",
        **patch,
    }


def rendered(rows, **patch):
    query = patch.pop("query", {})
    population = query_population(rows, query, BINDING)
    request = request_for(population, **patch)
    files, manifest = figure.generate_figure(population, request, "test-application")
    return population, request, files, manifest


def real_project(tmp_path):
    project = ResearchProject.create(tmp_path / "Study.loci-study", "Synthetic")
    image = np.arange(35, dtype=np.uint16).reshape(5, 7)
    labels = np.zeros(image.shape, np.uint32)
    labels[1, 1] = 1
    labels[1, 3:5] = 2
    labels[3, 2:5] = 3
    source_file = tmp_path / "source.tif"
    tifffile.imwrite(
        source_file,
        np.broadcast_to(image, (2, 3, 5, 7)),
        ome=True,
        photometric="minisblack",
        metadata={
            "axes": "TZYX",
            "PhysicalSizeX": 0.5,
            "PhysicalSizeY": 2,
            "PhysicalSizeZ": 3,
            "PhysicalSizeXUnit": "µm",
            "PhysicalSizeYUnit": "µm",
            "PhysicalSizeZUnit": "µm",
        },
    )
    source = Workbench(project).import_native(str(source_file))
    geometry = Geometry(
        "YX", ((0.5, 0, 0, 0), (0, 2, 0, 0), (0, 0, 3, 6), (0, 0, 0, 1)), "um", "image"
    )
    rows = measure_objects(labels, geometry, {CHANNEL: image})
    result = project.save_result(
        source_id=source["id"],
        kind="segmentation",
        arrays={"image": image, "labels": labels},
        provenance={
            "geometry": geometry.to_dict(),
            "measurements": rows,
            "selection": {
                "t": 1,
                "c": 0,
                "z": 2,
                "x": 0,
                "y": 0,
                "width": 7,
                "height": 5,
                "level": 0,
            },
        },
    )
    population = population_query(
        project,
        {
            "result_id": result["id"],
            "revision_hash": result["revision_hash"],
            "x_metric": MEAN,
            "y_metric": "measure",
            "bins": 2,
        },
    )
    return project, request_for(population), source_file


def test_svg_png_manifest_same_full_canonical_histogram_and_real_physical_dimensions():
    population, request, files, manifest = rendered(
        [row(i + 1, i) for i in range(5)], query={"bins": 2}
    )
    assert population["histogram"]["edges"] == [0, 2, 4]
    assert manifest["histogram"]["counts"] == [
        2,
        3,
    ]  # 2 belongs to second; last endpoint 4 included.
    assert manifest["domains"]["raw"] == {"x": [0, 4], "y": [0, 3]}
    assert manifest["visible_primitives"] == [
        {"bin_index": 0, "canonical_count": 2, "clipped_x": [0, 2]},
        {"bin_index": 1, "canonical_count": 3, "clipped_x": [2, 4]},
    ]
    root = ET.fromstring(files["figure.svg"])
    assert root.attrib["width"] == "85mm" and root.attrib["height"] == "65mm"
    assert root.attrib["viewBox"] == "0 0 2008 1535"
    texts = [element.text for element in root.findall(".//{*}text")]
    assert "Area (µm²)" in texts and "Object count" in texts
    with Image.open(io.BytesIO(files["figure.png"])) as png:
        assert png.size == (2008, 1535)
        assert png.info["dpi"] == pytest.approx((600, 600), abs=0.02)
    assert manifest["query"] == request["query"]
    for name in ("figure.svg", "figure.png"):
        assert hashlib.sha256(files[name]).hexdigest() == manifest["artifacts"][name]["sha256"]
    assert len(files["manifest.json"]) < 1024 * 1024


def test_current_histogram_clips_exact_bins_without_rebinning_or_new_membership():
    population, request, files, manifest = rendered(
        [row(i + 1, i) for i in range(5)],
        query={"bins": 2},
        domain={"mode": "current", "x": [1, 3], "y": [0, 3]},
    )
    assert manifest["histogram"] == population["histogram"]
    assert [item["canonical_count"] for item in manifest["visible_primitives"]] == [2, 3]
    assert [item["clipped_x"] for item in manifest["visible_primitives"]] == [[1, 2], [2, 3]]
    assert manifest["membership_sha256"] == request["membership_sha256"]
    assert manifest["domains"]["effective"] == {"x": [1, 3], "y": [0, 3]}


def test_sampled_scatter_bounds_use_full_filtered_summary_including_unsampled_outlier():
    rows = [row(i + 1, i, -1000 if i == 4 else i * 10) for i in range(10)]
    population, _, files, manifest = rendered(
        rows, query={"y_metric": MEAN, "plot_limit": 2}, chart="scatter"
    )
    assert population["scatter"]["points"] == [
        {"label": 1, "x": 0, "y": 0},
        {"label": 10, "x": 9, "y": 90},
    ]
    assert manifest["domains"]["effective"]["y"] == [-1000, 90]
    assert (
        manifest["scatter"]["sampled"]
        and manifest["scatter"]["sampling"] == "deterministic-evenly-spaced-label-order"
    )
    assert manifest["visible_primitives"] == [1, 10]
    assert len(ET.fromstring(files["figure.svg"]).findall(".//{*}circle")) == 2


def test_current_scatter_clips_sample_and_preserves_missing_counts():
    population, _, _, manifest = rendered(
        [row(1, 0, 0), row(2, 1, 10), row(3, 2, None), row(4, 3, 30)],
        query={"y_metric": MEAN},
        chart="scatter",
        domain={"mode": "current", "x": [0.5, 3], "y": [0, 15]},
    )
    assert manifest["visible_primitives"] == [2]
    assert manifest["accounting"]["scatter_missing_count"] == 1
    assert manifest["scatter"] == population["scatter"]


@pytest.mark.parametrize("value", [0.0, math.ulp(0.0), sys.float_info.max, -sys.float_info.max])
def test_constant_domains_preserve_exact_extremes_and_subnormals(value):
    _, _, files, manifest = rendered(
        [row(i + 1, intensity=value) for i in range(3)],
        query={"x_metric": MEAN, "y_metric": MEAN},
        chart="scatter",
        width_mm=180,
        height_mm=110,
    )
    assert manifest["domains"]["raw"] == {"x": [value, value], "y": [value, value]}
    assert manifest["domains"]["effective"] == manifest["domains"]["raw"]
    assert figure._ratio(value, [value, value]) == 0.5
    circles = ET.fromstring(files["figure.svg"]).findall(".//{*}circle")
    assert len({(element.attrib["cx"], element.attrib["cy"]) for element in circles}) == 1
    assert b"Infinity" not in files["figure.svg"] and b"NaN" not in files["figure.svg"]


def test_extreme_opposite_and_subnormal_mapping_is_finite_and_ordered():
    assert [
        figure._ratio(n, [-sys.float_info.max, sys.float_info.max])
        for n in [-sys.float_info.max, 0, sys.float_info.max]
    ] == [0, 0.5, 1]
    small = math.ulp(0.0)
    assert [figure._ratio(n, [small, 3 * small]) for n in [small, 2 * small, 3 * small]] == [
        0,
        0.5,
        1,
    ]
    _, _, files, _ = rendered(
        [row(1, intensity=-sys.float_info.max), row(2, intensity=sys.float_info.max)],
        query={"x_metric": MEAN, "bins": 2},
        width_mm=180,
        height_mm=110,
    )
    ET.fromstring(files["figure.svg"])


def test_unicode_font_glyphs_xml_escaping_and_no_external_resources():
    _, _, files, manifest = rendered(
        [row(1, 1, 2), row(2, 2, 3)], query={"x_metric": MEAN}, width_mm=180, height_mm=110
    )
    svg = files["figure.svg"]
    root = ET.fromstring(svg)
    assert any(CHANNEL in element.text for element in root.findall(".//{*}text"))
    assert b"&lt;channel&gt;" in svg and b"&amp;" in svg
    assert not any(
        element.tag.split("}")[-1] in {"script", "image", "foreignObject"}
        for element in root.iter()
    )
    assert not any(key.endswith("href") for element in root.iter() for key in element.attrib)
    assert len(manifest["software"]["font"]["sha256"]) == 64
    font, _ = figure._font(30, ["µμ²³"])
    missing = bytes(font.getmask("\U0010ffff"))
    assert all(bytes(font.getmask(character)) != missing for character in "µμ²³")
    assert "/System/" not in canonical_json(manifest)
    with pytest.raises(ValueError, match="verified font"):
        figure._font(30, ["\U0010ffff"])


@pytest.mark.parametrize(
    "patch",
    [
        {"data": []},
        {"width_mm": True},
        {"width_mm": 300, "height_mm": 300},
        {"query_sha256": "bad"},
        {"domain": {"mode": "current", "x": [1, 0], "y": [0, 2]}},
        {"domain": {"mode": "current", "x": [0, math.inf], "y": [0, 2]}},
    ],
)
def test_exact_bounded_request_rejects_artwork_dimensions_and_nonfinite(patch):
    population = query_population([row()], {}, BINDING)
    with pytest.raises(ValueError):
        figure.checked_request(request_for(population, **patch))


def test_current_domain_outside_data_empty_and_missing_figures_fail_explicitly():
    for rows in ([], [row(1, None, None)]):
        population = query_population(rows, {}, BINDING)
        with pytest.raises(ValueError, match="actual measured|no finite"):
            figure.generate_figure(population, request_for(population), "test")
    with pytest.raises(ValueError, match="within full canonical"):
        rendered([row(1, 1), row(2, 2)], domain={"mode": "current", "x": [0, 2], "y": [0, 1]})


def test_real_source_result_atomic_bundle_receipt_reopen_no_overwrite(tmp_path):
    project, request, source = real_project(tmp_path)
    original = source.read_bytes()
    destination = tmp_path / "Statistics.loci-figure"
    receipt = figure.export_statistics_figure(project, request, str(destination), "test")
    assert sorted(path.name for path in destination.iterdir()) == [
        "figure.png",
        "figure.svg",
        "manifest.json",
    ]
    assert receipt["width_px"] == 2008 and receipt["dpi"] == 600
    assert str(tmp_path) not in canonical_json(receipt)
    assert str(tmp_path) not in (destination / "manifest.json").read_text(encoding="utf-8")
    for name, metadata in receipt["artifacts"].items():
        assert hashlib.sha256((destination / name).read_bytes()).hexdigest() == metadata["sha256"]
    assert (
        figure.canonical_population(ResearchProject(project.root), request)["query_sha256"]
        == request["query_sha256"]
    )
    before = {path.name: path.read_bytes() for path in destination.iterdir()}
    with pytest.raises(FileExistsError):
        figure.export_statistics_figure(project, request, str(destination), "test")
    assert {path.name: path.read_bytes() for path in destination.iterdir()} == before
    assert source.read_bytes() == original
    assert not list(tmp_path.glob(".loci-statistics-figure-*"))


@pytest.mark.parametrize(
    "key", ["source_sha256", "source_id", "revision_hash", "query_sha256", "membership_sha256"]
)
def test_wrong_or_stale_bindings_fail_before_writing(tmp_path, key):
    project, request, _ = real_project(tmp_path)
    request[key] = "9" * len(request[key])
    with pytest.raises(ValueError):
        figure.export_statistics_figure(project, request, str(tmp_path / "bad.loci-figure"), "test")
    assert not (tmp_path / "bad.loci-figure").exists()
    assert not list(tmp_path.glob(".loci-statistics-figure-*"))


def test_source_mutation_at_publication_fails_closed_and_cleans_staging(tmp_path, monkeypatch):
    project, request, source = real_project(tmp_path)
    original = figure._verify_files
    mutated = False

    def mutate(stage_files, expected):
        nonlocal mutated
        original(stage_files, expected)
        if not mutated:
            mutated = True
            source.write_bytes(b"source changed during figure generation")

    monkeypatch.setattr(figure, "_verify_files", mutate)
    with pytest.raises(ValueError, match="source changed|Registered source changed"):
        figure.export_statistics_figure(project, request, str(tmp_path / "bad.loci-figure"), "test")
    assert not (tmp_path / "bad.loci-figure").exists()
    assert not list(tmp_path.glob(".loci-statistics-figure-*"))


def test_result_integrity_mutation_at_publication_fails_closed(tmp_path, monkeypatch):
    project, request, _ = real_project(tmp_path)
    original = figure._verify_files
    mutated = False

    def mutate(stage_files, expected):
        nonlocal mutated
        original(stage_files, expected)
        if not mutated:
            mutated = True
            with project.connection() as connection:
                connection.execute(
                    "UPDATE results SET record=? WHERE id=?",
                    (
                        canonical_json(
                            {"id": request["result_id"], "revision_hash": request["revision_hash"]}
                        ),
                        request["result_id"],
                    ),
                )

    monkeypatch.setattr(figure, "_verify_files", mutate)
    with pytest.raises(ValueError, match="integrity"):
        figure.export_statistics_figure(project, request, str(tmp_path / "bad.loci-figure"), "test")
    assert not (tmp_path / "bad.loci-figure").exists()
    assert not list(tmp_path.glob(".loci-statistics-figure-*"))


def test_dispatch_is_dedicated_and_absent_from_public_operation_catalog(tmp_path):
    from loci_engine.research_operations import OPERATION_CATALOG
    from loci_engine.research_rpc import dispatch_research

    project, request, _ = real_project(tmp_path)
    assert "statistics_figure_export" not in OPERATION_CATALOG
    receipt = dispatch_research(
        "research_statistics_figure_export",
        {
            "project": str(project.root),
            "request": request,
            "destination": str(tmp_path / "dispatch.loci-figure"),
            "application_version": "test",
        },
    )
    assert receipt["basename"] == "dispatch.loci-figure"
    with pytest.raises(ValueError):
        dispatch_research(
            "research_statistics_figure_export",
            {
                "project": str(project.root),
                "request": request,
                "destination": str(tmp_path / "missing.loci-figure"),
            },
        )


def test_single_point_current_histogram_domain_uses_canonical_half_open_bin():
    _, _, _, manifest = rendered(
        [row(i + 1, i) for i in range(5)],
        query={"bins": 2},
        domain={"mode": "current", "x": [2, 2], "y": [0, 3]},
    )
    assert manifest["visible_primitives"] == [
        {"bin_index": 1, "canonical_count": 3, "clipped_x": [2, 2]}
    ]


@pytest.mark.skipif(os.name == "nt", reason="POSIX parent-directory fsync durability")
def test_fsync_failure_after_rename_reports_error_and_preserves_all_published_artifacts(
    tmp_path,
    monkeypatch,
):
    project, request, _ = real_project(tmp_path)
    destination = tmp_path / "durability.loci-figure"
    original_rename = figure._rename_noreplace
    original_fsync = os.fsync
    renamed = False

    def rename(*args, **kwargs):
        nonlocal renamed
        original_rename(*args, **kwargs)
        renamed = True

    def refused(descriptor):
        if renamed:
            raise OSError(errno.EIO, "durability flush failed")
        return original_fsync(descriptor)

    monkeypatch.setattr(figure, "_rename_noreplace", rename)
    monkeypatch.setattr(os, "fsync", refused)
    with pytest.raises(RuntimeError, match="was published.*durability"):
        figure.export_statistics_figure(project, request, str(destination), "test")
    assert sorted(path.name for path in destination.iterdir()) == [
        "figure.png",
        "figure.svg",
        "manifest.json",
    ]
    assert not list(tmp_path.glob(".loci-statistics-figure-*"))


def test_actual_project_figure_records_selection_dimension_roi_and_source_calibration(tmp_path):
    import json

    project, request, _ = real_project(tmp_path)
    destination = tmp_path / "scope.loci-figure"
    figure.export_statistics_figure(project, request, str(destination), "test")
    manifest = json.loads((destination / "manifest.json").read_text(encoding="utf-8"))
    scope = manifest["scientific_scope"]
    assert scope["selection"] == {
        "t": 1,
        "c": 0,
        "z": 2,
        "x": 0,
        "y": 0,
        "width": 7,
        "height": 5,
        "level": 0,
    }
    assert scope["selection_status"] == "recorded"
    assert scope["spatial_dimension"] == 2
    assert scope["index_axes"] == "YX" and scope["result_shape"] == [5, 7]
    assert scope["measure_kind"] == "area" and scope["measurement_geometry"]["unit"] == "um"
    assert scope["source"]["axes"] == "TCZYX"
    assert scope["source"]["dimensions"] == {"t": 2, "c": 1, "z": 3, "y": 5, "x": 7, "s": 1}
    assert scope["source"]["physical_calibration"] == {
        "axes": "ZYX",
        "spacing": [3.0, 2.0, 0.5],
        "unit": "µm",
    }
    assert scope["source"]["selected_level"]["index"] == 0
    assert str(tmp_path) not in canonical_json(scope)


@pytest.mark.skipif(os.name == "nt", reason="POSIX dir_fd capability guard")
def test_unsupported_staging_capability_fails_before_query_generation_or_writing(
    tmp_path,
    monkeypatch,
):
    project, request, _ = real_project(tmp_path)
    monkeypatch.setattr(figure.os, "supports_dir_fd", set())

    def forbidden(*args, **kwargs):
        raise AssertionError("Unsupported platform must fail before source/query/generation")

    monkeypatch.setattr(figure, "canonical_population", forbidden)
    monkeypatch.setattr(figure, "generate_figure", forbidden)
    with pytest.raises(ValueError, match="directory-descriptor staging"):
        figure.export_statistics_figure(
            project, request, str(tmp_path / "unsupported.loci-figure"), "test"
        )
    assert not (tmp_path / "unsupported.loci-figure").exists()
    assert not list(tmp_path.glob(".loci-statistics-figure-*"))


@pytest.mark.parametrize(
    "unit,display",
    [
        ("um^2", "µm²"),
        ("um^3", "µm³"),
        ("pixel^2", "pixel²"),
        ("pixel^3", "pixel³"),
        ("um", "µm"),
        ("source-intensity*pixel", "source-intensity*pixel"),
    ],
)
def test_known_unit_display_only_preserves_actual_metric_and_channel_labels(unit, display):
    metric = {"label": "actual um^2 <channel>", "unit": unit}
    assert figure._label(metric) == f"actual um^2 <channel> ({display})"
    assert metric["unit"] == unit


def test_histogram_count_ticks_are_integers_and_manifest_units_stay_canonical():
    _, _, files, manifest = rendered([row(i + 1, i) for i in range(13)], query={"bins": 2})
    assert manifest["metrics"]["x"]["unit"] == "um^2"
    assert manifest["figure"]["axis_labels"]["x"] == "Area (µm²)"
    texts = ET.fromstring(files["figure.svg"]).findall(".//{*}text")
    y_ticks = [element.text for element in texts if element.attrib.get("text-anchor") == "end"]
    assert y_ticks and all(float(label).is_integer() for label in y_ticks)


def test_source_scope_metadata_change_at_publication_fails_closed(tmp_path, monkeypatch):
    import json

    project, request, _ = real_project(tmp_path)
    original = figure._verify_files
    mutated = False

    def mutate(stage_files, expected):
        nonlocal mutated
        original(stage_files, expected)
        if not mutated:
            mutated = True
            with project.connection() as connection:
                record = json.loads(
                    connection.execute(
                        "SELECT record FROM sources WHERE id=?",
                        (request["source_id"],),
                    ).fetchone()[0]
                )
                record["metadata"]["physical_calibration"]["spacing"][1] = 4.0
                connection.execute(
                    "UPDATE sources SET record=? WHERE id=?",
                    (canonical_json(record), request["source_id"]),
                )

    monkeypatch.setattr(figure, "_verify_files", mutate)
    # The source-verification guard now catches the invalid saved spacing before
    # the figure's broader scope-comparison guard; publication must still stop.
    with pytest.raises(ValueError, match="Saved specimen calibration cannot be verified"):
        figure.export_statistics_figure(
            project, request, str(tmp_path / "stale-scope.loci-figure"), "test"
        )
    assert not (tmp_path / "stale-scope.loci-figure").exists()
    assert not list(tmp_path.glob(".loci-statistics-figure-*"))


def test_legacy_missing_selection_and_geometry_remain_explicitly_unknown(tmp_path):
    project, request, _ = real_project(tmp_path)
    result = project.result(request["result_id"])
    legacy = project.save_result(
        source_id=request["source_id"],
        kind="segmentation",
        arrays={
            "image": project.load_array(result["arrays"]["image"]),
            "labels": project.load_array(result["arrays"]["labels"]),
        },
        provenance={"measurements": result["provenance"]["measurements"]},
    )
    population = population_query(
        project, {"result_id": legacy["id"], "revision_hash": legacy["revision_hash"]}
    )
    scope = figure._scientific_scope(project, request_for(population))
    assert scope["selection"] is None and scope["selection_status"] == "not-recorded"
    assert scope["measurement_geometry"] is None
    assert scope["index_axes"] == "YX" and scope["spatial_dimension"] == 2


def test_destination_rejects_symlink_or_junction_parent_and_inside_study(tmp_path):
    project, request, _ = real_project(tmp_path)
    real_parent = tmp_path / "real_parent"
    real_parent.mkdir()
    link = tmp_path / "parent_alias"
    if os.name == "nt":
        subprocess.run(["cmd", "/d", "/c", "mklink", "/J", str(link), str(real_parent)], check=True)
    else:
        link.symlink_to(real_parent, target_is_directory=True)
    try:
        for bad in (link / "alias.loci-figure", project.root / "inside.loci-figure"):
            with pytest.raises(ValueError):
                figure.export_statistics_figure(project, request, str(bad), "test")
        assert not list(real_parent.iterdir())
        assert not list(tmp_path.glob(".loci-statistics-figure-*"))
    finally:
        if os.name == "nt":
            link.rmdir()
        else:
            link.unlink()


def test_concurrent_destination_race_preserves_existing_and_cleans_stage(tmp_path, monkeypatch):
    project, request, _ = real_project(tmp_path)
    destination = tmp_path / "race.loci-figure"
    original = figure._verify_files
    created = False

    def race(stage_files, expected):
        nonlocal created
        original(stage_files, expected)
        if not created:
            created = True
            destination.mkdir()
            (destination / "keep.txt").write_text("existing", encoding="utf-8")

    monkeypatch.setattr(figure, "_verify_files", race)
    with pytest.raises(FileExistsError):
        figure.export_statistics_figure(project, request, str(destination), "test")
    assert [p.name for p in destination.iterdir()] == ["keep.txt"]
    assert (destination / "keep.txt").read_text(encoding="utf-8") == "existing"
    assert not list(tmp_path.glob(".loci-statistics-figure-*"))


@pytest.mark.skipif(os.name != "nt", reason="Windows NTFS path and junction rules")
def test_windows_ntfs_rejects_noncanonical_paths_and_reparse_destination(tmp_path):
    project, request, _ = real_project(tmp_path)
    for bad in (r"\\server\share\unc.loci-figure", str(tmp_path / "CON.loci-figure")):
        with pytest.raises(ValueError):
            figure.export_statistics_figure(project, request, bad, "test")
    target_dir = tmp_path / "junction_target"
    target_dir.mkdir()
    (target_dir / "keep.txt").write_text("untouched", encoding="utf-8")
    junction_dest = tmp_path / "existing.loci-figure"
    subprocess.run(
        ["cmd", "/d", "/c", "mklink", "/J", str(junction_dest), str(target_dir)], check=True
    )
    try:
        with pytest.raises(FileExistsError):
            figure.export_statistics_figure(project, request, str(junction_dest), "test")
        assert (target_dir / "keep.txt").read_text(encoding="utf-8") == "untouched"
        assert not list(tmp_path.glob(".loci-statistics-figure-*"))
    finally:
        junction_dest.rmdir()


def request_v2_for(population, **patch):
    return {
        "schema_version": "loci.statistics-figure-request/v2",
        **{key: population[key] for key in figure.BINDINGS},
        "query": population["query"],
        "chart": "scatter",
        "axes": {"x": "log10", "y": "linear"},
        "domain": {"mode": "full"},
        "width_mm": 180,
        "height_mm": 110,
        "preset": "publication-monochrome",
        **patch,
    }


def rendered_v2(rows, **patch):
    query = {"y_metric": MEAN, **patch.pop("query", {})}
    population = query_population(rows, query, BINDING)
    request = request_v2_for(population, **patch)
    files, manifest = figure.generate_figure(population, request, "test-application")
    return population, request, files, manifest


def _plot_rect(svg_bytes: bytes) -> tuple[float, float, float, float]:
    root = ET.fromstring(svg_bytes)
    clip = root.find(".//{*}clipPath[@id='plot']/{*}rect")
    assert clip is not None
    left = float(clip.attrib["x"])
    top = float(clip.attrib["y"])
    width = float(clip.attrib["width"])
    height = float(clip.attrib["height"])
    return left, top, width, height


@pytest.mark.parametrize(
    "patch",
    [
        {"axes": {"x": "log10", "y": "linear"}},
        {"domain": {"mode": "view", "x": [0.0, 1.0], "y": [0.0, 1.0]}},
    ],
)
def test_v1_rejects_v2_axes_and_view_domain(patch):
    population = query_population([row(1, 1, 10), row(2, 10, 20)], {"y_metric": MEAN}, BINDING)
    with pytest.raises(ValueError):
        figure.checked_request(request_for(population, chart="scatter", **patch))


@pytest.mark.parametrize(
    "patch",
    [
        {"schema_version": "loci.statistics-figure-request/v3"},
        {"chart": "histogram"},
        {"chart": "violin"},
        {"data": []},
        {"axes": {"x": "linear", "y": "linear"}},
        {"axes": {"x": "log10"}},
        {"axes": {"x": "log10", "y": "linear", "z": "linear"}},
        {"axes": {"x": "log2", "y": "linear"}},
        {"axes": {"x": "log10", "y": None}},
        {"axes": {"x": "log10", "y": 1}},
        {"axes": ["log10", "linear"]},
        {"axes": None},
        {"domain": {"mode": "current", "x": [0, 1], "y": [0, 1]}},
        {"domain": {"mode": "zoom", "x": [0, 1], "y": [0, 1]}},
        {"domain": {"mode": "full", "x": [0, 1], "y": [0, 1]}},
        {"domain": {"mode": "view", "x": [0, 1]}},
        {"domain": {"mode": "view", "x": [0, 1], "y": [0, 1], "z": [0, 1]}},
        {"domain": {"mode": "view", "x": (0, 1), "y": [0, 1]}},
        {"domain": {"mode": "view", "x": [0], "y": [0, 1]}},
        {"domain": {"mode": "view", "x": [0, 0.5, 1], "y": [0, 1]}},
        {"domain": {"mode": "view", "x": [False, True], "y": [0, 1]}},
        {"domain": {"mode": "view", "x": ["0", "1"], "y": [0, 1]}},
        {"domain": {"mode": "view", "x": [math.nan, 1], "y": [0, 1]}},
        {"domain": {"mode": "view", "x": [0, math.inf], "y": [0, 1]}},
        {"domain": {"mode": "view", "x": [-1e-9, 1], "y": [0, 1]}},
        {"domain": {"mode": "view", "x": [0, 1 + 1e-9], "y": [0, 1]}},
        {"domain": {"mode": "view", "x": [0.5, 0.5], "y": [0, 1]}},
        {"domain": {"mode": "view", "x": [0.6, 0.4], "y": [0, 1]}},
        {"domain": {"mode": "view", "x": [0.5, 0.5 + 9.9999998e-8], "y": [0, 1]}},
        {"domain": {"mode": "view", "x": [0.0, 1e-8], "y": [0, 1]}},
    ],
)
def test_v2_request_rejects_malformed_shapes_axes_and_view_bounds(patch):
    population = query_population([row(1, 1, 10), row(2, 10, 20)], {"y_metric": MEAN}, BINDING)
    with pytest.raises(ValueError):
        figure.checked_request(request_v2_for(population, **patch))


def test_v2_request_requires_axes_and_accepts_js_min_view_span_rounding():
    population = query_population([row(1, 1, 10), row(2, 10, 20)], {"y_metric": MEAN}, BINDING)
    missing_axes = request_v2_for(population)
    missing_axes.pop("axes")
    with pytest.raises(ValueError):
        figure.checked_request(missing_axes)
    # JS boundedView at the upper edge produces [1 - 1e-7, 1], whose span is ~9.999999995e-8.
    edge_request = request_v2_for(
        population,
        domain={"mode": "view", "x": [1.0 - 1e-7, 1.0], "y": [0.0, 9.9999999e-8]},
    )
    assert figure.checked_request(edge_request) is edge_request
    # v1 output stays untouched without v2 fields.
    _, _, _, v1_manifest = rendered(
        [row(1, 1, 10), row(2, 10, 20)], query={"y_metric": MEAN}, chart="scatter"
    )
    assert v1_manifest["schema_version"] == "loci.statistics-figure/v1"
    for absent in ("axes", "log_omitted_count", "view_excluded_count", "log_minimum_from_points"):
        assert absent not in v1_manifest
    assert "display" not in v1_manifest["domains"]


def test_v2_mixed_and_dual_log_axes_omit_nonpositive_once_and_preserve_raw_state():
    # Signed intensity channels allow negative, zero, and positive values on both axes;
    # measure (Area, um^2) also tests physical unit preservation inside log10(...) labels.
    ch_y = "Channel B"
    mean_y = intensity_metric_id(ch_y, "mean")

    def signed_row(label, area, x_val, y_val):
        item = row(label, area, x_val)
        item["intensity"][ch_y] = {"mean": y_val}
        return item

    rows = [
        signed_row(1, 0, -5, -10),
        signed_row(2, 0, 0, 50),
        signed_row(3, 0.5, 0.5, 0),
        signed_row(4, 1, 1, 10),
        signed_row(5, 10, 10, 100),
        signed_row(6, 100, 100, 1000),
        signed_row(7, 50, 50, None),
    ]
    # Mixed: X log10 (Area, um^2), Y linear (Channel B, negative values preserved).
    pop_area, _, _, manifest_area = rendered_v2(
        rows, query={"x_metric": "measure", "y_metric": mean_y}, axes={"x": "log10", "y": "linear"}
    )
    assert manifest_area["schema_version"] == "loci.statistics-figure/v2"
    assert manifest_area["axes"] == {"x": "log10", "y": "linear"}
    assert manifest_area["log_omitted_count"] == 2
    assert manifest_area["view_excluded_count"] == 0
    assert manifest_area["log_minimum_from_points"] == ["x"]
    assert manifest_area["visible_primitives"] == [3, 4, 5, 6]
    assert manifest_area["domains"]["raw"] == {"x": [0, 100], "y": [-10, 1000]}
    assert manifest_area["domains"]["display"] == {"x": [math.log10(0.5), 2.0], "y": [-10, 1000]}
    assert manifest_area["domains"]["effective"] == manifest_area["domains"]["display"]
    assert manifest_area["domains"]["requested"] == {"mode": "full"}
    assert manifest_area["scatter"] == pop_area["scatter"]
    assert manifest_area["summaries"] == pop_area["summaries"]
    assert manifest_area["accounting"]["scatter_missing_count"] == 1
    assert manifest_area["figure"]["axis_labels"] == {
        "x": "log10(Area (µm²))",
        "y": f"{ch_y} mean (source units)",
    }
    assert manifest_area["metrics"]["x"]["unit"] == "um^2"
    assert manifest_area["metrics"]["y"]["unit"] == "source-intensity"

    # Mixed: X linear (signed intensity), Y log10 (Channel B).
    _, _, _, manifest_y = rendered_v2(
        rows, query={"x_metric": MEAN, "y_metric": mean_y}, axes={"x": "linear", "y": "log10"}
    )
    assert manifest_y["axes"] == {"x": "linear", "y": "log10"}
    assert manifest_y["log_omitted_count"] == 2
    assert manifest_y["view_excluded_count"] == 0
    assert manifest_y["log_minimum_from_points"] == ["y"]
    assert manifest_y["visible_primitives"] == [2, 4, 5, 6]
    assert manifest_y["domains"]["display"] == {"x": [-5, 100], "y": [1.0, 3.0]}
    assert manifest_y["figure"]["axis_labels"] == {
        "x": f"{CHANNEL} mean (source units)",
        "y": f"log10({ch_y} mean (source units))",
    }

    # Dual log10: pair (1, -5, -10) has both coordinates negative and is omitted once;
    # pair (3, 0.5, 0) is omitted for y<=0 so it must NOT set the x lower fallback.
    _, _, _, manifest_xy = rendered_v2(
        rows, query={"x_metric": MEAN, "y_metric": mean_y}, axes={"x": "log10", "y": "log10"}
    )
    assert manifest_xy["log_omitted_count"] == 3
    assert manifest_xy["view_excluded_count"] == 0
    assert manifest_xy["log_minimum_from_points"] == ["x", "y"]
    assert manifest_xy["visible_primitives"] == [4, 5, 6]
    assert manifest_xy["domains"]["raw"] == {"x": [-5, 100], "y": [-10, 1000]}
    assert manifest_xy["domains"]["display"] == {"x": [0.0, 2.0], "y": [1.0, 3.0]}
    assert manifest_xy["figure"]["axis_labels"] == {
        "x": f"log10({CHANNEL} mean (source units))",
        "y": f"log10({ch_y} mean (source units))",
    }


def test_v2_sampled_scatter_bounds_use_full_summary_and_surviving_fallback():
    # Case 1: all positive raw values; unsampled min and max outliers control full log display.
    pos_rows = [
        row(1, 10, 10),
        row(2, 0.1, 0.01),
        row(3, 10000, 1000),
        row(4, 100, 100),
    ]
    pop_pos, _, _, man_pos = rendered_v2(
        pos_rows,
        query={"y_metric": MEAN, "plot_limit": 2},
        axes={"x": "log10", "y": "log10"},
    )
    assert pop_pos["scatter"]["sampled"] is True
    assert [p["label"] for p in pop_pos["scatter"]["points"]] == [1, 4]
    assert man_pos["log_minimum_from_points"] == []
    assert man_pos["log_omitted_count"] == 0
    assert man_pos["domains"]["raw"] == {"x": [0.1, 10000], "y": [0.01, 1000]}
    assert man_pos["domains"]["display"] == {
        "x": [pytest.approx(-1.0), pytest.approx(4.0)],
        "y": [pytest.approx(-2.0), pytest.approx(3.0)],
    }

    # Case 2: unsampled nonpositive minimum triggers surviving sample lower bound;
    # upper bound still comes from the full filtered summary including the unsampled max outlier.
    neg_rows = [
        row(1, 10, 10),
        row(2, 0, -50),
        row(3, 10000, 1000),
        row(4, 100, 100),
    ]
    pop_neg, _, _, man_neg = rendered_v2(
        neg_rows,
        query={"y_metric": MEAN, "plot_limit": 2},
        axes={"x": "log10", "y": "log10"},
    )
    assert [p["label"] for p in pop_neg["scatter"]["points"]] == [1, 4]
    assert man_neg["log_minimum_from_points"] == ["x", "y"]
    assert man_neg["log_omitted_count"] == 0
    assert man_neg["domains"]["raw"] == {"x": [0, 10000], "y": [-50, 1000]}
    assert man_neg["domains"]["display"] == {
        "x": [pytest.approx(1.0), pytest.approx(4.0)],
        "y": [pytest.approx(1.0), pytest.approx(3.0)],
    }
    assert man_neg["visible_primitives"] == [1, 4]


def test_v2_zoom_view_bounds_endpoint_tolerance_clamping_and_empty_view():
    rows = [
        row(1, 1, 0),
        row(2, 10, 10),
        row(3, 100, 20),
        row(4, 1000, 30),
    ]
    # Zoom onto log10(x) in [1, 2] (fractions [1/3, 2/3]) and linear y in [7.5, 22.5].
    _, _, files, manifest = rendered_v2(
        rows,
        axes={"x": "log10", "y": "linear"},
        domain={"mode": "view", "x": [1 / 3, 2 / 3], "y": [0.25, 0.75]},
    )
    assert manifest["domains"]["display"] == {"x": [0.0, 3.0], "y": [0, 30]}
    assert manifest["domains"]["effective"]["x"] == pytest.approx([1.0, 2.0])
    assert manifest["domains"]["effective"]["y"] == pytest.approx([7.5, 22.5])
    assert manifest["visible_primitives"] == [2, 3]
    assert manifest["view_excluded_count"] == 2
    assert manifest["log_omitted_count"] == 0

    # Endpoint tolerance [-1e-9, 1+1e-9]: include tiny endpoint roundoff and clamp to plot edge,
    # exclude points beyond 1e-9.
    tol_rows = [
        row(1, 1, 0),
        row(2, 10 ** (1.0 - 2e-9), 15),  # displayedFraction = -2e-9 -> excluded
        row(3, 10 ** (1.0 - 5e-10), 15),  # displayedFraction = -5e-10 -> clamp left
        row(4, 10 ** (2.0 + 5e-10), 15),  # displayedFraction = 1+5e-10 -> clamp right
        row(5, 10 ** (2.0 + 2e-9), 15),  # displayedFraction = 1+2e-9 -> excluded
        row(6, 1000, 30),
    ]
    _, _, tol_files, tol_manifest = rendered_v2(
        tol_rows,
        axes={"x": "log10", "y": "linear"},
        domain={"mode": "view", "x": [1 / 3, 2 / 3], "y": [0.0, 1.0]},
    )
    assert tol_manifest["visible_primitives"] == [3, 4]
    assert tol_manifest["view_excluded_count"] == 4
    left, _, plot_width, _ = _plot_rect(tol_files["figure.svg"])
    circles = ET.fromstring(tol_files["figure.svg"]).findall(".//{*}circle")
    assert [float(c.attrib["cx"]) for c in circles] == [left, left + plot_width]

    # Empty zoomed sub-region still succeeds when eligible points exist.
    _, _, empty_files, empty_manifest = rendered_v2(
        rows,
        axes={"x": "log10", "y": "linear"},
        domain={"mode": "view", "x": [0.05, 0.25], "y": [0.05, 0.25]},
    )
    assert empty_manifest["visible_primitives"] == []
    assert empty_manifest["view_excluded_count"] == 4
    assert len(ET.fromstring(empty_files["figure.svg"]).findall(".//{*}circle")) == 0


def test_v2_constant_subnormal_zero_extreme_and_fail_closed_precision_cases():
    # No log-eligible points fails closed (all nonpositive, or every pair fails one log axis).
    with pytest.raises(ValueError, match="no positive scatter pairs"):
        rendered_v2([row(1, 5, 0), row(2, 10, -3)], axes={"x": "linear", "y": "log10"})
    with pytest.raises(ValueError, match="no positive scatter pairs"):
        rendered_v2([row(1, 0, 5), row(2, 5, 0)], axes={"x": "log10", "y": "log10"})

    # Constant positive log axis maps to center; view [0, 1] allowed, non-full view fails closed.
    const_rows = [row(1, 10, 1), row(2, 10, 10), row(3, 10, 100)]
    _, _, const_files, const_man = rendered_v2(const_rows, axes={"x": "log10", "y": "linear"})
    left, _, plot_width, _ = _plot_rect(const_files["figure.svg"])
    circles = ET.fromstring(const_files["figure.svg"]).findall(".//{*}circle")
    assert all(float(c.attrib["cx"]) == pytest.approx(left + plot_width / 2) for c in circles)
    assert const_man["domains"]["display"]["x"] == [1.0, 1.0]
    rendered_v2(
        const_rows,
        axes={"x": "log10", "y": "linear"},
        domain={"mode": "view", "x": [0, 1], "y": [0.2, 0.8]},
    )
    with pytest.raises(ValueError, match="constant"):
        rendered_v2(
            const_rows,
            axes={"x": "log10", "y": "linear"},
            domain={"mode": "view", "x": [0.1, 0.9], "y": [0, 1]},
        )

    # Constant zero linear axis is valid when the other axis is log10; non-full view on it fails.
    zero_y_rows = [row(1, 1, 0), row(2, 10, 0), row(3, 100, 0)]
    _, _, zero_files, _ = rendered_v2(zero_y_rows, axes={"x": "log10", "y": "linear"})
    _, top, _, plot_height = _plot_rect(zero_files["figure.svg"])
    zero_circles = ET.fromstring(zero_files["figure.svg"]).findall(".//{*}circle")
    assert all(float(c.attrib["cy"]) == pytest.approx(top + plot_height / 2) for c in zero_circles)
    with pytest.raises(ValueError, match="constant"):
        rendered_v2(
            zero_y_rows,
            axes={"x": "log10", "y": "linear"},
            domain={"mode": "view", "x": [0, 1], "y": [0.2, 0.8]},
        )

    # Fallback producing a constant transformed axis centers in full mode and rejects zoom.
    fallback_const = [row(1, 0, 1), row(2, 10, 2)]
    _, _, fb_files, fb_man = rendered_v2(fallback_const, axes={"x": "log10", "y": "linear"})
    assert fb_man["log_minimum_from_points"] == ["x"]
    assert fb_man["domains"]["display"]["x"] == [1.0, 1.0]
    fb_left, _, fb_w, _ = _plot_rect(fb_files["figure.svg"])
    fb_circles = ET.fromstring(fb_files["figure.svg"]).findall(".//{*}circle")
    assert len(fb_circles) == 1
    assert float(fb_circles[0].attrib["cx"]) == pytest.approx(fb_left + fb_w / 2)
    with pytest.raises(ValueError, match="constant"):
        rendered_v2(
            fallback_const,
            axes={"x": "log10", "y": "linear"},
            domain={"mode": "view", "x": [0.1, 0.9], "y": [0, 1]},
        )

    # Subnormal constant, subnormal nonconstant, and extreme ranges remain finite.
    small = math.ulp(0.0)
    _, _, sub_const_files, _ = rendered_v2(
        [row(1, small, small), row(2, small, small)], axes={"x": "log10", "y": "log10"}
    )
    assert b"NaN" not in sub_const_files["figure.svg"]
    assert b"Infinity" not in sub_const_files["figure.svg"]

    _, _, sub_span_files, sub_span_man = rendered_v2(
        [row(1, small, -sys.float_info.max), row(2, sys.float_info.max, sys.float_info.max)],
        axes={"x": "log10", "y": "linear"},
        domain={"mode": "view", "x": [0.1, 0.9], "y": [0.25, 0.75]},
    )
    assert b"NaN" not in sub_span_files["figure.svg"]
    assert b"Infinity" not in sub_span_files["figure.svg"]
    assert sub_span_man["domains"]["effective"]["y"] == [
        -sys.float_info.max * 0.75 + sys.float_info.max * 0.25,
        -sys.float_info.max * 0.25 + sys.float_info.max * 0.75,
    ]

    # Collapsed precision of a nonconstant log domain fails closed (both direct and fallback).
    collapsed = math.nextafter(10.0, math.inf)
    assert collapsed > 10.0 and math.log10(10.0) == math.log10(collapsed)
    with pytest.raises(ValueError, match="collapsed"):
        rendered_v2([row(1, 10.0, 1), row(2, collapsed, 2)], axes={"x": "log10", "y": "linear"})
    with pytest.raises(ValueError, match="collapsed"):
        rendered_v2(
            [row(1, 0.0, 1), row(2, 10.0, 2), row(3, collapsed, 3)],
            axes={"x": "log10", "y": "linear"},
        )

    # View bounds rounding together fails closed on both linear subnormal and 1-ULP log10 domains.
    with pytest.raises(ValueError, match="collapses"):
        rendered_v2(
            [row(1, 1.0, small), row(2, 10.0, 2 * small)],
            axes={"x": "log10", "y": "linear"},
            domain={"mode": "view", "x": [0.0, 1.0], "y": [0.0, 0.25]},
        )
    one_ulp_log = 10.000000000000004
    assert math.log10(10.0) < math.log10(one_ulp_log)
    with pytest.raises(ValueError, match="collapses"):
        rendered_v2(
            [row(1, 10.0, 1.0), row(2, one_ulp_log, 2.0)],
            axes={"x": "log10", "y": "linear"},
            domain={"mode": "view", "x": [0.0, 0.25], "y": [0.0, 1.0]},
        )


@pytest.mark.parametrize("axis", ["x", "y"])
def test_v2_distinct_tick_labels_follow_representable_point_positions(axis):
    # Interpolating between adjacent doubles repeats the upper log value at 3/4.
    low, high = 10.0, 10.000000000000004
    assert math.nextafter(math.log10(low), math.inf) == math.log10(high)
    _, _, files, manifest = rendered_v2(
        [row(1, low, low), row(2, high, high)], axes={"x": "log10", "y": "log10"}
    )
    svg = files["figure.svg"]
    root = ET.fromstring(svg)
    left, top, width, height = _plot_rect(svg)
    is_x = axis == "x"
    expected = [left, left + width] if is_x else [top + height, top]
    ticks = [
        float(line.attrib[f"{axis}1"])
        for line in root.findall(".//{*}line")
        if (
            float(line.attrib["y2"]) == top + height + 20
            if is_x
            else float(line.attrib["x1"]) == left - 20
        )
    ]
    assert ticks == pytest.approx(expected)
    assert [float(dot.attrib["c" + axis]) for dot in root.findall(".//{*}circle")] == pytest.approx(
        ticks
    )
    assert manifest["visible_primitives"] == [1, 2]


def test_v2_svg_and_png_geometry_match_independent_log10_coordinates():
    rows = [
        row(1, 0, 50),  # omitted on log x
        row(2, 1, 1),
        row(3, 10, 100),
        row(4, 100, 10),
        row(5, 1000, 1000),
    ]
    _, _, files, manifest = rendered_v2(rows, axes={"x": "log10", "y": "log10"})
    left, top, plot_width, plot_height = _plot_rect(files["figure.svg"])
    bottom = top + plot_height
    root = ET.fromstring(files["figure.svg"])
    circles = root.findall(".//{*}circle")
    assert len(circles) == 4

    # Independently compute expected log10 geometry for [1, 1000] -> [0, 3] on both axes.
    expected_points = [
        (0.0 / 3.0, 0.0 / 3.0),  # (1, 1)
        (1.0 / 3.0, 2.0 / 3.0),  # (10, 100)
        (2.0 / 3.0, 1.0 / 3.0),  # (100, 10)
        (3.0 / 3.0, 3.0 / 3.0),  # (1000, 1000)
    ]
    expected_coords = [
        (left + fx * plot_width, bottom - fy * plot_height) for fx, fy in expected_points
    ]
    for circle, (exp_x, exp_y) in zip(circles, expected_coords, strict=True):
        assert float(circle.attrib["cx"]) == pytest.approx(exp_x, abs=1e-9)
        assert float(circle.attrib["cy"]) == pytest.approx(exp_y, abs=1e-9)

    with Image.open(io.BytesIO(files["figure.png"])) as png:
        rgb = png.convert("RGB")
        # Interior points (10, 100) and (100, 10) must be painted #303030 at exact log positions.
        for exp_x, exp_y in expected_coords[1:3]:
            assert rgb.getpixel((round(exp_x), round(exp_y))) == (48, 48, 48)
        # Where (10, 100) would have landed linearly (fx=0.01, fy=0.1), the PNG must stay white.
        linear_x = round(left + (10 / 1000) * plot_width)
        linear_y = round(bottom - (100 / 1000) * plot_height)
        assert rgb.getpixel((linear_x, linear_y)) == (255, 255, 255)

    # Now verify zoomed view SVG and PNG coordinates independently.
    view_x, view_y = [0.2, 0.8], [0.2, 0.8]
    _, _, zoomed_files, zoomed_manifest = rendered_v2(
        rows,
        axes={"x": "log10", "y": "log10"},
        domain={"mode": "view", "x": view_x, "y": view_y},
    )
    assert zoomed_manifest["visible_primitives"] == [3, 4]
    assert zoomed_manifest["log_omitted_count"] == 1
    assert zoomed_manifest["view_excluded_count"] == 2
    z_left, z_top, z_w, z_h = _plot_rect(zoomed_files["figure.svg"])
    z_bottom = z_top + z_h
    z_circles = ET.fromstring(zoomed_files["figure.svg"]).findall(".//{*}circle")
    assert len(z_circles) == 2
    zoomed_expected = [
        (
            z_left + ((1.0 / 3.0 - view_x[0]) / (view_x[1] - view_x[0])) * z_w,
            z_bottom - ((2.0 / 3.0 - view_y[0]) / (view_y[1] - view_y[0])) * z_h,
        ),
        (
            z_left + ((2.0 / 3.0 - view_x[0]) / (view_x[1] - view_x[0])) * z_w,
            z_bottom - ((1.0 / 3.0 - view_y[0]) / (view_y[1] - view_y[0])) * z_h,
        ),
    ]
    for circle, (exp_x, exp_y) in zip(z_circles, zoomed_expected, strict=True):
        assert float(circle.attrib["cx"]) == pytest.approx(exp_x, abs=1e-9)
        assert float(circle.attrib["cy"]) == pytest.approx(exp_y, abs=1e-9)
    with Image.open(io.BytesIO(zoomed_files["figure.png"])) as png:
        rgb = png.convert("RGB")
        for exp_x, exp_y in zoomed_expected:
            assert rgb.getpixel((round(exp_x), round(exp_y))) == (48, 48, 48)
        # Center of plot has no points (marks are at ~0.222, ~0.778) and must remain white.
        assert rgb.getpixel((round(z_left + z_w / 2), round(z_top + z_h / 2))) == (255, 255, 255)


def test_v2_real_project_export_receipt_dispatch_and_reverification(tmp_path, monkeypatch):
    import json

    from loci_engine.research_rpc import dispatch_research

    project, v1_request, source = real_project(tmp_path)
    population = figure.canonical_population(project, v1_request)
    request = request_v2_for(
        population,
        axes={"x": "log10", "y": "linear"},
        domain={"mode": "view", "x": [0.1, 0.9], "y": [0.0, 1.0]},
    )
    destination = tmp_path / "LogScatter.loci-figure"
    receipt = figure.export_statistics_figure(project, request, str(destination), "test")

    expected_receipt_keys = {
        "schema_version",
        "basename",
        "width_mm",
        "height_mm",
        "width_px",
        "height_px",
        "dpi",
        "artifacts",
        "axes",
        "domain",
        *figure.BINDINGS,
    }
    assert set(receipt) == expected_receipt_keys
    assert receipt["schema_version"] == "loci.statistics-figure-receipt/v2"
    assert receipt["basename"] == "LogScatter.loci-figure"
    assert receipt["axes"] == request["axes"]
    assert receipt["domain"] == request["domain"]
    assert str(tmp_path) not in canonical_json(receipt)

    manifest_bytes = (destination / "manifest.json").read_bytes()
    assert str(tmp_path) not in manifest_bytes.decode("utf-8")
    manifest = json.loads(manifest_bytes)
    assert manifest["schema_version"] == "loci.statistics-figure/v2"
    assert manifest["axes"] == request["axes"]
    assert manifest["domains"]["requested"] == request["domain"]
    assert "display" in manifest["domains"]
    assert manifest["scientific_scope"]["selection_status"] == "recorded"
    for name, metadata in receipt["artifacts"].items():
        assert hashlib.sha256((destination / name).read_bytes()).hexdigest() == metadata["sha256"]

    # RPC dispatch supports v2 seamlessly.
    dispatched = dispatch_research(
        "research_statistics_figure_export",
        {
            "project": str(project.root),
            "request": request,
            "destination": str(tmp_path / "DispatchedLog.loci-figure"),
            "application_version": "test",
        },
    )
    assert dispatched["schema_version"] == "loci.statistics-figure-receipt/v2"
    assert dispatched["axes"] == request["axes"]
    assert dispatched["domain"] == request["domain"]

    # Stale binding fails closed before writing.
    stale = {**request, "membership_sha256": "9" * 64}
    with pytest.raises(ValueError, match="changed"):
        figure.export_statistics_figure(project, stale, str(tmp_path / "Stale.loci-figure"), "test")
    assert not (tmp_path / "Stale.loci-figure").exists()
    assert not list(tmp_path.glob(".loci-statistics-figure-*"))

    # Source mutation at publication fails closed on v2 and cleans staging.
    original = figure._verify_files
    mutated = False

    def mutate(stage_files, expected):
        nonlocal mutated
        original(stage_files, expected)
        if not mutated:
            mutated = True
            source.write_bytes(b"mutated during v2 figure publication")

    monkeypatch.setattr(figure, "_verify_files", mutate)
    with pytest.raises(ValueError, match="source changed|Registered source changed"):
        figure.export_statistics_figure(
            project, request, str(tmp_path / "Mutated.loci-figure"), "test"
        )
    assert not (tmp_path / "Mutated.loci-figure").exists()
    assert not list(tmp_path.glob(".loci-statistics-figure-*"))
