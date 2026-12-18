"""Cognito JWT claims extraction, user ownership checks, and HTTP API v2 responses."""

from __future__ import annotations

import json
import os
from dataclasses import dataclass
from typing import Any

from .aws_clients import json_default

ALLOWED_ORIGIN = os.environ.get("CORS_ALLOW_ORIGIN", "*")


@dataclass(frozen=True)
class AuthContext:
    user_id: str
    email: str
    full_name: str


class UnauthorizedError(Exception):
    """Raised when JWT claims are missing or invalid."""


class ForbiddenError(Exception):
    """Raised when authenticated user does not own the target resource."""


def extract_auth_context(event: dict[str, Any]) -> AuthContext:
    """
    Extract Cognito user claims from API Gateway HTTP API (payload v2.0) JWT authorizer.
    Never trusts userId supplied in request body or query string.
    """
    request_context = event.get("requestContext") or {}
    authorizer = request_context.get("authorizer") or {}
    jwt_block = authorizer.get("jwt") or {}
    claims = jwt_block.get("claims") or authorizer.get("claims") or {}

    user_id = str(claims.get("sub") or "").strip()
    if not user_id:
        raise UnauthorizedError("Missing verified Cognito subject claim (sub).")

    email = str(claims.get("email") or "").strip().lower()
    full_name = str(claims.get("name") or email.split("@")[0] or "Family Cook").strip()
    return AuthContext(user_id=user_id, email=email, full_name=full_name)


def enforce_ownership(record: dict[str, Any] | None, user_id: str) -> dict[str, Any]:
    """Ensure a DynamoDB record exists and belongs to the authenticated Cognito user."""
    if not record:
        raise FileNotFoundError("Session or recipe record not found.")
    owner = str(record.get("userId") or record.get("ownerId") or "").strip()
    if not owner or owner != user_id:
        raise ForbiddenError("You do not have permission to access this resource.")
    return record


def _resolve_cors_origin(request_origin: str | None = None) -> str:
    raw = os.environ.get("CORS_ALLOW_ORIGIN", ALLOWED_ORIGIN or "*").strip()
    if not raw or raw == "*":
        return "*"
    candidates = [item.strip().rstrip("/") for item in raw.split(",") if item.strip()]
    if "*" in candidates:
        return "*"
    if request_origin and request_origin.strip().rstrip("/") in candidates:
        return request_origin.strip().rstrip("/")
    return candidates[0] if candidates else "*"


def http_response(
    status_code: int,
    body: dict[str, Any] | list[Any],
    extra_headers: dict[str, str] | None = None,
    request_origin: str | None = None,
) -> dict[str, Any]:
    headers = {
        "Content-Type": "application/json; charset=utf-8",
        "Access-Control-Allow-Origin": _resolve_cors_origin(request_origin),
        "Access-Control-Allow-Headers": "Authorization,Content-Type,X-Requested-With",
        "Access-Control-Allow-Methods": "GET,POST,PATCH,DELETE,OPTIONS",
        "Cache-Control": "no-store",
    }
    if extra_headers:
        headers.update(extra_headers)
    return {
        "statusCode": status_code,
        "headers": headers,
        "body": json.dumps(body, default=json_default, ensure_ascii=False),
    }
