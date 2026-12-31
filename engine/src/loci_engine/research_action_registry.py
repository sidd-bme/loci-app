"""Static, shared contracts for discoverable research actions.

The registry describes the native Workbench operations. Domain validators remain
authoritative for numerical, geometry and source-dependent constraints. Merely
listing an action grants no permission to execute it.
"""

from __future__ import annotations

import copy
import json
from functools import cache
from importlib.resources import files
from typing import Any

from . import agent_zoo_spec
from .profiles import (
    CELLPOSE_PROFILE_ID,
    CELLPOSE_SETTINGS_CONTRACT,
    CELLPOSE_WEBSITE_PROFILE_ID,
    DEFAULT_PROFILE_ID,
)
from .research_operations import OPERATION_CATALOG
from .research_recipe_guide import recipe_guide

SCHEMA = "loci.action-registry/v1"
ADOPTION_PREVIEWS = {"model_run": "model_preview", "cellpose_adopt": "cellpose_preview"}
ID = {"type": "string", "pattern": "^[a-f0-9]{32}$"}
SHA = {"type": "string", "pattern": "^[a-f0-9]{64}$"}
NUMBER = {"type": "number"}
INDEX = {"type": "integer", "minimum": 0}
LABEL = {"type": "integer", "minimum": 1, "maximum": 2**32 - 1}
MEMORY = {"type": "integer", "minimum": 1024**2, "maximum": 8 * 1024**3}
PLANE = {"enum": ["XY", "XZ", "YZ"]}
TEXT = {"type": "string", "minLength": 1, "maxLength": 2048}


def _object(properties, required=None):
    return {
        "type": "object",
        "additionalProperties": False,
        "properties": properties,
        "required": list(properties if required is None else required),
    }


def _array(items, minimum=0, maximum=1000):
    return {"type": "array", "items": items, "minItems": minimum, "maxItems": maximum}


BOUND = {"result_id": ID, "revision_hash": SHA}
METHOD_BOUND = {
    **BOUND,
    "method_id": ID,
    "manifest_sha256": SHA,
    "module_sha256": SHA,
    "raw_channels": _array(INDEX, 1, 8),
    "working_bytes": MEMORY,
}
POINT = _object({"u": NUMBER, "v": NUMBER})
POINTS = _array(POINT, 3, 4096)
RECIPE = recipe_guide()["request_schema"]
SELECTION = RECIPE["properties"]["selection"]
SOURCE = {"source_id": ID, "selection": SELECTION}
ADAPTIVE_SETTINGS = _object(
    {
        "image_mode": {"enum": ["auto", "brightfield", "fluorescence"]},
        "polarity": {"enum": ["auto", "dark", "bright"]},
        "expected_diameter_px": {"type": "number", "minimum": 4, "maximum": 1000},
        "min_area_px": {"type": "integer", "minimum": 1, "maximum": 10_000_000},
        "sensitivity": {"type": "number", "minimum": -1, "maximum": 1},
        "smoothing_px": {"type": "number", "minimum": 0, "maximum": 20},
        "split_touching": {"type": "boolean"},
        "exclude_border": {"type": "boolean"},
    }
)
CORRECTIONS = []
for _operation, _fields in (
    ("delete", {"label": LABEL}),
    ("merge", {"source_labels": _array(LABEL, 2, 32), "target_label": LABEL}),
    (
        "brush",
        {
            "mode": {"enum": ["paint", "erase"]},
            "plane": PLANE,
            "index": INDEX,
            "points": _array(POINT, 1, 1024),
            "radius": {"type": "number", "minimum": 1e-12, "maximum": 1e12},
            "label": LABEL,
        },
    ),
    ("polygon_add", {"plane": PLANE, "index": INDEX, "points": POINTS, "label": LABEL}),
    ("polygon_replace", {"plane": PLANE, "index": INDEX, "points": POINTS, "label": LABEL}),
    (
        "move_boundary_vertex",
        {
            "plane": PLANE,
            "index": INDEX,
            "label": LABEL,
            "source_vertices": _array(POINT, 3, 96),
            "vertices": _array(POINT, 3, 96),
        },
    ),
):
    CORRECTIONS.append(
        _object({"op": {"const": _operation}, "expected_input_sha256": SHA, **_fields})
    )
for _mode, _fields in (
    (
        "2D",
        {"plane": PLANE, "index": INDEX, "seeds": _array(_object({"u": INDEX, "v": INDEX}), 2, 32)},
    ),
    ("3D", {"seeds": _array(_object({"x": INDEX, "y": INDEX, "z": INDEX}), 2, 32)}),
):
    CORRECTIONS.append(
        _object(
            {
                "op": {"const": "watershed_split"},
                "expected_input_sha256": SHA,
                "label": LABEL,
                "mode": {"const": _mode},
                **_fields,
            }
        )
    )

