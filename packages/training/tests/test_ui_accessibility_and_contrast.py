from __future__ import annotations

import re
from html.parser import HTMLParser
from pathlib import Path

from deskqa_train.apps.catalog import (
    BUG_CATEGORIES,
    TEMPLATES,
    THEME_PALETTES,
    THEMES,
    render_app_html,
)
from deskqa_train.generate_dataset import find_repo_root


def _relative_luminance(hex_color: str) -> float:
    cleaned = hex_color.lstrip("#")
    r, g, b = (int(cleaned[i : i + 2], 16) / 255.0 for i in (0, 2, 4))

    def lin(c: float) -> float:
        return c / 12.92 if c <= 0.03928 else ((c + 0.055) / 1.055) ** 2.4

    return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b)


def _contrast_ratio(fg: str, bg: str) -> float:
    l1, l2 = sorted((_relative_luminance(fg), _relative_luminance(bg)), reverse=True)
    return (l1 + 0.05) / (l2 + 0.05)


def _hex_to_rgb(hex_color: str) -> tuple[int, int, int]:
    cleaned = hex_color.lstrip("#")
    return (
        int(cleaned[0:2], 16),
        int(cleaned[2:4], 16),
        int(cleaned[4:6], 16),
    )


def _extract_css_vars(block: str) -> dict[str, str]:
    return {
        name.strip(): value.strip()
        for name, value in re.findall(r"(--[a-zA-Z0-9_-]+)\s*:\s*([^;]+);", block)
    }


def _resolve_var(vars_map: dict[str, str], token: str) -> str:
    seen: set[str] = set()
    cur = token.strip()
    while cur.startswith("var(") and cur.endswith(")"):
        inner = cur[4:-1].strip()
        var_name = inner.split(",", 1)[0].strip()
        if var_name in seen or var_name not in vars_map:
            break
        seen.add(var_name)
        cur = vars_map[var_name].strip()
    return cur


def _extract_fixture_theme_vars(html: str) -> tuple[dict[str, str], dict[str, str], str]:
    style_match = re.search(r"<style[^>]*>([\s\S]*?)</style>", html)
    assert style_match is not None, "Expected <style> block in fixture HTML"
    css = style_match.group(1)

    dark_match = re.search(
        r"@media\s*\(prefers-color-scheme:\s*dark\)\s*\{\s*:root\s*\{([\s\S]*?)\}\s*\}",
        css,
    )
    assert dark_match is not None, "Expected dark mode :root media query in fixture HTML"
    dark_overrides = _extract_css_vars(dark_match.group(1))

    css_without_dark = css[: dark_match.start()] + css[dark_match.end() :]
    light_match = re.search(r":root\s*\{([\s\S]*?)\}", css_without_dark)
    assert light_match is not None, "Expected light :root block in fixture HTML"
    light_vars = _extract_css_vars(light_match.group(1))

    dark_vars = {**light_vars, **dark_overrides}
    return light_vars, dark_vars, css


class _ElementAttrCollector(HTMLParser):
    def __init__(self) -> None:
        super().__init__()
        self.elements: list[tuple[str, dict[str, str | None]]] = []

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        self.elements.append((tag, dict(attrs)))


def _find_elements(html: str, *, class_name: str | None = None, elem_id: str | None = None) -> list[tuple[str, dict[str, str | None]]]:
    parser = _ElementAttrCollector()
    parser.feed(html)
    results: list[tuple[str, dict[str, str | None]]] = []
    for tag, attrs in parser.elements:
        if elem_id is not None and attrs.get("id") != elem_id:
            continue
        if class_name is not None:
            classes = (attrs.get("class") or "").split()
            if class_name not in classes:
                continue
        results.append((tag, attrs))
    return results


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


def test_theme_palettes_control_border_wcag_1411_and_l1_differentiation() -> None:
    for theme_id, pal in THEME_PALETTES.items():
        for surface_name, surface_hex in (
            ("bg", pal.bg),
            ("sidebar_bg", pal.sidebar_bg),
            ("surface", pal.surface),
            ("surface_alt", pal.surface_alt),
        ):
            ratio = _contrast_ratio(pal.border_control, surface_hex)
            assert ratio >= 3.0, (
                f"{theme_id} border_control ({pal.border_control}) on {surface_name} "
                f"({surface_hex}) contrast {ratio:.2f} < 3.0 (WCAG 1.4.11)"
            )

    # L1: light_classic cool mineral palette vs warm_paper warm palette
    light_pal = THEME_PALETTES["light_classic"]
    warm_pal = THEME_PALETTES["warm_paper"]
    assert light_pal.bg != warm_pal.bg
    assert light_pal.sidebar_bg != warm_pal.sidebar_bg

    for field_name in ("bg", "sidebar_bg"):
        lr, lg, lb = _hex_to_rgb(getattr(light_pal, field_name))
        assert lg > lr and lb >= lr, (
            f"light_classic.{field_name} ({getattr(light_pal, field_name)}) should have cool "
            f"mineral channel ordering (G > R, B >= R), got RGB=({lr}, {lg}, {lb})"
        )
        wr, wg, wb = _hex_to_rgb(getattr(warm_pal, field_name))
        assert wr > wg > wb, (
            f"warm_paper.{field_name} ({getattr(warm_pal, field_name)}) should have warm "
            f"channel ordering (R > G > B), got RGB=({wr}, {wg}, {wb})"
        )


