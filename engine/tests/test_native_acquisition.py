"""One file, distinct fields. No study, full-file digest or conversion to browse."""

import base64
import hashlib
import json
import os
import struct
from pathlib import Path

import numpy as np
import pytest

from loci_engine.native_acquisition import browse, preview
from loci_engine.native_image import (
    NativeImageError,
    NativeImageSession,
    NativeReadBudgetError,
    NativeSelection,
    NativeSourceChangedError,
)
from loci_engine.research_interchange import (
    export_project,
    import_project,
    relink_interchanged_source,
)
from loci_engine.research_project import ResearchProject
from loci_engine.research_rpc import dispatch_research
from loci_engine.workbench import Workbench


def acquisition(path, *, bits=16, edit=None, height=9, width=131):
    # T, M, Z, C, Y, X. The two separate tiles are interleaved in time.
    pixels = np.arange(16 * height * width).reshape(2, 2, 2, 2, height, width)
    pixels = (pixels % 59 + np.arange(2)[None, :, None, None, None, None] * 160).astype(
        f"<u{bits // 8}"
    )
    raw = pixels.tobytes()
    channels = "".join(
        f'<ChannelDescription DataType="0" ChannelTag="0" BitInc="0" '
        f'Resolution="{bits}" BytesInc="{i * pixels.strides[3]}"/>'
        for i in range(2)
    )
    dims = "".join(
        f'<DimensionDescription DimID="{axis}" NumberOfElements="{pixels.shape[k]}" '
        f'BitInc="0" BytesInc="{pixels.strides[k]}" Unit="{unit}" Length="{length}"/>'
        for k, axis, unit, length in (
            (5, 1, "m", "65e-6"),
            (4, 2, "m", "2e-6"),
            (2, 3, "m", "3e-6"),
            (1, 10, "", "0"),
            (0, 4, "s", "0.75"),
        )
    )
    xml = (
        '<LMSDataContainerHeader Version="2"><Element Name="/unsafe/title"><Data><Image>'
        f"<ImageDescription><Channels>{channels}</Channels><Dimensions>{dims}</Dimensions>"
        "</ImageDescription><Tile/><Tile/></Image></Data>"
        f'<Memory MemoryBlockID="MemBlock_8" Size="{len(raw)}"/></Element></LMSDataContainerHeader>'
    )
    if edit:
        assert edit[0] in xml
        xml = xml.replace(*edit)

    def block(name, data):
        return (
            struct.pack("<IIBQBI", 112, 14 + 2 * len(name), 42, len(data), 42, len(name))
            + name.encode("utf-16-le")
            + data
        )

    path.write_bytes(
        struct.pack("<IIBI", 112, 5 + len(xml) * 2, 42, len(xml))
        + xml.encode("utf-16-le")
        + block("MemBlock_7", bytes(len(raw)))
        + block("MemBlock_8", raw)
    )
    return pixels


@pytest.mark.parametrize("bits", [8, 16])
def test_native_detail_is_unstrided_and_bound_to_the_requested_corner(tmp_path, bits):
    file = tmp_path / "raw.lif"
    pixels = acquisition(file, bits=bits, width=671, height=193)
    params = dict(
        source=str(file),
        identity=browse(str(file))["identity"],
        series=1,
        c=1,
        z=0,
        t=1,
        thumbnail=False,
    )
    operation = "research_acquisition_preview"
    assert dispatch_research(operation, params)["step"] == 2
    detail = {"x": 511, "y": 33}
    crop = dispatch_research(operation, dict(params, detail=detail))
    assert crop["detail"] == detail
    assert (crop["height"], crop["width"], crop["step"]) == (160, 160, 1)
    assert base64.b64decode(crop["samples"]) == pixels[1, 1, 0, 1, 33:, 511:].tobytes()
    for bad in (
        None,
        [],
        {"x": False, "y": 0},
        {"x": 512, "y": 0},
        {"x": 0, "y": -1},
        dict(detail, width=1),
    ):
        with pytest.raises(ValueError):
            dispatch_research(operation, dict(params, detail=bad))
    with pytest.raises(NativeImageError):
        dispatch_research(operation, dict(params, thumbnail=True, detail=detail))


