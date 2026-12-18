"""ECS Fargate task: FFmpeg audio extraction + frame sampling for Andaaz Se."""

from __future__ import annotations

import json
import math
import os
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path
from typing import Any

import boto3


def log(level: str, message: str, **fields: Any) -> None:
    print(json.dumps({"level": level, "message": message, **fields}, ensure_ascii=False), flush=True)


def run_cmd(cmd: list[str]) -> subprocess.CompletedProcess[str]:
    proc = subprocess.run(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
    if proc.returncode != 0:
        raise RuntimeError(f"Command failed ({cmd[0]}): {proc.stderr.strip()[:400]}")
    return proc


def probe_media(video_path: Path) -> tuple[float, bool]:
    """Return (duration_seconds, has_audio_stream) via ffprobe."""
    proc = run_cmd(
        [
            "ffprobe",
            "-v",
            "quiet",
            "-print_format",
            "json",
            "-show_format",
            "-show_streams",
            str(video_path),
        ]
    )
    info = json.loads(proc.stdout or "{}")
    duration = float((info.get("format") or {}).get("duration") or 0.0)
    streams = info.get("streams") or []
    has_audio = any(s.get("codec_type") == "audio" for s in streams)
    return max(1.0, duration), has_audio


def format_mm_ss(seconds: float) -> str:
    safe_secs = max(0, int(round(seconds)))
    mins, rem = divmod(safe_secs, 60)
    return f"{mins:02d}:{rem:02d}"


def process_session_video() -> None:
    region = os.environ.get("AWS_REGION") or os.environ.get("AWS_DEFAULT_REGION") or "ap-south-1"
    bucket = os.environ["BUCKET_NAME"]
    session_id = os.environ["SESSION_ID"]
    user_id = os.environ.get("USER_ID", "")
    video_key = os.environ["VIDEO_KEY"]
    sessions_table = os.environ.get("SESSIONS_TABLE", "AndaazSessions")

    audio_key = f"audio/{session_id}/audio.wav"
    frames_prefix = f"frames/{session_id}/"
    manifest_key = f"analysis/{session_id}/frames_manifest.json"

    s3 = boto3.client("s3", region_name=region)
    ddb = boto3.resource("dynamodb", region_name=region)

    work_dir = Path(tempfile.mkdtemp(prefix=f"andaaz_{session_id}_"))
    try:
        local_video = work_dir / Path(video_key).name
        local_audio = work_dir / "audio.wav"
        frames_dir = work_dir / "frames"
        frames_dir.mkdir(parents=True, exist_ok=True)

        log("INFO", "Downloading video from S3", sessionId=session_id, key=video_key)
        s3.download_file(bucket, video_key, str(local_video))

        duration_secs, has_audio = probe_media(local_video)
        log("INFO", "Probed video metadata", sessionId=session_id, durationSeconds=duration_secs, hasAudio=has_audio)

        if has_audio:
            run_cmd(
                [
                    "ffmpeg",
                    "-y",
                    "-i",
                    str(local_video),
                    "-vn",
                    "-ac",
                    "1",
                    "-ar",
                    "16000",
                    "-acodec",
                    "pcm_s16le",
                    str(local_audio),
                ]
            )
            s3.upload_file(
                str(local_audio),
                bucket,
                audio_key,
                ExtraArgs={"ContentType": "audio/wav"},
            )
            log("INFO", "Uploaded extracted WAV audio", sessionId=session_id, audioKey=audio_key)
        else:
            log("WARNING", "Video contains no audio stream", sessionId=session_id)

        # Adaptive frame sampling: up to 18 frames evenly covering the clip
        target_frames = min(18, max(4, int(math.ceil(duration_secs / 3.0))))
        fps_rate = max(0.05, target_frames / max(1.0, duration_secs))
        output_pattern = str(frames_dir / "frame_%06d.jpg")

        run_cmd(
            [
                "ffmpeg",
                "-y",
                "-i",
                str(local_video),
                "-vf",
                f"fps={fps_rate:.4f},scale='min(960,iw)':-2",
                "-q:v",
                "3",
                output_pattern,
            ]
        )

        frame_files = sorted(frames_dir.glob("frame_*.jpg"))[:24]
        interval = duration_secs / float(max(1, len(frame_files)))
        manifest_frames: list[dict[str, Any]] = []

        for idx, frame_path in enumerate(frame_files, start=1):
            s3_key = f"{frames_prefix}frame_{idx:06d}.jpg"
            s3.upload_file(
                str(frame_path),
                bucket,
                s3_key,
                ExtraArgs={"ContentType": "image/jpeg"},
            )
            sec_offset = round((idx - 0.5) * interval, 2)
            manifest_frames.append(
                {
                    "index": idx,
                    "s3Key": s3_key,
                    "seconds": sec_offset,
                    "timestamp": format_mm_ss(sec_offset),
                }
            )

        manifest = {
            "sessionId": session_id,
            "userId": user_id,
            "durationSeconds": int(round(duration_secs)),
            "hasAudio": has_audio,
            "audioKey": audio_key if has_audio else "",
            "frameCount": len(manifest_frames),
            "frames": manifest_frames,
        }
        s3.put_object(
            Bucket=bucket,
            Key=manifest_key,
            Body=json.dumps(manifest, ensure_ascii=False, indent=2).encode("utf-8"),
            ContentType="application/json",
        )

        # Best-effort status progress update in DynamoDB
        try:
            table = ddb.Table(sessions_table)
            key_schema = boto3.client("dynamodb", region_name=region).describe_table(TableName=sessions_table)["Table"]["KeySchema"]
            key_dict = {}
            for k in key_schema:
                attr = k["AttributeName"]
                key_dict[attr] = user_id if attr in ("userId", "ownerId") and user_id else session_id
            table.update_item(
                Key=key_dict,
                UpdateExpression="SET #st = :st, #stg = :stg, durationSeconds = :dur, frameCount = :fc, progressPercent = :pp",
                ExpressionAttributeNames={"#st": "status", "#stg": "stage"},
                ExpressionAttributeValues={
                    ":st": "processing",
                    ":stg": "audio_transcription",
                    ":dur": int(round(duration_secs)),
                    ":fc": len(manifest_frames),
                    ":pp": 32,
                },
            )
        except Exception as ddb_exc:
            log("WARNING", "Non-fatal DynamoDB progress update warning", error=str(ddb_exc))

        log(
            "INFO",
            "ECS media processing finished",
            sessionId=session_id,
            frames=len(manifest_frames),
            hasAudio=has_audio,
        )
    finally:
        shutil.rmtree(work_dir, ignore_errors=True)


if __name__ == "__main__":
    try:
        process_session_video()
    except Exception as exc:
        log("ERROR", "ECS media processing failed", error=str(exc))
        sys.exit(1)
