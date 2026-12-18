"""Lambda handler: AndaazSeSessionApi — REST API for sessions, presigned S3 uploads, recipes, translate, and Ask Dadi."""

from __future__ import annotations

import json
import os
import sys
import uuid
from typing import Any

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "../..")))

from lambdas.pipeline_tasks.analyze_frames_and_reconcile import answer_recipe_question
from lambdas.pipeline_tasks.translate_recipe_task import translate_recipe_record
from shared.auth_utils import (
    ForbiddenError,
    UnauthorizedError,
    enforce_ownership,
    extract_auth_context,
    http_response,
)
from shared.aws_clients import StructuredLogger, get_boto3_client
from shared.ddb_store import AndaazDynamoStore, utc_now_iso
from shared.s3_keys import (
    all_session_prefixes,
    evidence_timeline_key,
    recipe_key,
    recipe_translation_key,
    recording_key,
    transcript_key,
    visual_observations_key,
)
from shared.validation import (
    MAX_VIDEO_BYTES,
    ValidationError,
    validate_language,
    validate_session_id,
    validate_video_upload_request,
)

logger = StructuredLogger("andaaz.session_api")

MEDIA_BUCKET = os.environ.get("MEDIA_BUCKET", "andaaz-se-media-unique-id")
STATE_MACHINE_ARN = os.environ.get("STATE_MACHINE_ARN", "")
PRESIGN_PUT_EXPIRES = int(os.environ.get("PRESIGN_PUT_EXPIRES", "900"))
PRESIGN_GET_EXPIRES = int(os.environ.get("PRESIGN_GET_EXPIRES", "3600"))

STAGE_PROGRESS_MAP = {
    "video_uploaded": 15,
    "audio_transcription": 42,
    "visual_frame_analysis": 64,
    "ingredient_identification": 72,
    "cooking_action_recognition": 78,
    "speech_action_sync": 86,
    "recipe_generation": 95,
}


def _parse_json_body(event: dict[str, Any]) -> dict[str, Any]:
    raw = event.get("body")
    if not raw:
        return {}
    if event.get("isBase64Encoded"):
        import base64

        raw = base64.b64decode(raw).decode("utf-8")
    parsed = json.loads(raw) if isinstance(raw, str) else raw
    if not isinstance(parsed, dict):
        raise ValidationError("Request body must be a JSON object.")
    return parsed


def _sign_get_url(s3_client: Any, bucket: str, key: str | None) -> str:
    if not key:
        return ""
    try:
        return str(
            s3_client.generate_presigned_url(
                "get_object",
                Params={"Bucket": bucket, "Key": key},
                ExpiresIn=PRESIGN_GET_EXPIRES,
            )
        )
    except Exception:
        return ""


def _hydrate_recipe_media_urls(s3_client: Any, recipe: dict[str, Any]) -> dict[str, Any]:
    hydrated = dict(recipe)
    if hydrated.get("imageKey"):
        hydrated["imageUrl"] = _sign_get_url(s3_client, MEDIA_BUCKET, str(hydrated["imageKey"]))
    if hydrated.get("videoKey"):
        hydrated["videoUrl"] = _sign_get_url(s3_client, MEDIA_BUCKET, str(hydrated["videoKey"]))
    return hydrated


def _load_s3_json_or_default(s3_client: Any, key: str, default: Any) -> Any:
    try:
        obj = s3_client.get_object(Bucket=MEDIA_BUCKET, Key=key)
        return json.loads(obj["Body"].read().decode("utf-8"))
    except Exception:
        return default


