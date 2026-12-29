from __future__ import annotations

from deskqa_train.apps.catalog import (
    BUG_CATEGORIES,
    TEMPLATES,
    THEME_PALETTES,
    THEMES,
    render_app_html,
)


def _relative_luminance(hex_color: str) -> float:
    cleaned = hex_color.lstrip("#")
    r, g, b = (int(cleaned[i : i + 2], 16) / 255.0 for i in (0, 2, 4))

    def lin(c: float) -> float:
        return c / 12.92 if c <= 0.03928 else ((c + 0.055) / 1.055) ** 2.4

    return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b)


def _contrast_ratio(fg: str, bg: str) -> float:
    l1, l2 = sorted((_relative_luminance(fg), _relative_luminance(bg)), reverse=True)
    return (l1 + 0.05) / (l2 + 0.05)


def test_all_theme_palettes_pass_wcag_aa_contrast() -> None:
    for theme_id, pal in THEME_PALETTES.items():
        checks = {
            "text/bg": (pal.text, pal.bg),
            "text/surface": (pal.text, pal.surface),
            "text/surface_alt": (pal.text, pal.surface_alt),
            "muted/sidebar_bg": (pal.muted, pal.sidebar_bg),
            "muted/surface_alt": (pal.muted, pal.surface_alt),
            "accent_text/accent": (pal.accent_text, pal.accent),
            "danger/danger_bg": (pal.danger, pal.danger_bg),
            "danger_text/danger": (pal.danger_text, pal.danger),
        }
        for label, (fg, bg) in checks.items():
            ratio = _contrast_ratio(fg, bg)
            assert ratio >= 4.5, f"{theme_id} {label} ({fg} on {bg}) contrast {ratio:.2f} < 4.5"


def test_catalog_templates_semantic_html_aria_and_motion() -> None:
    for template_id in TEMPLATES:
        for theme_id in THEMES:
            spec = render_app_html(
                template_id,
                theme_id,
                mode="visual_bug",
                bug_category="unexpected_error_dialog",
            )
            html = spec.html
            # Semantic list (no div role="list")
            assert '<ul class="item-list"' in html
            assert "<li><button" in html
            assert 'role="list"' not in html
            # Focus-visible, reduced motion, 44px targets, responsive breakpoint
            assert ":focus-visible" in html
            assert "prefers-reduced-motion: reduce" in html
            assert "min-height: 44px;" in html
            assert "@media (max-width: 720px)" in html
            # Proper heading hierarchy (no h3 skipping h2)
            assert "<h2" in html
            assert "<h3" not in html
            # No inline style attributes
            assert 'style="' not in html
            # Monospace restricted to code templates
            if template_id in ("settings_app", "workspace_app"):
                assert 'class="editor-area editor-area--code"' in html
            else:
                assert 'class="editor-area editor-area--code"' not in html
                assert 'class="editor-area"' in html
            # Distinct workspace heading (not generic Active Workspace)
            assert "Active Workspace" not in html
            # Domain-specific templates
            if template_id == "invoice_app":
                assert '<table class="ledger-table"' in html
                assert '<th scope="col"' in html
            if template_id == "workspace_app":
                assert 'role="tablist"' in html
                assert 'aria-controls="panel-primary"' in html
                assert 'aria-controls="panel-diff"' in html
                assert 'role="tabpanel"' in html

    # Verify all bug categories render cleanly without h3 heading skips
    for bug_cat in BUG_CATEGORIES:
        spec = render_app_html("notes_app", "light_classic", mode="visual_bug", bug_category=bug_cat)
        assert "<h3" not in spec.html
