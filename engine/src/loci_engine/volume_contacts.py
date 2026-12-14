"""Whole-grid contacts and reversible single-ID box, sphere and brush edits."""

import csv
import hashlib
import io

import numpy as np

from .json_export import publish_bytes, validated_csv_destination
from .models import ENGINE_VERSION
from .quantitative import exact_keys, integer
from .research_project import SHA_PATTERN, canonical_json, checked_id
from .research_result_extensions import refuse_edit
from .research_review import review_sha256
from .volume_contact_scan import measure_blocks, scan_contacts
from .volume_labels import _retained_result, validate_volume_label_grid
from .volume_regions import sphere_contains, sphere_scan_bounds, validate_box, validate_sphere

_BINDING = ("source_id", "source_sha256", "result_id", "revision_hash", "label_sha256", "t")
_LABELS = ("from_label", "to_label")
_BOX = ("start_xyz", "stop_xyz")
_SPHERE = ("center_source_xyz", "radius", "unit")
_BRUSH = ("points_source_xyz", "radius", "unit")
_VARIANTS = {"box": _BOX, "sphere": _SPHERE, "brush": _BRUSH}
_OPERATIONS = {
    "box": "replace-id-in-half-open-source-box",
    "sphere": "replace-id-in-physical-sphere",
    "brush": "replace-id-in-physical-brush",
}
_CSV_SCHEMA = "loci.volume-contacts/v1"


def _edit_variant(request):
    if not isinstance(request, dict):
        return "box"
    has_box = "start_xyz" in request or "stop_xyz" in request
    has_sphere = "center_source_xyz" in request
    has_brush = "points_source_xyz" in request
    if sum((has_box, has_sphere, has_brush)) > 1:
        raise ValueError("Choose exactly one of box, sphere or brush edit geometry")
    if has_brush:
        return "brush"
    if has_sphere:
        return "sphere"
    return "box"


def _resolve(wb, operation, request):
    fields = set(_BINDING)
    variant = None
    if operation != "volume_contacts":
        variant = _edit_variant(request)
        fields.update(_LABELS)
        fields.update(_VARIANTS[variant])
    if operation == "volume_relabel":
        fields.add("output_sha256")
        if variant in {"sphere", "brush"}:
            fields.add("edit_sha256")
    exact_keys(request, fields, operation)
    if set(request) != fields:
        raise ValueError("Choose a complete bound volume request")
    for key in fields & {
        "source_sha256",
        "revision_hash",
        "label_sha256",
        "output_sha256",
        "edit_sha256",
    }:
        if not isinstance(request[key], str) or not SHA_PATTERN.fullmatch(request[key]):
            raise ValueError("Invalid volume fingerprint")
    result = _retained_result(wb, checked_id(request["result_id"]))
    source = wb.project.source(checked_id(request["source_id"]))
    selection, geometry = validate_volume_label_grid(wb, source, result, allow_streamed=True)
    if (
        request["revision_hash"] != result["revision_hash"]
        or request["source_sha256"] != source["sha256"]
        or integer(request["t"], "volume time", 0, 2**31 - 1) != selection["t"]
    ):
        raise ValueError("The volume source, time or revision changed")
    return result, [selection[k] for k in "xyz"], geometry, variant


def _rewrite(
    project,
    descriptor,
    offset,
    request,
    guard,
    visit_output,
    stream,
    geometry,
    variant="box",
    brush=None,
):
    """Visit C-order runs. A block can start and end in the middle of any row."""
    shape = descriptor["shape"]
    _, height, width = shape
    old, new = request["from_label"], request["to_label"]
    if variant == "brush":
        z0, z1 = brush.z_bounds
    elif variant == "sphere":
        basis = np.asarray(geometry.affine, dtype=np.float64)[:3, :3]
        center = np.subtract(request["center_source_xyz"], offset)
        radius = float(request["radius"])
        z0, z1 = sphere_scan_bounds(basis, center, radius, shape[0])
    else:
        x0, y0, z0 = (a - b for a, b in zip(request["start_xyz"], offset, strict=True))
        x1, y1, z1 = (a - b for a, b in zip(request["stop_xyz"], offset, strict=True))
    changed = 0
    has_target = new == 0
    identity = canonical_json({"dtype": "<u4", "shape": shape}).encode()
    output = hashlib.sha256(b"loci-label-array-v1\0" + identity + b"\0")

    def visit(start, values):
        nonlocal changed, has_target
        if not has_target:
            has_target = bool(np.any(values == new))
        stop = start + len(values)
        if start < z1 * height * width and stop > z0 * height * width:
            # Vectorize bounds only within the current block. Never build grid-sized indices.
            indices = np.flatnonzero(values == old)
            if indices.size:
                absolute = indices + start
                row, x = np.divmod(absolute, width)
                z, y = np.divmod(row, height)
                if variant == "brush":
                    mask = brush.contains(x, y, z, check=guard)
                elif variant == "sphere":
                    mask = sphere_contains(
                        basis, x - center[0], y - center[1], z - center[2], radius
                    )
                else:
                    mask = (x >= x0) & (x < x1) & (y >= y0) & (y < y1) & (z >= z0) & (z < z1)
                chosen = indices[mask]
                if chosen.size:
                    values = values.copy()
                    values[chosen] = new
                    changed += int(chosen.size)
        visit_output(start, values)
        output.update(values)
        if stream is not None:
            stream.write(values)

    digest = project.scan_label_volume(descriptor, visitor=visit, guard=guard)
    if digest != request["label_sha256"]:
        raise ValueError("The input label fingerprint changed")
    if not has_target:
        raise ValueError("Choose a destination label present on this grid or background")
    if not changed:
        raise ValueError(f"No matching voxels in this {variant}")
    if "output_sha256" in request and output.hexdigest() != request["output_sha256"]:
        raise ValueError("The corrected labels differ from the preview")
    return {"changed_voxels": changed, "output_sha256": output.hexdigest()}


