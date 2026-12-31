"""Maintain the public capability table offline, without inspecting a study or a runtime."""

from __future__ import annotations

import argparse
import json
import sys
from collections import Counter
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
DOCUMENT = ROOT / "docs/CAPABILITY_MATRIX.md"
BEGIN = "<!-- BEGIN generated capability inventory -->"
END = "<!-- END generated capability inventory -->"
REPOSITORY = "https://github.com/sidd-bme/loci-app"

# Frozen projection of id and execution from the tagged model_guide.json. Keep
# this separate from the moving source catalog. Verify with --release-guide.
RELEASE = "v0.2.0-beta.3"
RELEASE_BUILD = 96
RELEASE_MODES = {
    "cellpose-sam-v2": "local",
    "micro-sam-vit-b-lm": "local",
    "stardist-2d-versatile-fluo": "local",
    "bioimageio-nuclei-boundary-onnx": "local",
    "puma-tissue-cpu": "local",
    "plantseg-ovules-ds1x": "local",
    "instanseg-fluorescence": "local",
    "mesmer-multiplex-tissue": "external",
    "dynacell-ipsc-nucleus": "local",
    "care-planaria-3d": "external",
    "organoidtracker-2": "external",
    "mindgrab": "local",
    "stardist-tapenade-3d": "local",
    "n2v2-sem": "external",
    "spotiflow-fluo-live": "local",
}
MODES = {"local": "In Loci", "external": "External result"}


def profile_modes(profiles: list[dict]) -> dict[str, str]:
    modes = {}
    for profile in profiles:
        key, mode = profile["id"], profile["execution"]
        if not key or key in modes or mode not in MODES:
            raise ValueError(f"Invalid or repeated model profile {key!r} with mode {mode!r}")
        modes[key] = mode
    return modes


def check_release(profiles: list[dict]) -> None:
    if profile_modes(profiles) != RELEASE_MODES:
        raise ValueError(f"Model profiles differ from the recorded {RELEASE} download")


def catalog() -> dict:
    # Always use this checkout, even when another Loci installation is active.
    sys.path.insert(0, str(ROOT / "engine/src"))
    try:
        from loci_engine.research_action_registry import operation_catalog

        return operation_catalog(include_model_bindings=False)
    finally:
        sys.path.pop(0)


def guided_actions(tools: dict, operations: dict) -> str:
    """Show shared action names only, without conflating tools and MCP permissions."""
    rows = []
    for tool in sorted(tools.values(), key=lambda t: (t["group"], t["label"])):
        names = tool["operations"]
        if unknown := set(names) - operations.keys():
            raise ValueError(f"Unknown operations in the workbench guide: {sorted(unknown)}")
        columns = []
        for kind in ("read", "task"):
            matching = [
                f"`{name}`" for name in names if operations[name].get("agent_execution") == kind
            ]
            columns.append(", ".join(matching) or "—")
        if columns != ["—", "—"]:
            route = f"{tool['group']} → {tool['label']}".replace("|", r"\|")
            rows.append(f"| {route} | {columns[0]} | {columns[1]} |")
    return "\n".join(rows)


