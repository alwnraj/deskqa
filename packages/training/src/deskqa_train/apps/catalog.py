from __future__ import annotations

from dataclasses import dataclass
from html import escape
from typing import Literal

TemplateId = Literal["notes_app", "settings_app", "invoice_app", "workspace_app"]
ThemeId = Literal["light_classic", "dark_compact", "high_contrast", "warm_paper"]
BugCategoryName = Literal[
    "none",
    "text_overlap",
    "clipped_modal",
    "stuck_spinner",
    "unexpected_error_dialog",
    "broken_layout_blank",
    "disabled_primary_cta",
]

TEMPLATES: tuple[TemplateId, ...] = (
    "notes_app",
    "settings_app",
    "invoice_app",
    "workspace_app",
)

THEMES: tuple[ThemeId, ...] = (
    "light_classic",
    "dark_compact",
    "high_contrast",
    "warm_paper",
)

RESOLUTIONS: tuple[tuple[int, int], ...] = (
    (1024, 768),
    (1280, 800),
    (1440, 900),
)

BUG_CATEGORIES: tuple[BugCategoryName, ...] = (
    "none",
    "text_overlap",
    "clipped_modal",
    "stuck_spinner",
    "unexpected_error_dialog",
    "broken_layout_blank",
    "disabled_primary_cta",
)


@dataclass(frozen=True)
class ThemePalette:
    color_scheme: Literal["light", "dark"]
    bg: str
    sidebar_bg: str
    surface: str
    surface_alt: str
    border: str
    border_control: str
    text: str
    muted: str
    accent: str
    accent_text: str
    danger: str
    danger_text: str
    danger_bg: str
    backdrop: str
    shadow: str
    font_size: str
    padding: str


THEME_PALETTES: dict[ThemeId, ThemePalette] = {
    "light_classic": ThemePalette(
        color_scheme="light",
        bg="#f2f5f4",
        sidebar_bg="#e4eae8",
        surface="#f9fbfa",
        surface_alt="#ebf0ee",
        border="#c2ccc9",
        border_control="#6b7774",
        text="#161c1a",
        muted="#495451",
        accent="#184e77",
        accent_text="#f9fbfa",
        danger="#a91d22",
        danger_text="#f9fbfa",
        danger_bg="#fceaea",
        backdrop="rgba(22, 28, 26, 0.54)",
        shadow="0 20px 44px rgba(22, 28, 26, 0.22)",
        font_size="1rem",
        padding="1rem",
    ),
    "dark_compact": ThemePalette(
        color_scheme="dark",
        bg="#141619",
        sidebar_bg="#1b1e23",
        surface="#22262c",
        surface_alt="#292e36",
        border="#3b424d",
        border_control="#848d9b",
        text="#eef0f3",
        muted="#aab2be",
        accent="#e09f3e",
        accent_text="#18130a",
        danger="#f28b82",
        danger_text="#1a0909",
        danger_bg="#3b1518",
        backdrop="rgba(10, 12, 15, 0.72)",
        shadow="0 24px 48px rgba(4, 6, 8, 0.52)",
        font_size="0.9375rem",
        padding="0.875rem",
    ),
    "high_contrast": ThemePalette(
        color_scheme="dark",
        bg="#050505",
        sidebar_bg="#0d0d0d",
        surface="#141414",
        surface_alt="#1d1d1d",
        border="#9e9e9e",
        border_control="#f5f5f5",
        text="#fafaf7",
        muted="#e4e4de",
        accent="#facc15",
        accent_text="#050505",
        danger="#ff6b6b",
        danger_text="#050505",
        danger_bg="#2e0707",
        backdrop="rgba(5, 5, 5, 0.82)",
        shadow="0 24px 48px rgba(5, 5, 5, 0.72)",
        font_size="1rem",
        padding="1.125rem",
    ),
    "warm_paper": ThemePalette(
        color_scheme="light",
        bg="#f7f3eb",
        sidebar_bg="#ede5d8",
        surface="#fffdf8",
        surface_alt="#f3ece0",
        border="#d6cbb8",
        border_control="#827562",
        text="#2d261e",
        muted="#5e5345",
        accent="#9a4408",
        accent_text="#fffdf8",
        danger="#a61c1c",
        danger_text="#fffdf8",
        danger_bg="#fdf0f0",
        backdrop="rgba(45, 38, 30, 0.54)",
        shadow="0 20px 44px rgba(45, 38, 30, 0.24)",
        font_size="1rem",
        padding="1rem",
    ),
}


@dataclass(frozen=True)
class TargetDef:
    key: str
    old_id: str
    old_title: str
    mutated_ids: tuple[str, ...]
    mutated_titles: tuple[str, ...]
    description: str
    ancestors: str