REQUESTS = {
    "run_recipe": RECIPE,
    "classical_run": _object(
        {
            "source_id": ID,
            "selection": _object(
                {
                    **{name: INDEX for name in ("x", "y", "t", "c", "z", "level")},
                    "width": {"type": "integer", "minimum": 1},
                    "height": {"type": "integer", "minimum": 1},
                }
            ),
            "profile_id": {"const": DEFAULT_PROFILE_ID},
            "settings": ADAPTIVE_SETTINGS,
            "measurement_channels": _array(INDEX, 0, 32),
            "working_bytes": MEMORY,
        }
    ),
    "experiment_observations_get": _object(
        {
            "table_id": ID,
            "find": _object({**BOUND, "source_id": ID, "label": LABEL}),
            "limit": {"type": "integer", "minimum": 1, "maximum": 200},
            "offset": {"type": "integer", "minimum": 0, "maximum": 2**31 - 1},
        },
        ["table_id"],
    ),
    "specialist_predict": _object(
        {
            "model_id": TEXT,
            "source_id": ID,
            "source_sha256": SHA,
            "series": INDEX,
            "selection": _object(
                {
                    **{k: INDEX for k in ("x", "y", "t", "z", "z_stop", "c")},
                    "width": {"type": "integer", "minimum": 1},
                    "height": {"type": "integer", "minimum": 1},
                    "level": {"const": 0},
                },
                ["x", "y", "t", "z", "c", "width", "height", "level"],
            ),
            "invert": {"type": "boolean"},
            "declared_stain": {"const": "hematoxylin-eosin"},
            "declared_specimen": {"enum": sorted(set(agent_zoo_spec.SPECIMENS.values()))},
        },
        ["source_id", "source_sha256", "series", "selection", "model_id", "invert"],
    ),
    "cell_painting_profile": _object(
        {
            **BOUND,
            "channel_indices": _array({"type": "integer", "minimum": 0, "maximum": 4}, 5, 5),
            "reference_label": {"type": "integer", "minimum": 1, "maximum": 2**31 - 1},
            "limit": {"type": "integer", "minimum": 1, "maximum": 25},
        },
        [*BOUND, "channel_indices", "reference_label"],
    ),
    "nimbus_score": _object(
        {
            **BOUND,
            "channel": INDEX,
            "single_field_dataset": {"type": "boolean", "const": True},
            "offset": INDEX,
            "limit": {"type": "integer", "minimum": 1, "maximum": 100},
        },
        [*BOUND, "channel", "single_field_dataset"],
    ),
    "trackastra_compare": _object(
        {**BOUND, "offset": INDEX, "limit": {"type": "integer", "minimum": 1, "maximum": 25}}
    ),
    "cellpose_model_status": _object({}),
    "cellpose_adopt": _object({"preview_id": ID, "preview_sha256": SHA}),
    "cellpose_preview": _object(
        {
            "source_id": ID,
            "selection": _object(
                {
                    **{name: INDEX for name in ("x", "y", "t", "c", "z", "level")},
                    "width": {"type": "integer", "minimum": 1},
                    "height": {"type": "integer", "minimum": 1},
                }
            ),
            "profile_id": {"enum": [CELLPOSE_PROFILE_ID, CELLPOSE_WEBSITE_PROFILE_ID]},
            "settings": _object(
                {
                    setting.key: {"const": "cpu"}
                    if setting.key == "device"
                    else {"type": setting.value_type}
                    for setting in CELLPOSE_SETTINGS_CONTRACT
                }
            ),
            "measurement_channels": _array(INDEX, 0, 32),
            "working_bytes": MEMORY,
        }
    ),
    "model_list": _object({}),
    "model_preview": _object(
        {
            "model_id": ID,
            "source_id": ID,
            "selection": _object(
                {
                    **{name: INDEX for name in ("x", "y", "t", "z", "level")},
                    "width": {"type": "integer", "minimum": 1},
                    "height": {"type": "integer", "minimum": 1},
                }
            ),
            "channel_mapping": _array(
                _object(
                    {
                        "model_input_index": INDEX,
                        "model_channel": {"type": "string", "minLength": 1, "maxLength": 128},
                        "source_channel": {"type": "integer", "minimum": 0, "maximum": 255},
                    }
                ),
                1,
                32,
            ),
            "scale": {
                "oneOf": [
                    _object({"mode": {"const": "source"}}),
                    _object(
                        {
                            "mode": {"const": "override"},
                            "scale_yx": _array(
                                {"type": "number", "minimum": 1e-12, "maximum": 1e12}, 2, 2
                            ),
                            "scale_unit": {"enum": ["pixel", "nm", "um", "mm", "m"]},
                            "declaration": TEXT,
                        }
                    ),
                ]
            },
            "postprocessing": {
                "oneOf": [
                    _object(
                        {
                            "probability_channel": {
                                "type": "integer",
                                "minimum": 0,
                                "maximum": 31,
                            },
                            "threshold": {"type": "number", "minimum": 0, "maximum": 1},
                            "method": {"const": "components"},
                            "min_size": {"type": "number", "minimum": 0, "maximum": 1e20},
                            "split_height": {"const": None},
                            "exclude_border": {"type": "boolean"},
                        },
                        ["probability_channel", "threshold", "method"],
                    ),
                    _object(
                        {
                            "probability_channel": {
                                "type": "integer",
                                "minimum": 0,
                                "maximum": 31,
                            },
                            "threshold": {"type": "number", "minimum": 0, "maximum": 1},
                            "method": {"const": "watershed"},
                            "min_size": {"type": "number", "minimum": 0, "maximum": 1e20},
                            "split_height": {"type": "number", "minimum": 1e-9, "maximum": 1e9},
                            "exclude_border": {"type": "boolean"},
                        },
                        ["probability_channel", "threshold", "method", "split_height"],
                    ),
                ]
            },
            "measurement_channels": _array(
                {"type": "integer", "minimum": 0, "maximum": 255}, 1, 32
            ),
            "display": _object(
                {
                    "source_channel": {"type": "integer", "minimum": 0, "maximum": 255},
                    "low": {"oneOf": [{"const": None}, NUMBER]},
                    "high": {"oneOf": [{"const": None}, NUMBER]},
                    "gamma": {"type": "number", "exclusiveMinimum": 0, "maximum": 100},
                    "color": {"type": "string", "pattern": "^#[0-9a-fA-F]{6}$"},
                },
                ["source_channel", "low", "high", "gamma", "color"],
            ),
            "working_bytes": MEMORY,
        }
    ),
    "model_run": _object({"preview_id": ID, "preview_sha256": SHA}),
    "describe_result": _object(BOUND),
    "morphometrics_run": _object({**BOUND, "working_bytes": MEMORY}),
    "method_list": _object(
        {"offset": INDEX, "limit": {"type": "integer", "minimum": 1, "maximum": 50}}
    ),
    "method_get": _object({"method_id": ID}),
    "method_runtime": _object({}),
    "method_preflight": _object(METHOD_BOUND),
    "method_run": _object(
        {
            **METHOD_BOUND,
            "preflight_hash": SHA,
            "mode": {"enum": ["execute", "adopt-external"]},
            "output_grant_id": ID,
        },
        [*METHOD_BOUND, "preflight_hash", "mode"],
    ),
    "method_result": _object(BOUND),
    "method_query": _object(
        {**BOUND, "offset": INDEX, "limit": {"type": "integer", "minimum": 1, "maximum": 100}}
    ),
    "annotation_reference_candidates": _object(
        {**BOUND, "offset": INDEX, "limit": {"type": "integer", "minimum": 1, "maximum": 100}},
        list(BOUND),
    ),
    "annotation_evaluation_run": _object(
        {
            **BOUND,
            "reference": _object(BOUND),
            "semantics": {"enum": ["instances", "foreground-region"]},
            "iou_thresholds": _array({"type": "number", "exclusiveMinimum": 0, "maximum": 1}, 0, 8),
            "reference_declaration": TEXT,
            "working_bytes": MEMORY,
        }
    ),
    "annotation_reference_run": _object(
        {
            **BOUND,
            "source_annotations_revision": INDEX,
            "annotation_ids": _array(ID, 1, 1000),
            "semantics": {"enum": ["instances", "foreground-region"]},
            "coverage_declaration": TEXT,
            "working_bytes": MEMORY,
        }
    ),
    "annotation_evaluation_get": _object(
        {
            **BOUND,
            "table": {
                "enum": [
                    "summary",
                    "matches",
                    "changed_matches",
                    "unmatched_reference",
                    "unmatched_prediction",
                    "locate",
                ]
            },
            "threshold_index": INDEX,
            "offset": INDEX,
            "limit": {"type": "integer", "minimum": 1, "maximum": 100},
            "role": {"enum": ["prediction", "reference"]},
            "label": LABEL,
        },
        list(BOUND),
    ),
    "spatial_distance_run": _object(
        {
            **BOUND,
            "compartment": _object(BOUND),
            "boundary": _object(BOUND),
            "band_edges": _array(NUMBER, 2, 33),
            "exclude_crop_border": {"type": "boolean"},
            "control": TEXT,
            "boundary_coverage": TEXT,
            "working_bytes": MEMORY,
        }
    ),
    "perinuclear_run": _object(
        {
            **BOUND,
            "signal_channel": {"type": "integer", "minimum": 0, "maximum": 255},
            "radius_px": {"type": "number", "exclusiveMinimum": 0, "maximum": 128},
            "radius_um": {"type": "number", "exclusiveMinimum": 0, "maximum": 1e9},
            "background_offset": {"type": "number", "minimum": 0, "maximum": 1e30},
            "min_adjusted_ring_mean": {"type": "number", "exclusiveMinimum": 0, "maximum": 1e30},
            "working_bytes": MEMORY,
            "control": TEXT,
        },
        [*BOUND, "signal_channel", "working_bytes", "control"],
    ),
    "correction_info": _object({**BOUND, "label": LABEL, "plane": PLANE, "index": INDEX}, BOUND),
    "correct_result": _object(
        {**BOUND, "operations": _array({"oneOf": CORRECTIONS}, 1, 64), "working_bytes": MEMORY},
        [*BOUND, "operations"],
    ),
    "roi_add": _object(
        {
            **BOUND,
            "working_bytes": MEMORY,
            "measurement_channels": _array(INDEX, 0, 256),
            "roi": _object(
                {
                    "annotation_id": TEXT,
                    "plane": PLANE,
                    "index": INDEX,
                    "points": POINTS,
                    "slab_start": INDEX,
                    "slab_stop_exclusive": INDEX,
                },
                ["annotation_id", "plane", "index", "points"],
            ),
        },
        [*BOUND, "roi", "measurement_channels"],
    ),
    "puncta_run": _object(
        {
            **SOURCE,
            "output": {"enum": ["centers"]},
            "expected_preview_sha256": SHA,
            "sigma": NUMBER,
            "response_threshold": NUMBER,
            "raw_threshold": NUMBER,
            "minimum_distance": NUMBER,
            "aperture_radius": NUMBER,
            "exclude_border": {"type": "boolean"},
            "control": TEXT,
            "working_bytes": MEMORY,
        },
        [
            "source_id",
            "sigma",
            "response_threshold",
            "raw_threshold",
            "minimum_distance",
            "aperture_radius",
            "exclude_border",
            "control",
        ],
    ),
    "associate_results": _object(
        {
            "nuclei": _object(BOUND),
            "cells": _object(BOUND),
            "roles": _object({"nuclei": TEXT, "cells": TEXT}),
            "control": TEXT,
            "measurement_channels": _array(INDEX, 0, 256),
            "working_bytes": MEMORY,
        },
        ["nuclei", "cells", "roles", "control"],
    ),
    "colocalisation_run": _object(
        {
            **SOURCE,
            "first_channel": INDEX,
            "second_channel": INDEX,
            "threshold_first": NUMBER,
            "threshold_second": NUMBER,
            "control": TEXT,
            "working_bytes": MEMORY,
        },
        [
            "source_id",
            "first_channel",
            "second_channel",
            "threshold_first",
            "threshold_second",
            "control",
        ],
    ),
    "track_results": _object(
        {
            "frames": _array(
                {
                    "oneOf": [
                        _object({**BOUND, "time_s": NUMBER}),
                        _object({"frame_id": TEXT, "time_s": NUMBER, "missing_reason": TEXT}),
                    ]
                },
                2,
                1000,
            ),
            "time_declaration": TEXT,
            "max_distance": NUMBER,
            "max_gap_frames": INDEX,
            "ambiguity_distance": NUMBER,
            "distance_mode": {"enum": ["fixed", "time-aware"]},
            "max_speed": NUMBER,
            "max_gap_seconds": NUMBER,
            "registration": _object(
                {
                    "method": {"enum": ["none", "translation"]},
                    "upsample_factor": INDEX,
                    "min_normalized_correlation": NUMBER,
                },
                ["method"],
            ),
            "working_bytes": MEMORY,
        },
        ["frames", "time_declaration"],
    ),
    "spotiflow_object_counts": _object(
        {
            **BOUND,
            "source_id": ID,
            "source_sha256": SHA,
            "table_sha256": SHA,
            "review_sha256": SHA,
            "offset": INDEX,
            "limit": {"type": "integer", "minimum": 1, "maximum": 100},
        },
        [
            "result_id",
            "revision_hash",
            "source_id",
            "source_sha256",
            "table_sha256",
            "review_sha256",
            "offset",
            "limit",
        ],
    ),
    "organoidtracker_links": _object(
        {
            "source_id": ID,
            "source_sha256": SHA,
            "graph_id": ID,
            "graph_sha256": SHA,
            "review_history_sha256": SHA,
            "filter": {"enum": ["all", "branch", "low-marginal", "gap"]},
            "marginal_below": {"type": "number", "minimum": 0, "maximum": 1},
            "source_t": INDEX,
            "offset": INDEX,
            "limit": {"type": "integer", "minimum": 1, "maximum": 100},
        },
        ["source_id", "source_sha256", "graph_id", "graph_sha256", "filter", "offset", "limit"],
    ),
    "tracking_result": _object(
        {
            **BOUND,
            "table": {"enum": ["tracks", "intervals"]},
            "offset": INDEX,
            "limit": {"type": "integer", "minimum": 1, "maximum": 100},
        },
        list(BOUND),
    ),
    "correct_tracks": _object(
        {
            **BOUND,
            "changes": _array(
                _object(
                    {
                        "op": {"enum": ["add", "remove"]},
                        "source_frame_id": TEXT,
                        "source_label": TEXT,
                        "target_frame_id": TEXT,
                        "target_label": TEXT,
                        "identity_uncertain": {"type": "boolean"},
                    },
                    ["op", "source_frame_id", "source_label", "target_frame_id", "target_label"],
                ),
                1,
                64,
            ),
        }
    ),
    "population_query": _object(
        {
            **BOUND,
            "x_metric": TEXT,
            "y_metric": TEXT,
            "filters": _array(
                _object({"metric": TEXT, "min": NUMBER, "max": NUMBER}, ["metric"]), 0, 32
            ),
            "sort": _object({"metric": TEXT, "direction": {"enum": ["asc", "desc"]}}),
            "offset": INDEX,
            "limit": {"type": "integer", "minimum": 1, "maximum": 200},
            "plot_limit": {"type": "integer", "minimum": 1, "maximum": 2000},
            "bins": {"type": "integer", "minimum": 1, "maximum": 64},
            "selected_label": LABEL,
        },
        BOUND,
    ),
    "population_locate": _object({**BOUND, "label": LABEL}),
    "large_components_preflight": _object(
        {
            **SOURCE,
            "segmentation": {
                "type": "object",
                "additionalProperties": False,
                "required": ["threshold"],
                "properties": {
                    "method": {"const": "components"},
                    "threshold": NUMBER,
                    "polarity": {"enum": ["bright", "dark"]},
                    "min_size": NUMBER,
                    "exclude_border": {"type": "boolean"},
                },
            },
            "working_bytes": MEMORY,
        },
        ["source_id", "segmentation"],
    ),
    "large_result_view": _object(
        {
            **BOUND,
            "region": _object({"x": INDEX, "y": INDEX, "width": INDEX, "height": INDEX}),
            "max_edge": {"type": "integer", "minimum": 64, "maximum": 1024},
            "labels": {"type": "boolean"},
        },
        BOUND,
    ),
    "large_result_pick": _object(
        {**BOUND, "u": INDEX, "v": INDEX, "axis": {"const": "z"}, "index": {"const": 0}},
        [*BOUND, "u", "v"],
    ),
    "large_result_locate": _object({**BOUND, "label": LABEL}),
    "large_result_delete": _object({**BOUND, "label": LABEL}),
}
REQUESTS["large_components_run"] = copy.deepcopy(REQUESTS["large_components_preflight"])
# Named native contracts. Preview computation is a durable task even when no
# scientific result is published; mutation flags alone do not describe execution.
WORKFLOW_BINDING = {
    "workflow_id": ID,
    "workflow_revision": {"type": "integer", "minimum": 1, "maximum": 2**31 - 1},
    "definition_sha256": SHA,
    "source_id": ID,
    "source_sha256": SHA,
    "selection": SELECTION,
}
EXPLORATION_SOURCE = {"source_id": ID, "source_sha256": SHA}
CONFIGURATION = _object({"threshold": NUMBER, "min_size": NUMBER}, ["threshold"])
DESCRIPTOR = _object(
    {
        "id": TEXT,
        "label": TEXT,
        "unit": TEXT,
        "kind": TEXT,
        "channel": TEXT,
        "statistic": TEXT,
        "compartment": TEXT,
    },
    ["id", "label", "unit"],
)
GATE = _object(
    {
        "kind": {"enum": ["rectangle", "polygon"]},
        **{f"{axis}_metric": TEXT for axis in ("x", "y")},
        **{f"{axis}_transform": {"enum": ["linear", "log10"]} for axis in ("x", "y")},
        **{f"{axis}_descriptor": DESCRIPTOR for axis in ("x", "y")},
        "edge_policy": {"const": "include"},
        "bounds": _array(NUMBER, 4, 4),
        "vertices": _array(_array(NUMBER, 2, 2), 3, 64),
    },
    ["kind", "x_metric", "y_metric"],
)
REQUESTS.update(
    {
        "workflow_list": _object({}),
        "workflow_get": _object({"workflow_id": ID}),
        "workflow_preflight": _object(WORKFLOW_BINDING),
        "workflow_preview": _object({**WORKFLOW_BINDING, "target_node_id": TEXT}),
        "workflow_run": _object(WORKFLOW_BINDING),
        "workflow_status": _object({"run_id": ID}),
        "exploration_list": _object(EXPLORATION_SOURCE),
        "exploration_get": _object({**EXPLORATION_SOURCE, "comparison_id": ID}),
        "exploration_preview": _object(
            {
                **EXPLORATION_SOURCE,
                "selection": SELECTION,
                **CONFIGURATION["properties"],
            },
            [*EXPLORATION_SOURCE, "selection", "threshold"],
        ),
        "exploration_compare": _object(
            {
                **EXPLORATION_SOURCE,
                "regions": _array(SELECTION, 1, 3),
                "configurations": _array(CONFIGURATION, 1, 3),
            }
        ),
        # The canonical native receipt representation retains exact numeric spelling.
        "exploration_run": _object({"receipt_json": TEXT}),
        "population_gate_evaluate": _object(
            {
                **BOUND,
                "gate": GATE,
                "include_centroids": {"type": "boolean"},
            },
            [*BOUND, "gate"],
        ),
        "population_group_list": _object(BOUND),
        "population_group_get": _object(
            {
                **BOUND,
                "group_id": ID,
                "include_centroids": {"type": "boolean"},
            },
            [*BOUND, "group_id"],
        ),
        "study_summary": _object(
            {
                "result_ids": _array(ID, 1, 100),
                "value": {"const": "measure"},
                "purpose": {"enum": ["reviewed", "provisional"]},
            },
            ["result_ids"],
        ),
        "intensity_catalog": _object({"result_ids": _array(ID, 1, 100)}),
        "intensity_preview": _object(
            {
                "result_ids": _array(ID, 1, 100),
                "endpoint": _object(
                    {
                        "schema": {"const": "loci.intensity-endpoint/v1"},
                        "kind": {"const": "raw-channel-intensity"},
                        "statistic": {"const": "mean"},
                        "unit": {"const": "source-intensity"},
                        "compartment": {"enum": ["object", "cell", "nuclear", "cytoplasm"]},
                    }
                ),
                "metric_ids": {
                    "type": "object",
                    "minProperties": 1,
                    "maxProperties": 100,
                    "propertyNames": ID,
                    "additionalProperties": TEXT,
                },
                "declaration": _object(
                    {name: TEXT for name in ("channel", "acquisition_context", "rationale")}
                ),
            }
        ),
        "wound_closure_preview": _object(
            {
                "frames": _array(
                    {
                        "oneOf": [
                            _object(
                                {
                                    "frame_id": {
                                        "type": "string",
                                        "minLength": 1,
                                        "maxLength": 128,
                                    },
                                    **BOUND,
                                    "selected_labels": _array(LABEL, 0, 100_000),
                                    "mask_semantics": {"const": "filled-wound-area"},
                                }
                            ),
                            _object(
                                {
                                    "frame_id": {
                                        "type": "string",
                                        "minLength": 1,
                                        "maxLength": 128,
                                    },
                                    "missing_reason": {
                                        "type": "string",
                                        "minLength": 1,
                                        "maxLength": 512,
                                    },
                                }
                            ),
                        ]
                    },
                    2,
                    1000,
                ),
                "time_s": _array({"type": "number", "minimum": -1e15, "maximum": 1e15}, 2, 1000),
                "time_unit": {"const": "s"},
                "time_declaration": TEXT,
                "specimen_id": {"type": "string", "minLength": 1, "maxLength": 256},
                "sequence_id": {"type": "string", "minLength": 1, "maxLength": 256},
                "area_declaration": TEXT,
                "grid_declaration": TEXT,
                "working_bytes": MEMORY,
            }
        ),
        "wound_closure_save": _object({"preview_id": ID, "preview_hash": SHA}),
        "wound_closure_get": _object({"report_id": ID}),
        "wound_closure_list": _object({}),
        "wound_closure_query": _object(
            {
                "preview_id": ID,
                "preview_hash": SHA,
                "report_id": ID,
                "table": {"enum": ["frames", "intervals", "inputs", "selected_labels"]},
                "frame_id": {"type": "string", "minLength": 1, "maxLength": 128},
                "offset": INDEX,
                "limit": {"type": "integer", "minimum": 1, "maximum": 100},
            },
            ["table", "offset", "limit"],
        ),
        "spatial_density_preview": _object(
            {
                "fields": _array(
                    {
                        "oneOf": [
                            _object(BOUND),
                            _object(
                                {**BOUND, "phenotype_group_id": ID, "phenotype_record_sha256": SHA}
                            ),
                        ]
                    },
                    1,
                    256,
                ),
                "phenotype_name": TEXT,
                "stratum": _object({"t": INDEX, "z": INDEX}),
                "condition_pair": _array(TEXT, 2, 2),
            },
            ["fields"],
        ),
        "spatial_density_save": _object({"preview_id": ID, "preview_hash": SHA}),
        "spatial_density_query": _object(
            {
                "preview_id": ID,
                "preview_hash": SHA,
                "report_id": ID,
                "table": {
                    "enum": [
                        "input_snapshots",
                        "field_rows",
                        "donor_rows",
                        "condition_rows",
                        "paired_rows",
                        "paired_summary",
                        "unmatched_donors",
                        "exclusion_audit",
                        "cells",
                    ]
                },
                "field_result_id": ID,
                "offset": INDEX,
                "limit": {"type": "integer", "minimum": 1, "maximum": 100},
            },
            ["table", "offset", "limit"],
        ),
        "spatial_density_get": _object({"report_id": ID}),
        "spatial_density_list": _object({}),
        "intensity_get": _object({"report_id": ID}),
        "intensity_list": _object({}),
        "task_preview_get": _object({"job_id": ID}),
    }
)
REQUESTS["exploration_run"]["properties"]["receipt_json"] = {
    "type": "string",
    "minLength": 1,
    "maxLength": 1024**2,
}
TISSUE_REQUEST = _object(
    {
        "source_id": ID,
        "source_sha256": SHA,
        "series": INDEX,
        "context_selection": _object(
            {
                **{key: INDEX for key in ("x", "y", "c", "z", "t", "level")},
                "width": {"type": "integer", "minimum": 1, "maximum": 1024},
                "height": {"type": "integer", "minimum": 1, "maximum": 1024},
            }
        ),
        "output_selection": _object(
            {
                **{key: INDEX for key in ("x", "y", "c", "z", "t", "level")},
                "width": {"type": "integer", "minimum": 1, "maximum": 1024},
                "height": {"type": "integer", "minimum": 1, "maximum": 1024},
            }
        ),
        "profile_id": {"const": "puma-tissue-cpu"},
        "profile_contract_sha256": SHA,
        "runtime_contract_sha256": SHA,
        "weights_sha256": SHA,
        "rgb_policy": {"const": "puma-first-three-samples"},
        "declared_stain": {"const": "hematoxylin-eosin"},
        "working_bytes": {"type": "integer", "minimum": 2 * 1024**3, "maximum": 8 * 1024**3},
    }
)
REQUESTS.update(
    {
        "tissue_model_profiles": _object({}),
        "tissue_model_status": TISSUE_REQUEST,
        "tissue_model_preview": TISSUE_REQUEST,
        "tissue_model_run": _object({"preview_id": ID, "preview_hash": SHA}),
    }
)

