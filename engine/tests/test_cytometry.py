"""Construct FCS bytes independently of the reader. No patient data or downloads."""

from __future__ import annotations

import csv
import hashlib
import io
import json
import struct
from copy import deepcopy

import numpy as np
import pytest

from loci_engine.cytometry import analyze_fcs, population_csv, validate_request

SPILL = "2,FL2-A,FL1-A,1,0.03,0.1,1"
NAMES = ("FL1-A", "FL2-A")
EVENTS = [
    (0, 0),
    (1, 0),
    (1, 1),
    (0, 1),
    (0.5, 0),
    (1, 0.5),
    (0.5, 1),
    (0, 0.5),
    (0.5, 0.5),
    (-1, 0.5),
    (2, 1),
    (0.5, 2),
]


def fcs(
    rows=EVENTS,
    names=NAMES,
    *,
    version="3.1",
    datatype="F",
    widths=None,
    big=False,
    extra=None,
    tail="",
):
    widths = widths or [64 if datatype == "D" else 32] * len(names)
    endian = ">" if big else "<"
    if datatype == "I":
        payload = b"".join(
            x.to_bytes(w // 8, "big" if big else "little")
            for row in rows
            for x, w in zip(row, widths, strict=True)
        )
    else:
        payload = b"".join(struct.pack(endian + datatype.lower() * len(names), *r) for r in rows)
    meta = dict(
        BEGINANALYSIS="0",
        ENDANALYSIS="0",
        BEGINSTEXT="0",
        ENDSTEXT="0",
        NEXTDATA="0",
        DATATYPE=datatype,
        BYTEORD="4,3,2,1" if big else "1,2,3,4",
        MODE="L",
        TOT=str(len(rows)),
        PAR=str(len(names)),
        BEGINDATA="4096",
        ENDDATA=str(4095 + len(payload)),
    )
    for i, (name, width) in enumerate(zip(names, widths, strict=True), 1):
        for suffix, value in {
            "N": name,
            "B": str(width),
            "E": "0,0",
            "R": str(min(2**width, 262144)),
        }.items():
            meta[f"P{i}{suffix}"] = value
    meta.update(extra or {})
    text = ("|" + "".join(f"${k}|{v}|" for k, v in meta.items()) + tail).encode()
    offsets = (58, 57 + len(text), 4096, 4095 + len(payload), 0, 0)
    header = (f"FCS{version}    " + "".join(f"{x:8}" for x in offsets)).encode()
    return (header + text).ljust(4096, b" ") + payload


def rectangle(axes, bounds, *, name="g1", parent="all"):
    return {"id": name, "parent": parent, "kind": "rectangle", "axes": axes, "bounds": bounds}


def polygon(axes, vertices, *, name="g1", parent="all"):
    return {"id": name, "parent": parent, "kind": "polygon", "axes": axes, "vertices": vertices}


def mask_sha(mask):
    return hashlib.sha256(bytes(map(int, mask))).hexdigest()


def collect(row):
    return {s["channel"]: (s["mean"], s["median"]) for s in row["statistics"]}


def test_sample_identity_privacy_export_and_replay(tmp_path):
    data = fcs(
        names=("FSC-A", "/private/path/secret.fcs"),
        extra={
            "P1S": "secret-marker",
            "FIL": "secret.fcs",
            "OP": "secret",
            "P2CALIBRATION": "1,secret",
            "P2V": "500",
            "CYT": "secret",
            "P1D": "Linear,0,1024",
            "COM": "=secret()",
        },
    )
    path = tmp_path.resolve() / "secret.fcs"
    path.write_bytes(data)
    info = analyze_fcs(path)
    assert info["sha256"] == hashlib.sha256(data).hexdigest()
    assert info["byte_length"] == len(data)
    assert info["event_count"] == 12
    assert info["version"] == "3.1"
    assert [c["name"] for c in info["channels"]] == ["FSC-A", "Parameter 2"]
    text = json.dumps(info, allow_nan=False)
    assert "secret" not in text and "private" not in text
    assert info == analyze_fcs(data, json.loads(text)["request"], expected_sha256=info["sha256"])
    assert path.read_bytes() == data
    with pytest.raises(ValueError, match="content changed"):
        analyze_fcs(data + b"\x00", expected_sha256=info["sha256"])
    with pytest.raises(ValueError, match="identity"):
        analyze_fcs(data, expected_sha256="")
    for invalid in [path.parent, path.parent / "secret-missing.fcs"]:
        with pytest.raises(ValueError, match="plain local") as exc:
            analyze_fcs(invalid)
        assert "secret" not in str(exc.value)
    exported = population_csv(info).decode()
    rows = list(csv.DictReader(io.StringIO(exported)))
    assert len(rows) == 2 and rows[0]["count"] == "12" and rows[0]["percent_parent"] == ""
    assert rows[0]["sample_sha256"] == info["sha256"] and "secret" not in exported
    info["populations"][0]["id"] = "=secret()"
    with pytest.raises(ValueError):
        population_csv(info)


def test_no_symlink_input(tmp_path):
    target = tmp_path.resolve() / "original.fcs"
    target.write_bytes(fcs())
    link = tmp_path.resolve() / "alias.fcs"
    try:
        link.symlink_to(target)
    except OSError:
        pytest.skip("Symlinks unavailable")
    with pytest.raises(ValueError, match="plain local"):
        analyze_fcs(link)


@pytest.mark.parametrize("reverse", [True, False])
def test_boundaries_nested_denominators_and_linked_views(reverse):
    data = fcs()
    request = analyze_fcs(data)["request"]
    axes = request["axes"]
    vertices = [[0, 0], [1, 0], [1, 1], [0, 1]]
    request.update(
        gates=[
            polygon(axes, vertices[::-1] if reverse else vertices),
            rectangle(axes, [[0, 1], [0, 1]], name="g2", parent="g1"),
            rectangle(axes[:1], [[-5, 0]], name="g3", parent="g2"),
            rectangle(axes[:1], [[-5, 3]], name="g4", parent="g3"),
            rectangle(axes[:1], [[-5, 0]], name="g5"),
        ],
        population="g2",
        bins=8,
    )
    result = analyze_fcs(data, request)
    root, outer, inner, empty, child, sibling = result["populations"]
    assert root["percent_total"] == 100 and root["percent_parent"] is None
    assert outer["count"] == 9 and outer["percent_parent"] == outer["percent_total"] == 75
    assert outer["membership_sha256"] == mask_sha([1] * 9 + [0] * 3)
    assert inner["membership_sha256"] == mask_sha(i in (0, 4, 7, 8) for i in range(12))
    assert inner["count"] == 4 and inner["percent_parent"] == pytest.approx(400 / 9)
    assert inner["percent_total"] == pytest.approx(400 / 12)
    assert inner["statistics"][0]["mean"] == inner["statistics"][0]["median"] == 0.25
    assert sibling["count"] == 1 and sibling["statistics"][0]["mean"] == -1
    assert empty["count"] == child["count"] == 0 and empty["percent_parent"] == 0
    assert child["percent_parent"] is None and child["percent_total"] == 0
    assert all(s["median"] is s["mean"] is None for s in empty["statistics"])
    plot = result["plot"]
    assert plot["count"] == sum(plot["counts"]) == 4 and len(plot["counts"]) == 64
    # A one-dimensional linked histogram uses the same gate tree and raw statistics.
    linked = analyze_fcs(
        data, {**request, "axes": [{**axes[1], "transform": "logicle"}], "bins": 128}
    )
    assert len(linked["plot"]["counts"]) == 128 and sum(linked["plot"]["counts"]) == 4
    assert result["populations"] == linked["populations"]
    assert analyze_fcs(data, {**request, "population": "g4"})["plot"]["counts"] == [0] * 64
    request["gates"][0]["vertices"][0][0] = -100
    assert result["request"]["gates"][0]["vertices"][0][0] == 0


def test_density_orientation_extremes_and_constant_channel():
    data = fcs([(0, 0), (0, 8), (8, 0), (8, 0), (8, 8), (1, 2)])
    request = analyze_fcs(data)["request"]
    plot = analyze_fcs(data, {**request, "bins": 8})["plot"]
    assert plot["ranges"] == [[0, 8], [0, 8]]
    assert {i: v for i, v in enumerate(plot["counts"]) if v} == {0: 1, 7: 2, 56: 1, 63: 1, 17: 1}
    constant = analyze_fcs(fcs([(100,)] * 3, ["Time"], extra={"TIMESTEP": "0.1"}))
    assert constant["plot"]["count"] == 3 and max(constant["plot"]["counts"]) == 3
    assert constant["channels"][0]["unit"] == "time ticks"
    assert constant["populations"][0]["statistics"][0]["mean"] == 100
    assert constant["timestep_seconds"] == 0.1


@pytest.mark.parametrize("big", [False, True])
@pytest.mark.parametrize("version", ["3.0", "3.1"])
def test_integer_decoding_mixed_words_and_required_high_bit_mask(big, version):
    raw = fcs(
        [(255, 0xF803, 0xA12345, 0xFEDCBA98)],
        ["FSC", "SSC", "FL1", "FL2"],
        version=version,
        datatype="I",
        widths=[8, 16, 24, 32],
        big=big,
        extra={"P2R": "1024", "P3R": "16777216", "P4R": "4294967296"},
    )
    info = analyze_fcs(raw)
    assert [s["mean"] for s in info["populations"][0]["statistics"]] == [
        255,
        3,
        0xA12345,
        0xFEDCBA98,
    ]
    with pytest.raises(ValueError, match="range"):
        analyze_fcs(fcs([(7,)], ["A"], datatype="I", widths=[8], extra={"P1R": "7"}))


@pytest.mark.parametrize("big", [True, False])
def test_double_precision_compensation_scale_and_transformed_gate(big):
    # FCS 3.1 example S. Multiply in detector order, then record at different gains.
    rows = np.array(
        [[-100.0, 1000.0], [0.0, 20.0], [100.0, 100.0], [1000.0, 0.0], [262144.0, 300.0]]
    )
    observed = (rows @ np.array([[1.0, 0.1], [0.03, 1.0]])) * [2, 4]
    events = np.column_stack((observed, np.arange(5) + 0.123456789))
    source = fcs(
        events,
        [*NAMES, "FSC-A"],
        big=big,
        datatype="D",
        extra={"SPILLOVER": SPILL, "P1G": "2", "P2G": "4", "P1CALIBRATION": "3,MESF"},
    )
    recorded = analyze_fcs(source)
    assert not any(c["compensated"] for c in recorded["channels"])
    assert recorded["populations"][0]["statistics"][0]["mean"] == pytest.approx(
        observed[:, 0].mean()
    )
    recipe = recorded["request"]
    x = [{**recipe["axes"][0], "transform": "logicle"}]
    recipe.update(
        compensation="embedded", axes=x, gates=[rectangle(x, [[0.2, 0.99]])], population="g1"
    )
    result = analyze_fcs(source, recipe)
    assert [c["compensated"] for c in result["channels"]] == [True, True, False]
    assert result["plot"]["ranges"][0][1] == pytest.approx(1, abs=1e-12)
    stats = result["populations"][0]["statistics"]
    assert [s["mean"] for s in stats] == pytest.approx(
        [rows[:, 0].mean(), rows[:, 1].mean(), 2.123456789], abs=1e-10
    )
    assert [s["median"] for s in stats] == pytest.approx([100.0, 100.0, 2.123456789], abs=1e-10)
    assert result["populations"][1]["membership_sha256"] == mask_sha([0, 0, 1, 1, 0])
    assert result["plot"]["count"] == 2
    assert result["populations"][1]["statistics"][0]["mean"] == pytest.approx(550.0)
    assert result["channels"][0]["range"][0] == pytest.approx(-100.0)


def test_antilog_before_compensation_and_no_implicit_transform():
    raw = fcs(
        [(50, 80)],
        datatype="I",
        extra={"P1R": "100", "P1E": "2,1", "P2G": "2", "SPILL": "2,FL1-A,FL2-A,1,0.1,0,1"},
    )
    info = analyze_fcs(raw)
    assert info["channels"][0]["unit"] == "log channel"
    assert [s["mean"] for s in info["populations"][0]["statistics"]] == [50, 80]
    comp = analyze_fcs(raw, {**info["request"], "compensation": "embedded"})
    assert [s["mean"] for s in comp["populations"][0]["statistics"]] == [10, 39]


def test_replay_by_detector_with_reordered_data_and_permuted_spillover():
    first = fcs(
        [(4, 3), (100, 600), (5, 13), (7, 1)],
        extra={"SPILLOVER": SPILL, "P1S": "secret", "P1G": "2"},
    )
    swapped = fcs(
        [(3, 4), (600, 100), (13, 5), (1, 7)],
        NAMES[::-1],
        extra={
            "SPILLOVER": "2,FL1-A,FL2-A,1,0.1,0.03,1",
            "P2S": "secret",
            "P2G": "2",
            "FIL": "secret.fcs",
        },
    )
    request = analyze_fcs(first)["request"]
    request.update(
        compensation="embedded", gates=[rectangle(request["axes"][:1], [[1, 3]])], population="g1"
    )
    a = analyze_fcs(first, request)
    b = analyze_fcs(swapped, request)
    assert a["sha256"] != b["sha256"]
    assert a["panel_sha256"] == b["panel_sha256"] and a["spillover"] == b["spillover"]
    assert a["plot"] == b["plot"] and a["plot"]["count"] == 2
    for x, y in zip(a["populations"], b["populations"], strict=True):
        assert collect(x) == collect(y)
        assert x["membership_sha256"] == y["membership_sha256"]
    assert "secret" not in json.dumps(b)


@pytest.mark.parametrize(
    "change",
    [
        {"P1R": "65536"},
        {"P2G": "1.01"},
        {"P2S": "different"},
        {"P2V": "577"},
        {"P1CALIBRATION": "1,MESF"},
        {"P1CALIBRATION": "3,different"},
        {"SPILLOVER": "2,FL2-A,FL1-A,1,0.04,0.1,1"},
        {"TIMESTEP": "0.2"},
        {"CYTSN": "different"},
    ],
)
def test_reject_cross_sample_calibration_or_acquisition_drift(change):
    extra = {"SPILLOVER": SPILL, "P1CALIBRATION": "3,MESF", "P2S": "original", "CYTSN": "same"}
    request = analyze_fcs(fcs(extra=extra))["request"]
    request.update(gates=[rectangle(request["axes"][:1], [[0, 1]])])
    with pytest.raises(ValueError, match="panel"):
        analyze_fcs(fcs(extra={**extra, **change}), request)


@pytest.mark.parametrize(
    "extra",
    [
        {"TOT": "0"},
        {"TOT": "999999999"},
        {"PAR": "0"},
        {"PAR": "999999999"},
        {"MODE": "C"},
        {"BYTEORD": "3,4,1,2"},
        {"P1B": "64"},
        {"P1E": "4,1"},
        {"P1E": "0,1"},
        {"P1R": "0"},
        {"P1G": "0"},
        {"P1G": "NaN"},
        {"P1R": "secret"},
        {"P1CALIBRATION": "inf,MESF"},
        {"NEXTDATA": "1100"},
        {"BEGINSTEXT": "10"},
        {"ENDANALYSIS": "50000"},
        {"ENDDATA": "100000000"},
        {"BEGINDATA": "4097"},
        {"P1N": "fl2-a"},
        {"P1N": "␊\nsecret"},
        {"SPILLOVER": "2,FL1-A,FL2-A,1,1,1,1"},
        {"SPILLOVER": "2,FL1-A,FL2-A,1,1,1.000000001,1"},
        {"SPILLOVER": "2,FL1-A,FL2-A,1,nan,0.1,1"},
        {"SPILLOVER": "2,FL1-A,FL1-A,1,0,0,1"},
        {"SPILLOVER": "2,FL1-A,secret,1,0,0,1"},
        {"SPILLOVER": "2,FL1-A,FL2-A,100,10,0,100"},
        {"SPILLOVER": SPILL, "SPILL": SPILL},
        {"SPILLOVER": SPILL, "COMP": "secret"},
    ],
)
def test_invalid_fcs_does_not_echo_untrusted_input(extra):
    with pytest.raises(ValueError) as exc:
        analyze_fcs(fcs(extra=extra))
    assert "secret" not in str(exc.value)


@pytest.mark.parametrize(
    "bad",
    [
        b"not FCS",
        fcs(version="2.0"),
        fcs()[:-1],
        fcs(tail="$tOt|12|"),
        fcs(tail="p1n|secret|"),
        fcs([(np.inf, 0)]),
        fcs([(0, -np.inf)]),
        fcs([(np.nan, 0)]),
        fcs([(1e31, 0)]),
        fcs(tail="$P1S|secret|$p1s|different|"),
    ],
)
def test_reject_bad_payloads(bad):
    with pytest.raises(ValueError):
        analyze_fcs(bad)


@pytest.mark.parametrize(
    "change",
    [
        {"bins": True},
        {"bins": 7},
        {"bins": 129},
        {"axes": []},
        {"population": "g3"},
        {"compensation": "auto"},
        {"gates": False},
        {"unsupported": None},
        {"panel_sha256": None},
        {"panel_sha256": "abc"},
    ],
)
def test_recipe_contract(change):
    r = analyze_fcs(fcs())["request"]
    with pytest.raises(ValueError):
        validate_request({**r, **change})


def test_reject_ambiguous_or_nonfinite_gate_geometry():
    r = analyze_fcs(fcs())["request"]
    axes = r["axes"]
    rect = rectangle(axes[:1], [[0, 1]])
    invalid = [
        {**rect, "parent": "g1"},
        {**rect, "axes": [{**axes[0], "transform": "auto"}]},
        rectangle(axes[:1], [[0, False]]),
        rectangle(axes[:1], [[1, 0]]),
        rectangle(axes[:1], [[0, np.nan]]),
        rectangle(axes[:1], [[0, np.inf]]),
        rectangle(axes[:1], [[0, 2**60]]),
        rectangle(axes, [[0, 1]]),
        rectangle([axes[0]] * 2, [[0, 2], [0, 1]]),
        polygon(axes, [[0, 0], [1, 1]]),
        polygon(axes, [[0, 0], [1, 1], [2, 2]]),
        polygon(axes, [[0, 0], [1, 0], [1, 1], [0, 0]]),
        polygon(axes, [[0, 0], [1, 1], [0, 1], [1, 0]]),
        polygon(axes, [[0, 0]] * 65),
    ]
    for gate in invalid:
        with pytest.raises(ValueError):
            validate_request({**r, "gates": [gate]})
    for gates in ([rect, rect], [{**rect, "id": f"g{i + 1}"} for i in range(17)]):
        with pytest.raises(ValueError):
            validate_request({**r, "gates": gates})
    with pytest.raises(ValueError, match="matrix"):
        analyze_fcs(fcs(), {**r, "compensation": "embedded"})
    with pytest.raises(ValueError, match="absent"):
        analyze_fcs(fcs(), {**r, "axes": [{**axes[0], "channel": "c" + "0" * 16}]})


def test_cancellation_input_drift_and_failed_reader(tmp_path, monkeypatch):
    import flowio

    from loci_engine import cytometry_reader as reader

    data = fcs()
    count = 0

    def cancel():
        nonlocal count
        count += 1
        return count == 7

    with pytest.raises(InterruptedError):
        analyze_fcs(data, check=cancel)
    assert count == 7

    def abort():
        raise RuntimeError("cancelled by caller")

    with pytest.raises(RuntimeError, match="cancelled by caller"):
        analyze_fcs(data, check=abort)
    path = tmp_path.resolve() / "original.fcs"
    path.write_bytes(data)
    monkeypatch.setattr(reader, "signature", lambda *_: None)
    with pytest.raises(ValueError, match="changed"):
        analyze_fcs(path)

    def bad_reader(*_, **__):
        raise ValueError("secret path and keyword")

    monkeypatch.setattr(flowio, "FlowData", bad_reader)
    with pytest.raises(ValueError) as exc:
        analyze_fcs(data)
    assert "secret" not in str(exc.value)
    monkeypatch.setattr(reader, "MAX_FILE_BYTES", len(data) - 1)
    with pytest.raises(ValueError, match="MiB"):
        analyze_fcs(data)


def test_cross_chunk_nested_statistics_and_density():
    data = fcs(EVENTS * 3000)
    r = analyze_fcs(data)["request"]
    r.update(
        population="g2",
        gates=[
            rectangle(r["axes"], [[0, 1], [0, 1]]),
            rectangle(r["axes"][1:], [[0, 0.5]], name="g2", parent="g1"),
        ],
    )
    before = deepcopy(r)
    result = analyze_fcs(data, r)
    assert r == before
    assert result["plot"]["count"] == 6000
    assert result["populations"][2]["membership_sha256"] == mask_sha(
        [1, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0] * 3000
    )
    assert result["populations"][2]["statistics"][0]["mean"] == 0.25
    assert result["populations"][2]["percent_parent"] == 50


def test_logicle_nonconvergence_sentinel_is_not_a_coordinate(monkeypatch):
    from flowutils import transforms

    r = analyze_fcs(fcs())["request"]
    r["axes"] = [{**r["axes"][0], "transform": "logicle"}]
    monkeypatch.setattr(transforms, "logicle", lambda values, *a, **kw: -np.ones_like(values))
    with pytest.raises(ValueError, match="converge"):
        analyze_fcs(fcs(), r)
    legitimate = transforms.logicle_inverse(np.array([-1.0]), None)[0]
    info = analyze_fcs(fcs([(legitimate, 0)], datatype="D"))
    assert (
        analyze_fcs(fcs([(legitimate, 0)], datatype="D"), {**info["request"], "axes": r["axes"]})[
            "plot"
        ]["count"]
        == 1
    )


def test_escaped_delimiter_and_reject_spill_alias():
    source = fcs(extra={"COM": "secret||keyword"})
    assert "secret" not in json.dumps(analyze_fcs(source))
    with pytest.raises(ValueError):
        analyze_fcs(fcs(tail=f"S$PILL|{SPILL}|"))


def test_form_feed_delimiter_sloped_edge_and_unbound_channel_metadata():
    raw = fcs([(14.8, 7.4), (38.48, 19.24), (124.32, 62.16), (124.32, 62.15)], version="3.0")
    raw = raw[:4096].replace(b"|", b"\f") + raw[4096:]
    view = analyze_fcs(raw)["request"]
    gate = polygon(view["axes"], [[0, 0], [200000, 100000], [200000, 200000], [100000, 200000]])
    row = analyze_fcs(raw, {**view, "gates": [gate]})["populations"][1]
    assert row["membership_sha256"] == mask_sha([1, 1, 1, 0])
    for bad_key in ("P0S", "P01G", "P3V"):
        with pytest.raises(ValueError):
            analyze_fcs(fcs(extra={bad_key: "1"}))
