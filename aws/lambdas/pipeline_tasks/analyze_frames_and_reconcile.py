"""Lambda task: AndaazSeAnalyzeAndReconcile — Bedrock Nova Lite frame vision + evidence reconciliation."""

from __future__ import annotations

import json
import os
import re
import sys
from typing import Any

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "../..")))

from lambdas.pipeline_tasks.translate_recipe_task import ensure_localized_text
from shared.aws_clients import StructuredLogger, get_boto3_client
from shared.batching import (
    DEFAULT_STEP06_BATCH_SIZE,
    EvidenceBatch,
    TruncatedResponseError,
    create_evidence_batches,
    execute_evidence_batches,
    merge_and_validate_step06_batches,
    validate_step06_batch_payload,
)
from shared.ddb_store import AndaazDynamoStore, utc_now_iso
from shared.s3_keys import (
    evidence_timeline_key,
    frames_manifest_key,
    recipe_key,
    transcript_key,
    visual_observations_key,
)
from shared.validation import (
    format_mm_ss,
    normalize_detected_category,
    parse_mm_ss_to_seconds,
    validate_language,
    validate_session_id,
    validate_spoken_language,
)

logger = StructuredLogger("andaaz.analyze_reconcile")

MEDIA_BUCKET = os.environ.get("MEDIA_BUCKET", "andaaz-se-media-unique-id")
BEDROCK_MODEL_ID = os.environ.get("BEDROCK_MODEL_ID", "apac.amazon.nova-lite-v1:0")
MAX_FRAMES_FOR_ANALYSIS = int(os.environ.get("MAX_FRAMES_FOR_ANALYSIS", "12"))
STEP06_BATCH_SIZE = max(
    1, int(os.environ.get("STEP06_BATCH_SIZE", str(DEFAULT_STEP06_BATCH_SIZE)))
)


def _extract_json_from_text(raw_text: str, expected_type: str | None = None) -> Any:
    """Parse JSON cleanly even if model wraps output in markdown code fences."""
    cleaned = (raw_text or "").strip()
    if cleaned.startswith("```"):
        cleaned = re.sub(r"^```(?:json)?\s*", "", cleaned)
        cleaned = re.sub(r"\s*```$", "", cleaned)
    start_obj = cleaned.find("{")
    start_arr = cleaned.find("[")
    if expected_type == "object":
        if start_obj != -1:
            cleaned = cleaned[start_obj:]
    elif expected_type == "array":
        candidates = [idx for idx in (start_arr, start_obj) if idx != -1]
        if candidates:
            cleaned = cleaned[min(candidates):]
    else:
        candidates = [idx for idx in (start_obj, start_arr) if idx != -1]
        if candidates:
            cleaned = cleaned[min(candidates):]
    if not cleaned:
        raise TruncatedResponseError("Amazon Bedrock Nova Lite returned empty/incomplete JSON.")
    try:
        parsed, _end_idx = json.JSONDecoder().raw_decode(cleaned)
    except json.JSONDecodeError as exc:
        raise TruncatedResponseError(
            f"Amazon Bedrock Nova Lite returned truncated or invalid JSON: {exc}"
        ) from exc
    if expected_type == "object" and not isinstance(parsed, dict):
        raise TruncatedResponseError("Amazon Bedrock Nova Lite returned non-object JSON when an object was expected.")
    return parsed


def _bedrock_converse_json(
    bedrock_client: Any,
    system_prompt: str,
    content_blocks: list[dict[str, Any]],
    max_tokens: int = 4096,
    expected_type: str | None = None,
) -> Any:
    response = bedrock_client.converse(
        modelId=BEDROCK_MODEL_ID,
        system=[{"text": system_prompt}],
        messages=[{"role": "user", "content": content_blocks}],
        inferenceConfig={"temperature": 0.1, "maxTokens": max_tokens},
    )
    stop_reason = str(response.get("stopReason") or "").strip().lower()
    parts = response.get("output", {}).get("message", {}).get("content", [])
    text = "\n".join(str(p.get("text") or "") for p in parts if "text" in p).strip()
    if stop_reason in ("max_tokens", "length"):
        raise TruncatedResponseError(
            f"Amazon Bedrock Nova Lite response reached maxTokens={max_tokens} and was truncated."
        )
    if not text:
        raise TruncatedResponseError("Amazon Bedrock Nova Lite returned an empty response.")
    return _extract_json_from_text(text, expected_type=expected_type)


def select_evenly_spaced_frames(
    frames: list[dict[str, Any]],
    limit: int = MAX_FRAMES_FOR_ANALYSIS,
) -> list[dict[str, Any]]:
    if len(frames) <= limit:
        return frames
    step = (len(frames) - 1) / float(max(1, limit - 1))
    indices = sorted({round(i * step) for i in range(limit)})
    return [frames[idx] for idx in indices]


