"""Lambda task & helper: AndaazSeTranslateTranscript — AWS Translate across en, ta, hi."""

from __future__ import annotations

import os
import sys
from typing import Any

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "../..")))

from shared.aws_clients import StructuredLogger, get_boto3_client

logger = StructuredLogger("andaaz.translate")

AWS_TRANSLATE_LANG_CODES = {
    "en": "en",
    "ta": "ta",
    "hi": "hi",
}


def translate_text_safe(
    translate_client: Any,
    text: str,
    source_lang: str,
    target_lang: str,
) -> str:
    cleaned = (text or "").strip()
    if not cleaned:
        return ""
    if source_lang == target_lang:
        return cleaned
    src = AWS_TRANSLATE_LANG_CODES.get(source_lang, "auto")
    tgt = AWS_TRANSLATE_LANG_CODES.get(target_lang, "en")
    try:
        resp = translate_client.translate_text(
            Text=cleaned[:4800],
            SourceLanguageCode=src,
            TargetLanguageCode=tgt,
        )
        return str(resp.get("TranslatedText") or cleaned)
    except Exception as exc:
        logger.warning(
            "AWS Translate fallback to source text",
            sourceLang=source_lang,
            targetLang=target_lang,
            error=str(exc),
        )
        return cleaned


def ensure_localized_text(
    translate_client: Any,
    loc: dict[str, Any] | str | None,
    primary_lang: str = "en",
    target_langs: tuple[str, ...] = ("en", "ta", "hi"),
) -> dict[str, str]:
    """Populate missing language entries on a LocalizedText dict using Amazon Translate."""
    safe_primary = primary_lang if primary_lang in ("en", "ta", "hi") else "en"
    if isinstance(loc, str):
        base_map = {safe_primary: loc}
    elif isinstance(loc, dict):
        base_map = {k: str(v or "").strip() for k, v in loc.items()}
    else:
        base_map = {}

    source_lang = safe_primary if base_map.get(safe_primary) else next(
        (lang for lang in ("en", "ta", "hi") if base_map.get(lang)),
        "en",
    )
    source_text = base_map.get(source_lang, "")

    result: dict[str, str] = {
        "en": base_map.get("en", ""),
        "ta": base_map.get("ta", ""),
        "hi": base_map.get("hi", ""),
    }

    if not source_text:
        return result

    for lang in target_langs:
        if not result[lang]:
            result[lang] = translate_text_safe(translate_client, source_text, source_lang, lang)
    return result


def translate_recipe_record(
    recipe: dict[str, Any],
    target_language: str,
    translate_client: Any | None = None,
) -> dict[str, Any]:
    """Translate all recipe text fields into target_language via Amazon Translate."""
    client = translate_client or get_boto3_client("translate")
    updated = dict(recipe)
    primary = str(recipe.get("defaultRecipeLanguage") or recipe.get("spokenLanguage") or "en")
    if primary not in ("en", "ta", "hi"):
        primary = "en"
    targets = (target_language,) if target_language in ("en", "ta", "hi") else ("en", "ta", "hi")

    updated["title"] = ensure_localized_text(client, recipe.get("title"), primary, targets)
    updated["storyNote"] = ensure_localized_text(client, recipe.get("storyNote"), primary, targets)

    ingredients = []
    for ing in recipe.get("ingredients") or []:
        next_ing = dict(ing)
        next_ing["name"] = ensure_localized_text(client, ing.get("name"), primary, targets)
        next_ing["quantity"] = ensure_localized_text(client, ing.get("quantity"), primary, targets)
        if ing.get("originalAiQuantity"):
            next_ing["originalAiQuantity"] = ensure_localized_text(
                client, ing.get("originalAiQuantity"), primary, targets
            )
        ingredients.append(next_ing)
    updated["ingredients"] = ingredients

    events = []
    for ev in recipe.get("events") or []:
        next_ev = dict(ev)
        next_ev["translations"] = ensure_localized_text(
            client, ev.get("translations") or ev.get("originalSpeech"), ev.get("spokenLanguage", primary), ("en", "ta", "hi")
        )
        next_ev["visualObservation"] = ensure_localized_text(
            client, ev.get("visualObservation"), primary, targets
        )
        next_ev["ingredient"] = ensure_localized_text(client, ev.get("ingredient"), primary, targets)
        next_ev["cookingAction"] = ensure_localized_text(
            client, ev.get("cookingAction"), primary, targets
        )
        next_ev["evidence"] = ensure_localized_text(client, ev.get("evidence"), primary, targets)
        if ev.get("conflictNote"):
            next_ev["conflictNote"] = ensure_localized_text(
                client, ev.get("conflictNote"), primary, targets
            )
        events.append(next_ev)
    updated["events"] = events

    steps = []
    for step in recipe.get("steps") or []:
        next_step = dict(step)
        next_step["instruction"] = ensure_localized_text(
            client, step.get("instruction"), primary, targets
        )
        next_step["visualCue"] = ensure_localized_text(
            client, step.get("visualCue"), primary, targets
        )
        if step.get("conflictNote"):
            next_step["conflictNote"] = ensure_localized_text(
                client, step.get("conflictNote"), primary, targets
            )
        steps.append(next_step)
    updated["steps"] = steps

    clarifications = []
    for item in recipe.get("clarifications") or []:
        next_item = dict(item)
        next_item["aiObservation"] = ensure_localized_text(
            client, item.get("aiObservation"), primary, targets
        )
        next_item["question"] = ensure_localized_text(
            client, item.get("question"), primary, targets
        )
        clarifications.append(next_item)
    updated["clarifications"] = clarifications

    return updated


def lambda_handler(event: dict[str, Any], _context: Any = None) -> dict[str, Any]:
    """Direct Lambda entry point compatible with AndaazSeTranslateTranscript."""
    client = get_boto3_client("translate")
    if "recipe" in event and isinstance(event["recipe"], dict):
        target = str(event.get("targetLanguage") or "en")
        return {
            "targetLanguage": target,
            "recipe": translate_recipe_record(event["recipe"], target, client),
        }

    text = str(event.get("text") or "")
    source_lang = str(event.get("sourceLanguage") or "en")
    target_lang = str(event.get("targetLanguage") or "en")
    return {
        "sourceLanguage": source_lang,
        "targetLanguage": target_lang,
        "translatedText": translate_text_safe(client, text, source_lang, target_lang),
    }
