"""Tests for pure Python OrganoidTracker lineage edit replay primitives."""

from __future__ import annotations

import copy
import random
import time

import pytest

from loci_engine.lineage_edits import MAX_EDITS, MAX_NODES, replay, replay_history


def _make_graph(nodes, edges, *, first=0, extra=None):
    graph = {"first": first, "nodes": nodes, "edges": edges}
    if extra:
        graph.update(extra)
    return graph


def _simple_branch_graph():
    # t=10: 0, 5
    # t=11: 1, 2, 6
    # t=12: 3, 4
    # t=14: 7
    nodes = [
        [10, 1.0, 2.0, 0.0],  # 0
        [11, 1.5, 2.0, 0.0],  # 1
        [11, 2.5, 2.0, 0.0],  # 2
        [12, 1.5, 3.0, 0.0],  # 3
        [12, 2.5, 3.0, 0.0],  # 4
        [10, 8.0, 2.0, 0.0],  # 5
        [11, 8.5, 2.0, 0.0],  # 6
        [14, 4.0, 4.0, 1.0],  # 7
    ]
    # Intentionally unsorted edge list, with 0, 0.0, None, and positive floats.
    edges = [
        [5, 6, 0.0, None],
        [0, 2, None, 0],
        [0, 1, 0.75, 0.9],
        [1, 3, 1.0, 0.5],
    ]
    return _make_graph(
        nodes,
        edges,
        first=10,
        extra={
            "id": "a" * 32,
            "graph_sha256": "b" * 64,
            "schema": "loci.organoidtracker-aut-v1/1",
            "source_id": "src_1",
            "source_sha256": "c" * 64,
            "series": 0,
            "file_sha256": "d" * 64,
            "origin": "model-output",
            "spacing_xyz_um": [0.25, 0.5, 2.0],
            "interval_s": 30,
        },
    )


def test_empty_replay_exact_keys_sorting_immutability_and_zero_vs_null():
    graph = _simple_branch_graph()
    original_graph = copy.deepcopy(graph)
    edits: list[dict] = []

    result = replay(graph, edits)

    assert set(result) == {"edges", "accepted", "divisions", "gaps"}
    assert result["edges"] == [
        [0, 1, 0.75, 0.9],
        [0, 2, None, 0],
        [1, 3, 1.0, 0.5],
        [5, 6, 0.0, None],
    ]
    # Verify exact None vs int 0 vs float 0.0 preservation.
    assert result["edges"][1][2] is None
    assert result["edges"][1][3] == 0 and type(result["edges"][1][3]) is int
    assert result["edges"][3][2] == 0.0 and type(result["edges"][3][2]) is float
    assert result["edges"][3][3] is None
    assert result["accepted"] == []
    assert result["divisions"] == [0]
    assert result["gaps"] == []
    assert graph == original_graph


def test_accept_preserves_probabilities_and_forbids_noop_or_missing():
    graph = _simple_branch_graph()
    res = replay(
        graph,
        [
            {"op": "accept", "from": 5, "to": 6},
            {"op": "accept", "from": 0, "to": 2},
        ],
    )
    assert res["accepted"] == [[0, 2], [5, 6]]
    assert res["edges"][1] == [0, 2, None, 0]
    assert res["edges"][1][2] is None
    assert res["edges"][1][3] == 0 and type(res["edges"][1][3]) is int
    assert res["edges"][3] == [5, 6, 0.0, None]
    assert res["edges"][3][2] == 0.0 and type(res["edges"][3][2]) is float

    # Duplicate accept is a no-op and must fail.
    with pytest.raises(ValueError, match="already accepted"):
        replay(
            graph,
            [
                {"op": "accept", "from": 5, "to": 6},
                {"op": "accept", "from": 5, "to": 6},
            ],
        )

    # Accepting a human-added link is also a no-op.
    with pytest.raises(ValueError, match="already accepted"):
        replay(
            graph,
            [
                {"op": "link", "from": 2, "to": 4},
                {"op": "accept", "from": 2, "to": 4},
            ],
        )

    # Accepting a missing link fails.
    with pytest.raises(ValueError, match="does not exist"):
        replay(graph, [{"op": "accept", "from": 2, "to": 4}])


def test_break_last_edge_and_readd_as_human_null():
    graph = _make_graph(
        [[0, 0, 0, 0], [1, 1, 0, 0], [3, 2, 0, 0]],
        [[0, 1, 0.0, 0]],
        first=0,
    )

    broken = replay(graph, [{"op": "break", "from": 0, "to": 1}])
    assert broken == {"edges": [], "accepted": [], "divisions": [], "gaps": []}

    # Re-adding a previously broken original edge loses its original 0.0/0 probabilities.
    readded = replay(
        graph,
        [
            {"op": "break", "from": 0, "to": 1},
            {"op": "link", "from": 0, "to": 1},
            {"op": "link", "from": 1, "to": 2},
        ],
    )
    assert readded == {
        "edges": [[0, 1, None, None], [1, 2, None, None]],
        "accepted": [[0, 1], [1, 2]],
        "divisions": [],
        "gaps": [[1, 2]],
    }
    assert readded["edges"][0][2] is None and readded["edges"][0][3] is None

    # Breaking an already-broken edge fails.
    with pytest.raises(ValueError, match="does not exist"):
        replay(
            graph,
            [
                {"op": "break", "from": 0, "to": 1},
                {"op": "break", "from": 0, "to": 1},
            ],
        )