def test_fixture_html_themes_pass_wcag_aa_and_1411_contrast() -> None:
    root = find_repo_root()
    fixture_html_files = sorted((root / "fixtures").glob("*/index.html"))
    assert fixture_html_files, "Expected at least one fixture index.html"

    for html_path in fixture_html_files:
        html = html_path.read_text(encoding="utf-8")
        light_vars, dark_vars, css = _extract_fixture_theme_vars(html)

        assert "--border-subtle" in css
        assert "--border-control" in css
        assert "var(--border-control)" in css

        for mode_name, raw_vars in (("light", light_vars), ("dark", dark_vars)):
            resolved = {k: _resolve_var(raw_vars, v) for k, v in raw_vars.items()}
            assert resolved["--border-control"] != resolved["--border-subtle"], (
                f"{html_path.name} ({mode_name}) must split --border-control from --border-subtle"
            )

            # WCAG AA (>= 4.5:1) text contrast
            text_pairs = [
                ("--text-primary", "--bg-app"),
                ("--text-primary", "--bg-sidebar"),
                ("--text-primary", "--bg-surface"),
                ("--text-primary", "--bg-surface-hover"),
                ("--text-primary", "--bg-active-note"),
                ("--text-secondary", "--bg-app"),
                ("--text-secondary", "--bg-sidebar"),
                ("--text-secondary", "--bg-surface"),
                ("--text-secondary", "--bg-active-note"),
                ("--accent-text", "--accent"),
                ("--secondary-text", "--secondary-bg"),
                ("--secondary-text", "--secondary-hover"),
                ("--status-text", "--status-bg"),
                ("--success-text", "--success-bg"),
                ("--danger-text-on-solid", "--danger"),
                ("--danger", "--danger-soft"),
                ("--danger", "--bg-surface"),
            ]
            for fg_var, bg_var in text_pairs:
                if fg_var in resolved and bg_var in resolved:
                    fg_hex = resolved[fg_var]
                    bg_hex = resolved[bg_var]
                    if fg_hex.startswith("#") and bg_hex.startswith("#"):
                        ratio = _contrast_ratio(fg_hex, bg_hex)
                        assert ratio >= 4.5, (
                            f"{html_path.name} {mode_name} {fg_var} ({fg_hex}) on {bg_var} "
                            f"({bg_hex}) contrast {ratio:.2f} < 4.5"
                        )

            # WCAG 1.4.11 (>= 3.0:1) interactive control border contrast
            surface_vars = (
                "--bg-app",
                "--bg-sidebar",
                "--bg-surface",
                "--bg-surface-hover",
                "--bg-active-note",
                "--secondary-bg",
                "--secondary-hover",
            )
            border_hex = resolved["--border-control"]
            assert border_hex.startswith("#")
            for surf_var in surface_vars:
                if surf_var in resolved and resolved[surf_var].startswith("#"):
                    ratio = _contrast_ratio(border_hex, resolved[surf_var])
                    assert ratio >= 3.0, (
                        f"{html_path.name} {mode_name} --border-control ({border_hex}) on "
                        f"{surf_var} ({resolved[surf_var]}) contrast {ratio:.2f} < 3.0"
                    )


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


def _css_rule_body(html: str, selector_pattern: str) -> str:
    match = re.search(rf"{selector_pattern}\s*\{{([\s\S]*?)\}}", html)
    assert match is not None, f"Expected CSS rule matching {selector_pattern}"
    return match.group(1)