def analyze_frames_with_nova(
    s3_client: Any,
    bedrock_client: Any,
    bucket: str,
    selected_frames: list[dict[str, Any]],
) -> list[dict[str, Any]]:
    """Analyze batches of S3 video frames via Bedrock Nova Lite."""
    if not selected_frames:
        return []

    observations: list[dict[str, Any]] = []
    batch_size = 6
    system_prompt = (
        "You are a culinary visual evidence extractor for Andaaz Se. "
        "Examine each cooking video frame strictly and objectively.\n"
        "RULES:\n"
        "1. Only report ingredients, cookware, heat state, cooking actions, and food color/texture changes visibly happening in the cooking area.\n"
        "2. Exclude background clutter, countertops, appliances not in use, hands, or unrelated objects.\n"
        "3. NEVER guess exact numeric weights or volumes (grams, ml, cups) from video frames alone.\n"
        "4. Note whether a standard measuring tool (measuring cup/spoon/scale) is clearly visible or if ingredients are poured/added freehand ('unmeasured').\n"
        "5. Return ONLY a JSON array of objects, one per frame, matching the timestamps provided."
    )

    for start in range(0, len(selected_frames), batch_size):
        batch = selected_frames[start : start + batch_size]
        content: list[dict[str, Any]] = []
        for frame in batch:
            img_obj = s3_client.get_object(Bucket=bucket, Key=frame["s3Key"])
            img_bytes = img_obj["Body"].read()
            content.append(
                {
                    "text": f"Frame timestamp={frame['timestamp']} ({frame.get('seconds', 0)}s), key={frame['s3Key']}"
                }
            )
            content.append({"image": {"format": "jpeg", "source": {"bytes": img_bytes}}})

        content.append(
            {
                "text": (
                    "Return a valid JSON array where each item has keys: "
                    "timestamp (string MM:SS), frameKey (string), visibleIngredients (string[]), "
                    "cookingAction (string), foodState (string), measuringToolVisible (boolean), "
                    "quantityVisibility ('measured_tool'|'unmeasured_freehand'|'not_applicable'), "
                    "visualNotes (string)."
                )
            }
        )

        parsed = _bedrock_converse_json(bedrock_client, system_prompt, content, max_tokens=2200)
        if isinstance(parsed, dict) and "observations" in parsed:
            parsed = parsed["observations"]
        if isinstance(parsed, list):
            for idx, item in enumerate(parsed):
                fallback_frame = batch[idx] if idx < len(batch) else batch[-1]
                observations.append(
                    {
                        "timestamp": str(item.get("timestamp") or fallback_frame["timestamp"]),
                        "seconds": float(fallback_frame.get("seconds") or parse_mm_ss_to_seconds(str(item.get("timestamp") or "00:00"))),
                        "frameKey": str(item.get("frameKey") or fallback_frame["s3Key"]),
                        "visibleIngredients": list(item.get("visibleIngredients") or []),
                        "cookingAction": str(item.get("cookingAction") or ""),
                        "foodState": str(item.get("foodState") or ""),
                        "measuringToolVisible": bool(item.get("measuringToolVisible", False)),
                        "quantityVisibility": str(item.get("quantityVisibility") or "unmeasured_freehand"),
                        "visualNotes": str(item.get("visualNotes") or ""),
                    }
                )

    return observations


def align_speech_and_visuals(
    transcript_segments: list[dict[str, Any]],
    visual_observations: list[dict[str, Any]],
    window_seconds: float = 4.5,
) -> list[dict[str, Any]]:
    """
    Deterministically align spoken segments with nearby visual observations by timestamp.
    Ensures visual-only moments and speech-only moments are both preserved cleanly.
    """
    timeline: list[dict[str, Any]] = []
    used_visual_indices: set[int] = set()

    for seg in transcript_segments:
        s_start = float(seg.get("startTime") or 0.0)
        s_end = float(seg.get("endTime") or s_start)
        matched_visuals: list[dict[str, Any]] = []
        for idx, vis in enumerate(visual_observations):
            v_sec = float(vis.get("seconds") or parse_mm_ss_to_seconds(str(vis.get("timestamp") or "00:00")))
            if (s_start - window_seconds) <= v_sec <= (s_end + window_seconds):
                matched_visuals.append(vis)
                used_visual_indices.add(idx)

        timeline.append(
            {
                "timestamp": str(seg.get("timestamp") or "00:00"),
                "seconds": s_start,
                "speechText": str(seg.get("text") or ""),
                "speechLanguage": str(seg.get("language") or "unknown"),
                "visualObservations": matched_visuals,
                "source": "speech_and_visual" if matched_visuals else "speech_only",
            }
        )

    for idx, vis in enumerate(visual_observations):
        if idx in used_visual_indices:
            continue
        v_sec = float(vis.get("seconds") or parse_mm_ss_to_seconds(str(vis.get("timestamp") or "00:00")))
        timeline.append(
            {
                "timestamp": str(vis.get("timestamp") or "00:00"),
                "seconds": v_sec,
                "speechText": "",
                "speechLanguage": "",
                "visualObservations": [vis],
                "source": "visual_only",
            }
        )

    timeline.sort(key=lambda item: float(item.get("seconds") or 0.0))
    return timeline


