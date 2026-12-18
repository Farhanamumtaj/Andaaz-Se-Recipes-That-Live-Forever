"""Comprehensive offline unit tests for Andaaz Se Python AWS backend."""

from __future__ import annotations

import json
import os
import sys
import unittest
from io import BytesIO
from typing import Any

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..")))

from lambdas.pipeline_tasks.analyze_frames_and_reconcile import (
    align_speech_and_visuals,
    answer_recipe_question,
    classify_recipe_category_with_nova,
    reconcile_and_sanitize_recipe,
    sync_speech_and_actions_batched,
)
from lambdas.pipeline_tasks.get_transcription_task import parse_transcribe_payload
from lambdas.pipeline_tasks.start_transcription_task import lambda_handler as start_transcription_handler
from lambdas.pipeline_tasks.validate_upload_task import _looks_like_supported_video_header
from lambdas.session_api.handler import lambda_handler as session_api_handler
from shared.auth_utils import ForbiddenError, UnauthorizedError, enforce_ownership, extract_auth_context
from shared.aws_clients import scrub_sensitive
from shared.batching import (
    BatchValidationError,
    TruncatedResponseError,
    create_evidence_batches,
    merge_and_validate_step06_batches,
)
from shared.s3_keys import (
    all_session_prefixes,
    audio_key,
    evidence_timeline_key,
    frame_key,
    recording_key,
    transcript_key,
    visual_observations_key,
)
from shared.validation import MAX_VIDEO_BYTES, ValidationError, validate_video_upload_request


class FakeTranslateClient:
    def translate_text(self, Text: str, SourceLanguageCode: str, TargetLanguageCode: str) -> dict[str, str]:
        return {"TranslatedText": f"[{TargetLanguageCode}] {Text}"}


class FakeBedrockClient:
    def __init__(self, response_obj: dict[str, Any]) -> None:
        self._payload = response_obj

    def converse(self, **_kwargs: Any) -> dict[str, Any]:
        return {
            "output": {
                "message": {
                    "content": [{"text": json.dumps(self._payload)}]
                }
            }
        }