def _handle_create_session(event: dict[str, Any], user_id: str, store: AndaazDynamoStore) -> dict[str, Any]:
    body = _parse_json_body(event)
    title = str(body.get("title") or "").strip()
    cook_name = str(body.get("cookName") or "").strip()
    if not title:
        raise ValidationError("Recipe title is required.")
    if not cook_name:
        raise ValidationError("Cook name is required.")

    output_lang = validate_language(body.get("outputLanguage"), default=None)
    file_name, content_type, file_size = validate_video_upload_request(
        str(body.get("fileName") or "original-video.mp4"),
        str(body.get("contentType") or "video/mp4"),
        body.get("fileSizeBytes"),
    )

    session_id = f"sess-{uuid.uuid4().hex[:16]}"
    v_key = recording_key(user_id, session_id, file_name, content_type)
    now = utc_now_iso()

    session_item = {
        "sessionId": session_id,
        "userId": user_id,
        "title": title,
        "cookName": cook_name,
        "category": None,
        "detectedCategory": None,
        "spokenLanguage": None,
        "detectedLanguage": None,
        "languageDetectionStatus": "pending",
        "categoryDetectionStatus": "pending",
        "outputLanguage": output_lang,
        "fileName": file_name,
        "contentType": content_type,
        "fileSizeBytes": file_size,
        "durationSeconds": int(body.get("durationSeconds") or 0),
        "videoKey": v_key,
        "status": "awaiting_upload",
        "stage": "video_uploaded",
        "progressPercent": 0,
        "createdAt": now,
        "updatedAt": now,
    }
    store.put_session(session_item)
    logger.info("Created recording session", sessionId=session_id, userId=user_id, outputLanguage=output_lang)
    return http_response(201, {"session": session_item})


def _handle_list_sessions(user_id: str, store: AndaazDynamoStore, s3_client: Any) -> dict[str, Any]:
    sessions = store.list_user_sessions(user_id)
    recipes = [_hydrate_recipe_media_urls(s3_client, r) for r in store.list_user_recipes(user_id)]
    return http_response(200, {"sessions": sessions, "recipes": recipes})


def _handle_get_session(session_id: str, user_id: str, store: AndaazDynamoStore, s3_client: Any) -> dict[str, Any]:
    session = enforce_ownership(store.get_session(session_id, user_id=user_id), user_id)
    hydrated_session = dict(session)
    if hydrated_session.get("videoKey"):
        hydrated_session["videoUrl"] = _sign_get_url(s3_client, MEDIA_BUCKET, str(hydrated_session["videoKey"]))
    if hydrated_session.get("coverImageKey"):
        hydrated_session["coverImageUrl"] = _sign_get_url(
            s3_client, MEDIA_BUCKET, str(hydrated_session["coverImageKey"])
        )
    recipe = store.get_recipe(session_id, user_id=user_id)
    if recipe:
        recipe = _hydrate_recipe_media_urls(s3_client, recipe)
    return http_response(200, {"session": hydrated_session, "recipe": recipe})


def _handle_get_upload_url(
    session_id: str,
    event: dict[str, Any],
    user_id: str,
    store: AndaazDynamoStore,
    s3_client: Any,
) -> dict[str, Any]:
    session = enforce_ownership(store.get_session(session_id, user_id=user_id), user_id)
    body = _parse_json_body(event)
    file_name, content_type, file_size = validate_video_upload_request(
        str(body.get("fileName") or session.get("fileName") or "original-video.mp4"),
        str(body.get("contentType") or session.get("contentType") or "video/mp4"),
        body.get("fileSizeBytes") or session.get("fileSizeBytes"),
    )
    key = recording_key(user_id, session_id, file_name, content_type)
    presigned_url = s3_client.generate_presigned_url(
        "put_object",
        Params={
            "Bucket": MEDIA_BUCKET,
            "Key": key,
            "ContentType": content_type,
        },
        ExpiresIn=PRESIGN_PUT_EXPIRES,
    )
    store.update_session_status(
        session_id,
        user_id=user_id,
        status="uploading",
        stage="video_uploaded",
        extra_fields={
            "videoKey": key,
            "fileName": file_name,
            "contentType": content_type,
            "fileSizeBytes": file_size,
        },
    )
    return http_response(
        200,
        {
            "sessionId": session_id,
            "uploadUrl": presigned_url,
            "s3Key": key,
            "contentType": content_type,
            "expiresInSeconds": PRESIGN_PUT_EXPIRES,
        },
    )


