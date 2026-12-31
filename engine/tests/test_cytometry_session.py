"""Exercise the private FCS worker routes and single-sample terminal path."""

import csv
import hashlib
import json
import os
from copy import deepcopy
from pathlib import Path

import numpy as np
import pytest
from test_cytometry import EVENTS, fcs, rectangle

from loci_engine import cytometry_session
from loci_engine.cli import main
from loci_engine.worker import dispatch


def rpc(action, **params):
    return dispatch("research_cytometry_" + action, params)


def digest(data):
    return hashlib.sha256(data).hexdigest()


def bound(path, result):
    return {"path": str(path), "sha256": result["sha256"], "result_sha256": result["result_sha256"]}


def export(path, samples, request):
    return rpc(
        "export",
        destination=str(path),
        format=path.suffix[1:],
        request=request,
        samples=samples,
    )


@pytest.fixture
def pair(tmp_path):
    folder = tmp_path.resolve()
    paths = [folder / "private-a.fcs", folder / "private-b.fcs"]
    paths[0].write_bytes(fcs(extra={"OP": "secret"}))
    paths[1].write_bytes(fcs(EVENTS[:6]))
    opened = [rpc("inspect", path=str(p)) for p in paths]
    req = opened[0]["request"]
    req.update(gates=[rectangle(req["axes"], [[0, 1], [0, 1]])], population="g1")
    return paths, req


def measure(paths, req):
    return [rpc("analyze", path=str(p), sha256=digest(p.read_bytes()), request=req) for p in paths]


def test_batch_exports_fresh_results_once_and_replays_only_settings(pair):
    paths, req = pair
    measured = measure(paths, req)
    grants = list(map(bound, paths, measured))
    root = paths[0].parent
    saved = root / "gates.json"
    table = root / "measurements.csv"
    for file in (saved, table):
        receipt = export(file, grants, req)
        data = file.read_bytes()
        assert receipt == {
            "format": file.suffix[1:],
            "byte_length": len(data),
            "sha256": digest(data),
            "results": [r["result_sha256"] for r in measured],
        }
        assert b"private" not in data and b"secret" not in data and b".fcs" not in data
        with pytest.raises(ValueError, match="already exists"):
            export(file, grants, req)
        assert data == file.read_bytes()
    doc = json.loads(saved.read_bytes())
    assert doc["request"] == req
    assert [r["request"] for r in doc["samples"]] == [req, req]
    rows = list(csv.DictReader(table.read_text().splitlines()))
    assert len(rows) == 8
    assert [r["sample_sha256"] for r in rows] == [g["sha256"] for g in grants for _ in range(4)]
    assert [r["count"] for r in rows] == ["12", "12", "4", "4", "6", "6", "2", "2"]
    assert rows[0]["percent_parent"] == ""
    for path, result in zip(paths, measured, strict=True):
        assert (
            rpc("strategy", path=str(path), sha256=result["sha256"], strategy=str(saved)) == result
        )
    other = root / "other.fcs"
    other.write_bytes(fcs(EVENTS[:1]))
    grant = dict(path=str(other), sha256=digest(other.read_bytes()), strategy=str(saved))
    assert rpc("strategy", **grant)["plot"]["count"] == 1
    other.write_bytes(fcs(names=("SSC", "FL2-A")))
    with pytest.raises(ValueError, match="panel"):
        rpc("strategy", **{**grant, "sha256": digest(other.read_bytes())})


def test_no_stale_tampered_or_duplicate_json_even_with_edited_checksum(pair):
    paths, req = pair
    measured = measure(paths, req)
    file = paths[0].parent / "gates.json"
    export(file, list(map(bound, paths, measured)), req)
    good = json.loads(file.read_bytes())
    grant = dict(path=str(paths[0]), sha256=measured[0]["sha256"], strategy=str(file))
    for damaged in ('{"request":{}, "request":{}}', '{"gates":[NaN]}', "[]", "{}", "1e999"):
        file.write_text(damaged)
        with pytest.raises(ValueError, match="intact"):
            rpc("strategy", **grant)
    for field in ("request", "result", "extra"):
        doc = deepcopy(good)
        if field == "request":
            doc["request"]["bins"] = 32
        elif field == "result":
            doc["samples"][0]["populations"][1]["count"] += 1
        else:
            doc["path"] = str(paths[1])
        file.write_text(json.dumps(doc))
        with pytest.raises(ValueError, match="intact"):
            rpc("strategy", **grant)
        del doc["content_sha256"]
        doc["content_sha256"] = digest(
            json.dumps(doc, sort_keys=True, separators=(",", ":")).encode()
        )
        file.write_text(json.dumps(doc))
        with pytest.raises(ValueError, match="intact|no longer matches"):
            rpc("strategy", **grant)


