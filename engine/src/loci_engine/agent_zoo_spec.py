"""Static model and action declarations for discovery without engine dependencies."""

from types import MappingProxyType

PHASE = "dynacell-ipsc-nucleus"
MRI = "mindgrab"
VOLUME_MODELS = {"dynacell_preview": PHASE, "mindgrab_preview": MRI}

# Acquisition declarations for models whose inputs cannot be identified by
# pixel values or channel names. Bind these separately from image metadata.
SPECIMENS = MappingProxyType(
    {
        "cocomasld-psr-collagen": "liver-psr-40x",
        "cocomasld-psr-tissue": "liver-psr-40x",
        "root-foundation-mobilesam": "rhizotron-roots",
        "phase-pancreatic-unet": "pancreatic-phase-contrast",
        "enteric-hu-v4-1": "enteric-hu",
        "subcell-3d": "tagged-fluorescence",
        "axon-bf-rat": "rat-osmium-brightfield",
        "scsplit-htlif24": "hela-microtubules-centromeres",
        "scsplit-htt24": "ferret-grasp65-sox2",
    }
)

# Adding a checkpoint to the desktop must never implicitly make it grantable.
STARDIST = ("stardist-2d-versatile-fluo", "stardist-2d-paper-dsb2018")
SPOTIFLOW = (
    "spotiflow-fluo-live",
    "spotiflow-general",
    "spotiflow-hybiss",
    "spotiflow-synth-complex",
)
SPOTIFLOW3D = ("spotiflow-synth-3d", "spotiflow-smfish-3d")
MICROSAM = tuple(
    f"micro-sam-vit-{size}-{domain}"
    for domain in ("lm", "em-organelles")
    for size in ("t", "b", "l")
)
MODELS = {
    **{op: (model,) for op, model in VOLUME_MODELS.items()},
    "livecell_segment": ("livecell-phase-contrast",),
    "stardist2d_segment": STARDIST,
    "instanseg_segment": ("instanseg-fluorescence",),
    "plantseg_segment": ("plantseg-ovules-ds1x",),
    "tapenade_segment": ("stardist-tapenade-3d",),
    "embryo_boundary_predict": ("mouse-embryo-live-3d",),
    "care_planaria_restore": ("care-planaria-3d",),
    "microsam_preview": MICROSAM,
    "microsam_segment": MICROSAM,
    "spotiflow_preview": SPOTIFLOW,
    "spotiflow3d_run": SPOTIFLOW3D,
    "organoid_positions_preview": ("organoidtracker-2",),
}
NATIVE_ACTIONS: dict[str, tuple[str, ...]] = {
    name: tuple(op for op, models in MODELS.items() if name in models)
    for group in MODELS.values()
    for name in group
}

PREDICT = "specialist_predict"
COMPARE = "trackastra_compare"
SCORE = "nimbus_score"
PAINT = "cell_painting_profile"
PROMPTS = "microsam_prompts"
NATIVE_TASKS = frozenset(op for values in NATIVE_ACTIONS.values() for op in values)
PREVIEWS = frozenset(op for op in NATIVE_TASKS if op.endswith("_preview"))
TASKS = NATIVE_TASKS | {PREDICT}
ACTIONS = TASKS | {COMPARE, PROMPTS, SCORE, PAINT}


def requests():
    from .research_action_registry import ID, INDEX, SHA, _array, _object

    source = {"source_id": ID, "source_sha256": SHA}
    series = {**source, "series": INDEX}
    positive = {"type": "integer", "minimum": 1}
    axes = {"t": INDEX, "c": INDEX, "z": INDEX, "width": positive, "height": positive}
    grid = {**axes, "x": INDEX, "y": INDEX, "level": {"type": "integer", "const": 0}}
    plane = {**series, "selection": _object(grid)}
    volume = {**series, "selection": _object({**grid, "z_stop": positive})}
    confirmation = {"type": "boolean", "const": True}
    threshold = {"type": "number", "exclusiveMinimum": 0, "exclusiveMaximum": 1}
    prompted = {
        **source,
        "selection": _object(grid),
        "model_id": {"enum": list(MICROSAM)},
        "box_xyxy": _array({"type": "number", "minimum": 0}, 4, 4),
    }
    return {
        "dynacell_preview": _object(
            {**source, "channel": INDEX, "timepoint": INDEX, "phase_confirmed": confirmation}
        ),
        "mindgrab_preview": _object(
            {**source, "project_id": ID, "confirmed_structural_head_mri": confirmation}
        ),
        "livecell_segment": _object(plane),
        "stardist2d_segment": _object(
            {
                **plane,
                "model_id": {"enum": list(STARDIST)},
                "prob_thresh": threshold,
                "nms_thresh": threshold,
            }
        ),
        "instanseg_segment": _object(
            {
                **plane,
                "input_channels": {**_array(INDEX, 1, 32), "uniqueItems": True},
            }
        ),
        "plantseg_segment": _object(volume),
        "tapenade_segment": _object(volume),
        "embryo_boundary_predict": _object({**volume, "embryo_membrane_confirmed": confirmation}),
        "care_planaria_restore": _object({**volume, "planaria_nuclear_confirmed": confirmation}),
        "microsam_preview": _object(prompted),
        "microsam_segment": _object({**prompted, "expected_mask_sha256": SHA}),
        "spotiflow_preview": _object({**series, **axes, "model_id": {"enum": list(SPOTIFLOW)}}),
        "spotiflow3d_run": _object(
            {
                **volume,
                "model_id": {"enum": list(SPOTIFLOW3D)},
                "working_bytes": {"const": 512 * 1024**2, "type": "integer"},
            }
        ),
        "organoid_positions_preview": _object(volume),
    }
