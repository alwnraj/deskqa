# `deskqa` v2 Frozen Contracts & Schemas

**Status:** Frozen for DeskQA v2 (Purely Visual, AX-Free Architecture)  
**Parity Requirement:** TypeScript Zod schemas (`packages/core/src/schema/`) and Python Pydantic v2 schemas (`packages/training/src/deskqa_train/schemas.py`) must maintain 100% strict parity on field names, types, enum values, nullability, finite float bounds, and cross-field invariants.

---

## 1. `GroundingAction` (Pure-Vision Self-Heal / Grounding Output)

```json
{
  "norm_x": 0.128,
  "norm_y": 0.224,
  "target_box": [0.016, 0.192, 0.240, 0.256],
  "reasoning": "The sidebar primary button labeled 'Create Note' matches the new-note intent."
}
```

**Exact Rules (Zod `GroundingActionSchema` & Pydantic `GroundingAction`):**
- `norm_x`: finite float (`Number.isFinite` / `math.isfinite`, `allow_inf_nan=False`) in `[0.0, 1.0]` (required)
- `norm_y`: finite float in `[0.0, 1.0]` (required)
- `target_box`: `[x1, y1, x2, y2]` (4 finite floats each in `[0.0, 1.0]` with `x1 < x2` and `y1 < y2`) or `null` (required key)
- `reasoning`: non-empty `string` (`min_length=1`) (required)
- Extra fields forbidden (`z.strictObject` / `ConfigDict(extra="forbid")`).
- Accessibility tree fields (`strategy`, `ax_index`, `pruned_ax_tree`) are removed in v2.

---

## 2. `VisualBugTriage` (Visual & State Bug Triage Output)

```json
{
  "has_bug": true,
  "bug_category": "unexpected_error_dialog",
  "severity": "blocker",
  "evidence_box": [0.22, 0.30, 0.78, 0.68],
  "reasoning": "Modal overlay displays an error message blocking export completion."
}
```

**Exact Rules (Zod `VisualBugTriageSchema` & Pydantic `VisualBugTriage`):**
- `has_bug`: `boolean` (required)
- `bug_category`: `"none" | "text_overlap" | "clipped_modal" | "stuck_spinner" | "unexpected_error_dialog" | "broken_layout_blank" | "disabled_primary_cta"`
- `severity`: `"none" | "minor" | "major" | "blocker"`
- `evidence_box`: `[x1, y1, x2, y2]` (4 finite floats each in `[0.0, 1.0]` with `x1 < x2` and `y1 < y2`) or `null`
- `reasoning`: non-empty `string` (`min_length=1`)
- **Cross-field invariants:**
  - `has_bug === false` ⇒ `bug_category === "none"` AND `severity === "none"` AND `evidence_box === null`.
  - `has_bug === true` ⇒ `bug_category !== "none"` AND `severity !== "none"`.
  - Extra fields forbidden (`z.strictObject` / `ConfigDict(extra="forbid")`).

---

## 3. `.qa.yaml` Spec Schema (`version: 2`) & `${TEST_PROFILE_DIR}` Isolation

```yaml
version: 2
name: noteflow-export
app:
  command: electron
  args: ["./fixtures/noteflow-app", "--test-profile", "${TEST_PROFILE_DIR}"]
  readinessTimeoutMs: 10000
testProfile:
  defaultDir: /tmp/noteflow-clean
  cleanBeforeRun: true
steps:
  - id: click-new-note
    action: click # click | double_click | right_click | type | hotkey | press_key | scroll | wait
    prompt: "Sidebar primary button that creates a blank note"
    delivery: background # optional: background | foreground
    match_threshold: 0.88 # optional: 0.5..1.0
    expect:
      visualStableMs: 300
      requireVisualChange: true
  - id: focus-and-type-note
    action: type
    prompt: "Main note editor text area"
    value: "Q4 Launch Plan"
  - id: click-export-pdf
    action: click
    prompt: "Export PDF button in the top toolbar"
    expect:
      visualStableMs: 300
assertions:
  - id: pdf-created
    type: file_exists
    path: "${TEST_PROFILE_DIR}/q4-plan.pdf"
  - id: pdf-nonempty
    type: file_size_min_bytes
    path: "${TEST_PROFILE_DIR}/q4-plan.pdf"
    min_bytes: 1024
  - id: app-healthy
    type: process_alive
    no_stderr_patterns: ["Uncaught Exception", "FATAL:", "UnhandledPromiseRejection"]
  - id: no-visual-bugs
    type: visual_check
    fail_on_severity: ["major", "blocker"] # visual_check never overrides a failed deterministic assertion
```