def _sanitize_loc(
    loc: Any,
    fallback_text: str = "",
    *,
    string_lang: str = "en",
    fallback_lang: str = "en",
) -> dict[str, str]:
    safe_string_lang = string_lang if string_lang in ("en", "ta", "hi") else "en"
    safe_fallback_lang = fallback_lang if fallback_lang in ("en", "ta", "hi") else "en"
    if isinstance(loc, dict):
        en = str(loc.get("en") or "").strip()
        ta = str(loc.get("ta") or "").strip()
        hi = str(loc.get("hi") or "").strip()
        if not (en or ta or hi) and fallback_text:
            return {
                "en": fallback_text if safe_fallback_lang == "en" else "",
                "ta": fallback_text if safe_fallback_lang == "ta" else "",
                "hi": fallback_text if safe_fallback_lang == "hi" else "",
            }
        return {"en": en, "ta": ta, "hi": hi}
    text = str(loc or "").strip()
    if text:
        return {
            "en": text if safe_string_lang == "en" else "",
            "ta": text if safe_string_lang == "ta" else "",
            "hi": text if safe_string_lang == "hi" else "",
        }
    fb = str(fallback_text or "").strip()
    return {
        "en": fb if safe_fallback_lang == "en" else "",
        "ta": fb if safe_fallback_lang == "ta" else "",
        "hi": fb if safe_fallback_lang == "hi" else "",
    }


def classify_recipe_category_with_nova(
    bedrock_client: Any,
    *,
    title: str,
    cook_name: str,
    transcript_text: str,
    ingredients: list[dict[str, Any]],
    steps: list[dict[str, Any]],
    visual_observations: list[dict[str, Any]],
) -> dict[str, str]:
    """
    Use Amazon Bedrock Nova Lite to infer ONE canonical recipe category from actual
    transcript and visual evidence, returning 'other' when evidence is insufficient or uncertain.
    """
    has_evidence = bool(
        (transcript_text or "").strip()
        or ingredients
        or steps
        or visual_observations
    )
    if not has_evidence:
        return {
            "category": "other",
            "confidence": "low",
            "reason": "Insufficient transcript and visual evidence to classify recipe category.",
        }

    system_prompt = (
        "You are a culinary taxonomy classifier for Andaaz Se.\n"
        "Classify the recipe strictly from the provided transcript and visual cooking evidence.\n"
        "ALLOWED CATEGORY KEYS (return exactly one):\n"
        "- sweets: Sweets & Halwa (e.g., halwa, payasam, kheer, laddu, barfi, mysore pak, gulab jamun)\n"
        "- curries: Curries & Dal (e.g., dal, sambar, kootu, sabzi, masala, gravy, curry)\n"
        "- soups: Rasam & Broths (e.g., rasam, shorba, clear spiced broth, soup)\n"
        "- beverages: Filter Coffee & Drinks (e.g., filter coffee, chai, tea, lassi, buttermilk, decoction drink)\n"
        "- breakfast: Breakfast & Tiffin (e.g., idli, dosa, pongal, upma, poha, paratha, vada, uttapam)\n"
        "- other: Unknown / Other (use this whenever the evidence is ambiguous, incomplete, non-culinary, or does not fit the five categories above confidently)\n"
        "RULES:\n"
        "1. Rely strictly on actual ingredients, cooking actions, speech transcript, and visual frame notes.\n"
        "2. Do NOT guess or force a specific category if confidence is low; use category='other' and confidence='low'.\n"
        "3. Return ONLY valid JSON with keys: category (string), confidence ('high'|'medium'|'low'), reason (string)."
    )

    compact_ingredients = [
        {
            "name": ing.get("name"),
            "quantityStatus": ing.get("quantityStatus"),
        }
        for ing in (ingredients or [])[:25]
    ]
    compact_steps = [
        {
            "instruction": st.get("instruction"),
            "visualCue": st.get("visualCue"),
        }
        for st in (steps or [])[:15]
    ]
    compact_visuals = [
        {
            "timestamp": obs.get("timestamp"),
            "visibleIngredients": obs.get("visibleIngredients"),
            "cookingAction": obs.get("cookingAction"),
            "foodState": obs.get("foodState"),
        }
        for obs in (visual_observations or [])[:12]
    ]
    evidence_payload = {
        "title": title,
        "cookName": cook_name,
        "transcriptText": (transcript_text or "").strip()[:2500],
        "ingredients": compact_ingredients,
        "steps": compact_steps,
        "visualObservations": compact_visuals,
    }

    try:
        parsed = _bedrock_converse_json(
            bedrock_client,
            system_prompt,
            [{"text": json.dumps(evidence_payload, ensure_ascii=False)}],
            max_tokens=300,
        )
        if not isinstance(parsed, dict):
            return {"category": "other", "confidence": "low", "reason": "Unexpected classification response."}
        raw_cat = str(parsed.get("category") or "other").strip()
        confidence = str(parsed.get("confidence") or "low").strip().lower()
        if confidence not in ("high", "medium", "low"):
            confidence = "low"
        normalized = normalize_detected_category(raw_cat, default="other")
        if confidence == "low":
            normalized = "other"
        return {
            "category": normalized,
            "confidence": confidence,
            "reason": str(parsed.get("reason") or ""),
        }
    except Exception as exc:
        logger.warning("Category classification fallback to 'other'", error=str(exc))
        return {
            "category": "other",
            "confidence": "low",
            "reason": "Category classification could not be completed confidently.",
        }


