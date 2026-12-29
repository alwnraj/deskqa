"""cua-bench task definitions for deskqa synthetic trajectory generation."""

from deskqa_train.tasks.common import LocalEnvironment
from deskqa_train.tasks.self_heal_task import build_self_heal_tasks
from deskqa_train.tasks.visual_bug_task import build_visual_bug_tasks

__all__ = [
    "LocalEnvironment",
    "build_self_heal_tasks",
    "build_visual_bug_tasks",
]
