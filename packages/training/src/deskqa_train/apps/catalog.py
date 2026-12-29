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
    bg: str
    sidebar_bg: str
    surface: str
    surface_alt: str
    border: str
    text: str
    muted: str
    accent: str
    accent_text: str
    danger: str
    danger_bg: str
    font_size: str
    padding: str


THEME_PALETTES: dict[ThemeId, ThemePalette] = {
    "light_classic": ThemePalette(
        bg="#f4f6f9",
        sidebar_bg="#e9edf2",
        surface="#ffffff",
        surface_alt="#f8fafc",
        border="#cbd5e1",
        text="#0f172a",
        muted="#475569",
        accent="#2563eb",
        accent_text="#ffffff",
        danger="#dc2626",
        danger_bg="#fef2f2",
        font_size="14px",
        padding="16px",
    ),
    "dark_compact": ThemePalette(
        bg="#0f172a",
        sidebar_bg="#1e293b",
        surface="#172033",
        surface_alt="#233046",
        border="#334155",
        text="#f1f5f9",
        muted="#94a3b8",
        accent="#38bdf8",
        accent_text="#082f49",
        danger="#f87171",
        danger_bg="#3b1219",
        font_size="13px",
        padding="12px",
    ),
    "high_contrast": ThemePalette(
        bg="#000000",
        sidebar_bg="#0a0a0a",
        surface="#111111",
        surface_alt="#1a1a1a",
        border="#ffffff",
        text="#ffffff",
        muted="#e5e5e5",
        accent="#facc15",
        accent_text="#000000",
        danger="#ff4d4f",
        danger_bg="#2b0000",
        font_size="15px",
        padding="18px",
    ),
    "warm_paper": ThemePalette(
        bg="#f7f3eb",
        sidebar_bg="#ede5d8",
        surface="#fffdf8",
        surface_alt="#f3ece0",
        border="#d6cbb8",
        text="#2d261e",
        muted="#6b5f50",
        accent="#b45309",
        accent_text="#ffffff",
        danger="#b91c1c",
        danger_bg="#fdf2f2",
        font_size="14px",
        padding="16px",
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
    sidebar_heading: str
    list_aria_label: str
    distractor_items: tuple[str, ...]
    primary: TargetDef
    secondary: TargetDef
    editor_label: str
    sample_body: str
    error_title: str
    error_body: str


TEMPLATE_CONFIGS: dict[TemplateId, TemplateConfig] = {
    "notes_app": TemplateConfig(
        template_id="notes_app",
        app_title="MemoBook",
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
        sample_body="Quarterly engineering priorities:\n- Reduce cold-start latency\n- Ship automated layout checks",
        error_title="Sync Interrupted: Storage Quota Exceeded",
        error_body="Unable to commit workspace snapshot because local storage reached its configured limit.",
    ),
    "settings_app": TemplateConfig(
        template_id="settings_app",
        app_title="PrefsStudio",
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
        sample_body='{\n  "telemetry": false,\n  "autoSaveIntervalMs": 1500\n}',
        error_title="Write Blocked: Read-Only Profile",
        error_body="Configuration directory is locked by an external administrator policy.",
    ),
    "invoice_app": TemplateConfig(
        template_id="invoice_app",
        app_title="LedgerFlow",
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
        sample_body="Net-30 settlement terms.\nIncludes platform onboarding and QA verification hours.",
        error_title="Submission Halted: Tax Service Unreachable",
        error_body="Ledger gateway timed out while validating regional tax rates.",
    ),
    "workspace_app": TemplateConfig(
        template_id="workspace_app",
        app_title="TabForge",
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

    # Distractor list items (always inside role="list" so AX ancestor is AXWebArea>AXList)
    distractors = list(cfg.distractor_items)
    if mode == "self_heal" and mutation_variant % 2 == 1:
        distractors = list(reversed(distractors)) + ["Archived Item"]

    distractor_buttons_html = "\n".join(
        f'<button type="button" class="list-item-btn" '
        f'id="item-{i}" aria-label="{escape(item)}" '
        f'onclick="window.__deskqaDistractorClicked = \'{escape(item)}\'">'
        f"{escape(item)}</button>"
        for i, item in enumerate(distractors)
    )

    # Determine layout placement for self-heal mutations (shifts button position by 70-180px)
    shift_px = 70 + (mutation_variant % 3) * 45
    sidebar_cta_at_bottom = mode == "self_heal" and (mutation_variant % 2 == 1)

    target_disabled_attr = (
        "disabled aria-disabled=\"true\" data-bug-target=\"true\""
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

    # Assign placement depending on target_key & mutation_variant
    if target_key == "primary":
        sidebar_cta = primary_cta_html
        toolbar_cta = other_cta_html
    else:
        sidebar_cta = other_cta_html
        toolbar_cta = primary_cta_html

    sidebar_top_cta = "" if sidebar_cta_at_bottom else f'<div class="cta-wrap" style="margin-top:{shift_px if mode == "self_heal" else 0}px">{sidebar_cta}</div>'
    sidebar_bottom_cta = f'<div class="cta-wrap" style="margin-top:auto">{sidebar_cta}</div>' if sidebar_cta_at_bottom else ""

    toolbar_shift = shift_px if (mode == "self_heal" and target_key == "secondary") else 0

    # Bug overlays / defects
    bug_overlay_html = ""
    header_extra_html = ""
    app_visibility_style = ""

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
                '<div class="clipped-modal" role="dialog" aria-label="Export Settings" data-bug-target="true">'
                "<h3>Workspace Preferences Dialog</h3>"
                "<p>Configure advanced serialization options, destination directories, and retention limits for automated runs.</p>"
                '<div class="modal-actions"><button type="button" class="primary-cta">Confirm Settings</button></div>'
                "</div>"
                "</div>"
            )
        elif actual_bug == "stuck_spinner":
            bug_overlay_html = (
                '<div class="backdrop">'
                '<div class="spinner-card" role="status" aria-label="Loading Workspace" data-bug-target="true">'
                '<div class="spinner-ring"></div>'
                "<h3>Loading Workspace...</h3>"
                "<p>Operation stalled for 45s. Waiting for background index.</p>"
                "</div>"
                "</div>"
            )
        elif actual_bug == "unexpected_error_dialog":
            bug_overlay_html = (
                '<div class="backdrop">'
                '<div class="error-dialog" role="alertdialog" aria-label="Error Dialog" data-bug-target="true">'
                f"<h3>{escape(cfg.error_title)}</h3>"
                f"<p>{escape(cfg.error_body)}</p>"
                '<div class="modal-actions">'
                '<button type="button" class="danger-btn" id="dismiss-err-btn" aria-label="Dismiss Error">Dismiss</button>'
                "</div>"
                "</div>"
                "</div>"
            )
        elif actual_bug == "broken_layout_blank":
            app_visibility_style = "opacity: 0; visibility: hidden;"

    # Main content body per template for realistic visual diversity
    if template_id == "invoice_app":
        main_body_html = (
            '<div class="ledger-table">'
            '<div class="ledger-row ledger-head"><span>Description</span><span>Hours</span><span>Amount</span></div>'
            '<div class="ledger-row"><span>Platform Engineering</span><span>40</span><span>$6,000.00</span></div>'
            '<div class="ledger-row"><span>Automated QA Suite</span><span>16</span><span>$2,400.00</span></div>'
            "</div>"
            f'<textarea id="main-editor" class="editor-area" aria-label="{escape(cfg.editor_label)}">{escape(cfg.sample_body)}</textarea>'
        )
    elif template_id == "settings_app":
        main_body_html = (
            '<div class="prefs-card">'
            '<label class="pref-row"><span>Enable live layout verification</span><input type="checkbox" checked aria-label="Enable live layout verification" /></label>'
            '<label class="pref-row"><span>Hardware acceleration</span><input type="checkbox" checked aria-label="Hardware acceleration" /></label>'
            "</div>"
            f'<textarea id="main-editor" class="editor-area" aria-label="{escape(cfg.editor_label)}">{escape(cfg.sample_body)}</textarea>'
        )
    elif template_id == "workspace_app":
        main_body_html = (
            '<div class="tab-strip" role="tablist" aria-label="Open Views">'
            '<button type="button" role="tab" class="tab-pill active" aria-selected="true">Primary Canvas</button>'
            '<button type="button" role="tab" class="tab-pill" aria-selected="false">Diff Inspector</button>'
            "</div>"
            f'<textarea id="main-editor" class="editor-area" aria-label="{escape(cfg.editor_label)}">{escape(cfg.sample_body)}</textarea>'
        )
    else:
        main_body_html = (
            f'<textarea id="main-editor" class="editor-area" aria-label="{escape(cfg.editor_label)}">{escape(cfg.sample_body)}</textarea>'
        )

    html = f"""<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>{escape(cfg.app_title)}</title>
  <style>
    * {{ box-sizing: border-box; }}
    html, body {{
      margin: 0;
      padding: 0;
      width: 100%;
      height: 100%;
      background: {pal.bg};
      color: {pal.text};
      font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", "Helvetica Neue", sans-serif;
      font-size: {pal.font_size};
      overflow: hidden;
    }}
    #app-shell {{
      display: flex;
      width: 100%;
      height: 100%;
      {app_visibility_style}
    }}
    .sidebar {{
      width: 260px;
      background: {pal.sidebar_bg};
      border-right: 1px solid {pal.border};
      padding: {pal.padding};
      display: flex;
      flex-direction: column;
      gap: 12px;
      flex-shrink: 0;
    }}
    .brand {{
      font-size: 18px;
      font-weight: 700;
      letter-spacing: -0.02em;
    }}
    .section-label {{
      font-size: 11px;
      font-weight: 700;
      color: {pal.muted};
      letter-spacing: 0.08em;
      margin-top: 6px;
    }}
    .item-list {{
      display: flex;
      flex-direction: column;
      gap: 6px;
    }}
    .list-item-btn {{
      text-align: left;
      padding: 9px 11px;
      border-radius: 7px;
      border: 1px solid {pal.border};
      background: {pal.surface_alt};
      color: {pal.text};
      cursor: pointer;
      font-size: 13px;
    }}
    .main-pane {{
      flex: 1;
      display: flex;
      flex-direction: column;
      padding: 20px 24px;
      gap: 16px;
      min-width: 0;
    }}
    .toolbar {{
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      padding-bottom: 12px;
      border-bottom: 1px solid {pal.border};
    }}
    .toolbar-left {{
      display: flex;
      align-items: center;
      gap: 10px;
    }}
    .status-pill {{
      font-size: 12px;
      padding: 3px 9px;
      border-radius: 999px;
      border: 1px solid {pal.border};
      background: {pal.surface_alt};
      color: {pal.muted};
    }}
    .primary-cta {{
      width: 100%;
      padding: 10px 14px;
      border-radius: 8px;
      border: none;
      background: {pal.accent};
      color: {pal.accent_text};
      font-weight: 600;
      font-size: 14px;
      cursor: pointer;
    }}
    .primary-cta:disabled {{
      opacity: 0.35;
      cursor: not-allowed;
      filter: grayscale(60%);
    }}
    .secondary-cta {{
      padding: 9px 15px;
      border-radius: 8px;
      border: 1px solid {pal.border};
      background: {pal.surface};
      color: {pal.text};
      font-weight: 600;
      font-size: 13px;
      cursor: pointer;
    }}
    .toolbar .primary-cta {{
      width: auto;
    }}
    .editor-area {{
      flex: 1;
      width: 100%;
      padding: 14px;
      border-radius: 10px;
      border: 1px solid {pal.border};
      background: {pal.surface};
      color: {pal.text};
      font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
      font-size: 13px;
      resize: none;
      line-height: 1.5;
    }}
    .ledger-table {{
      border: 1px solid {pal.border};
      border-radius: 8px;
      background: {pal.surface};
      overflow: hidden;
    }}
    .ledger-row {{
      display: grid;
      grid-template-columns: 1fr 80px 120px;
      padding: 9px 12px;
      border-top: 1px solid {pal.border};
      font-size: 13px;
    }}
    .ledger-head {{
      border-top: none;
      font-weight: 700;
      background: {pal.surface_alt};
    }}
    .prefs-card {{
      display: flex;
      flex-direction: column;
      gap: 8px;
      padding: 12px;
      border: 1px solid {pal.border};
      border-radius: 8px;
      background: {pal.surface};
    }}
    .pref-row {{
      display: flex;
      justify-content: space-between;
      align-items: center;
      font-size: 13px;
    }}
    .tab-strip {{
      display: flex;
      gap: 8px;
    }}
    .tab-pill {{
      padding: 7px 12px;
      border-radius: 6px;
      border: 1px solid {pal.border};
      background: {pal.surface_alt};
      color: {pal.text};
      font-size: 13px;
    }}
    .tab-pill.active {{
      border-color: {pal.accent};
      font-weight: 700;
    }}
    .overlap-banner {{
      position: relative;
      padding: 10px 14px;
      border-radius: 8px;
      background: {pal.surface};
      border: 1px solid {pal.danger};
    }}
    .overlap-title {{
      display: block;
      font-weight: 700;
      font-size: 16px;
    }}
    .overlap-collision {{
      display: block;
      margin-top: -15px;
      margin-left: 12px;
      font-weight: 700;
      font-size: 15px;
      color: {pal.danger};
    }}
    .backdrop {{
      position: fixed;
      inset: 0;
      background: rgba(0, 0, 0, 0.52);
      display: flex;
      align-items: center;
      justify-content: center;
      z-index: 50;
    }}
    .error-dialog {{
      width: 440px;
      padding: 22px;
      border-radius: 12px;
      background: {pal.danger_bg};
      border: 2px solid {pal.danger};
      color: {pal.text};
      box-shadow: 0 20px 45px rgba(0,0,0,0.35);
    }}
    .error-dialog h3 {{
      margin: 0 0 8px 0;
      color: {pal.danger};
    }}
    .danger-btn {{
      padding: 8px 16px;
      border-radius: 6px;
      border: none;
      background: {pal.danger};
      color: #ffffff;
      font-weight: 600;
    }}
    .spinner-card {{
      width: 340px;
      padding: 24px;
      border-radius: 12px;
      background: {pal.surface};
      border: 1px solid {pal.border};
      text-align: center;
    }}
    .spinner-ring {{
      width: 36px;
      height: 36px;
      margin: 0 auto 12px auto;
      border-radius: 50%;
      border: 4px solid {pal.border};
      border-top-color: {pal.accent};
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
      padding: 20px;
      border-radius: 10px;
      background: {pal.surface};
      border: 2px solid {pal.accent};
      box-shadow: 0 12px 32px rgba(0,0,0,0.28);
    }}
    .modal-actions {{
      margin-top: 14px;
      display: flex;
      justify-content: flex-end;
    }}
  </style>
</head>
<body>
  <div id="app-shell">
    <aside class="sidebar">
      <div class="brand">{escape(cfg.app_title)}</div>
      {sidebar_top_cta}
      <div class="section-label">{escape(cfg.sidebar_heading)}</div>
      <div class="item-list" role="list" aria-label="{escape(cfg.list_aria_label)}">
        {distractor_buttons_html}
      </div>
      {sidebar_bottom_cta}
    </aside>
    <main class="main-pane">
      <header class="toolbar">
        <div class="toolbar-left">
          <h1 style="margin:0;font-size:16px;">Active Workspace</h1>
          <span id="status-pill" class="status-pill">Ready</span>
        </div>
        <div style="margin-right:{toolbar_shift}px;">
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
    window.__deskqaDistractorClicked = null;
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
