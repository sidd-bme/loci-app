"""Small, source-independent views of the installed Model Zoo guide.

Keep this path standard-library only. In particular, importing the specialist
registry to read its metadata would also load numerical runtimes.
"""

import json
import re
import unicodedata
from collections.abc import Mapping
from importlib.resources import files


def installed_profiles() -> list[dict]:
    """Return fresh data shared by compact discovery and the original v1 guide."""
    return json.loads(files("loci_engine").joinpath("model_guide.json").read_text("utf-8"))


# Selection requirements in the native validators that the short input lines
# omit. Keep the acquisition rank separate from the selected output (a movie
# may produce positions for just one time point).
_SELECTIONS = {
    "cellpose-sam-v2": (
        "2D",
        "Choose raw measurement channels separately. For RGB use c=0 and measurement_channels=[].",
    ),
    "micro-sam-vit-b-lm": ("2D", "Supply one box_xyxy within the full plane at one T/C/Z."),
    "stardist-2d-versatile-fluo": (
        "2D",
        "Select one T/C/Z and check both thresholds for this exact archive.",
    ),
    "bioimageio-nuclei-boundary-onnx": (
        "2D",
        "Verify the study package, scale and raw measurement channels before preview.",
    ),
    "puma-tissue-cpu": ("2D", "Use the verified fold-4 weights and conversion receipt."),
    "livecell-phase-contrast": ("2D", "Select one original scalar channel at level 0."),
    "mouse-embryo-live-3d": (
        "3D",
        "Confirm live mouse embryo membranes and select exactly 32 × 128 × 128 ZYX.",
    ),
    "plantseg-ovules-ds1x": ("3D", "Use calibrated uint8, uint16 or float32 data."),
    "instanseg-fluorescence": (
        "2D",
        "Select 1–32 distinct channels of one type (uint8, uint16 or float32), "
        "displayed channel first. Check native and scaled pixel budgets.",
    ),
    "mesmer-multiplex-tissue": (
        "2D",
        "Import one externally produced unsigned YX label plane on the original grid.",
    ),
    "dynacell-ipsc-nucleus": ("3D", "Check cell line, phase reconstruction and sampling."),
    "care-planaria-3d": ("3D", "Confirm low-light planarian nuclear fluorescence."),
    "organoidtracker-2": ("3D+t", "Select one uint8, uint16 or float32 channel and time point."),
    "mindgrab": ("3D", "Use a single-file NIfTI within 32 Mi voxels and 256 MiB encoded/decoded."),
    "stardist-tapenade-3d": ("3D", "Use calibrated uint8, uint16 or float32 data."),
    "n2v2-sem": ("2D", "Open the external estimate separately and compare with the original."),
    "spotiflow-fluo-live": ("2D", "Select one T/C/Z and verify the exact detector threshold."),
    "deepprofiler-cell-painting-v1": (
        "2D",
        "One complete named five-channel field with 2–256 saved nuclei on DNA. "
        "Pass result_id, revision_hash, reference_label and zero-based channel_indices "
        "in DNA, RNA, ER, AGP, Mito order. Inspect edge padding. "
        "Cosine ranks raw profiles within this field only.",
    ),
    "nimbus-v1": (
        "2D",
        "Use nimbus_score on a granted whole-cell result_id and revision_hash. "
        "Pass zero-based channel, single_field_dataset=true only for a confirmed single field. "
        "Scores are continuous, not positive calls. First 25 by ID, limit up to 100.",
    ),
    "trackastra-general-2d": (
        "2D+t",
        "Use the ID and revision hash of an automatic v2 track without registration or gaps. "
        "Select 2–32 full frames of one uint8 or uint16 TYX OME-TIFF, 1–128 objects per frame.",
    ),
}


def _selection(profile: dict) -> tuple[str | None, str]:
    key = profile["id"]
    if key in _SELECTIONS:
        return _SELECTIONS[key]
    # Generated from the native grid, independent of the language in the UI.
    rank = profile.get("dimensions")
    rule = "Check the original acquisition grid and channel selection."
    if profile["workspace"] == "Analyze → Image models":
        rule = "Use the original level-0 series and one time point."
        if key.startswith("gelgenie-"):
            rule += " Set invert=true for dark bands on light. Float32 must be in [0,1]."
        elif key.startswith("deepd3-") and key.endswith("-94nm"):
            rule += " Require calibrated 94 nm pixels on both axes."
    return rank, rule