def test_link_forward_gaps_parent_preservation_and_daughter_limit():
    graph = _simple_branch_graph()
    res = replay(
        graph,
        [
            {"op": "link", "from": 2, "to": 4},
            {"op": "link", "from": 2, "to": 7},  # gap: t=11 -> t=14
        ],
    )
    assert [2, 4, None, None] in res["edges"]
    assert [2, 7, None, None] in res["edges"]
    assert res["accepted"] == [[2, 4], [2, 7]]
    assert res["divisions"] == [0, 2]
    assert res["gaps"] == [[2, 7]]

    # Parent preservation: cannot link to node 3 which already has parent 1.
    with pytest.raises(ValueError, match="already has a parent"):
        replay(graph, [{"op": "link", "from": 2, "to": 3}])

    # Daughter limit: node 0 already has two daughters (1 and 2).
    with pytest.raises(ValueError, match="already has two daughters"):
        replay(graph, [{"op": "link", "from": 0, "to": 7}])

    # Link on existing edge is forbidden (use accept instead).
    with pytest.raises(ValueError, match="already exists"):
        replay(graph, [{"op": "link", "from": 0, "to": 1}])

    # Self-loop, same-frame, and backwards links are forbidden.
    for bad in (
        {"op": "link", "from": 2, "to": 2},
        {"op": "link", "from": 1, "to": 2},
        {"op": "link", "from": 3, "to": 2},
    ):
        with pytest.raises(ValueError, match="strictly forward"):
            replay(graph, [bad])


def test_reroute_atomic_slots_gaps_and_readd_null():
    graph = _simple_branch_graph()
    # Node 0 already has 2 daughters (1, 2). Rerouting (0, 2) -> (0, 7) atomically frees 0's slot.
    res_daughter = replay(
        graph,
        [{"op": "reroute", "from": 0, "to": 2, "new_from": 0, "new_to": 7}],
    )
    assert res_daughter["edges"] == [
        [0, 1, 0.75, 0.9],
        [0, 7, None, None],
        [1, 3, 1.0, 0.5],
        [5, 6, 0.0, None],
    ]
    assert res_daughter["accepted"] == [[0, 7]]
    assert res_daughter["divisions"] == [0]
    assert res_daughter["gaps"] == [[0, 7]]

    # Node 3 already has parent 1. Rerouting (1, 3) -> (2, 3) atomically frees 3's parent slot.
    res_parent = replay(
        graph,
        [{"op": "reroute", "from": 1, "to": 3, "new_from": 2, "new_to": 3}],
    )
    assert [2, 3, None, None] in res_parent["edges"]
    assert all(e[:2] != [1, 3] for e in res_parent["edges"])
    assert res_parent["accepted"] == [[2, 3]]

    # Disjoint reroute: break (5, 6) and link (2, 7), then reroute back to (5, 6) -> human null.
    res_roundtrip = replay(
        graph,
        [
            {"op": "reroute", "from": 5, "to": 6, "new_from": 2, "new_to": 7},
            {"op": "reroute", "from": 2, "to": 7, "new_from": 5, "new_to": 6},
        ],
    )
    assert [5, 6, None, None] in res_roundtrip["edges"]
    assert res_roundtrip["accepted"] == [[5, 6]]
    assert res_roundtrip["gaps"] == []

    # Rerouting an accepted gap edge to a consecutive edge clears old accepted and gap entries.
    res_clear_gap = replay(
        graph,
        [
            {"op": "link", "from": 2, "to": 7},
            {"op": "reroute", "from": 2, "to": 7, "new_from": 2, "new_to": 4},
        ],
    )
    assert res_clear_gap["accepted"] == [[2, 4]]
    assert res_clear_gap["gaps"] == []

    # Breaking an accepted gap edge that formed a division clears edges, accepted, divisions, gaps.
    res_break_gap = replay(
        graph,
        [
            {"op": "link", "from": 2, "to": 4},
            {"op": "link", "from": 2, "to": 7},
            {"op": "break", "from": 2, "to": 7},
        ],
    )
    assert res_break_gap["accepted"] == [[2, 4]]
    assert res_break_gap["divisions"] == [0]
    assert res_break_gap["gaps"] == []


