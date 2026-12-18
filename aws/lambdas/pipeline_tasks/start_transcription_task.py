"""Lambda task: AndaazSeStartTranscription — starts AWS Transcribe job with Tamil/Hindi/English detection."""

from __future__ import annotations

import os
import re
import sys
from typing import Any

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "../..")))

from shared.aws_clients import StructuredLogger, get_boto3_client
from shared.ddb_store import AndaazDynamoStore
from shared.s3_keys import audio_key, raw_transcribe_key
from shared.validation import validate_session_id

logger = StructuredLogger("andaaz.start_transcription")

MEDIA_BUCKET = os.environ.get("MEDIA_BUCKET", "andaaz-se-media-unique-id")
TRANSCRIBE_ROLE_ARN = os.environ.get("TRANSCRIBE_ROLE_ARN", "")

SUPPORTED_TRANSCRIBE_LANGUAGES = ["ta-IN", "hi-IN", "en-IN", "en-US"]


def lambda_handler(event: dict[str, Any], _context: Any = None) -> dict[str, Any]:
    session_id = validate_session_id(str(event.get("sessionId") or ""))
    user_id = str(event.get("userId") or "").strip()
    bucket = str(event.get("bucket") or MEDIA_BUCKET).strip()
    src_audio_key = str(event.get("audioKey") or audio_key(session_id)).strip()
    output_key = raw_transcribe_key(session_id)

    s3 = get_boto3_client("s3")
    transcribe = get_boto3_client("transcribe")
    store = AndaazDynamoStore()

    # Verify audio exists; if video had no audio track, ECS writes audioPresent=False in manifest
    has_audio = True
    try:
        head = s3.head_object(Bucket=bucket, Key=src_audio_key)
        if int(head.get("ContentLength") or 0) <= 44:  # Empty WAV header only
            has_audio = False
    except Exception:
        has_audio = False

    if not has_audio:
        logger.warning("No audio track found for session; skipping Transcribe", sessionId=session_id)
        store.update_session_status(
            session_id,
            user_id=user_id or None,
            status="processing",
            stage="visual_frame_analysis",
            extra_fields={
                "progressPercent": 50,
                "hasAudio": False,
                "detectedLanguage": "unknown",
                "spokenLanguage": "unknown",
                "languageDetectionStatus": "no_audio",
            },
        )
        return {
            **event,
            "hasAudio": False,
            "transcriptionStatus": "SKIPPED_NO_AUDIO",
            "transcriptionJobName": "",
            "detectedLanguage": "unknown",
        }

    safe_sid = re.sub(r"[^a-zA-Z0-9_-]", "-", session_id)[:40]
    job_name = f"andaaz-{safe_sid}"

    job_args: dict[str, Any] = {
        "TranscriptionJobName": job_name,
        "Media": {"MediaFileUri": f"s3://{bucket}/{src_audio_key}"},
        "MediaFormat": "wav",
        "OutputBucketName": bucket,
        "OutputKey": output_key,
        "IdentifyLanguage": True,
        "LanguageOptions": SUPPORTED_TRANSCRIBE_LANGUAGES,
    }

    if TRANSCRIBE_ROLE_ARN:
        job_args["JobExecutionSettings"] = {
            "AllowDeferredExecution": False,
            "DataAccessRoleArn": TRANSCRIBE_ROLE_ARN,
        }

    try:
        transcribe.start_transcription_job(**job_args)
    except Exception as exc:
        if "ConflictException" in type(exc).__name__ or "already exists" in str(exc).lower():
            logger.info("Transcription job already exists; reusing", jobName=job_name, sessionId=session_id)
        else:
            raise

    store.update_session_status(
        session_id,
        user_id=user_id or None,
        status="processing",
        stage="audio_transcription",
        extra_fields={
            "transcriptionJobName": job_name,
            "progressPercent": 42,
            "hasAudio": True,
        },
    )

    logger.info("Started AWS Transcribe job", sessionId=session_id, jobName=job_name)
    return {
        **event,
        "hasAudio": True,
        "transcriptionJobName": job_name,
        "rawTranscribeKey": output_key,
        "transcriptionStatus": "IN_PROGRESS",
    }
