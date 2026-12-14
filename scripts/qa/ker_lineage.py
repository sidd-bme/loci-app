"""Offline, pinned comparison of publisher-supplied point tracks, not Loci predictions.

Ker et al., Scientific Data 5:180237, doi:10.1038/sdata.2018.237.
Dataset 01, control exp1_F0001, doi:10.17605/OSF.IO/YSAQ2, CC BY 4.0.
Keep raw XML and TIFFs outside source control. No network or unpinned XML parser.
These associations on three partially traced families are not CTC/TRA scores.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import math
import xml.etree.ElementTree as ET
from collections import Counter, defaultdict
from dataclasses import dataclass
from itertools import pairwise
from pathlib import Path

import numpy as np
import tifffile
from loci_engine.native_image import NativeImageSession, NativeSelection
from scipy.spatial import cKDTree

HUMAN = "Human exp1_F0001 Data.xml"
MACHINE = "Computer exp1_F0001 Data.xml"
SCHEMA_FILE = "CellTrackingAnnotationSchema.xsd"
PINS = {
    HUMAN: "79a6ee921634305e05f1d7cda091864d674fca6e6913738828d2ca1455ff8063",
    MACHINE: "df4e908a0553e9f7954a1b0314207ff1f01692bb80c2106b283c3ae0c77cabfe",
    SCHEMA_FILE: "7056fc8172dc114c106f6954b9506f12a4627aff34e849df338e49fb18b0d1c6",
}
FRAMES = {
    "exp1_F0001-00111.tif": "ddbbfedf5ef7b73a32fca103c56fb2b56b5bfc55c6437b10a73b79bf168024fa",
    "exp1_F0001-00112.tif": "d5501bc8b677d23e8b0684925cc43e8291c121dda08a62186c5039cbdf69b466",
    "exp1_F0001-00113.tif": "ff2500b342a53b862c5a90f98269e630bf3c08df57c2b6d9bf221959f3deba24",
    "exp1_F0001-00114.tif": "26318fe19324c7389322e544f145ade1fc16cd287741f05a9e281f5ef9f99b58",
    "exp1_F0001-00115.tif": "c942d937ca50db320ad1362a757b021843d30646e5a6d0f51f18571f4d2e974c",
    "exp1_F0001-00116.tif": "08ae30226f0d8cb01e94180814920e43abee54481a6a1258994ac7651fa9daab",
    "exp1_F0001-00117.tif": "887f8c7039728d2351dea0b2c9c9d613eba60c33935c953be2bd72e43f857c24",
    "exp1_F0001-00118.tif": "021ad6837d3e5f9b7c87dc26e5a20c88f052a124b3145ec2d767bae1a4f35fbc",
    "exp1_F0001-00119.tif": "c1a53251031fd3b22fb45b5b7c511cac0f9c54315697e910bf5c40372c92e850",
    "exp1_F0001-00120.tif": "21c86f234ded8cfa7eb2da57122830637fccfdf9ec0e71cc3e88080685e06fd6",
}
PINS.update(FRAMES)
FRAME_SECONDS = 300
WIDTH = 1392
HEIGHT = 1040
GATES_PX = (5, 10, 15)
DIVISION_WINDOW = 2


@dataclass(frozen=True, slots=True)
class Point:
    track: int
    frame: int
    x: float
    y: float
    interpolated: bool = False


@dataclass(frozen=True, slots=True)
class FamilyData:
    observations: dict[tuple[int, int], Point]
    children: dict[int, tuple[int, int]]
    frames: dict[int, list[Point]]
    last: dict[int, int]
    first: dict[int, int]
    incoming: dict[int, int]
    missing: dict[tuple[int, int], str]

    @classmethod
    def from_tracks(cls, points, children, missing=None):
        missing = dict(missing or {})
        obs, first, last, incoming = {}, {}, {}, {}
        frames = defaultdict(list)
        for p in points:
            if (p.track, p.frame) in obs or not (0 <= p.x < WIDTH and 0 <= p.y < HEIGHT):
                raise ValueError("Duplicate or invalid track position")
            if p.frame < 0:
                raise ValueError("Frame indices must be non-negative")
            first[p.track] = min(p.frame, first.get(p.track, p.frame))
            last[p.track] = max(p.frame, last.get(p.track, p.frame))
            obs[p.track, p.frame] = p
            frames[p.frame].append(p)
        for (track, frame), status in missing.items():
            if (
                (track, frame) in obs
                or status not in {"11", "18"}
                or track not in first
                or frame < 0
            ):
                raise ValueError("Unexpected missing coordinate")
            first[track] = min(first[track], frame)
            last[track] = max(last[track], frame)
        if not obs or sum(last[t] - first[t] + 1 for t in first) != len(obs) + len(missing):
            raise ValueError("This fixture requires nonempty contiguous tracks")
        for parent, daughters in children.items():
            if len(daughters) != 2 or parent not in last:
                raise ValueError("Expected exactly two daughters")
            for child in daughters:
                if child in incoming or first.get(child) != last[parent] + 1:
                    raise ValueError("Expected one parent and a consecutive division")
                incoming[child] = parent
        return cls(obs, children, dict(frames), last, first, incoming, missing)

    def links(self, start, end):
        for (track, frame), p in self.observations.items():
            if start <= frame < end:
                children = (track,) if frame < self.last[track] else self.children.get(track, ())
                for d in children:
                    # Missing coordinates are neither zero-valued detections nor inferred links.
                    child = self.observations.get((d, frame + 1))
                    if child is not None:
                        yield p, child

    def summary(self):
        return dict(
            roots=len(self.first) - len(self.incoming),
            tracks=len(self.first),
            divisions=len(self.children),
            records=len(self.observations) + len(self.missing),
            positions=len(self.observations),
            missing_by_status=dict(Counter(self.missing.values())),
            interpolated=sum(p.interpolated for p in self.observations.values()),
            first_frame=min(self.frames),
            last_frame=max(self.frames),
        )


def _pinned(root, name, limit):
    path = root / name
    if path.is_symlink() or not path.is_file() or path.stat().st_size > limit:
        raise ValueError("Expected regular pinned fixture")
    with path.open("rb") as f:
        data = f.read(limit + 1)
    if len(data) > limit or hashlib.sha256(data).hexdigest() != PINS[name]:
        raise ValueError(f"Fixture has changed: {name}")
    return data


def annotations(root, name):
    if name not in (HUMAN, MACHINE):
        raise ValueError("Unknown annotation fixture")
    raw = _pinned(root, name, 20_000_000)
    if b"<!" in raw:
        raise ValueError("Unexpected markup")
    tree = ET.fromstring(raw)
    points, children, seen, missing = [], {}, set(), {}
    for track in tree.iter("a"):
        identity = int(track.attrib["id"])
        if identity in seen:
            raise ValueError("Duplicate track identity")
        seen.add(identity)
        daughters = tuple(int(d.attrib["id"]) for d in track.findall("as/a"))
        if daughters:
            children[identity] = daughters
        for point in track.findall("ss/s"):
            if name == MACHINE and point.get("x") == point.get("y") == "NaN":
                key = identity, int(point.attrib["i"])
                if key in missing:
                    raise ValueError("Duplicate missing coordinate")
                missing[key] = point.attrib["s"]
                continue
            if point.get("f") not in (None, "I"):
                raise ValueError("Unexpected interpolation flag")
            points.append(
                Point(
                    identity,
                    int(point.attrib["i"]),
                    float(point.attrib["x"]),
                    float(point.attrib["y"]),
                    point.get("f") == "I",
                )
            )
    return FamilyData.from_tracks(points, children, missing)


def unique_nearest(origins, targets, radius):
    """Refuse equidistant matches. A coordinate can be repeated by distinct tracks."""
    if not origins or not targets:
        return {}
    kd = cKDTree([(p.x, p.y) for p in targets])
    distances, indices = kd.query([(p.x, p.y) for p in origins], k=2, workers=1)
    result = {}
    for p, (a, b), (i, _) in zip(origins, distances, indices, strict=True):
        if a <= radius and not math.isclose(a, b, abs_tol=1e-9, rel_tol=1e-12):
            result[p] = targets[i]
    return result


def associate(reference, candidate, radius, start, end):
    if not math.isfinite(radius) or radius <= 0:
        raise ValueError("Choose a positive finite pixel distance")
    matched = {}
    for frame in range(start, end + 1):
        a = reference.frames.get(frame, [])
        b = candidate.frames.get(frame, [])
        forward = unique_nearest(a, b, radius)
        backward = unique_nearest(b, a, radius)
        matched.update((p, q) for p, q in forward.items() if backward.get(q) == p)
    return matched


def interruptions(reference, matched, start, end):
    """Count only bounded runs of unmatched observations within a reference track."""
    runs = []
    for track in reference.first:
        a, b = max(start, reference.first[track]), min(end, reference.last[track])
        anchors = (i for i in range(a, b + 1) if reference.observations.get((track, i)) in matched)
        runs.extend(j - i - 1 for i, j in pairwise(anchors) if j > i + 1)
    return dict(bounded_runs=len(runs), positions=sum(runs), longest=max(runs, default=0))


def divisions(reference, candidate, matched, start, end, tolerance):
    """Match the same mother and unordered pair of daughters on common frames.

    At the earlier of the two parent endpoints both tracks must still be mothers.
    At one frame after the later division, both pairs must be distinct daughters.
    Intermediate point associations cannot establish a division on their own.
    """
    counts = Counter()
    rows = []
    for parent, daughters in sorted(reference.children.items()):
        frame = reference.last[parent]
        if not start <= frame < end:
            counts["outside_shared_window"] += 1
            continue
        candidates = []
        for delta in range(-tolerance, tolerance + 1):
            test = frame + delta
            if not start <= test < end:
                continue
            earlier, later = min(frame, test), max(frame, test) + 1
            anchor = matched.get(reference.observations.get((parent, earlier)))
            if not anchor or candidate.last[anchor.track] != test:
                continue
            branches = candidate.children.get(anchor.track)
            if not branches:
                continue
            paired = [matched.get(reference.observations.get((d, later))) for d in daughters]
            if all(paired) and {p.track for p in paired} == set(branches):
                candidates.append((delta, anchor.track))
        if len(candidates) == 1:
            delta, track = candidates[0]
            rows.append(
                dict(
                    reference_parent=parent,
                    candidate_parent=track,
                    reference_last_frame=frame,
                    delta_frames=delta,
                    delta_s=delta * FRAME_SECONDS,
                )
            )
            counts["supported"] += 1
        else:
            counts["ambiguous" if candidates else "unsupported"] += 1
    if len(set(r["candidate_parent"] for r in rows)) != len(rows):
        raise ValueError("Candidate division reused")
    return dict(
        tolerance_frames=tolerance,
        supported=counts["supported"],
        outside_shared_window=counts["outside_shared_window"],
        ambiguous=counts["ambiguous"],
        unsupported=counts["unsupported"],
        events=rows,
    )


def compare(reference, candidate, radius):
    start = max(min(reference.frames), min(candidate.frames))
    end = min(max(reference.frames), max(candidate.frames))
    if end <= start:
        raise ValueError("No overlapping link interval")
    matched = associate(reference, candidate, radius, start, end)
    inverse = {q: p for p, q in matched.items()}
    if len(inverse) != len(matched):
        raise ValueError("Association is not one to one")
    actual = set(reference.links(start, end))
    proposed = set(candidate.links(start, end))
    assessable = {(a, b) for a, b in actual if a in matched and b in matched}
    mapped = {(inverse[a], inverse[b]) for a, b in proposed if a in inverse and b in inverse}
    retained = assessable & mapped
    missed = assessable - mapped
    spurious = mapped - assessable
    # An identity-switch candidate requires an ordinary reference continuation,
    # two matched endpoints, a change of predicted track ID and no predicted link.
    switches = sum(a.track == b.track and matched[a].track != matched[b].track for a, b in missed)
    coverage = {}
    for flag, label in [(False, "placed"), (True, "interpolated")]:
        group = [
            p
            for p in reference.observations.values()
            if p.interpolated == flag and start <= p.frame <= end
        ]
        coverage[label] = {"total": len(group), "matched": sum(p in matched for p in group)}
    return dict(
        radius_px=radius,
        shared_frames_inclusive=[start, end],
        points=coverage,
        reference_links=len(actual),
        matched_endpoints=len(assessable),
        unassessable=len(actual) - len(assessable),
        retained=len(retained),
        missed=len(missed),
        spurious=len(spurious),
        candidate_links_outside_scope=len(proposed) - len(mapped),
        identity_switch_candidates=switches,
        unmatched_spans=interruptions(reference, matched, start, end),
        placed_only_links={
            "total": sum(not a.interpolated and not b.interpolated for a, b in actual),
            "retained": sum(not a.interpolated and not b.interpolated for a, b in retained),
            "missed": sum(not a.interpolated and not b.interpolated for a, b in missed),
            "spurious": sum(not a.interpolated and not b.interpolated for a, b in spurious),
        },
        divisions=divisions(reference, candidate, matched, start, end, DIVISION_WINDOW),
    )


def lag_check(reference, candidate):
    """Diagnostic only. Never adjust either index from these proximity measurements."""
    trees = {
        frame: cKDTree([(p.x, p.y) for p in positions])
        for frame, positions in candidate.frames.items()
    }
    start = max(min(reference.frames), min(candidate.frames) + 12)
    end = min(max(reference.frames), max(candidate.frames) - 12)
    placed = {
        f: [(p.x, p.y) for p in points if not p.interpolated]
        for f, points in reference.frames.items()
        if start <= f <= end
    }
    rows = []
    for delta in range(-12, 13):
        values = []
        for frame, coords in placed.items():
            if coords:
                distances, _ = trees[frame + delta].query(coords, k=1)
                values.extend(distances)
        rows.append(
            dict(
                candidate_frame_delta=delta,
                positions=len(values),
                median_nearest_px=float(np.median(values)),
            )
        )
    return dict(
        scope=("Nearest distances for placed points. Motion and tracking lag can confound this."),
        shared_frames=[start, end],
        lag_applied=0,
        by_shift=rows,
    )


def verify_images(root: Path, reference: FamilyData):
    import io

    observations = []
    for filename, digest in FRAMES.items():
        data = _pinned(root, filename, 4 * 1024**2)
        frame = int(filename.removesuffix(".tif").split("-")[-1]) - 1
        manual = reference.frames[frame]
        independent = tifffile.imread(io.BytesIO(data))
        if independent.shape != (HEIGHT, WIDTH) or independent.dtype != np.uint16:
            raise ValueError("Unexpected source geometry or dtype")
        with NativeImageSession(root / filename, expected_sha256=digest) as session:
            raw = session.read_region(NativeSelection(0, 0, WIDTH, HEIGHT))
            if (
                raw.axes != "YX"
                or raw.pixels.dtype != independent.dtype
                or not np.array_equal(raw.pixels, independent)
            ):
                raise ValueError("Full-resolution data changed during native image access")
            for point in manual:
                x = max(0, min(WIDTH - 65, math.floor(point.x) - 32))
                y = max(0, min(HEIGHT - 65, math.floor(point.y) - 32))
                region = session.read_region(NativeSelection(x, y, 65, 65))
                if not np.array_equal(region.pixels, independent[y : y + 65, x : x + 65]):
                    raise ValueError("Native frame crop changed XY alignment")
        observations.append(
            dict(
                filename=filename,
                sha256=digest,
                xml_frame=frame,
                image_pixels=independent.size,
                region_checks=len(manual),
                placed_positions=sum(not p.interpolated for p in manual),
            )
        )
    return observations


def run(root):
    _pinned(root, SCHEMA_FILE, 65536)
    human = annotations(root, HUMAN)
    machine = annotations(root, MACHINE)
    observed = human.summary()
    if observed != dict(
        roots=3,
        tracks=81,
        divisions=39,
        records=14231,
        positions=14231,
        missing_by_status={},
        interpolated=10948,
        first_frame=0,
        last_frame=1012,
    ):
        raise ValueError("Human family extraction changed")
    if machine.summary() != dict(
        roots=1192,
        tracks=2370,
        divisions=589,
        records=224715,
        positions=223509,
        missing_by_status={"11": 418, "18": 788},
        interpolated=0,
        first_frame=0,
        last_frame=1002,
    ):
        raise ValueError("Historical graph extraction changed")
    if human.last[1] != 116 or len(human.children[1]) != 2:
        raise ValueError("Unexpected first reference division")
    return dict(
        schema="loci.ker-traced-families/v1",
        subject="Publisher computer XML vs three traced families",
        sequence="Dataset 01, control exp1_F0001",
        data_doi="10.17605/OSF.IO/YSAQ2",
        source="Ker et al., Scientific Data (2018), doi:10.1038/sdata.2018.237, CC BY 4.0",
        hashes=PINS,
        nominal_interval_s=FRAME_SECONDS,
        native_shape_yx=[HEIGHT, WIDTH],
        human=observed,
        computer=machine.summary(),
        frame_checks=verify_images(root, human),
        lag_diagnostic=lag_check(human, machine),
        comparisons=[compare(human, machine, radius) for radius in GATES_PX],
        limits=[
            "Original computer tracks, not a Loci or OrganoidTracker prediction.",
            "Exploratory reciprocal nearest point matches within each frame. Ties abstain.",
            "Only links with two associated endpoints in the shared interval are assessed.",
            "Computer XML has 1,206 paired NaNs. Exclude those points and incident links.",
            "A switch candidate can reflect tracking, coordinate error or incomplete association.",
            "Unmatched runs are bounded gaps in association, not known missing acquisitions.",
            "Unsupported division matches are not confirmed false negatives.",
            "The frame checks cover ten images only. Frames and siblings are correlated.",
        ],
    )


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--fixtures", type=Path, required=True)
    ap.add_argument("--output", type=Path, required=True)
    args = ap.parse_args()
    if args.output.resolve().is_relative_to(args.fixtures.resolve()):
        raise ValueError("Keep comparison results outside the fixture directory")
    encoded = json.dumps(run(args.fixtures.resolve(strict=True)), indent=2, allow_nan=False)
    with args.output.open("x", encoding="utf-8") as stream:
        stream.write(encoded + "\n")


if __name__ == "__main__":
    main()
