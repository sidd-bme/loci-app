"""Desktop-only native file grants for exchanging a private Loci cell model."""

from __future__ import annotations

import contextlib
import uuid
from pathlib import Path

from . import training_package as package
from . import training_runs as runs
from .research_project import timestamp
from .training_config import exact_keys
from .training_dataset import seal
from .training_files import identifier
from .training_splits import _validate_rights


def _destination(raw, project):
    if type(raw) is not str or not raw:
        raise ValueError("Choose a Loci cell model package")
    path = Path(raw)
    if not path.is_absolute() or path.suffix.lower() != ".locicells":
        raise ValueError("Choose a .locicells file")
    if path.is_relative_to(project.root) or any(
        parent.suffix.lower() == ".loci-study" for parent in path.parents
    ):
        raise ValueError("Keep model packages outside study folders")
    return path


def dispatch(wb, method, params):
    if method == "research_training_inspect":
        exact_keys(params, {"project", "path"}, "Inspect model")
        return package.inspect_package(_destination(params["path"], wb.project))
    if method == "research_training_export":
        exact_keys(
            params, {"project", "path", "model_id", "weights_sha256", "confirm"}, "Export model"
        )
        if params["confirm"] is not True:
            raise ValueError("Confirm that export is authorized")
        path = _destination(params["path"], wb.project)
        model, _, _ = runs.verified_model(wb.project, params["model_id"])
        card = model["card"]
        if identifier(params["weights_sha256"], 64) != card["weights_sha256"]:
            raise ValueError("The selected model changed")
        sha = package.write_package(path, runs.model_path(wb.project, model), card)
        return {"sha256": sha, "weights_sha256": card["weights_sha256"]}
    if method != "research_training_import":
        raise ValueError("Unknown model exchange method")
    exact_keys(params, {"project", "path", "sha256", "confirm", "rights"}, "Import model")
    if params["confirm"] is not True:
        raise ValueError("Confirm the model source and private usage rights")
    path = _destination(params["path"], wb.project)
    sha = identifier(params["sha256"], 64)
    rights = _validate_rights(params["rights"])
    info = package.inspect_package(path)
    if info["sha256"] != sha:
        raise ValueError("This package changed after inspection")
    for k in ("export_weights", "remote_training"):
        if rights[k] and not info["card"]["rights"][k]:
            raise ValueError("The original permissions do not cover this use")
    key = uuid.uuid4().hex
    output = runs.output(wb.project, key, create=True)
    weights = output / "weights.safetensors"
    published = False
    try:
        original = package.import_package(path, sha256=sha, destination=weights)
        published = True
        if original != info["card"]:
            raise ValueError("This model changed after inspection")
        model = seal(
            {
                "schema": runs.MODEL_SCHEMA,
                "id": key,
                "run_id": key,
                "card": {**original, "rights": rights},
                "review_id": None,
                "review_sha256": None,
                "inspection_sha256": None,
                "created_at": timestamp(),
                "origin": "import",
                "package_sha256": sha,
                "original_rights": original["rights"],
            }
        )
        wb.project.put_document(runs.MODEL, key, model, expected_revision=0)
    except BaseException:
        # Leave every existing generation untouched. Only the new, private
        # slot can contain this invocation's failed import.
        if not wb.project.documents(runs.MODEL, document_id=key):
            if published:
                weights.unlink(missing_ok=True)
            with contextlib.suppress(OSError):
                output.rmdir()
                output.parent.rmdir()
        raise
    return {"model": model}
