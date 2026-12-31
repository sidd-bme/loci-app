"""Offline FCS oracle. See docs/design/CYTOMETRY.md for the five public inputs."""

from __future__ import annotations

import argparse
import hashlib
import io
import json
import statistics
import tarfile
import zipfile
from pathlib import Path

import flowio
import flowkit as fk
import numpy as np
from loci_engine.cytometry import analyze_fcs
from loci_engine.cytometry_gates import evaluate
from loci_engine.cytometry_reader import prepare_values, read_fcs

PUBLIC = {
    "gdata.tar.gz": (
        8507583,
        "d3bb9293055c255bbd5ce7930562196f05e18c65850050aee9c007982d2215b6",
    ),
    "isac.zip": (
        2228245,
        "f3ec0bd75cfecd5faf30ac2bc73104307464405cc09349b8db8da44fccdc7eae",
    ),
    "dpbs.fcs": (
        215446,
        "31e4f3df438d9514ce16545af24ddfd827440777d465634dfd0b7248dd306398",
    ),
    "sample006.fcs": (
        777472,
        "e4f516561794f5e2b769cf8a704caeef81e808325bbaff4e8ecda3f72944f23b",
    ),
    "sample007.fcs": (
        767008,
        "39a4523c4b6ba9e3bca9272745d32e98913873c2ae17033ee8ba15e06b717a8d",
    ),
}


def require(ok):
    if not ok:
        raise ValueError("FCS oracle mismatch")


def public(root, name):
    size, sha = PUBLIC[name]
    path = root / name
    require(path.is_file() and not path.is_symlink() and path.stat().st_size == size)
    data = path.read_bytes()
    require(hashlib.sha256(data).hexdigest() == sha)
    return data


def synthetic_spill():
    """Two arbitrary simulated clouds. The matrix is in reverse detector order."""
    rng = np.random.default_rng(20261227)
    scatter = rng.uniform(0, 1000, (4000, 1))
    signal = np.vstack(
        [
            rng.normal([-120, 8000], [80, 800], (2000, 2)),
            rng.normal([15000, 1400], [1000, 2300], (2000, 2)),
        ]
    )
    detected = signal @ np.array([[1.0, 0.1], [0.03, 1.0]])
    stream = io.BytesIO()
    flowio.create_fcs(
        stream,
        np.column_stack((scatter, detected)).ravel().tolist(),
        ["FSC-A", "FL1-A", "FL2-A"],
        metadata_dict={"spillover": "2,FL2-A,FL1-A,1,0.03,0.1,1"},
    )
    return stream.getvalue()


def verify(data, request, values, expected):
    result = analyze_fcs(data, request)
    info, actual = read_fcs(data, result["sha256"], lambda: None)
    prepare_values(info, actual, request["compensation"], lambda: None)
    masks, _ = evaluate(info, actual, request, lambda: None)
    if request["compensation"] == "recorded":
        np.testing.assert_array_equal(actual, values)
    else:
        np.testing.assert_allclose(actual, values, rtol=1e-12, atol=1e-10)
    require(len(result["populations"]) == len(expected))
    counts = []
    for population, reference in zip(result["populations"], expected, strict=True):
        np.testing.assert_array_equal(masks[population["id"]], reference)
        require(
            population["membership_sha256"]
            == hashlib.sha256(reference.tobytes()).hexdigest()
        )
        count = int(reference.sum())
        require(count == population["count"] and count > 0)
        require(population["percent_total"] == 100 * count / len(reference))
        if counts:
            require(population["percent_parent"] == 100 * count / counts[-1])
        counts.append(count)
        for stat, col in zip(
            population["statistics"], values[reference].T, strict=True
        ):
            np.testing.assert_allclose(
                [stat["mean"], stat["median"]],
                [statistics.fmean(col), statistics.median(col)],
                rtol=1e-12,
                atol=1e-10,
            )
    require(result["plot"]["count"] == sum(result["plot"]["counts"]) == counts[-1])
    return {
        "sha256": result["sha256"],
        "counts": counts,
        "membership_sha256": [p["membership_sha256"] for p in result["populations"]],
    }


