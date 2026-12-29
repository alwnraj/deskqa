from __future__ import annotations

import math
from typing import Annotated, Any, Literal

from pydantic import (
    BaseModel,
    BeforeValidator,
    ConfigDict,
    Field,
    StrictBool,
    StrictInt,
    StrictStr,
    model_validator,
)

GroundingStrategy = Literal["ax_index", "pixel"]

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

NonNegativeStrictInt = Annotated[StrictInt, Field(ge=0)]
NonEmptyStrictStr = Annotated[StrictStr, Field(min_length=1)]


class GroundingAction(BaseModel):
    """Strict grounding / self-heal action schema matching packages/core Zod schema."""

    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)

    strategy: GroundingStrategy
    ax_index: NonNegativeStrictInt | None
    norm_x: FiniteUnitFloat | None
    norm_y: FiniteUnitFloat | None
    reasoning: NonEmptyStrictStr

    @model_validator(mode="after")
    def _validate_cross_fields(self) -> GroundingAction:
        if self.strategy == "ax_index":
            if self.ax_index is None:
                raise ValueError("ax_index must be provided when strategy is 'ax_index'.")
            if self.norm_x is not None or self.norm_y is not None:
                raise ValueError(
                    "norm_x and norm_y must be null when strategy is 'ax_index'."
                )
        elif self.strategy == "pixel":
            if self.ax_index is not None:
                raise ValueError("ax_index must be null when strategy is 'pixel'.")
            if self.norm_x is None or self.norm_y is None:
                raise ValueError(
                    "norm_x and norm_y must both be provided when strategy is 'pixel'."
                )
        return self


class VisualBugTriage(BaseModel):
    """Strict visual & state bug triage schema matching packages/core Zod schema."""

    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)

    has_bug: StrictBool
    bug_category: BugCategory
    severity: BugSeverity
    evidence_box: tuple[
        FiniteUnitFloat,
        FiniteUnitFloat,
        FiniteUnitFloat,
        FiniteUnitFloat,
    ] | None
    reasoning: NonEmptyStrictStr

    @model_validator(mode="after")
    def _validate_cross_fields(self) -> VisualBugTriage:
        if self.evidence_box is not None:
            x1, y1, x2, y2 = self.evidence_box
            if not (x1 < x2 and y1 < y2):
                raise ValueError(
                    "evidence_box must satisfy x1 < x2 and y1 < y2."
                )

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