def _handle_complete_upload(
    session_id: str,
    event: dict[str, Any],
    user_id: str,
    store: AndaazDynamoStore,
    s3_client: Any,
    sfn_client: Any,
) -> dict[str, Any]:
    session = enforce_ownership(store.get_session(session_id, user_id=user_id), user_id)
    body = _parse_json_body(event)
    v_key = str(session.get("videoKey") or recording_key(user_id, session_id))

    # Idempotency: if already processing or completed, return existing execution cleanly
    current_status = str(session.get("status") or "")
    if current_status in ("processing", "completed") and session.get("executionArn"):
        return http_response(
            202,
            {
                "sessionId": session_id,
                "status": current_status,
                "stage": session.get("stage", "video_uploaded"),
                "executionArn": session.get("executionArn"),
            },
        )

    try:
        head = s3_client.head_object(Bucket=MEDIA_BUCKET, Key=v_key)
    except Exception:
        raise ValidationError("Uploaded video object was not found in S3. Please upload the video first.")

    actual_size = int(head.get("ContentLength") or 0)
    if actual_size <= 0 or actual_size > MAX_VIDEO_BYTES:
        raise ValidationError("Uploaded video size is invalid or exceeds limit.")

    if not STATE_MACHINE_ARN:
        raise RuntimeError("STATE_MACHINE_ARN environment variable is not configured.")

    sfn_input = {
        "sessionId": session_id,
        "userId": user_id,
        "bucket": MEDIA_BUCKET,
        "videoKey": v_key,
        "title": session.get("title"),
        "cookName": session.get("cookName"),
        "outputLanguage": session.get("outputLanguage", "en"),
        "durationSeconds": body.get("durationSeconds") or session.get("durationSeconds") or 0,
    }

    exec_name = f"andaaz-{session_id}"[:80]
    try:
        exec_resp = sfn_client.start_execution(
            stateMachineArn=STATE_MACHINE_ARN,
            name=exec_name,
            input=json.dumps(sfn_input),
        )
        execution_arn = str(exec_resp["executionArn"])
    except Exception as exc:
        if "ExecutionAlreadyExists" in type(exc).__name__ or "already exists" in str(exc).lower():
            execution_arn = str(session.get("executionArn") or "")
        else:
            raise

    store.update_session_status(
        session_id,
        user_id=user_id,
        status="processing",
        stage="video_uploaded",
        extra_fields={
            "executionArn": execution_arn,
            "videoSizeBytes": actual_size,
            "progressPercent": 15,
        },
    )

    logger.info("Upload verified and Step Functions started", sessionId=session_id)
    return http_response(
        202,
        {
            "sessionId": session_id,
            "status": "processing",
            "stage": "video_uploaded",
            "executionArn": execution_arn,
        },
    )


def _handle_get_status(
    session_id: str,
    user_id: str,
    store: AndaazDynamoStore,
    sfn_client: Any,
) -> dict[str, Any]:
    session = enforce_ownership(store.get_session(session_id, user_id=user_id), user_id)
    status = str(session.get("status") or "awaiting_upload")
    stage = str(session.get("stage") or "video_uploaded")
    progress = int(session.get("progressPercent") or STAGE_PROGRESS_MAP.get(stage, 10))
    error_message = session.get("errorMessage")

    execution_arn = str(session.get("executionArn") or "")
    if execution_arn and status == "processing":
        try:
            desc = sfn_client.describe_execution(executionArn=execution_arn)
            sfn_status = str(desc.get("status") or "")
            if sfn_status in ("FAILED", "TIMED_OUT", "ABORTED") and status != "failed":
                error_message = str(desc.get("cause") or desc.get("error") or "Step Functions execution failed.")[:400]
                status = "failed"
                store.update_session_status(
                    session_id,
                    user_id=user_id,
                    status="failed",
                    error_message=error_message,
                )
        except Exception:
            pass

    return http_response(
        200,
        {
            "sessionId": session_id,
            "status": status,
            "stage": stage,
            "progressPercent": 100 if status == "completed" else progress,
            "errorMessage": error_message,
            "updatedAt": session.get("updatedAt"),
        },
    )


