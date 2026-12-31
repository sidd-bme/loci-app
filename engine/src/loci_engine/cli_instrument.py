"""Read instrument exports in the terminal without an Electron session."""

from pathlib import Path


def register(commands):
    from .plate_assay import UNITS

    parser = commands.add_parser(
        "instrument", help="Inspect spectra, summaries, plate readings or RDML and RDES traces"
    )
    subs = parser.add_subparsers(dest="instrument_action", required=True)
    for action, help_text in (
        ("inspect", "Read one export or an exact pair without writing a study"),
        ("list", "List the saved runs in a study without accessing their files"),
        ("add", "Link an export or exact pair to a study"),
        ("read", "Read a linked run after checking the original files"),
        ("comparison", "Show exactly what a saved plate group comparison would share"),
        ("assay-results", "Preview one page of the saved plate assay without sharing codes"),
        ("relink", "Restore all original file locations by exact contents"),
        ("export", "Export a saved view, exact tables and available figures to a new ZIP"),
        ("verify", "Replay a comparison ZIP against the linked original files"),
        ("pin", "Save a reading, comparison and optional cursor in a linked run"),
    ):
        cmd = subs.add_parser(action, help=help_text)
        if action != "inspect":
            cmd.add_argument("--project", required=True)
        if action in ("read", "pin", "relink", "export", "verify", "comparison", "assay-results"):
            cmd.add_argument("--run", required=True, help="Full run SHA-256 from instrument list")
            cmd.add_argument("--revision", type=int, required=action != "read")
        if action in ("inspect", "add", "relink"):
            cmd.add_argument(
                "files", nargs="+", help="Plate, RDML, RDES, summary or spectra export"
            )
        if action in ("inspect", "add", "read", "pin"):
            cmd.add_argument("--reading", type=int, help="Reading number, starting at 1")
            cmd.add_argument("--compare", type=int, help="Second reading number")
            cmd.add_argument("--at", help="Exact wavelength in nm")
            cmd.add_argument("--well", help="Select a recorded well, e.g. B3")
            cmd.add_argument(
                "--trace",
                choices=("amplification", "melting"),
                help="Choose a recorded RDML or RDES trace",
            )
            cmd.add_argument("--cycle", type=int, help="Exact recorded amplification cycle")
            cmd.add_argument("--temperature-c", help="Exact recorded melting temperature in °C")
            cmd.add_argument("--compare-well", help="Compare with another well")
            cmd.add_argument(
                "--signal", type=int, help="Endpoint signal number in file order, starting at 1"
            )
            cmd.add_argument(
                "--assay",
                metavar="CSV",
                help="Layout CSV (well,role,name,level,omit). Codes enter study and ZIP.",
            )
            cmd.add_argument("--unit", choices=UNITS, help="Unit of all assigned assay levels")
            cmd.add_argument(
                "--background",
                choices=("none", "mean"),
                help="Subtract the mean of retained blanks",
            )
            cmd.add_argument(
                "--weighting",
                choices=("well", "level"),
                help="Equal weight per standard well or per level",
            )
            cmd.add_argument("--seconds", type=int, help="Exact recorded elapsed seconds")
            interval = cmd.add_mutually_exclusive_group()
            interval.add_argument(
                "--interval",
                nargs=2,
                type=int,
                metavar=("START", "END"),
                help="Summarize a plate between two recorded times in seconds, inclusive",
            )
            cmd.add_argument(
                "--group",
                action="append",
                metavar="N=WELLS",
                help="Set group 1 or 2 and reset its omissions, e.g. 1=A3,B3,C3",
            )
            cmd.add_argument(
                "--omit",
                action="append",
                metavar="N=WELLS",
                help="Leave wells out alongside the complete group, e.g. 1=C3",
            )
            cmd.add_argument(
                "--reference-group",
                metavar="N",
                help="Subtract this group's mean from the other group at each recorded round",
            )
            if action in ("read", "pin"):
                cmd.add_argument(
                    "--clear-reference",
                    action="store_true",
                    help="Stop subtracting the reference and keep both groups",
                )
                interval.add_argument(
                    "--clear-interval", action="store_true", help="Remove the plate interval"
                )
                cmd.add_argument(
                    "--clear-assay",
                    action="store_true",
                    help="Remove the endpoint layout and calibration",
                )
                cmd.add_argument("--clear-compare", action="store_true", help="Remove the overlay")
                cmd.add_argument(
                    "--clear-groups", action="store_true", help="Remove all well groups"
                )
        if action == "export":
            cmd.add_argument("--output", required=True, help="New comparison ZIP outside the study")
        if action in ("export", "comparison", "assay-results"):
            cmd.add_argument("--expect-view", help="Require this saved view SHA-256")
        if action == "assay-results":
            cmd.add_argument("--offset", type=int, default=0, help="First assigned well, from zero")
            cmd.add_argument("--limit", type=int, help="Assigned wells per page (1–24, default 12)")
        if action == "verify":
            cmd.add_argument("--input", required=True, help="Loci comparison ZIP to reproduce")
            cmd.add_argument("--expect-archive", help="Check the original ZIP SHA-256 receipt")
        if action == "add":
            cmd.add_argument("--expect", help="Require the run identity from inspect")


