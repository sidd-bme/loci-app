"""Read the installed desktop catalog without opening a study or loading a model."""

import json
from importlib.resources import files


def model_guide(model_id: str | None = None) -> dict:
    profiles = json.loads(files("loci_engine").joinpath("model_guide.json").read_text("utf-8"))
    if model_id is None:
        keys = ("id", "name", "task", "execution", "target")
        return {
            "schema": "loci.model-guide/v1",
            "models": [{key: profile[key] for key in keys} for profile in profiles],
            "guidance": (
                "Local profiles require their specified runtime and weights. External profiles "
                "accept results produced in another tool. This guide describes capabilities. "
                "The current study and its assistant grant determine which actions are available."
            ),
        }
    for profile in profiles:
        if profile["id"] == model_id:
            return {"schema": "loci.model-guide-profile/v1", "model": profile}
    raise ValueError("Unknown Model Zoo profile. Use an exact ID from the Model Zoo catalog.")