def _handle_get_recipe(session_id: str, user_id: str, store: AndaazDynamoStore, s3_client: Any) -> dict[str, Any]:
    enforce_ownership(store.get_session(session_id, user_id=user_id), user_id)
    recipe = store.get_recipe(session_id, user_id=user_id)
    if not recipe:
        return http_response(404, {"error": "RECIPE_NOT_READY", "message": "Recipe has not finished generating yet."})
    return http_response(200, {"recipe": _hydrate_recipe_media_urls(s3_client, recipe)})


def _handle_translate_recipe(
    session_id: str,
    event: dict[str, Any],
    user_id: str,
    store: AndaazDynamoStore,
    s3_client: Any,
) -> dict[str, Any]:
    enforce_ownership(store.get_session(session_id, user_id=user_id), user_id)
    recipe = enforce_ownership(store.get_recipe(session_id, user_id=user_id), user_id)
    body = _parse_json_body(event)
    target_lang = validate_language(body.get("targetLanguage"), "en")

    translate_client = get_boto3_client("translate")
    translated = translate_recipe_record(recipe, target_lang, translate_client)
    translated["updatedAt"] = utc_now_iso()

    s3_client.put_object(
        Bucket=MEDIA_BUCKET,
        Key=recipe_translation_key(session_id, target_lang),
        Body=json.dumps(translated, ensure_ascii=False, indent=2).encode("utf-8"),
        ContentType="application/json",
    )
    store.put_recipe(translated)
    return http_response(200, {"recipe": _hydrate_recipe_media_urls(s3_client, translated), "targetLanguage": target_lang})


def _handle_questions(
    session_id: str,
    event: dict[str, Any],
    user_id: str,
    store: AndaazDynamoStore,
    s3_client: Any,
) -> dict[str, Any]:
    session = enforce_ownership(store.get_session(session_id, user_id=user_id), user_id)
    recipe = enforce_ownership(store.get_recipe(session_id, user_id=user_id), user_id)
    body = _parse_json_body(event)

    # Case 1: Human confirmation of an Ask Dadi clarification item
    clar_id = str(body.get("clarificationId") or "").strip()
    if clar_id:
        answer = str(body.get("answer") or "").strip()
        if not answer:
            raise ValidationError("Clarification answer cannot be empty.")

        updated_clarifications = []
        target_ing_id = ""
        target_step_id = ""
        for item in recipe.get("clarifications") or []:
            if item.get("id") == clar_id:
                target_ing_id = str(item.get("ingredientId") or "")
                target_step_id = str(item.get("stepId") or "")
                updated_clarifications.append(
                    {**item, "answer": answer, "answeredAt": utc_now_iso(), "status": "human_confirmed"}
                )
            else:
                updated_clarifications.append(item)

        updated_ingredients = []
        for ing in recipe.get("ingredients") or []:
            if target_ing_id and ing.get("id") == target_ing_id:
                updated_ingredients.append(
                    {
                        **ing,
                        "originalAiQuantity": ing.get("originalAiQuantity") or ing.get("quantity"),
                        "quantity": {"en": answer, "ta": answer, "hi": answer},
                        "quantityStatus": "human_confirmed",
                        "humanConfirmedBy": recipe.get("cookName") or session.get("cookName"),
                    }
                )
            else:
                updated_ingredients.append(ing)

        updated_steps = []
        for st in recipe.get("steps") or []:
            if target_step_id and st.get("id") == target_step_id:
                updated_steps.append(
                    {
                        **st,
                        "originalAiInstruction": st.get("originalAiInstruction") or st.get("instruction"),
                        "quantityConfidence": "human_confirmed",
                        "humanConfirmedNote": f"Human-confirmed: {answer}",
                    }
                )
            else:
                updated_steps.append(st)

        next_recipe = {
            **recipe,
            "clarifications": updated_clarifications,
            "ingredients": updated_ingredients,
            "steps": updated_steps,
            "updatedAt": utc_now_iso(),
        }
        store.put_recipe(next_recipe)
        s3_client.put_object(
            Bucket=MEDIA_BUCKET,
            Key=recipe_key(session_id),
            Body=json.dumps(next_recipe, ensure_ascii=False, indent=2).encode("utf-8"),
            ContentType="application/json",
        )
        return http_response(200, {"recipe": _hydrate_recipe_media_urls(s3_client, next_recipe)})

    # Case 2: Free-form Ask Dadi question grounded ONLY in current session evidence
    question_text = str(body.get("question") or "").strip()
    if not question_text:
        raise ValidationError("Question text is required.")

    transcript = _load_s3_json_or_default(s3_client, transcript_key(session_id), {"segments": []})
    vis_payload = _load_s3_json_or_default(s3_client, visual_observations_key(session_id), {"observations": []})
    ev_payload = _load_s3_json_or_default(s3_client, evidence_timeline_key(session_id), {"timeline": []})

    qa_result = answer_recipe_question(
        question_text,
        recipe=recipe,
        transcript=transcript,
        visual_observations=vis_payload.get("observations") or [],
        evidence_timeline=ev_payload.get("timeline") or [],
    )
    qa_entry = {
        "id": f"qa-{uuid.uuid4().hex[:10]}",
        "question": question_text,
        "answer": qa_result["answer"],
        "sufficientEvidence": qa_result["sufficientEvidence"],
        "citedTimestamps": qa_result["citedTimestamps"],
        "evidenceSummary": qa_result["evidenceSummary"],
        "askedAt": utc_now_iso(),
    }

    history = list(recipe.get("qaHistory") or [])
    history.insert(0, qa_entry)
    next_recipe = {**recipe, "qaHistory": history[:30], "updatedAt": utc_now_iso()}
    store.put_recipe(next_recipe)
    s3_client.put_object(
        Bucket=MEDIA_BUCKET,
        Key=recipe_key(session_id),
        Body=json.dumps(next_recipe, ensure_ascii=False, indent=2).encode("utf-8"),
        ContentType="application/json",
    )
    return http_response(200, {"qa": qa_entry, "recipe": _hydrate_recipe_media_urls(s3_client, next_recipe)})