def test_stale_and_invalid_reroutes():
    graph = _simple_branch_graph()

    # Stale reroute after break.
    with pytest.raises(ValueError, match="does not exist"):
        replay(
            graph,
            [
                {"op": "break", "from": 1, "to": 3},
                {"op": "reroute", "from": 1, "to": 3, "new_from": 2, "new_to": 3},
            ],
        )

    # Stale reroute after earlier reroute moved the edge.
    with pytest.raises(ValueError, match="does not exist"):
        replay(
            graph,
            [
                {"op": "reroute", "from": 1, "to": 3, "new_from": 2, "new_to": 3},
                {"op": "reroute", "from": 1, "to": 3, "new_from": 2, "new_to": 4},
            ],
        )

    # Stale reroute after division replaced the edge.
    with pytest.raises(ValueError, match="does not exist"):
        replay(
            graph,
            [
                {"op": "division", "parent": 0, "daughters": [1, 4]},
                {"op": "reroute", "from": 0, "to": 2, "new_from": 0, "new_to": 7},
            ],
        )

    # Reroute target already owned by a different parent (no auto-displacement).
    with pytest.raises(ValueError, match="already has a parent"):
        replay(
            graph,
            [{"op": "reroute", "from": 5, "to": 6, "new_from": 2, "new_to": 3}],
        )

    # Reroute target claimed by an earlier edit in the same replay.
    with pytest.raises(ValueError, match="already has a parent"):
        replay(
            graph,
            [
                {"op": "link", "from": 2, "to": 4},
                {"op": "reroute", "from": 5, "to": 6, "new_from": 1, "new_to": 4},
            ],
        )

    # Reroute onto an already-existing sibling edge under the same parent fails.
    with pytest.raises(ValueError, match="already has a parent"):
        replay(
            graph,
            [{"op": "reroute", "from": 0, "to": 1, "new_from": 0, "new_to": 2}],
        )

    # Reroute new_from already has 2 daughters (and differs from old from).
    with pytest.raises(ValueError, match="already has two daughters"):
        replay(
            graph,
            [{"op": "reroute", "from": 5, "to": 6, "new_from": 0, "new_to": 6}],
        )

    # No-op reroute (identical endpoints).
    with pytest.raises(ValueError, match="change at least one endpoint"):
        replay(
            graph,
            [{"op": "reroute", "from": 0, "to": 1, "new_from": 0, "new_to": 1}],
        )

    # Backwards / same-frame reroute.
    with pytest.raises(ValueError, match="strictly forward"):
        replay(
            graph,
            [{"op": "reroute", "from": 1, "to": 3, "new_from": 3, "new_to": 1}],
        )
    with pytest.raises(ValueError, match="strictly forward"):
        replay(
            graph,
            [{"op": "reroute", "from": 1, "to": 3, "new_from": 1, "new_to": 2}],
        )


def test_division_sorting_retention_replacement_different_frames_and_parent_preservation():
    # Node 0 at t=0; node 1 at t=3 (gap), node 2 at t=1 (consecutive), node 3 at t=2 (gap),
    # node 4 at t=0 (other parent), node 5 at t=1 (child of 4).
    graph = _make_graph(
        [
            [0, 0, 0, 0],  # 0
            [3, 1, 0, 0],  # 1 (lower ID, later frame)
            [1, 2, 0, 0],  # 2 (higher ID, earlier frame)
            [2, 3, 0, 0],  # 3
            [0, 5, 0, 0],  # 4
            [1, 5, 1, 0],  # 5
        ],
        [
            [0, 2, 0.0, 0.8],
            [4, 5, 0.9, 0.95],
        ],
        first=0,
    )

    # Pass unsorted daughters [2, 1]: retains original (0, 2) probabilities (0.0, 0.8),
    # adds human (0, 1) with (None, None) as a gap, sorts output by ID.
    edit = {"op": "division", "parent": 0, "daughters": [2, 1]}
    edit_snapshot = copy.deepcopy(edit)
    res = replay(graph, [edit])
    assert edit == edit_snapshot  # input edit is not mutated
    assert res == {
        "edges": [
            [0, 1, None, None],
            [0, 2, 0.0, 0.8],
            [4, 5, 0.9, 0.95],
        ],
        "accepted": [[0, 1], [0, 2]],
        "divisions": [0],
        "gaps": [[0, 1]],
    }
    assert res["edges"][1][2] == 0.0 and type(res["edges"][1][2]) is float

    # Replacing daughter 2 with 3 drops (0, 2), retains (0, 1), and frees node 2 for parent 4.
    # Re-applying division(0, [2, 1]) later re-adds (0, 2) with (None, None).
    res_replace = replay(
        graph,
        [
            {"op": "division", "parent": 0, "daughters": [2, 1]},
            {"op": "division", "parent": 0, "daughters": [3, 1]},
            {"op": "link", "from": 4, "to": 2},
        ],
    )
    assert res_replace == {
        "edges": [
            [0, 1, None, None],
            [0, 3, None, None],
            [4, 2, None, None],
            [4, 5, 0.9, 0.95],
        ],
        "accepted": [[0, 1], [0, 3], [4, 2]],
        "divisions": [0, 4],
        "gaps": [[0, 1], [0, 3]],
    }

    # Removed original (0, 2) then re-added via division loses its original probabilities.
    res_readd = replay(
        graph,
        [
            {"op": "division", "parent": 0, "daughters": [3, 1]},
            {"op": "division", "parent": 0, "daughters": [1, 2]},
        ],
    )
    assert [0, 2, None, None] in res_readd["edges"]
    assert res_readd["accepted"] == [[0, 1], [0, 2]]

    # Parent preservation: division cannot steal node 5 from parent 4.
    with pytest.raises(ValueError, match="different parent"):
        replay(graph, [{"op": "division", "parent": 0, "daughters": [2, 5]}])
    with pytest.raises(ValueError, match="different parent"):
        replay(graph, [{"op": "division", "parent": 0, "daughters": [5, 1]}])

    # Division on a parent with 0 children, then replacing BOTH daughters with two different ones
    # clears previous accepted/gap edges and frees the dropped daughters.
    res_replace_both = replay(
        graph,
        [
            {"op": "break", "from": 0, "to": 2},
            {"op": "division", "parent": 0, "daughters": [1, 3]},
            {"op": "break", "from": 4, "to": 5},
            {"op": "division", "parent": 0, "daughters": [5, 2]},
            {"op": "link", "from": 4, "to": 1},
        ],
    )
    assert res_replace_both == {
        "edges": [
            [0, 2, None, None],
            [0, 5, None, None],
            [4, 1, None, None],
        ],
        "accepted": [[0, 2], [0, 5], [4, 1]],
        "divisions": [0],
        "gaps": [[4, 1]],
    }


