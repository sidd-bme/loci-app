"""Read the installed desktop catalog without opening a study or loading a model."""

from .cellpose_backend import CELLPOSE_PACKAGE_VERSION, CELLPOSE_SAM_V2_SPEC, get_cellpose_status
from .model_discovery import find_models, installed_profiles

CELLPOSE_PUBLISHER_REVISION = "7c61431b5fbb078f3296754bd15d9f51b320f837"


def cellpose_setup_identity() -> dict:
    """Return the code-owned publisher identity, never a local path."""
    spec = CELLPOSE_SAM_V2_SPEC
    return {
        "model_id": spec.profile_id,
        "artifact_id": spec.artifact_id,
        "checkpoint_sha256": spec.sha256,
        "size_bytes": spec.size_bytes,
        "cellpose_version": CELLPOSE_PACKAGE_VERSION,
        "publisher_revision": CELLPOSE_PUBLISHER_REVISION,
        "publisher_page": (
            "https://huggingface.co/mouseland/cellpose-sam/blob/"
            f"{CELLPOSE_PUBLISHER_REVISION}/{spec.artifact_id}"
        ),
    }


def model_setup_offer(model_id: str, can_request: bool) -> dict:
    profile = model_guide(model_id)["model"]
    if model_id != CELLPOSE_SAM_V2_SPEC.profile_id:
        return {
            "model_id": model_id,
            "execution": profile["execution"],
            "request_available": False,
            "guidance": "Follow this profile's Model Zoo workflow in Loci.",
        }
    status = get_cellpose_status(CELLPOSE_SAM_V2_SPEC) if can_request else None
    return {
        **cellpose_setup_identity(),
        "execution": profile["execution"],
        "checkpoint_verified": status.model_verified if status else None,
        "runtime_version_matches": status.installed_version == CELLPOSE_PACKAGE_VERSION
        if status
        else None,
        "request_available": bool(
            status
            and status.installed_version == CELLPOSE_PACKAGE_VERSION
            and not status.model_verified
        ),
        "requires_researcher_installation": True,
        "guidance": "Researcher installs in Loci and grants inference and raw channels separately.",
    }


def model_guide(model_id: str | None = None, *, allow_checkpoint: bool = False) -> dict:
    profiles = installed_profiles()
    if model_id is None:
        keys = ("id", "name", "task", "execution", "target", "selection")
        return {
            "schema": "loci.model-guide/v1",
            "models": [{key: profile[key] for key in keys} for profile in profiles],
            "guidance": (
                "Local profiles require their specified runtime and weights. External profiles "
                "accept results produced in another tool. This guide describes capabilities. "
                "Match modality, axes and output before comparing file sizes. Artifact bytes "
                "exclude runtime and working memory. Unknown size does not mean zero. "
                "Inspect the exact profile for platform support, tests and licences. "
                "A variant belongs to its parent profile and requires its own checkpoint. "
                "The parent describes the default. Check selection.variants for the exact "
                "file, digest and any variant-specific thresholds. A setup action in the "
                "desktop never grants permission to run a model. "
                "The current study and its assistant grant determine which actions are available. "
                "Only Cellpose-SAM v2 supports a connected setup request with a separate grant."
            ),
        }
    for profile in profiles:
        if profile["id"] == model_id:
            return {"schema": "loci.model-guide-profile/v1", "model": profile}
    # The CLI accepts IDs copied from a protocol. MCP profile URIs and setup
    # offers stay profile-only. Never substitute a parent's default checkpoint.
    if allow_checkpoint and any(
        variant["id"] == model_id
        for profile in profiles
        for variant in profile["selection"]["variants"]
    ):
        return find_models(model_id)
    raise ValueError("Unknown Model Zoo profile. Use an exact ID from the Model Zoo catalog.")
