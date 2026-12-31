"""Preserve each recorded reaction and the original source of its reported calls."""

from __future__ import annotations

from dataclasses import dataclass, replace
from decimal import Decimal

from . import rdes_reader as reader
from . import rdml_reader
from .quantitative import integer

READER = "rdes-v1/1"
RDML = "rdml-v1.3/1"
READERS = (READER, RDML)
ROLES = ("amplification", "melting")
PAIRING = "Chosen together. Reaction labels match. RDES has no shared run ID."
COMPARISON = (
    "RDML and RDES agree on all reaction labels, coordinates and recorded values "
    "for this trace. Calls are shown as supplied. A shared run ID is unavailable."
)


def first(axes):
    return next(role for role in ROLES if role in axes)


def validate_shape(members, lengths, axes, layout=None):
    if not isinstance(axes, dict) or not axes or set(axes) - set(ROLES):
        raise ValueError("Missing or unexpected fluorescence axis")
    if "rdml" in members:
        if (
            not isinstance(layout, list)
            or len(layout) != 2
            or any(type(n) is not int for n in layout)
            or layout not in ([8, 12], [16, 24])
            or len(members) > 2
            or (set(members) - {"rdml"}) - set(axes)
        ):
            raise ValueError("Invalid RDML layout or comparison")
    elif set(members) != set(axes) or layout is not None:
        raise ValueError("Missing or unexpected fluorescence axis")
    if len(lengths) > reader.MAX_REACTIONS:
        raise ValueError("Too many fluorescence reactions")
    for size in axes.values():
        integer(size, "fluorescence trace size", 1, reader.MAX_POINTS_PER_ROW)
        if size * len(lengths) > reader.MAX_TOTAL_READINGS:
            raise ValueError("Too many fluorescence readings")
    if any(size != axes[first(axes)] for size in lengths):
        raise ValueError("Inconsistent fluorescence trace sizes")


def _key(row):
    return row.well, row.sample, row.sample_type, row.target, row.target_type, row.dye


def _align(primary, other):
    lookup = {_key(row): row for row in other.rows}
    if (
        len(primary.rows) != len(lookup)
        or len(other.rows) != len(lookup)
        or set(lookup) != {_key(row) for row in primary.rows}
    ):
        raise ValueError(
            "The files differ in wells, samples, targets, dyes or types. Open them separately."
        )
    return replace(other, rows=tuple(lookup[_key(row)] for row in primary.rows))


def _equal(a, b):
    # Avoid binary64 collapsing distinct printed values or confusing missing with zero.
    return len(a) == len(b) and all(
        x == y or (x and y and Decimal(x) == Decimal(y)) for x, y in zip(a, b, strict=True)
    )


def agreement(row, reference):
    if row.state == reference.state == "missing":
        return "both_missing"
    if row.state == "missing" and reference.state == "reported":
        return "rdes_only"
    if reference.state == "missing" and row.state == "reported":
        return "rdml_only"
    # RDML -1 is unavailable. RDES -1 denotes a failed call.
    if row.state != reference.state or not _equal(
        row.raw_call.split(";"), reference.raw_call.split(";")
    ):
        return "different"
    return "same"


@dataclass(frozen=True)
class Run:
    tables: dict[str, reader.Table | rdml_reader.Table]
    document: rdml_reader.Document | None = None
    reference: reader.Table | None = None

    @property
    def axes(self):
        return {role: len(table.axis) for role, table in self.tables.items()}

    def identity(self):
        if self.document:
            return dict(
                reader=RDML,
                axes=self.axes,
                layout=[self.document.rows, self.document.columns],
                xml_sha256=self.document.xml_sha256,
            )
        return dict(reader=READER, axes=self.axes)

    def details(self, view):
        trace = view["trace"]
        table = self.tables[trace]
        rows = table.rows
        compare = self.reference if self.reference and self.reference.role == trace else None

        def label(index):
            row = rows[index]
            reaction = dict(
                target=row.target,
                dye=row.dye,
                target_type=row.target_type,
                sample_type=row.sample_type,
                raw_call=row.raw_call,
                state=row.state,
            )
            if self.document:
                reaction.update(
                    row=None,
                    react_id=row.react_id,
                    data_index=row.data_index,
                    excluded=row.excluded,
                )
                if compare:
                    other = compare.rows[index]
                    reaction["rdes"] = dict(
                        row=other.row,
                        state=other.state,
                        raw_call=other.raw_call,
                        agreement=agreement(row, other),
                    )
            else:
                reaction["row"] = row.row
            return dict(
                well_id=row.well,
                sample=row.sample,
                timestamp="",
                summary_row=None,
                spectrum_row=None,
                reported_overview=None,
                length=len(table.axis),
                reaction=reaction,
            )

        def detail(index):
            row = rows[index]
            return dict(
                **label(index),
                basis=None,
                calibration=[],
                calculated=[],
                reported=[],
                points=[
                    [x, y, position]
                    for position, (x, y) in enumerate(
                        zip(table.axis, row.values, strict=True), 1 if self.document else 8
                    )
                ],
                raw_values=row.raw_values,
            )

        info = dict(axes=self.axes, raw_axis=table.raw_axis, pairing=None)
        if self.document:
            info["rdml"] = dict(
                rows=self.document.rows,
                columns=self.document.columns,
                xml_sha256=self.document.xml_sha256,
                comparison=self.reference.role if self.reference else None,
            )
            if compare:
                info["pairing"] = COMPARISON
        elif len(self.tables) == 2:
            info["pairing"] = PAIRING
        return dict(
            rdes=info,
            readings=[label(i) for i in range(len(rows))],
            current=detail(view["reading"]),
            comparison=None if view["compare"] is None else detail(view["compare"]),
        )


def assemble(tables):
    if "rdml" in tables:
        document = tables["rdml"]
        if len(tables) == 1:
            return Run(document.tables, document)
        role = next(role for role in tables if role != "rdml")
        if role not in document.tables:
            raise ValueError(
                "Choose an RDES trace recorded in this RDML file, or open them separately."
            )
        primary = document.tables[role]
        reference = _align(primary, tables[role])
        if not _equal(primary.raw_axis, reference.raw_axis) or any(
            not _equal(row.raw_values, other.raw_values)
            for row, other in zip(primary.rows, reference.rows, strict=True)
        ):
            raise ValueError(
                "The recorded positions or fluorescence values differ. Open the files separately."
            )
        return Run(document.tables, document, reference)
    if set(tables) - set(ROLES):
        raise ValueError("Choose RDES files separately from other instrument exports.")
    if len(tables) == 1:
        return Run(tables)
    reference, other = (tables[role] for role in ROLES)
    return Run({"amplification": reference, "melting": _align(reference, other)})