def test_division_confirm_existing_and_forbid_noop():
    graph = _simple_branch_graph()

    # Confirming an unconfirmed original division preserves both edges' probabilities.
    confirmed = replay(graph, [{"op": "division", "parent": 0, "daughters": [2, 1]}])
    assert confirmed["edges"][:2] == [[0, 1, 0.75, 0.9], [0, 2, None, 0]]
    assert confirmed["accepted"] == [[0, 1], [0, 2]]
    assert confirmed["divisions"] == [0]

    # Confirming when only one of the two original daughters was already accepted is not a no-op.
    partial = replay(
        graph,
        [
            {"op": "accept", "from": 0, "to": 1},
            {"op": "division", "parent": 0, "daughters": [1, 2]},
        ],
    )
    assert partial == confirmed

    # Repeating division when both exact daughters are already accepted is a no-op.
    for repeated in (
        {"op": "division", "parent": 0, "daughters": [1, 2]},
        {"op": "division", "parent": 0, "daughters": [2, 1]},
    ):
        with pytest.raises(ValueError, match="no-op"):
            replay(
                graph,
                [
                    {"op": "division", "parent": 0, "daughters": [1, 2]},
                    repeated,
                ],
            )


def test_undo_by_prefix_replay():
    graph = _simple_branch_graph()
    edits = [
        {"op": "accept", "from": 0, "to": 1},
        {"op": "break", "from": 1, "to": 3},
        {"op": "link", "from": 2, "to": 7},
        {"op": "reroute", "from": 5, "to": 6, "new_from": 1, "new_to": 4},
        {"op": "division", "parent": 1, "daughters": [4, 3]},
        {"op": "break", "from": 0, "to": 2},
    ]

    snapshots = [replay(graph, edits[:k]) for k in range(len(edits) + 1)]

    # Verify key state transitions at each prefix.
    assert snapshots[0]["accepted"] == []
    assert snapshots[1]["accepted"] == [[0, 1]]
    assert all(e[:2] != [1, 3] for e in snapshots[2]["edges"])
    assert snapshots[3]["gaps"] == [[2, 7]]
    assert [1, 4, None, None] in snapshots[4]["edges"]
    assert snapshots[5]["divisions"] == [0, 1]
    assert snapshots[6]["divisions"] == [1]

    # Replaying prefixes in reverse reproduces identical results (stateless undo).
    for k in range(len(edits), -1, -1):
        assert replay(graph, edits[:k]) == snapshots[k]