def _well_index(plate, address):
    if not address.isascii():
        raise ValueError("Use the well label as printed, such as B3.")
    pos = next((i for i, well in enumerate(plate.wells) if well.name == address.upper()), None)
    if pos is None:
        raise ValueError("This well is outside the recorded plate. Use an address such as B3.")
    return pos


def _groups(plate, saved, args):
    clear = getattr(args, "clear_groups", False)
    if clear and (args.group or args.omit):
        raise ValueError("Choose new groups or clear them")
    groups = {} if clear else dict(saved.get("groups", {}))
    for field, entries in (("wells", args.group), ("omit", args.omit)):
        seen = set()
        for entry in entries or ():
            key, sep, addresses = entry.partition("=")
            if key not in ("1", "2") or key in seen or not sep or not addresses:
                raise ValueError("Use each group once per option, such as --group 1=A3,B3,C3")
            seen.add(key)
            indices = sorted(_well_index(plate, w.strip()) for w in addresses.split(","))
            if field == "wells":
                groups[key] = {"wells": indices, "omit": []}
            elif key not in groups:
                raise ValueError("Choose a well group before leaving out a member")
            else:
                groups[key] = {**groups[key], "omit": indices}
    return groups


def _address_selection(view, saved, args, lookup):
    if args.well is not None and args.reading is not None:
        raise ValueError("Choose either --well or --reading.")
    if args.compare_well is not None and args.compare is not None:
        raise ValueError("Choose either --compare-well or --compare.")
    if args.well is not None:
        view["reading"] = lookup(args.well)
    elif args.reading is not None:
        view["reading"] = args.reading - 1
    if getattr(args, "clear_compare", False):
        if args.compare_well is not None or args.compare is not None:
            raise ValueError("Choose another well or clear the comparison.")
        view["compare"] = None
    elif args.compare_well is not None:
        view["compare"] = lookup(args.compare_well)
    elif args.compare is not None:
        view["compare"] = args.compare - 1
    elif view["reading"] == saved["compare"]:
        view["compare"] = saved["reading"]


def _rdes_selection(run, saved, args):
    import re
    from decimal import Decimal

    if args.at is not None or args.seconds is not None:
        raise ValueError("Use --cycle or --temperature-c for recorded fluorescence.")
    if args.cycle is not None and args.temperature_c is not None:
        raise ValueError("Choose one trace at a time.")
    requested = (
        "amplification"
        if args.cycle is not None
        else "melting"
        if args.temperature_c is not None
        else None
    )
    trace = args.trace or requested or saved["trace"]
    if trace not in run.tables or (requested and requested != trace):
        raise ValueError("Choose a recorded trace with a matching cycle or temperature.")
    view = saved.copy()
    if trace != saved["trace"]:
        view.update(trace=trace, window=None, cursor=None)
    table = run.tables[trace]

    def lookup(well):
        if not well.isascii():
            raise ValueError("Use the recorded well address.")
        found = [i for i, row in enumerate(table.rows) if row.well == well.upper()]
        if len(found) > 1:
            raise ValueError(
                "Multiple reactions here. Use --reading or --compare with the reaction number."
            )
        if not found:
            raise ValueError("This well was not recorded in this file.")
        return found[0]

    _address_selection(view, saved, args, lookup)
    if requested:
        value = str(args.cycle) if args.cycle is not None else args.temperature_c
        if len(value) > 64 or not re.fullmatch(r"[0-9]+(?:\.[0-9]+)?", value):
            raise ValueError("Use a recorded cycle or a decimal temperature in °C.")
        # Match printed decimal coordinates before rounding to binary64.
        position = next(
            (i for i, x in enumerate(table.raw_axis) if Decimal(x) == Decimal(value)), None
        )
        if position is None:
            raise ValueError("No reading at that exact cycle or temperature.")
        view["cursor"] = position
        if view["window"] and not view["window"][0] <= position <= view["window"][1]:
            view["window"] = None
    return view