def reconcile_and_sanitize_recipe(
    raw_recipe: dict[str, Any],
    *,
    session_id: str,
    user_id: str,
    session_meta: dict[str, Any],
    translate_client: Any,
    cover_frame_key: str,
) -> dict[str, Any]:
    """
    Post-process Bedrock output: enforce unknown-quantity honesty, build missing Ask Dadi
    clarifications for unknown quantities & contradictions, and run AWS Translate for missing en/ta/hi text.
    """
    spoken_lang = validate_spoken_language(
        str(session_meta.get("detectedLanguage") or session_meta.get("spokenLanguage") or "unknown"),
        default="unknown",
    )
    output_lang = validate_language(str(session_meta.get("outputLanguage") or "en"))
    fallback_title = str(session_meta.get("title") or "Family Recipe").strip()
    cook_name = str(session_meta.get("cookName") or "Family Cook").strip()
    category = normalize_detected_category(str(raw_recipe.get("category") or "other"), default="other")

    title_loc = ensure_localized_text(
        translate_client,
        _sanitize_loc(raw_recipe.get("title"), fallback_title, string_lang=output_lang),
        output_lang,
    )
    story_loc = ensure_localized_text(
        translate_client,
        _sanitize_loc(
            raw_recipe.get("storyNote"),
            f"Preserved from {cook_name}'s kitchen video.",
            string_lang=output_lang,
        ),
        output_lang,
    )

    ingredients: list[dict[str, Any]] = []
    for idx, ing in enumerate(raw_recipe.get("ingredients") or []):
        ing_id = str(ing.get("id") or f"ing-{idx + 1}")
        q_status = str(ing.get("quantityStatus") or "unknown").lower()
        if q_status not in ("known", "estimated", "unknown"):
            q_status = "unknown"

        qty_loc = _sanitize_loc(
            ing.get("quantity"),
            "Unknown – confirmation required" if q_status == "unknown" else "As shown in video",
            string_lang=output_lang,
        )
        if q_status == "unknown":
            qty_loc = {
                "en": "Unknown – confirmation required",
                "ta": "தெரியவில்லை – உறுதிப்படுத்தல் தேவை",
                "hi": "अज्ञात – पुष्टि आवश्यक",
            }
        else:
            qty_loc = ensure_localized_text(translate_client, qty_loc, output_lang)

        ingredients.append(
            {
                "id": ing_id,
                "name": ensure_localized_text(
                    translate_client,
                    _sanitize_loc(ing.get("name"), "Ingredient", string_lang=output_lang),
                    output_lang,
                ),
                "quantity": qty_loc,
                "quantityStatus": q_status,
                "evidenceTimestamp": str(ing.get("evidenceTimestamp") or "00:00"),
                "hasConflict": bool(ing.get("hasConflict", False)),
            }
        )

    events: list[dict[str, Any]] = []
    for idx, ev in enumerate(raw_recipe.get("events") or []):
        ev_id = str(ev.get("id") or f"ev-{idx + 1}")
        q_status = str(ev.get("quantityStatus") or "unknown").lower()
        if q_status not in ("known", "estimated", "unknown"):
            q_status = "unknown"

        ev_lang = validate_spoken_language(str(ev.get("spokenLanguage") or spoken_lang), default=spoken_lang)
        ev_translate_primary = ev_lang if ev_lang in ("en", "ta", "hi") else output_lang
        original_speech = str(ev.get("originalSpeech") or "").strip()
        translations_loc = ensure_localized_text(
            translate_client,
            _sanitize_loc(
                ev.get("translations"),
                original_speech,
                string_lang=ev_translate_primary,
                fallback_lang=ev_translate_primary,
            ),
            ev_translate_primary,
        )
        conflict_note = None
        if ev.get("hasConflict") or ev.get("conflictNote"):
            conflict_note = ensure_localized_text(
                translate_client,
                _sanitize_loc(
                    ev.get("conflictNote"),
                    "Spoken instruction differs from visual frame.",
                    string_lang=output_lang,
                ),
                output_lang,
            )

        ev_obj: dict[str, Any] = {
            "id": ev_id,
            "timestamp": str(ev.get("timestamp") or "00:00"),
            "originalSpeech": original_speech or translations_loc.get(ev_translate_primary, ""),
            "spokenLanguage": ev_lang,
            "translations": translations_loc,
            "visualObservation": ensure_localized_text(
                translate_client,
                _sanitize_loc(ev.get("visualObservation"), "", string_lang=output_lang),
                output_lang,
            ),
            "ingredient": ensure_localized_text(
                translate_client,
                _sanitize_loc(ev.get("ingredient"), "Cooking step", string_lang=output_lang),
                output_lang,
            ),
            "cookingAction": ensure_localized_text(
                translate_client,
                _sanitize_loc(ev.get("cookingAction"), "Preparing", string_lang=output_lang),
                output_lang,
            ),
            "evidence": ensure_localized_text(
                translate_client,
                _sanitize_loc(ev.get("evidence"), "Observed in session video.", string_lang=output_lang),
                output_lang,
            ),
            "quantityStatus": q_status,
            "hasConflict": bool(ev.get("hasConflict", False)),
        }
        if conflict_note:
            ev_obj["conflictNote"] = conflict_note
        events.append(ev_obj)

    steps: list[dict[str, Any]] = []
    for idx, step in enumerate(raw_recipe.get("steps") or []):
        q_conf = str(step.get("quantityConfidence") or "unknown").lower()
        if q_conf not in ("known", "estimated", "unknown"):
            q_conf = "unknown"
        step_obj: dict[str, Any] = {
            "id": str(step.get("id") or f"step-{idx + 1}"),
            "stepNumber": idx + 1,
            "instruction": ensure_localized_text(
                translate_client,
                _sanitize_loc(step.get("instruction"), "", string_lang=output_lang),
                output_lang,
            ),
            "visualCue": ensure_localized_text(
                translate_client,
                _sanitize_loc(step.get("visualCue"), "", string_lang=output_lang),
                output_lang,
            ),
            "evidenceTimestamp": str(step.get("evidenceTimestamp") or "00:00"),
            "quantityConfidence": q_conf,
            "isVariation": bool(step.get("isVariation", False)),
            "hasConflict": bool(step.get("hasConflict", False)),
        }
        if step.get("conflictNote"):
            step_obj["conflictNote"] = ensure_localized_text(
                translate_client,
                _sanitize_loc(step.get("conflictNote"), "", string_lang=output_lang),
                output_lang,
            )
        steps.append(step_obj)

    clarifications: list[dict[str, Any]] = []
    covered_ingredient_ids: set[str] = set()
    for idx, c in enumerate(raw_recipe.get("clarifications") or []):
        ing_id = str(c.get("ingredientId") or "")
        if ing_id:
            covered_ingredient_ids.add(ing_id)
        clarifications.append(
            {
                "id": str(c.get("id") or f"clar-{idx + 1}"),
                "ingredientId": ing_id,
                "stepId": str(c.get("stepId") or ""),
                "aiObservation": ensure_localized_text(
                    translate_client,
                    _sanitize_loc(c.get("aiObservation"), "", string_lang=output_lang),
                    output_lang,
                ),
                "question": ensure_localized_text(
                    translate_client,
                    _sanitize_loc(c.get("question"), "", string_lang=output_lang),
                    output_lang,
                ),
                "status": "pending",
            }
        )

    # Guarantee an Ask Dadi clarification for every unknown ingredient not already covered
    for ing in ingredients:
        if ing["quantityStatus"] == "unknown" and ing["id"] not in covered_ingredient_ids:
            ing_name_en = ing["name"].get("en") or ing["name"].get(output_lang) or "Ingredient"
            ts = ing["evidenceTimestamp"]
            clarifications.append(
                {
                    "id": f"clar-auto-{ing['id']}",
                    "ingredientId": ing["id"],
                    "stepId": "",
                    "aiObservation": ensure_localized_text(
                        translate_client,
                        {
                            "en": f"{ing_name_en} was added around {ts} without an exact spoken or measured quantity.",
                            "ta": "",
                            "hi": "",
                        },
                        "en",
                    ),
                    "question": ensure_localized_text(
                        translate_client,
                        {
                            "en": f"How much {ing_name_en.lower()} should a beginner use here?",
                            "ta": "",
                            "hi": "",
                        },
                        "en",
                    ),
                    "status": "pending",
                }
            )

    now = utc_now_iso()
    return {
        "id": session_id,
        "recipeId": session_id,
        "sessionId": session_id,
        "userId": user_id,
        "ownerId": user_id,
        "title": title_loc,
        "cookName": cook_name,
        "storyNote": story_loc,
        "category": category,
        "detectedCategory": category,
        "imageKey": cover_frame_key,
        "imageUrl": "",
        "videoKey": str(session_meta.get("videoKey") or ""),
        "videoUrl": "",
        "videoFileName": str(session_meta.get("fileName") or "original-video.mp4"),
        "durationSeconds": int(session_meta.get("durationSeconds") or 0),
        "spokenLanguage": spoken_lang,
        "detectedLanguage": spoken_lang,
        "defaultRecipeLanguage": output_lang,
        "prepTimeMinutes": max(0, int(raw_recipe.get("prepTimeMinutes") or 10)),
        "cookTimeMinutes": max(1, int(raw_recipe.get("cookTimeMinutes") or 15)),
        "servings": max(1, int(raw_recipe.get("servings") or 4)),
        "isFavorite": False,
        "isSample": False,
        "analysisSource": "multimodal_ai",
        "createdAt": str(session_meta.get("createdAt") or now),
        "updatedAt": now,
        "ingredients": ingredients,
        "events": events,
        "steps": steps,
        "clarifications": clarifications,
        "qaHistory": [],
    }


