from __future__ import annotations

import math

import pytest
from pydantic import ValidationError

from deskqa_train.schemas import GroundingAction, VisualBugTriage


class TestGroundingAction:
    def test_valid_ax_index(self) -> None:
        action = GroundingAction(
            strategy="ax_index",
            ax_index=0,
            norm_x=None,
            norm_y=None,
            reasoning="Matched primary toolbar button by role and label.",
        )
        assert action.strategy == "ax_index"
        assert action.ax_index == 0
        assert action.norm_x is None
        assert action.norm_y is None

        roundtrip = GroundingAction.model_validate_json(action.model_dump_json())
        assert roundtrip == action

    def test_valid_pixel_including_boundary_ints(self) -> None:
        action = GroundingAction(
            strategy="pixel",
            ax_index=None,
            norm_x=0,
            norm_y=1,
            reasoning="Target control lacks AX identity; using screenshot coordinates.",
        )
        assert action.norm_x == 0.0
        assert action.norm_y == 1.0

        mid = GroundingAction.model_validate_json(
            '{"strategy":"pixel","ax_index":null,"norm_x":0.42,"norm_y":0.73,"reasoning":"Centered on icon."}'
        )
        assert mid.norm_x == pytest.approx(0.42)
        assert mid.norm_y == pytest.approx(0.73)

    @pytest.mark.parametrize("bad_val", [math.nan, math.inf, -math.inf])
    def test_rejects_nan_and_inf(self, bad_val: float) -> None:
        with pytest.raises(ValidationError):
            GroundingAction(
                strategy="pixel",
                ax_index=None,
                norm_x=bad_val,
                norm_y=0.5,
                reasoning="Invalid coordinate test.",
            )
        with pytest.raises(ValidationError):
            GroundingAction(
                strategy="pixel",
                ax_index=None,
                norm_x=0.5,
                norm_y=bad_val,
                reasoning="Invalid coordinate test.",
            )

    @pytest.mark.parametrize("bad_bool", [True, False])
    def test_rejects_bool_as_int_or_float(self, bad_bool: bool) -> None:
        with pytest.raises(ValidationError):
            GroundingAction(
                strategy="ax_index",
                ax_index=bad_bool,  # type: ignore[arg-type]
                norm_x=None,
                norm_y=None,
                reasoning="Bool must not pass as int.",
            )
        with pytest.raises(ValidationError):
            GroundingAction(
                strategy="pixel",
                ax_index=None,
                norm_x=bad_bool,  # type: ignore[arg-type]
                norm_y=0.5,
                reasoning="Bool must not pass as float.",
            )
        with pytest.raises(ValidationError):
            GroundingAction(
                strategy="pixel",
                ax_index=None,
                norm_x=0.5,
                norm_y=bad_bool,  # type: ignore[arg-type]
                reasoning="Bool must not pass as float.",
            )

    @pytest.mark.parametrize("bad_ax", [-1, 1.5, 2.0, "3"])
    def test_rejects_invalid_ax_index_types_and_negative(self, bad_ax: object) -> None:
        with pytest.raises(ValidationError):
            GroundingAction(
                strategy="ax_index",
                ax_index=bad_ax,  # type: ignore[arg-type]
                norm_x=None,
                norm_y=None,
                reasoning="Invalid ax_index.",
            )

    @pytest.mark.parametrize("bad_coord", [-0.001, 1.001, "0.5"])
    def test_rejects_out_of_range_or_string_coords(self, bad_coord: object) -> None:
        with pytest.raises(ValidationError):
            GroundingAction(
                strategy="pixel",
                ax_index=None,
                norm_x=bad_coord,  # type: ignore[arg-type]
                norm_y=0.5,
                reasoning="Out of bounds.",
            )

    def test_rejects_extra_keys_and_empty_reasoning(self) -> None:
        with pytest.raises(ValidationError):
            GroundingAction.model_validate(
                {
                    "strategy": "ax_index",
                    "ax_index": 2,
                    "norm_x": None,
                    "norm_y": None,
                    "reasoning": "Valid reasoning.",
                    "extra_field": "forbidden",
                }
            )
        with pytest.raises(ValidationError):
            GroundingAction(
                strategy="ax_index",
                ax_index=2,
                norm_x=None,
                norm_y=None,
                reasoning="",
            )

    def test_cross_field_invariants(self) -> None:
        # ax_index strategy missing ax_index
        with pytest.raises(ValidationError):
            GroundingAction(
                strategy="ax_index",
                ax_index=None,
                norm_x=None,
                norm_y=None,
                reasoning="Missing ax_index.",
            )
        # ax_index strategy with norm_x or norm_y set
        with pytest.raises(ValidationError):
            GroundingAction(
                strategy="ax_index",
                ax_index=1,
                norm_x=0.5,
                norm_y=None,
                reasoning="Unexpected norm_x.",
            )
        with pytest.raises(ValidationError):
            GroundingAction(
                strategy="ax_index",
                ax_index=1,
                norm_x=None,
                norm_y=0.5,
                reasoning="Unexpected norm_y.",
            )
        # pixel strategy with ax_index set
        with pytest.raises(ValidationError):
            GroundingAction(
                strategy="pixel",
                ax_index=1,
                norm_x=0.2,
                norm_y=0.3,
                reasoning="Unexpected ax_index.",
            )
        # pixel strategy missing norm_x or norm_y
        with pytest.raises(ValidationError):
            GroundingAction(
                strategy="pixel",
                ax_index=None,
                norm_x=0.2,
                norm_y=None,
                reasoning="Missing norm_y.",
            )
        with pytest.raises(ValidationError):
            GroundingAction(
                strategy="pixel",
                ax_index=None,
                norm_x=None,
                norm_y=0.3,
                reasoning="Missing norm_x.",
            )

    @pytest.mark.parametrize(
        "payload",
        [
            {
                "strategy": "ax_index",
                "ax_index": 3,
                "reasoning": "Missing norm_x and norm_y keys.",
            },
            {
                "strategy": "ax_index",
                "ax_index": 3,
                "norm_x": None,
                "reasoning": "Missing norm_y key.",
            },
            {
                "strategy": "ax_index",
                "ax_index": 3,
                "norm_y": None,
                "reasoning": "Missing norm_x key.",
            },
            {
                "strategy": "pixel",
                "norm_x": 0.5,
                "norm_y": 0.5,
                "reasoning": "Missing ax_index key.",
            },
            {
                "strategy": "ax_index",
                "norm_x": None,
                "norm_y": None,
                "reasoning": "Missing ax_index key.",
            },
        ],
    )
    def test_rejects_omitted_nullable_keys(self, payload: dict[str, object]) -> None:
        with pytest.raises(ValidationError):
            GroundingAction.model_validate(payload)
        import json

        with pytest.raises(ValidationError):
            GroundingAction.model_validate_json(json.dumps(payload))