@pytest.mark.parametrize("bits", [8, 16])
def test_grid_and_cropped_region_use_the_actual_selected_field(tmp_path, bits):
    file = tmp_path / "raw.LIF"
    pixels = acquisition(file, bits=bits)
    meta = dispatch_research("research_acquisition", {"source": str(file)})
    assert "/unsafe" not in json.dumps(meta) and str(tmp_path) not in json.dumps(meta)
    assert [s["tile"] for s in meta["series"]] == [0, 1]
    assert meta["series"][1]["spacing_um"] == pytest.approx([0.5, 0.25, 3])
    grid = dispatch_research(
        "research_acquisition_preview",
        dict(source=str(file), identity=meta["identity"], series=1, c=1, z=1, t=1, thumbnail=True),
    )
    assert (grid["width"], grid["height"], grid["step"]) == (66, 5, 2)
    assert base64.b64decode(grid["samples"]) == pixels[1, 1, 1, 1, ::2, ::2].tobytes()
    with NativeImageSession(file, series=1) as session:
        m = session.metadata
        assert m.sha256 == hashlib.sha256(file.read_bytes()).hexdigest()
        assert m.timing.uniform_interval == 0.75
        assert m.physical_calibration.spacing == pytest.approx((3, 0.25, 0.5))
        result = session.read_region(NativeSelection(31, 2, 99, 6, c=0, z=1, t=1, series=1))
        np.testing.assert_array_equal(result.pixels, pixels[1, 1, 1, 0, 2:8, 31:130])
        assert not result.pixels.flags.writeable
        with pytest.raises(NativeReadBudgetError):
            session.read_region(NativeSelection(0, 0, 131, 9, series=1, budget_bytes=10))
        with pytest.raises(NativeImageError):
            session.read_region(NativeSelection(0, 0, 2, 2, series=0))


@pytest.mark.parametrize(
    "edit",
    [
        ('DimID="10"', 'DimID="5"'),
        ('DimID="4"', 'DimID="3"'),
        ("<Tile/><Tile/>", "<Tile/>"),
        ('BitInc="0"', 'BitInc="1"'),
        ('BytesInc="2"', 'BytesInc="1"'),
        ('Resolution="16"', 'Resolution="12"'),
        (
            "<Tile/>",
            '<LambdaEmission ValidLambdaDetectionDefinition="1" '
            'LambdaDetectionStepCount="2"/><Tile/>',
        ),
        ('MemoryBlockID="MemBlock_8"', 'MemoryBlockID="MemBlock_1"'),
    ],
)
def test_rejects_overlapping_missing_or_ambiguous_axes(tmp_path, edit):
    file = tmp_path / "unusable.lif"
    acquisition(file, edit=edit)
    with pytest.raises(NativeImageError):
        browse(str(file))


def test_unverified_preview_never_registers_changed_data(tmp_path):
    file = tmp_path / "field.lif"
    acquisition(file, edit=('Unit="m"', 'Unit="unknown"'))
    initial = browse(str(file))
    assert initial["series"][0]["spacing_um"] == [None, None, None]
    for invalid in (True, -1, 2, 0.0):
        with pytest.raises(NativeImageError):
            preview(str(file), initial["identity"], invalid, 0, 0, 0, True)
    project = ResearchProject.create(tmp_path / "test.loci-study", "Fields")
    acquisition(file, bits=8)
    with pytest.raises(NativeSourceChangedError):
        preview(str(file), initial["identity"], 0, 1, 0, 1, True)
    request = dict(project=str(project.root), kind="files", paths=[str(file)])
    with pytest.raises(ValueError, match="choose a series"):
        dispatch_research("research_import", request)
    with pytest.raises(NativeSourceChangedError):
        dispatch_research(
            "research_import",
            dict(**request, acquisition=dict(series=0, identity=initial["identity"])),
        )
    assert not dispatch_research("research_navigation_snapshot", {"project": str(project.root)})[
        "sources"
    ]


def test_two_same_shape_fields_remain_distinct_through_cache_and_reopen(tmp_path):
    file = tmp_path / "field.lif"
    acquisition(file, bits=8)
    token = browse(str(file))["identity"]
    root = tmp_path / "test.loci-study"
    ResearchProject.create(root, "Fields")

    def add(series):
        return dispatch_research(
            "research_import",
            dict(
                project=str(root),
                paths=[str(file)],
                kind="files",
                include_import_receipt=True,
                acquisition=dict(series=series, identity=token),
            ),
        )["imported_sources"][0]

    a, b = add(0), add(1)
    assert a["id"] != b["id"] and a["sha256"] == b["sha256"]
    assert add(0) == a

    def reopen(source):
        wb = Workbench(ResearchProject(root))
        try:
            channels = wb.execute(
                "viewer_defaults", dict(source_id=source["id"], t=1, z=1, auto=False)
            )["channels"]
            return wb.execute(
                "viewer_tile",
                dict(
                    source_id=source["id"],
                    overview=True,
                    t=1,
                    z=1,
                    c=0,
                    channels=channels,
                    max_edge=64,
                ),
            )
        finally:
            wb.close()

    first, second = reopen(a), reopen(b)
    assert first["image"] != second["image"]
    assert first["image"] == reopen(a)["image"]
    assert len(list((root / "viewer-overviews").glob("*.png"))) == 2


def test_planar_overview_reads_bounded_strips_and_matches_native_grid(tmp_path):
    from loci_engine.viewer_image import _sample_scalar_plane

    file = tmp_path / "strip.lif"
    pixels = acquisition(file, bits=8, width=981, height=281)
    reads = []
    with NativeImageSession(file, series=1) as session:

        def read(selection):
            reads.append(selection)
            assert selection.width == 981
            assert selection.width * selection.height <= 512**2
            return session.read_region(selection)

        sample = _sample_scalar_plane(
            session,
            session.metadata,
            channel=1,
            t=1,
            z=0,
            z_stop=2,
            projection="mean",
            output_width=113,
            output_height=39,
            cancellation_check=None,
            read_region=read,
        )
    assert len(reads) == 4
    expected = pixels[1, 1, :, 1].mean(axis=0)
    y = np.rint(np.linspace(0, 280, 39)).astype(int)
    x = np.rint(np.linspace(0, 980, 113)).astype(int)
    np.testing.assert_array_equal(sample, expected[np.ix_(y, x)])


