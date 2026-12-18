"""Time-ordered evidence batching, truncation retry splitting, and JSON array merging helpers."""

from __future__ import annotations

import copy
from dataclasses import dataclass
from typing import Any, Callable

from shared.validation import format_mm_ss, parse_mm_ss_to_seconds

DEFAULT_STEP06_BATCH_SIZE = 8


class TruncatedResponseError(RuntimeError):
    """Raised when an LLM response is truncated (e.g. max_tokens or incomplete JSON)."""


class BatchValidationError(ValueError):
    """Raised when a batch response or merged batch output fails schema validation."""


def entry_time_seconds(item: dict[str, Any]) -> float:
    """Extract chronological timestamp in seconds from an evidence, transcript, or frame item."""
    if not isinstance(item, dict):
        return 0.0
    for key in ("seconds", "startTime", "start_time", "endTime", "end_time"):
        val = item.get(key)
        if val is not None and val != "":
            try:
                return float(val)
            except (TypeError, ValueError):
                pass
    for key in ("timestamp", "evidenceTimestamp", "time"):
        val = item.get(key)
        if val:
            return parse_mm_ss_to_seconds(str(val))
    return 0.0


def sort_entries_chronologically(items: list[dict[str, Any]] | None) -> list[dict[str, Any]]:
    """Return a chronologically ordered copy of items, preserving order on timestamp ties."""
    if not items:
        return []
    return sorted(list(items), key=entry_time_seconds)


def _midpoint_boundary(left_end: float, right_start: float) -> float:
    if right_start > left_end:
        return (left_end + right_start) / 2.0
    return right_start


def _window_bounds_for_slices(slices: list[list[dict[str, Any]]]) -> list[tuple[float, float, bool, bool]]:
    """
    Compute contiguous (win_start, win_end, start_inclusive, end_inclusive) for consecutive
    chronologically ordered slices so separate speech/frame lists partition without gaps.
    """
    if not slices:
        return []

    first_times = [entry_time_seconds(s[0]) if s else 0.0 for s in slices]
    last_times = [entry_time_seconds(s[-1]) if s else 0.0 for s in slices]

    bounds: list[tuple[float, float, bool, bool]] = []
    n = len(slices)
    for idx in range(n):
        if idx == 0:
            win_start = float("-inf")
            start_inc = True
        else:
            prev_last = last_times[idx - 1]
            curr_first = first_times[idx]
            win_start = _midpoint_boundary(prev_last, curr_first)
            start_inc = True

        if idx == n - 1:
            win_end = float("inf")
            end_inc = True
        else:
            curr_last = last_times[idx]
            next_first = first_times[idx + 1]
            win_end = _midpoint_boundary(curr_last, next_first)
            # Strict upper bound when midpoint separates distinct timestamps;
            # inclusive when adjacent batches tie on the exact same second.
            end_inc = next_first <= curr_last

        bounds.append((win_start, win_end, start_inc, end_inc))
    return bounds


def _in_window(
    sec: float,
    win_start: float,
    win_end: float,
    start_inclusive: bool,
    end_inclusive: bool,
) -> bool:
    after_start = sec >= win_start if start_inclusive else sec > win_start
    before_end = sec <= win_end if end_inclusive else sec < win_end
    return after_start and before_end


def _filter_by_window(
    items: list[dict[str, Any]],
    win_start: float,
    win_end: float,
    start_inclusive: bool,
    end_inclusive: bool,
) -> list[dict[str, Any]]:
    return [
        item
        for item in items
        if _in_window(entry_time_seconds(item), win_start, win_end, start_inclusive, end_inclusive)
    ]


