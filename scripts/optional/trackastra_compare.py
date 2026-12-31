"""Inspect a saved Loci tracking revision against Trackastra, without changing the study."""

from __future__ import annotations

import argparse
import os
import sys
from contextlib import closing
from pathlib import Path

if __name__ == "__main__":
    if not sys.flags.isolated:
        raise SystemExit("Run with python -I as shown in scripts/optional/TRACKASTRA.md.")
    for key in (
        "OMP_NUM_THREADS",
        "OPENBLAS_NUM_THREADS",
        "MKL_NUM_THREADS",
        "VECLIB_MAXIMUM_THREADS",
        "NUMEXPR_NUM_THREADS",
    ):
        os.environ[key] = "1"
    checkout = Path(__file__).resolve().parents[2]
    sys.path[:0] = [str(checkout / "engine/src"), str(checkout)]

from loci_engine.research_project import ResearchProject, canonical_json
from loci_engine.trackastra import _preview
from loci_engine.workbench import Workbench


def compare(study, result_id, revision, weights):
    project = ResearchProject.open_readonly_viewer(study)
    with closing(Workbench(project)) as workbench:
        return _preview(workbench, result_id, revision, weights)


def _list(study):
    project = ResearchProject.open_readonly_viewer(study)
    query = {
        "project_id": project.meta["project_id"],
        "visibility": "visible",
        "source_id": None,
        "disposition": "all",
        "query": "temporal-tracking",
        "limit": 50,
        "cursor": None,
    }
    print("Saved tracking revisions (eligibility checked at comparison)")
    print("Created  Review  Source ID  Result ID  Revision SHA-256")
    while True:
        page = project.search_saved_results(study, query)
        for item in page["items"]:
            if item["kind"] == "temporal-tracking":
                print(
                    item["created_at"],
                    item["disposition"],
                    item["source_id"],
                    item["id"],
                    item["revision_hash"],
                )
        query["cursor"] = page["next_cursor"]
        if not query["cursor"]:
            return


def _show(report):
    print(report["interpretation"])
    print("Trackastra general_2d v0.3.0 · CPU ·", report["clock_basis"])
    frames = report["frames"]
    total = sum(len(f["objects"]) for f in frames)
    print(
        f"{total} objects in {len(frames)} frames "
        f"from {frames[0]['time_s']:.12g} to {frames[-1]['time_s']:.12g} s"
    )
    settings = report["baseline"]["settings"]
    print("Loci", settings["method"], "·", report["baseline"]["result_id"])
    if settings["max_distance"] is not None:
        print("Loci distance limit", settings["max_distance"], "µm")
    if "max_speed" in settings:
        print("Loci speed limit", settings["max_speed"], "µm/s")
    if "max_gap_seconds" in settings:
        print("Loci interval limit", settings["max_gap_seconds"], "s")
    print("Trackastra uses pixel distances and frame indices. Scores are uncalibrated.")
    print("  ".join(f"{k.replace('_', ' ')} {v}" for k, v in report["counts"].items()))
    print("Disagreements, competing links and Loci uncertainty · zero-based T and source Y/X")
    print(
        " From    To       Label     Y px    X px   Loci target  Model target"
        "   Loci µm  Model µm      Score   State"
    )

    def distance(value):
        return "—" if value is None else f"{value:.3f}"

    for row in report["rows"]:
        if (
            row["state"] in ("same_link", "both_unlinked")
            and not row["loci_uncertain"]
            and not row["competing_model_links"]
        ):
            continue
        y, x = row["centroid_yx_px"]
        score = "—" if row["model_score"] is None else f"{row['model_score']:.8f}"
        print(
            f"{row['from_t']:6} {row['to_t']:5} {row['source_label']:>10} {y:7.2f} {x:7.2f}"
            f" {row['loci_target'] or '—':>11} {row['model_target'] or '—':>13}"
            f" {distance(row['loci_distance_um']):>9} {distance(row['model_distance_um']):>9}"
            f" {score:>10}   {row['state'].replace('_', ' ')}"
            + (" (Loci uncertain)" if row["loci_uncertain"] else "")
            + (" (outside Loci limits)" if row["model_outside_loci_limits"] else "")
        )
        for other in row["competing_model_links"]:
            print(
                f"    Competing target {other['target_label']}  {other['distance_um']:.3f} µm"
                f"  score {other['score']:.8f}"
                + (" (outside Loci limits)" if other["outside_loci_limits"] else "")
            )
    print(report["unselected_proposals"], "competing model links omitted by one-to-one matching.")
    print("Use --json for all observations, scores, competing links and revision identities.")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    modes = parser.add_subparsers(dest="mode", required=True)
    modes.add_parser(
        "list", help="List visible tracking IDs and revisions without running a model."
    ).add_argument("study", type=Path)
    run = modes.add_parser(
        "compare", help="Run a private CPU comparison using the original model ZIP."
    )
    run.add_argument("study", type=Path)
    run.add_argument("result_id")
    run.add_argument("revision")
    run.add_argument("weights", type=Path)
    run.add_argument(
        "--json", action="store_true", help="Print full local preview instead of the review table."
    )
    args = parser.parse_args()
    if args.mode == "list":
        _list(args.study)
    else:
        report = compare(args.study, args.result_id, args.revision, args.weights)
        if args.json:
            print(canonical_json(report))
        else:
            _show(report)


if __name__ == "__main__":
    try:
        main()
    except (OSError, ValueError, KeyError, IndexError, TypeError, RuntimeError) as error:
        raise SystemExit(f"Comparison unavailable. {error}") from None