def test_fail_closed_grants_and_interruption_before_atomic_publish(pair, monkeypatch):
    paths, req = pair
    grants = list(map(bound, paths, measure(paths, req)))
    file = paths[0].parent / "output.json"
    for bad in (
        [],
        grants * 17,
        grants[:1] * 2,
        [{**grants[0], "renderer": True}],
        [{**grants[0], "path": "local.fcs"}],
        [{**grants[0], "sha256": "a" * 64}],
        [grants[0], {**grants[1], "result_sha256": "a" * 64}],
    ):
        with pytest.raises(ValueError):
            export(file, bad, req)
        assert not file.exists()
    for bad in (dict(req, path=str(paths[0])), dict(req, bins=32), {}):
        with pytest.raises(ValueError):
            export(file, grants, bad)
    for folder in ("test.loci-study", "test.loci-project", "test.zarr"):
        root = file.parent / folder
        root.mkdir()
        with pytest.raises(ValueError):
            export(root / "bad.csv", grants, req)
    with pytest.raises(ValueError):
        rpc("analyze", path=str(paths[0]), request=req)
    with pytest.raises(ValueError):
        rpc("inspect", path=str(paths[0]), plugin="unsafe")
    with pytest.raises(ValueError):
        rpc("inspect", path="https://example.invalid/sample.fcs")
    with pytest.raises(ValueError):
        rpc("inspect", path=str(file.parent / "secret.py"))
    with pytest.raises(ValueError):
        rpc("save", path=str(file))
    original = cytometry_session.publish_bytes

    def changed(*args, **kwargs):
        paths[0].write_bytes(fcs(EVENTS[::-1]))
        return original(*args, **kwargs)

    monkeypatch.setattr(cytometry_session, "publish_bytes", changed)
    with pytest.raises(ValueError, match="changed"):
        export(file, grants, req)
    assert not file.exists() and not list(file.parent.glob(".loci-json-*"))
    with pytest.raises(ValueError, match="content changed"):
        export(file, grants, req)


def test_private_worker_fields_cannot_enter_an_export(pair, monkeypatch):
    paths, req = pair
    grants = list(map(bound, paths, measure(paths, req)))
    file = paths[0].parent / "unexpected.json"
    analyze = cytometry_session.analyze_fcs

    def unexpected(*args, **kwargs):
        result = analyze(*args, **kwargs)
        result["channels"][0]["source_locator"] = str(paths[0])
        return result

    monkeypatch.setattr(cytometry_session, "analyze_fcs", unexpected)
    with pytest.raises(ValueError, match="Invalid FCS operation"):
        export(file, grants, req)
    assert not file.exists()


@pytest.mark.skipif(os.name == "nt", reason="POSIX symbolic links")
def test_does_not_follow_links(pair):
    paths, req = pair
    grants = list(map(bound, paths, measure(paths, req)))
    parent = paths[0].parent
    linked = parent / "alias.fcs"
    linked.symlink_to(paths[0])
    with pytest.raises(ValueError):
        rpc("inspect", path=str(linked))
    link = parent / "link"
    link.symlink_to(parent, target_is_directory=True)
    with pytest.raises(ValueError):
        export(link / "result.csv", grants, req)
    assert not (parent / "result.csv").exists()
    saved = parent / "result.json"
    export(saved, grants, req)
    saved_link = parent / "alias.json"
    saved_link.symlink_to(saved)
    with pytest.raises(ValueError):
        rpc("strategy", path=str(paths[0]), sha256=grants[0]["sha256"], strategy=str(saved_link))