def execute(wb, operation, request, guard=None):
    try:
        result, offset, geometry, variant = _resolve(wb, operation, request)
        binding = {key: request[key] for key in _BINDING}
        descriptor = result["arrays"]["labels"]
        if operation == "volume_contacts":
            report = scan_contacts(wb.project, descriptor, offset, geometry, guard=guard)
            if report.pop("label_sha256") != binding["label_sha256"]:
                raise ValueError("The input label fingerprint changed")
            if (
                wb.project.source(binding["source_id"], verify=True)["sha256"]
                != binding["source_sha256"]
                or _retained_result(wb, result["id"]) != result
            ):
                raise ValueError("Source or revision changed during contact measurement")
            return {"binding": binding, **report}
        if operation not in {"volume_relabel_preview", "volume_relabel"}:
            raise ValueError("Unsupported volume correction")
        refuse_edit(result)
        if (
            result["kind"]
            not in {"segmentation", "external-labels", "corrected-labels", "volume-correction"}
            or set(result["arrays"]) != {"image", "labels"}
            or result["arrays"]["image"]["shape"] != descriptor["shape"]
            or set(result["provenance"])
            & {
                "tracking",
                "tissue_model",
                "spatial",
                "perinuclear",
                "association",
                "morphometrics",
                "derived_measurement_arrays",
            }
        ):
            raise ValueError("Choose an editable scalar segmentation or imported label grid")
        for key in ("from_label", "to_label"):
            integer(request[key], key, 0, 2**32 - 1)
        if request["from_label"] == request["to_label"]:
            raise ValueError("Choose two different label IDs")
        edit = {k: request[k] for k in (*_LABELS, *_VARIANTS[variant])}
        brush = None
        signature = None
        if variant == "brush":
            from .volume_brush import prepare_brush

            stroke = {k: request[k] for k in _BRUSH}
            brush = prepare_brush(stroke, offset, descriptor["shape"][::-1], geometry.to_dict())
            edit["points_source_xyz"] = [list(pt) for pt in request["points_source_xyz"]]
            # Different strokes or radii can select identical voxels. Bind the
            # physical operation to the preview as well as verifying the output bytes.
            signature = hashlib.sha256(canonical_json({**binding, **edit}).encode()).hexdigest()
            if operation == "volume_relabel" and request["edit_sha256"] != signature:
                raise ValueError("The brush differs from the preview")
        elif variant == "sphere":
            region = {
                "name": "Correction",
                "rule": "any",
                **{k: v for k, v in edit.items() if k not in _LABELS},
            }
            validate_sphere(region, offset, descriptor["shape"][::-1], geometry.to_dict())
            # Two different radii can select identical voxels. Bind the physical
            # operation to the preview as well as verifying the output bytes.
            signature = hashlib.sha256(canonical_json({**binding, **edit}).encode()).hexdigest()
            if operation == "volume_relabel" and request["edit_sha256"] != signature:
                raise ValueError("The sphere differs from the preview")
        else:
            region = {
                "name": "Correction",
                "rule": "any",
                **{k: v for k, v in edit.items() if k not in _LABELS},
            }
            validate_box(region, offset, descriptor["shape"][::-1])
        from .workbench import runtime_record

        if guard is not None:
            guard()
        wb.project.verify_array(result["arrays"]["image"])
        audit = {"edit_sha256": signature} if signature is not None else {}
        rows = []

        def transform(stream):
            def read(visit_output):
                audit.update(
                    _rewrite(
                        wb.project,
                        descriptor,
                        offset,
                        request,
                        guard,
                        visit_output,
                        stream,
                        geometry,
                        variant=variant,
                        brush=brush,
                    )
                )
                return audit["output_sha256"]

            # Apply the same pair, count and geometry limits *before* admitting
            # any corrected file to the shared content-addressed store.
            measured = measure_blocks(
                read, descriptor["shape"], offset, geometry, guard=guard, include_measurements=True
            )
            rows.extend(measured["measurements"])

        if operation == "volume_relabel_preview":
            transform(None)
            return {"binding": binding, **audit}
        corrected = wb.project.store_label_volume(descriptor["shape"], transform)
        parent = result["provenance"]
        # Inherit only static grid/channel identities. Never attach an old intensity,
        # annotation, model prediction or review to the newly assigned voxels.
        provenance = {
            **{
                k: parent[k]
                for k in (
                    "geometry",
                    "selection",
                    "channel_metadata",
                    "channel_mapping",
                    "working_bytes",
                )
                if k in parent
            },
            "runtime": runtime_record(),
            "parent_result": {
                k: binding[k] for k in ("result_id", "revision_hash", "source_id", "source_sha256")
            },
            "volume_edit": {
                "schema": "loci.volume-edit/v1",
                "input_sha256": binding["label_sha256"],
                "operation": _OPERATIONS[variant],
                **edit,
                **audit,
            },
            "measurement_basis": "retained-voxel-count-and-volume",
            "measurement_channels": [],
            "measurements": rows,
        }

        def publish_guard():
            if guard:
                guard()
            if _retained_result(wb, result["id"])["revision_hash"] != binding["revision_hash"]:
                raise ValueError("Parent changed during correction")
            for artifact in (*result["arrays"].values(), corrected):
                wb.project.verify_array(artifact)

        child = wb.project.save_result(
            source_id=result["source_id"],
            kind="volume-correction",
            parent_id=result["id"],
            arrays={},
            corrected_volume=corrected,
            provenance=provenance,
            publication_guard=publish_guard,
        )
        return {
            "binding": binding,
            "result_id": child["id"],
            "revision_hash": child["revision_hash"],
            "label_sha256": audit["output_sha256"],
            "changed_voxels": audit["changed_voxels"],
        }
    except OSError as exc:
        raise ValueError(
            "Could not verify or store the volume. Check source access and disk space."
        ) from exc


