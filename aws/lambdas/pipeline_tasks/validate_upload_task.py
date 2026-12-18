"""Lambda task: AndaazSeValidateUpload — validates uploaded S3 video and marks session ready."""

from __future__ import annotations

import os
import sys
from typing import Any

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "../..")))

from shared.aws_clients import StructuredLogger, get_boto3_client
from shared.ddb_store import AndaazDynamoStore
from shared.validation import MAX_VIDEO_BYTES, validate_session_id

logger = StructuredLogger("andaaz.validate_upload")

MEDIA_BUCKET = os.environ.get("MEDIA_BUCKET", "andaaz-se-media-unique-id")


def _looks_like_supported_video_header(header: bytes) -> bool:
    """Verify basic MP4/MOV (`ftyp`) or WebM/Matroska (`0x1A45DFA3`) container magic bytes."""
    if len(header) < 8:
        return False
    # ISO Base Media File Format (MP4 / QuickTime MOV) typically has 'ftyp' at bytes 4..8
    # Some QuickTime MOVs start with 'moov', 'mdat', 'wide', or 'free' atoms
    if header[4:8] in (b"ftyp", b"moov", b"mdat", b"wide", b"free"):
        return True
    # WebM / Matroska EBML header
    if header[:4] == b"\x1a\x45\xdf\xa3":
        return True
    return False


def lambda_handler(event: dict[str, Any], _context: Any = None) -> dict[str, Any]:
    session_id = validate_session_id(str(event.get("sessionId") or ""))
    user_id = str(event.get("userId") or "").strip()
    bucket = str(event.get("bucket") or MEDIA_BUCKET).strip()
    video_key = str(event.get("videoKey") or "").strip()

    if not video_key:
        raise ValueError("Missing videoKey in Step Functions input.")

    s3 = get_boto3_client("s3")
    store = AndaazDynamoStore()

    logger.info("Validating uploaded video object", sessionId=session_id, bucket=bucket, key=video_key)

    head = s3.head_object(Bucket=bucket, Key=video_key)
    size_bytes = int(head.get("ContentLength") or 0)
    content_type = str(head.get("ContentType") or "").lower()

    if size_bytes <= 0:
        raise ValueError("Uploaded video file is empty (0 bytes).")
    if size_bytes > MAX_VIDEO_BYTES:
        raise ValueError(f"Uploaded video exceeds max limit of {MAX_VIDEO_BYTES} bytes.")

    allowed_ct = ("video/mp4", "video/quicktime", "video/webm", "application/octet-stream")
    if content_type and not any(content_type.startswith(prefix) for prefix in allowed_ct):
        raise ValueError(f"Unsupported S3 ContentType: {content_type}")

    head_range = s3.get_object(Bucket=bucket, Key=video_key, Range="bytes=0-63")
    header_bytes = head_range["Body"].read(64)
    if not _looks_like_supported_video_header(header_bytes):
        raise ValueError("Uploaded file does not match MP4, MOV, or WebM container signature.")

    store.update_session_status(
        session_id,
        user_id=user_id or None,
        status="processing",
        stage="video_uploaded",
        extra_fields={
            "videoSizeBytes": size_bytes,
            "contentType": content_type or "video/mp4",
            "progressPercent": 15,
        },
    )

    logger.info("Video validation succeeded", sessionId=session_id, sizeBytes=size_bytes)
    return {
        **event,
        "bucket": bucket,
        "videoSizeBytes": size_bytes,
        "validated": True,
    }
