"""Measure candidate operating points on a small training-only sample.

Model fitting, operating point selection and validation are distinct operations.
The result is a suggestion. Applying it creates a separate immutable comparison.
"""

from __future__ import annotations

from collections import defaultdict
from operator import itemgetter
from statistics import fmean

import numpy as np

from . import training_models as models
from . import training_runs as runs
from .quantitative import MAX_WORKING_BYTES
from .research_project import timestamp
from .training_config import digest, exact_keys
from .training_dataset import bound_pair, checked, seal
from .training_metrics import field_scores
from .training_pixels import decode, normalize, tiled_logits
from .training_splits import _validate_group
from .workbench import runtime_record

KIND = "training_calibration"
LEGACY_SCHEMA = "loci.cell-operating-points/v1"
SCHEMA = "loci.cell-operating-points/v2"
MAX_FIELDS = 15
OBJECTIVE = (
    "mean F1 at 0.50 + mean F1 at 0.75 − 0.25 × mean absolute count error / mean reference count"
)


def checked_calibration(record):
    if type(record) is dict and record.get("schema") == LEGACY_SCHEMA:
        return checked(record, LEGACY_SCHEMA)
    return checked(record, SCHEMA)


def sample_training_rows(rows, *, schema=SCHEMA):
    # Decoded image hashes are unique in a verified split. Reimporting the
    # same field assigns a new result ID, which v1 used for both choices.
    if schema not in (SCHEMA, LEGACY_SCHEMA):
        raise ValueError("Unsupported calibration sampling version")
    field_key = itemgetter("image_sha256" if schema == SCHEMA else "id")
    allowed = [r for r in rows if r["split"] == "train"]
    source = (
        "reviewed"
        if any(r["reference"] == "reviewed" and r["objects"] > 0 for r in allowed)
        else "teacher"
    )
    groups = defaultdict(list)
    for row in allowed:
        if row["reference"] == source:
            groups[_validate_group(row["group"])[1]].append(row)
    order = sorted(groups, key=digest)
    picks = []
    for key in order:
        items = sorted(groups[key], key=field_key)
        picks.append([items[i] for i in dict.fromkeys((0, len(items) // 2, len(items) - 1))])
    rows = [g[i] for i in range(3) for g in picks if len(g) > i][:MAX_FIELDS]
    if not any(r["objects"] for r in rows):
        positive = min(
            (r for r in allowed if r["reference"] == source and r["objects"]),
            key=field_key,
            default=None,
        )
        if positive is None:
            raise ValueError("Choose training examples that include foreground")
        rows[-1] = positive
    return rows


def grid(config):
    d = config["diameter_px"]
    areas = {config["min_area_px"], *(max(1, round(k * d * d)) for k in (0.1, 0.16, 0.24, 0.32))}
    return [(cut, area) for cut in (0.5, 0.65, 0.75, 0.85, 0.92) for area in sorted(areas)]


def _summarize(cut, area, values):
    f50, f75 = (fmean(v[k] for v in values if v[k] is not None) for k in ("f1_50", "f1_75"))
    mae = fmean(abs(v["count_delta"]) for v in values)
    count = fmean(v["reference_count"] for v in values)
    return {
        "foreground_threshold": cut,
        "min_area_px": area,
        "f1_50": f50,
        "f1_75": f75,
        "mean_absolute_count_error": mae,
        "mean_count_delta": fmean(v["count_delta"] for v in values),
        "defined_fields": sum(v["f1_50"] is not None for v in values),
        "objective": f50 + f75 - 0.25 * mae / count,
    }


def saved(wb, request):
    exact_keys(request, {"run_id"}, "Saved calibration")
    run = runs.get_run(wb.project, request["run_id"])
    records = wb.project.documents(KIND, document_id=run["id"])
    if not records:
        return {"calibration": None}
    record = checked_calibration(records[0]["data"])
    if record["run_sha256"] != run["digest"]:
        raise ValueError("Calibration belongs to a different run")
    return {"calibration": record}


def suggest(wb, request, job_id, guard):
    exact_keys(request, {"run_id", "weights_sha256"}, "Training field calibration")

    def check():
        runs._check_job(wb.project, job_id, guard)

    check()
    run, data, receipt, weights = models._context(wb, request["run_id"])
    if receipt["result"]["model"]["sha256"] != request["weights_sha256"]:
        raise ValueError("Choose this run's exact weights")
    old = saved(wb, {"run_id": run["id"]})
    if old["calibration"] is not None:
        runs.update_done(wb.project, job_id)
        return old
    config = run["plan"]["spec"]["config"]
    rows = sample_training_rows(data["split"]["rows"])
    forward = models.tile_predictor(config, weights, check=check)

    scores = {key: [] for key in grid(config)}
    for i, row in enumerate(rows):
        check()
        x, y = bound_pair(wb, data, row, check=check)
        models._require_inference_budget(config, x.shape, MAX_WORKING_BYTES)
        logits = tiled_logits(
            normalize(x, config["downsample"]), config["patch_size"], forward, check
        )
        active = None
        for cut, area in scores:
            check()
            if cut != active:
                active = cut
                instances = decode(
                    logits, {**config, "min_area_px": 1, "foreground_threshold": cut}, x.shape
                )
                sizes = np.bincount(instances.ravel())
            retained = sizes >= area
            retained[0] = False
            ids = np.cumsum(retained, dtype=np.uint32)
            ids[~retained] = 0
            scores[(cut, area)].append(field_scores(y, ids[instances], check=check))
        del x, y, logits, instances
        wb.project.update_job(job_id, expected_state="running", progress=(i + 1) / (len(rows) + 1))
    trials = sorted(
        (_summarize(cut, area, values) for (cut, area), values in scores.items()),
        key=lambda r: -r["objective"],
    )
    record = seal(
        {
            "schema": SCHEMA,
            "run_id": run["id"],
            "run_sha256": run["digest"],
            "weights_sha256": request["weights_sha256"],
            "reference": rows[0]["reference"],
            "field_ids": [row["id"] for row in rows],
            "groups": len({_validate_group(row["group"])[1] for row in rows}),
            "objective": OBJECTIVE,
            "trials": trials,
            "engine": {**runtime_record(), **models.transfer_identity(config)},
            "created_at": timestamp(),
        }
    )
    wb.project.put_document(
        KIND,
        run["id"],
        record,
        expected_revision=0,
        publication_guard=lambda: runs._validate_links(wb, data, check),
    )
    runs.update_done(wb.project, job_id)
    return {"calibration": record}
