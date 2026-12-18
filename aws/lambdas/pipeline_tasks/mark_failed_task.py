"""Lambda task: AndaazSeMarkFailed — updates DynamoDB session with failure details from Step Functions Catch."""

from __future__ import annotations

import json
import os
import sys
from typing import Any

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "../..")))

from shared.aws_clients import StructuredLogger
from shared.ddb_store import AndaazDynamoStore
from shared.validation import validate_session_id

logger = StructuredLogger("andaaz.mark_failed")


def _extract_error_message(error_obj: Any) -> str:
    if isinstance(error_obj, dict):
        cause = error_obj.get("Cause")
        if isinstance(cause, str):
            try:
                parsed = json.loads(cause)
                if isinstance(parsed, dict) and parsed.get("errorMessage"):
                    return str(parsed["errorMessage"])[:500]
            except Exception:
                return cause[:500]
        if error_obj.get("Error"):
            return str(error_obj["Error"])[:500]
    if isinstance(error_obj, str):
        return error_obj[:500]
    return "Video processing pipeline encountered an unexpected error."


def lambda_handler(event: dict[str, Any], _context: Any = None) -> dict[str, Any]:
    session_id = validate_session_id(str(event.get("sessionId") or ""))
    user_id = str(event.get("userId") or "").strip() or None
    message = _extract_error_message(event.get("error") or event.get("Cause"))

    store = AndaazDynamoStore()
    store.update_session_status(
        session_id,
        user_id=user_id,
        status="failed",
        error_message=message,
    )
    logger.error("Session pipeline marked failed", sessionId=session_id, error=message)
    return {
        "sessionId": session_id,
        "status": "failed",
        "errorMessage": message,
    }