def flowkit_reference(data, embedded):
    sample = fk.Sample(io.BytesIO(data), sample_id="test", preprocess=False)
    values = sample.get_events(source="raw").copy()
    # Separately check float payloads, then use closed form for the 2 x 2 system.
    start = int(data[26:34])
    raw = np.frombuffer(data, dtype="<f4", count=values.size, offset=start).reshape(
        values.shape
    )
    np.testing.assert_array_equal(values, raw)
    if embedded:
        x, y = values[:, 1:].T.copy()
        values[:, 1] = (x - 0.03 * y) / 0.997
        values[:, 2] = (y - 0.1 * x) / 0.997
        labels = ["FL1-A", "FL2-A"]
        top, bounds = 262144, [[-0.08, 0.73], [-0.1, 0.68]]
        triangle = [[-0.05, 0.50], [0.15, 0.65], [0.01, 0.70]]
    else:
        labels = ["FSC-A", "SSC-A"]
        top, bounds = 4194304, [[-0.1, 0.35], [0.185, 0.55]]
        triangle = [[-0.04, 0.17], [0.35, 0.19], [0.11, 0.39]]
    strategy = fk.GatingStrategy()
    strategy.add_transform("scale", fk.transforms.LogicleTransform(top, 0.5, 4.5, 0))
    comp = "FCS" if embedded else "uncompensated"
    dimensions = [
        fk.Dimension(label, comp, "scale", lo, hi)
        for label, (lo, hi) in zip(labels, bounds, strict=True)
    ]
    strategy.add_gate(fk.gates.RectangleGate("parent", dimensions), ("root",))
    strategy.add_gate(
        fk.gates.PolygonGate(
            "child", [fk.Dimension(label, comp, "scale") for label in labels], triangle
        ),
        ("root", "parent"),
    )
    gated = strategy.gate_sample(sample)
    info = analyze_fcs(data)
    ids = {c["name"]: c["id"] for c in info["channels"]}
    axes = [{"channel": ids[label], "transform": "logicle"} for label in labels]
    request = {
        **info["request"],
        "compensation": "embedded" if embedded else "recorded",
        "axes": axes,
        "population": "g2",
        "gates": [
            {
                "id": "g1",
                "parent": "all",
                "kind": "rectangle",
                "axes": axes,
                "bounds": bounds,
            },
            {
                "id": "g2",
                "parent": "g1",
                "kind": "polygon",
                "axes": axes,
                "vertices": triangle,
            },
        ],
    }
    return verify(
        data,
        request,
        values,
        [
            np.ones(len(values), dtype=bool),
            gated.get_gate_membership("parent"),
            gated.get_gate_membership("child"),
        ],
    )


def paired(root):
    request = None
    for name in ("sample006.fcs", "sample007.fcs"):
        data = public(root, name)
        # Fixed, SHA-bound 24-bit big endian fixtures. FlowIO 1.4 has no such decoder.
        values = np.array(
            [int.from_bytes(data[i : i + 3], "big") for i in range(4096, len(data), 3)]
        )
        values = values.reshape(-1, 8)
        require(np.all(values[:, 1:] < 1024) and np.all(values[:, 0] < 262144))
        fsc, ssc, x, y = values[:, 1:5].T
        parent = (480 <= fsc) & (fsc < 660) & (670 <= ssc) & (ssc < 780)
        # Algebraic half-planes include all three edges in integer arithmetic.
        child = parent & (y >= 150) & (12 * (y - 150) + 17 * abs(x - 300) <= 2040)
        if request is None:
            info = analyze_fcs(data)
            axes = [
                {"channel": c["id"], "transform": "linear"} for c in info["channels"]
            ]
            request = {
                **info["request"],
                "population": "g2",
                "axes": axes[3:5],
                "gates": [
                    {
                        "id": "g1",
                        "parent": "all",
                        "kind": "rectangle",
                        "axes": axes[1:3],
                        "bounds": [[480, 660], [670, 780]],
                    },
                    {
                        "id": "g2",
                        "parent": "g1",
                        "kind": "polygon",
                        "axes": axes[3:5],
                        "vertices": [[180, 150], [420, 150], [300, 320]],
                    },
                ],
            }
        yield verify(
            data, request, values, [np.ones(len(values), dtype=bool), parent, child]
        )


