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
    catalog = operation_catalog()
    words = _tokens(query or "")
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
        if (
            query
            and query.strip()
            and (
                not words or not all(any(term.startswith(word) for term in terms) for word in words)
            )
        ):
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
        "tools": [tool for _, tool in sorted(matches, key=lambda pair: -pair[0])],
        "guidance": (
            "These are desktop destinations and related engine operations. Requirements apply "
            "to opening a panel. Each operation checks the actual input and runtime separately. "
            "Use loci operation NAME or loci guide models ID for details. Assistant clients must "
            "use the current session's tools and policy. This index grants no access."
        ),
    }
