from __future__ import annotations

from typing import Any

import cua_bench as cb

from deskqa_train.apps.catalog import (
    BUG_CATEGORIES,
    RESOLUTIONS,
    TEMPLATES,
    THEMES,
    BugCategoryName,
    TemplateId,
    ThemeId,
    render_app_html,
)
from deskqa_train.playwright_session import PlaywrightDesktopSession
from deskqa_train.schemas import VisualBugTriage

_NON_CLEAN_BUGS: tuple[BugCategoryName, ...] = tuple(
    b for b in BUG_CATEGORIES if b != "none"
)


def build_visual_bug_tasks(*, smoke: bool = True) -> list[cb.Task]:
    """Build balanced clean vs buggy tasks across all 16 (template_id, theme_id) pairs."""
    tasks: list[cb.Task] = []
    # 4 visual_bug tasks per pair in smoke (2 clean, 2 buggy) = 64 total across 16 pairs;
    # 6 per pair in full (3 clean, 3 buggy) = 96 total (or more with all 6 bug categories).
    pairs_per_side = 2 if smoke else 6
    bug_cursor = 0
    idx = 0

    for t_idx, template_id in enumerate(TEMPLATES):
        for th_idx, theme_id in enumerate(THEMES):
            for k in range(pairs_per_side * 2):
                is_buggy = k % 2 == 1
                if is_buggy:
                    bug_cat = _NON_CLEAN_BUGS[bug_cursor % len(_NON_CLEAN_BUGS)]
                    bug_cursor += 1
                else:
                    bug_cat = "none"

                res_w, res_h = RESOLUTIONS[(t_idx + th_idx + k) % len(RESOLUTIONS)]
                task_id = f"vb-{template_id}-{theme_id}-{bug_cat}-{k}"
                tasks.append(
                    cb.Task(
                        task_id=task_id,
                        description=f"Visual bug triage for {template_id} ({theme_id}): {bug_cat}",
                        computer={
                            "provider": "playwright_local",
                            "setup_config": {
                                "os_type": "macos",
                                "width": res_w,
                                "height": res_h,
                            },
                        },
                        metadata={
                            "task_type": "visual_bug",
                            "template_id": template_id,
                            "theme_id": theme_id,
                            "width": res_w,
                            "height": res_h,
                            "bug_category": bug_cat,
                            "index": idx,
                        },
                    )
                )
                idx += 1
    return tasks


@cb.tasks_config(split="train")
def get_visual_bug_tasks() -> list[cb.Task]:
    return build_visual_bug_tasks(smoke=True)


@cb.setup_task(split="train")
async def setup_visual_bug(
    task_cfg: cb.Task, session: PlaywrightDesktopSession
) -> None:
    meta = dict(task_cfg.metadata or {})
    template_id: TemplateId = meta["template_id"]
    theme_id: ThemeId = meta["theme_id"]
    width = int(meta["width"])
    height = int(meta["height"])
    bug_category: BugCategoryName = meta["bug_category"]

    spec = render_app_html(
        template_id,
        theme_id,
        width=width,
        height=height,
        mode="visual_bug",
        bug_category=bug_category,
    )

    pid = await session.launch_window(
        html=spec.html,
        title=f"{template_id} ({theme_id})",
        width=width,
        height=height,
    )
    screenshot_bytes = await session.screenshot()

    evidence_box = None
    if spec.has_bug and spec.bug_category != "broken_layout_blank":
        evidence_box = await session.extract_bug_evidence_box(pid)

    meta["_runtime"] = {
        "pid": pid,
        "has_bug": spec.has_bug,
        "bug_category": spec.bug_category,
        "severity": spec.severity,
        "evidence_box": list(evidence_box) if evidence_box is not None else None,
        "screenshot_bytes": screenshot_bytes,
    }
    task_cfg.metadata = meta


@cb.solve_task(split="train")
async def solve_visual_bug(
    task_cfg: cb.Task, session: PlaywrightDesktopSession
) -> None:
    meta = dict(task_cfg.metadata or {})
    rt: dict[str, Any] = meta["_runtime"]
    bug_cat = str(rt["bug_category"])
    has_bug = bool(rt["has_bug"])
    severity = str(rt["severity"])
    evidence_box = (
        tuple(rt["evidence_box"]) if rt["evidence_box"] is not None else None
    )

    reason_map = {
        "none": "All workspace controls, layout panels, and text labels render cleanly without defects.",
        "text_overlap": "Header status banner text overlaps adjacent heading lines.",
        "clipped_modal": "Modal dialog is clipped past the right edge of its container.",
        "stuck_spinner": "Blocking loading spinner card remains stuck over the workspace.",
        "unexpected_error_dialog": "Blocking error alert dialog interrupts the active workflow.",
        "broken_layout_blank": "Application viewport is blank with no visible interactive UI controls.",
        "disabled_primary_cta": "Primary action button is disabled despite a populated workspace state.",
    }

    oracle = VisualBugTriage(
        has_bug=has_bug,
        bug_category=bug_cat,  # type: ignore[arg-type]
        severity=severity,  # type: ignore[arg-type]
        evidence_box=evidence_box,  # type: ignore[arg-type]
        reasoning=reason_map[bug_cat],
    )
    rt["oracle_triage"] = oracle.model_dump()


@cb.evaluate_task(split="train")
async def evaluate_visual_bug(
    task_cfg: cb.Task, session: PlaywrightDesktopSession
) -> list[float]:
    meta = dict(task_cfg.metadata or {})
    rt: dict[str, Any] = meta["_runtime"]
    pid = rt["pid"]
    bug_cat = str(rt["bug_category"])
    has_bug = bool(rt["has_bug"])

    dom_ok = False
    if bug_cat == "none":
        dom_ok = bool(
            await session.execute_javascript(
                pid,
                """() => {
                  const shell = document.getElementById('app-shell');
                  const s = shell ? window.getComputedStyle(shell) : null;
                  const bugEl = document.querySelector('[data-bug-target="true"]');
                  return Boolean(s && s.visibility !== 'hidden' && s.opacity !== '0' && !bugEl);
                }""",
            )
        )
    elif bug_cat == "broken_layout_blank":
        dom_ok = bool(
            await session.execute_javascript(
                pid,
                """() => {
                  const shell = document.getElementById('app-shell');
                  const s = shell ? window.getComputedStyle(shell) : null;
                  return Boolean(s && (s.visibility === 'hidden' || s.opacity === '0'));
                }""",
            )
        )
    elif bug_cat == "disabled_primary_cta":
        dom_ok = bool(
            await session.execute_javascript(
                pid,
                """() => {
                  const el = document.querySelector('[data-bug-target="true"]');
                  return Boolean(el && el.disabled === true);
                }""",
            )
        )
    else:
        dom_ok = bool(
            await session.execute_javascript(
                pid,
                """() => {
                  const el = document.querySelector('[data-bug-target="true"]');
                  if (!el) return false;
                  const r = el.getBoundingClientRect();
                  return r.width > 0 && r.height > 0;
                }""",
            )
        )

    oracle = VisualBugTriage.model_validate(rt["oracle_triage"])
    if has_bug and bug_cat != "broken_layout_blank" and oracle.evidence_box is None:
        return [0.0]
    return [1.0 if dom_ok else 0.0]