def answer_recipe_question(
    question_text: str,
    *,
    recipe: dict[str, Any],
    transcript: dict[str, Any],
    visual_observations: list[dict[str, Any]],
    evidence_timeline: list[dict[str, Any]],
    bedrock_client: Any | None = None,
) -> dict[str, Any]:
    """
    Answer an Ask Dadi question grounded ONLY in the current session's transcript,
    visual observations, evidence timeline, and recipe. Explicitly reports insufficient evidence.
    """
    client = bedrock_client or get_boto3_client("bedrock-runtime")
    system_prompt = (
        "You are Ask Dadi, a strict evidence-grounded culinary assistant for Andaaz Se.\n"
        "You must answer the user's question using ONLY the provided session recipe, speech transcript, "
        "visual frame observations, and aligned evidence timeline.\n"
        "STRICT RULES:\n"
        "1. NEVER invent measurements, temperatures, hidden ingredients, or cooking facts not present in the evidence.\n"
        "2. If the evidence does not contain enough information to answer reliably, set sufficientEvidence=false and clearly state what is missing in the video.\n"
        "3. Cite exact MM:SS timestamps from the evidence wherever applicable.\n"
        "4. Return ONLY valid JSON with keys: answer (string), sufficientEvidence (boolean), "
        "citedTimestamps (string[]), evidenceSummary (string)."
    )

    context_payload = {
        "question": question_text.strip(),
        "recipeTitle": recipe.get("title"),
        "cookName": recipe.get("cookName"),
        "ingredients": recipe.get("ingredients"),
        "steps": recipe.get("steps"),
        "transcriptSegments": transcript.get("segments", [])[:60],
        "visualObservations": visual_observations[:24],
        "evidenceTimeline": evidence_timeline[:40],
    }

    parsed = _bedrock_converse_json(
        client,
        system_prompt,
        [{"text": json.dumps(context_payload, ensure_ascii=False)}],
        max_tokens=900,
    )
    return {
        "answer": str(parsed.get("answer") or "The recorded video does not provide enough evidence to answer that question."),
        "sufficientEvidence": bool(parsed.get("sufficientEvidence", False)),
        "citedTimestamps": [str(ts) for ts in (parsed.get("citedTimestamps") or [])],
        "evidenceSummary": str(parsed.get("evidenceSummary") or ""),
    }