def inventory(build: int, profiles: list[dict], operations: dict, tools: dict) -> str:
    if type(build) is not int or not RELEASE_BUILD <= build <= 9999:
        raise ValueError("Expected a source build at or after the published release")
    modes = profile_modes(profiles)
    if missing := RELEASE_MODES.keys() - modes.keys():
        raise ValueError(f"Document retired download profiles before removing {sorted(missing)}")
    counts = Counter(op["agent_execution"] for op in operations.values() if "agent_execution" in op)
    if counts.keys() - {"read", "task"}:
        raise ValueError("Unknown agent execution contract")
    released = Counter(RELEASE_MODES.values())
    current = Counter(modes.values())
    release_url = f"{REPOSITORY}/releases/tag/{RELEASE}"
    records = f"{REPOSITORY}/blob/main/docs/RELEASE_STATUS.md"
    rows = []
    for profile in sorted(profiles, key=lambda item: item["name"].casefold()):
        key = profile["id"]
        name = profile["name"].replace("|", r"\|")
        route = profile["workspace"].replace("|", r"\|")
        previous = MODES[RELEASE_MODES[key]] if key in RELEASE_MODES else "Absent"
        rows.append(f"| {name} | {previous} | {MODES[modes[key]]} | {route} |")
    profile_table = "\n".join(rows)
    return f"""## Which application can I get?

| Version | Availability |
| --- | --- |
| [**Mac Preview · build 177**]({REPOSITORY}/releases/tag/v0.2.0-beta.6) | Apple silicon, macOS 14 \
or later. Ad hoc signed and unnotarized. Try a study copy. |
| [**{RELEASE} · build {RELEASE_BUILD}**]({release_url}) | Apple silicon, macOS 14 or later. \
Earlier Mac ZIP, ad hoc signed and unnotarized. |
| [**Microsoft Store · build 177**](https://apps.microsoft.com/detail/9N9HLLK187WN) | Windows x64. \
The Store manages signing and updates. |
| [**Windows x64 beta 5 · build 116**]({records}) | Unsigned per-user installer. Tested on Windows \
11 x64 and in hosted Windows CI. |
| [**Mac Preview · build 99**]({REPOSITORY}/releases/tag/v0.2.0-beta.4) | Earlier Apple silicon \
ZIP for macOS 14 or later. Ad-hoc signed and unnotarized. Use a copy of your study. |
| **Linux, Intel Mac and Windows ARM** | No installer in this release. Linux supports the engine \
and [prepared remote workers](REMOTE_WORKFLOW.md). |
| **Development · build {build}** | This source tree. Check the evidence for the exact app, \
platform and workflow before relying on a development build. |

## Model workflows by version

Mac build 96 runs **{released["local"]} of {len(RELEASE_MODES)} profiles** after setup.
Windows build 116 and Mac build 99 each run 15 of 17 profiles after setup.
Mac Preview build 177 and Microsoft Store 1.0.177.0 offer 91 choices across 45 groups.
The source inventory lists local workflows for **{current["local"]} of {len(modes)}**.
**External result** means the model runs elsewhere and Loci opens its output.
Each profile has its own runtime, checkpoint, licence and [platform limits](MODEL_LIBRARY.md).

| Model Zoo profile | Mac build {RELEASE_BUILD} | Source build {build} | Where to start in source |
| --- | --- | --- | --- |
{profile_table}

## Which operations can an assistant use?

The [CLI](CLI.md) lists **{len(operations)} named operations** with `loci discover --json`.
The shared action registry defines **{counts["read"]} reads** and **{counts["task"]} tasks**
within that catalog.
These counts describe source contracts. A connected assistant must check its
available MCP tools and [current grants](AGENT_ACCESS.md) before acting.
Opening a model profile grants no access to an image, weights or measurements.

<details>
<summary>Find named actions by workbench tool</summary>

The [workbench guide](../engine/src/loci_engine/workbench_guide.json) links desktop
tools to a subset of operations. Only links with an agent contract appear here.
Dedicated MCP tools have separate rules. For example, counting supplied points
and running a detector are different operations.

| Desktop tool | Read contracts | Task contracts |
| --- | --- | --- |
{guided_actions(tools, operations)}

</details>"""


def updated(document: str) -> str:
    if (
        document.count(BEGIN) != 1
        or document.count(END) != 1
        or document.index(END) < document.index(BEGIN)
    ):
        raise ValueError("Expected exactly one ordered pair of capability inventory markers")
    config = json.loads((ROOT / "desktop/development-build.json").read_text(encoding="utf-8"))
    engine = ROOT / "engine/src/loci_engine"
    profiles = json.loads((engine / "model_guide.json").read_text(encoding="utf-8"))
    tools = json.loads((engine / "workbench_guide.json").read_text(encoding="utf-8"))["tools"]
    block = inventory(config["buildNumber"], profiles, catalog(), tools)
    return document.split(BEGIN)[0] + BEGIN + "\n" + block + "\n" + END + document.split(END)[1]


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument("--check", action="store_true", help="Fail if the committed table is stale")
    mode.add_argument("--write", action="store_true", help="Replace only the generated section")
    parser.add_argument(
        "--release-guide",
        type=argparse.FileType("r", encoding="utf-8"),
        help="Also compare against the published model_guide.json (use - for stdin)",
    )
    args = parser.parse_args()
    try:
        if args.release_guide:
            check_release(json.load(args.release_guide))
        document = DOCUMENT.read_text(encoding="utf-8")
        result = updated(document)
    except (KeyError, TypeError, ValueError) as exc:
        parser.error(f"Cannot verify capability inventory: {exc}")
    if result != document:
        if args.check:
            sys.exit("Capability matrix is stale. Run python scripts/capability_matrix.py --write")
        DOCUMENT.write_text(result, encoding="utf-8")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
