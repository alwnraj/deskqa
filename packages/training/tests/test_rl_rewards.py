from __future__ import annotations

import pytest

from deskqa_train.rl_rewards import compute_box_iou, reward_self_heal, reward_visual_bug


class TestRewardSelfHeal:
    def test_exact_ax_index_match(self) -> None:
        truth = {
            "strategy": "ax_index",
            "ax_index": 4,
            "norm_x": None,
            "norm_y": None,
            "reasoning": "Target button at index 4.",
        }
        pred = {
            "strategy": "ax_index",
            "ax_index": 4,
            "norm_x": None,
            "norm_y": None,
            "reasoning": "Matched primary control.",
        }
        assert reward_self_heal(pred, truth) == 1.0

    def test_strips_think_and_code_fence(self) -> None:
        truth = {
            "strategy": "ax_index",
            "ax_index": 2,
            "norm_x": None,
            "norm_y": None,
            "reasoning": "Target button.",
        }
        raw = (
            "<think>Let me analyze the tree.</think>\n"
            "```json\n"
            '{"strategy":"ax_index","ax_index":2,"norm_x":null,"norm_y":null,"reasoning":"Index 2 matches."}\n'
            "```"
        )
        assert reward_self_heal(raw, truth) == 1.0

    def test_wrong_ax_index_gets_small_schema_credit(self) -> None:
        truth = {
            "strategy": "ax_index",
            "ax_index": 4,
            "norm_x": None,
            "norm_y": None,
            "reasoning": "Target button.",
        }
        pred = {
            "strategy": "ax_index",
            "ax_index": 7,
            "norm_x": None,
            "norm_y": None,
            "reasoning": "Guessed index 7.",
        }
        assert reward_self_heal(pred, truth) == pytest.approx(0.1)

    def test_pixel_fallback_inside_target_box_vs_outside(self) -> None:
        truth = {
            "strategy": "ax_index",
            "ax_index": 1,
            "norm_x": None,
            "norm_y": None,
            "reasoning": "Target button.",
            "target_norm_box": [0.1, 0.2, 0.3, 0.3],
        }
        inside = {
            "strategy": "pixel",
            "ax_index": None,
            "norm_x": 0.2,
            "norm_y": 0.25,
            "reasoning": "Clicked inside button box.",
        }
        outside = {
            "strategy": "pixel",
            "ax_index": None,
            "norm_x": 0.8,
            "norm_y": 0.8,
            "reasoning": "Clicked elsewhere.",
        }
        assert reward_self_heal(inside, truth) == pytest.approx(0.4)
        assert reward_self_heal(outside, truth) == pytest.approx(0.05)

    def test_pixel_truth_distance_decay(self) -> None:
        truth = {
            "strategy": "pixel",
            "ax_index": None,
            "norm_x": 0.5,
            "norm_y": 0.5,
            "reasoning": "Canvas target.",
        }
        exact = {
            "strategy": "pixel",
            "ax_index": None,
            "norm_x": 0.5,
            "norm_y": 0.5,
            "reasoning": "Exact.",
        }
        near = {
            "strategy": "pixel",
            "ax_index": None,
            "norm_x": 0.55,
            "norm_y": 0.5,
            "reasoning": "Near.",
        }
        assert reward_self_heal(exact, truth) == pytest.approx(1.0)
        assert 0.5 < reward_self_heal(near, truth) < 1.0

    @pytest.mark.parametrize(
        "bad_pred",
        [
            "not json",
            '{"strategy":"ax_index","ax_index":-1,"norm_x":null,"norm_y":null,"reasoning":"neg"}',
            '{"strategy":"ax_index","ax_index":1,"norm_x":0.5,"norm_y":null,"reasoning":"bad"}',
            '{"strategy":"ax_index","ax_index":1,"norm_x":null,"norm_y":null,"reasoning":"ok","extra":1}',
        ],
    )
    def test_invalid_returns_zero(self, bad_pred: str) -> None:
        truth = {
            "strategy": "ax_index",
            "ax_index": 1,
            "norm_x": None,
            "norm_y": None,
            "reasoning": "Target.",
        }
        assert reward_self_heal(bad_pred, truth) == 0.0


class TestRewardVisualBug:
    def test_clean_true_negative_and_false_positive(self) -> None:
        truth = {
            "has_bug": False,
            "bug_category": "none",
            "severity": "none",
            "evidence_box": None,
            "reasoning": "Clean UI.",
        }
        pred_ok = {
            "has_bug": False,
            "bug_category": "none",
            "severity": "none",
            "evidence_box": None,
            "reasoning": "No issues.",
        }
        pred_fp = {
            "has_bug": True,
            "bug_category": "text_overlap",
            "severity": "minor",
            "evidence_box": [0.1, 0.1, 0.3, 0.2],
            "reasoning": "False alarm.",
        }
        assert reward_visual_bug(pred_ok, truth) == 1.0
        assert reward_visual_bug(pred_fp, truth) == 0.0

    def test_buggy_exact_match_and_partial_iou(self) -> None:
        truth = {
            "has_bug": True,
            "bug_category": "unexpected_error_dialog",
            "severity": "blocker",
            "evidence_box": [0.2, 0.3, 0.8, 0.7],
            "reasoning": "Blocking error dialog.",
        }
        exact = dict(truth)
        assert reward_visual_bug(exact, truth) == 1.0

        partial = {
            "has_bug": True,
            "bug_category": "unexpected_error_dialog",
            "severity": "major",
            "evidence_box": [0.3, 0.3, 0.8, 0.7],
            "reasoning": "Error modal shifted.",
        }
        score = reward_visual_bug(partial, truth)
        assert 0.7 < score < 1.0

        missed = {
            "has_bug": False,
            "bug_category": "none",
            "severity": "none",
            "evidence_box": None,
            "reasoning": "Missed bug.",
        }
        assert reward_visual_bug(missed, truth) == 0.0

    def test_blank_layout_null_evidence_box(self) -> None:
        truth = {
            "has_bug": True,
            "bug_category": "broken_layout_blank",
            "severity": "blocker",
            "evidence_box": None,
            "reasoning": "Viewport blank.",
        }
        assert reward_visual_bug(truth, truth) == 1.0

    def test_compute_box_iou(self) -> None:
        assert compute_box_iou((0.0, 0.0, 0.5, 0.5), (0.0, 0.0, 0.5, 0.5)) == pytest.approx(1.0)
        assert compute_box_iou((0.0, 0.0, 0.2, 0.2), (0.5, 0.5, 0.8, 0.8)) == pytest.approx(0.0)
        assert compute_box_iou((0.0, 0.0, 0.4, 0.4), (0.2, 0.0, 0.6, 0.4)) == pytest.approx(1.0 / 3.0)