def _assay_selection(plate, view, args):
    import csv
    import io
    from contextlib import ExitStack

    from .file_fingerprint import open_input, signature

    options = {
        k: getattr(args, k)
        for k in ("unit", "background", "weighting")
        if getattr(args, k) is not None
    }
    if getattr(args, "clear_assay", False):
        if args.assay is not None or options:
            raise ValueError("Choose a layout or clear the assay.")
        view.pop("assay", None)
        return
    if args.assay is not None:
        path = Path(args.assay).expanduser().absolute()
        limit = 64 * 1024
        with ExitStack() as stack:
            stream, before = open_input(stack, path, limit)
            raw = stream.read(limit + 1)
            if len(raw) != before[2] or signature(path, limit) != before:
                raise ValueError("The assay layout changed during import.")
        rows = csv.reader(io.StringIO(raw.decode("utf-8-sig")), strict=True)
        wells = []
        try:
            if next(rows, None) != ["well", "role", "name", "level", "omit"]:
                raise ValueError("Use the CSV header well,role,name,level,omit.")
            for row in rows:
                if len(row) != 5 or row[4] not in ("0", "1") or len(wells) >= len(plate.wells):
                    raise ValueError("Use one row per assigned well and 0 or 1 for omit.")
                wells.append(
                    {
                        "index": _well_index(plate, row[0]),
                        "role": row[1],
                        "name": row[2],
                        "level": row[3] or None,
                        "omit": row[4] == "1",
                    }
                )
        except csv.Error as exc:
            raise ValueError("Check the layout CSV.") from exc
        view["assay"] = {
            "version": 1,
            "signal": view.get("signal", 1),
            "unit": "layout units",
            "background": "none",
            "weighting": "well",
            "wells": sorted(wells, key=lambda row: row["index"]),
        }
    if options:
        if "assay" not in view:
            raise ValueError("Supply an endpoint layout with --assay.")
        view["assay"] = {**view["assay"], **options}
    if "assay" in view and view["assay"]["signal"] != view.get("signal", 1):
        raise ValueError("Supply --assay again for this signal or use --clear-assay.")


def _plate_selection(plate, saved, args):
    if args.at is not None:
        raise ValueError("Use --seconds for a kinetic plate. --at is for wavelength.")
    view = saved.copy()
    if args.signal is not None:
        if "signal" not in view:
            raise ValueError("Choose a signal only for a SparkControl endpoint plate.")
        view["signal"] = args.signal
    _assay_selection(plate, view, args)
    groups = _groups(plate, saved, args)
    if groups:
        view["groups"] = groups
    else:
        view.pop("groups", None)
        view.pop("reference_group", None)
    if getattr(args, "clear_reference", False):
        if args.reference_group is not None:
            raise ValueError("Choose or clear the reference group")
        view.pop("reference_group", None)
    if args.reference_group is not None:
        if len(groups) != 2:
            raise ValueError("A reference requires two well groups")
        view["reference_group"] = args.reference_group
    _address_selection(view, saved, args, lambda address: _well_index(plate, address))
    if args.interval is not None or getattr(args, "clear_interval", False):
        if not plate.times:
            raise ValueError("Measure an interval on a kinetic plate.")
        if args.interval is None:
            view.pop("interval", None)
        else:
            try:
                lo, hi = (plate.times.index(t) for t in args.interval)
            except ValueError:
                raise ValueError("Choose two exact recorded elapsed times in seconds.") from None
            if lo >= hi:
                raise ValueError("The interval must end after it starts.")
            view["interval"] = [lo, hi]
    if args.seconds is not None:
        if not plate.times:
            raise ValueError("An endpoint plate has no time axis.")
        try:
            view["cursor"] = plate.times.index(args.seconds)
        except ValueError:
            raise ValueError("No measurement round was recorded at that exact time.") from None
        if view["window"] and not view["window"][0] <= view["cursor"] <= view["window"][1]:
            view["window"] = None
    return view


