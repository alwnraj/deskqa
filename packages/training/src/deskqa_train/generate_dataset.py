from __future__ import annotations

import argparse
import asyncio
import json
from io import BytesIO
from pathlib import Path
from typing import Any

from PIL import Image, ImageDraw
from playwright.async_api import async_playwright

from deskqa_train.tasks.common import LocalEnvironment
from deskqa_train.tasks.self_heal_task import (
    build_self_heal_tasks,
    evaluate_self_heal,
    setup_self_heal,
    solve_self_heal,
)
from deskqa_train.tasks.visual_bug_task import (
    build_visual_bug_tasks,
    evaluate_visual_bug,
    setup_visual_bug,
    solve_visual_bug,
)


def find_repo_root() -> Path:
    here = Path(__file__).resolve()
    for parent in here.parents:
        if (parent / "pnpm-workspace.yaml").exists() or (
            (parent / "datasets").is_dir() and (parent / "artifacts").is_dir()
        ):
            return parent
    return here.parents[4]


def _save_annotated_preview(
    screenshot_bytes: bytes,
    out_path: Path,
    *,
    box: tuple[float, float, float, float] | None,
    label: str,
    color: tuple[int, int, int],
) -> None:
    img = Image.open(BytesIO(screenshot_bytes)).convert("RGBA")
    draw = ImageDraw.Draw(img)
    w, h = img.size

    if box is not None:
        x1 = int(round(box[0] * w))
        y1 = int(round(box[1] * h))
        x2 = int(round(box[2] * w))
        y2 = int(round(box[3] * h))
        draw.rectangle([x1, y1, x2, y2], outline=color + (255,), width=4)
        bbox = draw.textbbox((0, 0), label)
        tw = bbox[2] - bbox[0]
        th = bbox[3] - bbox[1]
        pad_x, pad_y = 8, 5
        tag_w = min(w - x1 - 4, tw + pad_x * 2)
        tag_h = th + pad_y * 2
        tag_y = max(4, y1 - tag_h - 4)
        draw.rectangle([x1, tag_y, x1 + tag_w, tag_y + tag_h], fill=color + (245,))
        draw.text((x1 + pad_x - bbox[0], tag_y + pad_y - bbox[1]), label, fill=(255, 255, 255, 255))
    else:
        bbox = draw.textbbox((0, 0), label)
        tw = bbox[2] - bbox[0]
        th = bbox[3] - bbox[1]
        pad_x, pad_y = 10, 6
        tag_w = min(w - 24, tw + pad_x * 2)
        tag_h = th + pad_y * 2
        draw.rectangle([12, 12, 12 + tag_w, 12 + tag_h], fill=color + (245,))
        draw.text((12 + pad_x - bbox[0], 12 + pad_y - bbox[1]), label, fill=(255, 255, 255, 255))

    out_path.parent.mkdir(parents=True, exist_ok=True)
    img.save(out_path, format="PNG")