class AndaazSeBackendTests(unittest.TestCase):
    def test_s3_key_isolation(self) -> None:
        self.assertEqual(
            recording_key("user-123", "sess-abc", "clip.mov", "video/quicktime"),
            "recordings/user-123/sess-abc/original-video.mov",
        )
        self.assertEqual(audio_key("sess-abc"), "audio/sess-abc/audio.wav")
        self.assertEqual(frame_key("sess-abc", 1), "frames/sess-abc/frame_000001.jpg")
        self.assertEqual(transcript_key("sess-abc"), "transcripts/sess-abc/transcript.json")
        self.assertEqual(visual_observations_key("sess-abc"), "analysis/sess-abc/visual_observations.json")
        self.assertEqual(evidence_timeline_key("sess-abc"), "analysis/sess-abc/evidence_timeline.json")
        self.assertEqual(len(all_session_prefixes("user-123", "sess-abc")), 6)

    def test_video_validation_and_magic_bytes(self) -> None:
        name, ct, size = validate_video_upload_request("cooking.mp4", "video/mp4", 1024 * 1024)
        self.assertEqual(name, "cooking.mp4")
        self.assertEqual(ct, "video/mp4")
        self.assertEqual(size, 1024 * 1024)

        with self.assertRaises(ValidationError):
            validate_video_upload_request("malware.exe", "application/octet-stream", 1000)

        with self.assertRaises(ValidationError):
            validate_video_upload_request("huge.mp4", "video/mp4", MAX_VIDEO_BYTES + 1)

        self.assertTrue(_looks_like_supported_video_header(b"\x00\x00\x00\x18ftypmp42\x00\x00"))
        self.assertTrue(_looks_like_supported_video_header(b"\x1a\x45\xdf\xa3\x9f\x42\x86\x81"))
        self.assertFalse(_looks_like_supported_video_header(b"MZ\x90\x00\x03\x00\x00\x00"))

    def test_auth_and_ownership_enforcement(self) -> None:
        with self.assertRaises(UnauthorizedError):
            extract_auth_context({"requestContext": {}})

        ctx = extract_auth_context(
            {
                "requestContext": {
                    "authorizer": {
                        "jwt": {
                            "claims": {
                                "sub": "cognito-sub-1",
                                "email": "Cook@Example.com",
                                "name": "Paati",
                            }
                        }
                    }
                }
            }
        )
        self.assertEqual(ctx.user_id, "cognito-sub-1")
        self.assertEqual(ctx.email, "cook@example.com")

        record = {"sessionId": "sess-1", "userId": "cognito-sub-1"}
        self.assertEqual(enforce_ownership(record, "cognito-sub-1"), record)
        with self.assertRaises(ForbiddenError):
            enforce_ownership(record, "other-user")

    def test_sensitive_log_scrubbing(self) -> None:
        scrubbed = scrub_sensitive(
            {
                "Authorization": "Bearer secret-jwt",
                "uploadUrl": "https://bucket.s3.amazonaws.com/key?X-Amz-Signature=abc123",
                "sessionId": "sess-1",
            }
        )
        self.assertEqual(scrubbed["Authorization"], "[REDACTED]")
        self.assertNotIn("abc123", scrubbed["uploadUrl"])
        self.assertEqual(scrubbed["sessionId"], "sess-1")

    def test_transcribe_payload_parser(self) -> None:
        raw = {
            "results": {
                "language_code": "ta-IN",
                "transcripts": [{"transcript": "கொஞ்சம் பால் ஊத்து."}],
                "items": [
                    {"type": "pronunciation", "start_time": "1.2", "end_time": "1.8", "alternatives": [{"content": "கொஞ்சம்"}]},
                    {"type": "pronunciation", "start_time": "1.9", "end_time": "2.4", "alternatives": [{"content": "பால்"}]},
                    {"type": "pronunciation", "start_time": "2.5", "end_time": "3.0", "alternatives": [{"content": "ஊத்து"}]},
                    {"type": "punctuation", "alternatives": [{"content": "."}]},
                ],
            }
        }
        parsed = parse_transcribe_payload(raw)
        self.assertEqual(parsed["detectedLanguage"], "ta")
        self.assertEqual(len(parsed["segments"]), 1)
        self.assertEqual(parsed["segments"][0]["text"], "கொஞ்சம் பால் ஊத்து.")
        self.assertEqual(parsed["segments"][0]["timestamp"], "00:01")

        # Silent / empty audio must safely return 'unknown', not guess 'en'
        silent_parsed = parse_transcribe_payload({"results": {"transcripts": [], "items": []}})
        self.assertEqual(silent_parsed["detectedLanguage"], "unknown")

        # Low-confidence language identification must safely return 'unknown'
        low_conf_parsed = parse_transcribe_payload(
            {
                "results": {
                    "language_code": "hi-IN",
                    "language_identification": [{"code": "hi-IN", "score": 0.18}],
                    "transcripts": [{"transcript": "hmm"}],
                    "items": [],
                }
            }
        )
        self.assertEqual(low_conf_parsed["detectedLanguage"], "unknown")

        # High-confidence Hindi identification maps to 'hi'
        hi_parsed = parse_transcribe_payload(
            {
                "results": {
                    "language_code": "hi-IN",
                    "language_identification": [{"code": "hi-IN", "score": 0.92}],
                    "transcripts": [{"transcript": "थोड़ा घी डालें"}],
                    "items": [],
                }
            }
        )
        self.assertEqual(hi_parsed["detectedLanguage"], "hi")

    def test_alignment_and_reconciliation_no_fabricated_quantities(self) -> None:
        segments = [
            {"id": "seg-1", "startTime": 2.0, "endTime": 4.0, "timestamp": "00:02", "text": "கொஞ்சம் பால் ஊத்து", "language": "ta"}
        ]
        visuals = [
            {"timestamp": "00:03", "seconds": 3.0, "frameKey": "frames/sess-2/frame_000001.jpg", "cookingAction": "pouring milk"}
        ]
        timeline = align_speech_and_visuals(segments, visuals)
        self.assertEqual(len(timeline), 1)
        self.assertEqual(timeline[0]["source"], "speech_and_visual")

        raw_recipe = {
            "title": {"en": "Paati's Filter Coffee", "ta": "", "hi": ""},
            "category": "beverages",
            "ingredients": [
                {
                    "id": "ing-milk",
                    "name": {"en": "Milk", "ta": "", "hi": ""},
                    "quantity": {"en": "poured by eye"},
                    "quantityStatus": "unknown",
                    "evidenceTimestamp": "00:02",
                }
            ],
            "events": [
                {
                    "id": "ev-1",
                    "timestamp": "00:02",
                    "originalSpeech": "கொஞ்சம் பால் ஊத்து",
                    "spokenLanguage": "ta",
                    "translations": {"ta": "கொஞ்சம் பால் ஊத்து"},
                    "visualObservation": {"en": "Pouring milk into brass cup"},
                    "ingredient": {"en": "Milk"},
                    "cookingAction": {"en": "Pouring"},
                    "evidence": {"en": "Speech + visual at 00:02"},
                    "quantityStatus": "unknown",
                }
            ],
            "steps": [
                {
                    "id": "step-1",
                    "stepNumber": 1,
                    "instruction": {"en": "Pour milk into the decoction."},
                    "visualCue": {"en": "Light caramel foam forms."},
                    "evidenceTimestamp": "00:02",
                    "quantityConfidence": "unknown",
                }
            ],
            "clarifications": [],
        }

        reconciled = reconcile_and_sanitize_recipe(
            raw_recipe,
            session_id="sess-coffee-2",
            user_id="user-1",
            session_meta={"title": "Filter Coffee", "cookName": "Paati", "spokenLanguage": "ta", "outputLanguage": "en"},
            translate_client=FakeTranslateClient(),
            cover_frame_key="frames/sess-coffee-2/frame_000001.jpg",
        )
        self.assertEqual(reconciled["id"], "sess-coffee-2")
        self.assertEqual(reconciled["ingredients"][0]["quantity"]["en"], "Unknown – confirmation required")
        # Auto-created Ask Dadi clarification for unknown ingredient
        self.assertEqual(len(reconciled["clarifications"]), 1)
        self.assertTrue(reconciled["title"]["ta"].startswith("[ta]"))
        self.assertNotIn("Gajar", reconciled["title"]["en"])

    def test_ask_dadi_insufficient_evidence(self) -> None:
        fake_bedrock = FakeBedrockClient(
            {
                "answer": "The video evidence does not show any oven or temperature setting.",
                "sufficientEvidence": False,
                "citedTimestamps": [],
                "evidenceSummary": "No oven mentioned in transcript or frames.",
            }
        )
        res = answer_recipe_question(
            "What oven temperature did she use?",
            recipe={"title": {"en": "Rasam"}, "ingredients": [], "steps": []},
            transcript={"segments": []},
            visual_observations=[],
            evidence_timeline=[],
            bedrock_client=fake_bedrock,
        )
        self.assertFalse(res["sufficientEvidence"])
        self.assertIn("does not show", res["answer"])

    def test_session_api_rejects_unauthenticated(self) -> None:
        resp = session_api_handler(
            {"requestContext": {"http": {"method": "GET", "path": "/sessions"}}},
        )
        self.assertEqual(resp["statusCode"], 401)

    def test_step06_time_ordered_batches_of_8_and_same_window_slicing(self) -> None:
        # Provide 10 out-of-order speech segments + 10 visual observations
        segments = [
            {
                "id": f"seg-{i}",
                "startTime": float(i * 5),
                "endTime": float(i * 5 + 3),
                "timestamp": f"00:{i * 5:02d}",
                "text": f"Step speech {i}",
                "language": "en",
            }
            for i in reversed(range(10))
        ]
        visuals = [
            {
                "timestamp": f"00:{i * 5 + 1:02d}",
                "seconds": float(i * 5 + 1),
                "frameKey": f"frames/sess-b/frame_{i:06d}.jpg",
                "cookingAction": f"action-{i}",
            }
            for i in reversed(range(10))
        ]
        timeline = align_speech_and_visuals(segments, visuals)

        recorded_prompts: list[dict[str, Any]] = []

        class RecordingBedrock:
            def converse(self, **kwargs: Any) -> dict[str, Any]:
                payload = json.loads(kwargs["messages"][0]["content"][0]["text"])
                recorded_prompts.append(payload)
                entries = payload["alignedEvidenceTimeline"]
                first_ts = entries[0]["timestamp"]
                idx_tag = int(round(entries[0]["seconds"] / 5.0))
                batch_resp = {
                    "ingredients": [
                        {
                            "id": "ing-1",
                            "name": {"en": f"Ingredient {idx_tag}"},
                            "quantity": {"en": "poured by eye"},
                            "quantityStatus": "unknown",
                            "evidenceTimestamp": first_ts,
                        }
                    ],
                    "events": [
                        {
                            "id": "ev-1",
                            "timestamp": e["timestamp"],
                            "originalSpeech": e["speechText"],
                            "spokenLanguage": "en",
                            "translations": {"en": e["speechText"]},
                            "visualObservation": {"en": f"Frame at {e['timestamp']}"},
                            "ingredient": {"en": f"Ingredient {idx_tag}"},
                            "cookingAction": {"en": "Stirring"},
                            "evidence": {"en": f"At {e['timestamp']}"},
                            "quantityStatus": "unknown",
                        }
                        for e in entries
                    ],
                    "steps": [
                        {
                            "id": "step-1",
                            "stepNumber": 1,
                            "instruction": {"en": f"Cook batch starting {first_ts}"},
                            "visualCue": {"en": "Steaming"},
                            "evidenceTimestamp": first_ts,
                            "quantityConfidence": "unknown",
                        }
                    ],
                    "clarifications": [
                        {
                            "id": "clar-1",
                            "ingredientId": "ing-1",
                            "stepId": "step-1",
                            "aiObservation": {"en": "Added without measuring"},
                            "question": {"en": "How much was added?"},
                        }
                    ],
                }
                return {
                    "stopReason": "end_turn",
                    "output": {"message": {"content": [{"text": json.dumps(batch_resp)}]}},
                }

        raw_recipe = sync_speech_and_actions_batched(
            RecordingBedrock(),
            session_meta={"title": "Test Dal", "cookName": "Nani", "category": "curries"},
            transcript_segments=segments,
            visual_observations=visuals,
            evidence_timeline=timeline,
            duration_seconds=60,
            session_id="sess-batch-1",
        )

        # 10 entries -> batch 1 has 8 entries, batch 2 has 2 entries
        self.assertEqual(len(recorded_prompts), 2)
        self.assertEqual(len(recorded_prompts[0]["alignedEvidenceTimeline"]), 8)
        self.assertEqual(len(recorded_prompts[1]["alignedEvidenceTimeline"]), 2)
        # Each prompt receives ONLY its own time-windowed speech and visual frames
        self.assertEqual(len(recorded_prompts[0]["transcriptSegments"]), 8)
        self.assertEqual(len(recorded_prompts[0]["visualObservations"]), 8)
        self.assertEqual(len(recorded_prompts[1]["transcriptSegments"]), 2)
        self.assertEqual(len(recorded_prompts[1]["visualObservations"]), 2)
        self.assertLess(
            recorded_prompts[0]["transcriptSegments"][-1]["startTime"],
            recorded_prompts[1]["transcriptSegments"][0]["startTime"],
        )

        # Merged output preserves chronological order, remaps IDs & clarification links cleanly
        self.assertEqual(len(raw_recipe["events"]), 10)
        self.assertEqual([e["timestamp"] for e in raw_recipe["events"]], [f"00:{i * 5:02d}" for i in range(10)])
        self.assertEqual([s["stepNumber"] for s in raw_recipe["steps"]], [1, 2])
        self.assertEqual(raw_recipe["clarifications"][0]["ingredientId"], "ing-1")
        self.assertEqual(raw_recipe["clarifications"][1]["ingredientId"], "ing-2")
        self.assertEqual(raw_recipe["clarifications"][1]["stepId"], "step-2")

        # Compatible with reconcile_and_sanitize_recipe without schema changes
        reconciled = reconcile_and_sanitize_recipe(
            raw_recipe,
            session_id="sess-batch-1",
            user_id="user-1",
            session_meta={"title": "Test Dal", "cookName": "Nani", "outputLanguage": "en"},
            translate_client=FakeTranslateClient(),
            cover_frame_key="frames/sess-b/frame_000000.jpg",
        )
        self.assertEqual(len(reconciled["events"]), 10)
        self.assertEqual(reconciled["ingredients"][0]["quantity"]["en"], "Unknown – confirmation required")

    def test_step06_splits_truncated_batch_in_half_and_fails_on_single_entry(self) -> None:
        timeline = [
            {
                "timestamp": f"00:{i * 10:02d}",
                "seconds": float(i * 10),
                "speechText": f"Spoken line {i}",
                "speechLanguage": "en",
                "visualObservations": [],
                "source": "speech_only",
            }
            for i in range(4)
        ]

        call_sizes: list[int] = []

        class SplittingBedrock:
            def converse(self, **kwargs: Any) -> dict[str, Any]:
                payload = json.loads(kwargs["messages"][0]["content"][0]["text"])
                entries = payload["alignedEvidenceTimeline"]
                call_sizes.append(len(entries))
                if len(entries) >= 4:
                    # Simulate Nova Lite max_tokens truncation on 4-entry batch
                    return {
                        "stopReason": "max_tokens",
                        "output": {"message": {"content": [{"text": '{"events": [{"id": "cut'}]}},
                    }
                if len(entries) == 2 and entries[0]["seconds"] >= 20:
                    # Simulate incomplete JSON even without stopReason on the second half (2 -> 1 + 1)
                    return {
                        "stopReason": "end_turn",
                        "output": {"message": {"content": [{"text": '{"events": [{"id": "truncated'}]}},
                    }
                return {
                    "stopReason": "end_turn",
                    "output": {
                        "message": {
                            "content": [
                                {
                                    "text": json.dumps(
                                        {
                                            "ingredients": [],
                                            "events": [
                                                {
                                                    "id": "ev-1",
                                                    "timestamp": e["timestamp"],
                                                    "originalSpeech": e["speechText"],
                                                    "spokenLanguage": "en",
                                                    "translations": {"en": e["speechText"]},
                                                    "visualObservation": {"en": "Simmering"},
                                                    "ingredient": {"en": "Spices"},
                                                    "cookingAction": {"en": "Cooking"},
                                                    "evidence": {"en": "Speech"},
                                                    "quantityStatus": "unknown",
                                                }
                                                for e in entries
                                            ],
                                            "steps": [],
                                            "clarifications": [],
                                        }
                                    )
                                }
                            ]
                        }
                    },
                }

        merged = sync_speech_and_actions_batched(
            SplittingBedrock(),
            session_meta={"title": "Split Test", "cookName": "Cook"},
            evidence_timeline=timeline,
            batch_size=4,
            session_id="sess-split",
        )
        # Expect: 4 (truncated) -> 2 (ok), 2 (truncated) -> 1 (ok), 1 (ok)
        self.assertEqual(call_sizes, [4, 2, 2, 1, 1])
        self.assertEqual(len(merged["events"]), 4)
        self.assertEqual([e["timestamp"] for e in merged["events"]], ["00:00", "00:10", "00:20", "00:30"])

        class AlwaysTruncatedBedrock:
            def converse(self, **_kwargs: Any) -> dict[str, Any]:
                return {
                    "stopReason": "max_tokens",
                    "output": {"message": {"content": [{"text": '{"events": ['}]}},
                }

        with self.assertRaises(TruncatedResponseError) as ctx:
            sync_speech_and_actions_batched(
                AlwaysTruncatedBedrock(),
                session_meta={"title": "Fail Single", "cookName": "Cook"},
                evidence_timeline=timeline[:2],
                batch_size=2,
                session_id="sess-fail-1",
            )
        self.assertIn("single evidence entry", str(ctx.exception))

    def test_separate_speech_and_frames_window_batching_and_validation(self) -> None:
        segments = [
            {"id": "s1", "startTime": 2.0, "text": "a"},
            {"id": "s2", "startTime": 8.0, "text": "b"},
            {"id": "s3", "startTime": 22.0, "text": "c"},
        ]
        visuals = [
            {"seconds": 4.0, "frameKey": "f1"},
            {"seconds": 18.0, "frameKey": "f2"},
            {"seconds": 25.0, "frameKey": "f3"},
        ]
        batches = create_evidence_batches(
            evidence_entries=None,
            transcript_segments=segments,
            visual_observations=visuals,
            batch_size=4,
        )
        # Total 6 separate items batched into [4 items, 2 items] sharing coherent time windows
        self.assertEqual(len(batches), 2)
        self.assertLessEqual(
            batches[0].display_end_seconds,
            batches[1].display_start_seconds,
        )
        total_segs = sum(len(b.transcript_segments) for b in batches)
        total_obs = sum(len(b.visual_observations) for b in batches)
        self.assertEqual(total_segs, 3)
        self.assertEqual(total_obs, 3)

        with self.assertRaises(BatchValidationError):
            merge_and_validate_step06_batches([{"events": "not-a-list"}])

    def test_create_session_ignores_frontend_category_and_spoken_language(self) -> None:
        from unittest.mock import patch

        saved_sessions: list[dict[str, Any]] = []

        class FakeStore:
            def put_session(self, item: dict[str, Any]) -> None:
                saved_sessions.append(item)

        def _authed_post(body: dict[str, Any]) -> dict[str, Any]:
            return {
                "requestContext": {
                    "http": {"method": "POST", "path": "/sessions"},
                    "authorizer": {"jwt": {"claims": {"sub": "user-123"}}},
                },
                "body": json.dumps(body),
            }

        with patch("lambdas.session_api.handler.AndaazDynamoStore", return_value=FakeStore()), patch(
            "lambdas.session_api.handler.get_boto3_client", return_value=object()
        ):
            missing_lang_resp = session_api_handler(
                _authed_post(
                    {
                        "title": "Masala Chai",
                        "cookName": "Dadi",
                        "fileName": "chai.mp4",
                        "contentType": "video/mp4",
                        "fileSizeBytes": 2048,
                    }
                )
            )
            self.assertEqual(missing_lang_resp["statusCode"], 400)

            ok_resp = session_api_handler(
                _authed_post(
                    {
                        "title": "Masala Chai",
                        "cookName": "Dadi",
                        "outputLanguage": "hi",
                        "category": "sweets",
                        "spokenLanguage": "en",
                        "fileName": "chai.mp4",
                        "contentType": "video/mp4",
                        "fileSizeBytes": 2048,
                    }
                )
            )
            self.assertEqual(ok_resp["statusCode"], 201)
            created = json.loads(ok_resp["body"])["session"]
            self.assertEqual(created["outputLanguage"], "hi")
            self.assertIsNone(created["category"])
            self.assertIsNone(created["detectedCategory"])
            self.assertIsNone(created["spokenLanguage"])
            self.assertIsNone(created["detectedLanguage"])
            self.assertEqual(created["languageDetectionStatus"], "pending")
            self.assertEqual(created["categoryDetectionStatus"], "pending")

    def test_start_transcription_always_uses_auto_language_detection(self) -> None:
        from unittest.mock import patch

        started_jobs: list[dict[str, Any]] = []
        status_updates: list[dict[str, Any]] = []

        class FakeS3:
            def __init__(self, has_audio: bool = True) -> None:
                self._has_audio = has_audio

            def head_object(self, **_kwargs: Any) -> dict[str, Any]:
                if not self._has_audio:
                    raise RuntimeError("NotFound")
                return {"ContentLength": 4096}

        class FakeTranscribe:
            def start_transcription_job(self, **kwargs: Any) -> None:
                started_jobs.append(kwargs)

        class FakeStore:
            def update_session_status(self, _sid: str, **kwargs: Any) -> None:
                status_updates.append(kwargs)

        with patch("lambdas.pipeline_tasks.start_transcription_task.AndaazDynamoStore", return_value=FakeStore()), patch(
            "lambdas.pipeline_tasks.start_transcription_task.get_boto3_client",
            side_effect=lambda svc: FakeS3(True) if svc == "s3" else FakeTranscribe(),
        ):
            res = start_transcription_handler(
                {"sessionId": "sess-auto-1", "userId": "user-1", "spokenLanguage": "en"}
            )
            self.assertEqual(res["transcriptionStatus"], "IN_PROGRESS")
            self.assertEqual(len(started_jobs), 1)
            self.assertTrue(started_jobs[0]["IdentifyLanguage"])
            self.assertEqual(started_jobs[0]["LanguageOptions"], ["ta-IN", "hi-IN", "en-IN", "en-US"])
            self.assertNotIn("LanguageCode", started_jobs[0])

        with patch("lambdas.pipeline_tasks.start_transcription_task.AndaazDynamoStore", return_value=FakeStore()), patch(
            "lambdas.pipeline_tasks.start_transcription_task.get_boto3_client",
            side_effect=lambda svc: FakeS3(False) if svc == "s3" else FakeTranscribe(),
        ):
            no_audio_res = start_transcription_handler({"sessionId": "sess-auto-2", "userId": "user-1"})
            self.assertEqual(no_audio_res["detectedLanguage"], "unknown")
            self.assertEqual(no_audio_res["transcriptionStatus"], "SKIPPED_NO_AUDIO")

    def test_nova_category_classification_and_output_language_independence(self) -> None:
        cat_beverages = classify_recipe_category_with_nova(
            FakeBedrockClient(
                {
                    "category": "beverages",
                    "confidence": "high",
                    "reason": "Coffee decoction and boiled milk indicate filter coffee.",
                }
            ),
            title="Morning Brew",
            cook_name="Paati",
            transcript_text="Pour hot milk into coffee decoction",
            ingredients=[{"name": {"en": "Coffee powder"}, "quantityStatus": "unknown"}],
            steps=[{"instruction": {"en": "Froth coffee"}, "visualCue": {"en": "Foam"}}],
            visual_observations=[],
        )
        self.assertEqual(cat_beverages["category"], "beverages")

        cat_uncertain = classify_recipe_category_with_nova(
            FakeBedrockClient(
                {
                    "category": "sweets",
                    "confidence": "low",
                    "reason": "Evidence too brief to classify.",
                }
            ),
            title="Kitchen Clip",
            cook_name="Cook",
            transcript_text="Heat pan",
            ingredients=[],
            steps=[],
            visual_observations=[{"timestamp": "00:01", "cookingAction": "heating pan"}],
        )
        self.assertEqual(cat_uncertain["category"], "other")

        cat_empty = classify_recipe_category_with_nova(
            FakeBedrockClient({"category": "sweets", "confidence": "high"}),
            title="Silent Unknown",
            cook_name="Cook",
            transcript_text="",
            ingredients=[],
            steps=[],
            visual_observations=[],
        )
        self.assertEqual(cat_empty["category"], "other")

        # Detected spokenLanguage='ta', user selected outputLanguage='hi', AI detected category='beverages'
        reconciled = reconcile_and_sanitize_recipe(
            {
                "title": {"hi": "फ़िल्टर कॉफ़ी"},
                "category": "beverages",
                "ingredients": [
                    {
                        "id": "ing-1",
                        "name": {"hi": "दूध"},
                        "quantity": {"hi": "एक कप"},
                        "quantityStatus": "known",
                        "evidenceTimestamp": "00:05",
                    }
                ],
                "events": [],
                "steps": [
                    {
                        "id": "step-1",
                        "stepNumber": 1,
                        "instruction": {"hi": "कॉफ़ी में गर्म दूध मिलाएं।"},
                        "visualCue": {"hi": "हल्का झाग बने"},
                        "evidenceTimestamp": "00:05",
                        "quantityConfidence": "known",
                    }
                ],
                "clarifications": [],
            },
            session_id="sess-lang-indep",
            user_id="user-1",
            session_meta={
                "title": "Filter Coffee",
                "cookName": "Paati",
                "detectedLanguage": "ta",
                "spokenLanguage": "ta",
                "outputLanguage": "hi",
                "category": "sweets",  # Even if legacy/stale metadata exists, it must be ignored
            },
            translate_client=FakeTranslateClient(),
            cover_frame_key="frames/sess-lang-indep/frame_000001.jpg",
        )
        self.assertEqual(reconciled["category"], "beverages")
        self.assertEqual(reconciled["detectedCategory"], "beverages")
        self.assertEqual(reconciled["spokenLanguage"], "ta")
        self.assertEqual(reconciled["detectedLanguage"], "ta")
        self.assertEqual(reconciled["defaultRecipeLanguage"], "hi")
        self.assertEqual(reconciled["title"]["hi"], "फ़िल्टर कॉफ़ी")
        self.assertTrue(reconciled["title"]["en"].startswith("[en]"))

        # Unknown spoken language + 'other' category must persist safely without errors
        reconciled_unknown = reconcile_and_sanitize_recipe(
            {"title": "Simple Dish", "category": "other", "ingredients": [], "events": [], "steps": []},
            session_id="sess-unknown-1",
            user_id="user-1",
            session_meta={
                "title": "Simple Dish",
                "cookName": "Cook",
                "detectedLanguage": "unknown",
                "outputLanguage": "ta",
            },
            translate_client=FakeTranslateClient(),
            cover_frame_key="",
        )
        self.assertEqual(reconciled_unknown["spokenLanguage"], "unknown")
        self.assertEqual(reconciled_unknown["category"], "other")
        self.assertEqual(reconciled_unknown["defaultRecipeLanguage"], "ta")

    def test_step06_separate_lists_batching_split_and_prose_before_json(self) -> None:
        # Pass 10 separate items (5 speech segments + 5 visual observations) with NO pre-aligned timeline.
        # Chunked into time-ordered batch 1 (8 items) and batch 2 (2 items).
        segments = [
            {
                "id": f"seg-{i}",
                "startTime": float(i * 6),
                "endTime": float(i * 6 + 3),
                "timestamp": f"00:{i * 6:02d}",
                "text": f"Add spice {i}",
                "language": "en",
            }
            for i in reversed(range(5))
        ]
        visuals = [
            {
                "timestamp": f"00:{i * 6 + 2:02d}",
                "seconds": float(i * 6 + 2),
                "frameKey": f"frames/sess-sep/frame_{i:06d}.jpg",
                "cookingAction": f"stirring-{i}",
            }
            for i in reversed(range(5))
        ]

        prompt_snapshots: list[dict[str, Any]] = []

        class SeparateSplitBedrock:
            def converse(self, **kwargs: Any) -> dict[str, Any]:
                payload = json.loads(kwargs["messages"][0]["content"][0]["text"])
                segs = payload["transcriptSegments"]
                obs = payload["visualObservations"]
                item_count = len(segs) + len(obs)
                prompt_snapshots.append(
                    {
                        "count": item_count,
                        "segs": [s["startTime"] for s in segs],
                        "obs": [o["seconds"] for o in obs],
                    }
                )
                # Force 8-item first batch to split: 8 -> 4 -> 2, 2
                if item_count >= 4:
                    return {
                        "stopReason": "max_tokens",
                        "output": {"message": {"content": [{"text": '{"ingredients": [{"id": "cut'}]}},
                    }
                resp_obj = {
                    "ingredients": [
                        {
                            "id": "ing-1",
                            "name": {"en": f"Spice {s['id']}"},
                            "quantity": {"en": "pinch"},
                            "quantityStatus": "unknown",
                            "evidenceTimestamp": s["timestamp"],
                        }
                        for s in segs
                    ],
                    "events": [
                        {
                            "id": f"ev-{idx + 1}",
                            "timestamp": s["timestamp"],
                            "originalSpeech": s["text"],
                            "spokenLanguage": "en",
                            "translations": {"en": s["text"]},
                            "visualObservation": {"en": "Cooking in pan"},
                            "ingredient": {"en": "Spice"},
                            "cookingAction": {"en": "Adding"},
                            "evidence": {"en": f"At {s['timestamp']}"},
                            "quantityStatus": "unknown",
                        }
                        for idx, s in enumerate(segs)
                    ],
                    "steps": [
                        {
                            "id": "step-1",
                            "stepNumber": 1,
                            "instruction": {"en": f"Cook window starting {payload['batchWindow']['startTimestamp']}"},
                            "visualCue": {"en": "Aroma rises"},
                            "evidenceTimestamp": payload["batchWindow"]["startTimestamp"],
                            "quantityConfidence": "unknown",
                        }
                    ],
                    "clarifications": [
                        {
                            "id": "clar-1",
                            "ingredientId": "ing-1",
                            "stepId": "step-1",
                            "aiObservation": {"en": "Added by eye"},
                            "question": {"en": "How much?"},
                        }
                    ],
                }
                # Include leading bracketed note before JSON object to verify object extraction handles it cleanly
                return {
                    "stopReason": "end_turn",
                    "output": {
                        "message": {
                            "content": [{"text": "[STEP06] Reconciled output:\n" + json.dumps(resp_obj)}]
                        }
                    },
                }

        merged = sync_speech_and_actions_batched(
            SeparateSplitBedrock(),
            session_meta={"title": "Spice Mix", "cookName": "Nani", "outputLanguage": "en"},
            transcript_segments=segments,
            visual_observations=visuals,
            evidence_timeline=None,
            duration_seconds=35,
            session_id="sess-sep-split",
        )

        # Prompt sequence: 8 (truncated) -> 4 (truncated) -> 2 (ok), 2 (ok), 4 (truncated) -> 2 (ok), 2 (ok), then batch 2 of 2 (ok)
        self.assertEqual([p["count"] for p in prompt_snapshots], [8, 4, 2, 2, 4, 2, 2, 2])
        # Merged output preserves chronological ordering and full STEP06 schema
        self.assertEqual(
            [e["timestamp"] for e in merged["events"]],
            ["00:00", "00:06", "00:12", "00:18", "00:24"],
        )
        self.assertEqual([s["stepNumber"] for s in merged["steps"]], [1, 2, 3, 4, 5])
        self.assertEqual(len(merged["ingredients"]), 5)
        self.assertEqual(merged["clarifications"][0]["stepId"], "step-1")
        self.assertEqual(merged["clarifications"][-1]["stepId"], "step-5")

        # Single truncated entry must stop with clear TruncatedResponseError
        class SingleEntryTruncatedBedrock:
            def converse(self, **_kwargs: Any) -> dict[str, Any]:
                return {
                    "stopReason": "max_tokens",
                    "output": {"message": {"content": [{"text": '{"events": [{"id": "partial'}]}},
                }

        with self.assertRaises(TruncatedResponseError) as err:
            sync_speech_and_actions_batched(
                SingleEntryTruncatedBedrock(),
                session_meta={"title": "Single Entry Fail", "cookName": "Cook", "outputLanguage": "en"},
                transcript_segments=segments[:1],
                visual_observations=[],
                evidence_timeline=None,
                session_id="sess-single-fail",
            )
        self.assertIn("single evidence entry", str(err.exception))


if __name__ == "__main__":
    unittest.main()
