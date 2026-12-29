from __future__ import annotations

import math
from typing import Annotated, Any, Literal

from pydantic import (
    BaseModel,
    BeforeValidator,
    ConfigDict,
    Field,
    StrictBool,
    StrictStr,
    model_validator,
)

BugCategory = Literal[
    "none",
    "text_overlap",
    "clipped_modal",
    "stuck_spinner",
    "unexpected_error_dialog",
    "broken_layout_blank",
    "disabled_primary_cta",
]

BugSeverity = Literal["none", "minor", "major", "blocker"]


def _validate_finite_unit_float(value: Any) -> float:
    if isinstance(value, bool):
        raise ValueError("Boolean value is not allowed where a float is expected.")
    if not isinstance(value, (int, float)):
        raise ValueError("Expected a finite numeric coordinate.")
    num = float(value)
    if not math.isfinite(num):
        raise ValueError("Coordinate must be a finite number (NaN/Inf are forbidden).")
    return num


FiniteUnitFloat = Annotated[
    float,
    BeforeValidator(_validate_finite_unit_float),
    Field(ge=0.0, le=1.0, allow_inf_nan=False),
]

NormalizedBox = tuple[
    FiniteUnitFloat,
    FiniteUnitFloat,
    FiniteUnitFloat,
    FiniteUnitFloat,
]

NonEmptyStrictStr = Annotated[StrictStr, Field(min_length=1)]


def _validate_box_order(box: NormalizedBox | None, field_name: str) -> None:
    if box is not None:
        x1, y1, x2, y2 = box
        if not (x1 < x2 and y1 < y2):
            raise ValueError(f"{field_name} must satisfy x1 < x2 and y1 < y2.")


class GroundingAction(BaseModel):
    """Strict pure-vision grounding / self-heal action schema matching packages/core Zod schema."""

    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)

    norm_x: FiniteUnitFloat
    norm_y: FiniteUnitFloat
    target_box: NormalizedBox | None
    reasoning: NonEmptyStrictStr

    @model_validator(mode="after")
    def _validate_cross_fields(self) -> GroundingAction:
        _validate_box_order(self.target_box, "target_box")
        return self


class VisualBugTriage(BaseModel):
    """Strict visual & state bug triage schema matching packages/core Zod schema."""

    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)

    has_bug: StrictBool
    bug_category: BugCategory
    severity: BugSeverity
    evidence_box: NormalizedBox | None
    reasoning: NonEmptyStrictStr

    @model_validator(mode="after")
    def _validate_cross_fields(self) -> VisualBugTriage:
        _validate_box_order(self.evidence_box, "evidence_box")

        if not self.has_bug:
            if self.bug_category != "none":
                raise ValueError(
                    "bug_category must be 'none' when has_bug is false."
                )
            if self.severity != "none":
                raise ValueError("severity must be 'none' when has_bug is false.")
            if self.evidence_box is not None:
                raise ValueError(
                    "evidence_box must be null when has_bug is false."
                )
        else:
            if self.bug_category == "none":
                raise ValueError(
                    "bug_category cannot be 'none' when has_bug is true."
                )
            if self.severity == "none":
                raise ValueError(
                    "severity cannot be 'none' when has_bug is true."
                )

        return self
