"""deskqa_train: Synthetic dataset generation, RL rewards, fine-tuning, serving, and eval."""

from deskqa_train.schemas import (
    BugCategory,
    BugSeverity,
    GroundingAction,
    NormalizedBox,
    VisualBugTriage,
)

__version__ = "0.2.0"

__all__ = [
    "__version__",
    "BugCategory",
    "BugSeverity",
    "GroundingAction",
    "NormalizedBox",
    "VisualBugTriage",
]