def _selection(data, saved, args):
    from .instrument_runs import initial_view, validate_selection

    if data.fluorescence is None and any(
        v is not None for v in (args.trace, args.cycle, args.temperature_c)
    ):
        raise ValueError("Cycle, temperature and trace selections require RDES or RDML.")
    if data.plate is not None:
        view = _plate_selection(data.plate, saved, args)
        validate_selection(data.identity, view)
        return view
    if args.interval is not None or getattr(args, "clear_interval", False):
        raise ValueError("Measure an interval on a kinetic plate.")
    if any(
        v is not None for v in (args.assay, args.unit, args.background, args.weighting)
    ) or getattr(args, "clear_assay", False):
        raise ValueError("Assay layouts require an endpoint plate.")
    if args.signal is not None:
        raise ValueError("A signal selection requires a SparkControl endpoint plate.")
    if args.reference_group is not None or getattr(args, "clear_reference", False):
        raise ValueError("A reference group requires a plate reader export")
    if args.group or args.omit or getattr(args, "clear_groups", False):
        raise ValueError("Well groups require a plate reader export")
    if data.fluorescence is not None:
        view = _rdes_selection(data.fluorescence, saved, args)
        validate_selection(data.identity, view)
        return view
    if any(v is not None for v in (args.well, args.compare_well, args.seconds)):
        raise ValueError("Well addresses and time selections require a plate export.")
    reading = saved["reading"] if args.reading is None else args.reading - 1
    view = saved.copy() if reading == saved["reading"] else initial_view()
    view["reading"] = reading
    if getattr(args, "clear_compare", False):
        if args.compare is not None:
            raise ValueError("Choose either --compare or --clear-compare.")
        view["compare"] = None
    if args.compare is not None:
        view["compare"] = args.compare - 1
    validate_selection(data.identity, view)
    if args.at is not None:
        points = data.readings[view["reading"]].points
        view["cursor"] = next((i for i, p in enumerate(points) if p[0] == args.at), None)
        if view["cursor"] is None:
            raise ValueError("That exact wavelength is absent from the selected reading.")
        if view["window"] and not view["window"][0] <= view["cursor"] <= view["window"][1]:
            view["window"] = None
    return view


