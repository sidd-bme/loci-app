"""Explicit channel assignments for native scalar, single-reporter workflow batches."""

from .quantitative import exact_keys, integer
from .research_project import SHA_PATTERN, checked_id, checked_text

ROLES = ("segmentation", "measurement")
SIDES = ("reference", "assigned")


def _channel(value):
    exact_keys(value, {"index", "name", "acquisition_name"}, "workflow channel")
    integer(value.get("index"), "workflow channel index", 0, 255)
    for key in ("name", "acquisition_name"):
        checked_text(value.get(key), "Workflow channel name", 1024)


def resolved_recipe(validated, roles, selection):
    """Reproduce only the supported recipe substitution from the frozen workflow."""
    exact_keys(roles, {"reference_source_id", "reference_source_sha256", *ROLES}, "channel roles")
    checked_id(roles.get("reference_source_id"))
    digest = roles.get("reference_source_sha256")
    if not isinstance(digest, str) or not SHA_PATTERN.fullmatch(digest):
        raise ValueError("Channel roles require a reference source SHA-256")
    for role in ROLES:
        pair = exact_keys(roles.get(role), set(SIDES), "workflow channel assignment")
        for side in SIDES:
            _channel(pair.get(side))
    recipe = validated["recipe"]
    if recipe.get("input_transform") or recipe["gates"] or len(recipe["measurement_channels"]) != 1:
        raise ValueError(
            "Channel mapping requires a scalar workflow with one raw channel and no gates"
        )
    for node in validated["definition"]["nodes"]:
        if node["type"] == "population" and any(
            f["metric"] not in {"measure", "voxel_count", "nearest_centroid_distance"}
            for f in node["settings"]["filters"]
        ):
            raise ValueError(
                "Channel mapping does not support channel-dependent population filters"
            )
    segment, reporter = roles["segmentation"], roles["measurement"]
    if recipe["measurement_channels"] != [reporter["reference"]["index"]]:
        raise ValueError("Reference reporter disagrees with the saved workflow measurement channel")
    if (segment["reference"]["index"] == reporter["reference"]["index"]) != (
        segment["assigned"]["index"] == reporter["assigned"]["index"]
    ):
        raise ValueError("Channel assignments must preserve shared or distinct workflow channels")
    if (
        not isinstance(selection, dict)
        or not {"c", "x", "y", "width", "height", "z", "level", "t"} <= selection.keys()
    ):
        raise ValueError("Mapped fields require the complete XYZT selection")
    if selection["c"] != segment["assigned"]["index"]:
        raise ValueError("Selection disagrees with the assigned segmentation channel")
    return {**recipe, "measurement_channels": [reporter["assigned"]["index"]]}


def check_names(roles, side, metadata):
    for role in ROLES:
        channel = roles[role][side]
        index = channel["index"]
        if (
            not 0 <= index < len(metadata["channels"])
            or metadata["channels"][index]["name"] != channel["name"]
            or index >= len(metadata["original_names"])
            or metadata["original_names"][index] != channel["acquisition_name"]
        ):
            raise ValueError(f"The {side} {role} channel no longer matches the recorded assignment")


def check_sources(workbench, roles, target, selection):
    reference = (
        target
        if target["id"] == roles["reference_source_id"]
        else workbench.project.source(roles["reference_source_id"], verify=True)
    )
    if reference["sha256"] != roles["reference_source_sha256"]:
        raise ValueError("The workflow mapping reference source changed")
    grids = []
    for side, source in (("reference", reference), ("assigned", target)):
        if (
            source.get("source_kind") != "native"
            or source["metadata"].get("sample_semantics") != "none"
        ):
            raise ValueError(
                "Channel mapping requires native scalar images with acquisition channels"
            )
        source_id = source["id"]
        check_names(roles, side, workbench.channel_metadata(source_id))
        scope = workbench.selection(
            source_id, {**selection, "c": roles["segmentation"][side]["index"]}
        )
        session = workbench._session(source_id)
        geometry = workbench._native_geometry(session, scope, "z_stop" in scope)
        level = session.metadata.levels[scope["level"]].dimensions
        grids.append((level.x, level.y, level.z, level.t, geometry.unit, geometry.spacing))
    if grids[0] != grids[1]:
        raise ValueError("Mapped fields require matching XYZT dimensions, spacing and units")


def check_reference(roles, sources):
    reference = sources.get(roles["reference_source_id"])
    if reference is None or roles["reference_source_sha256"] != reference["sha256"]:
        raise ValueError("Workflow channel mapping reference is missing or changed")
    names = reference["metadata"]["channel_names"]
    for role in ROLES:
        channel = roles[role]["reference"]
        if channel["index"] >= len(names) or channel["acquisition_name"] != names[channel["index"]]:
            raise ValueError("Historical workflow reference acquisition channel is invalid")


def execution_recipe(validated, context, provenance):
    if "channel_roles" not in context:
        return validated["recipe"]
    roles = context["channel_roles"]
    recipe = resolved_recipe(validated, roles, context["selection"])
    check_names(roles, "assigned", provenance["channel_metadata"])
    return recipe
