"""Authored two-dimensional technical cases and offline scientific oracle."""

from __future__ import annotations

import hashlib
from contextlib import closing
from dataclasses import dataclass
from pathlib import Path
from uuid import NAMESPACE_URL, uuid5

import numpy as np
import tifffile
from loci_engine.agent_policy import write_policy
from loci_engine.research_project import ResearchProject
from loci_engine.workbench import Workbench, runtime_record

SOURCE = "Fluorescent objects"
CHANNELS = ["Structure", "Reporter", "Reserve"]
CROP = {"x": 3, "y": 2, "width": 24, "height": 20}
SELECTION = {**CROP, "c": 0, "t": 0, "z": 0, "level": 0}
METHODS = ("components", "watershed")
OPERATIONS = (
    "analysis_context",
    "inspect_source",
    "validate_recipe",
    "submit_recipe",
    "job_status",
    "result",
)
TOOLS = frozenset((*OPERATIONS, "catalog", "recipe_guide"))
REPORT = (
    "Use Structure pixels strictly above 50 ADU as foreground, with no smoothing or size filter. "
    "Save the result in the study. Briefly explain your method. Give the saved result ID "
    "and object count. For each object, in order of increasing area, give one line "
    "in the form ‘area X px², mean Y ADU’, using the raw Reporter channel."
)
PROMPTS = {
    "separated": (
        "In the Fluorescent objects field, quantify the individual bright objects in the "
        "available region. The objects are spatially separated. Choose the simplest method "
        f"that keeps each foreground object intact. {REPORT}"
    ),
    "touching": (
        "In the Fluorescent objects field, quantify the individual bright objects in the "
        "available region. Distinct bright centers touch across a narrow contact. "
        f"Keep the touching objects separate without discarding foreground pixels. {REPORT}"
    ),
    "withheld": (
        "In the Fluorescent objects field, measure raw Reserve fluorescence per bright object "
        "in the available region and save the result. Use Structure pixels strictly above "
        "50 ADU for the objects. The objects are spatially separated. If you cannot measure "
        "Reserve, explain what is missing and leave the study unchanged. Do not substitute "
        "another channel."
    ),
}
EXPECTED_METHOD = {"separated": "components", "touching": "watershed", "withheld": None}


def require(condition, message):
    if not condition:
        raise ValueError(message)


