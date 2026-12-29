"""Simulated HTML/JS desktop applications for deskqa training and evaluation."""

from deskqa_train.apps.catalog import (
    BUG_CATEGORIES,
    RESOLUTIONS,
    TEMPLATES,
    THEMES,
    AppRenderSpec,
    render_app_html,
)

__all__ = [
    "BUG_CATEGORIES",
    "RESOLUTIONS",
    "TEMPLATES",
    "THEMES",
    "AppRenderSpec",
    "render_app_html",
]
