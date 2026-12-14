"""Independent counterexamples for the partial-family comparison."""

from pathlib import Path

import pytest

from scripts.qa.ker_lineage import (
    HUMAN,
    FamilyData,
    Point,
    annotations,
    compare,
    unique_nearest,
)


def tree(points, children=None, missing=None):
    return FamilyData.from_tracks(
        [Point(t, f, x, 6, bool(i and i[0])) for t, f, x, *i in points], children or {}, missing
    )


def test_untraced_cells_are_not_false_positives_and_interpolated_is_explicit():
    traced = tree([(1, 0, 10), (1, 1, 12, True), (1, 2, 14)])
    observed = tree(
        [(5, 0, 10), (5, 1, 12), (5, 2, 14), (7, 0, 56), (7, 1, 57), (7, 2, 59), (7, 3, 61)]
    )
    row = compare(traced, observed, 5)
    assert row["shared_frames_inclusive"] == [0, 2]
    assert row["spurious"] == row["missed"] == row["unassessable"] == 0
    assert row["reference_links"] == row["retained"] == 2
    assert row["candidate_links_outside_scope"] == 2
    assert row["points"]["placed"]["matched"] == 2
    assert row["points"]["interpolated"]["matched"] == 1
    assert row["placed_only_links"] == dict(total=0, retained=0, missed=0, spurious=0)


def test_two_families_swapping_identities_yield_two_switch_candidates():
    traced = tree([(1, 0, 0), (1, 1, 1), (2, 0, 11), (2, 1, 12)])
    observed = tree([(1, 0, 0), (1, 1, 12), (2, 0, 11), (2, 1, 1)])
    result = compare(traced, observed, 5)
    assert result["matched_endpoints"] == 2
    assert result["retained"] == result["unassessable"] == 0
    assert result["identity_switch_candidates"] == result["spurious"] == result["missed"] == 2


def test_a_gap_never_supplies_an_invented_match_or_cross_gap_continuation():
    traced = tree([(1, i, i) for i in range(6)])
    observed = tree(
        [(1, 0, 0), (1, 3, 3), (1, 4, 4)], missing={(1, 1): "18", (1, 2): "18", (1, 5): "11"}
    )
    row = compare(traced, observed, 5)
    assert row["shared_frames_inclusive"] == [0, 4]
    assert row["unmatched_spans"] == dict(bounded_runs=1, positions=2, longest=2)
    assert row["unassessable"] == 3
    assert row["spurious"] == row["identity_switch_candidates"] == 0
    assert list(observed.links(0, 5)) == [(Point(1, 3, 3, 6), Point(1, 4, 4, 6))]


def test_abstains_on_ties_in_both_directions_and_counts_radius_inclusively():
    p = Point(1, 0, 10, 6)
    left, right = Point(2, 0, 7, 6), Point(3, 0, 13, 6)
    assert unique_nearest([p], [left, right], 3) == {}
    assert unique_nearest([p], [left], 3) == {p: left}
    assert unique_nearest([p], [left], 2.99) == {}
    row = compare(
        tree([(1, 0, 7), (1, 1, 7), (2, 0, 13), (2, 1, 13)]), tree([(1, 0, 10), (1, 1, 10)]), 3
    )
    assert row["unassessable"] == 2 and row["points"]["placed"]["matched"] == 0


@pytest.mark.parametrize("delta", [-3, -2, 0, 1, 2, 3])
def test_two_daughters_required_and_signed_event_time_is_on_the_common_axis(delta):
    def division(frame):
        return tree(
            [(1, t, 20) for t in range(frame + 1)]
            + [(track, t, x) for t in range(frame + 1, 10) for track, x in [(2, 10), (3, 30)]],
            {1: (3, 2)},
        )

    reference = division(4)
    candidate = division(4 + delta)
    candidate.children[1] = (2, 3)
    score = compare(reference, candidate, 5)["divisions"]
    assert score["supported"] == int(abs(delta) <= 2)
    assert score["unsupported"] == int(abs(delta) > 2)
    if score["supported"]:
        (event,) = score["events"]
        assert event["delta_s"] == 300 * delta
    single = tree([(1, t, 20) for t in range(5)] + [(2, t, 10) for t in range(5, 10)])
    assert compare(reference, single, 5)["divisions"]["supported"] == 0


def test_never_parses_a_changed_external_file_or_guesses_missing_values(tmp_path: Path):
    (tmp_path / HUMAN).write_text("<no/>")
    with pytest.raises(ValueError, match="changed"):
        annotations(tmp_path, HUMAN)
    with pytest.raises(ValueError, match="invalid"):
        tree([(1, 0, float("nan"))])
    with pytest.raises(ValueError, match="contiguous"):
        tree([(1, 0, 0), (1, 2, 2)])
    with pytest.raises(ValueError, match="missing"):
        tree([(1, 0, 0)], missing={(1, 1): "4"})
    with pytest.raises(ValueError, match="one parent"):
        tree([(1, 0, 0), (2, 1, 0), (3, 2, 1)], {1: (2, 3)})
    with pytest.raises(ValueError, match="overlapping"):
        compare(tree([(1, 0, 0)]), tree([(1, 1, 0)]), 10)