@pytest.mark.parametrize(
    "bad_graph",
    [
        "not-a-dict",
        {"nodes": [[0, 0, 0, 0], [1, 0, 0, 0]], "edges": [[0, 1, None, None]]},  # missing first
        {"first": 0, "edges": [[0, 1, None, None]]},  # missing nodes
        {"first": 0, "nodes": [[0, 0, 0, 0], [1, 0, 0, 0]]},  # missing edges
        {"first": True, "nodes": [[0, 0, 0, 0], [1, 0, 0, 0]], "edges": [[0, 1, None, None]]},
        {"first": 0.0, "nodes": [[0, 0, 0, 0], [1, 0, 0, 0]], "edges": [[0, 1, None, None]]},
        {"first": 2**31, "nodes": [[2**31, 0, 0, 0]], "edges": [[0, 0, None, None]]},
        {"first": 0, "nodes": [], "edges": [[0, 1, None, None]]},
        {"first": 0, "nodes": [[0, 0, 0, 0], [1, 0, 0, 0]], "edges": []},
        {"first": 0, "nodes": "bad", "edges": [[0, 1, None, None]]},
        {"first": 0, "nodes": [[0, 0, 0, 0], [1, 0, 0, 0]], "edges": "bad"},
        {"first": 0, "nodes": [[0, 0, 0], [1, 0, 0, 0]], "edges": [[0, 1, None, None]]},
        {"first": 0, "nodes": [(0, 0, 0, 0), (1, 0, 0, 0)], "edges": [[0, 1, None, None]]},
        {"first": 5, "nodes": [[4, 0, 0, 0], [5, 0, 0, 0]], "edges": [[0, 1, None, None]]},
        {"first": 0, "nodes": [[False, 0, 0, 0], [1, 0, 0, 0]], "edges": [[0, 1, None, None]]},
        {
            "first": 0,
            "nodes": [[0, float("nan"), 0, 0], [1, 0, 0, 0]],
            "edges": [[0, 1, None, None]],
        },
        {
            "first": 0,
            "nodes": [[0, float("inf"), 0, 0], [1, 0, 0, 0]],
            "edges": [[0, 1, None, None]],
        },
        {"first": 0, "nodes": [[0, -1, 0, 0], [1, 0, 0, 0]], "edges": [[0, 1, None, None]]},
        {"first": 0, "nodes": [[0, True, 0, 0], [1, 0, 0, 0]], "edges": [[0, 1, None, None]]},
        {"first": 0, "nodes": [[0, 0, 0, 0], [1, 0, 0, 0]], "edges": [[0, 1, None]]},
        {"first": 0, "nodes": [[0, 0, 0, 0], [1, 0, 0, 0]], "edges": [(0, 1, None, None)]},
        {"first": 0, "nodes": [[0, 0, 0, 0], [1, 0, 0, 0]], "edges": [[-1, 1, None, None]]},
        {"first": 0, "nodes": [[0, 0, 0, 0], [1, 0, 0, 0]], "edges": [[0, 2, None, None]]},
        {"first": 0, "nodes": [[0, 0, 0, 0], [1, 0, 0, 0]], "edges": [[False, 1, None, None]]},
        {"first": 0, "nodes": [[0, 0, 0, 0], [2, 0, 0, 0]], "edges": [[0, 1, None, None]]},  # gap
        {"first": 0, "nodes": [[1, 0, 0, 0], [0, 0, 0, 0]], "edges": [[0, 1, None, None]]},  # back
        {
            "first": 0,
            "nodes": [[0, 0, 0, 0], [1, 0, 0, 0]],
            "edges": [[0, 1, 0.5, None], [0, 1, 0.5, None]],  # duplicate
        },
        {
            "first": 0,
            "nodes": [[0, 0, 0, 0], [0, 1, 0, 0], [1, 0, 0, 0]],
            "edges": [[0, 2, None, None], [1, 2, None, None]],  # two parents
        },
        {
            "first": 0,
            "nodes": [[0, 0, 0, 0], [1, 1, 0, 0], [1, 2, 0, 0], [1, 3, 0, 0]],
            "edges": [[0, 1, None, None], [0, 2, None, None], [0, 3, None, None]],  # 3 daughters
        },
        {"first": 0, "nodes": [[0, 0, 0, 0], [1, 0, 0, 0]], "edges": [[0, 1, -0.01, None]]},
        {"first": 0, "nodes": [[0, 0, 0, 0], [1, 0, 0, 0]], "edges": [[0, 1, 1.01, None]]},
        {"first": 0, "nodes": [[0, 0, 0, 0], [1, 0, 0, 0]], "edges": [[0, 1, float("nan"), None]]},
        {"first": 0, "nodes": [[0, 0, 0, 0], [1, 0, 0, 0]], "edges": [[0, 1, True, None]]},
        {"first": 0, "nodes": [[0, 0, 0, 0], [1, 0, 0, 0]], "edges": [[0, 1, None, False]]},
    ],
)
def test_reject_malformed_graph(bad_graph):
    with pytest.raises(ValueError):
        replay(bad_graph, [])


def test_negative_first_frame_is_supported():
    graph = _make_graph(
        [[-5, 0, 0, 0], [-4, 1, 0, 0], [-2, 2, 0, 0]],
        [[0, 1, 0.5, None]],
        first=-5,
    )
    res = replay(graph, [{"op": "link", "from": 1, "to": 2}])
    assert res == {
        "edges": [[0, 1, 0.5, None], [1, 2, None, None]],
        "accepted": [[1, 2]],
        "divisions": [],
        "gaps": [[1, 2]],
    }