def _handle_patch_recipe(
    session_id: str,
    event: dict[str, Any],
    user_id: str,
    store: AndaazDynamoStore,
    s3_client: Any,
) -> dict[str, Any]:
    enforce_ownership(store.get_session(session_id, user_id=user_id), user_id)
    existing = enforce_ownership(store.get_recipe(session_id, user_id=user_id), user_id)
    body = _parse_json_body(event)

    patch_payload = body.get("recipe") if isinstance(body.get("recipe"), dict) else body
    allowed_fields = {
        "title",
        "cookName",
        "storyNote",
        "category",
        "defaultRecipeLanguage",
        "prepTimeMinutes",
        "cookTimeMinutes",
        "servings",
        "isFavorite",
        "ingredients",
        "events",
        "steps",
        "clarifications",
    }

    updated = dict(existing)
    for key in allowed_fields:
        if key in patch_payload:
            updated[key] = patch_payload[key]

    updated["userId"] = user_id
    updated["ownerId"] = user_id
    updated["sessionId"] = session_id
    updated["id"] = session_id
    updated["recipeId"] = session_id
    updated["updatedAt"] = utc_now_iso()

    store.put_recipe(updated)
    s3_client.put_object(
        Bucket=MEDIA_BUCKET,
        Key=recipe_key(session_id),
        Body=json.dumps(updated, ensure_ascii=False, indent=2).encode("utf-8"),
        ContentType="application/json",
    )
    return http_response(200, {"recipe": _hydrate_recipe_media_urls(s3_client, updated)})


