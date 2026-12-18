"""Canonical per-user, per-session S3 key layout for Andaaz Se."""

from __future__ import annotations

import re

SAFE_EXT_BY_MIME = {
    "video/mp4": "mp4",
    "video/quicktime": "mov",
    "video/webm": "webm",
}


def sanitize_segment(value: str) -> str:
    return re.sub(r"[^a-zA-Z0-9._-]", "_", value.strip())


def resolve_video_extension(file_name: str, content_type: str) -> str:
    lower_name = (file_name or "").strip().lower()
    for ext in ("mp4", "mov", "webm"):
        if lower_name.endswith(f".{ext}"):
            return ext
    normalized_ct = (content_type or "").split(";", 1)[0].strip().lower()
    if normalized_ct in SAFE_EXT_BY_MIME:
        return SAFE_EXT_BY_MIME[normalized_ct]
    return "mp4"


def recording_key(user_id: str, session_id: str, file_name: str = "original-video.mp4", content_type: str = "video/mp4") -> str:
    ext = resolve_video_extension(file_name, content_type)
    return f"recordings/{sanitize_segment(user_id)}/{sanitize_segment(session_id)}/original-video.{ext}"


def audio_key(session_id: str) -> str:
    return f"audio/{sanitize_segment(session_id)}/audio.wav"


def frames_prefix(session_id: str) -> str:
    return f"frames/{sanitize_segment(session_id)}/"


def frame_key(session_id: str, index_one_based: int) -> str:
    return f"frames/{sanitize_segment(session_id)}/frame_{index_one_based:06d}.jpg"


def frames_manifest_key(session_id: str) -> str:
    return f"analysis/{sanitize_segment(session_id)}/frames_manifest.json"


def raw_transcribe_key(session_id: str) -> str:
    return f"transcripts/{sanitize_segment(session_id)}/raw_transcribe.json"


def transcript_key(session_id: str) -> str:
    return f"transcripts/{sanitize_segment(session_id)}/transcript.json"


def visual_observations_key(session_id: str) -> str:
    return f"analysis/{sanitize_segment(session_id)}/visual_observations.json"


def evidence_timeline_key(session_id: str) -> str:
    return f"analysis/{sanitize_segment(session_id)}/evidence_timeline.json"


def recipe_key(session_id: str) -> str:
    return f"recipes/{sanitize_segment(session_id)}/recipe.json"


def recipe_translation_key(session_id: str, language: str) -> str:
    return f"recipes/{sanitize_segment(session_id)}/translations/{sanitize_segment(language)}.json"


def all_session_prefixes(user_id: str, session_id: str) -> list[str]:
    sid = sanitize_segment(session_id)
    uid = sanitize_segment(user_id)
    return [
        f"recordings/{uid}/{sid}/",
        f"audio/{sid}/",
        f"frames/{sid}/",
        f"transcripts/{sid}/",
        f"analysis/{sid}/",
        f"recipes/{sid}/",
    ]
