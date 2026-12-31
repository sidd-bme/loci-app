"""Verify assignments, source identities and readout edits before paired reporting."""

from collections import Counter, defaultdict
from pathlib import Path

import numpy as np
from loci_engine.training_config import digest
from loci_engine.training_files import load_json, save_json, validate_directory
from loci_engine.training_pixels import pixel_hash
from scipy import ndimage as ndi

from scripts.qa import compact_recovery_score as scoring
from scripts.qa import nuclei_challenge as challenge
from scripts.qa import nuclei_external_report as audit
from scripts.qa import nuclei_fields as fields
from scripts.qa import nuclei_transfer as study
from scripts.qa import nuclei_transfer_report as records


def contacts(labels):
    """All distinct unordered 8-neighbour pairs. Do not join adjacent crops."""
    pairs = set()
    for dy, dx in ((0, 1), (1, -1), (1, 0), (1, 1)):
        a = labels[: labels.shape[0] - dy, max(0, -dx) : labels.shape[1] - max(0, dx)]
        b = labels[dy:, max(0, dx) : labels.shape[1] - max(0, -dx)]
        touch = (a != 0) & (b != 0) & (a != b)
        pairs.update(
            tuple(sorted((int(i), int(j)))) for i, j in zip(a[touch], b[touch], strict=True)
        )
    return pairs


def footprints(labels):
    """Exact tight binary crops, with no rotation, reflection, filling or scaling."""
    sizes = np.bincount(labels.ravel())
    return {
        i: (pixel_hash(np.asarray(labels[box] == i, np.uint8)), int(sizes[i]))
        for i, box in enumerate(ndi.find_objects(labels), 1)
        if sizes[i] < 40
    }


def matched(row, cut=0):
    return {
        m["prediction_label"]: m["reference_label"]
        for m in row["instances"]["scores"][cut]["matches"]
    }


def paired(row, base, current, shapes, frequencies, pairs):
    tiny = set(shapes)
    most = max(frequencies.values(), default=0)
    groups = {
        "tiny": tiny,
        "repeated": {i for i, key in shapes.items() if frequencies[key] > 1},
        "modal": {i for i, key in shapes.items() if frequencies[key] == most},
    }
    for name, ids in groups.items():
        row[name] = len(ids)
    changes = {}
    for cut, suffix in enumerate(("50", "75")):
        before, after = (set(matched(r, cut).values()) for r in (base, current))
        gain, loss = after - before, before - after
        changes[suffix] = dict(gain=sorted(gain), loss=sorted(loss))
        row["gain" + suffix] = len(gain)
        row["loss" + suffix] = len(loss)
        for name, ids in groups.items():
            row[f"{name}_matched{suffix}"] = len(ids & after)
            row[f"{name}_gain{suffix}"] = len(ids & gain)
            row[f"{name}_loss{suffix}"] = len(ids & loss)
        if cut == 0:
            complete = {pair for pair in pairs if after.issuperset(pair)}
            initial = {pair for pair in pairs if before.issuperset(pair)}
            with_small = {pair for pair in pairs if tiny.intersection(pair)}
            row.update(
                contact=len(pairs),
                complete=len(complete),
                contact_gain=len(complete - initial),
                contact_loss=len(initial - complete),
                contact_tiny=len(with_small),
                complete_tiny=len(complete & with_small),
            )
            changes["contact_gain"] = sorted(complete - initial)
            changes["contact_loss"] = sorted(initial - complete)
    return changes


def edits(guided, recover, base, current):
    """Account for every ID and pixel in the candidate, including suppressed controls."""
    origins = current["origins"]
    if len(origins) != recover.max():
        raise ValueError("Missing mask origins")
    kinds = defaultdict(set)
    parent = np.zeros(len(origins) + 1, np.uint32)
    before_count = int(base["instances"]["prediction_count"])
    for new, (kind, old) in enumerate(origins, 1):
        if (
            kind not in {"retained", "split", "peak", "supported"}
            or type(old) is not int
            or not 0 <= old <= before_count
            or bool(old) != (kind in {"retained", "split"})
        ):
            raise ValueError("Invalid mask origin")
        parent[new] = old
        kinds[kind].add(new)
    children = Counter(parent[i] for i in kinds["split"])
    remaining = {parent[i] for i in kinds["retained"]}
    kept = remaining.union(children)
    retained = np.zeros(before_count + 1, dtype=bool)
    retained[list(kept)] = True
    where = recover > 0
    if (
        len(kept) != len(kinds["retained"]) + len(children)
        or any(v != 2 for v in children.values())
        or not np.array_equal(parent[recover[where]], guided[where])
        or retained[guided[~where]].any()
    ):
        raise ValueError("Changed retained pixels, overlapping addition or incomplete split")
    before, after = matched(base), matched(current)
    removed = set(range(1, int(guided.max()) + 1)) - kept
    result = dict(
        removed=len(removed),
        removed_matched=len(removed.intersection(before)),
        divided=len(children),
        divided_matched=len(set(children).intersection(before)),
        children_matched=len(kinds["split"].intersection(after)),
    )
    for k in ("peak", "supported"):
        result[k] = len(kinds[k])
        result[k + "_matched"] = len(kinds[k].intersection(after))
    return result