def execute(args):
    from . import instrument_runs as runs
    from .research_project import ResearchProject

    action = args.instrument_action
    if getattr(args, "at", None) is not None:
        args.at = runs.reader.exact_wavelength(args.at)
    project = None if action == "inspect" else ResearchProject(args.project)
    if action in ("export", "verify"):
        from . import instrument_export

        if action == "export":
            return instrument_export.export(
                project,
                args.run,
                args.revision,
                str(Path(args.output).expanduser().absolute()),
                expected_view=args.expect_view,
            )
        return instrument_export.verify(
            project,
            args.run,
            args.revision,
            str(Path(args.input).expanduser().absolute()),
            expected_archive=args.expect_archive,
        )
    if action == "list":
        return {"runs": runs.catalog(project)}
    if action in ("inspect", "add", "relink"):
        paths = [str(Path(p).expanduser().absolute()) for p in args.files]
        if action == "relink":
            return {"runs": [runs.relink(project, args.run, args.revision, paths)]}
        data = runs.inspect(paths, expected=getattr(args, "expect", None))
        saved = runs.initial_view(data.identity)
    else:
        revision = args.revision
        if revision is None:
            revision = next(
                (r["revision"] for r in runs.catalog(project) if r["sha256"] == args.run), None
            )
        data, saved = runs.load(project, args.run, revision)
    if action in ("comparison", "assay-results"):
        from .instrument_observations import ASSAY_DEFAULT_PAGE, assay_page, plate_comparison

        digest = runs._public(data.identity, saved)["view_sha256"]
        if args.expect_view is not None and args.expect_view != digest:
            raise ValueError("The saved plate view changed. Check the run and revision.")
        pin = {
            "sha256": data.sha256,
            "revision": revision,
            "view_sha256": digest,
            "scope": "plate-assay" if action == "assay-results" else "plate-groups",
        }
        if action == "assay-results":
            from .agent_instrument import selection_identity

            limit = ASSAY_DEFAULT_PAGE if args.limit is None else args.limit
            values = assay_page(data, saved, offset=args.offset, limit=limit)
            if selection_identity(project, pin) != data.signatures:
                raise ValueError("The saved assay changed. Check the run and revision.")
        else:
            values = plate_comparison(data, saved)
        return {"instrument_view": pin, "measurements": values}
    view = _selection(data, saved, args)
    if action == "pin":
        return {"runs": [runs.save_view(project, args.run, args.revision, view, cached=data)]}
    if action == "add":
        receipt = runs.keep(project, data, view)
        # Adding the same file is idempotent. Never imply that an explicit
        # selection took effect when the study still holds a different one.
        requested = {
            key
            for key in ("groups", "reference_group", "interval", "cursor", "compare", "assay")
            if view.get(key) is not None
        }
        if any(v is not None for v in (args.well, args.reading, args.at, view["compare"])):
            requested.add("reading")
        if args.signal is not None:
            requested.add("signal")
        if any(v is not None for v in (args.trace, args.cycle, args.temperature_c)):
            requested.add("trace")
        if any(receipt["view"].get(key) != view[key] for key in requested):
            raise ValueError(
                "This run is already saved with a different selection. "
                "Use instrument list, then instrument pin --revision to update the saved view."
            )
        return {"runs": [receipt]}
    page = data.page(view)
    if data.fluorescence is not None:
        # Keep an address book for multiplex lookups, never other reactions' calls.
        for row in page["readings"]:
            row["reaction"].pop("raw_call")
            row["reaction"].pop("state")
            row["reaction"].pop("rdes", None)
            row["reaction"].pop("excluded", None)
        if args.cycle is not None or args.temperature_c is not None:
            i = view["cursor"]
            page["rdes"]["raw_axis"] = [page["rdes"]["raw_axis"][i]]
            for key in ("current", "comparison"):
                if row := page[key]:
                    row["points"] = [row["points"][i]]
                    row["raw_values"] = [row["raw_values"][i]]
        return page
    if data.plate is not None:
        # An explicit assay also includes all mapped wells and their summaries.
        # Otherwise keep CLI output bounded to the addressed wells. The full numeric
        # grid is available through the desktop and the shareable export.
        page["plate"].pop("grid")
        page["plate"].pop("limits")
        for row in page["readings"]:
            row.pop("endpoint", None)
        if "signals" in page["plate"]:
            # The desktop also displays values at other gains. A targeted CLI
            # read lists just their settings.
            page["plate"]["signals"] = data.identity["signals"]
        if "interval" in page["plate"]:
            rows = page["plate"]["interval"]
            page["plate"]["interval"] = [
                rows[i] for i in (view["reading"], view["compare"]) if i is not None
            ]
        if args.seconds is not None:
            for key in ("current", "comparison"):
                row = page[key]
                if row is not None:
                    row["cells"] = [row["cells"][view["cursor"]]]
                    row["points"] = [row["points"][view["cursor"]]]
            for series in page["plate"].get("groups", {}).values():
                for scope, stats in series.items():
                    series[scope] = [stats[view["cursor"]]]
            for scope, values in page["plate"].get("difference", {}).items():
                page["plate"]["difference"][scope] = [values[view["cursor"]]]
            page["at_seconds"] = args.seconds
        return page
    # A targeted read distinguishes a missing value at an exported wavelength
    # from an absent wavelength in a comparison on a different grid.
    if args.at is not None:
        for key in ("current", "comparison"):
            row = page[key]
            if row is not None:
                row["points"] = [p for p in row["points"] if p[0] == args.at]
        page["at_nm"] = args.at
    return page


def _saved_selection(run):
    view = run["view"]
    plate = "plate" in run["members"]
    indices = [i for i in (view["reading"], view["compare"]) if i is not None]
    if plate:
        columns = {96: 12, 384: 24}[run["count"]]
        label = "Well"
        names = [f"{chr(65 + i // columns)}{i % columns + 1}" for i in indices]
    else:
        label = "Reading"
        names = [str(i + 1) for i in indices]
    text = label + ("s " if len(names) == 2 else " ") + " and ".join(names)
    if view["cursor"] is not None:
        text += f", {'round' if plate else 'point'} {view['cursor'] + 1}"
    if "interval" in view:
        lo, hi = view["interval"]
        text += f", interval rounds {lo + 1}–{hi + 1}"
    if "trace" in view:
        text += ", " + view["trace"]
    if "signal" in view:
        n = view["signal"]
        text += f", signal {n} ({_optics(run['signals'][n - 1])})"
    if assay := view.get("assay"):
        text += f", {len(assay['wells'])} assigned wells (codes included in ZIP)"
    if groups := view.get("groups"):
        text += ", 1 group" if len(groups) == 1 else ", 2 groups"
    if "reference_group" in view:
        text += f", reference Group {view['reference_group']}"
    return text