def _entries() -> dict[str, tuple[dict, dict]]:
    entries = {}
    for profile in installed_profiles():
        variants = profile["selection"]["variants"]
        by_id = {v["id"]: v for v in variants}
        if len(by_id) != len(variants):
            raise ValueError("Duplicate Model Zoo variant ID.")
        # A default variant can have its parent's ID. It is one selectable
        # checkpoint, even if it isn't the first variant (e.g. µSAM Base).
        for key, variant in {profile["id"]: {}, **by_id}.items():
            if key in entries:
                raise ValueError("Ambiguous Model Zoo ID across profiles.")
            entries[key] = profile, variant
    return entries


def _words(text: str) -> list[str]:
    text = unicodedata.normalize("NFKC", text).casefold().replace("μsam", "microsam")
    text = text.replace("microsam", "micro sam").replace("h&e", "he")
    text = text.replace("2d+t", "2dt").replace("3d+t", "3dt")
    return re.findall(r"[^\W_]+", text)


def _score(words: list[str], model: dict, profile: dict, variant: dict) -> int:
    primary = _words(" ".join([model["id"], model["name"], variant.get("checkpoint", "")]))
    task = {
        "segment": "segmentation",
        "detect": "detection",
        "track": "tracking",
        "restore": "restoration denoise denoising",
    }.get(model["task"], "")
    # Keep light and electron microscopy, and live-cell and other spot
    # detectors, distinct even when the parent advertises the whole family.
    modalities = profile["selection"]["modalities"]
    if "modality" in variant:
        modalities = [variant["modality"], "box prompt"]
    elif model["id"] != profile["id"] and profile["id"] == "spotiflow-fluo-live":
        modalities = []
    terms = primary + _words(
        " ".join(
            [
                model["task"],
                task,
                model["execution"],
                model["domain"],
                model["dimensions"] or "",
                *modalities,
                variant.get("input", profile["input"]),
                variant.get("output_summary", profile["output_summary"]),
                variant.get("architecture", ""),
                variant.get("artifact_id", ""),
            ]
        )
    )
    # Short tokens are usually acronyms. "EM" should never match "embryo".
    if not all(
        word in terms or (len(word) >= 4 and any(t.startswith(word) for t in terms))
        for word in words
    ):
        return -1
    return sum(2 if word in primary else 1 if word in terms else 0 for word in words)


def _usage(profile: dict, variant: dict, selection: str, action: str | None) -> dict:
    key = profile["id"]
    # Describe prerequisites without forwarding desktop setup commands as
    # instructions to an assistant. The full guide retains the setup text.
    runtime = re.split(r" (?=Download |Install )", profile["runtime_requirement"], maxsplit=1)[0]
    runtime = runtime.replace("uv sync --extra onnx, ", "")
    workspace = variant.get("workspace", profile["workspace"])
    # Prefer the most actionable caution, avoiding default-only thresholds,
    # publisher comparisons and long processing descriptions.
    caution = {
        "puma-tissue-cpu": 2,
        "instanseg-fluorescence": 1,
        "livecell-phase-contrast": 1,
        "spotiflow-fluo-live": 1,
    }.get(key, 0)
    limitations = variant.get("limitations") or [profile["limitations"][caution]]
    if variant.get("id") == "cellpose-sam":
        workspace = "Analyze → Segment & measure → Cellpose-SAM"
    # Parent runtime lines for these families name the default archive
    # and may even include its threshold. The selected variant owns both.
    if key in {"stardist-2d-versatile-fluo", "spotiflow-fluo-live"}:
        family = "StarDist" if key == "stardist-2d-versatile-fluo" else "Spotiflow 0.6.5"
        runtime = f"Verified {family} CPU environment on Windows x64 or Apple silicon macOS."
    if action == "specialist_predict":
        next_step = (
            "Match this ID in analysis_context.zoo_requests or read action_guide. "
            "Use validate_action with specialist_predict before submit_action."
        )
    elif action == "cell_painting_profile":
        next_step = (
            "Read action_guide for cell_painting_profile. Use validate_action then inspect_action. "
            "Returns 10 neighbours by default, limit up to 25."
        )
    elif action in {"trackastra_compare", "nimbus_score"}:
        next_step = (
            f"Read action_guide for {action}. Use validate_action then inspect_action "
            "on the saved revision. Follow next_offset for more rows."
        )
    elif action:
        next_step = f"Read action_guide for {action}, then validate_action for the exact inputs."
    elif profile["execution"] == "external":
        next_step = f"Open the external result in {workspace}."
    else:
        next_step = f"Check setup for this ID in Model Zoo. Open {workspace}."
    usage = {
        "raw_input": variant.get("input", profile["input"]),
        "preconditions": [runtime, selection],
        "output": variant.get("output_summary", profile["output_summary"]),
        "limitations": limitations[:2],
        "next_step": next_step,
        "profile_uri": f"loci://guides/models/{key}",
    }
    if profile["execution"] == "external" and profile.get("local_alternative"):
        usage["local_alternative"] = profile["local_alternative"]
        usage["next_step"] += (
            " To run locally, look up the alternative with find_models. It uses different weights."
        )
    if variant:
        field = "profile_id" if key == "cellpose-sam-v2" else "model_id"
        usage["selector"] = {field: variant["id"]}
        usage["variant"] = {
            field: variant[field]
            for field in (
                "id",
                "checkpoint",
                "artifact_id",
                "artifact_bytes",
                "sha256",
                "weights_sha256",
                "reference_spacing_zyx_um",
                "defaults",
            )
            if field in variant
        }
    elif key not in {"nimbus-v1", "deepprofiler-cell-painting-v1"} and (
        action == "specialist_predict" or workspace == "Analyze → Image models"
    ):
        usage["selector"] = {"model_id": key}
        if declaration := profile.get("declaration"):
            usage["declaration"] = declaration
    return usage