@pytest.mark.parametrize(
    "bad_edits",
    [
        "not-a-list",
        None,
        ({"op": "accept", "from": 0, "to": 1},),
        ["not-a-dict"],
        [{}],
        [{"op": 123}],
        [{"op": "unknown", "from": 0, "to": 1}],
        [{"op": "accept", "from": 0}],
        [{"op": "accept", "from": 0, "to": 1, "extra": 1}],
        [{"op": "break", "from": 0, "to": 1, "extra": 1}],
        [{"op": "link", "from": 2, "to": 4, "extra": 1}],
        [{"op": "reroute", "from": 0, "to": 1, "new_from": 0, "new_to": 7, "extra": 1}],
        [{"op": "division", "parent": 0, "daughters": [1, 2], "extra": 1}],
        [{"op": "accept", "from": -1, "to": 1}],
        [{"op": "accept", "from": 0, "to": 99}],
        [{"op": "accept", "from": False, "to": 1}],
        [{"op": "accept", "from": 0, "to": True}],
        [{"op": "accept", "from": 0.0, "to": 1}],
        [{"op": "accept", "from": "0", "to": 1}],
        [{"op": "division", "parent": 0, "daughters": (1, 2)}],
        [{"op": "division", "parent": 0, "daughters": [1]}],
        [{"op": "division", "parent": 0, "daughters": [1, 2, 3]}],
        [{"op": "division", "parent": 0, "daughters": [1, 1]}],
        [{"op": "division", "parent": 0, "daughters": [True, 2]}],
        [{"op": "division", "parent": 1, "daughters": [0, 3]}],  # backwards daughter
        [{"op": "division", "parent": 1, "daughters": [2, 3]}],  # same-frame daughter
    ],
)
def test_reject_malformed_edits(bad_edits):
    graph = _simple_branch_graph()
    with pytest.raises(ValueError):
        replay(graph, bad_edits)


def test_limits_nodes_and_edits():
    small_graph = _make_graph([[0, 0, 0, 0], [1, 0, 0, 0]], [[0, 1, None, None]], first=0)

    # 10,001 edits rejected immediately.
    too_many_edits = [{"op": "accept", "from": 0, "to": 1}] * (MAX_EDITS + 1)
    with pytest.raises(ValueError, match="10000"):
        replay(small_graph, too_many_edits)

    # 50,001 nodes rejected.
    too_many_nodes = _make_graph(
        [[i, 0, 0, 0] for i in range(MAX_NODES + 1)],
        [[0, 1, None, None]],
        first=0,
    )
    with pytest.raises(ValueError, match="50,000"):
        replay(too_many_nodes, [])

    # 50,001 edges rejected.
    too_many_edges = _make_graph(
        [[0, 0, 0, 0], [1, 0, 0, 0]],
        [[0, 1, None, None]] * (MAX_NODES + 1),
        first=0,
    )
    with pytest.raises(ValueError, match="50,000"):
        replay(too_many_edges, [])


def test_cancellation_check():
    graph = _simple_branch_graph()
    edits = [
        {"op": "accept", "from": 0, "to": 1},
        {"op": "break", "from": 1, "to": 3},
        {"op": "link", "from": 2, "to": 4},
    ]
    graph_before = copy.deepcopy(graph)
    edits_before = copy.deepcopy(edits)

    class Cancelled(RuntimeError):
        pass

    calls = 0

    def cancel_after_three():
        nonlocal calls
        calls += 1
        if calls >= 4:
            raise Cancelled("stopped")

    with pytest.raises(Cancelled, match="stopped"):
        replay(graph, edits, check=cancel_after_three)

    assert graph == graph_before
    assert edits == edits_before

    with pytest.raises(TypeError):
        replay(graph, [], check="not-callable")  # type: ignore[arg-type]


def test_deep_chain_50k_and_max_edits_performance():
    # Deep chain of 50,000 nodes (0 -> 1 -> ... -> 49,999), no recursion or quadratic snapshots.
    n = MAX_NODES
    nodes = [[t, 0, 0, 0] for t in range(n)]
    edges = [[i, i + 1, 0.5, 0.75] for i in range(n - 1)]
    graph = _make_graph(nodes, edges, first=0)

    # Build exactly MAX_EDITS (10,000) valid edits along the deep chain:
    # - 2,000 accepts
    # - 2,000 breaks + 2,000 forward gap links (skipping an intermediate node)
    # - 2,000 reroutes (creating multi-frame gaps by jumping 2 frames ahead after freeing targets)
    # Wait: keep each block disjoint in node ranges for deterministic verification.
    edits: list[dict] = []
    # 1) Accept edges [0, 1] .. [1999, 2000] -> 2,000 edits
    for i in range(2_000):
        edits.append({"op": "accept", "from": i, "to": i + 1})

    # 2) Break pairs (b, b+1) and (b+1, b+2), then link gap (b, b+2) -> 3 * 2,000 = 6,000 edits
    # Uses nodes [5000 .. 11000] in stride-3 blocks.
    expected_gap_edges = []
    for k in range(2_000):
        b = 5_000 + k * 3
        edits.append({"op": "break", "from": b, "to": b + 1})
        edits.append({"op": "break", "from": b + 1, "to": b + 2})
        edits.append({"op": "link", "from": b, "to": b + 2})
        expected_gap_edges.append([b, b + 2])

    # 3) On disjoint stride-4 blocks starting at 20,000:
    # break (b+1, b+2) and division(b, [b+2, b+1]) -> 2 * 1,000 = 2,000 edits
    # (retains original (b, b+1) with (0.5, 0.75) and adds gap (b, b+2) with (None, None)).
    expected_divisions = []
    for k in range(1_000):
        b = 20_000 + k * 4
        edits.append({"op": "break", "from": b + 1, "to": b + 2})
        edits.append({"op": "division", "parent": b, "daughters": [b + 2, b + 1]})
        expected_divisions.append(b)
        expected_gap_edges.append([b, b + 2])

    assert len(edits) == MAX_EDITS

    check_count = 0

    def count_checks():
        nonlocal check_count
        check_count += 1

    start = time.perf_counter()
    res = replay(graph, edits, check=count_checks)
    elapsed = time.perf_counter() - start

    # Total edges: started with 49,999; block 2 nets -2,000; block 3 nets 0 => 47,999.
    assert len(res["edges"]) == n - 1 - 2_000
    # Accepted: 2,000 (block 1) + 2,000 (block 2) + 2,000 (block 3) = 6,000.
    assert len(res["accepted"]) == 6_000
    assert res["divisions"] == expected_divisions
    assert res["gaps"] == expected_gap_edges
    # Check retained original edge probabilities vs human gap edge in block 3.
    edge_map = {(e[0], e[1]): (e[2], e[3]) for e in res["edges"]}
    assert edge_map[(20_000, 20_001)] == (0.5, 0.75)
    assert edge_map[(20_000, 20_002)] == (None, None)
    assert check_count > MAX_EDITS
    assert elapsed < 5.0

    # Prefix undo on 50k chain (first 2,000 accepts only).
    prefix = replay(graph, edits[:2_000])
    assert len(prefix["edges"]) == n - 1
    assert len(prefix["accepted"]) == 2_000
    assert prefix["divisions"] == []
    assert prefix["gaps"] == []