def describe(image, labels, folder, code, fit, rows, shapes, frequencies):
    masks, results, deltas = {}, {}, {}
    pairs = contacts(labels)
    for mode in scoring.candidate.METHODS:
        name = f"{mode}-{fit}"
        record = rows[mode]
        mask = study.audit.read_mask(folder / name / f"{code}.npz", record)
        expected = 40 if mode == "guided" else scoring.candidate.MIN_AREA
        row = audit.describe(image, labels, mask, record["instances"], expected)
        if int(mask.max()) != row["prediction"]:
            raise ValueError("Unexpected noncontiguous prediction IDs")
        masks[mode] = mask
        base = rows["guided"]
        deltas[mode] = paired(row, base, record, shapes, frequencies, pairs)
        if mode == "recover":
            row.update(edits(masks["guided"], mask, base, record))
        results[mode] = row
    floor = masks["floor"]
    keep = np.bincount(floor.ravel()) >= 40
    keep[0] = False
    if not np.array_equal(np.where(keep, keep.cumsum(), 0)[floor], masks["guided"]):
        raise ValueError("Area-only control changed original objects")
    return results, deltas


def summarize(panel, roster, rows):
    if rows.keys() != roster.keys():
        raise ValueError("Unpaired fields")
    if panel == "kc167":
        parents, groups = audit.aggregate(roster, rows)
        groups.update({f"parent-{p}": v for p, v in parents.items()})
    else:
        plates = defaultdict(list)
        for code, info in roster.items():
            plates[info["series"]].append(rows[code])
        groups = {"all": audit.combine(list(rows.values()))}
        groups.update({f"plate-{p}": audit.combine(v) for p, v in plates.items()})
    for group in groups.values():
        for cut in ("50", "75"):
            n = group["prediction"]
            group[f"precision{cut}"] = (n - group[f"fp{cut}"]) / n if n else None
    return groups


def decision(base, result):
    def large(r):
        return r["reference"] - r["fn50"] - r["tiny_matched50"]

    return dict(
        tiny=result["tiny_matched50"] > base["tiny_matched50"],
        contact=result["complete"] > base["complete"],
        large=large(result) >= large(base),
        close=result["both"] >= base["both"],
        precision=result["precision50"] is not None
        and base["precision50"] is not None
        and result["precision50"] >= base["precision50"],
        f1_50=result["f1_50"] >= base["f1_50"],
        f1_75=result["f1_75"] >= base["f1_75"],
        mae=result["mae"] <= base["mae"],
    )


def verified(fits, external, previous, folder, pin):
    validate_directory(folder)
    complete = load_json(folder / "complete.json")
    lock = load_json(folder / "lock.json")
    if (
        digest(complete) != pin
        or digest(lock) != complete["lock_sha256"]
        or set(complete["scores"]) != set(scoring.PANELS)
        or scoring.identity(fits, external, previous, folder)[1] != lock
    ):
        raise ValueError("Missing panel or changed evidence")
    return lock, complete


def report(fits, external, previous, folder, pin):
    lock, complete = verified(fits, external, previous, folder, pin)
    out = folder / "summary"
    out.mkdir(mode=0o700)
    stats, changes, checks, footprints_by_panel, table = {}, {}, {}, {}, []
    for panel, root in zip(scoring.PANELS, (fits, external), strict=True):
        roster = lock["roster"][panel]
        pins = complete["scores"][panel]
        keys = [f"{m}-{k}" for k in scoring.prior.KEYS for m in scoring.candidate.METHODS]
        if set(pins) != set(keys):
            raise ValueError("Unexpected model roster")
        controls = scoring.controls(root, panel, roster)
        saved = records.read_scores(folder / panel, pins, set(roster))
        inputs = (panel, external, previous, roster)
        shapes = {c: footprints(y) for c, _, y in scoring.panel(*inputs)}
        freq = Counter(shape for field in shapes.values() for shape in field.values())
        if sum(freq.values()) != (129 if panel == "aitslab" else 176):
            raise ValueError("Unexpected tiny inventory")
        footprints_by_panel[panel] = [
            dict(sha256=sha, area_px2=size, copies=n) for (sha, size), n in freq.most_common()
        ]
        results = {k: {} for k in keys}
        changes[panel] = {}
        for code, image, labels in scoring.panel(*inputs):
            changes[panel][code] = {}
            for fit in scoring.prior.KEYS:
                base = saved[f"guided-{fit}"][code]
                old = controls[fit][code]
                if any(base[k] != old[k] for k in ("instances", "prediction_sha256")):
                    raise ValueError("Guided replay differs from archived control")
                rows = {m: saved[f"{m}-{fit}"][code] for m in scoring.candidate.METHODS}
                metrics, delta = describe(
                    image, labels, folder / panel, code, fit, rows, shapes[code], freq
                )
                changes[panel][code][fit] = delta
                for mode, values in metrics.items():
                    method = f"{mode}-{fit}"
                    results[method][code] = values
                    table.append(dict(panel=panel, code=code, method=method, **values))
            challenge.check_memory()
        stats[panel] = {m: summarize(panel, roster, results[m]) for m in keys}
        checks[panel] = {
            k: decision(stats[panel][f"guided-{k}"]["all"], stats[panel][f"recover-{k}"]["all"])
            for k in scoring.prior.KEYS
        }
    save_json(out / "changes.json", changes)
    # Only the candidate has a provenance for additions and removals. Keep absent
    # values blank in the CSV rather than inventing zeros for either control.
    table[0] = dict.fromkeys(k for row in table for k in row) | table[0]
    receipt = dict(
        complete_sha256=pin,
        script_sha256=fields.sha256(Path(__file__)),
        changes_sha256=fields.sha256(out / "changes.json"),
        fields_sha256=audit.write_table(out / "fields.csv", table),
        stats=stats,
        footprints=footprints_by_panel,
        checks=checks,
        advance=all(all(c.values()) for panel in checks.values() for c in panel.values()),
    )
    save_json(out / "report.json", receipt)
    print(digest(receipt))


if __name__ == "__main__":
    cli = scoring.parser(__doc__)
    cli.add_argument("pin")
    report(**vars(cli.parse_args()))
