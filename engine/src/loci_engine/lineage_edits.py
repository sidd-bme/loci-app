"""Pure Python edit and replay primitives for immutable OrganoidTracker lineage graphs."""

from __future__ import annotations

import math
from collections.abc import Callable
from typing import Any

MAX_NODES = 50_000
MAX_EDITS = 10_000

_INT32_MAX = 2**31 - 1
_CHECK_MASK = 1023
_PAIR_KEYS = frozenset({"op", "from", "to"})
_REROUTE_KEYS = frozenset({"op", "from", "to", "new_from", "new_to"})
_DIVISION_KEYS = frozenset({"op", "parent", "daughters"})
_CONTROL_KEYS = frozenset({"op"})

_Probabilities = tuple[int | float | None, int | float | None]
# Parent -> outgoing edges (child, probabilities, accepted) in original slot order.
_Delta = dict[int, list[tuple[int, _Probabilities, bool]]]


def _integer(value: Any) -> int:
    if type(value) is not int or abs(value) > _INT32_MAX:
        raise ValueError("Expected a 32-bit integer for lineage time or index")
    return value


def _number(value: Any) -> int | float:
    if type(value) not in (float, int) or not math.isfinite(value):
        raise ValueError("Expected finite numeric lineage data")
    return value


def _probability(value: Any) -> int | float | None:
    if value is not None and not 0 <= _number(value) <= 1:
        raise ValueError("Link probability must be between zero and one")
    return value


def _node_index(value: Any, node_count: int) -> int:
    if type(value) is not int or not 0 <= value < node_count:
        raise ValueError("Lineage node index is invalid or out of range")
    return value


def _add_child(child0: list[int], child1: list[int], parent: int, child: int) -> None:
    if child0[parent] == -1:
        child0[parent] = child
    else:
        child1[parent] = child


def _remove_child(child0: list[int], child1: list[int], parent: int, child: int) -> None:
    if child0[parent] == child:
        child0[parent] = child1[parent]
        child1[parent] = -1
    else:
        child1[parent] = -1


def _validate_graph(
    graph: dict[str, Any],
    check: Callable[[], None] | None,
) -> tuple[
    list[int],
    dict[tuple[int, int], _Probabilities],
    list[int],
    list[int],
    list[int],
]:
    if not isinstance(graph, dict):
        raise ValueError("Lineage graph must be a JSON object")
    if "first" not in graph or "nodes" not in graph or "edges" not in graph:
        raise ValueError("Lineage graph requires first, nodes, and edges")
    first = _integer(graph["first"])
    nodes = graph["nodes"]
    edges = graph["edges"]
    if not isinstance(nodes, list) or not 1 <= len(nodes) <= MAX_NODES:
        raise ValueError("Lineage graph nodes must contain between 1 and 50,000 entries")
    if not isinstance(edges, list) or not 1 <= len(edges) <= MAX_NODES:
        raise ValueError("Lineage graph edges must contain between 1 and 50,000 entries")

    node_count = len(nodes)
    times = [0] * node_count
    for idx, node in enumerate(nodes):
        if check is not None and (idx & _CHECK_MASK) == 0:
            check()
        if not isinstance(node, list) or len(node) != 4:
            raise ValueError("Lineage node must be [t, x, y, z]")
        t = _integer(node[0])
        if t < first:
            raise ValueError("Lineage node time precedes graph first frame")
        if _number(node[1]) < 0 or _number(node[2]) < 0 or _number(node[3]) < 0:
            raise ValueError("Lineage node coordinates must be finite and non-negative")
        times[idx] = t

    edge_probs: dict[tuple[int, int], _Probabilities] = {}
    parent_of = [-1] * node_count
    child0 = [-1] * node_count
    child1 = [-1] * node_count
    for idx, edge in enumerate(edges):
        if check is not None and (idx & _CHECK_MASK) == 0:
            check()
        if not isinstance(edge, list) or len(edge) != 4:
            raise ValueError("Lineage edge must be [from, to, p, marginal]")
        i = _node_index(edge[0], node_count)
        j = _node_index(edge[1], node_count)
        if times[j] != times[i] + 1:
            raise ValueError("Base OrganoidTracker edges must link consecutive frames")
        if parent_of[j] != -1:
            raise ValueError("Base OrganoidTracker node cannot have multiple parents")
        if child1[i] != -1:
            raise ValueError("Base OrganoidTracker node cannot have more than two daughters")
        edge_probs[(i, j)] = (_probability(edge[2]), _probability(edge[3]))
        parent_of[j] = i
        _add_child(child0, child1, i, j)

    return times, edge_probs, parent_of, child0, child1


