"""Explicitly selected local assets for DynaCell and MindGrab preview jobs.

The filesystem path belongs to the native setup/picker RPC. A job stores only
registered source and model selections; retrying does not grant file access.
"""

from pathlib import Path

from .research_project import checked_id


def implementation(operation):
    if operation == "dynacell_preview":
        from . import research_virtual_stain

        return research_virtual_stain
    if operation == "mindgrab_preview":
        from . import mindgrab

        return mindgrab
    raise ValueError("Choose a supported native volume preview")


def run(w, job, asset, guard):
    if job.get("owner") is not None or not isinstance(asset, str) or not Path(asset).is_absolute():
        raise ValueError("Select the model asset again in its native panel")
    request = job["request"]["task_request"]

    def check():
        if guard:
            guard()
        active = w.project.job(checked_id(job["id"]))
        if (
            active["state"] != "running"
            or active["cancel_requested"]
            or active["request_hash"] != job["request_hash"]
            or active.get("owner") is not None
        ):
            raise InterruptedError("The native volume preview was cancelled")

    check()
    try:
        return implementation(job["operation"]).preview(w, request, asset, check)
    except OSError as exc:
        if isinstance(exc, InterruptedError):
            raise
        raise ValueError("The authorized native source or model asset became unavailable") from None
