from __future__ import annotations

import argparse
import json
import re
from pathlib import Path
from typing import Any

from deskqa_train.generate_dataset import find_repo_root
from deskqa_train.schemas import GroundingAction, VisualBugTriage

VAL_PAIRS: frozenset[tuple[str, str]] = frozenset(
    {
        ("notes_app", "high_contrast"),
        ("settings_app", "light_classic"),
    }
)

TEST_OOD_PAIRS: frozenset[tuple[str, str]] = frozenset(
    {
        ("invoice_app", "dark_compact"),
        ("workspace_app", "warm_paper"),
    }
)

GROUNDING_SYSTEM_PROMPT = (
    "You are a desktop UI grounding specialist. Given a window screenshot, a target instruction, and a numbered pruned accessibility tree, return ONLY valid JSON matching:\n"
    '{"strategy":"ax_index"|"pixel","ax_index":number|null,"norm_x":number|null,"norm_y":number|null,"reasoning":string}\n'
    "Rules:\n"
    '- Prefer "ax_index" when a matching interactive element appears in the pruned accessibility tree (set norm_x=null and norm_y=null).\n'
    "- During self-healing, if the exact old label was renamed, match by semantic intent/description, role, ancestor context (prefer action buttons over list items), and visual appearance.\n"
    "- When previous_target specifies ancestors, prefer controls sharing those ancestor roles rather than data items inside AXList or AXTable.\n"
    '- Use "pixel" ONLY if no matching element exists in the tree (set ax_index=null, norm_x and norm_y as floats in [0.0, 1.0]).\n'
    "- Output strict JSON only, with no extra keys."
)

VISUAL_BUG_SYSTEM_PROMPT = (
    "You are a desktop UI visual QA specialist. Inspect the screenshot for visual or state bugs and return ONLY valid JSON matching:\n"
    '{"has_bug":boolean,"bug_category":"none"|"text_overlap"|"clipped_modal"|"stuck_spinner"|"unexpected_error_dialog"|"broken_layout_blank"|"disabled_primary_cta","severity":"none"|"minor"|"major"|"blocker","evidence_box":[x1,y1,x2,y2]|null,"reasoning":string}\n'
    "Rules:\n"
    '- Valid severity values are ONLY "none", "minor", "major", "blocker" (never use "low", "medium", "high", or "critical").\n'
    '- A clean/minimalist UI or an editor/document/whitespace area with visible buttons, labels, or sidebar controls is normal and NOT "broken_layout_blank".\n'
    '- Report "broken_layout_blank" ONLY when the entire window is completely empty/unrendered with no visible interactive UI controls.\n'
    '- If a popup/modal dialog displays an error message over a dimmed backdrop, classify as "unexpected_error_dialog" with severity "blocker" and its [left, top, right, bottom] evidence_box (NOT "broken_layout_blank").\n'
    '- Report "has_bug": true ONLY when a clear visual defect is actually visible (overlapping text, clipped modal, stuck loading spinner, unexpected error dialog, blank unrendered window, or disabled primary CTA when expected active).\n'
    '- If has_bug is false, bug_category MUST be "none", severity MUST be "none", and evidence_box MUST be null.\n'
    '- If has_bug is true, bug_category and severity MUST NOT be "none".\n'
    "- evidence_box MUST be [x1, y1, x2, y2] = [left, top, right, bottom] in [0.0, 1.0] (NOT [x, y, width, height]!), with x1 < x2 and y1 < y2, or null if unsure.\n"
    "- Output strict JSON only, with no extra keys."
)

_AX_LINE_IDX_RE = re.compile(r"^\[(\d+)\]\s", re.MULTILINE)


def _resolve_abs_image_path(raw_path: str, repo_root: Path) -> Path:
    candidate = Path(raw_path)
    if candidate.is_absolute() and candidate.exists():
        return candidate.resolve()
    joined = (repo_root / raw_path).resolve()
    if joined.exists():
        return joined
    raise FileNotFoundError(f"Screenshot path does not exist: {raw_path}")