class TestVisualBugTriage:
    def test_valid_clean_state(self) -> None:
        triage = VisualBugTriage(
            has_bug=False,
            bug_category="none",
            severity="none",
            evidence_box=None,
            reasoning="Layout, controls, and contrast render cleanly with no defects.",
        )
        assert triage.has_bug is False
        assert triage.evidence_box is None
        roundtrip = VisualBugTriage.model_validate_json(triage.model_dump_json())
        assert roundtrip == triage

    @pytest.mark.parametrize(
        ("category", "severity", "box"),
        [
            ("text_overlap", "minor", (0.1, 0.2, 0.4, 0.3)),
            ("clipped_modal", "major", (0.25, 0.15, 0.99, 0.85)),
            ("stuck_spinner", "major", None),
            ("unexpected_error_dialog", "blocker", (0.2, 0.3, 0.8, 0.7)),
            ("broken_layout_blank", "blocker", None),
            ("disabled_primary_cta", "blocker", (0.7, 0.8, 0.95, 0.9)),
        ],
    )
    def test_valid_buggy_states(
        self,
        category: str,
        severity: str,
        box: tuple[float, float, float, float] | None,
    ) -> None:
        triage = VisualBugTriage.model_validate(
            {
                "has_bug": True,
                "bug_category": category,
                "severity": severity,
                "evidence_box": list(box) if box is not None else None,
                "reasoning": f"Detected {category} with {severity} impact.",
            }
        )
        assert triage.has_bug is True
        assert triage.bug_category == category
        assert triage.severity == severity
        assert triage.evidence_box == box

    @pytest.mark.parametrize("bad_val", [math.nan, math.inf, -math.inf])
    def test_rejects_nan_inf_in_evidence_box(self, bad_val: float) -> None:
        with pytest.raises(ValidationError):
            VisualBugTriage(
                has_bug=True,
                bug_category="text_overlap",
                severity="minor",
                evidence_box=(0.1, bad_val, 0.5, 0.6),
                reasoning="NaN/Inf in evidence_box.",
            )

    @pytest.mark.parametrize("bad_has_bug", [1, 0, "true", "false"])
    def test_rejects_non_bool_has_bug(self, bad_has_bug: object) -> None:
        with pytest.raises(ValidationError):
            VisualBugTriage(
                has_bug=bad_has_bug,  # type: ignore[arg-type]
                bug_category="none",
                severity="none",
                evidence_box=None,
                reasoning="has_bug must be strict boolean.",
            )

    @pytest.mark.parametrize("bad_bool", [True, False])
    def test_rejects_bool_in_evidence_box(self, bad_bool: bool) -> None:
        with pytest.raises(ValidationError):
            VisualBugTriage(
                has_bug=True,
                bug_category="text_overlap",
                severity="minor",
                evidence_box=(bad_bool, 0.1, 0.5, 0.6),  # type: ignore[arg-type]
                reasoning="Bool in evidence_box.",
            )

    @pytest.mark.parametrize(
        "bad_box",
        [
            [0.1, 0.2, 0.3],
            [0.1, 0.2, 0.3, 0.4, 0.5],
            [0.5, 0.2, 0.5, 0.6],  # x1 == x2
            [0.6, 0.2, 0.4, 0.6],  # x1 > x2
            [0.1, 0.6, 0.5, 0.6],  # y1 == y2
            [0.1, 0.7, 0.5, 0.6],  # y1 > y2
            [-0.1, 0.2, 0.5, 0.6],
            [0.1, 0.2, 1.1, 0.6],
        ],
    )
    def test_rejects_invalid_evidence_box(self, bad_box: list[float]) -> None:
        with pytest.raises(ValidationError):
            VisualBugTriage.model_validate(
                {
                    "has_bug": True,
                    "bug_category": "clipped_modal",
                    "severity": "major",
                    "evidence_box": bad_box,
                    "reasoning": "Invalid box geometry.",
                }
            )

    def test_rejects_extra_keys_and_empty_reasoning(self) -> None:
        with pytest.raises(ValidationError):
            VisualBugTriage.model_validate(
                {
                    "has_bug": False,
                    "bug_category": "none",
                    "severity": "none",
                    "evidence_box": None,
                    "reasoning": "Clean UI.",
                    "unexpected": 123,
                }
            )
        with pytest.raises(ValidationError):
            VisualBugTriage(
                has_bug=False,
                bug_category="none",
                severity="none",
                evidence_box=None,
                reasoning="",
            )

    def test_cross_field_invariants(self) -> None:
        # has_bug=False must have bug_category="none", severity="none", evidence_box=None
        with pytest.raises(ValidationError):
            VisualBugTriage(
                has_bug=False,
                bug_category="text_overlap",
                severity="none",
                evidence_box=None,
                reasoning="Contradictory category.",
            )
        with pytest.raises(ValidationError):
            VisualBugTriage(
                has_bug=False,
                bug_category="none",
                severity="minor",
                evidence_box=None,
                reasoning="Contradictory severity.",
            )
        with pytest.raises(ValidationError):
            VisualBugTriage(
                has_bug=False,
                bug_category="none",
                severity="none",
                evidence_box=(0.1, 0.1, 0.4, 0.4),
                reasoning="Contradictory evidence_box.",
            )
        # has_bug=True cannot have bug_category="none" or severity="none"
        with pytest.raises(ValidationError):
            VisualBugTriage(
                has_bug=True,
                bug_category="none",
                severity="major",
                evidence_box=None,
                reasoning="Missing category.",
            )
        with pytest.raises(ValidationError):
            VisualBugTriage(
                has_bug=True,
                bug_category="stuck_spinner",
                severity="none",
                evidence_box=None,
                reasoning="Missing severity.",
            )

    @pytest.mark.parametrize(
        "payload",
        [
            {
                "has_bug": False,
                "bug_category": "none",
                "severity": "none",
                "reasoning": "Missing evidence_box key on clean triage.",
            },
            {
                "has_bug": True,
                "bug_category": "stuck_spinner",
                "severity": "major",
                "reasoning": "Missing evidence_box key on buggy triage.",
            },
        ],
    )
    def test_rejects_omitted_nullable_keys(self, payload: dict[str, object]) -> None:
        with pytest.raises(ValidationError):
            VisualBugTriage.model_validate(payload)
        import json

        with pytest.raises(ValidationError):
            VisualBugTriage.model_validate_json(json.dumps(payload))