@dataclass(frozen=True)
class TemplateConfig:
    template_id: TemplateId
    app_title: str
    workspace_heading: str
    sidebar_heading: str
    list_aria_label: str
    distractor_items: tuple[str, ...]
    primary: TargetDef
    secondary: TargetDef
    editor_label: str
    editor_is_code: bool
    sample_body: str
    error_title: str
    error_body: str


TEMPLATE_CONFIGS: dict[TemplateId, TemplateConfig] = {
    "notes_app": TemplateConfig(
        template_id="notes_app",
        app_title="MemoBook",
        workspace_heading="Editorial Memo",
        sidebar_heading="NOTEBOOKS",
        list_aria_label="Notebook Entries",
        distractor_items=("Sprint Retro", "Architecture Memo", "Design Review"),
        primary=TargetDef(
            key="primary",
            old_id="btn-add-entry",
            old_title="Add Entry",
            mutated_ids=("cta-create-draft", "action-new-memo", "sidebar-compose-btn"),
            mutated_titles=("Create Draft", "New Memo", "Compose Entry"),
            description="Sidebar button that creates a blank memo entry",
            ancestors="AXWindow>AXWebArea",
        ),
        secondary=TargetDef(
            key="secondary",
            old_id="btn-share-doc",
            old_title="Share Document",
            mutated_ids=("cta-publish-bundle", "toolbar-send-copy", "header-archive-btn"),
            mutated_titles=("Publish Bundle", "Send Copy", "Archive Memo"),
            description="Toolbar button that publishes the active memo",
            ancestors="AXWindow>AXWebArea",
        ),
        editor_label="Memo Editor",
        editor_is_code=False,
        sample_body="Quarterly engineering priorities:\n- Reduce cold-start latency\n- Ship automated layout checks",
        error_title="Sync Interrupted: Storage Quota Exceeded",
        error_body="Unable to commit workspace snapshot because local storage reached its configured limit.",
    ),
    "settings_app": TemplateConfig(
        template_id="settings_app",
        app_title="PrefsStudio",
        workspace_heading="Runtime Preferences",
        sidebar_heading="CATEGORIES",
        list_aria_label="Preference Sections",
        distractor_items=("General", "Keybindings", "Diagnostics"),
        primary=TargetDef(
            key="primary",
            old_id="btn-save-prefs",
            old_title="Save Preferences",
            mutated_ids=("cta-apply-config", "footer-commit-prefs", "action-store-settings"),
            mutated_titles=("Apply Changes", "Commit Config", "Update Settings"),
            description="Action button that saves modified application preferences",
            ancestors="AXWindow>AXWebArea",
        ),
        secondary=TargetDef(
            key="secondary",
            old_id="btn-reset-defaults",
            old_title="Restore Defaults",
            mutated_ids=("cta-revert-profile", "toolbar-clear-overrides", "action-factory-reset"),
            mutated_titles=("Revert Profile", "Clear Overrides", "Reset Values"),
            description="Secondary button that restores factory preference defaults",
            ancestors="AXWindow>AXWebArea",
        ),
        editor_label="Custom Config JSON",
        editor_is_code=True,
        sample_body='{\n  "telemetry": false,\n  "autoSaveIntervalMs": 1500\n}',
        error_title="Write Blocked: Read-Only Profile",
        error_body="Configuration directory is locked by an external administrator policy.",
    ),
    "invoice_app": TemplateConfig(
        template_id="invoice_app",
        app_title="LedgerFlow",
        workspace_heading="Client Statement #402",
        sidebar_heading="CLIENTS",
        list_aria_label="Client Accounts",
        distractor_items=("Acme Systems #402", "Northwind Co #403", "Globex Labs #404"),
        primary=TargetDef(
            key="primary",
            old_id="btn-issue-invoice",
            old_title="Issue Invoice",
            mutated_ids=("cta-finalize-bill", "action-send-statement", "ledger-post-btn"),
            mutated_titles=("Finalize Statement", "Post Bill", "Submit Invoice"),
            description="Primary button that finalizes and issues the client invoice",
            ancestors="AXWindow>AXWebArea",
        ),
        secondary=TargetDef(
            key="secondary",
            old_id="btn-add-line",
            old_title="Add Line Item",
            mutated_ids=("cta-insert-charge", "toolbar-append-row", "ledger-new-item"),
            mutated_titles=("Insert Charge", "Append Row", "New Line Entry"),
            description="Toolbar button that appends a billable line item",
            ancestors="AXWindow>AXWebArea",
        ),
        editor_label="Billing Notes",
        editor_is_code=False,
        sample_body="Net-30 settlement terms.\nIncludes platform onboarding and QA verification hours.",
        error_title="Submission Halted: Tax Service Unreachable",
        error_body="Ledger gateway timed out while validating regional tax rates.",
    ),
    "workspace_app": TemplateConfig(
        template_id="workspace_app",
        app_title="TabForge",
        workspace_heading="Workspace Console",
        sidebar_heading="PANELS",
        list_aria_label="Workspace Panels",
        distractor_items=("Overview", "Telemetry", "Console Logs"),
        primary=TargetDef(
            key="primary",
            old_id="btn-open-tab",
            old_title="Open Tab",
            mutated_ids=("cta-launch-pane", "action-add-view", "workspace-new-panel"),
            mutated_titles=("Create Pane", "Add View", "Launch Tab"),
            description="Primary action button that opens a new workspace pane",
            ancestors="AXWindow>AXWebArea",
        ),
        secondary=TargetDef(
            key="secondary",
            old_id="btn-run-audit",
            old_title="Run Check",
            mutated_ids=("cta-start-verify", "toolbar-trigger-scan", "workspace-audit-btn"),
            mutated_titles=("Start Audit", "Trigger Scan", "Verify Workspace"),
            description="Toolbar button that starts a workspace health check",
            ancestors="AXWindow>AXWebArea",
        ),
        editor_label="Scratchpad",
        editor_is_code=True,
        sample_body="Active cluster: us-west-local\nWorker threads: 4\nStatus: idle",
        error_title="Execution Failed: Worker Pool Exhausted",
        error_body="Cannot allocate additional pane context because maximum worker capacity is active.",
    ),
}


