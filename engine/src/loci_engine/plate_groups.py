"""One or two explicit, disjoint well groups within a single acquisition.

The same summaries drive the time cursor, CLI and export. Leaving a well out
is a sensitivity check. Both the original group and the subset remain visible.
"""

from __future__ import annotations

import csv
import io
import math
import statistics
from fractions import Fraction
from functools import lru_cache

from .instrument_plate import Plate
from .quantitative import integer


def validate_groups(groups, count):
    if not isinstance(groups, dict) or not groups or groups.keys() - {"1", "2"}:
        raise ValueError("Choose one or two well groups")
    used = set()
    for group in groups.values():
        if not isinstance(group, dict) or set(group) != {"wells", "omit"}:
            raise ValueError("Expected well addresses and omissions for each group")
        for field in ("wells", "omit"):
            indices = group[field]
            if not isinstance(indices, list) or len(indices) > count:
                raise ValueError("Invalid well group size")
            previous = -1
            for i in indices:
                if integer(i, "well index", 0, count - 1) <= previous:
                    raise ValueError("Each well must appear once in plate order")
                previous = i
        members, omitted = set(group["wells"]), set(group["omit"])
        if not omitted < members:
            raise ValueError("Omit only wells in this group and keep at least one")
        if used & members:
            raise ValueError("A well cannot belong to both groups")
        used.update(members)


def _summary(cells):
    missing = sum(c.state == "missing" for c in cells)
    overflow = sum(c.state == "overflow" for c in cells)
    values = [c.value for c in cells if c.state == "value"]
    mean = sd = None
    if len(values) + missing + overflow != len(cells):
        raise ValueError("Unknown well reading state")
    if not missing and not overflow:
        # statistics uses exact ratios of the parsed binary64 values, including
        # for variance. Avoid loss of small differences on a large baseline.
        try:
            mean = statistics.mean(values)
            sd = statistics.stdev(values) if len(values) > 1 else None
        except OverflowError:
            raise ValueError("The spread of these readings exceeds the numeric range") from None
        if (sd == 0 and min(values) != max(values)) or (
            mean == 0 and any(values) and sum(map(Fraction, values))
        ):
            raise ValueError("The well group has a nonzero statistic too small to represent")
        if not math.isfinite(mean) or (sd is not None and not math.isfinite(sd)):
            raise ValueError("The well group has a non-finite summary")
    return {
        "numeric": len(values),
        "missing": missing,
        "overflow": overflow,
        "mean": mean,
        "sample_sd": sd,
    }


def scopes(group):
    yield "all", group["wells"]
    if group["omit"]:
        omitted = set(group["omit"])
        yield "kept", [i for i in group["wells"] if i not in omitted]


def group_reader(wells):
    # Bound the cache to two groups and their two subsets on one parsed plate.
    # Never hand the cached dicts to a client or retain a reference to the plate.
    @lru_cache(maxsize=4)
    def series(indices):
        columns = [wells[i].cells for i in indices]
        return tuple(_summary(row) for row in zip(*columns, strict=True))

    def read(groups):
        return {
            key: {
                scope: [row.copy() for row in series(tuple(indices))]
                for scope, indices in scopes(groups[key])
            }
            for key in sorted(groups)
        }

    return read


def group_csv(plate: Plate, groups, stats):
    out = io.StringIO(newline="")
    writer = csv.writer(out, lineterminator="\n")
    fields = ("numeric", "missing", "overflow", "mean", "sample_sd")
    writer.writerow(("group", "elapsed_s", "scope", "wells", *fields))
    for key in sorted(groups):
        for scope, indices in scopes(groups[key]):
            names = " ".join(plate.wells[i].name for i in indices)
            for t, row in zip(plate.times or (None,), stats[key][scope], strict=True):
                writer.writerow((key, t, scope, names, *(row[f] for f in fields)))
    return out.getvalue().encode()


METHOD = (
    "Descriptive statistics of instrument values within each recorded round. "
    "All includes every chosen well. Kept leaves out the indicated wells for all rounds. "
    "The mean requires a complete set of numeric readings. Sample SD uses n-1 and "
    "requires at least two readings. Missing or overflow prevents either estimate. "
    "Wells do not establish independent biological replicates. "
    "Processing and signal units unspecified. No blank correction or curve fitting. "
    "Map limits span the {map_scope}. The map and well traces show original readings. "
    "Group traces use the retained wells. Gaps mark incomplete rounds."
)
