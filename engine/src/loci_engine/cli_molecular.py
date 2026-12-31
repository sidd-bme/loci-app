"""Read-only terminal access to the same bounded files as the molecular window."""

from pathlib import Path


def _field_result(field, doc, args):
    from .research_cytassist import digest
    from .xenium_review import _validate_field, dispatch

    if not doc:
        _validate_field(field)
    result = dict(
        format="Boundary comparison" if doc else "Xenium field",
        version=field["version"],
        cells=len(field["cells"]),
        complete_cells=sum(c["complete"] for c in field["cells"]),
        center=field["center"],
        origin_px=[field["x"], field["y"]],
        size_px=field["size"],
        pixel_size_um=field["pixel_size"],
        source_sha256=field["sha256"],
        field_sha256=digest(field),
        detections=len(field["molecules"]),
        minimum_quality=20,
        genes=sum(f["kind"] == "Gene Expression" for f in field["features"]),
    )
    if not doc:
        return result
    from .boundary_study import q20_summary

    counts = doc["result"]
    result.update(
        target=doc["edit"]["target"],
        focus_channel=doc["edit"]["focus_channel"],
        content_sha256=doc["content_sha256"],
        created_at=doc["created_at"],
        original_verified=False,
        before=counts["before"],
        after=counts["after"],
        affected_cells=counts["cells"],
        movements={
            k: v
            for k, v in q20_summary(doc).items()
            if k in {"transferred", "newly_assigned", "newly_unassigned"}
        },
        changed_pixels=counts["changed_pixels"],
        changed_detections=len(counts["changes"]),
    )
    if args.verify_source is not None:
        dispatch(
            dict(
                action="verify",
                path=str(Path(args.verify_source).absolute()),
                center=field["center"],
                sha256=field["sha256"],
                field_sha256=result["field_sha256"],
            )
        )
        result["original_verified"] = True
    if args.changes:
        locations = {r[0]: r[3:6] for r in field["molecules"]}
        result["changes"] = [
            dict(row, xyz_um=locations[row["transcript"]]) for row in counts["changes"]
        ]
    return result


def _field_rows(field, result, feature, key):
    index = field["features"].index(feature)
    changes = {
        row["cell"]: c["after"]
        for row in result.get("affected_cells", [])
        for c in row["features"]
        if c["feature"] == feature["id"]
    }
    rows = []
    for cell in field["cells"]:
        if not cell["complete"]:
            if cell["id"] == key:
                raise ValueError("That cell is partial. Open a field centred on this cell.")
            continue
        count = dict(cell["counts"]).get(index, 0)
        row = dict(id=cell["id"], count=count)
        if "affected_cells" in result:
            row["proposed"] = changes.get(cell["id"], count)
        rows.append(row)
    return rows


