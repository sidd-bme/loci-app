"""Trusted, path-bound Visium HD operations shared by desktop and CLI."""

from __future__ import annotations

import csv
import io
from pathlib import Path

from . import boundary_study as fields
from .hd_region import from_section, level_interpretation
from .hd_spatialdata import PROFILE, read_region, write_region
from .json_export import _validated_destination, publish_bytes
from .research_project import ResearchProject
from .visium_hd import (
    CHANGED,
    UNSUPPORTED,
    RegionError,
    Section,
    aggregate,
    encode,
    open_section,
    require,
)

# Only the dedicated section worker holds this as the researcher pans. The
# renderer never supplies this path, an output path or any of the measured data.
_active: Section | None = None


def _keys(obj, *keys):
    require(isinstance(obj, dict) and set(obj) == set(keys), "Reopen this region and try again.")


def _section(path, sha):
    global _active
    if _active is None or _active.path != path or _active.source["sha256"] != sha:
        _active = None
        _active = open_section(path)
    require(_active.source["sha256"] == sha, CHANGED)
    _active.valid()
    return _active


def _project(ref):
    _keys(ref, "project", "project_id")
    project = ResearchProject(ref["project"])
    require(project.meta["project_id"] == ref["project_id"], "Reopen the intended study.")
    return project


def _stored(ref):
    _keys(ref, "study", "content_sha256")
    return fields.load(_project(ref["study"]), ref["content_sha256"], kind=fields.REGION)


def _input(ref):
    if "study" in ref:
        from .hd_region import replay

        record = _stored(ref)
        return replay(record), lambda: _stored(ref)
    path = Path(ref["path"])
    if path.suffix.lower() == ".zarr":
        _keys(ref, "path")
        area = read_region(path)

        def verify():
            require(read_region(path).metadata == area.metadata, CHANGED)

        return area, verify
    _keys(ref, "path", "sha256", "feature", "region")
    section = _section(path, ref["sha256"])
    return from_section(section, ref["feature"], ref["region"]), section.verify


def verify_source(area, path):
    doc = area.metadata
    source = open_section(path)
    require(
        source.source == doc["source"],
        "This is a different feature slice. Check the source SHA-256.",
    )
    original = from_section(source, doc["feature"]["id"], doc["region"], software=doc["software"])
    require(original.metadata == doc, "The region disagrees with the original feature slice.")
    source.valid()


def export_counts(area, destination, verify):
    """One row per scale. Missing support is blank, never a measured zero."""
    from .export import _spreadsheet_safe_text

    path = _validated_destination(None, destination, ".csv")
    require(
        not any(
            p.suffix.lower() in {".loci-study", ".loci-project", ".zarr"} for p in path.parents
        ),
        "Choose a location outside an existing study or Zarr store.",
    )
    doc = area.metadata
    text = io.StringIO(newline="")
    writer = csv.writer(text)
    writer.writerow(
        [
            "feature",
            "feature_id",
            "x_2um",
            "y_2um",
            "width_2um",
            "height_2um",
            "bin_um",
            "covered_bins",
            "tissue_bins",
            "excluded_bins",
            "positive_bins",
            "umi",
            "occupied_tissue_squares_2um",
            "occupied_tissue_area_um2",
            "umi_per_occupied_bin",
            "umi_per_um2_tissue",
            "included_outside_region_umi",
            "included_off_mask_umi",
            "omitted_inside_umi",
            "source_sha256",
            "content_sha256",
            "method",
            "engine",
            "software_sha256",
        ]
    )
    for grid in area.grids:
        v = grid.summary
        interp = level_interpretation(grid, doc["region"])
        writer.writerow(
            [
                *(_spreadsheet_safe_text(doc["feature"][key]) for key in ("label", "id")),
                *(doc["region"][key] for key in ("x", "y", "width", "height")),
                v["bin_um"],
                interp["covered_bins"],
                v["bins"],
                v["excluded"],
                v["positive"] if v["bins"] else None,
                v["umi"] if v["bins"] else None,
                interp["occupied_tissue_squares_2um"],
                interp["occupied_tissue_area_um2"],
                interp["umi_per_occupied_bin"],
                interp["umi_per_um2_tissue"],
                v["gained"],
                v["off_mask"],
                v["lost"],
                doc["source"]["sha256"],
                doc["content_sha256"],
                doc["method"],
                _spreadsheet_safe_text(doc["software"]["engine_version"]),
                doc["software"]["sha256"],
            ]
        )
    sha = publish_bytes(path, text.getvalue().encode(), before_publish=verify)
    return dict(content_sha256=doc["content_sha256"], sha256=sha)