def test_cli_file_request_strategy_and_export(pair, capsys):
    paths, req = pair
    root = paths[0].parent
    request, output = root / "request.json", root / "output.json"
    request.write_text(json.dumps(req))
    command = ["cytometry", str(paths[0]), "--json"]
    assert main(command) == 0
    sha = json.loads(capsys.readouterr().out)["sha256"]
    assert (
        main(command + ["--sha256", sha, "--request", str(request), "--output", str(output)]) == 0
    )
    result = json.loads(capsys.readouterr().out)
    assert result.pop("export")["sha256"] == digest(output.read_bytes())
    assert main(command + ["--strategy", str(output)]) == 0
    assert json.loads(capsys.readouterr().out) == result
    assert result["plot"]["count"] == 4
    assert main(command + ["--sha256", "a" * 64]) == 1
    assert main(command + ["--sha256", sha, "--sha256", sha]) == 2
    assert main(command + ["--strategy", str(output), "--request", str(request)]) == 2
    request.write_text('{"gates": [], "plugin": "invalid"}')
    assert main(command + ["--request", str(request)]) == 1


def test_pinned_public_fcs(tmp_path):
    """Opt in with the four local files in docs/design/CYTOMETRY.md. Never fetch data."""
    location = os.environ.get("LOCI_QA_CYTOMETRY")
    if not location:
        pytest.skip("Set LOCI_QA_CYTOMETRY for public reference files")
    root = Path(location)
    cases = Path(__file__).resolve().parents[2] / "scripts" / "qa" / "cytometry_cases.json"
    case = json.loads(cases.read_text())
    opened = {}
    for name, sha in case["sha256"].items():
        file = root / name
        assert not file.is_symlink() and file.is_file() and digest(file.read_bytes()) == sha
        opened[name] = rpc("inspect", path=str(file))
        assert opened[name]["sha256"] == sha
    paths = [root / name for name in case["pair"]]
    measured = measure(paths, case["request"])
    for path, result in zip(paths, measured, strict=True):
        assert {c["bits"] for c in result["channels"]} == {24}
        # Independent integer half-planes and a half-open FL1 range on the fixed 24-bit files.
        data = path.read_bytes()
        words = [int.from_bytes(data[i : i + 3], "big") for i in range(4096, len(data), 3)]
        fsc, ssc, x, y = np.array(words).reshape(-1, 8)[:, 1:5].T
        first = (fsc >= 480) & (fsc < 660) & (ssc >= 670) & (ssc < 780)
        second = first & (y >= 150) & (12 * (y - 150) + 17 * abs(x - 300) <= 2040)
        third = second & (x >= 250) & (x < 350)
        expected = case["pair"][path.name]
        assert [p["count"] for p in result["populations"]] == expected["counts"]
        assert (
            [p["membership_sha256"] for p in result["populations"][1:]]
            == [digest(mask.tobytes()) for mask in (first, second, third)]
            == expected["membership"]
        )
        stat = result["populations"][-1]["statistics"][3]
        assert stat["mean"] == float(x[third].mean()) and stat["median"] == np.median(x[third])
        assert sum(result["plot"]["counts"]) == int(third.sum())
    grants = list(map(bound, paths, measured))
    saved = tmp_path.resolve() / "gates.json"
    export(saved, grants, case["request"])
    export(saved.with_suffix(".csv"), grants, case["request"])
    assert all(r["request"] == case["request"] for r in json.loads(saved.read_bytes())["samples"])
    for path, result in zip(paths, measured, strict=True):
        assert (
            rpc("strategy", path=str(path), sha256=result["sha256"], strategy=str(saved)) == result
        )
    assert opened["dpbs.fcs"]["event_count"] == 5944 and opened["data2.fcs"]["event_count"] == 10000
    for name in ("dpbs.fcs", "data2.fcs"):
        grant = dict(path=str(root / name), sha256=opened[name]["sha256"])
        with pytest.raises(ValueError, match="panel"):
            rpc("strategy", strategy=str(saved), **grant)
        ids = {c["name"]: c["id"] for c in opened[name]["channels"]}
        spill = name == "data2.fcs"
        labels = ("FITC-A", "PE-A") if spill else ("FSC-A", "SSC-A")
        axes = [{"channel": ids[label], "transform": "logicle"} for label in labels]
        if spill:
            gates = [
                dict(
                    id="g1",
                    parent="all",
                    kind="polygon",
                    axes=axes,
                    vertices=[[0, 0], [0.97, 0.90], [0.97, 0.97], [0.90, 0.97]],
                )
            ]
        else:
            gates = [rectangle(axes, [[-0.1, 0.35], [0.185, 0.55]])]
        req = dict(
            opened[name]["request"],
            axes=axes,
            population="g1",
            gates=gates,
            compensation="embedded" if spill else "recorded",
        )
        result = rpc("analyze", request=req, **grant)
        assert result["plot"]["count"] == (3147 if spill else 4018)