def _extract_valid_ax_indices(rec: dict[str, Any]) -> list[int]:
    if isinstance(rec.get("valid_ax_indices"), list):
        return [int(x) for x in rec["valid_ax_indices"]]
    tree = str(rec.get("pruned_ax_tree") or "")
    return [int(m.group(1)) for m in _AX_LINE_IDX_RE.finditer(tree)]


def _format_self_heal_row(
    rec: dict[str, Any], repo_root: Path
) -> tuple[dict[str, Any], dict[str, Any]]:
    abs_img = str(_resolve_abs_image_path(str(rec["screenshot_path"]), repo_root))
    action = GroundingAction.model_validate(rec["grounding_action"])
    valid_indices = _extract_valid_ax_indices(rec)
    pruned_ax_tree = str(rec.get("pruned_ax_tree") or "")
    instruction = str(rec.get("instruction") or "")

    user_text = "\n\n".join(
        [
            f"Target instruction: {instruction}",
            f"Valid ax_index values: [{', '.join(str(i) for i in valid_indices)}]",
            "Pruned accessibility tree:",
            pruned_ax_tree if pruned_ax_tree else "(empty)",
        ]
    )

    messages = [
        {"role": "system", "content": GROUNDING_SYSTEM_PROMPT},
        {"role": "user", "content": user_text},
        {"role": "assistant", "content": action.model_dump_json()},
    ]
    mlx_row = {
        "images": [abs_img],
        "messages": messages,
    }
    truth = action.model_dump()
    if rec.get("target_norm_box") is not None:
        truth["target_norm_box"] = rec["target_norm_box"]
    meta_row = {
        "id": str(rec["id"]),
        "task_type": "self_heal",
        "template_id": str(rec["template_id"]),
        "theme_id": str(rec["theme_id"]),
        "screenshot_path": abs_img,
        "valid_ax_indices": valid_indices,
        "messages": messages,
        "truth": truth,
    }
    return mlx_row, meta_row


def _format_visual_bug_row(
    rec: dict[str, Any], repo_root: Path
) -> tuple[dict[str, Any], dict[str, Any]]:
    abs_img = str(_resolve_abs_image_path(str(rec["screenshot_path"]), repo_root))
    triage = VisualBugTriage.model_validate(rec["visual_bug_triage"])
    user_text = "Inspect this application window screenshot for visual/state bugs."

    messages = [
        {"role": "system", "content": VISUAL_BUG_SYSTEM_PROMPT},
        {"role": "user", "content": user_text},
        {"role": "assistant", "content": triage.model_dump_json()},
    ]
    mlx_row = {
        "images": [abs_img],
        "messages": messages,
    }
    meta_row = {
        "id": str(rec["id"]),
        "task_type": "visual_bug",
        "template_id": str(rec["template_id"]),
        "theme_id": str(rec["theme_id"]),
        "screenshot_path": abs_img,
        "messages": messages,
        "truth": triage.model_dump(),
    }
    return mlx_row, meta_row


def _read_jsonl(path: Path) -> list[dict[str, Any]]:
    if not path.exists():
        return []
    rows: list[dict[str, Any]] = []
    for line in path.read_text(encoding="utf-8").splitlines():
        stripped = line.strip()
        if not stripped:
            continue
        rows.append(json.loads(stripped))
    return rows