def isac(root):
    """Check all four unbounded polygons in gatingMLData 2.38.0 and quantify older differences."""
    prefix = "Gating-ML 2.0 Full 20130122/Compliance tests/set 2/"
    updated = "gatingMLData/inst/extdata/Gml2/"
    results = {}
    with (
        zipfile.ZipFile(io.BytesIO(public(root, "isac.zip"))) as archive,
        tarfile.open(
            fileobj=io.BytesIO(public(root, "gdata.tar.gz")), mode="r:gz"
        ) as later,
    ):
        data = archive.read(prefix + "data2.fcs")
        require(data == later.extractfile(updated + "FCSFiles/data2.fcs").read())
        sample = fk.Sample(io.BytesIO(data), sample_id="isac", preprocess=False)
        gates = fk.parse_gating_xml(io.BytesIO(archive.read(prefix + "gates2.xml")))
        independent = gates.gate_sample(sample)
        info = analyze_fcs(data)
        ids = {c["name"]: c["id"] for c in info["channels"]}
        for name in ("Poly1u", "Poly1c", "Poly1ul", "Poly1cl"):
            # gates2.xml specifies T=262144, W=0.5, M=4.5, A=0 for both Logicle gates.
            transform = "logicle" if name.endswith("l") else "linear"
            axes = [
                {"channel": ids[c], "transform": transform} for c in ("FITC-A", "PE-A")
            ]
            a, b = (0.97, 0.90) if name.endswith("l") else (200000, 100000)
            gate = {
                "id": "g1",
                "parent": "all",
                "kind": "polygon",
                "axes": axes,
                "vertices": [[0, 0], [a, b], [a, a], [b, a]],
            }
            recipe = {
                **info["request"],
                "axes": axes,
                "compensation": "embedded" if "c" in name else "recorded",
                "population": "g1",
                "gates": [gate],
            }
            # The archive spells the Poly1ul vector Poly1l, unlike Summary.csv.
            file_id = "Poly1l" if name == "Poly1ul" else name
            legacy = archive.read(prefix + "Results_" + file_id + ".txt").splitlines()
            path = updated + "ExpectedResults/set_2/Results_" + name + ".txt"
            lines = later.extractfile(path).read().splitlines()
            expected = bytes(map(int, lines))
            require(len(expected) == info["event_count"] and set(expected) == {0, 1})
            result = analyze_fcs(data, recipe)
            child = result["populations"][1]
            require(child["count"] == result["plot"]["count"] == sum(expected))
            require(child["membership_sha256"] == hashlib.sha256(expected).hexdigest())
            differences = sum(x != y for x, y in zip(legacy, lines, strict=True))
            require(differences == {"Poly1ul": 457, "Poly1cl": 473}.get(name, 0))
            mask = np.frombuffer(expected, dtype=bool)
            fk_mask = independent.get_gate_membership(name)
            missed = mask != fk_mask
            if name == "Poly1u":
                # Three exact edge events excluded by FlowUtils 1.2.2.
                x, y = sample.get_events(source="raw")[missed, 7:9].T
                require(len(x) == 3 and np.all(mask[missed]) and np.all(x == 2 * y))
            else:
                require(not missed.any())
            results[name] = {
                "count": child["count"],
                "membership_sha256": child["membership_sha256"],
                "different_from_2013": differences,
                "different_from_flowkit": int(missed.sum()),
            }
    return {"sha256": info["sha256"], "gates": results}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "root", type=Path, help="Folder with three FCS files and two reference archives"
    )
    root = parser.parse_args().root
    require(fk.__version__ == "1.3.2")
    print(
        json.dumps(
            {
                "flowkit": fk.__version__,
                "isac": isac(root),
                "dpbs": flowkit_reference(public(root, "dpbs.fcs"), False),
                "synthetic": flowkit_reference(synthetic_spill(), True),
                "paired": list(paired(root)),
            },
            allow_nan=False,
            indent=2,
        )
    )


if __name__ == "__main__":
    main()
