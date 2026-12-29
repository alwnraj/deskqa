"""deskqa_train: Synthetic dataset generation, RL rewards, fine-tuning, serving, and eval."""

from deskqa_train.schemas import (
    BugCategory,
    BugSeverity,
    GroundingAction,
    GroundingStrategy,
    VisualBugTriage,
)

__version__ = "0.1.0"

__all__ = [
    "__version__",
    "BugCategory",
    "BugSeverity",
    "GroundingAction",
    "GroundingStrategy",
    "VisualBugTriage",
]
