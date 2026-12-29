from __future__ import annotations

from typing import Any, Literal

import cua_bench as cb

from deskqa_train.apps.catalog import (
    RESOLUTIONS,
    TEMPLATES,
    THEMES,
    TemplateId,
    ThemeId,
    render_app_html,
)
from deskqa_train.playwright_session import PlaywrightDesktopSession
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
                        description=f"Self-heal mutated UI control in {template_id} ({theme_id})",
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
async def setup_self_heal(task_cfg: cb.Task, session: PlaywrightDesktopSession) -> None:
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
    tree_text, elements, target_ax_index = await session.extract_pruned_ax_tree(pid)
    if target_ax_index is None:
        raise RuntimeError(f"Missing data-heal-target element in {task_cfg.task_id}")

    screenshot_bytes = await session.screenshot()
    instruction = (
        f'Action: click | role=AXButton | title="{spec.target_old_title}" '
        f'| identifier={spec.target_old_id} | description="{spec.target_description}" '
        f'| previous_target=(role=AXButton, title="{spec.target_old_title}", '
        f"ancestors={spec.target_ancestors})"
    )

    target_el = elements[target_ax_index]
    norm_box = (
        round(target_el.frame["x"] / width, 4),
        round(target_el.frame["y"] / height, 4),
        round((target_el.frame["x"] + target_el.frame["w"]) / width, 4),
        round((target_el.frame["y"] + target_el.frame["h"]) / height, 4),
    )

    meta["_runtime"] = {
        "pid": pid,
        "instruction": instruction,
        "pruned_ax_tree": tree_text,
        "valid_ax_indices": [el.ax_index for el in elements],
        "target_ax_index": target_ax_index,
        "target_selector": target_el.selector,
        "target_new_title": spec.target_new_title,
        "target_new_id": spec.target_new_id,
        "target_norm_box": norm_box,
        "screenshot_bytes": screenshot_bytes,
    }
    task_cfg.metadata = meta


@cb.solve_task(split="train")
async def solve_self_heal(task_cfg: cb.Task, session: PlaywrightDesktopSession) -> None:
    meta = dict(task_cfg.metadata or {})
    rt: dict[str, Any] = meta["_runtime"]
    pid = rt["pid"]
    target_ax_index = int(rt["target_ax_index"])
    target_title = str(rt["target_new_title"])

    oracle = GroundingAction(
        strategy="ax_index",
        ax_index=target_ax_index,
        norm_x=None,
        norm_y=None,
        reasoning=(
            f"Button labeled '{target_title}' at ax_index {target_ax_index} inside "
            f"AXWindow>AXWebArea matches the mutated target control."
        ),
    )
    await session.click_element(pid, rt["target_selector"])
    rt["oracle_action"] = oracle.model_dump()


@cb.evaluate_task(split="train")
async def evaluate_self_heal(
    task_cfg: cb.Task, session: PlaywrightDesktopSession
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
    valid_indices = set(rt["valid_ax_indices"])

    ok = (
        bool(activated)
        and distractor_clicked is None
        and oracle_action.strategy == "ax_index"
        and oracle_action.ax_index in valid_indices
    )
    return [1.0 if ok else 0.0]
