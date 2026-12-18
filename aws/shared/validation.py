"""Input validation helpers for videos, sessions, recipes, and languages."""

from __future__ import annotations

import os
import re

MAX_VIDEO_BYTES = int(os.environ.get("MAX_VIDEO_BYTES", str(150 * 1024 * 1024)))
ALLOWED_VIDEO_CONTENT_TYPES = frozenset({"video/mp4", "video/quicktime", "video/webm"})
ALLOWED_VIDEO_EXTENSIONS = (".mp4", ".mov", ".webm")
ALLOWED_LANGUAGES = frozenset({"en", "ta", "hi"})
ALLOWED_SPOKEN_LANGUAGES = frozenset({"en", "ta", "hi", "unknown"})
ALLOWED_CATEGORIES = frozenset({"sweets", "curries", "soups", "beverages", "breakfast", "other"})

_CATEGORY_ALIASES = {
    "sweets": "sweets",
    "sweets & halwa": "sweets",
    "sweets and halwa": "sweets",
    "halwa": "sweets",
    "dessert": "sweets",
    "desserts": "sweets",
    "curries": "curries",
    "curries & dal": "curries",
    "curries and dal": "curries",
    "curry": "curries",
    "dal": "curries",
    "soups": "soups",
    "rasam & broths": "soups",
    "rasam and broths": "soups",
    "rasam": "soups",
    "broth": "soups",
    "broths": "soups",
    "soup": "soups",
    "beverages": "beverages",
    "filter coffee & drinks": "beverages",
    "filter coffee and drinks": "beverages",
    "drinks": "beverages",
    "coffee": "beverages",
    "tea": "beverages",
    "breakfast": "breakfast",
    "breakfast & tiffin": "breakfast",
    "breakfast and tiffin": "breakfast",
    "tiffin": "breakfast",
    "other": "other",
    "unknown": "other",
    "unknown / other": "other",
    "unknown/other": "other",
}

_UUID_OR_ID_PATTERN = re.compile(r"^[a-zA-Z0-9][a-zA-Z0-9_-]{5,120}$")


class ValidationError(ValueError):
    """Raised when client input fails validation."""


def validate_session_id(session_id: str) -> str:
    cleaned = (session_id or "").strip()
    if not _UUID_OR_ID_PATTERN.match(cleaned):
        raise ValidationError("Invalid session ID format.")
    return cleaned


def validate_language(lang: str | None, default: str | None = "en") -> str:
    cleaned = (lang or "").strip().lower()
    if not cleaned:
        if default is None:
            raise ValidationError("Language is required. Allowed: en, ta, hi.")
        cleaned = default
    if cleaned not in ALLOWED_LANGUAGES:
        raise ValidationError(f"Unsupported language '{cleaned}'. Allowed: en, ta, hi.")
    return cleaned


def validate_spoken_language(lang: str | None, default: str = "unknown") -> str:
    cleaned = (lang or "").strip().lower()
    if not cleaned:
        return default if default in ALLOWED_SPOKEN_LANGUAGES else "unknown"
    if cleaned in ALLOWED_SPOKEN_LANGUAGES:
        return cleaned
    return default if default in ALLOWED_SPOKEN_LANGUAGES else "unknown"


def validate_category(category: str | None, default: str = "other") -> str:
    cleaned = (category or "").strip().lower()
    if not cleaned:
        cleaned = default
    mapped = _CATEGORY_ALIASES.get(cleaned, cleaned)
    if mapped not in ALLOWED_CATEGORIES:
        raise ValidationError(f"Unsupported category '{cleaned}'.")
    return mapped


def normalize_detected_category(category: str | None, default: str = "other") -> str:
    """Safely map an AI-detected category label to a canonical RecipeCategory or 'other'."""
    cleaned = (category or "").strip().lower()
    if not cleaned:
        return default
    if cleaned in _CATEGORY_ALIASES:
        return _CATEGORY_ALIASES[cleaned]
    if cleaned in ALLOWED_CATEGORIES:
        return cleaned
    for alias, canonical in _CATEGORY_ALIASES.items():
        if alias in cleaned:
            return canonical
    return default


def normalize_content_type(content_type: str | None, file_name: str = "") -> str:
    ct = (content_type or "").split(";", 1)[0].strip().lower()
    if ct in ALLOWED_VIDEO_CONTENT_TYPES:
        return ct
    lower = (file_name or "").strip().lower()
    if lower.endswith(".mp4"):
        return "video/mp4"
    if lower.endswith(".mov"):
        return "video/quicktime"
    if lower.endswith(".webm"):
        return "video/webm"
    raise ValidationError("Unsupported video format. Allowed types: MP4, MOV, WebM.")


def validate_video_upload_request(
    file_name: str,
    content_type: str | None,
    file_size_bytes: int | None,
) -> tuple[str, str, int]:
    cleaned_name = (file_name or "").strip()
    if not cleaned_name:
        raise ValidationError("Video file name is required.")

    lower_name = cleaned_name.lower()
    ct_base = (content_type or "").split(";", 1)[0].strip().lower()
    if not lower_name.endswith(ALLOWED_VIDEO_EXTENSIONS) and ct_base not in ALLOWED_VIDEO_CONTENT_TYPES:
        raise ValidationError("Unsupported video file. Please upload MP4, MOV, or WebM.")

    normalized_ct = normalize_content_type(content_type, cleaned_name)

    if file_size_bytes is None or not isinstance(file_size_bytes, (int, float)) or file_size_bytes <= 0:
        raise ValidationError("Video file size must be greater than 0 bytes.")
    size_int = int(file_size_bytes)
    if size_int > MAX_VIDEO_BYTES:
        max_mb = MAX_VIDEO_BYTES // (1024 * 1024)
        raise ValidationError(f"Video file exceeds the {max_mb} MB upload limit.")

    return cleaned_name, normalized_ct, size_int


def format_mm_ss(seconds: float) -> str:
    safe_secs = max(0, int(round(seconds)))
    mins, rem = divmod(safe_secs, 60)
    return f"{mins:02d}:{rem:02d}"


def parse_mm_ss_to_seconds(timestamp: str) -> float:
    parts = (timestamp or "00:00").strip().split(":")
    try:
        if len(parts) == 2:
            return int(parts[0]) * 60 + float(parts[1])
        if len(parts) == 3:
            return int(parts[0]) * 3600 + int(parts[1]) * 60 + float(parts[2])
    except ValueError:
        return 0.0
    return 0.0
