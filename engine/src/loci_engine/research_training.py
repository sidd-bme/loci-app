"""Study training commands. No path, download, shell command or agent-side launch."""

from __future__ import annotations

from . import training_dataset as data
from . import training_runs as runs
from .training_config import exact_keys


def execute(wb, operation, request, *, job_id=None, guard=None):
    project = wb.project
    if guard:
        guard()
    detail = False
    if operation in {"training_detail", "training_release"}:
        from .training_preview import detail_request

        return detail_request(wb, request, release=operation == "training_release")
    if operation in {"training_field", "training_predict", "training_view"} and (
        type(request) is dict and "include_detail" in request
    ):
        request = request.copy()
        detail = request.pop("include_detail")
        if type(detail) is not bool:
            raise ValueError("Choose whether to prepare native inspection")
    if operation == "training_original":
        # This explicit check must work even in Core, without locating a GPU,
        # loading Cellpose or invoking an optional training runtime.
        exact_keys(request, set(), "Local original weights")
        from .training_cpsam_data import original_status

        return original_status(check=guard)
    if operation == "training_library":
        exact_keys(request, set(), "Training library")
        return runs.library(project)
    if operation == "training_field":
        return data.field_preview(wb, request, detail=detail)
    if operation == "training_freeze":
        return data.freeze(wb, request, check=guard)
    if operation == "training_dataset":
        exact_keys(request, {"dataset_id", "dataset_sha256"}, "Frozen examples")
        return data.load_dataset(project, request["dataset_id"], request["dataset_sha256"])
    if operation in {"training_advisors", "training_share", "training_unshare"}:
        from .agent_training import human

        return human(wb, operation, request)
    if operation == "training_plan":
        return runs.plan_for(wb, request)
    if operation in {"training_calibrate", "training_calibration"}:
        from . import training_calibration

        if operation == "training_calibration":
            return training_calibration.saved(wb, request)
        if not job_id:
            raise ValueError("Submit calibration as a researcher task")
        return training_calibration.suggest(wb, request, job_id, guard)
    if operation in {"training_holdout", "training_evaluate"}:
        from . import training_holdout

        if operation == "training_holdout":
            return training_holdout.status(wb, request)
        if not job_id:
            raise ValueError("Submit the final evaluation as a researcher task")
        return training_holdout.evaluate(wb, request, job_id, guard)
    if operation == "training_remote":
        from .training_remote import control

        return control(wb, request, guard or (lambda: None))
    if operation == "training_status":
        exact_keys(request, {"run_id"}, "Training status")
        return runs.status(project, request["run_id"])
    if operation in {"training_start", "training_resume"}:
        if not job_id:
            raise ValueError("Training requires a submitted task")
        return runs.run_fit(wb, request, job_id, guard, resume=operation == "training_resume")
    from . import training_models as models

    if operation == "training_compare" and job_id:
        return models.compare(wb, request, job_id, guard)
    if operation == "training_reviews":
        exact_keys(request, {"run_id"}, "Compare models")
        run = runs.get_run(project, request["run_id"])
        return {
            "reviews": [
                {
                    "id": doc["id"],
                    "created_at": doc["updated_at"],
                    "digest": doc["data"]["digest"],
                    "baseline": doc["data"]["request"]["baseline"],
                    "scope": doc["data"]["request"]["scope"],
                }
                for doc in project.documents(models.REVIEW)
                if data.checked(doc["data"], models.REVIEW_SCHEMA)["run_id"] == run["id"]
            ]
        }
    if operation == "training_review":
        exact_keys(request, {"review_id", "review_sha256"}, "Training comparison")
        record = models.saved_review(project, request)
        doc = data.get_document(project, models.REVIEW, request["review_id"])
        run = runs.get_run(project, record["run_id"])
        return models.review_summary(doc, run["plan"]["spec"]["config"]["seed"])
    if operation == "training_view":
        return models.review_view(wb, request, detail=detail)
    if operation == "training_adopt":
        return models.adopt(wb, request)
    if operation == "training_predict" or operation == "training_save" and job_id:
        return models.prediction(wb, request, job_id=job_id, guard=guard, detail=detail)
    raise ValueError("Unknown cell training operation")