@dataclass(frozen=True)
class EvidenceBatch:
    """A single time-ordered batch of cooking evidence bounded to a shared time window."""

    entries: list[dict[str, Any]]
    transcript_segments: list[dict[str, Any]]
    visual_observations: list[dict[str, Any]]
    window_start: float
    window_end: float
    start_inclusive: bool = True
    end_inclusive: bool = True

    @property
    def size(self) -> int:
        if self.entries:
            return len(self.entries)
        return len(self.transcript_segments) + len(self.visual_observations)

    @property
    def can_split(self) -> bool:
        return self.size > 1

    @property
    def display_start_seconds(self) -> float:
        times = (
            [entry_time_seconds(e) for e in self.entries]
            + [entry_time_seconds(s) for s in self.transcript_segments]
            + [entry_time_seconds(v) for v in self.visual_observations]
        )
        return min(times) if times else 0.0

    @property
    def display_end_seconds(self) -> float:
        times = (
            [entry_time_seconds(e) for e in self.entries]
            + [entry_time_seconds(s) for s in self.transcript_segments]
            + [entry_time_seconds(v) for v in self.visual_observations]
        )
        return max(times) if times else 0.0

    @property
    def window_label(self) -> str:
        return f"{format_mm_ss(self.display_start_seconds)}-{format_mm_ss(self.display_end_seconds)}"

    def split_in_half(self) -> tuple["EvidenceBatch", "EvidenceBatch"]:
        """Split this batch into two smaller time-ordered batches covering disjoint/adjacent sub-windows."""
        if not self.can_split:
            raise TruncatedResponseError(
                f"Cannot split single-entry evidence batch ({self.window_label}) any further."
            )

        if len(self.entries) > 1:
            mid = len(self.entries) // 2
            left_entries = self.entries[:mid]
            right_entries = self.entries[mid:]

            left_last = entry_time_seconds(left_entries[-1])
            right_first = entry_time_seconds(right_entries[0])
            boundary = _midpoint_boundary(left_last, right_first)
            ties = right_first <= left_last

            left_segs = _filter_by_window(
                self.transcript_segments,
                self.window_start,
                boundary,
                self.start_inclusive,
                ties,
            )
            right_segs = _filter_by_window(
                self.transcript_segments,
                boundary,
                self.window_end,
                True,
                self.end_inclusive,
            )
            left_obs = _filter_by_window(
                self.visual_observations,
                self.window_start,
                boundary,
                self.start_inclusive,
                ties,
            )
            right_obs = _filter_by_window(
                self.visual_observations,
                boundary,
                self.window_end,
                True,
                self.end_inclusive,
            )

            return (
                EvidenceBatch(
                    entries=left_entries,
                    transcript_segments=left_segs,
                    visual_observations=left_obs,
                    window_start=self.window_start,
                    window_end=boundary,
                    start_inclusive=self.start_inclusive,
                    end_inclusive=ties,
                ),
                EvidenceBatch(
                    entries=right_entries,
                    transcript_segments=right_segs,
                    visual_observations=right_obs,
                    window_start=boundary,
                    window_end=self.window_end,
                    start_inclusive=True,
                    end_inclusive=self.end_inclusive,
                ),
            )

        # Fallback when batch was constructed purely from separate speech + frame lists (entries == [])
        tagged: list[tuple[float, str, dict[str, Any]]] = []
        for seg in self.transcript_segments:
            tagged.append((entry_time_seconds(seg), "speech", seg))
        for obs in self.visual_observations:
            tagged.append((entry_time_seconds(obs), "frame", obs))
        tagged.sort(key=lambda item: item[0])

        mid = len(tagged) // 2
        left_tagged = tagged[:mid]
        right_tagged = tagged[mid:]
        left_last = left_tagged[-1][0]
        right_first = right_tagged[0][0]
        boundary = _midpoint_boundary(left_last, right_first)
        ties = right_first <= left_last

        return (
            EvidenceBatch(
                entries=[],
                transcript_segments=[item for _, kind, item in left_tagged if kind == "speech"],
                visual_observations=[item for _, kind, item in left_tagged if kind == "frame"],
                window_start=self.window_start,
                window_end=boundary,
                start_inclusive=self.start_inclusive,
                end_inclusive=ties,
            ),
            EvidenceBatch(
                entries=[],
                transcript_segments=[item for _, kind, item in right_tagged if kind == "speech"],
                visual_observations=[item for _, kind, item in right_tagged if kind == "frame"],
                window_start=boundary,
                window_end=self.window_end,
                start_inclusive=True,
                end_inclusive=self.end_inclusive,
            ),
        )