_UNDO = {"op": "undo"}
_REDO = {"op": "redo"}
_ACCEPT = {"op": "accept", "from": 0, "to": 1}


def test_history_round_trip_restores_exact_edges_acceptance_and_event_indices():
    graph = _simple_branch_graph()
    edits = [
        _ACCEPT,
        {"op": "division", "parent": 0, "daughters": [7, 1]},
        {"op": "reroute", "from": 0, "to": 1, "new_from": 5, "new_to": 1},
        {"op": "reroute", "from": 5, "to": 6, "new_from": 5, "new_to": 4},
        {"op": "break", "from": 5, "to": 1},
        {"op": "link", "from": 0, "to": 1},
    ]
    events = edits + [_UNDO] * len(edits) + [_REDO] * len(edits)
    original = copy.deepcopy((graph, events))
    for end in range(len(events) + 1):
        prefix = events[:end]
        depth = end if end <= len(edits) else abs(2 * len(edits) - end)
        result = replay_history(graph, events=prefix)
        assert result == {
            **replay(graph, edits[:depth]),
            "active": list(range(depth)),
            "redo": list(range(depth, min(end, len(edits)))),
        }
        if depth <= 1:
            assert result["edges"][1][2] is None
            assert type(result["edges"][1][3]) is int
        if depth <= 3:
            assert type(result["edges"][-1][2]) is float
            assert result["edges"][-1][3] is None
        if depth == len(edits):
            assert result["edges"][0] == [0, 1, None, None]
            assert result["accepted"] == [[0, 1], [0, 7], [5, 4]]
        assert prefix == original[1][:end]
    assert (graph, events) == original


def test_history_undo_division_confirmation_restores_partial_acceptance():
    graph = _simple_branch_graph()
    confirm = {"op": "division", "parent": 0, "daughters": [2, 1]}
    remove = {"op": "break", "from": 0, "to": 2}
    events = [_ACCEPT, confirm, remove, _UNDO]
    restored = replay_history(graph, events)
    assert restored["edges"][:2] == [[0, 1, 0.75, 0.9], [0, 2, None, 0]]
    assert type(restored["edges"][1][3]) is int
    assert restored["accepted"] == [[0, 1], [0, 2]]
    assert replay_history(graph, events + [_UNDO]) == {
        **replay(graph, [_ACCEPT]),
        "active": [0],
        "redo": [1, 2],
    }
    assert replay_history(graph, events + [_UNDO, _REDO]) == restored


def test_history_branch_reuses_restored_parent_slots_and_discards_only_pending_redo():
    graph = _simple_branch_graph()
    moved = {"op": "reroute", "from": 0, "to": 2, "new_from": 5, "new_to": 2}
    split = {"op": "division", "parent": 0, "daughters": [7, 4]}
    events = [_ACCEPT, moved, _UNDO, _REDO, _UNDO, split, _UNDO, _UNDO, _REDO]
    original = copy.deepcopy(events)
    assert replay_history(graph, events) == {
        **replay(graph, [_ACCEPT]),
        "active": [0],
        "redo": [5],
    }
    assert replay_history(graph, events + [_REDO]) == {
        **replay(graph, [_ACCEPT, split]),
        "active": [0, 5],
        "redo": [],
    }
    with pytest.raises(ValueError, match="redo"):
        replay_history(graph, events + [_REDO, _REDO])
    with pytest.raises(ValueError, match="already has a parent"):
        replay_history(graph, [_ACCEPT, moved, _UNDO, {"op": "link", "from": 5, "to": 2}])
    assert events == original


