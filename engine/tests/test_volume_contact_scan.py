"""Compare streamed native label contacts to an independent coordinate walk."""

import itertools
import json

import numpy as np
import pytest

from loci_engine.quantitative import Geometry
from loci_engine.research_annotations import label_array_sha256
from loci_engine.research_project import ResearchProject
from loci_engine.volume_contact_scan import scan_contacts

OFFSET = (17, 23, 41)
HIGH = 2**32 - 1
# Orthogonal X, Y, Z step lengths 2, 3, 5 after rotation, translation and reflection.
GRID = Geometry(
    "ZYX",
    ((1.2, -2.4, 0, 11), (1.6, 1.8, 0, -8), (0, 0, -5, 7), (0, 0, 0, 1)),
    "um",
)


@pytest.fixture
def study(tmp_path):
    return ResearchProject.create(tmp_path / "contacts.loci-study", "Contact measurements")


def _walk(labels):
    counts, anchors, faces, contact_anchors = {}, {}, {}, {}
    for z, y, x in np.ndindex(labels.shape):
        here = int(labels[z, y, x])
        if here == 0:
            continue
        point = [x + OFFSET[0], y + OFFSET[1], z + OFFSET[2]]
        counts[here] = counts.get(here, 0) + 1
        anchors.setdefault(here, point)
        for axis in range(3):
            neighbour = [x, y, z]
            if neighbour[axis] == 0:
                continue
            neighbour[axis] -= 1
            there = int(labels[tuple(neighbour[::-1])])
            if there in (0, here):
                continue
            pair = tuple(sorted((here, there)))
            faces.setdefault(pair, [0, 0, 0])[axis] += 1
            other = point.copy()
            other[axis] -= 1
            contact_anchors.setdefault(pair, (point, other) if here < there else (other, point))
    return counts, anchors, faces, contact_anchors


@pytest.mark.parametrize("shape", [(7, 4, 5), (5, 1, 3), (2, 3, 1), (6, 1, 1)])
def test_arbitrary_chunk_seams_match_walk(study, shape):
    palette = np.array([0, 0, 7, 65536, 2**31 + 8, HIGH], dtype=np.uint32)
    labels = np.random.default_rng(70).choice(palette, shape)
    counts, anchors, faces, contact_anchors = _walk(labels)
    descriptor = study.store_array(labels)
    for n in (1, 3, 5, 11, 19, 20, 21, 67, 256):
        result = scan_contacts(study, descriptor, OFFSET, GRID, chunk_bytes=4 * n)
        assert json.loads(json.dumps(result, allow_nan=False)) == result
        assert result["label_sha256"] == label_array_sha256(labels)
        assert result["unit"] == "um"
        assert [obj["label"] for obj in result["objects"]] == sorted(counts)
        for obj in result["objects"]:
            label = obj["label"]
            assert obj["voxels"] == counts[label]
            assert obj["anchor_xyz"] == anchors[label]
            assert obj["volume"] == pytest.approx(counts[label] * 30)
        assert [(p["a"], p["b"]) for p in result["contacts"]] == sorted(faces)
        for row in result["contacts"]:
            pair = row["a"], row["b"]
            assert row["faces_xyz"] == faces[pair]
            assert (row["anchor_a_xyz"], row["anchor_b_xyz"]) == contact_anchors[pair]
            x, y, z = faces[pair]
            assert row["area"] == pytest.approx(x * 15 + y * 10 + z * 6)


