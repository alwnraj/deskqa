from __future__ import annotations

from typing import Any, Literal

import cua_bench as cb
from cua_bench.types import ClickAction

from deskqa_train.apps.catalog import (
    RESOLUTIONS,
    TEMPLATES,
    THEMES,
    TemplateId,
    ThemeId,
    render_app_html,
)
from deskqa_train.playwright_session import BrowserDesktopSession
from deskqa_train.schemas import GroundingAction


def build_self_heal_tasks(*, smoke: bool = True) -> list[cb.Task]:
    tasks: list[cb.Task] = []
    variants_per_pair = 3 if smoke else 6
    idx = 0
    for t_idx, template_id in enumerate(TEMPLATES):
        for th_idx, theme_id in enumerate(THEMES):
            for v in range(variants_per_pair):
                res_w, res_h = RESOLUTIONS[(t_idx + th_idx + v) % len(RESOLUTIONS)]
                target_key: Literal["primary", "secondary"] = (
                    "primary" if v % 2 == 0 else "secondary"
                )
                task_id = f"sh-{template_id}-{theme_id}-v{v}"
                tasks.append(
                    cb.Task(
                        task_id=task_id,
                        description=f"Visually locate mutated UI control in {template_id} ({theme_id})",
                        computer={
                            "provider": "playwright_local",
                            "setup_config": {
                                "os_type": "macos",
                                "width": res_w,
                                "height": res_h,
                            },
                        },
                        metadata={
                            "task_type": "self_heal",
                            "template_id": template_id,
                            "theme_id": theme_id,
                            "width": res_w,
                            "height": res_h,
                            "mutation_variant": v,
                            "target_key": target_key,
                            "index": idx,
                        },
                    )
                )
                idx += 1
    return tasks


@cb.tasks_config(split="train")
def get_self_heal_tasks() -> list[cb.Task]:
    return build_self_heal_tasks(smoke=True)


@cb.setup_task(split="train")
async def setup_self_heal(task_cfg: cb.Task, session: BrowserDesktopSession) -> None:
    meta = dict(task_cfg.metadata or {})
    template_id: TemplateId = meta["template_id"]
    theme_id: ThemeId = meta["theme_id"]
    width = int(meta["width"])
    height = int(meta["height"])
    mutation_variant = int(meta["mutation_variant"])
    target_key: Literal["primary", "secondary"] = meta["target_key"]

    spec = render_app_html(
        template_id,
        theme_id,
        width=width,
        height=height,
        mode="self_heal",
        mutation_variant=mutation_variant,
        target_key=target_key,
    )

    pid = await session.launch_window(
        html=spec.html,
        title=f"{template_id} ({theme_id})",
        width=width,
        height=height,
    )
    norm_box = await session.extract_heal_target_box(pid)
    if norm_box is None:
        raise RuntimeError(f"Missing data-heal-target element in {task_cfg.task_id}")

    x1, y1, x2, y2 = norm_box
    norm_x = min(x2, max(x1, round((x1 + x2) / 2.0, 4)))
    norm_y = min(y2, max(y1, round((y1 + y2) / 2.0, 4)))

    screenshot_bytes = await session.screenshot()
    instruction = (
        f'Locate the control matching "{spec.target_old_title}" — '
        f"{spec.target_description}"
    )

    meta["_runtime"] = {
        "pid": pid,
        "width": width,
        "height": height,
        "instruction": instruction,
        "target_new_title": spec.target_new_title,
        "target_new_id": spec.target_new_id,
        "target_norm_box": list(norm_box),
        "target_norm_x": norm_x,
        "target_norm_y": norm_y,
        "screenshot_bytes": screenshot_bytes,
    }
    task_cfg.metadata = meta


@cb.solve_task(split="train")
async def solve_self_heal(task_cfg: cb.Task, session: BrowserDesktopSession) -> None:
    meta = dict(task_cfg.metadata or {})
    rt: dict[str, Any] = meta["_runtime"]
    width = int(rt["width"])
    height = int(rt["height"])
    norm_x = float(rt["target_norm_x"])
    norm_y = float(rt["target_norm_y"])
    x1, y1, x2, y2 = (float(v) for v in rt["target_norm_box"])
    target_title = str(rt["target_new_title"])

    oracle = GroundingAction(
        norm_x=norm_x,
        norm_y=norm_y,
        target_box=(x1, y1, x2, y2),
        reasoning=(
            f"Visual control labeled '{target_title}' centered at "
            f"({norm_x:.3f}, {norm_y:.3f}) matches the intended target."
        ),
    )
    click_x = int(round(norm_x * width))
    click_y = int(round(norm_y * height))
    await session.execute_action(ClickAction(x=click_x, y=click_y))
    rt["oracle_action"] = oracle.model_dump()


@cb.evaluate_task(split="train")
async def evaluate_self_heal(
    task_cfg: cb.Task, session: BrowserDesktopSession
) -> list[float]:
    meta = dict(task_cfg.metadata or {})
    rt: dict[str, Any] = meta["_runtime"]
    pid = rt["pid"]

    activated = await session.execute_javascript(
        pid, "Boolean(window.__deskqaTargetActivated)"
    )
    distractor_clicked = await session.execute_javascript(
        pid, "window.__deskqaDistractorClicked"
    )
    oracle_action = GroundingAction.model_validate(rt["oracle_action"])
    x1, y1, x2, y2 = (float(v) for v in rt["target_norm_box"])

    inside = (
        x1 <= oracle_action.norm_x <= x2 and y1 <= oracle_action.norm_y <= y2
    )
    ok = bool(activated) and distractor_clicked is None and inside
    return [1.0 if ok else 0.0]
