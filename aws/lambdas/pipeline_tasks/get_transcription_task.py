"""Lambda task: AndaazSeGetTranscription — polls AWS Transcribe and writes normalized transcript.json."""

from __future__ import annotations

import json
import os
import sys
from typing import Any

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "../..")))

from shared.aws_clients import StructuredLogger, get_boto3_client
from shared.ddb_store import AndaazDynamoStore
from shared.s3_keys import raw_transcribe_key, transcript_key
from shared.validation import format_mm_ss, validate_session_id

logger = StructuredLogger("andaaz.get_transcription")

MEDIA_BUCKET = os.environ.get("MEDIA_BUCKET", "andaaz-se-media-unique-id")


MIN_TRANSCRIBE_LANG_CONFIDENCE = float(
    os.environ.get("MIN_TRANSCRIBE_LANG_CONFIDENCE", "0.35")
)


def _normalize_lang_code(aws_lang: str | None) -> str:
    code = (aws_lang or "").strip().lower()
    if code.startswith("ta"):
        return "ta"
    if code.startswith("hi"):
        return "hi"
    if code.startswith("en"):
        return "en"
    return "unknown"


def parse_transcribe_payload(raw_data: dict[str, Any]) -> dict[str, Any]:
    """Convert raw AWS Transcribe JSON output into clean timestamped speech segments."""
    results = raw_data.get("results") or {}
    detected_aws = str(results.get("language_code") or "").strip()
    top_score: float | None = None

    lang_scores = results.get("language_identification") or []
    if lang_scores:
        sorted_langs = sorted(
            lang_scores,
            key=lambda x: float(x.get("score") or 0.0),
            reverse=True,
        )
        if sorted_langs:
            top_score = float(sorted_langs[0].get("score") or 0.0)
            if not detected_aws:
                detected_aws = str(sorted_langs[0].get("code") or "").strip()

    transcripts_list = results.get("transcripts") or []
    full_text = " ".join(str(t.get("transcript") or "") for t in transcripts_list).strip()

    if top_score is not None and top_score < MIN_TRANSCRIBE_LANG_CONFIDENCE:
        detected_lang = "unknown"
    else:
        detected_lang = _normalize_lang_code(detected_aws)

    items = results.get("items") or []
    if not full_text and not items:
        detected_lang = "unknown"
    segments: list[dict[str, Any]] = []
    current_words: list[str] = []
    seg_start: float | None = None
    seg_end: float | None = None

    def flush_segment() -> None:
        nonlocal current_words, seg_start, seg_end
        if current_words and seg_start is not None:
            text = ""
            for token in current_words:
                if token in {".", ",", "?", "!", ";", ":"} and text:
                    text += token
                elif text:
                    text += " " + token
                else:
                    text = token
            segments.append(
                {
                    "id": f"seg-{len(segments) + 1}",
                    "startTime": round(seg_start, 2),
                    "endTime": round(seg_end or seg_start, 2),
                    "timestamp": format_mm_ss(seg_start),
                    "text": text.strip(),
                    "language": detected_lang,
                }
            )
        current_words = []
        seg_start = None
        seg_end = None

    for item in items:
        item_type = item.get("type")
        alts = item.get("alternatives") or []
        content = str(alts[0].get("content") or "") if alts else ""
        if not content:
            continue

        if item_type == "punctuation":
            current_words.append(content)
            if content in {".", "?", "!"} or len(current_words) >= 16:
                flush_segment()
            continue

        start_t = float(item.get("start_time") or 0.0)
        end_t = float(item.get("end_time") or start_t)
        if seg_start is None:
            seg_start = start_t
        elif start_t - (seg_end or seg_start) >= 2.5 or len(current_words) >= 18:
            flush_segment()
            seg_start = start_t

        seg_end = end_t
        current_words.append(content)

    flush_segment()

    return {
        "detectedLanguage": detected_lang,
        "languageConfidence": top_score,
        "rawLanguageCode": detected_aws,
        "fullText": full_text,
        "segments": segments,
    }


def lambda_handler(event: dict[str, Any], _context: Any = None) -> dict[str, Any]:
    session_id = validate_session_id(str(event.get("sessionId") or ""))
    user_id = str(event.get("userId") or "").strip()
    bucket = str(event.get("bucket") or MEDIA_BUCKET).strip()

    s3 = get_boto3_client("s3")
    store = AndaazDynamoStore()
    out_key = transcript_key(session_id)

    if event.get("hasAudio") is False or event.get("transcriptionStatus") == "SKIPPED_NO_AUDIO":
        empty_transcript = {
            "sessionId": session_id,
            "detectedLanguage": "unknown",
            "fullText": "",
            "segments": [],
        }
        s3.put_object(
            Bucket=bucket,
            Key=out_key,
            Body=json.dumps(empty_transcript, ensure_ascii=False).encode("utf-8"),
            ContentType="application/json",
        )
        store.update_session_status(
            session_id,
            user_id=user_id or None,
            status="processing",
            stage="visual_frame_analysis",
            extra_fields={
                "detectedLanguage": "unknown",
                "spokenLanguage": "unknown",
                "languageDetectionStatus": "no_audio",
                "transcriptSegmentCount": 0,
                "progressPercent": 58,
            },
        )
        return {
            **event,
            "transcriptionStatus": "COMPLETED",
            "transcriptKey": out_key,
            "detectedLanguage": "unknown",
        }

    job_name = str(event.get("transcriptionJobName") or "").strip()
    if not job_name:
        raise ValueError("Missing transcriptionJobName in Step Functions state.")

    transcribe = get_boto3_client("transcribe")
    resp = transcribe.get_transcription_job(TranscriptionJobName=job_name)
    job = resp["TranscriptionJob"]
    status = str(job["TranscriptionJobStatus"])

    if status in ("QUEUED", "IN_PROGRESS"):
        return {**event, "transcriptionStatus": status}

    if status == "FAILED":
        reason = str(job.get("FailureReason") or "AWS Transcribe job failed.")
        raise RuntimeError(reason)

    raw_key = str(event.get("rawTranscribeKey") or raw_transcribe_key(session_id))
    obj = s3.get_object(Bucket=bucket, Key=raw_key)
    raw_json = json.loads(obj["Body"].read().decode("utf-8"))
    normalized = parse_transcribe_payload(raw_json)
    normalized["sessionId"] = session_id

    s3.put_object(
        Bucket=bucket,
        Key=out_key,
        Body=json.dumps(normalized, ensure_ascii=False, indent=2).encode("utf-8"),
        ContentType="application/json",
    )

    detected_lang = normalized["detectedLanguage"]
    store.update_session_status(
        session_id,
        user_id=user_id or None,
        status="processing",
        stage="visual_frame_analysis",
        extra_fields={
            "detectedLanguage": detected_lang,
            "spokenLanguage": detected_lang,
            "languageDetectionStatus": "uncertain" if detected_lang == "unknown" else "detected",
            "transcriptSegmentCount": len(normalized["segments"]),
            "progressPercent": 58,
        },
    )

    logger.info(
        "Normalized transcript saved",
        sessionId=session_id,
        detectedLanguage=detected_lang,
        segments=len(normalized["segments"]),
    )
    return {
        **event,
        "transcriptionStatus": "COMPLETED",
        "transcriptKey": out_key,
        "detectedLanguage": detected_lang,
    }