def test_sparse_faces_over_block_and_plane_edges(study, monkeypatch):
    # XY is just over one compute block. Move one corner of a flat boundary
    # by one voxel. Both new side faces count and the Z face is relocated.
    side = 257
    labels = np.full((4, side, side), HIGH, dtype=np.uint32)
    labels[:2] = 11
    labels[2, 0, 0] = 11
    descriptor = study.store_array(labels)
    monkeypatch.setattr(study, "load_array", lambda *_: pytest.fail("dense read"))
    geometry = Geometry.diagonal((5, 3, 2), "um")
    rows = scan_contacts(study, descriptor, OFFSET, geometry, chunk_bytes=4 * (side**2 + 17))
    assert [o["voxels"] for o in rows["objects"]] == [2 * side**2 + 1, 2 * side**2 - 1]
    assert all(o["volume"] == o["voxels"] * 30 for o in rows["objects"])
    assert rows["contacts"] == [
        {
            "a": 11,
            "b": HIGH,
            "faces_xyz": [1, 1, side**2],
            "area": pytest.approx(15 + 10 + side**2 * 6),
            "anchor_a_xyz": [17, 23, 43],
            "anchor_b_xyz": [18, 23, 43],
        }
    ]


def test_corners_edges_background_and_flat_wraps_do_not_count(study):
    geometry = Geometry.diagonal((1, 1, 1))
    labels = np.zeros((3, 3, 3), dtype=np.uint32)
    assert scan_contacts(study, study.store_array(labels), OFFSET, geometry)["objects"] == []
    labels[0, 0, 2], labels[0, 1, 0] = 1, 2
    labels[0, 2, 2], labels[1, 0, 0] = 3, 4
    labels[1, 1, 1] = 5
    labels[2, 2, 2] = 1
    result = scan_contacts(study, study.store_array(labels), OFFSET, geometry, chunk_bytes=4)
    assert result["unit"] == "pixel"
    assert result["contacts"] == []
    assert [o["volume"] for o in result["objects"]] == [2, 1, 1, 1, 1]


def test_guard_and_whole_file_hash_even_on_background(study):
    descriptor = study.store_array(np.zeros((4, 256, 256), dtype=np.uint32))
    path = study.arrays / (descriptor["sha256"] + ".npy")
    with path.open("r+b") as stream:
        stream.seek(-1, 2)
        stream.write(b"\x01")
    calls = 0

    def cancel():
        nonlocal calls
        calls += 1
        if calls == 2:
            raise InterruptedError("cancelled within first I/O chunk")

    with pytest.raises(InterruptedError, match="cancelled"):
        scan_contacts(study, descriptor, OFFSET, GRID, guard=cancel)
    with pytest.raises(ValueError, match="hash"):
        scan_contacts(study, descriptor, OFFSET, GRID)


def test_output_and_scratch_bounds_are_refusals(study):
    labels = np.arange(1, 4098, dtype=np.uint32).reshape(17, 1, 241)
    with pytest.raises(ValueError, match="4096 distinct"):
        scan_contacts(study, study.store_array(labels), OFFSET, GRID, chunk_bytes=4096)
    # Separate the pairs with background. Exactly 8,193 distinct faces.
    contacts = list(itertools.islice(itertools.combinations(range(1, 130), 2), 8193))
    pairs = np.zeros((2, 2 * len(contacts), 3), dtype=np.uint32)
    pairs[0, ::2, :2] = contacts
    accepted = study.store_array(pairs[:, :-2].copy())
    assert len(scan_contacts(study, accepted, OFFSET, GRID)["contacts"]) == 8192
    with pytest.raises(ValueError, match="8192 distinct"):
        scan_contacts(study, study.store_array(pairs), OFFSET, GRID)
    with pytest.raises(ValueError, match="XY label plane"):
        scan_contacts(study, {"shape": [2, 4096, 4097]}, OFFSET, GRID)


def test_reject_incompatible_coordinates_and_unrepresentable_measurement(study):
    descriptor = study.store_array(np.ones((2, 1, 1), dtype=np.uint32))
    with pytest.raises(ValueError, match="XYZ offset"):
        scan_contacts(study, descriptor, [3, True, 4], GRID)
    with pytest.raises(ValueError, match="ZYX geometry"):
        scan_contacts(study, descriptor, OFFSET, Geometry.diagonal((1, 1)))
    giant = Geometry("ZYX", tuple(map(tuple, np.diag([1e103, 1e103, 1e102, 1]))))
    with pytest.raises(ValueError, match="finite"):
        scan_contacts(study, descriptor, OFFSET, giant)