def _optics(settings):
    if "gain" in settings:
        return (
            f"Ex {settings['excitation_nm']} nm, Em {settings['emission_nm']} nm, "
            f"gain {settings['gain']}"
        )
    return f"Absorbance at {settings['wavelength_nm']} nm"


def _display_rdes(result, section, lines):
    from .terminal import safe_text

    def call(item):
        return {
            "failed": "Calculation failed",
            "missing": "Missing",
            "unavailable": "Unavailable",
        }.get(item["state"], item["raw_call"])

    info = result["rdes"]
    amp = result["view"]["trace"] == "amplification"
    if info["pairing"]:
        lines.append(info["pairing"])
    lines.append(f"{len(result['readings'])} reactions, {result['view']['trace']}")
    for key, index in (("current", "reading"), ("comparison", "compare")):
        record = result[key]
        if record is None:
            continue
        r = record["reaction"]
        number = result["view"][index] + 1
        lines.append(
            f"{number}. {record['well_id']}  {safe_text(record['sample'])} ({r['sample_type']})  "
            f"{safe_text(r['target'])} ({r['target_type']})  {safe_text(r['dye'])}"
        )
        name = "Cq" if amp else "Tm (°C)"
        if "rdml" in info:
            status = "  EXCLUDED in RDML" if r["excluded"] else ""
            lines.append(
                f"RDML {name}  {call(r)}  (react {r['react_id']}, data {r['data_index']}){status}"
            )
            if other := r.get("rdes"):
                agreement = {
                    "different": "Different",
                    "same": "Same",
                    "rdes_only": "RDES only",
                    "rdml_only": "RDML only",
                    "both_missing": "Both missing",
                }[other["agreement"]]
                lines.append(
                    f"RDES {name}  {call(other)}  (line {other['row']}, column 7)  {agreement}"
                )
        else:
            lines.append(f"Reported {name}  {call(r)}  (line {r['row']}, column 7)")
        section(
            "Recorded fluorescence",
            [
                "Cycle" if amp else "Temperature (°C)",
                "Fluorescence",
                "Point" if "rdml" in info else "Column",
            ],
            [
                (x, token or "Missing", point[2])
                for x, token, point in zip(
                    info["raw_axis"], record["raw_values"], record["points"], strict=True
                )
            ],
        )


def _display_comparison(result, section, lines):
    pin, data = result["instrument_view"], result["measurements"]
    assay = pin["scope"] == "plate-assay"
    elapsed = data.get("elapsed_s")
    time = f"{elapsed} s (round {data['round']})" if elapsed is not None else "Endpoint"
    lines.extend(
        [
            "Saved endpoint assay" if assay else f"Saved plate comparison, {time}",
            f"Run {pin['sha256']}, revision {pin['revision']}",
            f"View {pin['view_sha256']}",
        ]
    )
    settings = data["optics"]
    optics = (
        f"Fluorescence, Ex {settings['excitation_nm']} nm, Em {settings['emission_nm']} nm, "
        f"{settings['direction']}"
        if "direction" in settings and "gain" not in settings
        else _optics(settings)
    )
    multi = data["signal_index"] is not None
    signal = f"Signal {data['signal_index']}, " if multi else ""
    lines.append(f"{signal}{optics}, units unspecified")
    if data["orientation_warning"]:
        lines.append("Check the original plate orientation before using these values.")
    if assay:
        page = data["paging"]
        lines.append(
            f"Levels in {data['level_unit']}, background {data['background']}, "
            f"weight per {data['weighting']}. "
            f"{data['omitted']} omitted across {page['total']} assigned wells."
        )
        if fit := data["fit"]:
            lines.append(f"Slope {fit['slope']}, intercept {fit['intercept']}, RMSE {fit['rmse']}.")
        else:
            lines.append("Fit unavailable.")
        fields = [
            "well",
            "role",
            "level",
            "state",
            "value",
            "response",
            "status",
            "estimate",
            "predicted",
            "residual",
            "line",
            "column",
        ]
        section(
            "Assigned wells",
            [key.title() for key in fields],
            [tuple(row[key] for key in fields) for row in data["rows"]],
        )
        if page["has_more"]:
            lines.append(f"Next page with --offset {page['next_offset']}")
        return
    section(
        "Recorded readings",
        ["Group", "Well", "Kept", "Reading", "Line", "Column"] + (["Time (ms)"] if multi else []),
        [
            (
                key,
                cell["well"],
                "No" if cell["omitted"] else "Yes",
                cell["raw"] or cell["status"],
                cell["line"],
                cell["column"],
                *([cell.get("time_ms")] if multi else []),
            )
            for key, group in data["groups"].items()
            for cell in group["wells"]
        ],
    )
    first, second = data["group"], data["reference_group"]
    left, right = (data["groups"][i] for i in (first, second))
    section(
        f"Group {first} minus Group {second}",
        ["Wells", f"Group {first} mean", f"Group {second} mean", "Difference"],
        [
            (
                scope.title(),
                left.get(scope, left["all"])["mean"],
                right.get(scope, right["all"])["mean"],
                value,
            )
            for scope, value in data["difference"].items()
        ],
    )
    all_wells, kept = data["difference"]["all"], data["difference"].get("kept")
    if (
        all_wells is not None
        and kept is not None
        and (all_wells < 0 < kept or kept < 0 < all_wells)
    ):
        lines.append("The difference changes sign when the marked wells are left out.")
    lines.append("Biological replicate counts are unknown.")
    lines.append(
        ("Full traces withheld." if elapsed is not None else "No time course recorded.")
        + " No linked spectrum."
    )


