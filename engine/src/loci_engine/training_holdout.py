"""One frozen comparison per held-out cohort, committed before reading any test pixels."""

from __future__ import annotations

from . import training_dataset as ds
from . import training_models as models
from . import training_runs as runs
from .quantitative import MAX_WORKING_BYTES
from .research_annotation_evaluation import _geometry
from .research_project import timestamp
from .research_review import review_sha256
from .training_comparison import summarize_final
from .training_config import digest, exact_keys
from .training_exposure import AcquisitionIndex
from .training_metrics import field_scores
from .training_pixels import pixel_hash
from .training_splits import _validate_group
from .workbench import runtime_record

LOCK = "training_selection"
SCORE = "training_evaluation"
DECISION = "loci.final-cell-model/v1"
EVALUATION = "loci.final-cell-evaluation/v1"
IDENTITY = {"model_id", "weights_sha256"}
NOTE = (
    "Test fields were excluded from training and development scoring in this study. "
    "Check acquisition independence, prior exposure and reference quality before interpretation."
)


def _cohort(project, rows):
    keys = set()
    sources = AcquisitionIndex(project)
    for row in rows:
        keys.update(digest(["source_sha256", fp]) for fp in sources.fingerprints(row))
        for name in ("image_sha256", "revision_hash", "labels_sha256"):
            if name != "labels_sha256" or row["objects"]:
                keys.add(digest([name, row[name]]))
        keys.add(digest(["group", _validate_group(row["group"])[1]]))
    return sorted(keys)


def _overlap(project, choice):
    requested = set(choice["cohort"])
    for doc in project.documents(LOCK):
        saved = ds.checked(doc["data"], DECISION)
        if not requested.isdisjoint(saved["choice"]["cohort"]):
            return saved["choice"] == choice
    return None


def _choice(project, request):
    model = runs.model_record(project, request["model_id"])
    card = model["card"]
    if request["weights_sha256"] != card["weights_sha256"]:
        raise ValueError("The selected model changed")
    if model["origin"] != "study":
        return None, [], None
    run = runs.get_run(project, model["run_id"])
    spec = run["plan"]["spec"]
    dataset = ds.load_dataset(project, spec["dataset_id"], spec["dataset_sha256"])
    rows = [r for r in dataset["split"]["rows"] if r["split"] == "test"]
    if not rows:
        return None, [], None
    review = models.saved_review(project, model)
    receipt = runs.return_record(project, run)
    if (
        review["run_id"] != run["id"]
        or review["receipt_sha256"] != receipt["digest"]
        or card["weights_sha256"] != receipt["result"]["model"]["sha256"]
        or card["split_sha256"] != dataset["split"]["digest"]
        or card["config"] != models.comparison_config(run, review["request"])
        or any(row["reference"] != "reviewed" for row in rows)
    ):
        raise ValueError("The final model, references or paired comparison changed")
    choice = {
        "model_id": model["id"],
        "model_sha256": model["digest"],
        "weights_sha256": card["weights_sha256"],
        "baseline": review["request"]["baseline"],
        "review_sha256": review["digest"],
        "dataset_sha256": dataset["digest"],
        "cohort": _cohort(project, rows),
        "run_id": run["id"],
    }
    return choice, rows, dataset


def _read(project, choice):
    key = choice["model_id"]
    existing = project.documents(SCORE, document_id=key)
    if not existing:
        return None
    record = ds.checked(existing[0]["data"], EVALUATION)
    locked = ds.checked(ds.get_document(project, LOCK, key)["data"], DECISION)
    if locked["choice"] != choice or record["lock_sha256"] != locked["digest"]:
        raise ValueError("The final evaluation and frozen selection no longer match")
    return {**record, "summary": summarize_final(record["rows"])}


def preview_hash(wb, model, identity):
    """Keep manual preview and save from becoming an unrecorded model-selection loop.

    A split seals the entire source, including alternative crops. After a final
    evaluation, only the selected model on the original evaluated grid may
    reproduce its saved labels. Outside this study prior exposure is unknown.
    """
    index = AcquisitionIndex(wb.project)
    input_keys = index.image(identity)
    sealed = False
    for doc in wb.project.documents(ds.DATASET):
        split = ds.verify_dataset(doc)["split"]
        if any(
            row["split"] == "test" and not input_keys.isdisjoint(index.image(row))
            for row in split["rows"]
        ):
            sealed = True
            break
    if not sealed:
        return None
    choice, rows, dataset = _choice(
        wb.project, {"model_id": model["id"], "weights_sha256": model["card"]["weights_sha256"]}
    )
    if choice is not None and (result := _read(wb.project, choice)):
        for row in rows:
            binding = dataset["bindings"][row["id"]]
            # JSON round-trips geometry tuples as arrays. Canonical hashing
            # preserves exact numbers and rejects bool/int substitutions.
            if digest({k: binding[k] for k in identity}) == digest(identity):
                return result["hashes"][row["id"]][0]
    raise ValueError(
        "This source belongs to a sealed test group. Evaluate the frozen choice before "
        "reopening its exact native field with the selected model."
    )