# Explicit execution membership is deliberate: a new native operation gains no
# agent authority by changing its mutates flag or joining a general dispatcher.
REQUESTS.update(agent_zoo_spec.requests())
REQUESTS[agent_zoo_spec.PROMPTS] = _object({"source_id": ID, "model_id": TEXT})
READ_ACTIONS = frozenset(
    {
        agent_zoo_spec.PROMPTS,
        "nimbus_score",
        "cell_painting_profile",
        "trackastra_compare",
        "tissue_model_profiles",
        "tissue_model_status",
        "describe_result",
        "annotation_evaluation_get",
        "annotation_reference_candidates",
        "method_list",
        "method_get",
        "method_runtime",
        "method_preflight",
        "method_result",
        "method_query",
        "correction_info",
        "spotiflow_object_counts",
        "organoidtracker_links",
        "tracking_result",
        "population_locate",
        "population_query",
        "large_components_preflight",
        "large_result_view",
        "large_result_pick",
        "large_result_locate",
        "workflow_list",
        "workflow_get",
        "workflow_preflight",
        "workflow_status",
        "exploration_list",
        "exploration_get",
        "population_gate_evaluate",
        "population_group_list",
        "population_group_get",
        "study_summary",
        "intensity_catalog",
        "intensity_preview",
        "intensity_get",
        "intensity_list",
        "wound_closure_preview",
        "wound_closure_get",
        "wound_closure_list",
        "wound_closure_query",
        "spatial_density_preview",
        "spatial_density_get",
        "spatial_density_list",
        "spatial_density_query",
        "task_preview_get",
        "experiment_observations_get",
        "cellpose_model_status",
        "model_list",
    }
)
PREVIEW_ACTIONS = frozenset(
    {
        *agent_zoo_spec.PREVIEWS,
        "workflow_preview",
        "exploration_preview",
        "exploration_compare",
        "tissue_model_preview",
        "cellpose_preview",
        "model_preview",
    }
)
PUBLICATION_ACTIONS = frozenset(
    {
        *(agent_zoo_spec.NATIVE_TASKS - agent_zoo_spec.PREVIEWS),
        "specialist_predict",
        "tissue_model_run",
        "cellpose_adopt",
        "model_run",
        "run_recipe",
        "classical_run",
        "perinuclear_run",
        "spatial_distance_run",
        "morphometrics_run",
        "annotation_evaluation_run",
        "annotation_reference_run",
        "method_run",
        "spatial_density_save",
        "wound_closure_save",
        "correct_result",
        "roi_add",
        "puncta_run",
        "associate_results",
        "colocalisation_run",
        "track_results",
        "correct_tracks",
        "large_components_run",
        "large_result_delete",
        "workflow_run",
        "exploration_run",
    }
)
TASK_ACTIONS = PREVIEW_ACTIONS | PUBLICATION_ACTIONS
ACTION_NAMES = frozenset(REQUESTS)
EXECUTION_KINDS = {
    **dict.fromkeys(READ_ACTIONS, "inspection"),
    **dict.fromkeys(PREVIEW_ACTIONS, "preview-task"),
    **dict.fromkeys(PUBLICATION_ACTIONS, "publication-task"),
}
assert set(EXECUTION_KINDS) == ACTION_NAMES
assert not READ_ACTIONS & TASK_ACTIONS