async def _run_generation(*, smoke: bool, repo_root: Path) -> dict[str, Any]:
    gen_dir = repo_root / "datasets" / "generated"
    screenshots_dir = gen_dir / "screenshots"
    preview_dir = repo_root / "artifacts" / "dataset-preview"
    screenshots_dir.mkdir(parents=True, exist_ok=True)
    preview_dir.mkdir(parents=True, exist_ok=True)

    records: list[dict[str, Any]] = []
    previews_written: dict[str, str] = {}
    self_heal_passed = 0
    visual_bug_passed = 0
    sh_trace_rows = 0
    vb_trace_rows = 0

    async with async_playwright() as pw:
        browser = await pw.chromium.launch(headless=True)
        try:
            # 1. Self-heal tasks via LocalEnvironment + cua-bench lifecycle + Tracing
            sh_tasks = build_self_heal_tasks(smoke=smoke)
            sh_env = LocalEnvironment(
                env_name="deskqa-self-heal",
                split="train",
                tasks_config_fn=lambda: sh_tasks,
                setup_task_fn=setup_self_heal,
                solve_task_fn=solve_self_heal,
                evaluate_task_fn=evaluate_self_heal,
                shared_browser=browser,
            )
            try:
                for i, task in enumerate(sh_tasks):
                    if sh_env.tracing is not None:
                        sh_env.tracing.start(trajectory_id=task.task_id)
                    await sh_env.reset(task_id=i, run_id=task.task_id)
                    await sh_env.solve()
                    scores = await sh_env.evaluate()
                    if sh_env.tracing is not None:
                        sh_trace_rows += len(sh_env.tracing._rows)
                    reward = float(sum(scores) / len(scores)) if scores else 0.0
                    if reward < 1.0:
                        raise RuntimeError(
                            f"Oracle @evaluate_task failed for {task.task_id}: {scores}"
                        )
                    self_heal_passed += 1

                    meta = dict(task.metadata or {})
                    rt = meta["_runtime"]
                    shot_path = screenshots_dir / f"{task.task_id}.png"
                    shot_path.write_bytes(rt["screenshot_bytes"])

                    rec = {
                        "id": task.task_id,
                        "task_type": "self_heal",
                        "template_id": meta["template_id"],
                        "theme_id": meta["theme_id"],
                        "width": meta["width"],
                        "height": meta["height"],
                        "screenshot_path": str(shot_path.resolve()),
                        "instruction": rt["instruction"],
                        "target_norm_box": rt["target_norm_box"],
                        "grounding_action": rt["oracle_action"],
                        "oracle_reward": reward,
                    }
                    records.append(rec)

                    if "preview_self_heal" not in previews_written:
                        p = preview_dir / "preview_self_heal.png"
                        _save_annotated_preview(
                            rt["screenshot_bytes"],
                            p,
                            box=tuple(rt["target_norm_box"]),
                            label=(
                                f"SELF-HEAL ({rt['oracle_action']['norm_x']:.2f}, "
                                f"{rt['oracle_action']['norm_y']:.2f}) ({meta['template_id']})"
                            ),
                            color=(29, 77, 114),
                        )
                        previews_written["preview_self_heal"] = str(p)

                    tpl_key = f"preview_{meta['template_id']}"
                    if tpl_key not in previews_written:
                        p = preview_dir / f"{tpl_key}.png"
                        _save_annotated_preview(
                            rt["screenshot_bytes"],
                            p,
                            box=tuple(rt["target_norm_box"]),
                            label=f"{meta['template_id']} / {meta['theme_id']}",
                            color=(4, 120, 87),
                        )
                        previews_written[tpl_key] = str(p)
            finally:
                await sh_env.close()

            # 2. Visual bug tasks via LocalEnvironment + cua-bench lifecycle + Tracing
            vb_tasks = build_visual_bug_tasks(smoke=smoke)
            vb_env = LocalEnvironment(
                env_name="deskqa-visual-bug",
                split="train",
                tasks_config_fn=lambda: vb_tasks,
                setup_task_fn=setup_visual_bug,
                solve_task_fn=solve_visual_bug,
                evaluate_task_fn=evaluate_visual_bug,
                shared_browser=browser,
            )
            try:
                for i, task in enumerate(vb_tasks):
                    if vb_env.tracing is not None:
                        vb_env.tracing.start(trajectory_id=task.task_id)
                    await vb_env.reset(task_id=i, run_id=task.task_id)
                    await vb_env.solve()
                    scores = await vb_env.evaluate()
                    if vb_env.tracing is not None:
                        vb_trace_rows += len(vb_env.tracing._rows)
                    reward = float(sum(scores) / len(scores)) if scores else 0.0
                    if reward < 1.0:
                        raise RuntimeError(
                            f"Oracle @evaluate_task failed for {task.task_id}: {scores}"
                        )
                    visual_bug_passed += 1

                    meta = dict(task.metadata or {})
                    rt = meta["_runtime"]
                    shot_path = screenshots_dir / f"{task.task_id}.png"
                    shot_path.write_bytes(rt["screenshot_bytes"])

                    triage = rt["oracle_triage"]
                    rec = {
                        "id": task.task_id,
                        "task_type": "visual_bug",
                        "template_id": meta["template_id"],
                        "theme_id": meta["theme_id"],
                        "width": meta["width"],
                        "height": meta["height"],
                        "screenshot_path": str(shot_path.resolve()),
                        "visual_bug_triage": triage,
                        "oracle_reward": reward,
                    }
                    records.append(rec)

                    if (
                        triage["has_bug"]
                        and triage["evidence_box"] is not None
                        and "preview_visual_bug" not in previews_written
                    ):
                        p = preview_dir / "preview_visual_bug.png"
                        _save_annotated_preview(
                            rt["screenshot_bytes"],
                            p,
                            box=tuple(triage["evidence_box"]),
                            label=f"BUG: {triage['bug_category']} ({triage['severity']})",
                            color=(185, 28, 28),
                        )
                        previews_written["preview_visual_bug"] = str(p)
            finally:
                await vb_env.close()
        finally:
            await browser.close()

    trajectories_path = gen_dir / "trajectories.jsonl"
    trajectories_path.write_text(
        "\n".join(json.dumps(r) for r in records) + "\n",
        encoding="utf-8",
    )

    return {
        "mode": "smoke" if smoke else "full",
        "total_trajectories": len(records),
        "self_heal_count": self_heal_passed,
        "visual_bug_count": visual_bug_passed,
        "oracle_pass_rate": 1.0,
        "cua_bench_tracing_rows": sh_trace_rows + vb_trace_rows,
        "trajectories_path": str(trajectories_path),
        "previews": previews_written,
    }


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description="Generate verified synthetic desktop QA trajectories via cua-bench + Playwright."
    )
    group = parser.add_mutually_exclusive_group()
    group.add_argument(
        "--smoke",
        action="store_true",
        help="Generate compact stratified smoke dataset across all 16 (template, theme) pairs.",
    )
    group.add_argument(
        "--full",
        action="store_true",
        help="Generate full-scale synthetic dataset across all 16 (template, theme) pairs.",
    )
    args = parser.parse_args(argv)
    smoke = not args.full

    repo_root = find_repo_root()
    summary = asyncio.run(_run_generation(smoke=smoke, repo_root=repo_root))
    print(json.dumps(summary, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
