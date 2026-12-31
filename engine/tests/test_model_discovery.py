"""The small Model Zoo view must preserve exact catalog and checkpoint identities."""

import json
import os
import subprocess
import sys
from importlib.resources import files

import pytest

from loci_engine import model_discovery
from loci_engine.model_discovery import find_models
from loci_engine.model_guide import model_guide


def size(document):
    return len(
        json.dumps(document, sort_keys=True, separators=(",", ":"), allow_nan=False).encode()
    )


def test_every_profile_and_variant_is_reachable_once_with_its_own_instructions():
    profiles = json.loads(files("loci_engine").joinpath("model_guide.json").read_text("utf-8"))
    index = model_guide()
    assert [m["id"] for m in index["models"]] == [p["id"] for p in profiles]
    choices = {}
    for profile in profiles:
        parent = profile["id"]
        assert model_guide(parent) == {"schema": "loci.model-guide-profile/v1", "model": profile}
        variants = {v["id"]: v for v in profile["selection"]["variants"]}
        for key, variant in {parent: None, **variants}.items():
            assert key not in choices
            choices[key] = profile, variant

    seen = []
    offset = 0
    while offset is not None:
        page = find_models(offset=offset)
        assert page["schema"] == "loci.model-discovery/v1"
        assert page["pagination"]["total"] == len(choices)
        assert page["pagination"]["offset"] == offset
        assert page["pagination"]["limit"] == 5
        assert 0 < len(page["models"]) <= 5
        assert size(page) < 2048 and size(page) * 10 < size(index)
        assert all("usage" not in model for model in page["models"])
        seen.extend(m["id"] for m in page["models"])
        offset = page["pagination"]["next_offset"]
        assert offset == (len(seen) if len(seen) < len(choices) else None)
    assert seen == list(choices)

    for key, (profile, variant) in choices.items():
        detail = find_models(key)
        assert size(detail) < 2400
        (model,) = detail["models"]
        assert model["id"] == key and model["profile_id"] == profile["id"]
        assert model["task"] == profile["task"] and model["execution"] == profile["execution"]
        assert model["dimensions"] in {"2D", "3D", "2D+t", "3D+t"}
        assert model["name"] and model["domain"]
        # A name copied from the Zoo must lead to the same choice as its ID.
        named = find_models(model["name"])["models"][0]
        assert named["id"] == key
        assert "granted_action" not in model and not detail["availability_checked"]
        usage = model["usage"]
        if variant and variant.get("architecture") == "Spotiflow 3D":
            assert model["dimensions"] == "3D"
            assert usage["raw_input"] == variant["input"] and "2–128 planes" in usage["raw_input"]
            assert usage["output"] == variant["output_summary"] and "ZYX" in usage["output"]
            assert "z_stop" in usage["preconditions"][1]
            assert "Z stack" in usage["next_step"]
        else:
            assert usage["raw_input"] == profile["input"]
            assert usage["output"] == profile["output_summary"]
        if key == "deepprofiler-cell-painting-v1":
            assert "672 features" in usage["output"] and "ranked matches only" in usage["output"]
        assert usage["profile_uri"] == f"loci://guides/models/{profile['id']}"
        assert usage["preconditions"] and all(usage["preconditions"]) and usage["next_step"]
        assert all(
            command not in usage["preconditions"][0] for command in ("Download ", "uv sync ")
        )
        assert usage["limitations"]
        if variant is None:
            assert "variant" not in usage
            continue
        field = "profile_id" if key.startswith("cellpose-") else "model_id"
        assert usage["selector"] == {field: key}
        assert model["name"] == variant["name"]
        assert usage["variant"] == {
            k: variant[k]
            for k in (
                "id",
                "checkpoint",
                "artifact_id",
                "artifact_bytes",
                "sha256",
                "weights_sha256",
                "reference_spacing_zyx_um",
                "defaults",
            )
            if k in variant
        }
        for sibling in profile["selection"]["variants"]:
            if sibling["id"] != key:
                assert sibling["sha256"] not in json.dumps(detail)
        if key != profile["id"]:
            with pytest.raises(ValueError, match="Unknown Model Zoo profile"):
                model_guide(key)


def test_imports_point_to_local_options_without_claiming_identical_execution():
    for external, local in (
        ("mesmer-multiplex-tissue", "instanseg-fluorescence"),
        ("n2v2-sem", "n2v2-sem-torch"),
    ):
        usage = find_models(external)["models"][0]["usage"]
        assert usage["local_alternative"] == local
        assert "different weights" in usage["next_step"]
        assert find_models(local)["models"][0]["execution"] == "local"