def inspect_file(args):
    field, key = ("barcode", args.barcode) if args.barcode is not None else ("id", args.row_id)
    if key is not None and args.feature is None:
        raise ValueError("Use --id or --barcode with --feature and its exact feature ID.")
    path = Path(args.file).absolute()
    params = {"path": str(path)}
    suffix = path.suffix.lower()
    if suffix in {".h5", ".zarr"}:
        from .hd_session import inspect_cli

        return inspect_cli(args, path)
    if args.region is not None or args.spatialdata is not None or args.counts_csv is not None:
        raise ValueError("Use Visium HD options with a feature slice H5 or saved region Zarr.")
    if (args.changes or args.verify_source is not None) and suffix != ".json":
        raise ValueError("Use --changes or --verify-source with a saved comparison JSON.")
    if args.center is not None and suffix != ".zip":
        raise ValueError("Use --center with a full Xenium section ZIP.")
    if path.suffix.lower() == ".h5ad":
        from .anndata_reader import read

        data = read(params, marker=False)
        matrices = data["matrices"]
        matrix = args.matrix
        if matrix is not None and matrix not in matrices:
            raise ValueError("Choose --matrix from " + ", ".join(matrices) + ".")
        if matrix is None and len(matrices) == 1:
            matrix = matrices[0]
        if matrix is None and (args.feature is not None or args.search is not None):
            raise ValueError(
                "Choose --matrix for this file. Available matrices are " + ", ".join(matrices) + "."
            )
        axis = data["raw_features"] if matrix == "raw/X" else data["features"]
        result = dict(
            format="AnnData",
            observations=len(data["observations"]),
            matrices=matrices,
            matrix=matrix,
            embeddings=list(data["embeddings"]),
            matrix_features={
                key: len(data["raw_features"] if key == "raw/X" else data["features"])
                for key in matrices
            },
        )
    elif suffix in {".zip", ".json"}:
        from .xenium_field import inspect, section

        if args.matrix is not None:
            raise ValueError("Only AnnData files take --matrix.")
        if args.barcode is not None:
            raise ValueError("Only AnnData accepts --barcode. Use --id for a Xenium cell.")
        data = section(path, center=args.center) if args.center is not None else inspect(path)
        if data.get("kind") == "section":
            if args.search is not None or args.feature is not None:
                raise ValueError("Add --center CELL_ID to search or measure a field.")
            result = dict(
                format="Xenium section",
                cells=len(data["centers"]),
                version=data["version"],
                pixel_size_um=data["pixel_size"],
                width_px=data["width"],
                height_px=data["height"],
                example_cell=data["centers"][0][0],
            )
        elif data.get("kind") in {"field", "comparison"}:
            doc = data.get("document")
            src = doc["source"] if doc else data
            result = _field_result(src, doc, args)
            axis = src["features"]
        else:
            axis = [row for row in data["features"] if row["kind"] == "Gene Expression"]
            result = dict(
                format="Xenium",
                version=data["version"],
                cells=len(data["cells"]),
                detections=len(data["molecules"]),
                genes=len(axis),
                pixel_size_um=data["pixel_size"],
                minimum_quality=20,
            )
    else:
        raise ValueError("Choose a local AnnData H5AD, Xenium ZIP or field comparison JSON.")
    sha = data["sha256"]
    if args.sha256 is not None and args.sha256 != sha:
        raise ValueError("The file does not match --sha256. Inspect the source before continuing.")
    result.update(schema="loci.molecular/v1", sha256=sha)
    if args.search is not None:
        term = args.search.strip().casefold()
        if not term:
            raise ValueError("Enter a feature name or ID for --search.")
        result["matches"] = [
            {"id": row["id"], "label": row["label"]}
            for row in axis
            if term in row["id"].casefold() or term in row["label"].casefold()
        ]
    if args.feature is None:
        return result

    item = next((row for row in axis if row["id"] == args.feature), None)
    if item is None:
        raise ValueError("Use --search to find the exact feature ID in this matrix.")
    result["feature"] = {"id": item["id"], "label": item["label"]}
    if result["format"] == "AnnData":
        selected = read(dict(params, sha256=sha, matrix=matrix, feature=args.feature), marker=True)
        result["rows"] = [
            dict(row, value=value)
            for row, value in zip(data["observations"], selected["values"], strict=True)
        ]
    elif "field_sha256" in result:
        result["feature"]["kind"] = item["kind"]
        result["rows"] = _field_rows(src, result, item, key)
    else:
        index = data["features"].index(item)
        counts = dict(item["counts"])
        points = [p for p in data["molecules"] if p[1] == index]
        totals = dict(
            assigned=sum(counts.values()),
            outside=sum(p[2] < 0 and p[6] >= 20 for p in points),
            below_quality=sum(p[6] < 20 for p in points),
        )
        if key is None:
            result.update(totals)
        else:
            result["file_totals"] = totals
        result["rows"] = [
            {"id": cell["id"], "count": counts.get(i, 0)} for i, cell in enumerate(data["cells"])
        ]
    if key is not None:
        # Barcodes can repeat between sections. Never choose the first hit.
        matches = [row for row in result["rows"] if row[field] == key]
        if not matches:
            raise ValueError(f"No exact match for --{field}. Check the original file and ID.")
        result["row_filter"] = {"field": field, "value": key}
        result["rows"] = matches
    return result
