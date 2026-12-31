"""Optional within-plate differences of means over the original decimal readings."""

import csv
import io
from decimal import Decimal, Inexact, localcontext
from fractions import Fraction
from functools import lru_cache

from .plate_groups import scopes


def direction(reference):
    return ("1", "2") if reference == "2" else ("2", "1")


def _total(cells):
    # Numeric tokens are validated and bounded by the reader. Zero can have an
    # arbitrarily large written exponent. Never expand it into a denominator.
    return sum(Decimal(c.token) for c in cells if c.value)


def _difference(left, right):
    if any(c.state != "value" for c in (*left, *right)):
        return None
    # Subtract before rounding. Rounded means can hide a difference on a large
    # baseline, or introduce one when the printed decimal means are equal.
    # Both readers bound tokens to 128 characters and nonzero magnitudes to
    # normal binary64. 800 digits cover the exponent span, all written digits
    # and products by the two well counts. Require exact decimal totals.
    with localcontext() as ctx:
        ctx.prec = 800
        ctx.traps[Inexact] = True
        numerator = _total(left) * len(right) - _total(right) * len(left)
    exact = Fraction(numerator) / (len(left) * len(right))
    try:
        value = float(exact)
    except OverflowError:
        raise ValueError("The group difference exceeds the numeric range") from None
    if exact and not value:
        raise ValueError("The group difference is too small to represent")
    return value


def difference_reader(wells):
    @lru_cache(maxsize=2)
    def series(left, right):
        rows = [wells[i].cells for i in (*left, *right)]
        return tuple(
            _difference(frame[: len(left)], frame[len(left) :]) for frame in zip(*rows, strict=True)
        )

    def read(groups, reference):
        first, second = (dict(scopes(groups[i])) for i in ("1", "2"))
        result = {}
        for scope in ("all", "kept"):
            if scope not in first and scope not in second:
                continue
            a, b = (tuple(pool.get(scope, pool["all"])) for pool in (first, second))
            result[scope] = [v if reference == "2" or not v else -v for v in series(a, b)]
        return result

    return read


def difference_csv(times, reference, difference):
    out = io.StringIO(newline="")
    writer = csv.writer(out, lineterminator="\n")
    writer.writerow(("elapsed_s", "scope", "group", "reference_group", "difference"))
    for scope, values in difference.items():
        for time, value in zip(times or (None,), values, strict=True):
            writer.writerow((time, scope, *direction(reference), value))
    return out.getvalue().encode()


METHOD = (
    " The difference is the group mean minus the selected reference mean at the same round. "
    "Subtract exact means of printed decimal readings before rounding once to binary64. "
    "Kept uses all wells on a side without omissions. An incomplete set leaves a gap. "
    "The reference is user-selected. No calibration or independence is inferred."
)
