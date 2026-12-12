"""Portable recovery hints for failed MCP calls. Never copy request or exception data."""

POLICY_DENIAL = (
    "The operation, source scope, disclosure or resource limit "
    "is not authorized by the active policy."
)
AT_CAPACITY = (
    "Another analysis or inspection is using this policy's concurrency allowance. "
    "Wait for it to finish, then retry this same request."
)
VALIDATION_FAILURE = (
    "The research operation failed validation or execution. "
    "Inspect the source and settings in Loci."
)


def recovery_hint(payload: dict) -> dict:
    """Recognize only fixed public diagnostics after the SDK has sanitized the boundary."""
    content = payload.get("content") or []
    text = content[0].get("text") if content and isinstance(content[0], dict) else None
    # SDK versions may prefix ToolError text with the name of the tool.
    reason = text.rpartition(": ")[2] if isinstance(text, str) else ""
    code, action = "request_failed", "Inspect the request and current session in Loci."
    if reason == POLICY_DENIAL:
        code = "not_authorized"
        action = "Check catalog for granted operations. Ask the researcher before changing scope."
    elif reason == AT_CAPACITY:
        code = "busy"
        action = "Wait for the active task to finish, then retry the same request."
    elif reason == VALIDATION_FAILURE:
        code = "validation_or_execution_failed"
        action = "Check the selected source, operation contract and settings before retrying."
    elif reason.startswith(("Recipe guidance takes no arguments", "Remote tools require only")):
        code, action = "invalid_arguments", "Check the advertised tool input schema."
    return {
        "schema": "loci.agent-error/v1",
        "code": code,
        "retryable": code == "busy",
        "next": action,
    }