def replay(
    graph: dict[str, Any],
    edits: list[dict[str, Any]],
    *,
    check: Callable[[], None] | None = None,
) -> dict[str, list[Any]]:
    """Replay strict lineage edits onto an immutable OrganoidTracker graph."""
    return _replay(graph, edits, check=check, history=False)


def replay_history(
    graph: dict[str, Any],
    events: list[dict[str, Any]],
    *,
    check: Callable[[], None] | None = None,
) -> dict[str, list[Any]]:
    """Validate the full log, including abandoned branches, without modifying it.

    Active and redo entries index the original ordinary events, in execution
    order and next-redo-first order respectively. A new edit discards pending redo.
    """
    return _replay(graph, events, check=check, history=True)


def _replay(
    graph: dict[str, Any],
    edits: list[dict[str, Any]],
    *,
    check: Callable[[], None] | None,
    history: bool,
) -> dict[str, list[Any]]:
    if check is not None and not callable(check):
        raise TypeError("check must be callable or None")
    if check is not None:
        check()
    if not isinstance(edits, list) or (history and type(edits) is not list):
        raise ValueError("Lineage edits must be a list")
    if len(edits) > MAX_EDITS:
        raise ValueError(f"Lineage edit count exceeds limit of {MAX_EDITS}")

    times, edge_probs, parent_of, child0, child1 = _validate_graph(graph, check)
    node_count = len(times)
    accepted: set[tuple[int, int]] = set()
    active: list[tuple[int, _Delta]] = []
    redo: list[int] = []

    def remember(index: int, *parents: int) -> None:
        if not history:
            return
        # At most two parents, each with at most two children, even for reroutes.
        delta: _Delta = {}
        for parent in parents:
            delta[parent] = [
                (child, edge_probs[parent, child], (parent, child) in accepted)
                for child in (child0[parent], child1[parent])
                if child != -1
            ]
        active.append((index, delta))

    def restore(delta: _Delta) -> None:
        # Detach both sides of a reroute before restoring a shared child's parent.
        for parent in delta:
            for child in (child0[parent], child1[parent]):
                if child != -1:
                    del edge_probs[parent, child]
                    accepted.discard((parent, child))
                    parent_of[child] = -1
            child0[parent] = child1[parent] = -1
        for parent, outgoing in delta.items():
            for child, probabilities, was_accepted in outgoing:
                _add_child(child0, child1, parent, child)
                parent_of[child] = parent
                edge_probs[parent, child] = probabilities
                if was_accepted:
                    accepted.add((parent, child))

    for index, edit in enumerate(edits):
        if check is not None:
            check()
        if not isinstance(edit, dict) or (history and type(edit) is not dict):
            raise ValueError("Each lineage edit must be a JSON object")
        op = edit.get("op")
        if type(op) is not str:
            raise ValueError("Lineage edit requires a string op")

        if history and op in ("undo", "redo"):
            if edit.keys() != _CONTROL_KEYS:
                raise ValueError(f"{op} requires exactly op")
            if op == "undo":
                if not active:
                    raise ValueError("No active lineage edit to undo")
                original, delta = active.pop()
                restore(delta)
                redo.append(original)
                continue
            if not redo:
                raise ValueError("No undone lineage edit to redo")
            # Only an already validated ordinary edit can be on this stack.
            index = redo.pop()
            edit = edits[index]
            op = edit["op"]
        elif history:
            redo.clear()

        if op == "accept":
            if edit.keys() != _PAIR_KEYS:
                raise ValueError("accept edit requires exactly op, from, and to")
            i = _node_index(edit["from"], node_count)
            j = _node_index(edit["to"], node_count)
            key = (i, j)
            if key not in edge_probs:
                raise ValueError("Cannot accept a link that does not exist")
            if key in accepted:
                raise ValueError("Link is already accepted")
            remember(index, i)
            accepted.add(key)

        elif op == "break":
            if edit.keys() != _PAIR_KEYS:
                raise ValueError("break edit requires exactly op, from, and to")
            i = _node_index(edit["from"], node_count)
            j = _node_index(edit["to"], node_count)
            key = (i, j)
            if key not in edge_probs:
                raise ValueError("Cannot break a link that does not exist")
            remember(index, i)
            del edge_probs[key]
            accepted.discard(key)
            parent_of[j] = -1
            _remove_child(child0, child1, i, j)

        elif op == "link":
            if edit.keys() != _PAIR_KEYS:
                raise ValueError("link edit requires exactly op, from, and to")
            i = _node_index(edit["from"], node_count)
            j = _node_index(edit["to"], node_count)
            if times[j] <= times[i]:
                raise ValueError("Link must point strictly forward in time")
            key = (i, j)
            if key in edge_probs:
                raise ValueError("Link already exists")
            if parent_of[j] != -1:
                raise ValueError("Target node already has a parent")
            if child1[i] != -1:
                raise ValueError("Parent node already has two daughters")
            remember(index, i)
            edge_probs[key] = (None, None)
            accepted.add(key)
            parent_of[j] = i
            _add_child(child0, child1, i, j)

        elif op == "reroute":
            if edit.keys() != _REROUTE_KEYS:
                raise ValueError("reroute edit requires exactly op, from, to, new_from, and new_to")
            i = _node_index(edit["from"], node_count)
            j = _node_index(edit["to"], node_count)
            k = _node_index(edit["new_from"], node_count)
            l_idx = _node_index(edit["new_to"], node_count)
            old_key = (i, j)
            new_key = (k, l_idx)
            if old_key not in edge_probs:
                raise ValueError("Cannot reroute a link that does not exist")
            if new_key == old_key:
                raise ValueError("Reroute must change at least one endpoint")
            if times[l_idx] <= times[k]:
                raise ValueError("Rerouted link must point strictly forward in time")
            if l_idx != j and parent_of[l_idx] != -1:
                raise ValueError("Reroute target already has a parent")
            if k != i and child1[k] != -1:
                raise ValueError("Reroute parent already has two daughters")
            remember(index, i, k)
            del edge_probs[old_key]
            accepted.discard(old_key)
            parent_of[j] = -1
            _remove_child(child0, child1, i, j)
            edge_probs[new_key] = (None, None)
            accepted.add(new_key)
            parent_of[l_idx] = k
            _add_child(child0, child1, k, l_idx)

        elif op == "division":
            if edit.keys() != _DIVISION_KEYS:
                raise ValueError("division edit requires exactly op, parent, and daughters")
            parent = _node_index(edit["parent"], node_count)
            daughters = edit["daughters"]
            if not isinstance(daughters, list) or len(daughters) != 2:
                raise ValueError("division daughters must be a two-element list")
            d0 = _node_index(daughters[0], node_count)
            d1 = _node_index(daughters[1], node_count)
            if d0 == d1:
                raise ValueError("division daughters must be distinct")
            if d0 > d1:
                d0, d1 = d1, d0
            parent_t = times[parent]
            if times[d0] <= parent_t or times[d1] <= parent_t:
                raise ValueError("division daughters must occur strictly after parent")
            if parent_of[d0] not in (-1, parent) or parent_of[d1] not in (-1, parent):
                raise ValueError("division cannot displace a different parent")
            old0 = child0[parent]
            old1 = child1[parent]
            if old0 == -1:
                old_children: tuple[int, ...] = ()
            elif old1 == -1:
                old_children = (old0,)
            else:
                old_children = (old0, old1)
            if (
                len(old_children) == 2
                and ((old0 == d0 and old1 == d1) or (old0 == d1 and old1 == d0))
                and (parent, d0) in accepted
                and (parent, d1) in accepted
            ):
                raise ValueError("division edit is a no-op")
            remember(index, parent)
            for old_c in old_children:
                if old_c != d0 and old_c != d1:
                    old_key = (parent, old_c)
                    del edge_probs[old_key]
                    accepted.discard(old_key)
                    parent_of[old_c] = -1
            for daughter in (d0, d1):
                key = (parent, daughter)
                if key not in edge_probs:
                    edge_probs[key] = (None, None)
                    parent_of[daughter] = parent
                accepted.add(key)
            child0[parent] = d0
            child1[parent] = d1

        else:
            raise ValueError(f"Unsupported lineage edit op: {op}")

    if check is not None:
        check()
    result_edges: list[list[Any]] = []
    result_gaps: list[list[int]] = []
    for idx, key in enumerate(sorted(edge_probs)):
        if check is not None and (idx & _CHECK_MASK) == 0:
            check()
        i, j = key
        p, marginal = edge_probs[key]
        result_edges.append([i, j, p, marginal])
        if times[j] - times[i] > 1:
            result_gaps.append([i, j])
    if check is not None:
        check()
    result_accepted = [[i, j] for i, j in sorted(accepted)]
    result_divisions = [i for i in range(node_count) if child1[i] != -1]
    result: dict[str, list[Any]] = {
        "edges": result_edges,
        "accepted": result_accepted,
        "divisions": result_divisions,
        "gaps": result_gaps,
    }
    if history:
        result["active"] = [index for index, _ in active]
        result["redo"] = redo[::-1]
    return result