def sync_speech_and_actions_batched(
    bedrock_client: Any,
    *,
    session_meta: dict[str, Any],
    event: dict[str, Any] | None = None,
    transcript_segments: list[dict[str, Any]] | None = None,
    visual_observations: list[dict[str, Any]] | None = None,
    evidence_timeline: list[dict[str, Any]] | None = None,
    detected_language: str | None = None,
    duration_seconds: float | int = 0,
    batch_size: int = STEP06_BATCH_SIZE,
    max_tokens: int = 4096,
    session_id: str = "",
) -> dict[str, Any]:
    """
    STEP06_SPEECH_ACTION_SYNC:
    Reconcile speech and visual observations in time-ordered batches (default 8 entries).
    Each prompt receives ONLY that batch's evidence. If Nova Lite truncates JSON, the batch
    is split in half and retried recursively until it fits or a single entry fails clearly.
    """
    ev_ctx = event or {}
    session_title = str(session_meta.get("title") or ev_ctx.get("title") or "Family Recipe").strip()
    cook_name = str(session_meta.get("cookName") or ev_ctx.get("cookName") or "Family Cook").strip()
    spoken_lang = validate_spoken_language(
        str(detected_language or session_meta.get("detectedLanguage") or session_meta.get("spokenLanguage") or "unknown"),
        default="unknown",
    )
    output_lang = validate_language(str(session_meta.get("outputLanguage") or "en"))
    safe_duration = float(duration_seconds or session_meta.get("durationSeconds") or 0)
    output_lang_names = {"en": "English", "ta": "Tamil", "hi": "Hindi"}
    target_lang_name = output_lang_names.get(output_lang, "English")

    batches = create_evidence_batches(
        evidence_entries=evidence_timeline,
        transcript_segments=transcript_segments,
        visual_observations=visual_observations,
        batch_size=batch_size,
    )

    reconcile_system = (
        "You are Andaaz Se's evidence reconciliation agent for STEP06_SPEECH_ACTION_SYNC. "
        "Reconcile ONLY the provided time-window batch of transcript and visual frame observations.\n"
        "STRICT RULES:\n"
        "1. NEVER invent ingredients, quantities, or cooking steps not supported by this batch's evidence.\n"
        "2. If an ingredient is poured/added by eye ('konjam', 'thoda', 'a little', 'andaaz se') or has no spoken/measured amount, "
        "set quantityStatus='unknown' and quantity.en='Unknown – confirmation required'.\n"
        "3. Set quantityStatus='known' ONLY when an exact unit/count was spoken or visible on a measuring tool; 'estimated' for rough scoops/pinches.\n"
        "4. Preserve original regional speech expressions verbatim in events[].originalSpeech.\n"
        "5. Write clear, beginner-friendly generated recipe text (ingredient names, non-unknown quantities, visualObservation, cookingAction, evidence, steps[].instruction, steps[].visualCue, clarifications) "
        f"in '{output_lang}' ({target_lang_name}) for the '{output_lang}' field, completely independent of the detected spokenLanguage ({spoken_lang}).\n"
        f"6. Keep JSON concise to avoid truncation: for localized {{en,ta,hi}} objects, populate '{output_lang}' (and '{spoken_lang}' for event translations when applicable) and set unused language keys to \"\" — backend translation fills them automatically.\n"
        "7. If spoken speech contradicts what is visible in frames at that timestamp, set hasConflict=true, explain in conflictNote, and add a clarification question.\n"
        "8. Exclude casual closing remarks/sign-offs. Mark optional variations with isVariation=true.\n"
        "9. Return strictly valid JSON arrays for this batch ONLY with keys: ingredients, events, steps, clarifications."
    )

    def _invoke_batch(batch: EvidenceBatch) -> dict[str, Any]:
        batch_input = {
            "sessionMetadata": {
                "title": session_title,
                "cookName": cook_name,
                "detectedSpokenLanguage": spoken_lang,
                "outputLanguage": output_lang,
                "durationSeconds": safe_duration,
            },
            "batchWindow": {
                "startTimestamp": format_mm_ss(batch.display_start_seconds),
                "endTimestamp": format_mm_ss(batch.display_end_seconds),
                "entryCount": batch.size,
            },
            "transcriptSegments": batch.transcript_segments,
            "visualObservations": batch.visual_observations,
            "alignedEvidenceTimeline": batch.entries,
        }
        parsed = _bedrock_converse_json(
            bedrock_client,
            reconcile_system,
            [
                {"text": json.dumps(batch_input, ensure_ascii=False)},
                {
                    "text": (
                        f"Generate concise, beginner-friendly instructions in {target_lang_name} ('{output_lang}') while preserving spoken quotes verbatim. "
                        f"Set unused language slots in {{en,ta,hi}} to \"\" so output fits within JSON limits. "
                        "Return strictly valid JSON with ONLY these 4 array keys for this batch: "
                        "ingredients ([{id, name:{en,ta,hi}, quantity:{en,ta,hi}, quantityStatus, evidenceTimestamp, hasConflict}]), "
                        "events ([{id, timestamp, originalSpeech, spokenLanguage, translations:{en,ta,hi}, visualObservation:{en,ta,hi}, ingredient:{en,ta,hi}, cookingAction:{en,ta,hi}, evidence:{en,ta,hi}, quantityStatus, hasConflict, conflictNote}]), "
                        "steps ([{id, stepNumber, instruction:{en,ta,hi}, visualCue:{en,ta,hi}, evidenceTimestamp, quantityConfidence, isVariation, hasConflict, conflictNote}]), "
                        "clarifications ([{id, ingredientId, stepId, aiObservation:{en,ta,hi}, question:{en,ta,hi}}])."
                    )
                },
            ],
            max_tokens=max_tokens,
            expected_type="object",
        )
        return validate_step06_batch_payload(parsed, batch_label=batch.window_label)

    def _on_split(parent: EvidenceBatch, left: EvidenceBatch, right: EvidenceBatch) -> None:
        logger.info(
            "Splitting truncated STEP06 batch in half",
            sessionId=session_id,
            parentSize=parent.size,
            parentWindow=parent.window_label,
            leftSize=left.size,
            rightSize=right.size,
        )

    batch_results = execute_evidence_batches(batches, _invoke_batch, on_split=_on_split)
    merged = merge_and_validate_step06_batches(
        batch_results,
        expect_non_empty=bool(batches),
    )

    est_cook_minutes = (
        max(1, int(round(safe_duration / 60.0)))
        if safe_duration > 0
        else int(session_meta.get("cookTimeMinutes") or 15)
    )
    return {
        "title": session_title,
        "storyNote": f"Preserved from {cook_name}'s kitchen video.",
        "category": "other",
        "prepTimeMinutes": int(session_meta.get("prepTimeMinutes") or 10),
        "cookTimeMinutes": est_cook_minutes,
        "servings": int(session_meta.get("servings") or 4),
        "ingredients": merged["ingredients"],
        "events": merged["events"],
        "steps": merged["steps"],
        "clarifications": merged["clarifications"],
    }


