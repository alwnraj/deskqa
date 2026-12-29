from __future__ import annotations

import json
import math
import re
from typing import Any

from pydantic import ValidationError

from deskqa_train.schemas import GroundingAction, VisualBugTriage

_THINK_RE = re.compile(r"<think>[\s\S]*?</think>", re.IGNORECASE)
_FENCE_RE = re.compile(r"```(?:json)?\s*([\s\S]*?)\s*```", re.IGNORECASE)
_SEVERITY_ORDER = {"none": 0, "minor": 1, "major": 2, "blocker": 3}


def _parse_json_payload(raw: str | dict[str, Any]) -> dict[str, Any] | None:
    if isinstance(raw, dict):
        return raw
    if not isinstance(raw, str):
        return None
    cleaned = _THINK_RE.sub("", raw).strip()
    fence = _FENCE_RE.search(cleaned)
    if fence and fence.group(1):
        cleaned = fence.group(1).strip()
    try:
        parsed = json.loads(cleaned)
    except json.JSONDecodeError:
        start = cleaned.find("{")
        end = cleaned.rfind("}")
        if start == -1 or end <= start:
            return None
        try:
            parsed = json.loads(cleaned[start : end + 1])
        except json.JSONDecodeError:
            return None
    return parsed if isinstance(parsed, dict) else None


def compute_box_iou(
    box_a: tuple[float, float, float, float],
    box_b: tuple[float, float, float, float],
) -> float:
    ax1, ay1, ax2, ay2 = box_a
    bx1, by1, bx2, by2 = box_b
    ix1 = max(ax1, bx1)
    iy1 = max(ay1, by1)
    ix2 = min(ax2, bx2)
    iy2 = min(ay2, by2)
    iw = max(0.0, ix2 - ix1)
    ih = max(0.0, iy2 - iy1)
    inter = iw * ih
    area_a = max(0.0, ax2 - ax1) * max(0.0, ay2 - ay1)
    area_b = max(0.0, bx2 - bx1) * max(0.0, by2 - by1)
    union = area_a + area_b - inter
    if union <= 0.0:
        return 0.0
    return max(0.0, min(1.0, inter / union))


def reward_self_heal(pred_json: str | dict[str, Any], truth: dict[str, Any]) -> float:
    """Compute scalar grounding reward in [0.0, 1.0] for GroundingAction."""
    payload = _parse_json_payload(pred_json)
    if payload is None:
        return 0.0
    try:
        pred = GroundingAction.model_validate(payload)
    except ValidationError:
        return 0.0

    truth_core = {
        k: truth[k]
        for k in ("strategy", "ax_index", "norm_x", "norm_y", "reasoning")
        if k in truth
    }
    if "reasoning" not in truth_core:
        truth_core["reasoning"] = "ground truth"
    expected = GroundingAction.model_validate(truth_core)

    if pred.strategy == "ax_index" and expected.strategy == "ax_index":
        return 1.0 if pred.ax_index == expected.ax_index else 0.1

    if pred.strategy == "pixel" and expected.strategy == "pixel":
        assert pred.norm_x is not None and pred.norm_y is not None
        assert expected.norm_x is not None and expected.norm_y is not None
        dist = math.hypot(pred.norm_x - expected.norm_x, pred.norm_y - expected.norm_y)
        score = max(0.1, 1.0 - min(1.0, dist / 0.25) * 0.9)
        return round(score, 6)

    if pred.strategy == "pixel" and expected.strategy == "ax_index":
        box = truth.get("target_norm_box")
        if (
            isinstance(box, (list, tuple))
            and len(box) == 4
            and pred.norm_x is not None
            and pred.norm_y is not None
        ):
            x1, y1, x2, y2 = (float(v) for v in box)
            if x1 <= pred.norm_x <= x2 and y1 <= pred.norm_y <= y2:
                return 0.4
        return 0.05

    return 0.05


def reward_visual_bug(pred_json: str | dict[str, Any], truth: dict[str, Any]) -> float:
    """Compute scalar visual triage reward in [0.0, 1.0] for VisualBugTriage."""
    payload = _parse_json_payload(pred_json)
    if payload is None:
        return 0.0
    try:
        pred = VisualBugTriage.model_validate(payload)
    except ValidationError:
        return 0.0

    truth_core = {
        k: truth[k]
        for k in ("has_bug", "bug_category", "severity", "evidence_box", "reasoning")
        if k in truth
    }
    if "reasoning" not in truth_core:
        truth_core["reasoning"] = "ground truth"
    expected = VisualBugTriage.model_validate(truth_core)

    if not expected.has_bug:
        return 1.0 if not pred.has_bug else 0.0

    if not pred.has_bug:
        return 0.0

    score = 0.35
    if pred.bug_category == expected.bug_category:
        score += 0.30

    sev_diff = abs(_SEVERITY_ORDER[pred.severity] - _SEVERITY_ORDER[expected.severity])
    if sev_diff == 0:
        score += 0.15
    elif sev_diff == 1:
        score += 0.075

    if expected.evidence_box is None:
        score += 0.20 if pred.evidence_box is None else 0.05
    elif pred.evidence_box is not None:
        score += 0.20 * compute_box_iou(pred.evidence_box, expected.evidence_box)

    return round(max(0.0, min(1.0, score)), 6)