def _execution_contract(name):
    return {
        "execution_kind": EXECUTION_KINDS[name],
        "native_operation": name,
        "output_types": [
            "retained-task-preview"
            if name == "task_preview_get"
            else "native-inspection"
            if name in READ_ACTIONS
            else "task-preview"
            if name in PREVIEW_ACTIONS
            else "immutable-wound-report"
            if name == "wound_closure_save"
            else "immutable-density-report"
            if name == "spatial_density_save"
            else "immutable-result-revision"
        ],
        "cancellation": "Cancel only the exact policy/session-owned job"
        if name in TASK_ACTIONS
        else "Disposable worker CPU, memory and response bounds",
        "resource_estimate": "Native preflight; request/recipe memory budget capped by policy"
        if name in TASK_ACTIONS
        else "Policy-bounded document and measurement inspection",
    }


@cache
def _discovery_models():
    """Static public pins. No adapters or numerical libraries on startup."""
    guide = files("loci_engine").joinpath("workbench_guide.json")
    return json.loads(guide.read_text(encoding="utf-8"))["agent_models"]


def operation_catalog(*, include_model_bindings=True):
    """The static inventory omits checkpoint identities and their runtime imports."""
    models = _discovery_models() if include_model_bindings else {}
    return {
        name: {
            **value,
            **(
                {
                    "agent_execution": "read" if name in READ_ACTIONS else "task",
                    **(
                        {"agent_models": [model.copy() for model in models[name]]}
                        if name in models
                        else {}
                    ),
                    **_execution_contract(name),
                }
                if name in ACTION_NAMES
                else {}
            ),
        }
        for name, value in OPERATION_CATALOG.items()
    }


