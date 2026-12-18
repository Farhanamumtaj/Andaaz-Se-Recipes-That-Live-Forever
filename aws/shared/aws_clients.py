"""Boto3 client factories, JSON/Decimal converters, and structured CloudWatch logging."""

from __future__ import annotations

import json
import logging
import os
import re
from decimal import Decimal
from typing import Any

try:
    import boto3
    from botocore.config import Config
except ImportError:  # pragma: no cover - allows offline unit testing without boto3 installed
    boto3 = None  # type: ignore[assignment]
    Config = None  # type: ignore[assignment]

AWS_REGION = os.environ.get("AWS_REGION") or os.environ.get("AWS_DEFAULT_REGION") or "ap-south-1"

_SENSITIVE_KEY_PATTERN = re.compile(
    r"(authorization|token|password|secret|signature|x-amz-security-token|x-amz-signature)",
    re.IGNORECASE,
)


def scrub_sensitive(data: Any) -> Any:
    """Recursively redact sensitive fields before writing to CloudWatch Logs."""
    if isinstance(data, dict):
        cleaned: dict[str, Any] = {}
        for k, v in data.items():
            if _SENSITIVE_KEY_PATTERN.search(str(k)):
                cleaned[str(k)] = "[REDACTED]"
            else:
                cleaned[str(k)] = scrub_sensitive(v)
        return cleaned
    if isinstance(data, list):
        return [scrub_sensitive(item) for item in data]
    if isinstance(data, str) and "X-Amz-Signature=" in data:
        return data.split("?", 1)[0] + "?[PRESIGNED_QUERY_REDACTED]"
    return data


class StructuredLogger:
    """Structured JSON logger safe for CloudWatch Logs."""

    def __init__(self, name: str) -> None:
        self._logger = logging.getLogger(name)
        if not self._logger.handlers:
            handler = logging.StreamHandler()
            handler.setFormatter(logging.Formatter("%(message)s"))
            self._logger.addHandler(handler)
        level_name = os.environ.get("LOG_LEVEL", "INFO").upper()
        self._logger.setLevel(getattr(logging, level_name, logging.INFO))

    def _emit(self, level: str, message: str, **fields: Any) -> None:
        payload = {
            "level": level,
            "message": message,
            **scrub_sensitive(fields),
        }
        line = json.dumps(payload, default=json_default, ensure_ascii=False)
        if level == "ERROR":
            self._logger.error(line)
        elif level == "WARNING":
            self._logger.warning(line)
        else:
            self._logger.info(line)

    def info(self, message: str, **fields: Any) -> None:
        self._emit("INFO", message, **fields)

    def warning(self, message: str, **fields: Any) -> None:
        self._emit("WARNING", message, **fields)

    def error(self, message: str, **fields: Any) -> None:
        self._emit("ERROR", message, **fields)


def json_default(obj: Any) -> Any:
    if isinstance(obj, Decimal):
        return int(obj) if obj % 1 == 0 else float(obj)
    raise TypeError(f"Object of type {type(obj).__name__} is not JSON serializable")


def to_dynamodb_safe(value: Any) -> Any:
    """Convert floats recursively into Decimal so boto3 DynamoDB accepts them."""
    if isinstance(value, float):
        return Decimal(str(value))
    if isinstance(value, dict):
        return {str(k): to_dynamodb_safe(v) for k, v in value.items()}
    if isinstance(value, list):
        return [to_dynamodb_safe(item) for item in value]
    return value


def from_dynamodb_safe(value: Any) -> Any:
    """Convert DynamoDB Decimals back into standard Python int/float."""
    if isinstance(value, Decimal):
        return int(value) if value % 1 == 0 else float(value)
    if isinstance(value, dict):
        return {k: from_dynamodb_safe(v) for k, v in value.items()}
    if isinstance(value, list):
        return [from_dynamodb_safe(item) for item in value]
    return value


def get_boto3_client(service_name: str, region_name: str | None = None) -> Any:
    if boto3 is None:
        raise RuntimeError("boto3 is required in AWS runtime environments")
    config = Config(
        retries={"max_attempts": 4, "mode": "standard"},
        connect_timeout=10,
        read_timeout=120,
    )
    return boto3.client(service_name, region_name=region_name or AWS_REGION, config=config)


def get_boto3_resource(service_name: str, region_name: str | None = None) -> Any:
    if boto3 is None:
        raise RuntimeError("boto3 is required in AWS runtime environments")
    return boto3.resource(service_name, region_name=region_name or AWS_REGION)