def test_nondefault_instructions_do_not_reuse_default_checkpoint_details():
    from loci_engine.cellpose_backend import CELLPOSE_MODEL_SPECS
    from loci_engine.microsam_variants import VARIANTS

    for key, spec in CELLPOSE_MODEL_SPECS.items():
        variant = find_models(key)["models"][0]["usage"]["variant"]
        assert variant["checkpoint"] == spec.artifact_id
        assert variant["sha256"] == spec.sha256
        assert variant["artifact_bytes"] == spec.size_bytes
    for key, spec in VARIANTS.items():
        model = find_models(key)["models"][0]
        assert ("electron microscopy" in model["domain"]) == spec.is_em
        variant = model["usage"]["variant"]
        assert variant["checkpoint"] == spec.filename
        assert variant["sha256"] == spec.weights_sha256
        assert variant["artifact_bytes"] == spec.weights_bytes
    original = find_models("cellpose-sam")["models"][0]["usage"]
    assert "v2" not in original["next_step"]
    star = find_models("stardist-2d-paper-dsb2018")["models"][0]["usage"]
    assert "versatile_fluo.zip" not in str(star) and "0.479" not in str(star)
    assert star["variant"]["defaults"]["nms_thresh"] == 0.5
    spots = find_models("spotiflow-hybiss")["models"][0]["usage"]
    assert "fluo_live" not in str(spots) and "threshold of 0.5" not in str(spots)
    assert spots["variant"]["defaults"]["prob_thresh"] == 0.5319999999999999


def test_specialist_dimensions_and_injected_actions_match_each_native_route():
    from loci_engine.zoo_specialists import SPECIMENS, registry

    for key, profile in registry().items():
        tracking = key == "trackastra-general-2d"
        marker = key == "nimbus-v1"
        painting = key == "deepprofiler-cell-painting-v1"
        action = {
            "trackastra-general-2d": "trackastra_compare",
            "nimbus-v1": "nimbus_score",
            "deepprofiler-cell-painting-v1": "cell_painting_profile",
        }.get(key, "specialist_predict")
        found = find_models(key, granted_only=True, approved_actions={key: action})
        (model,) = found["models"]
        assert model["granted_action"] == action
        assert action in model["usage"]["next_step"]
        assert "action_guide" in model["usage"]["next_step"]
        if tracking or marker or painting:
            assert "inspect_action" in model["usage"]["next_step"]
            assert "selector" not in find_models(key)["models"][0]["usage"]
        if painting:
            assert model["dimensions"] == "2D"
            assert "selector" not in model["usage"]
            assert "reference_label" in str(model["usage"]["preconditions"])
            assert "DNA, RNA, ER, AGP, Mito" in model["usage"]["raw_input"]
        elif marker:
            assert model["dimensions"] == "2D"
            assert "selector" not in model["usage"]
            assert "single_field_dataset=true" in str(model["usage"]["preconditions"])
            assert all(t in model["usage"]["raw_input"] for t in profile.dtypes)
        elif tracking:
            assert model["dimensions"] == "2D+t"
            assert "selector" not in model["usage"]
            assert "saved" in model["usage"]["raw_input"]
        else:
            assert model["dimensions"] == ("3D" if profile.kind.endswith("-3d") else "2D")
            assert model["usage"]["selector"] == {"model_id": key}
            assert all(t in model["usage"]["raw_input"] for t in profile.dtypes)
            if key in SPECIMENS:
                assert model["usage"]["declaration"] == {"declared_specimen": SPECIMENS[key]}
            elif profile.family == "histology":
                assert model["usage"]["declaration"] == {"declared_stain": "hematoxylin-eosin"}
            else:
                assert "declaration" not in model["usage"]
    assert "94 nm" in str(find_models("deepd3-8f-94nm"))
    assert "32 × 128 × 128" in str(find_models("mouse-embryo-live-3d"))
    assert "measurement_channels=[]" in str(find_models("cellpose-sam"))


@pytest.mark.parametrize(
    ("query", "match"),
    [
        ("µSAM em tiny", "micro-sam-vit-t-em-organelles"),
        ("μsam light microscopy large", "micro-sam-vit-l-lm"),
        ("StarDist DSB 2018", "stardist-2d-paper-dsb2018"),
        ("hybiss.zip", "spotiflow-hybiss"),
        ("3D+t", "organoidtracker-2"),
        ("2D+t tracking", "trackastra-general-2d"),
        ("brain MRI", "mindgrab"),
        ("phase contrast", "livecell-phase-contrast"),
        ("denoise SEM", "n2v2-sem-torch"),
        ("external denoising", "n2v2-sem"),
        ("Noise2Void 2 for SEM", "n2v2-sem"),
        ("Noise2Void for SEM", "n2v-sem-torch"),
        ("gel bands", "gelgenie-universal-v1"),
    ],
)
def test_keywords_search_individual_targets(query, match):
    models = find_models(query)["models"]
    assert models[0]["id"] == match
    assert all("usage" not in m for m in models)


