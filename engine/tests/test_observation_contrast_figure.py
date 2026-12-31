"""Numerical and publication checks for the paired Cells figure."""

import hashlib
import json
import xml.etree.ElementTree as ET

import pytest
from test_experiment_intensity import study as study  # noqa: F401
from test_observation_contrast import paired as paired  # noqa: F401

from loci_engine.experiment_observations import execute
from loci_engine.observation_contrast import PREFIX, export_comparison
from loci_engine.observation_contrast_figure import render_svg


def test_svg_replays_saved_pairs_with_editable_text_and_exact_values(paired, tmp_path):
    project, base, design, _ = paired
    design["name"] = "A <script> & β"
    record = execute(project, PREFIX + "preview", base | {"design": design})
    binding = base | {"comparison_sha256": record["comparison_sha256"]}
    request = binding | {"format": "svg"}
    path = tmp_path / "comparison.svg"
    with pytest.raises(ValueError, match="existing"):
        export_comparison(project, request, str(path))
    execute(project, PREFIX + "save", binding | {"design": design})
    receipt = export_comparison(project, request, str(path))
    data = path.read_bytes()
    assert receipt == request | {"basename": path.name, "sha256": hashlib.sha256(data).hexdigest()}
    assert data == render_svg(record)
    assert design["pairing_basis"].encode() not in data
    assert b"source_id" not in data
    svg = ET.fromstring(data)
    assert {e.tag.split("}")[-1] for e in svg.iter()} == {
        "svg",
        "title",
        "desc",
        "metadata",
        "g",
        "text",
        "line",
        "rect",
        "circle",
        "path",
    }
    assert design["name"] in [node.text for node in svg.findall(".//{*}text")]
    metadata = json.loads(svg.findtext("{*}metadata"))
    assert {key: metadata[key] for key in binding} == binding
    assert metadata["unit"] == "source-intensity"
    assert metadata["complete_pairs"] == 2 and metadata["declared_pairs"] == 3
    assert metadata["mean_difference"] == 10
    assert [
        (
            p["reference_replicate"],
            p["comparison_replicate"],
            p["reference_mean"],
            p["comparison_mean"],
            p["difference"],
        )
        for p in metadata["pairs"]
    ] == [("A", "B", 10, 0, -10), ("C", "D", 10, 40, 30), ("E", "F", 20, None, None)]
    # Domain ±30 spans 264 units. A's two fields have 10 and 1 objects,
    # giving equal-field mean 10, delta -10 and x = 502 - 132/3.
    assert metadata["axis"] == {"linear": [-30, 30], "x": [370, 634], "zero": 502}
    assert [float(dot.get("cx")) for dot in svg.findall(".//{*}circle")] == [458, 634]
    assert svg.find("./{*}path[@id='mean']").get("transform").startswith("translate(546.0 ")
    missing = svg.find("./{*}g[@id='pair-3']")
    assert missing.find("{*}circle") is None
    assert [node.text for node in missing.findall("{*}text")] == [
        "E",
        "F",
        "20",
        "Missing",
        "Missing",
    ]
    notes = svg.find("./{*}g[@id='notes']")
    assert [node.text for node in notes.findall("{*}text")][1:] == [
        "Unpaired replicates",
        "Fields without a replicate",
        "Reference",
        "1",
        "1",
        "Comparison",
        "1",
        "1",
    ]
    with pytest.raises(ValueError, match="already exists"):
        export_comparison(project, request, str(path))
    assert path.read_bytes() == data


def test_figure_rejects_unverified_bindings_paths_and_source_drift(paired, tmp_path):
    project, base, design, _ = paired
    record = execute(project, PREFIX + "preview", base | {"design": design})
    binding = base | {"comparison_sha256": record["comparison_sha256"]}
    execute(project, PREFIX + "save", binding | {"design": design})
    request = binding | {"format": "svg"}
    path = tmp_path / "comparison.svg"
    link = tmp_path / "linked"
    link.symlink_to(tmp_path, target_is_directory=True)
    for invalid in (project.root / "inside.svg", link / path.name, tmp_path / "bad.json"):
        with pytest.raises(ValueError):
            export_comparison(project, request, str(invalid))
        assert not invalid.exists()
    for invalid in (
        binding,
        request | {"format": "png"},
        request | {"svg": "<svg/>"},
        request | {"comparison_sha256": "a" * 64},
        request | {"report_hash": "a" * 64},
    ):
        with pytest.raises(ValueError):
            export_comparison(project, invalid, str(path))
    private = design | {"name": "Other", "pairing_basis": "Recorded in /private/QA/sample.csv"}
    record = execute(project, PREFIX + "preview", base | {"design": private})
    other = base | {"comparison_sha256": record["comparison_sha256"]}
    execute(project, PREFIX + "save", other | {"design": private})
    with pytest.raises(ValueError, match="local path"):
        export_comparison(project, other | {"format": "svg"}, str(path))
    (tmp_path / "image-0.ome.tif").write_bytes(b"changed")
    with pytest.raises(ValueError, match="source changed"):
        export_comparison(project, request, str(path))
    assert not path.exists()


def test_missing_pair_has_no_position_or_mean(paired):
    project, base, design, _ = paired
    missing = design | {"pairs": [{"reference_replicate": "E", "comparison_replicate": "F"}]}
    record = execute(project, PREFIX + "preview", base | {"design": missing})
    svg = ET.fromstring(render_svg(record))
    assert svg.find(".//{*}circle") is None and svg.find(".//{*}path") is None
    assert "No complete pairs" in "".join(svg.itertext())
    assert json.loads(svg.findtext("{*}metadata"))["mean_difference"] is None