def export_contacts(wb, request, destination):
    """One row per shared interface and one for each isolated ID. No renderer-supplied rows."""
    project = wb.project
    target = validated_csv_destination(project, destination)
    with project.connection() as db:
        db.execute("BEGIN IMMEDIATE")
        report = execute(wb, "volume_contacts", request)
        binding = report["binding"]
        result = _retained_result(wb, binding["result_id"])
        history = project._read_bound_review_history(db, result["id"], result["revision_hash"])
        review = history[-1] if history else None
        selection = result["provenance"]["selection"]
        objects = {o["label"]: o for o in report["objects"]}
        paired = {r[k] for r in report["contacts"] for k in ("a", "b")}
        output = io.StringIO(newline="")
        writer = csv.writer(output)
        writer.writerow(
            [
                "label_a",
                "label_b",
                "a_x",
                "a_y",
                "a_z",
                "b_x",
                "b_y",
                "b_z",
                "voxels_a",
                "voxels_b",
                "volume_a",
                "volume_b",
                "volume_unit",
                "x_faces",
                "y_faces",
                "z_faces",
                "shared_face_area",
                "area_unit",
                *_BINDING,
                "channel",
                "level",
                "coordinate_basis",
                "offset_x",
                "offset_y",
                "offset_z",
                "affine_local_xyz",
                "review",
                "review_sha256",
                "schema",
                "engine_version",
            ]
        )
        unit = report["unit"]
        common = [
            *(binding[k] for k in _BINDING),
            selection["c"],
            0,
            "source-xyz-zero-based",
            selection["x"],
            selection["y"],
            selection["z"],
            canonical_json(result["provenance"]["geometry"]["affine"]),
            review["disposition"] if review else "pending",
            review_sha256(review),
            _CSV_SCHEMA,
            ENGINE_VERSION,
        ]
        for pair in report["contacts"]:
            a, b = objects[pair["a"]], objects[pair["b"]]
            writer.writerow(
                [
                    a["label"],
                    b["label"],
                    *pair["anchor_a_xyz"],
                    *pair["anchor_b_xyz"],
                    a["voxels"],
                    b["voxels"],
                    a["volume"],
                    b["volume"],
                    f"{unit}^3",
                    *pair["faces_xyz"],
                    pair["area"],
                    f"{unit}^2",
                    *common,
                ]
            )
        for label, obj in objects.items():
            if label not in paired:
                writer.writerow(
                    [
                        label,
                        None,
                        *obj["anchor_xyz"],
                        None,
                        None,
                        None,
                        obj["voxels"],
                        None,
                        obj["volume"],
                        None,
                        f"{unit}^3",
                        None,
                        None,
                        None,
                        None,
                        f"{unit}^2",
                        *common,
                    ]
                )
        rows = len(report["contacts"]) + len(objects) - len(paired)
        if not rows:
            raise ValueError("No labelled objects to export")

        def check_inputs():
            if (
                project.source(binding["source_id"], verify=True)["sha256"]
                != binding["source_sha256"]
            ):
                raise ValueError("Source changed before contact publication")
            project.verify_array(result["arrays"]["labels"])

        digest = publish_bytes(
            target, output.getvalue().encode("utf-8"), before_publish=check_inputs
        )
    return {"schema": _CSV_SCHEMA, "sha256": digest, "binding": binding, "rows": rows}