def build_splits(
    *,
    repo_root: Path | None = None,
    trajectories_path: Path | None = None,
    live_traces_path: Path | None = None,
    out_dir: Path | None = None,
) -> dict[str, Any]:
    root = repo_root or find_repo_root()
    traj_file = trajectories_path or (
        root / "datasets" / "generated" / "trajectories.jsonl"
    )
    live_file = live_traces_path or (root / "datasets" / "live_traces.jsonl")
    splits_dir = out_dir or (root / "datasets" / "splits")
    splits_dir.mkdir(parents=True, exist_ok=True)

    generated_rows = _read_jsonl(traj_file)
    if not generated_rows:
        raise FileNotFoundError(
            f"No synthetic trajectories found at {traj_file}. Run generate_dataset first."
        )
    live_rows = _read_jsonl(live_file)

    split_mlx: dict[str, list[dict[str, Any]]] = {
        "train": [],
        "val": [],
        "test_ood": [],
    }
    split_meta: dict[str, list[dict[str, Any]]] = {
        "train": [],
        "val": [],
        "test_ood": [],
    }
    split_pairs: dict[str, set[tuple[str, str]]] = {
        "train": set(),
        "val": set(),
        "test_ood": set(),
    }

    for rec in generated_rows:
        pair = (str(rec["template_id"]), str(rec["theme_id"]))
        if pair in TEST_OOD_PAIRS:
            split_name = "test_ood"
        elif pair in VAL_PAIRS:
            split_name = "val"
        else:
            split_name = "train"

        task_type = rec["task_type"]
        if task_type == "self_heal":
            mlx_row, meta_row = _format_self_heal_row(rec, root)
        elif task_type == "visual_bug":
            mlx_row, meta_row = _format_visual_bug_row(rec, root)
        else:
            raise ValueError(f"Unsupported task_type: {task_type}")

        split_mlx[split_name].append(mlx_row)
        split_meta[split_name].append(meta_row)
        split_pairs[split_name].add(pair)

    for rec in live_rows:
        pair = (str(rec["template_id"]), str(rec["theme_id"]))
        if pair in VAL_PAIRS or pair in TEST_OOD_PAIRS:
            raise ValueError(
                f"Live trace pair {pair} collides with val/test_ood OOD pairs."
            )
        mlx_row, meta_row = _format_self_heal_row(rec, root)
        split_mlx["train"].append(mlx_row)
        split_meta["train"].append(meta_row)
        split_pairs["train"].add(pair)

    # Assert zero (template_id, theme_id) overlap across splits
    if split_pairs["train"] & split_pairs["val"]:
        raise RuntimeError("Leakage detected between train and val!")
    if split_pairs["train"] & split_pairs["test_ood"]:
        raise RuntimeError("Leakage detected between train and test_ood!")
    if split_pairs["val"] & split_pairs["test_ood"]:
        raise RuntimeError("Leakage detected between val and test_ood!")

    def _write_jsonl(path: Path, items: list[dict[str, Any]]) -> None:
        text = "\n".join(json.dumps(item) for item in items) + ("\n" if items else "")
        path.write_text(text, encoding="utf-8")

    _write_jsonl(splits_dir / "train.jsonl", split_mlx["train"])
    _write_jsonl(splits_dir / "val.jsonl", split_mlx["val"])
    _write_jsonl(splits_dir / "valid.jsonl", split_mlx["val"])
    _write_jsonl(splits_dir / "test_ood.jsonl", split_mlx["test_ood"])

    _write_jsonl(splits_dir / "train.meta.jsonl", split_meta["train"])
    _write_jsonl(splits_dir / "val.meta.jsonl", split_meta["val"])
    _write_jsonl(splits_dir / "test_ood.meta.jsonl", split_meta["test_ood"])

    return {
        "splits_dir": str(splits_dir),
        "counts": {
            "train": len(split_mlx["train"]),
            "val": len(split_mlx["val"]),
            "valid": len(split_mlx["val"]),
            "test_ood": len(split_mlx["test_ood"]),
            "live_traces_included": len(live_rows),
        },
        "pairs": {
            k: sorted([list(p) for p in v]) for k, v in split_pairs.items()
        },
    }


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description="Build OOD-split JSONL datasets for mlx-vlm training and eval."
    )
    parser.add_argument("--trajectories", type=Path, default=None)
    parser.add_argument("--live-traces", type=Path, default=None)
    parser.add_argument("--out-dir", type=Path, default=None)
    args = parser.parse_args(argv)

    summary = build_splits(
        trajectories_path=args.trajectories,
        live_traces_path=args.live_traces,
        out_dir=args.out_dir,
    )
    print(json.dumps(summary, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