def _dispatch(action, params):
    global _active
    if action == "inspect":
        _keys(params, "path")
        path = Path(params["path"])
        _active = None
        if path.suffix.lower() == ".zarr":
            return dict(kind="region", area=read_region(path).payload())
        _active = open_section(path)
        return _active.describe()
    if action == "get":
        return dict(kind="region", area=_stored(params))
    if action == "measure":
        _keys(params, "input", "overview")
        ref = params["input"]
        _keys(ref, "path", "sha256", "feature", "region")
        require(type(params["overview"]) is bool)
        section = _section(Path(ref["path"]), ref["sha256"])
        area = from_section(section, ref["feature"], ref["region"])
        result = dict(area=area.payload())
        if params["overview"]:
            # Keep off-tissue raw counts out of the display. Never normalize
            # by partial support or divide totals by a nominal bin size.
            counts = aggregate(section.marker(ref["feature"]), 8)
            counts[aggregate(section.tissue, 8) == 0] = 0
            result["overview"] = encode(counts)
        section.valid()
        return result
    extra = {"verify": "original", "save": "study", "export": "destination", "csv": "destination"}
    require(action in extra)
    _keys(params, "input", "content_sha256", extra[action])
    area, guard = _input(params["input"])
    sha = area.metadata["content_sha256"]
    require(
        sha == params["content_sha256"],
        "The region changed. Review the current values before saving.",
    )
    if action == "verify":
        verify_source(area, Path(params["original"]))
        guard()
    elif action == "save":
        project = _project(params["study"])
        fields.retain(project, area.payload(), guard, kind=fields.REGION)
    elif action == "csv":
        return export_counts(area, params["destination"], guard)
    else:
        return write_region(area, params["destination"], guard)
    return dict(content_sha256=sha)


def dispatch(action, params):
    try:
        return _dispatch(action, params)
    except RegionError:
        raise
    except (
        OSError,
        ValueError,
        TypeError,
        LookupError,
        ArithmeticError,
        RuntimeError,
        AttributeError,
    ):
        if action == "inspect":
            message = (
                PROFILE if str(params.get("path", "")).lower().endswith(".zarr") else UNSUPPORTED
            )
        elif action in {"csv", "export"}:
            message = "Could not export this region. Choose a new name in a writable folder."
        elif action == "save":
            message = "Could not save this region. Reopen the source and check the study."
        else:
            message = "Could not read this Visium HD region. Reopen its source."
        raise RegionError(message) from None


def inspect_cli(args, path):
    require(
        not any(v is not None for v in (args.matrix, args.center, args.barcode, args.row_id))
        and not args.changes,
        "Use --search or --feature ID --region X Y WIDTH HEIGHT for Visium HD.",
    )
    result = dict(schema="loci.molecular/v1", format="Visium HD")
    if path.suffix.lower() == ".zarr":
        require(
            all(v is None for v in (args.region, args.feature, args.search)),
            "A saved region fixes the feature and bounds. Query a feature slice H5 to change them.",
        )
        area, guard = _input(dict(path=str(path)))
        result.update(sha256=area.metadata["content_sha256"], original_verified=False)
        require(
            args.sha256 is None or args.sha256 == result["sha256"],
            "The region does not match --sha256.",
        )
        if args.verify_source is not None:
            verify_source(area, Path(args.verify_source).absolute())
            result["original_verified"] = True
    else:
        require(args.verify_source is None, "Use --verify-source with a saved region.")
        require(
            (args.feature is None) == (args.region is None),
            "Choose --feature ID and --region X Y WIDTH HEIGHT together.",
        )
        try:
            section = open_section(path)
        except RegionError:
            raise
        except (
            OSError,
            ValueError,
            TypeError,
            LookupError,
            ArithmeticError,
            RuntimeError,
            AttributeError,
        ):
            raise RegionError(UNSUPPORTED) from None
        source = section.source
        require(
            args.sha256 is None or args.sha256 == source["sha256"],
            "The feature slice does not match --sha256.",
        )
        result.update(source=source, sha256=source["sha256"], features=len(section.catalog))
        if args.feature is None:
            require(
                args.spatialdata is None and args.counts_csv is None,
                "Choose a feature and region to export.",
            )
            if args.search is not None:
                term = args.search.strip().casefold()
                require(bool(term), "Enter a feature name or ID for --search.")
                result["matches"] = [
                    dict(id=key, label=name)
                    for key, (_, name) in section.catalog.items()
                    if term in name.casefold() or term in key.casefold()
                ]
            return result
        area = from_section(
            section,
            args.feature,
            dict(zip(("x", "y", "width", "height"), args.region, strict=True)),
        )
        guard = section.verify
        result["original_verified"] = True
    result.update({k: v for k, v in area.metadata.items() if k != "schema"})
    result["levels"] = [
        {**g.summary, "interpretation": level_interpretation(g, area.metadata["region"])}
        for g in area.grids
    ]
    if args.spatialdata is not None:
        write_region(area, str(Path(args.spatialdata).absolute()), guard)
        result["exported"] = "SpatialData region"
    elif args.counts_csv is not None:
        receipt = export_counts(area, str(Path(args.counts_csv).absolute()), guard)
        result.update(exported="counts CSV", csv_sha256=receipt["sha256"])
    return result
