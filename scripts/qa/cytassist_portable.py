"""Source roundtrip on the two pinned 10x acquisitions. Pass the explicit fixture root."""

import argparse
import json
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

from cytassist_oracle import FILES, PRIMARY, oracle, verify_study

from loci_engine import cytassist_view, research_cytassist
from loci_engine.research_project import ResearchProject
from loci_engine.workbench import Workbench


def cli(*args):
    return json.loads(
        subprocess.check_output(
            [sys.executable, "-m", "loci_engine.cli", "--json", *map(str, args)]
        )
    )


def check(root, temp):
    reference = oracle(root)
    project = ResearchProject.create(temp / "source.loci-study", "Two coronal sections")
    wb = Workbench(project)
    bindings = []
    originals = temp / "inputs"
    try:
        for section in reference["sections"]:
            paths = {}
            for role, relative in FILES.items():
                destination = originals / section["section_id"] / relative
                destination.parent.mkdir(exist_ok=True, parents=True)
                shutil.copyfile(root / section["section_id"] / relative, destination)
                paths[role] = str(destination)
            source = wb.import_native(paths["hires_image"])
            record = research_cytassist.import_section(
                project,
                {
                    **{
                        k: section[k]
                        for k in ("sample_id", "library_id", "section_id", "space_ranger_version")
                    },
                    "source_id": source["id"],
                    "matrix_path": paths["matrix"],
                    "positions_path": paths["positions"],
                    "scalefactors_path": paths["scale_factors"],
                },
            )["section"]
            bindings.append({k: record[k] for k in ("id", "source_id", "source_sha256")})
        barcode = section["controls"]["repeat_positive"]
        view = cytassist_view.save_view(
            project,
            {
                "expected_revision": 0,
                "view": dict(
                    active=bindings[1],
                    comparison=bindings[0],
                    feature_id=PRIMARY,
                    barcode=barcode,
                    color_transform="linear",
                    scale_scope="shared",
                    opacity=0.45,
                    show_overlay=True,
                    show_excluded=False,
                ),
            },
        )
        roi = wb.execute(
            "annotate_source",
            dict(
                source_id=source["id"],
                source_sha256=source["sha256"],
                expected_revision=0,
                action="add",
                annotation=dict(
                    kind="rectangle",
                    label="Portable ROI",
                    color="#ffcc66",
                    z=0,
                    t=0,
                    points=[
                        {"x": x, "y": y}
                        for x, y in [(100, 100), (300, 100), (300, 400), (100, 400)]
                    ],
                ),
            ),
        )
    finally:
        wb.close()
    archive = temp / "pair.zip"
    receipt = cli(
        "export-study",
        "--project",
        project.root,
        "--destination",
        archive,
        "--include-cytassist-originals",
    )
    originals.rename(temp / "inputs-offline")
    reopened = temp / "restored.loci-study"
    cli("import-study", "--archive", archive, "--destination", reopened)
    checked = verify_study(reopened, reference)
    project = ResearchProject(reopened)
    assert cytassist_view.get_view(project) == view
    wb = Workbench(project)
    try:
        annotations = wb.execute("source_annotations", {"source_id": source["id"]})
        assert (
            annotations["annotations"] == roi["annotations"]
            and annotations["revision"] == roi["revision"]
        )
    finally:
        wb.close()
    summaries = []
    for binding, expected, persisted in zip(
        bindings, reference["sections"], checked["sections"], strict=True
    ):
        assert all(persisted[key] == value for key, value in binding.items())
        summary = research_cytassist.query(
            project, "gene", dict(id=binding["id"], feature_id=PRIMARY, offset=0, limit=1)
        )["summary"]
        assert summary == {
            k: expected["features"][PRIMARY][k]
            for k in ("total_umi", "positive_spots", "zero_spots")
        }
        summaries.append(
            dict(
                section_id=expected["section_id"],
                in_tissue_count=expected["in_tissue_count"],
                **summary,
            )
        )
    values = [
        research_cytassist.query(
            project, "lookup", dict(id=b["id"], barcode=barcode, feature_id=PRIMARY)
        )["umi"]
        for b in bindings
    ]
    assert (
        values
        == [s["positions"][barcode]["umis"][PRIMARY] for s in reference["sections"]]
        == [101, 111]
    )
    return dict(
        archive=receipt,
        sections=checked["sections"],
        feature_id=PRIMARY,
        summaries=summaries,
        barcode=barcode,
        umi=values,
        roi_revision=roi["revision"],
        view_revision=view["revision"],
    )


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("fixture_root", type=Path)
    args = parser.parse_args()
    with tempfile.TemporaryDirectory() as directory:
        print(json.dumps(check(args.fixture_root, Path(directory).resolve()), indent=2))