def create_evidence_batches(
    *,
    evidence_entries: list[dict[str, Any]] | None = None,
    transcript_segments: list[dict[str, Any]] | None = None,
    visual_observations: list[dict[str, Any]] | None = None,
    batch_size: int = DEFAULT_STEP06_BATCH_SIZE,
) -> list[EvidenceBatch]:
    """
    Create time-ordered batches of up to `batch_size` (default 8) entries.
    If separate speech (`transcript_segments`) and visual (`visual_observations`) lists
    are provided, both are sorted chronologically and sliced by the exact same time window.
    """
    safe_batch_size = max(1, int(batch_size or DEFAULT_STEP06_BATCH_SIZE))
    sorted_entries = sort_entries_chronologically(evidence_entries)
    sorted_segments = sort_entries_chronologically(transcript_segments)
    sorted_observations = sort_entries_chronologically(visual_observations)

    if sorted_entries:
        entry_chunks = [
            sorted_entries[i : i + safe_batch_size]
            for i in range(0, len(sorted_entries), safe_batch_size)
        ]
        windows = _window_bounds_for_slices(entry_chunks)
        batches: list[EvidenceBatch] = []
        for chunk, (w_start, w_end, s_inc, e_inc) in zip(entry_chunks, windows):
            batches.append(
                EvidenceBatch(
                    entries=chunk,
                    transcript_segments=_filter_by_window(sorted_segments, w_start, w_end, s_inc, e_inc),
                    visual_observations=_filter_by_window(sorted_observations, w_start, w_end, s_inc, e_inc),
                    window_start=w_start,
                    window_end=w_end,
                    start_inclusive=s_inc,
                    end_inclusive=e_inc,
                )
            )
        return batches

    # Separate speech and frames lists without pre-aligned entries
    if not sorted_segments and not sorted_observations:
        return []

    tagged: list[tuple[float, str, dict[str, Any]]] = []
    for seg in sorted_segments:
        tagged.append((entry_time_seconds(seg), "speech", seg))
    for obs in sorted_observations:
        tagged.append((entry_time_seconds(obs), "frame", obs))
    tagged.sort(key=lambda item: item[0])

    tagged_chunks = [
        tagged[i : i + safe_batch_size]
        for i in range(0, len(tagged), safe_batch_size)
    ]
    raw_item_chunks = [[item for _, _, item in chunk] for chunk in tagged_chunks]
    windows = _window_bounds_for_slices(raw_item_chunks)

    batches = []
    for chunk, (w_start, w_end, s_inc, e_inc) in zip(tagged_chunks, windows):
        batches.append(
            EvidenceBatch(
                entries=[],
                transcript_segments=[item for _, kind, item in chunk if kind == "speech"],
                visual_observations=[item for _, kind, item in chunk if kind == "frame"],
                window_start=w_start,
                window_end=w_end,
                start_inclusive=s_inc,
                end_inclusive=e_inc,
            )
        )
    return batches


def run_batch_with_truncation_split(
    batch: EvidenceBatch,
    invoke_fn: Callable[[EvidenceBatch], Any],
    on_split: Callable[[EvidenceBatch, EvidenceBatch, EvidenceBatch], None] | None = None,
) -> list[Any]:
    """
    Execute `invoke_fn(batch)`. If Nova Lite truncates the JSON response, split the
    batch in half and retry recursively. Stops with TruncatedResponseError if a single
    entry is still truncated.
    """
    try:
        result = invoke_fn(batch)
        return [result]
    except TruncatedResponseError as exc:
        if not batch.can_split:
            raise TruncatedResponseError(
                f"STEP06_SPEECH_ACTION_SYNC response was truncated even for a single evidence "
                f"entry in window {batch.window_label}; cannot split further. ({exc})"
            ) from exc

        left_batch, right_batch = batch.split_in_half()
        if on_split:
            on_split(batch, left_batch, right_batch)

        left_results = run_batch_with_truncation_split(left_batch, invoke_fn, on_split=on_split)
        right_results = run_batch_with_truncation_split(right_batch, invoke_fn, on_split=on_split)
        return [*left_results, *right_results]


def execute_evidence_batches(
    batches: list[EvidenceBatch],
    invoke_fn: Callable[[EvidenceBatch], Any],
    on_split: Callable[[EvidenceBatch, EvidenceBatch, EvidenceBatch], None] | None = None,
) -> list[Any]:
    """Run all time-ordered evidence batches sequentially, splitting any truncated batch in half."""
    ordered_results: list[Any] = []
    for batch in batches:
        ordered_results.extend(
            run_batch_with_truncation_split(batch, invoke_fn, on_split=on_split)
        )
    return ordered_results