def test_quantitative_crop_follows_the_field_across_portable_study_relink(tmp_path):
    file = tmp_path / "multi.lif"
    pixels = acquisition(file)
    token = browse(str(file))["identity"]
    project = ResearchProject.create(tmp_path / "live.loci-study", "Survey")
    sources = [
        dispatch_research(
            "research_import",
            {
                "project": str(project.root),
                "paths": [str(file)],
                "kind": "files",
                "include_import_receipt": True,
                "acquisition": {"series": i, "identity": token},
            },
        )["imported_sources"][0]
        for i in (0, 1)
    ]
    selection = dict(x=31, y=2, width=12, height=5, c=1, z=1, t=1, level=0)

    def measure(study, index):
        wb = Workbench(study)
        try:
            return wb.execute(
                "run_recipe",
                {
                    "source_id": sources[index]["id"],
                    "selection": selection,
                    "recipe": {
                        "segmentation": {"method": "components", "threshold": 100},
                        "measurement_channels": [0, 1],
                    },
                },
            )
        finally:
            wb.close()

    original = measure(project, 1)
    (row,) = original["measurements"]
    assert row["measure"] == pytest.approx(60 * 0.25 * 0.5)
    assert [v["mean"] for v in row["intensity"].values()] == pytest.approx(
        pixels[1, 1, 1, :, 2:7, 31:43].mean(axis=(1, 2))
    )
    archive = tmp_path / "survey.loci-study.zip"
    receipt = export_project(project, archive)
    restored = import_project(
        archive, tmp_path / "other.loci-study", expected_archive_sha256=receipt["archive_sha256"]
    )
    for source in reversed(sources):
        relink_interchanged_source(restored, source["id"], file)
    assert measure(restored, 0)["measurements"] == []
    assert measure(restored, 1)["measurements"] == original["measurements"]


@pytest.mark.parametrize(
    ("name", "file_digest", "nseries", "planes", "expected"),
    [
        (
            "sample.lif",
            "a4bc49b2fb9f1adf3a66872d01e1450db1d898fc7f4d2386aefa28836c2ec419",
            7,
            296,
            "969ac1a21ef02f52de1bec0ba973bd4848aa2c62e14d3fc560910dcd2c09b59c",
        ),
        (
            "ztacktimeposition16bit.czi",
            "7298e245460885f13ee83340a72438b3b0aa435df9bc29a6ad1294790b184db7",
            3,
            12,
            "9ffac699170d85c1415b02d06b483c2b53189a1b038835160501dc5d8adbef22",
        ),
        (
            "S=2_T=3_Z=5_CH=1.czi",
            "702b78570b6401ec12503db90830411eccbb4553d80c1843eda143ee36601d0a",
            2,
            30,
            "13d7c0e0815098e2279fa877db896f9751bf3dff157cb1940f840c96f87777d0",
        ),
        (
            "S=3_CH=2.czi",
            "56da48c3dacdb9ae36dc5d3d4507862559dd4c75f127f8cb2c77cce723109cb2",
            3,
            6,
            "2fcfef1224f682cc9f29244f2f39ecb034b95d407afab2adab9c80c2c85e5ff9",
        ),
        (
            "T=3_Z=5_CH=2.czi",
            "fa940d1a7816be6628f0b508c39258a69b83f29f98b950692f819fbe7cee5427",
            1,
            30,
            "5123e3b912f14cdf32e9c7aca1ccdacd9eb76bb6bf62d628472e2a1b2a376563",
        ),
    ],
)
def test_public_planes_against_bioformats(name, file_digest, nseries, planes, expected):
    """BF 8.5.0 ImageReader.openBytes, hash each original plane then digest in S,T,Z,C order."""
    root = os.getenv("LOCI_QA_CZI_DIR" if name.endswith(".czi") else "LOCI_VENDOR_FIXTURE_DIR")
    if not root or not (Path(root) / name).is_file():
        pytest.skip(f"Public acquisition fixture {name} is unavailable")
    file = Path(root) / name
    fields = browse(str(file))["series"]
    assert len(fields) == nseries
    count = 0
    combined = hashlib.sha256()
    for index, s in enumerate(fields):
        with NativeImageSession(file, series=index, expected_sha256=file_digest) as session:
            for t in range(s["frames"]):
                for z in range(s["depth"]):
                    for c in range(s["channels"]):
                        region = session.read_region(
                            NativeSelection(0, 0, s["width"], s["height"], t, c, z, series=index)
                        )
                        combined.update(hashlib.sha256(region.pixels.tobytes()).digest())
                        count += 1
    assert count == planes and combined.hexdigest() == expected