@pytest.mark.parametrize("control", [_UNDO, _REDO])
def test_plain_replay_still_rejects_history_controls(control):
    with pytest.raises(ValueError, match="Unsupported"):
        replay(_simple_branch_graph(), [_ACCEPT, control])


@pytest.mark.parametrize(
    "events",
    [
        None,
        (_ACCEPT,),
        [_UNDO],
        [_REDO],
        [_ACCEPT, _UNDO, _UNDO],
        [_ACCEPT, _UNDO, _REDO, _REDO],
        [_ACCEPT, _UNDO, _ACCEPT, _REDO],
        [_ACCEPT, {"op": "undo", "index": 0}],
        [_ACCEPT, _UNDO, {"op": "redo", "from": 0}],
        [_ACCEPT, "undo"],
        [{"op": ["undo"]}],
        [{"op": "UNDO"}],
        [{"op": "accept", "from": False, "to": 1}, _UNDO, _ACCEPT],
        [{"op": "break", "from": 0, "to": 8}, _UNDO, _ACCEPT],
        [{"op": "link", "from": 2, "to": 4, "p": 0}, _UNDO, _ACCEPT],
        [_ACCEPT, _ACCEPT, _UNDO, {"op": "break", "from": 0, "to": 1}],
        [{"op": "division", "parent": 0, "daughters": [1, 3]}, _UNDO, _ACCEPT],
    ],
)
def test_history_rejects_invalid_events_even_on_abandoned_branches(events):
    original = copy.deepcopy(events)
    with pytest.raises(ValueError):
        replay_history(_simple_branch_graph(), events)
    assert events == original


def test_history_cancellation_during_controls_preserves_inputs():
    graph = _simple_branch_graph()
    events = [_ACCEPT] + [_UNDO, _REDO] * 100
    original = copy.deepcopy((graph, events))
    calls = 0

    def check():
        nonlocal calls
        calls += 1
        if calls == 150:
            raise RuntimeError("cancel history")

    with pytest.raises(RuntimeError, match="cancel history"):
        replay_history(graph, events, check=check)
    assert (graph, events) == original
    with pytest.raises(TypeError):
        replay_history(graph, [], check=False)


def test_history_deep_chain_and_limit_including_controls():
    graph = _make_graph(
        [[i, 0, 0, 0] for i in range(MAX_NODES)],
        [[i, i + 1, 0.0, None] for i in range(MAX_NODES - 1)],
    )
    events = [{"op": "break", "from": i, "to": i + 1} for i in range(5_000)]
    events += [_UNDO] * 3_000 + [_REDO] * 2_000
    assert len(events) == MAX_EDITS
    assert replay_history(graph, events) == {
        "edges": graph["edges"][4_000:],
        "accepted": [],
        "divisions": [],
        "gaps": [],
        "active": list(range(4_000)),
        "redo": list(range(4_000, 5_000)),
    }
    with pytest.raises(ValueError, match="10000"):
        replay_history(graph, events + [_REDO])


def test_random_history_matches_fresh_replay_of_active_edits_at_every_step():
    rng = random.Random(113)
    graph = _simple_branch_graph()
    nodes = graph["nodes"]
    forward = [(i, j) for i, a in enumerate(nodes) for j, b in enumerate(nodes) if a[0] < b[0]]
    events = []
    timeline = []
    cursor = 0
    expected = replay(graph, [])
    for index in range(400):
        # A single timeline and cursor serve as the reference for both stacks.
        roll = rng.random()
        if cursor and roll < 0.35:
            events.append(_UNDO)
            cursor -= 1
        elif cursor < len(timeline) and roll < 0.65:
            events.append(_REDO)
            cursor += 1
        else:
            # Let plain replay select a legal edit from state-dependent proposals.
            proposals = [{"op": "link", "from": i, "to": j} for i, j in forward]
            for i, j, *_ in expected["edges"]:
                proposals.append({"op": "break", "from": i, "to": j})
                proposals.append({"op": "accept", "from": i, "to": j})
                k, child = rng.choice(forward)
                proposals.append(
                    {"op": "reroute", "from": i, "to": j, "new_from": k, "new_to": child}
                )
                proposals.append({"op": "division", "parent": i, "daughters": [j, child]})
            rng.shuffle(proposals)
            for proposal in proposals:
                try:
                    replay(graph, [events[i] for i in timeline[:cursor]] + [proposal])
                except ValueError:
                    continue
                events.append(proposal)
                break
            else:
                pytest.fail("Expected at least one valid break or link")
            timeline[cursor:] = [index]
            cursor += 1

        expected = replay(graph, [events[i] for i in timeline[:cursor]])
        assert replay_history(graph, events) == {
            **expected,
            "active": timeline[:cursor],
            "redo": timeline[cursor:],
        }
    assert {event["op"] for event in events} == {
        "accept",
        "break",
        "link",
        "reroute",
        "division",
        "undo",
        "redo",
    }