def test_search_paging_and_failure_cases_are_bounded_and_deterministic():
    full = find_models("µSAM", limit=10)
    assert full["pagination"]["total"] == 6
    assert full == find_models("Microsam", limit=10)
    assert find_models("μSAM", limit=2, offset=2)["models"] == full["models"][2:4]
    assert not find_models("μSAM", offset=6)["models"]
    assert not find_models("H&E brain")["models"]
    assert not find_models("EM embryo")["models"]
    assert not find_models("spotiflow live hybiss")["models"]
    assert not find_models("!!")["models"]
    assert not find_models("no-such-profile")["models"]
    assert "usage" not in find_models("MINDGRAB")["models"][0]
    assert find_models("  ") == find_models()
    changed = find_models("spotiflow-general")
    changed["models"][0]["usage"]["variant"]["defaults"].clear()
    assert changed != find_models("spotiflow-general")


@pytest.mark.parametrize(
    "kwargs",
    [
        {"query": None},
        {"query": "x" * 161},
        {"offset": True},
        {"offset": -1},
        {"offset": 2**31},
        {"limit": 11},
        {"limit": 0},
        {"limit": 1.0},
        {"limit": False},
        {"granted_only": 1},
        {"approved_actions": {"mindgrab": "invalid/action"}},
    ],
)
def test_invalid_search_arguments_fail_closed(kwargs):
    with pytest.raises(ValueError):
        find_models(**kwargs)


def test_grants_require_disclosure_and_exact_identity_before_paging():
    grants = {"cellpose-sam": "cellpose_preview", "trackastra-general-2d": "trackastra_compare"}
    hidden = find_models(granted_only=True)
    assert not hidden["grants_disclosed"] and not hidden["models"]
    visible = find_models(granted_only=True, approved_actions={})
    assert visible["grants_disclosed"] and not visible["models"]
    page = find_models(limit=1, granted_only=True, approved_actions=grants)
    assert page["pagination"] == {"offset": 0, "limit": 1, "next_offset": 1, "total": 2}
    assert page["models"][0]["id"] == "cellpose-sam"
    assert page["models"][0]["granted_action"] == "cellpose_preview"
    assert not page["availability_checked"]
    other = find_models("cellpose-sam-v2", approved_actions=grants)["models"][0]
    assert other["granted_action"] is None and "cellpose_preview" not in str(other)
    only_parent = {"cellpose-sam-v2": "cellpose_preview"}
    assert not find_models("cellpose-sam", granted_only=True, approved_actions=only_parent)[
        "models"
    ]
    unknown = {"unknown": "specialist_predict", "MINDGRAB": "mindgrab_preview"}
    assert not find_models(granted_only=True, approved_actions=unknown)["models"]


def test_catalog_additions_and_ambiguous_identities(monkeypatch):
    profiles = model_discovery.installed_profiles()
    new = next(p for p in profiles if p["id"] == "plantseg-stem-3d").copy()
    new["id"] = "future-example"
    monkeypatch.setattr(model_discovery, "installed_profiles", lambda: [*profiles, new])
    (model,) = find_models(new["id"])["models"]
    assert model["dimensions"] == "3D" and "granted_action" not in model
    new["id"] = "cellpose-sam"
    with pytest.raises(ValueError, match="Ambiguous"):
        find_models("cellpose-sam")
    profiles[0]["selection"]["variants"] *= 2
    with pytest.raises(ValueError, match="Duplicate"):
        find_models()


def test_discovery_needs_no_model_home_runtime_network_or_study(tmp_path):
    script = """
import sys
def block(event, args):
    if event.startswith(("socket.", "subprocess.")):
        raise AssertionError(event)
sys.addaudithook(block)
from loci_engine.model_discovery import find_models
for query in ("", "cellpose-sam", "trackastra-general-2d", "plantseg-stem-3d"):
    assert find_models(query)["models"]
assert not {"numpy", "scipy", "torch", "onnxruntime", "loci_engine.workbench",
            "loci_engine.cellpose_backend", "loci_engine.zoo_specialists",
            "loci_engine.agent_policy"} & sys.modules.keys()
"""
    home = tmp_path / "absent"
    process = subprocess.run(
        [sys.executable, "-c", script],
        capture_output=True,
        text=True,
        timeout=10,
        env={**os.environ, "LOCI_MODEL_HOME": str(home)},
    )
    assert process.returncode == 0, process.stderr
    assert not home.exists()
