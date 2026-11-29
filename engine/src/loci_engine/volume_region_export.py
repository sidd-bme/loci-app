"""Path-free membership of one exact saved native box or physical sphere."""

import hashlib
import re

from .json_export import publish_json, validated_json_destination
from .models import ENGINE_VERSION
from .quantitative import exact_keys, integer
from .research_interchange import _reject_absolute_strings
from .research_project import SHA_PATTERN, canonical_json
from .research_review import review_sha256
from .volume_regions import MAX_REGIONS_PER_SHAPE, execute
from .workbench import geometry_from_dict

SCHEMA = "loci.volume-region-membership/v1"
DICTIONARY = {
    "label": "Distinct nonzero uint32 label ID, including all disconnected pieces.",
    "inside": "Number of this label's stored voxel centres within the region.",
    "total": "Number of this label's voxels in the retained result at the selected time.",
    "included": "For any: inside > 0. For full: inside == total. Outside labels are retained.",
    "box": "Absolute level-zero XYZ voxel centres. Start inclusive, stop exclusive.",
    "sphere": "Absolute level-zero XYZ anchor. World-space Euclidean distance <= radius.",
    "geometry": "Array order ZYX. Subtract selection XYZ offset from source XYZ centre indices "
    "before applying the 4x4 affine into the declared world frame.",
    "calibration": "Physical spacing is unknown when unit is pixel. Distances use the grid unit.",
    "review": "Disposition of the retained result at export. A missing receipt means pending.",
}


def export_membership(wb, request, destination):
    if not isinstance(request, dict):
        raise ValueError("Export requires an exact saved volume region")
    shape = "sphere" if "sphere" in request else "box"
    fields = {
        "source_id",
        "source_sha256",
        "result_id",
        "revision_hash",
        "label_sha256",
        "t",
        shape,
        "expected_revision",
        "saved_region_sha256",
    }
    exact_keys(request, fields, "saved volume region export")
    if set(request) != fields:
        raise ValueError("Export requires an exact saved volume region")
    expected = integer(
        request["expected_revision"], "saved region revision", 1, MAX_REGIONS_PER_SHAPE
    )
    digest = request["saved_region_sha256"]
    if not isinstance(digest, str) or not SHA_PATTERN.fullmatch(digest):
        raise ValueError("Export requires the verified saved region fingerprint")
    project = wb.project
    target = validated_json_destination(project, destination)
    inspect = {
        k: v for k, v in request.items() if k not in {"expected_revision", "saved_region_sha256"}
    }
    operation = "volume_sphere_inspect" if shape == "sphere" else "volume_region_inspect"
    # Reserve the study writer through the no-replace publication. The shared
    # reader verifies source geometry, retained labels and saved integer counts.
    with project.connection() as db:
        db.execute("BEGIN IMMEDIATE")
        view = execute(wb, operation, inspect)
        if view["revision"] != expected or view["saved_region_sha256"] != digest:
            raise ValueError("The region is unsaved or changed. Reopen it before exporting")
        regions = view["spheres" if shape == "sphere" else "boxes"]
        region = regions[regions.index(request[shape])]
        binding = view["binding"]
        result = project.result(binding["result_id"], verify_scientific_arrays=False)
        source = project.source(binding["source_id"])
        geometry = geometry_from_dict(binding["geometry"])
        history = project._read_bound_review_history(db, result["id"], result["revision_hash"])
        review = history[-1] if history else None
        provenance = result["provenance"]
        imported = provenance.get("external_labels")
        external_sha = None
        if imported is not None:
            external_sha = imported.get("file_sha256") if isinstance(imported, dict) else None
            if not isinstance(external_sha, str) or not SHA_PATTERN.fullmatch(external_sha):
                raise ValueError("External label file fingerprint is invalid")
        package = {
            "schema": SCHEMA,
            "study_id": project.meta["project_id"],
            "binding": binding,
            "shape": shape,
            "region": region,
            "collection_revision": expected,
            "saved_region_sha256": digest,
            "physical_spacing_xyz": None
            if geometry.unit == "pixel"
            else list(reversed(geometry.spacing)),
            "review": {
                "disposition": review["disposition"] if review else "pending",
                "actor": review["actor"] if review else None,
                "receipt_sha256": review_sha256(review),
            },
            "provenance": {
                "export_engine_version": ENGINE_VERSION,
                "result_engine_version": result["engine_version"],
                "result_kind": result["kind"],
                "parent_result_id": result["parent_id"],
                "result_provenance_sha256": hashlib.sha256(
                    canonical_json(provenance).encode()
                ).hexdigest(),
                "external_label_file_sha256": external_sha,
            },
            "dictionary": DICTIONARY,
            "rows": view["rows"],
        }
        _reject_absolute_strings(package, "volume region export")
        encoded = (canonical_json(package) + "\n").encode("utf-8")
        for value in (region["name"], result["kind"], result["engine_version"]):
            if re.search(r"""(?:^|[\s=:(\["'])(?:/[^\s]|[A-Za-z]:[\\/]|\\\\|~/)|file://""", value):
                raise ValueError("Region export text contains a local path")

        def check_inputs():
            if project.source(source["id"], verify=True)["sha256"] != binding["source_sha256"]:
                raise ValueError("Source changed before region export publication")
            project.verify_array(result["arrays"]["labels"])

        written = publish_json(target, encoded, before_publish=check_inputs)
    return {
        "schema": SCHEMA,
        "sha256": written,
        "saved_region_sha256": digest,
        "rows": len(view["rows"]),
    }