def _preflight(wb, rows, dataset, *, check=None):
    """Check saved metadata before committing a choice. Do not load held-out arrays."""
    project = wb.project
    AcquisitionIndex(project).check_saved_predictions(rows)
    for row in rows:
        if check:
            check()
        key = row["id"]
        binding = dataset["bindings"][key]
        record = project._result_envelope(key)
        history = project._bound_review_history(key, record["revision_hash"])
        review = history[-1] if history else None
        if (
            record["revision_hash"] != row["revision_hash"]
            or not review
            or review["disposition"] != "reviewed"
            or review["actor"] != "human"
            or review_sha256(review) != binding["review_sha256"]
            or digest(wb.channel_metadata(row["source_id"])) != binding["channel_sha256"]
        ):
            raise ValueError(
                "Excluded or stale test labels. Check the reviews and freeze a new set."
            )


def status(wb, request):
    exact_keys(request, IDENTITY, "Test evaluation")
    choice, rows, dataset = _choice(wb.project, request)
    if not rows:
        return {"state": "unavailable"}
    matched = _overlap(wb.project, choice)
    if matched is False:
        return {"state": "locked_elsewhere"}
    result = _read(wb.project, choice)
    if not result:
        _preflight(wb, rows, dataset)
    return {
        "state": "complete" if result else "locked" if matched else "ready",
        "fields": len(rows),
        "baseline": choice["baseline"],
        "groups": len({_validate_group(r["group"])[1] for r in rows}),
        "choice_sha256": digest(choice),
        "note": NOTE,
        "evaluation": result,
    }


def prepare(wb, request):
    exact_keys(request, IDENTITY | {"freeze", "choice_sha256"}, "Final test approval")
    choice, rows, dataset = _choice(wb.project, request)
    if not rows or request["freeze"] is not True or digest(choice) != request["choice_sha256"]:
        raise ValueError("Confirm this exact model, comparison and held-out group")
    if _overlap(wb.project, choice) is False:
        raise ValueError("This test cohort was already locked to a different model")
    if _read(wb.project, choice) is None:
        _preflight(wb, rows, dataset)
    return choice, rows, dataset


def evaluate(wb, request, job_id, guard):
    project = wb.project

    def check():
        runs._check_job(project, job_id, guard)

    check()
    choice, rows, dataset = prepare(wb, request)
    key = choice["model_id"]
    run, _, _, weights = models._context(wb, choice["run_id"])
    config = runs.model_record(project, key)["card"]["config"]
    predict = models.create_predictor(config, weights)
    baseline = models._baseline(wb, run, choice["baseline"])
    if _overlap(project, choice) is None:

        def lock_guard():
            check()
            _preflight(wb, rows, dataset, check=check)
            if _overlap(project, choice) is not None:
                raise ValueError("The evaluation cohort was just locked. Refresh this model")

        project.put_document(
            LOCK,
            key,
            ds.seal({"schema": DECISION, "choice": choice, "locked_at": timestamp()}),
            expected_revision=0,
            publication_guard=lock_guard,
        )
    locked = ds.checked(ds.get_document(project, LOCK, key)["data"], DECISION)
    if locked["choice"] != choice:
        raise ValueError("Unexpected evaluation lock")
    saved = _read(project, choice)
    if saved is not None:
        runs.update_done(project, job_id)
        return {"evaluation": saved}
    scored = []
    hashes = {}
    for index, row in enumerate(rows):
        check()
        x, y = ds.bound_pair(wb, dataset, row, check=check)
        binding = dataset["bindings"][row["id"]]
        models._require_inference_budget(config, x.shape, MAX_WORKING_BYTES)
        pred = predict(x, check)
        base = baseline(x, _geometry(binding["geometry"]), check)
        hashes[row["id"]] = [pixel_hash(pred), pixel_hash(base)]
        scored.append(
            {
                **{k: row[k] for k in ("id", "group", "split", "reference")},
                "metrics": field_scores(y, pred, check=check),
                "baseline": field_scores(y, base, check=check),
                "minutes": binding["minutes"],
                "descriptor": None,
            }
        )
        del x, y, pred, base
        project.update_job(job_id, expected_state="running", progress=(index + 1) / (len(rows) + 1))
    summarize_final(scored)
    result = ds.seal(
        {
            "schema": EVALUATION,
            "lock_sha256": locked["digest"],
            "rows": scored,
            "hashes": hashes,
            "engine": runtime_record(),
            "evaluated_at": timestamp(),
            "note": NOTE,
        }
    )

    def publish():
        runs._validate_links(wb, dataset, check, held_out=True)
        if _overlap(project, choice) is not True:
            raise ValueError("The evaluation lock changed")

    project.put_document(SCORE, key, result, expected_revision=0, publication_guard=publish)
    runs.update_done(project, job_id)
    return {"evaluation": _read(project, choice)}