def _handle_delete_session(session_id: str, user_id: str, store: AndaazDynamoStore, s3_client: Any) -> dict[str, Any]:
    enforce_ownership(store.get_session(session_id, user_id=user_id), user_id)

    deleted_objects = 0
    for prefix in all_session_prefixes(user_id, session_id):
        paginator = s3_client.get_paginator("list_objects_v2")
        for page in paginator.paginate(Bucket=MEDIA_BUCKET, Prefix=prefix):
            objs = [{"Key": obj["Key"]} for obj in page.get("Contents") or []]
            if objs:
                s3_client.delete_objects(Bucket=MEDIA_BUCKET, Delete={"Objects": objs})
                deleted_objects += len(objs)

    store.delete_recipe(session_id, user_id)
    store.delete_session(session_id, user_id)
    logger.info("Deleted session and isolated S3 artifacts", sessionId=session_id, deletedObjects=deleted_objects)
    return http_response(200, {"deleted": True, "sessionId": session_id, "deletedObjects": deleted_objects})


def lambda_handler(event: dict[str, Any], _context: Any = None) -> dict[str, Any]:
    http_meta = event.get("requestContext", {}).get("http", {})
    method = str(http_meta.get("method") or event.get("httpMethod") or "GET").upper()
    raw_path = str(http_meta.get("path") or event.get("rawPath") or event.get("path") or "/")
    path_params = event.get("pathParameters") or {}

    if method == "OPTIONS":
        return http_response(204, {})

    try:
        auth = extract_auth_context(event)
        store = AndaazDynamoStore()
        s3_client = get_boto3_client("s3")
        sfn_client = get_boto3_client("stepfunctions")

        normalized_path = "/" + raw_path.strip("/")
        segments = [seg for seg in normalized_path.split("/") if seg]

        # Support optional stage prefix like /prod/sessions
        if len(segments) >= 1 and segments[0] != "sessions":
            if "sessions" in segments:
                segments = segments[segments.index("sessions") :]

        if segments == ["sessions"] and method == "POST":
            return _handle_create_session(event, auth.user_id, store)

        if segments == ["sessions"] and method == "GET":
            return _handle_list_sessions(auth.user_id, store, s3_client)

        if len(segments) >= 2 and segments[0] == "sessions":
            session_id = validate_session_id(str(path_params.get("id") or segments[1]))

            if len(segments) == 2 and method == "GET":
                return _handle_get_session(session_id, auth.user_id, store, s3_client)

            if len(segments) == 2 and method == "DELETE":
                return _handle_delete_session(session_id, auth.user_id, store, s3_client)

            action = segments[2] if len(segments) == 3 else ""
            if action == "upload-url" and method == "POST":
                return _handle_get_upload_url(session_id, event, auth.user_id, store, s3_client)
            if action == "complete-upload" and method == "POST":
                return _handle_complete_upload(session_id, event, auth.user_id, store, s3_client, sfn_client)
            if action == "status" and method == "GET":
                return _handle_get_status(session_id, auth.user_id, store, sfn_client)
            if action == "recipe" and method == "GET":
                return _handle_get_recipe(session_id, auth.user_id, store, s3_client)
            if action == "recipe" and method == "PATCH":
                return _handle_patch_recipe(session_id, event, auth.user_id, store, s3_client)
            if action == "translate" and method == "POST":
                return _handle_translate_recipe(session_id, event, auth.user_id, store, s3_client)
            if action == "questions" and method == "POST":
                return _handle_questions(session_id, event, auth.user_id, store, s3_client)

        return http_response(404, {"error": "NOT_FOUND", "message": f"Route not found: {method} {raw_path}"})

    except UnauthorizedError as exc:
        return http_response(401, {"error": "UNAUTHORIZED", "message": str(exc)})
    except ForbiddenError as exc:
        return http_response(403, {"error": "FORBIDDEN", "message": str(exc)})
    except FileNotFoundError as exc:
        return http_response(404, {"error": "NOT_FOUND", "message": str(exc)})
    except ValidationError as exc:
        return http_response(400, {"error": "VALIDATION_ERROR", "message": str(exc)})
    except Exception as exc:
        logger.error("Unhandled API error", path=raw_path, method=method, error=str(exc))
        return http_response(500, {"error": "INTERNAL_ERROR", "message": "Internal server error processing request."})