def action_guide(operation: str | None = None) -> dict[str, Any]:
    if operation is not None and operation not in REQUESTS:
        raise ValueError("Unknown discoverable research action")
    actions = []
    for name in sorted(REQUESTS if operation is None else [operation]):
        actions.append(
            {
                "operation": name,
                "summary": OPERATION_CATALOG[name]["summary"],
                "request_schema": copy.deepcopy(REQUESTS[name]),
                "execution": "bounded-read" if name in READ_ACTIONS else "durable-task",
                **_execution_contract(name),
                "side_effects": (
                    "bounded-preview-cache"
                    if name in {"spatial_density_preview", "wound_closure_preview"}
                    else "saved-comparison-receipt"
                    if name == "exploration_compare"
                    else "saved-model-preview-receipt"
                    if name in {"model_preview", "cellpose_preview", *agent_zoo_spec.PREVIEWS}
                    else "none"
                    if name in READ_ACTIONS or name in PREVIEW_ACTIONS
                    else "saved-wound-report"
                    if name == "wound_closure_save"
                    else "saved-density-report"
                    if name == "spatial_density_save"
                    else "new-result-revision"
                ),
                "permissions": [
                    "explicit-action",
                    "all-response-disclosures",
                    "every-input-source-selection",
                    *(["pinned-zoo-model-and-runtime"] if name in agent_zoo_spec.ACTIONS else []),
                    *(
                        ["pinned-saved-table-sha256"]
                        if name == "experiment_observations_get"
                        else []
                    ),
                    *(
                        [
                            "pinned-model-package-and-onnx-cpu-runtime",
                        ]
                        if name in {"model_preview", "model_run"}
                        else []
                    ),
                    *(
                        ["pinned-cellpose-sam-checkpoint-and-cpu-runtime"]
                        if name in {"cellpose_preview", "cellpose_adopt", "cellpose_model_status"}
                        else []
                    ),
                    *(
                        ["single-use-human-visual-review-approval"]
                        if name in {"model_run", "cellpose_adopt"}
                        else []
                    ),
                ],
                "revision_checks": "Every result input must match its revision hash; "
                "corrections also bind the label-array hash.",
                "retry": "Reuse the exact request key for durable tasks; "
                "use a new key for a changed request.",
                "undo": (
                    "No result adopted; retained preview may expire"
                    if name in PREVIEW_ACTIONS
                    else "Retain the immutable report; preview changed inputs as a new report."
                    if name in {"spatial_density_save", "wound_closure_save"}
                    else "Select the immutable parent result; a new result starts without review."
                    if name in TASK_ACTIONS
                    else "not-applicable"
                ),
                "resource_limit": "Policy CPU, memory and concurrency limits "
                "apply in a disposable process.",
            }
        )
    return {
        "schema": SCHEMA,
        "actions": actions,
        "coordinates": "Source selection uses zero-based x/y/c/z/t and exclusive crop ends. "
        "Editing points use local result-plane u/v voxel centres; plane indices are local. "
        "Geometry supplies physical units, including brush radius. Geometry-dependent bounds "
        "still apply, including a maximum brush radius of 512 voxels on either plane axis.",
        "correction_hash": "Read correction_info.label_sha256 before an edit. Each operation's "
        "expected_input_sha256 binds the preceding label state; one edit per request avoids "
        "guessing an intermediate hash.",
        "validation": "Structural schemas describe requests; the shared Workbench validator "
        "checks numerical, geometry and source-dependent constraints. A grant permits execution, "
        "not a scientific claim.",
    }
