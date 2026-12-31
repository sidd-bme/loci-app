"""Cross-surface discovery uses only reviewed, public metadata."""

import json

import pytest

from loci_engine.agent_errors import AT_CAPACITY, recovery_hint
from loci_engine.cli_support import operation
from loci_engine.model_guide import model_guide
from loci_engine.research_action_registry import operation_catalog
from loci_engine.terminal import render
from loci_engine.workbench_guide import workbench_guide


def test_workbench_catalog_is_bound_to_real_routes():
    guide = workbench_guide()
    assert guide["schema"] == "loci.workbench-guide/v1"
    tools = guide["tools"]
    assert len({item["tab"] for item in tools}) == len(tools) == 35
    assert {t["group"] for t in tools} == {"View", "Annotate", "Analyze", "Results"}
    profiles = {profile["id"] for profile in model_guide()["models"]}
    # The external N2V2 output opens through the file menu, outside the inspector.
    assert {model for tool in tools for model in tool["models"]} == profiles - {"n2v2-sem"}
    catalog = operation_catalog()
    for item in tools:
        assert item["requires"] in {"image", "time-series-or-results", "none"}
        assert item["description"]
        for entry in item["operations"]:
            spec = catalog[entry["name"]]
            assert entry["mutates"] == spec["mutates"]
            assert entry["agent_execution"] == spec.get("agent_execution")


@pytest.mark.parametrize(
    ("query", "tab"),
    [
        ("count cells", "Analyze"),
        ("cellpose", "Analyze"),
        ("MCP", "Agent"),
        ("CytAssist", "Spatial expression"),
        ("tissue_hires_image.png", "Spatial expression"),
        ("Visium spot", "Spatial expression"),
        ("czi", "Vendor import"),
        ("μsam", "µSAM box prompt"),
        ("µSAM", "µSAM box prompt"),
        ("nuclei count", "2D nuclei"),
        ("StarDist DSB 2018", "2D nuclei"),
        ("HybISS", "Detected points"),
        ("synth_complex", "Detected points"),
        ("cellpose_preview", "Analyze"),
    ],
)
def test_find_task(query, tab):
    assert tab in [t["tab"] for t in workbench_guide(query)["tools"]]
    assert not workbench_guide("no-such-tool")["tools"]


@pytest.mark.parametrize("query", ["Xenium", "Visium HD", "AnnData", "feature_slice.h5", "H5AD"])
def test_molecular_formats_use_the_standalone_command(query):
    guide = workbench_guide(query)
    assert [command["id"] for command in guide["commands"]] == ["molecular"]
    assert guide["commands"][0]["requires"] == "none"
    human = render("guide", guide, 80)
    assert "Desktop → Molecular data" in human
    assert "No matching tools" not in human and "tissue_hires_image" not in human
    assert not any(tool["tab"] == "Spatial expression" for tool in guide["tools"])


@pytest.mark.parametrize(
    "query",
    [
        "NanoDrop",
        "spectrum",
        "absorbance",
        "A260",
        "Kaleido",
        "Gen5",
        "plate reader",
        "SparkControl",
        "RDES",
        "RDML",
        "qPCR",
        "melting",
    ],
)
def test_instrument_guide_with_no_image(query):
    guide = workbench_guide(query)
    assert [command["id"] for command in guide["commands"]] == ["instrument"]
    assert guide["commands"][0]["requires"] == "none"
    assert "Data Analysis" in render("guide", guide, 80)


def test_desktop_commands_are_searchable_without_inventing_engine_operations():
    assert workbench_guide("brightfield")["commands"][0]["requires"] == "image"
    assert workbench_guide("training")["commands"][0]["id"] == "training"
    assert not workbench_guide("!!!")["commands"]
    assert not workbench_guide("no-such-tool")["commands"]
    assert all("operations" not in command for command in workbench_guide()["commands"])


def test_model_guide_variant_downloads_match_the_native_worker():
    from loci_engine import spotiflow3d as stacks
    from loci_engine import spotiflow_inference as spots
    from loci_engine import stardist2d_backend as stars
    from loci_engine.model_guide import model_setup_offer

    families = {
        stars.MODEL_ID: (stars.VERSATILE, stars.DSB2018),
        spots.FLUO_LIVE.model_id: (*spots.CHECKPOINTS.values(), *stacks.MODELS.values()),
    }
    for parent, checkpoints in families.items():
        details = model_guide(parent)["model"]
        assert not model_setup_offer(parent, can_request=True)["request_available"]
        variants = details["selection"]["variants"]
        assert [v["id"] for v in variants] == [
            c.profile_id if isinstance(c, stacks.Model) else c.model_id for c in checkpoints
        ]
        for variant, checkpoint in zip(variants, checkpoints, strict=True):
            if isinstance(checkpoint, stars.Checkpoint):
                filename = checkpoint.archive_name
                weights = checkpoint.members[checkpoint.weights][1]
                defaults = {"prob_thresh": checkpoint.prob, "nms_thresh": checkpoint.nms}
            elif isinstance(checkpoint, stacks.Model):
                assert variant["architecture"] == "Spotiflow 3D"
                filename = checkpoint.artifact_id + ".zip"
                weights = checkpoint.best_sha256
                defaults = {"prob_thresh": checkpoint.threshold}
            else:
                filename = checkpoint.archive
                weights = checkpoint.members["best.pt"][1]
                defaults = {"prob_thresh": checkpoint.probability}
            assert variant["intended_use"]
            assert variant["checkpoint"] == filename
            assert variant["sha256"] == checkpoint.sha256
            assert variant["weights_sha256"] == weights
            assert variant["artifact_bytes"] == (
                checkpoint.bytes if isinstance(checkpoint, stacks.Model) else checkpoint.size
            )
            assert variant["defaults"] == defaults


def test_guidance_matches_actual_schema():
    item = operation("correct_result")
    assert item["request_schema"]
    assert "No authored" not in " ".join(item["guidance"])


def test_only_temporary_capacity_errors_suggest_automatic_retry():
    for message in ["/private/example.tiff", "private", None, AT_CAPACITY]:
        hint = recovery_hint({"content": [{"text": message}]})
        assert hint["retryable"] == (message == AT_CAPACITY)
        assert "private" not in json.dumps(hint)
