"""Rebuild the input lock and audit saved native masks before reporting paired results."""

import math
from pathlib import Path

import numpy as np
from loci_engine.training_config import digest
from loci_engine.training_files import load_json, save_json, validate_directory

from scripts.qa import nuclear_size_study as study

ARMS = ("baseline", "paired")


def size_errors(choice, reference):
    """Each annotated instance contributes one diameter, including edge objects."""
    areas = np.bincount(reference.ravel())[1:]
    if not areas.size or not areas.all():
        raise ValueError("Expected contiguous positive object IDs")
    actual = float(np.median(2 * np.sqrt(areas / np.pi)))
    old = choice["baseline"]["estimate"]
    new = choice["candidate"]["diameter_px"]
    return {
        "reference_px": actual,
        "baseline": abs(math.log2(old / actual)),
        "paired": abs(math.log2((new if new is not None else old) / actual)),
    }


def read_field(folder, pin, image, ref, choice, keys, archived=None):
    rows = load_json(validate_directory(folder) / "records.json")
    changed = choice["paired_grid"] != choice["baseline"]["new"]
    roles = ARMS if changed else ("baseline",)
    if digest(rows) != pin or set(rows) != {
        f"{key}-{role}" for key in keys for role in roles
    }:
        raise ValueError("Changed or incomplete predictions")
    results = {}
    for key in keys:
        scores = {}
        for role in roles:
            name = f"{key}-{role}"
            row = rows[name]
            mask = study.grid.report.read_mask(folder / f"{name}.npz", row, image.shape)
            if (
                role == "baseline"
                and archived is not None
                and row["mask"] != archived[key]
            ):
                raise ValueError("Historical prediction mismatch")
            if ref is None:
                if row["instances"] is not None:
                    raise ValueError("Unexpected assignment on a negative control")
                scores[role] = {"prediction": row["calls"]}
            else:
                scores[role] = study.grid.report.audit.describe(
                    image, ref, mask, row["instances"], study.size.MIN_AREA
                )
        if not changed:
            scores["paired"] = scores["baseline"]
        results[key] = scores
    return {
        "changed": changed,
        "estimated": choice["candidate"]["grid_px"] is not None,
        "error": size_errors(choice, ref) if ref is not None else None,
        "metrics": results,
    }


def summarize(rows):
    available = [r for r in rows if r["estimated"]]
    summary = {
        "fields": len(rows),
        "estimated": len(available),
        "changed": sum(r["changed"] for r in rows),
    }
    if rows[0]["error"] is not None:
        for name, subset in (("error", rows), ("covered_error", available)):
            summary[name] = {
                arm: float(np.mean([r["error"][arm] for r in subset]))
                if subset
                else None
                for arm in ARMS
            }
    for key in rows[0]["metrics"]:
        summary[key] = {
            arm: study.grid.report.audit.combine([r["metrics"][key][arm] for r in rows])
            for arm in ARMS
        }
    return summary


def improved(originals, blanks, keys):
    if (
        blanks["estimated"]
        or originals["error"]["paired"] >= originals["error"]["baseline"]
    ):
        return False
    for key in keys:
        old, new = (originals[key][a] for a in ARMS)
        if any(new[k] <= old[k] for k in ("f1_50", "f1_75")) or any(
            new[k] > old[k] for k in ("mae", "split", "merge", "low_miss")
        ):
            return False
    return True


def audit(args):
    folder = validate_directory(args.output / "evaluation")
    study.fly.check(folder / "complete.json", args.digest)
    receipt = load_json(folder / "complete.json")
    cases, models, lock = study.preflight(args)
    if (
        digest(lock) != receipt["lock"]
        or digest(load_json(folder / "lock.json")) != digest(lock)
        or receipt["records"].keys() != cases.keys()
        or not 0 < receipt["peak_rss_bytes"] < study.stage.cap.LIMIT
    ):
        raise ValueError("Study identity, coverage or memory limit changed")
    archived = study.archived_masks(args)
    roster = lock["roster"]
    results = {}
    for code, info in roster.items():
        results[code] = read_field(
            folder / code,
            receipt["records"][code],
            *cases.pop(code),
            info["plan"],
            models,
            archived.get(code),
        )
        study.stage.cap.check_memory()
    groups = {r["group"] for r in roster.values()}
    sets = {name: {name} for name in groups}
    sets.update(originals=set(study.OBJECTIVES), stage2=set(study.stage.PROJECTS))
    for prefix in ("hela", "hacat"):
        sets[prefix] = {g for g in groups if g.startswith(prefix + "-")}
    summaries = {
        name: summarize([results[c] for c in roster if roster[c]["group"] in which])
        for name, which in sets.items()
    }
    report = {
        "complete": args.digest,
        "audit": study.fields.sha256(Path(__file__)),
        "fields": results,
        "groups": summaries,
        "improved": improved(summaries["originals"], summaries["new-blank"], models),
    }
    save_json(folder / "audit.json", report)
    print("Audit", digest(report))


if __name__ == "__main__":
    parser = study.parser()
    parser.add_argument("digest")
    audit(parser.parse_args())
