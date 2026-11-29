"""Source-level study design declarations. Null denotes an unassigned value."""

import math
from decimal import Decimal, InvalidOperation

from .study_analysis import _text

SCHEMA = "loci.study-design/v1"
FIELDS = (
    "field",
    "tissue_section",
    "biological_unit_id",
    "biological_unit_type",
    "treatment",
    "dose",
    "dose_unit",
    "time",
    "time_unit",
    "technical_replicate_id",
)
QUANTITIES = ("dose", "time")


def _quantity(value, key):
    try:
        declared = Decimal(str(value))
        number = float(declared)
    except (ValueError, InvalidOperation):
        raise ValueError(f"{key} must be a finite number") from None
    if not math.isfinite(number) or Decimal(str(number)) != declared:
        raise ValueError(f"{key} requires a finite number representable without precision loss")
    # A shortest floating-point decimal can print the input integer even when
    # its actual binary64 value is a different integer.
    if number.is_integer() and Decimal.from_float(number) != declared:
        raise ValueError(f"{key} requires an integer exactly representable in the desktop")
    # JSON.stringify emits ordinary integral values without a decimal point.
    # Keep preview hashes stable across the desktop JavaScript round trip.
    return int(declared) if number.is_integer() and abs(number) < 1e21 else number


def validate(data):
    if not isinstance(data, dict) or set(data) != {"schema", *FIELDS} or data["schema"] != SCHEMA:
        raise ValueError("Invalid study design declaration")
    for key in FIELDS:
        value = data[key]
        if value is None:
            continue
        if key in QUANTITIES:
            if type(value) not in (int, float) or type(value) is not type(_quantity(value, key)):
                raise ValueError(f"{key} must be a finite number")
        else:
            _text(value, key)
    for key in QUANTITIES:
        if (data[key] is None) != (data[f"{key}_unit"] is None):
            raise ValueError(f"Declare both {key} and {key}_unit, or leave both blank")
    return data


def from_csv(values):
    data = {"schema": SCHEMA, **{key: values[key] or None for key in FIELDS}}
    for key in QUANTITIES:
        if data[key] is not None:
            data[key] = _quantity(data[key], key)
    return validate(data)
