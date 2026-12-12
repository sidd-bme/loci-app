import sys

import pytest

from scripts import capability_matrix as matrix


def test_repository_inventory_is_current():
    document = matrix.DOCUMENT.read_text(encoding="utf-8")
    assert document == matrix.updated(document), "Run python scripts/capability_matrix.py --write"


def test_stale_check_is_read_only_and_refresh_preserves_manual_evidence(tmp_path, monkeypatch):
    document = tmp_path / "CAPABILITY_MATRIX.md"
    before = f"# Manual introduction\n\n{matrix.BEGIN}\n"
    after = f"\n{matrix.END}\n\n## Independent checks\nMeasured 1 µm.\n"
    old = before + "Old inventory" + after
    document.write_text(old, encoding="utf-8")
    monkeypatch.setattr(matrix, "DOCUMENT", document)
    monkeypatch.setattr(sys, "argv", ["matrix", "--check"])
    with pytest.raises(SystemExit, match="stale"):
        matrix.main()
    assert document.read_text(encoding="utf-8") == old
    monkeypatch.setattr(sys, "argv", ["matrix", "--write"])
    assert matrix.main() == 0
    new = document.read_text(encoding="utf-8")
    assert new.startswith(before) and new.endswith(after)
    assert "Old inventory" not in new
    monkeypatch.setattr(sys, "argv", ["matrix", "--check"])
    assert matrix.main() == 0


@pytest.mark.parametrize("markers", ["", "B", "E", "EB", "BEBE", "BBE", "BEE"])
def test_ambiguous_boundaries_cannot_overwrite_handwritten_sections(markers):
    with pytest.raises(ValueError, match="markers"):
        matrix.updated("".join(matrix.BEGIN if char == "B" else matrix.END for char in markers))


def test_download_is_independent_of_source_inference_and_new_profiles(monkeypatch):
    monkeypatch.setattr(matrix, "RELEASE_MODES", {"model-a": "external"})
    released = {"id": "model-a", "execution": "external"}
    matrix.check_release([released])
    current = {**released, "execution": "local", "name": "A", "workspace": "Analyze"}
    with pytest.raises(ValueError, match="differ"):
        matrix.check_release([current])
    with pytest.raises(ValueError, match="repeated"):
        matrix.check_release([released, released])
    with pytest.raises(ValueError, match="Invalid"):
        matrix.profile_modes([{**released, "execution": "unexpected"}])
    extra = {**current, "id": "model-b", "name": "B"}
    table = matrix.inventory(matrix.RELEASE_BUILD + 1, [extra, current], {}, {})
    assert "| A | External result | In Loci | Analyze |" in table
    assert "| B | Absent | In Loci | Analyze |" in table
    with pytest.raises(ValueError, match="retired"):
        matrix.inventory(matrix.RELEASE_BUILD + 1, [extra], {}, {})


def test_tool_links_only_identify_named_agent_contracts():
    tool = {"group": "Analyze", "label": "Points", "operations": ["inspect", "detect", "save"]}
    operations = {
        "inspect": {"agent_execution": "read"},
        "detect": {"mutates": False},
        "save": {"agent_execution": "task"},
    }
    assert matrix.guided_actions({"p": tool}, operations) == (
        "| Analyze → Points | `inspect` | `save` |"
    )
    del operations["detect"]
    with pytest.raises(ValueError, match="Unknown operations"):
        matrix.guided_actions({"p": tool}, operations)