@dataclass(frozen=True)
class AppRenderSpec:
    template_id: TemplateId
    theme_id: ThemeId
    width: int
    height: int
    mode: Literal["self_heal", "visual_bug"]
    bug_category: BugCategoryName
    has_bug: bool
    severity: Literal["none", "minor", "major", "blocker"]
    html: str
    target_old_id: str
    target_old_title: str
    target_new_id: str
    target_new_title: str
    target_description: str
    target_ancestors: str
    mutation_variant: int


def _bug_severity(category: BugCategoryName) -> Literal["none", "minor", "major", "blocker"]:
    if category == "none":
        return "none"
    if category == "text_overlap":
        return "minor"
    if category in ("clipped_modal", "stuck_spinner"):
        return "major"
    return "blocker"


def render_app_html(
    template_id: TemplateId,
    theme_id: ThemeId,
    *,
    width: int = 1280,
    height: int = 800,
    mode: Literal["self_heal", "visual_bug"] = "self_heal",
    mutation_variant: int = 0,
    bug_category: BugCategoryName = "none",
    target_key: Literal["primary", "secondary"] = "primary",
) -> AppRenderSpec:
    cfg = TEMPLATE_CONFIGS[template_id]
    pal = THEME_PALETTES[theme_id]
    target = cfg.primary if target_key == "primary" else cfg.secondary
    secondary_other = cfg.secondary if target_key == "primary" else cfg.primary

    if mode == "self_heal":
        idx = mutation_variant % len(target.mutated_ids)
        target_id = target.mutated_ids[idx]
        target_title = target.mutated_titles[idx]
        has_bug = False
        actual_bug: BugCategoryName = "none"
        severity: Literal["none", "minor", "major", "blocker"] = "none"
    else:
        target_id = target.old_id
        target_title = target.old_title
        actual_bug = bug_category
        has_bug = bug_category != "none"
        severity = _bug_severity(bug_category)

    # Distractor list items rendered inside semantic <ul>/<li> elements.
    distractors = list(cfg.distractor_items)
    if mode == "self_heal" and mutation_variant % 2 == 1:
        distractors = list(reversed(distractors)) + ["Archived Item"]

    distractor_buttons_html = "\n".join(
        f'<li><button type="button" class="list-item-btn" '
        f'id="item-{i}" aria-label="{escape(item)}" '
        f'onclick="window.__deskqaDistractorClicked = \'{escape(item)}\'">'
        f"{escape(item)}</button></li>"
        for i, item in enumerate(distractors)
    )

    # Determine layout placement for self-heal mutations (shifts button position by 70-180px).
    shift_px = 70 + (mutation_variant % 3) * 45
    sidebar_cta_at_bottom = mode == "self_heal" and (mutation_variant % 2 == 1)
    cta_shift_y = shift_px if mode == "self_heal" else 0
    toolbar_shift = shift_px if (mode == "self_heal" and target_key == "secondary") else 0

    target_disabled_attr = (
        'disabled aria-disabled="true" data-bug-target="true"'
        if (mode == "visual_bug" and actual_bug == "disabled_primary_cta")
        else 'data-heal-target="true"'
    )

    primary_cta_html = (
        f'<button type="button" class="primary-cta" id="{escape(target_id)}" '
        f'aria-label="{escape(target_title)}" {target_disabled_attr} '
        f'onclick="window.__deskqaTargetActivated = true; '
        f"document.getElementById('status-pill').textContent = 'Activated';\">"
        f"{escape(target_title)}</button>"
    )

    other_cta_html = (
        f'<button type="button" class="secondary-cta" id="{escape(secondary_other.old_id)}" '
        f'aria-label="{escape(secondary_other.old_title)}" '
        f'onclick="window.__deskqaSecondaryClicked = true;">'
        f"{escape(secondary_other.old_title)}</button>"
    )

    if target_key == "primary":
        sidebar_cta = primary_cta_html
        toolbar_cta = other_cta_html
    else:
        sidebar_cta = other_cta_html
        toolbar_cta = primary_cta_html

    sidebar_top_cta = (
        "" if sidebar_cta_at_bottom else f'<div class="cta-wrap cta-wrap--top">{sidebar_cta}</div>'
    )
    sidebar_bottom_cta = (
        f'<div class="cta-wrap cta-wrap--bottom">{sidebar_cta}</div>'
        if sidebar_cta_at_bottom
        else ""
    )

    bug_overlay_html = ""
    header_extra_html = ""
    shell_extra_class = ""

    if mode == "visual_bug":
        if actual_bug == "text_overlap":
            header_extra_html = (
                '<div class="overlap-banner" data-bug-target="true">'
                '<span class="overlap-title">Workspace Synchronization Status Ready</span>'
                '<span class="overlap-collision">CRITICAL OVERLAP: Draft Sync Summary v2.4</span>'
                "</div>"
            )
        elif actual_bug == "clipped_modal":
            bug_overlay_html = (
                '<div class="modal-clip-host">'
                '<div class="clipped-modal" role="dialog" aria-modal="true" aria-labelledby="clipped-modal-title" aria-describedby="clipped-modal-desc" data-bug-target="true">'
                '<h2 id="clipped-modal-title">Workspace Preferences Dialog</h2>'
                '<p id="clipped-modal-desc">Configure advanced serialization options, destination directories, and retention limits for automated runs.</p>'
                '<div class="modal-actions"><button type="button" class="primary-cta">Confirm Settings</button></div>'
                "</div>"
                "</div>"
            )
        elif actual_bug == "stuck_spinner":
            bug_overlay_html = (
                '<div class="backdrop">'
                '<div class="spinner-card" role="status" aria-label="Loading Workspace" data-bug-target="true">'
                '<div class="spinner-ring" aria-hidden="true"></div>'
                "<h2>Loading Workspace...</h2>"
                "<p>Operation stalled for 45s. Waiting for background index.</p>"
                "</div>"
                "</div>"
            )
        elif actual_bug == "unexpected_error_dialog":
            bug_overlay_html = (
                '<div class="backdrop" id="bug-modal-backdrop">'
                '<div class="error-dialog" role="alertdialog" aria-modal="true" aria-labelledby="error-dialog-title" aria-describedby="error-dialog-desc" data-bug-target="true">'
                f'<h2 id="error-dialog-title">{escape(cfg.error_title)}</h2>'
                f'<p id="error-dialog-desc">{escape(cfg.error_body)}</p>'
                '<div class="modal-actions">'
                '<button type="button" class="danger-btn" id="dismiss-err-btn" aria-label="Dismiss Error">Dismiss</button>'
                "</div>"
                "</div>"
                "</div>"
            )
        elif actual_bug == "broken_layout_blank":
            shell_extra_class = " app-shell--blank"

    shell_inert_attr = (
        " inert"
        if (
            mode == "visual_bug"
            and actual_bug in ("unexpected_error_dialog", "stuck_spinner", "clipped_modal")
        )
        else ""
    )

    editor_class = "editor-area editor-area--code" if cfg.editor_is_code else "editor-area"

    if template_id == "invoice_app":
        main_body_html = (
            '<table class="ledger-table" aria-label="Invoice Line Items">'
            "<thead><tr>"
            '<th scope="col">Description</th>'
            '<th scope="col" class="num-col">Hours</th>'
            '<th scope="col" class="num-col">Amount</th>'
            "</tr></thead>"
            "<tbody>"
            '<tr><td>Platform Engineering</td><td class="num-col">40</td><td class="num-col">$6,000.00</td></tr>'
            '<tr><td>Automated QA Suite</td><td class="num-col">16</td><td class="num-col">$2,400.00</td></tr>'
            "</tbody></table>"
            f'<textarea id="main-editor" class="{editor_class}" aria-label="{escape(cfg.editor_label)}">{escape(cfg.sample_body)}</textarea>'
        )
    elif template_id == "settings_app":
        main_body_html = (
            '<div class="prefs-card">'
            '<label class="pref-row"><span>Enable live layout verification</span><input type="checkbox" checked aria-label="Enable live layout verification" /></label>'
            '<label class="pref-row"><span>Hardware acceleration</span><input type="checkbox" checked aria-label="Hardware acceleration" /></label>'
            "</div>"
            f'<textarea id="main-editor" class="{editor_class}" aria-label="{escape(cfg.editor_label)}">{escape(cfg.sample_body)}</textarea>'
        )
    elif template_id == "workspace_app":
        main_body_html = (
            '<div class="tab-strip" role="tablist" aria-label="Open Views">'
            '<button type="button" role="tab" id="tab-primary" class="tab-pill active" aria-selected="true" aria-controls="panel-primary" tabindex="0">Primary Canvas</button>'
            '<button type="button" role="tab" id="tab-diff" class="tab-pill" aria-selected="false" aria-controls="panel-diff" tabindex="-1">Diff Inspector</button>'
            "</div>"
            '<div id="panel-primary" class="tab-panel" role="tabpanel" aria-labelledby="tab-primary">'
            f'<textarea id="main-editor" class="{editor_class}" aria-label="{escape(cfg.editor_label)}">{escape(cfg.sample_body)}</textarea>'
            "</div>"
            '<div id="panel-diff" class="tab-panel tab-panel--diff" role="tabpanel" aria-labelledby="tab-diff" hidden>'
            "<pre class=\"diff-preview\">- worker_threads: 2\n+ worker_threads: 4\n  status: idle</pre>"
            "</div>"
        )
    else:
        main_body_html = (
            f'<textarea id="main-editor" class="{editor_class}" aria-label="{escape(cfg.editor_label)}">{escape(cfg.sample_body)}</textarea>'
        )

    tab_script = ""
    if template_id == "workspace_app":
        tab_script = """
    (function () {
      const tabs = Array.from(document.querySelectorAll('[role="tab"]'));
      const panels = tabs.map((t) => document.getElementById(t.getAttribute('aria-controls')));
      function activate(targetIndex) {
        tabs.forEach((tab, idx) => {
          const selected = idx === targetIndex;
          tab.setAttribute('aria-selected', selected ? 'true' : 'false');
          tab.setAttribute('tabindex', selected ? '0' : '-1');
          tab.classList.toggle('active', selected);
          if (panels[idx]) panels[idx].hidden = !selected;
        });
        tabs[targetIndex].focus();
      }
      tabs.forEach((tab, idx) => {
        tab.addEventListener('click', () => activate(idx));
        tab.addEventListener('keydown', (e) => {
          if (e.key === 'ArrowRight') { e.preventDefault(); activate((idx + 1) % tabs.length); }
          else if (e.key === 'ArrowLeft') { e.preventDefault(); activate((idx - 1 + tabs.length) % tabs.length); }
          else if (e.key === 'Home') { e.preventDefault(); activate(0); }
          else if (e.key === 'End') { e.preventDefault(); activate(tabs.length - 1); }
        });
      });
    })();"""

    dialog_script = ""
    if mode == "visual_bug" and actual_bug == "unexpected_error_dialog":
        dialog_script = """
    (function () {
      const backdrop = document.getElementById('bug-modal-backdrop');
      const dismissBtn = document.getElementById('dismiss-err-btn');
      const appShell = document.getElementById('app-shell');
      if (!backdrop) return;
      function dismissErrorDialog() {
        if (backdrop.hidden) return;
        backdrop.hidden = true;
        if (appShell) appShell.inert = false;
        appShell?.querySelector('.primary-cta, button, textarea')?.focus();
      }
      if (dismissBtn) {
        dismissBtn.addEventListener('click', dismissErrorDialog);
      }
      document.addEventListener('keydown', (e) => {
        if (!backdrop.hidden && e.key === 'Escape') {
          e.preventDefault();
          dismissErrorDialog();
        }
      });
    })();"""

    html = f"""<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>{escape(cfg.app_title)}</title>
  <style>
    :root {{
      color-scheme: {pal.color_scheme};
      --bg: {pal.bg};
      --sidebar-bg: {pal.sidebar_bg};
      --surface: {pal.surface};
      --surface-alt: {pal.surface_alt};
      --border-subtle: {pal.border};
      --border: {pal.border};
      --border-control: {pal.border_control};
      --text: {pal.text};
      --muted: {pal.muted};
      --accent: {pal.accent};
      --accent-text: {pal.accent_text};
      --danger: {pal.danger};
      --danger-text: {pal.danger_text};
      --danger-bg: {pal.danger_bg};
      --backdrop: {pal.backdrop};
      --shadow: {pal.shadow};
      --cta-shift-y: {cta_shift_y}px;
      --toolbar-shift-x: {toolbar_shift}px;
      --font-display: "Iowan Old Style", "Palatino Linotype", Palatino, Georgia, serif;
      --font-ui: "Avenir Next", "Segoe UI", "Helvetica Neue", ui-sans-serif, sans-serif;
      --font-mono: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
      --ease-out-quart: cubic-bezier(0.25, 1, 0.5, 1);
    }}
    * {{ box-sizing: border-box; }}
    html, body {{
      margin: 0;
      padding: 0;
      width: 100%;
      min-height: 100%;
      background: var(--bg);
      color: var(--text);
      font-family: var(--font-ui);
      font-size: {pal.font_size};
      -webkit-font-smoothing: antialiased;
    }}
    :is(button, textarea, input):focus-visible {{
      outline: 2px solid var(--accent);
      outline-offset: 2px;
    }}
    #app-shell {{
      display: flex;
      width: 100%;
      min-height: 100vh;
      height: 100dvh;
    }}
    .app-shell--blank {{
      opacity: 0;
      visibility: hidden;
    }}
    .sidebar {{
      width: clamp(210px, 24vw, 272px);
      background: var(--sidebar-bg);
      border-inline-end: 1px solid var(--border-subtle);
      padding: {pal.padding};
      display: flex;
      flex-direction: column;
      gap: 0.75rem;
      flex-shrink: 0;
      min-height: 0;
    }}
    .brand {{
      font-family: var(--font-display);
      font-size: 1.25rem;
      font-weight: 700;
      letter-spacing: -0.02em;
    }}
    .cta-wrap--top {{
      margin-block-start: var(--cta-shift-y);
    }}
    .cta-wrap--bottom {{
      margin-block-start: auto;
    }}
    .section-label {{
      margin: 0.375rem 0 0;
      font-size: 0.75rem;
      font-weight: 700;
      color: var(--muted);
      letter-spacing: 0.08em;
      text-transform: uppercase;
    }}
    .item-list {{
      list-style: none;
      margin: 0;
      padding: 0;
      display: flex;
      flex-direction: column;
      gap: 0.375rem;
      overflow-y: auto;
      min-height: 0;
    }}
    .list-item-btn {{
      width: 100%;
      min-height: 44px;
      min-width: 44px;
      text-align: start;
      padding: 0.625rem 0.75rem;
      border-radius: 7px;
      border: 1px solid var(--border-control);
      background: var(--surface-alt);
      color: var(--text);
      cursor: pointer;
      font-family: inherit;
      font-size: 0.875rem;
      transition: background-color 140ms var(--ease-out-quart), border-color 140ms var(--ease-out-quart);
    }}
    .list-item-btn:hover {{
      background: var(--surface);
    }}
    .main-pane {{
      flex: 1;
      display: flex;
      flex-direction: column;
      padding: 1.25rem 1.5rem;
      gap: 1rem;
      min-width: 0;
      min-height: 0;
    }}
    .toolbar {{
      display: flex;
      align-items: center;
      justify-content: space-between;
      flex-wrap: wrap;
      gap: 0.75rem 1rem;
      padding-bottom: 0.75rem;
      border-bottom: 1px solid var(--border-subtle);
    }}
    .toolbar-left {{
      display: flex;
      align-items: center;
      flex-wrap: wrap;
      gap: 0.625rem;
      min-width: 0;
    }}
    .toolbar-heading {{
      margin: 0;
      font-family: var(--font-display);
      font-size: 1.25rem;
      font-weight: 600;
      line-height: 1.2;
      color: var(--text);
    }}
    .toolbar-cta-wrap {{
      margin-inline-end: var(--toolbar-shift-x);
    }}
    .status-pill {{
      font-size: 0.75rem;
      font-weight: 600;
      padding: 0.25rem 0.625rem;
      border-radius: 999px;
      border: 1px solid var(--border-subtle);
      background: var(--surface-alt);
      color: var(--muted);
      white-space: nowrap;
    }}
    .primary-cta {{
      width: 100%;
      min-height: 44px;
      min-width: 44px;
      padding: 0.625rem 0.875rem;
      border-radius: 8px;
      border: 1px solid var(--accent);
      background: var(--accent);
      color: var(--accent-text);
      font-family: inherit;
      font-weight: 600;
      font-size: 0.875rem;
      cursor: pointer;
      transition: transform 120ms var(--ease-out-quart), opacity 140ms var(--ease-out-quart);
    }}
    .primary-cta:hover:not(:disabled) {{
      opacity: 0.92;
    }}
    .primary-cta:active:not(:disabled),
    .secondary-cta:active,
    .danger-btn:active {{
      transform: scale(0.985);
    }}
    .primary-cta:disabled {{
      opacity: 0.4;
      cursor: not-allowed;
      filter: grayscale(60%);
    }}
    .secondary-cta {{
      min-height: 44px;
      min-width: 44px;
      padding: 0.5rem 0.9375rem;
      border-radius: 8px;
      border: 1px solid var(--border-control);
      background: var(--surface);
      color: var(--text);
      font-family: inherit;
      font-weight: 600;
      font-size: 0.875rem;
      cursor: pointer;
      transition: background-color 140ms var(--ease-out-quart), transform 120ms var(--ease-out-quart);
    }}
    .secondary-cta:hover {{
      background: var(--surface-alt);
    }}
    .toolbar .primary-cta {{
      width: auto;
    }}
    .editor-area {{
      flex: 1;
      width: 100%;
      max-width: 72ch;
      margin-inline: auto;
      min-height: 220px;
      padding: 1rem;
      border-radius: 10px;
      border: 1px solid var(--border-control);
      background: var(--surface);
      color: var(--text);
      font-family: var(--font-ui);
      font-size: 1rem;
      line-height: 1.6;
      resize: none;
    }}
    .editor-area--code {{
      max-width: none;
      margin-inline: 0;
      font-family: var(--font-mono);
      font-size: 0.875rem;
      line-height: 1.55;
    }}
    .ledger-table {{
      width: 100%;
      border-collapse: collapse;
      border: 1px solid var(--border-subtle);
      border-radius: 8px;
      background: var(--surface);
      overflow: hidden;
      font-variant-numeric: tabular-nums;
    }}
    .ledger-table th,
    .ledger-table td {{
      padding: 0.625rem 0.75rem;
      text-align: start;
      border-top: 1px solid var(--border-subtle);
      font-size: 0.875rem;
    }}
    .ledger-table thead th {{
      border-top: none;
      font-weight: 700;
      background: var(--surface-alt);
    }}
    .ledger-table .num-col {{
      text-align: end;
      width: 110px;
    }}
    .prefs-card {{
      display: flex;
      flex-direction: column;
      gap: 0.5rem;
      padding: 0.75rem 0.875rem;
      border: 1px solid var(--border-subtle);
      border-radius: 8px;
      background: var(--surface);
    }}
    .pref-row {{
      display: flex;
      justify-content: space-between;
      align-items: center;
      min-height: 44px;
      padding: 0 0.5rem;
      border-radius: 6px;
      gap: 0.75rem;
      font-size: 0.875rem;
      cursor: pointer;
      transition: background-color 140ms var(--ease-out-quart);
    }}
    .pref-row:hover {{
      background: var(--surface-alt);
    }}
    .pref-row input[type="checkbox"] {{
      width: 20px;
      height: 20px;
      accent-color: var(--accent);
      cursor: pointer;
    }}
    .tab-strip {{
      display: flex;
      flex-wrap: wrap;
      gap: 0.5rem;
    }}
    .tab-pill {{
      min-height: 44px;
      min-width: 44px;
      padding: 0.5rem 0.875rem;
      border-radius: 6px;
      border: 1px solid var(--border-control);
      background: var(--surface-alt);
      color: var(--text);
      font-family: inherit;
      font-size: 0.875rem;
      cursor: pointer;
      transition: background-color 140ms var(--ease-out-quart), border-color 140ms var(--ease-out-quart);
    }}
    .tab-pill.active {{
      border-color: var(--accent);
      background: var(--surface);
      font-weight: 700;
    }}
    .tab-panel {{
      flex: 1;
      display: flex;
      flex-direction: column;
      min-height: 0;
    }}
    .tab-panel[hidden] {{
      display: none;
    }}
    .diff-preview {{
      margin: 0;
      padding: 1rem;
      border-radius: 10px;
      border: 1px solid var(--border-subtle);
      background: var(--surface);
      color: var(--text);
      font-family: var(--font-mono);
      font-size: 0.875rem;
      line-height: 1.6;
      overflow: auto;
    }}
    .overlap-banner {{
      position: relative;
      padding: 0.625rem 0.875rem;
      border-radius: 8px;
      background: var(--surface);
      border: 1px solid var(--danger);
    }}
    .overlap-title {{
      display: block;
      font-weight: 700;
      font-size: 1rem;
    }}
    .overlap-collision {{
      display: block;
      margin-top: -15px;
      margin-left: 12px;
      font-weight: 700;
      font-size: 0.9375rem;
      color: var(--danger);
    }}
    .backdrop {{
      position: fixed;
      inset: 0;
      background: var(--backdrop);
      display: flex;
      align-items: center;
      justify-content: center;
      z-index: 50;
      padding: 1.5rem;
    }}
    .backdrop[hidden] {{
      display: none;
    }}
    .error-dialog {{
      width: 100%;
      max-width: 28rem;
      padding: 1.375rem;
      border-radius: 12px;
      background: var(--danger-bg);
      border: 2px solid var(--danger);
      color: var(--text);
      box-shadow: var(--shadow);
    }}
    .error-dialog h2 {{
      margin: 0 0 0.5rem 0;
      font-family: var(--font-display);
      font-size: 1.25rem;
      color: var(--danger);
    }}
    .danger-btn {{
      min-height: 44px;
      min-width: 44px;
      padding: 0.5rem 1.125rem;
      border-radius: 6px;
      border: none;
      background: var(--danger);
      color: var(--danger-text);
      font-family: inherit;
      font-size: 0.875rem;
      font-weight: 600;
      cursor: pointer;
    }}
    .spinner-card {{
      width: 100%;
      max-width: 22rem;
      padding: 1.5rem;
      border-radius: 12px;
      background: var(--surface);
      border: 1px solid var(--border-subtle);
      text-align: center;
    }}
    .spinner-card h2 {{
      margin: 0 0 0.5rem 0;
      font-family: var(--font-display);
      font-size: 1.125rem;
    }}
    @keyframes spin {{
      to {{ transform: rotate(360deg); }}
    }}
    .spinner-ring {{
      width: 36px;
      height: 36px;
      margin: 0 auto 0.75rem auto;
      border-radius: 50%;
      border: 4px solid var(--border-subtle);
      border-top-color: var(--accent);
      animation: spin 900ms linear infinite;
    }}
    .modal-clip-host {{
      position: fixed;
      top: 120px;
      right: 0;
      width: 360px;
      height: 220px;
      overflow: hidden;
      z-index: 40;
    }}
    .clipped-modal {{
      position: relative;
      right: -115px;
      width: 380px;
      padding: 1.25rem;
      border-radius: 10px;
      background: var(--surface);
      border: 2px solid var(--accent);
      box-shadow: var(--shadow);
    }}
    .clipped-modal h2 {{
      margin: 0 0 0.5rem 0;
      font-family: var(--font-display);
      font-size: 1.125rem;
    }}
    .modal-actions {{
      margin-block-start: 0.875rem;
      display: flex;
      justify-content: flex-end;
    }}
    @media (max-width: 720px) {{
      #app-shell {{
        flex-direction: column;
        height: auto;
      }}
      .sidebar {{
        width: 100%;
        border-inline-end: none;
        border-bottom: 1px solid var(--border-subtle);
      }}
      .main-pane {{
        padding: 1rem;
      }}
    }}
    @media (prefers-reduced-motion: reduce) {{
      *, *::before, *::after {{
        animation-duration: 0.01ms !important;
        animation-iteration-count: 1 !important;
        transition-duration: 0.01ms !important;
      }}
    }}
  </style>
</head>
<body>
  <div id="app-shell" class="{shell_extra_class.strip()}"{shell_inert_attr}>
    <aside class="sidebar" aria-label="{escape(cfg.app_title)} Navigation">
      <div class="brand">{escape(cfg.app_title)}</div>
      {sidebar_top_cta}
      <h2 class="section-label">{escape(cfg.sidebar_heading)}</h2>
      <ul class="item-list" aria-label="{escape(cfg.list_aria_label)}">
        {distractor_buttons_html}
      </ul>
      {sidebar_bottom_cta}
    </aside>
    <main class="main-pane">
      <header class="toolbar">
        <div class="toolbar-left">
          <h1 class="toolbar-heading">{escape(cfg.workspace_heading)}</h1>
          <span id="status-pill" class="status-pill" aria-live="polite">Ready</span>
        </div>
        <div class="toolbar-cta-wrap">
          {toolbar_cta}
        </div>
      </header>
      {header_extra_html}
      {main_body_html}
    </main>
  </div>
  {bug_overlay_html}
  <script>
    window.__deskqaTargetActivated = false;
    window.__deskqaSecondaryClicked = false;
    window.__deskqaDistractorClicked = null;{tab_script}{dialog_script}
  </script>
</body>
</html>
"""

    return AppRenderSpec(
        template_id=template_id,
        theme_id=theme_id,
        width=width,
        height=height,
        mode=mode,
        bug_category=actual_bug,
        has_bug=has_bug,
        severity=severity,
        html=html,
        target_old_id=target.old_id,
        target_old_title=target.old_title,
        target_new_id=target_id,
        target_new_title=target_title,
        target_description=target.description,
        target_ancestors=target.ancestors,
        mutation_variant=mutation_variant,
    )
