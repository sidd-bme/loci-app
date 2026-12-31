"""Offline workspace discovery. This index neither resolves a study nor grants execution."""

import json
import re
import unicodedata
from importlib.resources import files

from .research_action_registry import operation_catalog


def _tokens(text: str) -> list[str]:
    normal = unicodedata.normalize("NFKC", text).casefold().replace("μ", "micro")
    return re.findall(r"[^\W_]+", normal)


def workbench_guide(query: str | None = None) -> dict:
    """Read the very same destinations that power the desktop task selector."""
    data = json.loads(files("loci_engine").joinpath("workbench_guide.json").read_text("utf-8"))
    catalog = operation_catalog(include_model_bindings=False)
    words = _tokens(query or "")

    def matched(terms: list[str]) -> bool:
        if not query or not query.strip():
            return True
        return bool(words) and all(any(term.startswith(word) for term in terms) for word in words)

    commands = [
        {"id": key, **item}
        for key, item in data["commands"].items()
        if matched(_tokens(" ".join([item["label"], item["description"], item["keywords"]])))
    ]
    matches = []
    for tab, tool in data["tools"].items():
        label = _tokens(tool["label"])
        terms = _tokens(
            " ".join(
                [
                    tab,
                    tool["label"],
                    tool["group"],
                    tool["keywords"],
                    tool["description"],
                    *tool["models"],
                    *tool["operations"],
                ]
            )
        )
        if not matched(terms):
            continue
        score = sum(2 if word in label else 1 if word in terms else 0 for word in words)
        operations = [
            {
                "name": name,
                "mutates": catalog[name]["mutates"],
                "agent_execution": catalog[name].get("agent_execution"),
            }
            for name in tool["operations"]
        ]
        matches.append((score, {"tab": tab, **tool, "operations": operations}))
    return {
        "schema": data["schema"],
        "commands": commands,
        "tools": [tool for _, tool in sorted(matches, key=lambda pair: -pair[0])],
        "guidance": (
            "These are desktop destinations and related engine operations. Requirements apply "
            "to opening a panel. Each operation checks the actual input and runtime separately. "
            "Use loci operation NAME or loci guide models ID for details. Assistant clients must "
            "use the current session's tools and policy. This index grants no access."
        ),
    }