def find_models(
    query: str = "",
    limit: int = 5,
    offset: int = 0,
    granted_only: bool = False,
    *,
    approved_actions: Mapping[str, str] | None = None,
) -> dict:
    """Search selectable IDs. Only an exact ID expands the usage fields.

    approved_actions is trusted server input, never an MCP or CLI argument.
    None means undisclosed. An empty mapping means no model grants.
    """
    if not isinstance(query, str) or len(query) > 160:
        raise ValueError("Use a model query of at most 160 characters.")
    if type(limit) is not int or not 1 <= limit <= 10:
        raise ValueError("Model search limit must be an integer from 1 to 10.")
    if type(offset) is not int or not 0 <= offset < 2**31:
        raise ValueError("Model search offset must be a non-negative 32-bit integer.")
    if type(granted_only) is not bool:
        raise ValueError("granted_only must be a boolean.")

    query = query.strip()
    words = _words(query)
    entries = _entries()
    exact = query in entries
    matches = []
    for key, (profile, variant) in entries.items():
        if exact and key != query:
            continue
        action = approved_actions.get(key) if approved_actions is not None else None
        if action is not None and (
            not isinstance(action, str) or not re.fullmatch(r"[a-z][a-z0-9_]{0,95}", action)
        ):
            raise ValueError("Invalid approved model action.")
        if granted_only and not action:
            continue
        dimensions, selection = _selection(profile)
        if variant.get("dimensions") == "3D":
            dimensions = "3D"
            selection = "Choose a calibrated ZYX block, one T and C. Use an exclusive z_stop."
        if action in {"microsam_preview", "microsam_segment"}:
            selection = "Use an exact cached researcher box returned by microsam_prompts."
        model = {
            "id": key,
            "profile_id": profile["id"],
            "name": variant.get("name", profile["name"]),
            "task": profile["task"],
            "execution": profile["execution"],
            "dimensions": dimensions,
            "domain": variant.get("intended_use", profile["target"]),
        }
        if approved_actions is not None:
            model["granted_action"] = action
        score = 0
        if exact:
            model["usage"] = _usage(profile, variant, selection, action)
        elif query:
            score = _score(words, model, profile, variant)
            if not words or score < 0:
                continue
        matches.append((score, model))
    if query and not exact:
        # Preserve catalog order for browsing. For a search, prefer the named
        # checkpoint and break otherwise equal scores in favour of local runs.
        matches.sort(
            key=lambda item: (
                _words(item[1]["name"]) != words,
                -item[0],
                item[1]["execution"] == "external",
            )
        )
    end = offset + limit
    if granted_only and approved_actions is None:
        guidance = "Grants are undisclosed. Omit granted_only to search the catalog."
    elif granted_only and not matches:
        guidance = "No matching model grants. Omit granted_only to search the catalog."
    elif exact:
        guidance = "Verify setup, rights and source scope separately. Review against raw data."
        if "selector" in matches[0][1]["usage"]:
            guidance += (
                " Use usage.selector in requests. The outer profile_id identifies the guide."
            )
    else:
        guidance = "Query an exact id for usage. Catalog entries grant no access."
    return {
        "schema": "loci.model-discovery/v1",
        "models": [model for _, model in matches[offset:end]],
        "pagination": {
            "offset": offset,
            "limit": limit,
            "total": len(matches),
            "next_offset": end if end < len(matches) else None,
        },
        "grants_disclosed": approved_actions is not None,
        "availability_checked": False,
        "guidance": guidance,
    }