- **Direct Electron Launch (No `npx`, No AX flags):** `app.command: "electron"` resolves the native Electron binary directly without injecting `--force-renderer-accessibility`.
- **Optional `hint_box`:** `[x1, y1, x2, y2]` captured during visual recording (`deskqa record`).
- **`${TEST_PROFILE_DIR}` Isolation:** CLI `--test-profile <dir>` overrides `testProfile.defaultDir` and clears/recreates it when `cleanBeforeRun !== false`.

---

## 4. `.qa-cache/<suite-slug>.lock.json` (`version: 2`) & Visual Patch Matching

```json
{
  "version": 2,
  "suite": "noteflow-export",
  "updatedAt": "2026-12-29T06:00:00.000Z",
  "steps": {
    "click-new-note": {
      "strategy": "visual_anchor",
      "delivery": "background",
      "anchor": {
        "norm_x": 0.128,
        "norm_y": 0.142,
        "target_box": [0.016, 0.108, 0.24, 0.176],
        "patch_relpath": ".qa-cache/noteflow-export/patches/click-new-note.png",
        "recorded_window_size": { "width": 1024, "height": 720 },
        "match_threshold": 0.88
      },
      "updatedAt": "2026-12-29T06:00:00.000Z"
    }
  }
}
```

**3-Tier Pure-Vision Execution Waterfall:**
1. **Tier 1 (`visual_anchor`, 0 LLM calls):** ZNCC correlation around cached `(norm_x, norm_y)` (`±8px` jitter tolerance). Accept when `score >= match_threshold` (default `0.88`).
2. **Tier 2 (`visual_search`, 0 LLM calls):** Window-wide coarse-to-fine ZNCC (`stride=4` → `stride=1`) scaled by window size ratio, with Non-Maximum Suppression (`radius=16px`). Accept only if `topScore >= match_threshold` AND `(topScore - runnerUpScore) >= 0.08`. Survives pure layout shifts; cleanly misses renamed/restyled controls.
3. **Tier 3 (`vlm_visual`):** Pure-vision VLM grounding sending the full window screenshot (plus optional previous cropped patch image) and returning strict `{ norm_x, norm_y, target_box, reasoning }`. Forbidden in `replay_strict`.

---

## 5. Run Modes, `.patch.json` (`version: 2`), `.qa-runs/<run_id>/` & Traces

### 5.1 Canonical Run Modes
- `discover | replay_strict | replay_with_heal | auto_apply`
- Aliases: `strict` → `replay_strict`, `draft_patch` → `replay_with_heal`.

### 5.2 `.patch.json` (`version: 2`)
Written to `.qa-runs/<run_id>/<suite>.patch.json` on Tier-3 self-heal in `replay_with_heal` / `draft_patch`:
- `patches[]`: `{ step_id, old_anchor?, new_anchor, old_patch_relpath?, new_patch_relpath, strategy, vlm_reasoning }`.
- `deskqa approve <run_id>` copies `new_patch_relpath` into `.qa-cache/<suite>/patches/<step_id>.png` and promotes `new_anchor` into `.qa-cache/<suite>.lock.json`.

### 5.3 `.qa-runs/<run_id>/` Evidence Bundle
- `summary.json`: strictly `<= 1800` chars pretty-printed (`< 500` tokens) with `{ run_id, suite, mode, status, exit_code, duration_ms, llm_calls, vlm_base_url, vlm_model, tiers_used, steps, assertions, visual_bug, patch_path, report_path }`.
- `timeline.json` (`version: 2`): per-step `{ step_id, action, prompt?, tier, ok, duration_ms, match_score, clicked_norm_x, clicked_norm_y, target_box, before_screenshot, after_screenshot, annotated_screenshot, reasoning }`.
- `report.html`: self-contained visual HTML report (embedded PNGs, Before/After/Annotated toggles, crosshairs, bug box, Old vs. Healed patch diff, assertions, stderr tail).
- `events.ndjson`: ordered lifecycle events (`run_started`, `app_launched`, `window_discovered`, `tier1_miss`, `tier2_miss`, `vlm_call`, `step_completed`/`step_failed`, `trace_recorded`, `cache_written`, `patch_written`, `report_written`, `run_error`, `run_finished`).
- `screenshots/`: `sharp`-annotated PNGs plus per-step `before`, `after`, and `annotated` captures.
- `patches/`: `{step_id}-old.png` and `{step_id}-new.png` captured during Tier-3 self-heal.
- `app-stderr.log`: bounded 64 KiB stderr ring buffer.

### 5.4 `.qa-traces/<run_id>/` & `datasets/live_traces.jsonl` (`version: 2`)
- Records `{ step_id, instruction, screenshot_relpath, target_norm_box?, grounding_action, verified_by_assertions }` (no `pruned_ax_tree`).
- `deskqa train export` exports only `verified_by_assertions === true` steps and recursively scrubs `os.userInfo().username`, `os.homedir()`, `/Users/<name>`, and `C:\Users\<name>`.