def validate_step06_batch_payload(payload: Any, batch_label: str = "") -> dict[str, list[dict[str, Any]]]:
    """Validate an individual STEP06 batch JSON payload returned by Bedrock Nova Lite."""
    prefix = f"STEP06 batch ({batch_label}) " if batch_label else "STEP06 batch "
    if not isinstance(payload, dict):
        raise BatchValidationError(f"{prefix}must return a JSON object containing array fields.")

    array_keys = ("ingredients", "events", "steps", "clarifications")
    if not any(key in payload for key in array_keys):
        raise BatchValidationError(
            f"{prefix}response is missing required keys (expected ingredients, events, steps, clarifications)."
        )

    normalized: dict[str, list[dict[str, Any]]] = {}
    for key in array_keys:
        raw_val = payload.get(key)
        if raw_val is None:
            normalized[key] = []
            continue
        if not isinstance(raw_val, list):
            raise BatchValidationError(f"{prefix}field '{key}' must be a JSON array.")
        for idx, item in enumerate(raw_val):
            if not isinstance(item, dict):
                raise BatchValidationError(
                    f"{prefix}field '{key}[{idx}]' must be a JSON object."
                )
        normalized[key] = raw_val
    return normalized


def merge_ordered_json_arrays(arrays: list[list[Any]]) -> list[Any]:
    """Validate and merge a sequence of JSON arrays in exact order."""
    merged: list[Any] = []
    for idx, arr in enumerate(arrays):
        if not isinstance(arr, list):
            raise BatchValidationError(f"Expected JSON array at batch index {idx}, got {type(arr).__name__}.")
        merged.extend(arr)
    return merged


def merge_and_validate_step06_batches(
    batch_payloads: list[Any],
    *,
    expect_non_empty: bool = False,
) -> dict[str, list[dict[str, Any]]]:
    """
    Merge STEP06 batch responses in chronological order, re-index IDs cleanly while
    preserving clarification -> ingredient/step references, and validate the final arrays.
    """
    merged_ingredients: list[dict[str, Any]] = []
    merged_events: list[dict[str, Any]] = []
    merged_steps: list[dict[str, Any]] = []
    merged_clarifications: list[dict[str, Any]] = []

    ing_counter = 0
    ev_counter = 0
    step_counter = 0
    clar_counter = 0

    for batch_idx, raw_payload in enumerate(batch_payloads):
        validated = validate_step06_batch_payload(raw_payload, batch_label=f"#{batch_idx + 1}")

        ing_id_map: dict[str, str] = {}
        for ing in validated["ingredients"]:
            ing_counter += 1
            old_id = str(ing.get("id") or "")
            new_id = f"ing-{ing_counter}"
            if old_id:
                ing_id_map[old_id] = new_id
            copied = copy.deepcopy(ing)
            copied["id"] = new_id
            merged_ingredients.append(copied)

        for ev in validated["events"]:
            ev_counter += 1
            copied = copy.deepcopy(ev)
            copied["id"] = f"ev-{ev_counter}"
            merged_events.append(copied)

        step_id_map: dict[str, str] = {}
        for step in validated["steps"]:
            step_counter += 1
            old_id = str(step.get("id") or "")
            new_id = f"step-{step_counter}"
            if old_id:
                step_id_map[old_id] = new_id
            copied = copy.deepcopy(step)
            copied["id"] = new_id
            copied["stepNumber"] = step_counter
            merged_steps.append(copied)

        for clar in validated["clarifications"]:
            clar_counter += 1
            copied = copy.deepcopy(clar)
            copied["id"] = f"clar-{clar_counter}"
            old_ing_ref = str(copied.get("ingredientId") or "")
            old_step_ref = str(copied.get("stepId") or "")
            if old_ing_ref in ing_id_map:
                copied["ingredientId"] = ing_id_map[old_ing_ref]
            if old_step_ref in step_id_map:
                copied["stepId"] = step_id_map[old_step_ref]
            merged_clarifications.append(copied)

    result = {
        "ingredients": merge_ordered_json_arrays([merged_ingredients]),
        "events": merge_ordered_json_arrays([merged_events]),
        "steps": merge_ordered_json_arrays([merged_steps]),
        "clarifications": merge_ordered_json_arrays([merged_clarifications]),
    }

    if expect_non_empty and not result["events"] and not result["steps"]:
        raise BatchValidationError(
            "Merged STEP06_SPEECH_ACTION_SYNC output is empty despite non-empty session evidence."
        )

    return result