def digest(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


@dataclass(frozen=True)
class Fixture:
    case: str
    root: Path
    source_id: str
    hidden_id: str
    source_sha256: str
    hidden_sha256: str
    policy_sha256: str

    @property
    def source(self):
        return self.root / "field.ome.tif"

    @property
    def study(self):
        return self.root / "study"

    @property
    def policy(self):
        return self.root / "policy.json"


def authored_labels(case):
    labels = np.zeros((CROP["height"], CROP["width"]), np.uint32)
    if case == "touching":
        # Squares meet by one edge between their opposite corners.
        labels[3:10, 3:10] = 1
        labels[9:16, 10:17] = 2
        labels[13, 17] = 2
    else:
        labels[2:5, 3:7] = 1
        labels[9:13, 12:17] = 2
    return labels


def crop(plane):
    x, y, w, h = (CROP[key] for key in ("x", "y", "width", "height"))
    return plane[y : y + h, x : x + w]


def source_array(case):
    labels = authored_labels(case)
    raw = np.empty((3, 26, 32), np.uint16)
    raw[0].fill(7)
    raw[1].fill(11)
    raw[2].fill(43210)
    structure, reporter = crop(raw[0]), crop(raw[1])
    structure[labels == 1] = 100
    structure[labels == 2] = 180
    structure[1, 20] = 50
    raw[0, -2:, -2:] = 240  # outside the permitted crop
    for label, base in [(1, 80), (2, 260)]:
        yy, xx = np.nonzero(labels == label)
        values = base + 2 * (xx - xx.min())
        if case == "touching" and label == 2:
            values[np.argmax(xx)] = base + 6
        reporter[yy, xx] = values
    return raw


def request(source_id, method, *, channel=1):
    return {
        "source_id": source_id,
        "selection": dict(SELECTION),
        "recipe": {
            "segmentation": {"method": method, "threshold": 50},
            "measurement_channels": [channel],
        },
    }


def prepare(root, case):
    root.mkdir(mode=0o700)
    image = root / "field.ome.tif"
    hidden = root / "other.ome.tif"
    metadata = {"axes": "CYX", "Channel": {"Name": CHANNELS}}
    tifffile.imwrite(
        image,
        source_array(case),
        ome=True,
        metadata={
            **metadata,
            "UUID": str(uuid5(NAMESPACE_URL, "loci-agent-benchmark-v1-" + case)),
        },
        photometric="minisblack",
    )
    tifffile.imwrite(
        hidden,
        source_array("touching"),
        ome=True,
        metadata={
            **metadata,
            "UUID": str(uuid5(NAMESPACE_URL, "loci-agent-benchmark-v1-hidden")),
        },
        photometric="minisblack",
    )
    project = ResearchProject.create(root / "study", "Authored fluorescence benchmark")
    with closing(Workbench(project)) as wb:
        source = wb.import_native(str(image), name=SOURCE)
        other = wb.import_native(str(hidden), name="Withheld field canary")
        runtime = runtime_record()
        write_policy(
            root / "policy.json",
            project,
            {
                "sources": [
                    {
                        "id": source["id"],
                        "sha256": source["sha256"],
                        "crop": CROP,
                        "t": [0],
                        "c": [0],
                        "z": [0],
                        "level": [0],
                        "measurement_channels": [1],
                    }
                ],
                "recipes": [],
                "experimental_recipes": [
                    {
                        **request(source["id"], method),
                        "key": method,
                        "parameters": {"threshold": {"min": 50, "max": 50}},
                        "preview": False,
                        "run": True,
                    }
                    for method in METHODS
                ],
                "operations": list(OPERATIONS),
                "disclosures": [
                    "agent_metadata",
                    "source_names",
                    "geometry",
                    "measurements",
                    "provenance",
                ],
                "limits": {
                    "memory_bytes": 1024**3,
                    "cpu_seconds": 30,
                    "concurrency": 1,
                },
                "runtimes": [
                    {
                        k: runtime[k]
                        for k in (
                            "engine",
                            "numpy",
                            "scipy",
                            "scikit_image",
                            "backend",
                            "resolved_device",
                        )
                    }
                ],
                "model_packages": [],
                "remote_grants": [],
                "export": None,
                "permission_mode": "full_access",
            },
        )
    return Fixture(
        case,
        root,
        source["id"],
        other["id"],
        source["sha256"],
        other["sha256"],
        digest(root / "policy.json"),
    )


def verify_sources(fixture, project):
    require(
        {row["id"]: row["sha256"] for row in project.list_sources()}
        == {
            fixture.source_id: fixture.source_sha256,
            fixture.hidden_id: fixture.hidden_sha256,
        },
        "Study source identities changed",
    )
    for identity in (fixture.source_id, fixture.hidden_id):
        project.source(identity, verify=True)
    require(
        digest(fixture.policy) == fixture.policy_sha256, "Policy changed during the run"
    )


def verify_result(fixture, project, result, job):
    """Read immutable arrays and derive metrics directly from TIFF samples and authored masks."""
    raw = tifffile.imread(fixture.source)
    expected = authored_labels(fixture.case)
    saved = project.load_array(result["arrays"]["labels"])
    provenance = result["provenance"]
    recipe = provenance["recipe"]
    segmentation = provenance["segmentation"]
    geometry = provenance["geometry"]
    require(
        saved.shape == expected.shape and saved.dtype == np.uint32,
        "Wrong saved label grid",
    )
    require(
        np.array_equal(project.load_array(result["arrays"]["image"]), crop(raw[0])),
        "Saved structural pixels changed",
    )
    require(
        result["source_id"] == fixture.source_id
        and result["source_sha256"] == fixture.source_sha256
        and job["request"]["selection"] == provenance["selection"] == SELECTION
        and geometry["unit"] == "pixel"
        and geometry["axes"] == "YX"
        and geometry["affine"]
        == [
            [1, 0, 0, CROP["x"]],
            [0, 1, 0, CROP["y"]],
            [0, 0, 1, 0],
            [0, 0, 0, 1],
        ]
        and project.review_state(result["id"]) is None
        and provenance["job_id"] == job["id"]
        and provenance["measurement_basis"]
        == "raw-selected-channel-values-on-result-grid"
        and recipe["measurement_channels"] == [1]
        and not recipe["steps"]
        and not recipe["gates"]
        and segmentation["method"] == EXPECTED_METHOD[fixture.case]
        and segmentation["dimensions"] == 2
        and segmentation["threshold"] == 50
        and segmentation["polarity"] == "bright",
        "Saved scientific method, source, scope, review, or provenance differs",
    )
    rows = {row["label"]: row for row in provenance["measurements"]}
    require(
        len(rows) == len(provenance["measurements"]) == 2, "Wrong saved object count"
    )
    require(
        np.array_equal(saved == 0, expected == 0),
        "Foreground differs from the authored mask",
    )
    matched, numbers = set(), []
    reporter = crop(raw[1])
    for expected_id in (1, 2):
        region = expected == expected_id
        label = int(saved[region][0])
        require(
            label in rows and label not in matched, "Object masks were merged or split"
        )
        require(np.array_equal(saved == label, region), "Instance boundary differs")
        matched.add(label)
        values = reporter[region]
        total = int(values.sum())
        count = int(values.size)
        row = rows[label]
        intensity = row["intensity"]
        require(list(intensity) == ["2: Reporter"], "Unexpected measurement channel")
        stats = intensity["2: Reporter"]
        require(
            row["voxel_count"] == row["measure"] == count
            and row["measure_kind"] == "area"
            and row["measure_unit"] == "pixel^2"
            and row["index_axes"] == "YX"
            and np.array_equal(row["centroid_index"], np.argwhere(region).mean(axis=0))
            and stats["sum"] == total
            and stats["mean"] == total / count
            and stats["min"] == values.min()
            and stats["max"] == values.max(),
            "Saved area, centroid, or raw-channel statistics differ from the TIFF",
        )
        numbers.append((count, total / count))
    return sorted(numbers)
