from __future__ import annotations

import pytest

from deskqa_train.rl_rewards import compute_box_iou, reward_self_heal, reward_visual_bug


class TestRewardSelfHeal:
    def test_exact_point_and_box_match(self) -> None:
        truth = {
            "norm_x": 0.2,
            "norm_y": 0.25,
            "target_box": [0.1, 0.2, 0.3, 0.3],
            "reasoning": "Target button.",
        }
        pred = {
            "norm_x": 0.2,
            "norm_y": 0.25,
            "target_box": [0.1, 0.2, 0.3, 0.3],
            "reasoning": "Matched primary control.",
        }
        assert reward_self_heal(pred, truth) == 1.0

    def test_strips_think_and_code_fence(self) -> None:
        truth = {
            "norm_x": 0.2,
            "norm_y": 0.25,
            "target_norm_box": [0.1, 0.2, 0.3, 0.3],
            "reasoning": "Target button.",
        }
        raw = (
            "<think>Let me analyze the screenshot.</think>\n"
            "```json\n"
            '{"norm_x":0.2,"norm_y":0.25,"target_box":[0.1,0.2,0.3,0.3],"reasoning":"Matched button."}\n'
            "```"
        )
        assert reward_self_heal(raw, truth) == 1.0

    def test_point_in_box_without_box_gets_0_8(self) -> None:
        truth = {
            "norm_x": 0.2,
            "norm_y": 0.25,
            "target_norm_box": [0.1, 0.2, 0.3, 0.3],
            "reasoning": "Target button.",
        }
        pred = {
            "norm_x": 0.18,
            "norm_y": 0.26,
            "target_box": None,
            "reasoning": "Clicked inside target button.",
        }
        assert reward_self_heal(pred, truth) == pytest.approx(0.8)

    def test_outside_box_gets_distance_decay_plus_schema_credit(self) -> None:
        truth = {
            "norm_x": 0.2,
            "norm_y": 0.25,
            "target_norm_box": [0.1, 0.2, 0.3, 0.3],
            "reasoning": "Target button.",
        }
        near = {
            "norm_x": 0.32,
            "norm_y": 0.25,
            "target_box": None,
            "reasoning": "Slightly right of button.",
        }
        far = {
            "norm_x": 0.9,
            "norm_y": 0.9,
            "target_box": None,
            "reasoning": "Wrong corner.",
        }
        assert 0.1 < reward_self_heal(near, truth) < 0.45
        assert reward_self_heal(far, truth) == pytest.approx(0.1)

    def test_partial_box_iou_reward(self) -> None:
        truth = {
            "norm_x": 0.2,
            "norm_y": 0.25,
            "target_norm_box": [0.1, 0.2, 0.3, 0.3],
            "reasoning": "Target button.",
        }
        pred = {
            "norm_x": 0.2,
            "norm_y": 0.25,
            "target_box": [0.15, 0.2, 0.35, 0.3],
            "reasoning": "Slightly shifted box.",
        }
        score = reward_self_heal(pred, truth)
        assert 0.85 < score < 1.0

    def test_no_truth_box_distance_decay(self) -> None:
        truth = {
            "norm_x": 0.5,
            "norm_y": 0.5,
            "target_box": None,
            "reasoning": "Canvas target.",
        }
        exact = {
            "norm_x": 0.5,
            "norm_y": 0.5,
            "target_box": None,
            "reasoning": "Exact.",
        }
        near = {
            "norm_x": 0.55,
            "norm_y": 0.5,
            "target_box": None,
            "reasoning": "Near.",
        }
        assert reward_self_heal(exact, truth) == pytest.approx(1.0)
        assert 0.5 < reward_self_heal(near, truth) < 1.0

    @pytest.mark.parametrize(
        "bad_pred",
        [
            "not json",
            '{"strategy":"ax_index","ax_index":1,"norm_x":null,"norm_y":null,"reasoning":"legacy"}',
            '{"norm_x":1.5,"norm_y":0.5,"target_box":null,"reasoning":"oob"}',
            '{"norm_x":0.5,"norm_y":0.5,"target_box":[0.4,0.4,0.2,0.5],"reasoning":"bad box"}',
            '{"norm_x":0.5,"norm_y":0.5,"target_box":null,"reasoning":"ok","extra":1}',
        ],
    )
    def test_invalid_returns_zero(self, bad_pred: str) -> None:
        truth = {
            "norm_x": 0.5,
            "norm_y": 0.5,
            "target_box": [0.4, 0.4, 0.6, 0.6],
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