def display(result, section, lines):
    if "instrument_view" in result:
        return _display_comparison(result, section, lines)
    if "archive_sha256" in result:
        replay = result["action"] == "verify"
        action = "Reproduced" if replay else "Exported"
        lines.extend(
            [
                f"{action} comparison for run {result['sha256']}",
                f"View {result['view_sha256']}",
                ("Declared archive revision " if replay else "Saved revision ")
                + str(result["revision"]),
                f"ZIP SHA-256 {result['archive_sha256']}",
                ", ".join(result["files"]),
            ]
        )
        if replay:
            match = "matches" if result["matches_saved_view"] else "differs from"
            lines.append(f"View {match} saved revision {result['current_revision']}.")
            if result["receipt_matched"]:
                lines.append("ZIP matches the supplied export receipt.")
        if result["figure_omitted"]:
            lines.append(result["figure_omitted"])
        return
    if "runs" in result:
        for run in result["runs"]:
            lines.extend(
                [
                    f"Run {run['sha256']}",
                    f"Revision {run['revision']}, {run['count']} "
                    + ("wells, " if "plate" in run["members"] else "readings, ")
                    + ", ".join(run["members"]),
                    _saved_selection(run),
                    "",
                ]
            )
        if not result["runs"]:
            lines.append("No saved instrument runs.")
        return
    plate = result.get("plate")
    lines.append(f"Run {result['sha256']}")
    if "rdes" in result:
        return _display_rdes(result, section, lines)
    if plate:
        settings = plate["settings"]
        signal = plate["signal"]
        if "signals" in plate:
            n = result["view"]["signal"]
            signal = f"signal {n} of {len(plate['signals'])}, {_optics(settings)}"
        elif settings.get("wavelength_nm"):
            signal += f" at {settings['wavelength_nm']} nm"
        elif settings.get("excitation_nm") and settings.get("emission_nm"):
            signal += f" ({settings['excitation_nm']}/{settings['emission_nm']} nm)"
        lines.extend(
            [
                f"{plate['rows']} × {plate['columns']} plate, {signal}. Unit unspecified.",
                *plate["warnings"],
                "",
            ]
        )
        if "signals" in plate:
            section(
                "Available signals in file order",
                ["Number", "Settings"],
                [(i, _optics(settings)) for i, settings in enumerate(plate["signals"], 1)],
            )
        if "assay" in plate:
            assay, config = plate["assay"], result["view"]["assay"]
            lines.append(
                f"Endpoint assay ({config['unit']}), background {config['background']}, "
                f"equal weight per {config['weighting']}. ZIP includes assigned codes."
            )
            if assay["problem"]:
                lines.append(assay["problem"])
            else:
                fit = assay["fit"]
                lines.append(
                    f"Slope {fit['slope']}, intercept {fit['intercept']}, RMSE {fit['rmse']}. "
                    f"Standard span {fit['low']}–{fit['high']}."
                )
            section(
                "Assigned wells",
                [
                    "Well",
                    "Role",
                    "Code",
                    "Level",
                    "Reading",
                    "Response",
                    "Residual",
                    "Estimate",
                    "Status",
                ],
                [
                    (
                        r["well"],
                        r["role"],
                        r["name"],
                        r["level"],
                        r["raw"] or r["state"],
                        r["response"],
                        r["residual"],
                        r["estimate"],
                        r["status"],
                    )
                    for r in assay["rows"]
                ],
            )
            if assay["specimens"]:
                section(
                    "Specimen estimates",
                    ["Code", "Kept wells", "In range", "Mean", "Sample SD"],
                    [
                        (r["name"], r["kept"], r["in_range"], r["mean"], r["sample_sd"])
                        for r in assay["specimens"]
                    ],
                )
        if "interval" in plate:
            rows = plate["interval"]
            a = rows[0]
            section(
                f"Interval {a['start_s']}–{a['end_s']} s ({a['rounds']} recorded rounds)",
                [
                    "Well",
                    "First",
                    "Last",
                    "Change",
                    "Area (signal × s)",
                    "Time mean",
                    "Missing",
                    "Overflow",
                ],
                [
                    (
                        r["well"],
                        r["start_reading"] or "Missing",
                        r["end_reading"] or "Missing",
                        r["change"],
                        r["area_signal_s"],
                        r["time_mean"],
                        r["missing"],
                        r["overflow"],
                    )
                    for r in rows
                ],
            )
            lines.append(
                "Change is last minus first. Area and time mean use trapezoids "
                "and require all readings."
            )
        if "groups" in plate:
            from .plate_groups import scopes

            times = [result["at_seconds"]] if "at_seconds" in result else plate["times"] or [None]
            for group, series in plate["groups"].items():
                for scope, indices in scopes(result["view"]["groups"][group]):
                    names = ", ".join(result["readings"][i]["sample"] for i in indices)
                    section(
                        f"Group {group} ({scope})  {names}",
                        ["Elapsed (s)", "Numeric", "Missing", "Overflow", "Mean", "Sample SD"],
                        [
                            (
                                "Endpoint" if t is None else t,
                                row["numeric"],
                                row["missing"],
                                row["overflow"],
                                row["mean"],
                                row["sample_sd"],
                            )
                            for t, row in zip(times, series[scope], strict=True)
                        ],
                    )
            if "difference" in plate:
                from .plate_difference import direction

                group, reference = direction(result["view"]["reference_group"])
                difference = plate["difference"]
                section(
                    f"Mean difference, Group {group} minus Group {reference}",
                    ["Elapsed (s)", *(key.title() for key in difference)],
                    [
                        ("Endpoint" if t is None else t, *values)
                        for t, *values in zip(times, *difference.values(), strict=True)
                    ],
                )
    else:
        lines.extend([f"{len(result['readings'])} readings", ""])
    for name in ("current", "comparison"):
        record = result[name]
        if record is None:
            continue
        index = result["view"]["reading" if name == "current" else "compare"]
        from .terminal import safe_text

        lines.append(
            f"Well {record['sample']}"
            if plate
            else f"{index + 1}. {safe_text(record['sample'])}  {safe_text(record['timestamp'])}"
        )
        if plate:
            if "signals" in plate:
                cell = record["cells"][0]
                section(
                    plate["signal"],
                    ["Time (ms)", "Value", "State", "Line", "Column"],
                    [(cell["time_ms"], cell["raw"], cell["state"], cell["row"], cell["column"])],
                )
                continue
            times = [result["at_seconds"]] if "at_seconds" in result else plate["times"] or [None]
            section(
                plate["signal"],
                ["Elapsed (s)", "Value", "State", "Line", "Column"],
                [
                    ("Endpoint" if t is None else t, c["raw"], c["state"], c["row"], c["column"])
                    for t, c in zip(times, record["cells"], strict=True)
                ],
            )
        elif record["points"]:
            points = record["points"]
            if "at_nm" in result:
                section(record["basis"], ["nm", "Absorbance", "Line"], points)
            else:
                lines.append(
                    f"{points[0][0]}–{points[-1][0]} nm, {len(points)} points. " + record["basis"]
                )
        elif record["basis"]:
            lines.append("No reading at this wavelength.")
        else:
            lines.append("Summary only. No spectrum.")
        if record["reported"]:
            # The pair was joined only after checking matching values. Show
            # each metric once here. JSON retains both original source cells.
            shown = {}
            for item in record["reported"]:
                if item["value"] is not None:
                    shown.setdefault(item["name"], item)
            section(
                "Reported",
                ["Metric", "Value", "Source", "Line"],
                [(r["name"], r["value"], r["role"], r["row"]) for r in shown.values()],
            )
        if record["calculated"]:
            section(
                "Calculated from exported trace",
                ["Ratio", "Value", "Status"],
                [(r["label"], r["value"], r["state"]) for r in record["calculated"]],
            )