def test_catalog_tokens_prose_measure_modals_and_pref_affordances() -> None:
    for template_id in TEMPLATES:
        for theme_id in THEMES:
            pal = THEME_PALETTES[theme_id]
            spec = render_app_html(
                template_id,
                theme_id,
                mode="visual_bug",
                bug_category="unexpected_error_dialog",
            )
            html = spec.html

            # M3: color-scheme, --backdrop, --shadow on :root, and zero hardcoded rgba(0, 0, 0
            root_css = _css_rule_body(html, r":root")
            assert f"color-scheme: {pal.color_scheme};" in root_css
            assert f"--backdrop: {pal.backdrop};" in root_css
            assert f"--shadow: {pal.shadow};" in root_css
            assert "rgba(0, 0, 0" not in html

            # H1: --border-control and --border-subtle emitted and applied
            assert f"--border-subtle: {pal.border};" in root_css
            assert f"--border-control: {pal.border_control};" in root_css
            for selector in (r"\.list-item-btn", r"\.secondary-cta", r"\.editor-area", r"\.tab-pill"):
                assert "var(--border-control)" in _css_rule_body(html, selector)

            # M1: prose measure capped at 72ch, code editor reset to max-width: none
            editor_css = _css_rule_body(html, r"\.editor-area")
            assert "max-width: 72ch;" in editor_css
            code_editor_css = _css_rule_body(html, r"\.editor-area--code")
            assert "max-width: none;" in code_editor_css

            # M4: .pref-row affordance
            pref_row_css = _css_rule_body(html, r"\.pref-row")
            assert "cursor: pointer;" in pref_row_css
            assert "border-radius:" in pref_row_css
            assert re.search(r"padding:\s*0\s+0\.5rem;", pref_row_css) is not None
            pref_hover_css = _css_rule_body(html, r"\.pref-row:hover")
            assert "background: var(--surface-alt);" in pref_hover_css

            # H3: .backdrop[hidden] hides cleanly
            backdrop_hidden_css = _css_rule_body(html, r"\.backdrop\[hidden\]")
            assert "display: none;" in backdrop_hidden_css

    # H3: ARIA dialog contract, inert background, and dismissal wiring
    err_html = render_app_html(
        "notes_app",
        "light_classic",
        mode="visual_bug",
        bug_category="unexpected_error_dialog",
    ).html
    assert "rgba(0, 0, 0" not in err_html
    err_dialogs = _find_elements(err_html, class_name="error-dialog")
    assert len(err_dialogs) == 1
    _, err_attrs = err_dialogs[0]
    assert err_attrs.get("role") == "alertdialog"
    assert err_attrs.get("aria-modal") == "true"
    assert err_attrs.get("aria-labelledby") == "error-dialog-title"
    assert err_attrs.get("aria-describedby") == "error-dialog-desc"
    assert "aria-label" not in err_attrs
    assert len(_find_elements(err_html, elem_id="error-dialog-title")) == 1
    assert len(_find_elements(err_html, elem_id="error-dialog-desc")) == 1
    assert len(_find_elements(err_html, elem_id="bug-modal-backdrop")) == 1

    shell_attrs = _find_elements(err_html, elem_id="app-shell")[0][1]
    assert "inert" in shell_attrs

    assert "#dismiss-err-btn" in err_html or "getElementById('dismiss-err-btn')" in err_html
    assert "backdrop.hidden = true" in err_html
    assert "appShell.inert = false" in err_html
    assert "e.key === 'Escape'" in err_html
    assert "appShell?.querySelector('.primary-cta, button, textarea')?.focus()" in err_html

    clipped_html = render_app_html(
        "settings_app",
        "dark_compact",
        mode="visual_bug",
        bug_category="clipped_modal",
    ).html
    assert "rgba(0, 0, 0" not in clipped_html
    clipped_dialogs = _find_elements(clipped_html, class_name="clipped-modal")
    assert len(clipped_dialogs) == 1
    _, clipped_attrs = clipped_dialogs[0]
    assert clipped_attrs.get("role") == "dialog"
    assert clipped_attrs.get("aria-modal") == "true"
    assert clipped_attrs.get("aria-labelledby") == "clipped-modal-title"
    assert clipped_attrs.get("aria-describedby") == "clipped-modal-desc"
    assert "aria-label" not in clipped_attrs
    assert len(_find_elements(clipped_html, elem_id="clipped-modal-title")) == 1
    assert len(_find_elements(clipped_html, elem_id="clipped-modal-desc")) == 1
    assert "inert" in _find_elements(clipped_html, elem_id="app-shell")[0][1]

    spinner_html = render_app_html(
        "invoice_app",
        "warm_paper",
        mode="visual_bug",
        bug_category="stuck_spinner",
    ).html
    assert "inert" in _find_elements(spinner_html, elem_id="app-shell")[0][1]

    clean_html = render_app_html(
        "notes_app",
        "light_classic",
        mode="visual_bug",
        bug_category="none",
    ).html
    assert "inert" not in _find_elements(clean_html, elem_id="app-shell")[0][1]
    heal_html = render_app_html("notes_app", "light_classic", mode="self_heal").html
    assert "inert" not in _find_elements(heal_html, elem_id="app-shell")[0][1]