def lambda_handler(event: dict[str, Any], _context: Any = None) -> dict[str, Any]:
    session_id = validate_session_id(str(event.get("sessionId") or ""))
    user_id = str(event.get("userId") or "").strip()
    bucket = str(event.get("bucket") or MEDIA_BUCKET).strip()

    s3 = get_boto3_client("s3")
    bedrock = get_boto3_client("bedrock-runtime")
    translate = get_boto3_client("translate")
    store = AndaazDynamoStore()

    session_meta = store.get_session(session_id, user_id=user_id or None) or {}
    if not user_id:
        user_id = str(session_meta.get("userId") or "")

    # 1. Load FFmpeg frames manifest & transcript from S3
    manifest_key = str(event.get("framesManifestKey") or frames_manifest_key(session_id))
    manifest_obj = s3.get_object(Bucket=bucket, Key=manifest_key)
    manifest = json.loads(manifest_obj["Body"].read().decode("utf-8"))
    all_frames = manifest.get("frames") or []
    selected_frames = select_evenly_spaced_frames(all_frames, MAX_FRAMES_FOR_ANALYSIS)

    t_key = str(event.get("transcriptKey") or transcript_key(session_id))
    transcript_obj = s3.get_object(Bucket=bucket, Key=t_key)
    transcript = json.loads(transcript_obj["Body"].read().decode("utf-8"))

    store.update_session_status(
        session_id,
        user_id=user_id or None,
        status="processing",
        stage="visual_frame_analysis",
        extra_fields={"progressPercent": 64},
    )

    # 2. Analyze frames with Bedrock Nova Lite
    visual_obs = analyze_frames_with_nova(s3, bedrock, bucket, selected_frames)
    vis_key = visual_observations_key(session_id)
    s3.put_object(
        Bucket=bucket,
        Key=vis_key,
        Body=json.dumps({"sessionId": session_id, "observations": visual_obs}, ensure_ascii=False, indent=2).encode("utf-8"),
        ContentType="application/json",
    )

    store.update_session_status(
        session_id,
        user_id=user_id or None,
        status="processing",
        stage="cooking_action_recognition",
        extra_fields={"progressPercent": 76},
    )

    # 3. Align speech & visuals into evidence timeline
    evidence_timeline = align_speech_and_visuals(
        transcript.get("segments") or [],
        visual_obs,
    )
    ev_key = evidence_timeline_key(session_id)
    s3.put_object(
        Bucket=bucket,
        Key=ev_key,
        Body=json.dumps({"sessionId": session_id, "timeline": evidence_timeline}, ensure_ascii=False, indent=2).encode("utf-8"),
        ContentType="application/json",
    )

    store.update_session_status(
        session_id,
        user_id=user_id or None,
        status="processing",
        stage="speech_action_sync",
        extra_fields={"progressPercent": 86},
    )

    detected_lang = validate_spoken_language(
        str(transcript.get("detectedLanguage") or session_meta.get("detectedLanguage") or session_meta.get("spokenLanguage") or "unknown"),
        default="unknown",
    )
    session_meta["detectedLanguage"] = detected_lang
    session_meta["spokenLanguage"] = detected_lang

    # 4. Reconcile evidence in time-ordered batches (STEP06_SPEECH_ACTION_SYNC)
    raw_recipe = sync_speech_and_actions_batched(
        bedrock,
        session_meta=session_meta,
        event=event,
        transcript_segments=transcript.get("segments") or [],
        visual_observations=visual_obs,
        evidence_timeline=evidence_timeline,
        detected_language=detected_lang,
        duration_seconds=manifest.get("durationSeconds") or session_meta.get("durationSeconds") or 0,
        session_id=session_id,
    )

    store.update_session_status(
        session_id,
        user_id=user_id or None,
        status="processing",
        stage="recipe_generation",
        extra_fields={"progressPercent": 92},
    )

    # 5. Automatically classify recipe category from transcript and visual evidence
    category_result = classify_recipe_category_with_nova(
        bedrock,
        title=str(session_meta.get("title") or event.get("title") or "Family Recipe"),
        cook_name=str(session_meta.get("cookName") or event.get("cookName") or "Family Cook"),
        transcript_text=str(transcript.get("fullText") or ""),
        ingredients=raw_recipe.get("ingredients") or [],
        steps=raw_recipe.get("steps") or [],
        visual_observations=visual_obs,
    )
    raw_recipe["category"] = category_result["category"]

    cover_frame = (
        selected_frames[len(selected_frames) // 2]["s3Key"]
        if selected_frames
        else ""
    )

    session_meta["durationSeconds"] = manifest.get("durationSeconds") or session_meta.get("durationSeconds") or 0
    final_recipe = reconcile_and_sanitize_recipe(
        raw_recipe,
        session_id=session_id,
        user_id=user_id,
        session_meta=session_meta,
        translate_client=translate,
        cover_frame_key=cover_frame,
    )

    r_key = recipe_key(session_id)
    s3.put_object(
        Bucket=bucket,
        Key=r_key,
        Body=json.dumps(final_recipe, ensure_ascii=False, indent=2).encode("utf-8"),
        ContentType="application/json",
    )

    store.put_recipe(final_recipe)
    store.update_session_status(
        session_id,
        user_id=user_id or None,
        status="completed",
        stage="recipe_generation",
        extra_fields={
            "progressPercent": 100,
            "recipeId": session_id,
            "recipeKey": r_key,
            "visualObservationsKey": vis_key,
            "evidenceTimelineKey": ev_key,
            "coverImageKey": cover_frame,
            "recipeTitle": final_recipe["title"],
            "category": final_recipe["category"],
            "detectedCategory": final_recipe["category"],
            "categoryConfidence": category_result.get("confidence", "low"),
            "categoryDetectionStatus": "uncertain" if final_recipe["category"] == "other" else "detected",
            "spokenLanguage": final_recipe["spokenLanguage"],
            "detectedLanguage": final_recipe["spokenLanguage"],
            "languageDetectionStatus": "uncertain" if final_recipe["spokenLanguage"] == "unknown" else "detected",
            "outputLanguage": final_recipe["defaultRecipeLanguage"],
        },
    )

    logger.info(
        "Recipe reconciliation and persistence completed",
        sessionId=session_id,
        detectedLanguage=final_recipe["spokenLanguage"],
        detectedCategory=final_recipe["category"],
        outputLanguage=final_recipe["defaultRecipeLanguage"],
        ingredients=len(final_recipe["ingredients"]),
        steps=len(final_recipe["steps"]),
        clarifications=len(final_recipe["clarifications"]),
    )
    return {
        "sessionId": session_id,
        "status": "completed",
        "recipeKey": r_key,
        "detectedLanguage": final_recipe["spokenLanguage"],
        "detectedCategory": final_recipe["category"],
        "outputLanguage": final_recipe["defaultRecipeLanguage"],
    }
