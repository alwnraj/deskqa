# `deskqa` Frozen Contracts & Schemas

**Status:** Frozen for Milestones 1–6  
**Parity Requirement:** TypeScript Zod schemas (`packages/core/src/schema/`) and Python Pydantic v2 schemas (`packages/training/src/deskqa_train/schemas.py`) must maintain 100% strict parity on field names, types, enum values, nullability, finite float bounds, and cross-field invariants.

---

## 1. `GroundingAction` (Self-Heal Output)

```json
{
  "strategy": "ax_index",
  "ax_index": 12,
  "norm_x": null,
  "norm_y": null,
  "reasoning": "Button labeled 'Create Note' at index 12 matches the target role and position."
}
```

**Exact Rules (Zod `GroundingActionSchema` & Pydantic `GroundingAction`):**
- `strategy`: literal `"ax_index" | "pixel"` (required)
- `ax_index`: `integer >= 0` or `null`
- `norm_x`: finite float (`.finite()` in Zod; `allow_inf_nan=False` + `math.isfinite` in Pydantic) in `[0.0, 1.0]` or `null`
- `norm_y`: finite float in `[0.0, 1.0]` or `null`
- `reasoning`: non-empty `string` (`min_length=1`)
- **Cross-field invariants:**
  - `strategy === "ax_index"` ⇒ `ax_index !== null` (integer `>= 0`) AND `norm_x === null` AND `norm_y === null`.
  - `strategy === "pixel"` ⇒ `ax_index === null` AND `norm_x !== null` AND `norm_y !== null` (both finite in `[0.0, 1.0]`).
  - Extra fields forbidden (`z.strictObject` / `ConfigDict(extra="forbid")`).

---

## 2. `VisualBugTriage` (Visual & State Bug Triage Output)

```json
{
  "has_bug": true,
  "bug_category": "unexpected_error_dialog",
  "severity": "blocker",
  "evidence_box": [0.22, 0.30, 0.78, 0.68],
  "reasoning": "Modal overlay displays 'Export Failed: Disk Error' blocking export completion."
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

## 3. `.qa.yaml` Spec Schema & `${TEST_PROFILE_DIR}` Isolation

```yaml
version: 1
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
    target:
      role: AXButton
      title: New Note
      identifier: new-note-btn
      ancestor_roles: [AXGroup, AXWebArea]
      sibling_index_hint: 0
      description: "Sidebar button that creates a blank note"
    delivery: background # optional: background | foreground
    allowPixelFallback: false # default false when target has AX identity
    expect:
      axStableMs: 300
  - id: focus-and-type-note
    action: type
    target:
      role: AXTextArea
      title: Note Editor
      description: "Main note text area"
    value: "Q4 Launch Plan"
  - id: click-export-pdf
    action: click
    target:
      role: AXButton
      title: Export PDF
      description: "Button that exports the current note to PDF"
    expect:
      axStableMs: 300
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

- **Direct Electron Launch (No `npx`):** `app.command: "electron"` resolves the actual Electron binary directly (via `node_modules/.bin/electron` or `createRequire` `electron` package executable path) — never `npx electron`.
- **`${TEST_PROFILE_DIR}` Isolation:** CLI `--test-profile <dir>` overrides `testProfile.defaultDir`. When `cleanBeforeRun !== false` (default `true`), the runner clears/recreates the resolved `${TEST_PROFILE_DIR}` directory before launching the app so prior run outputs cannot contaminate subsequent `replay_strict` or `--inject-bug` assertions.
- **Extra App Args:** CLI `--app-args "<args>"` / `--app-arg <arg>` appends flags to `app.args`.

---

## 4. `.qa-cache/<suite-slug>.lock.json` & Fingerprint Scoring

```json
{
  "version": 1,
  "suite": "noteflow-export",
  "updatedAt": "2026-12-28T02:10:00.000Z",
  "steps": {
    "click-new-note": {
      "strategy": "element_background",
      "fingerprint": {
        "identifier": "new-note-btn",
        "role": "AXButton",
        "title": "New Note",
        "ancestor_roles": ["AXGroup", "AXWebArea"],
        "sibling_index_hint": 0
      },
      "pixelHint": { "norm_x": 0.12, "norm_y": 0.18 },
      "updatedAt": "2026-12-28T02:10:00.000Z"
    }
  }
}
```

**Exact Deterministic Candidate Scoring (`packages/core/src/cache/fingerprint.ts`):**
1. `identifier` match (`fp.identifier && el.automationId && el.automationId === fp.identifier`): **+100**
2. Exact `role` + exact `title` (`el.role === fp.role && el.label === fp.title` when `fp.title` non-empty): **+80**
3. Else exact `role` + case-insensitive/substring `title` (`el.role === fp.role` and `el.label` contains `fp.title` or vice versa case-insensitively): **+50**
4. `ancestor_roles` tail match: `Math.round(20 * (matchedTail / Math.max(1, fp.ancestor_roles.length)))` (**0..+20**)
5. `sibling_index_hint` match (`fp.sibling_index_hint !== undefined && elSiblingIndex === fp.sibling_index_hint`): **+10**
- **Acceptance Gate:** Accept `candidates[0]` **only if** `topScore >= 85` AND `(topScore - secondScore) >= 15` (`secondScore = 0` if `< 2` candidates).

---

## 5. Run Modes, `.patch.json`, `.qa-runs/<run_id>/`, `.qa-traces/<run_id>/` & Export Schema

### 5.1 Canonical Run Modes
- `discover | replay_strict | replay_with_heal | auto_apply`
- Required CLI/MCP aliases: `strict` → `replay_strict`, `draft_patch` → `replay_with_heal`.

### 5.2 `.patch.json`
Written to `.qa-runs/<run_id>/<suite>.patch.json` on Tier-3 self-heal in `replay_with_heal` / `draft_patch`:
```json
{
  "version": 1,
  "run_id": "...",
  "suite": "noteflow-export",
  "cache_path": ".qa-cache/noteflow-export.lock.json",
  "status": "pending",
  "patches": [
    {
      "step_id": "click-new-note",
      "old_fingerprint": {
        "identifier": "new-note-btn",
        "role": "AXButton",
        "title": "New Note",
        "ancestor_roles": ["AXGroup", "AXWebArea"],
        "sibling_index_hint": 0
      },
      "new_fingerprint": {
        "identifier": "create-note-btn",
        "role": "AXButton",
        "title": "Create Note",
        "ancestor_roles": ["AXGroup", "AXWebArea"],
        "sibling_index_hint": 1
      },
      "new_pixel_hint": { "norm_x": 0.14, "norm_y": 0.29 },
      "strategy": "element_background",
      "vlm_reasoning": "..."
    }
  ]
}
```

### 5.3 `.qa-runs/<run_id>/` Evidence Bundle
- `events.ndjson`: ordered JSON lines for lifecycle, step tiers, retries, VLM calls, and assertions:
  - `vlm_call`: emitted whenever Tier-3 grounding (`purpose: "grounding"`, `step_id`) or visual check (`purpose: "visual_check"`, `assertion_id`) attempts a VLM request (`ok: boolean`, `vlm_base_url: string | null`, `vlm_model: string | null`).
  - `run_finished`: `{ ts, type: "run_finished", status, exit_code, llm_calls, vlm_base_url, vlm_model }`.
- `summary.json`: strictly **`< 500` tokens** (`<= 1800` chars pretty-printed on disk) with `{ run_id, suite, mode, status, exit_code, duration_ms, llm_calls, vlm_base_url, vlm_model, tiers_used, steps: [{ id, tier, ok }], assertions: [{ id, type, ok, detail }], visual_bug: VisualBugTriage | null, patch_path: string | null }`.
  - `exit_code`: integer `>= 0` (`0` when `status === "passed"`, `1` when `"failed"` or `"error"`).
  - `vlm_base_url`, `vlm_model`: `null` when `llm_calls === 0` (e.g. `replay_strict`); otherwise the resolved VLM endpoint base URL and model ID.
- `screenshots/`: `sharp`-annotated PNGs (colored bbox + step/severity label) for failed, healed, and visual-bug-triaged steps.
- `ax-snapshot-<step_id>.json`: pruned AX element snapshot for failed/healed steps.
- `app-stderr.log`: bounded stderr ring buffer captured from child app process.

### 5.4 `.qa-traces/<run_id>/` (`--record-trace`)
- `trace.json` + PNG screenshots capturing each Discovery/Self-Heal step (`step_id`, `instruction`, `pruned_ax_tree`, `screenshot_relpath`, `grounding_action`, `verified_by_assertions: boolean`).

### 5.5 `deskqa train export --out datasets/live_traces.jsonl` Schema & Sanitization
- Exports **only** steps where `verified_by_assertions === true`.
- Exact JSONL record shape:
```json
{
  "id": "live-<run_id>-<step_id>",
  "task_type": "self_heal",
  "template_id": "live_trace_replay",
  "theme_id": "<suite_slug>",
  "screenshot_path": "<absolute_or_repo_relative_png_path>",
  "instruction": "<sanitized target description/instruction>",
  "pruned_ax_tree": "<sanitized numbered pruned AX tree text>",
  "grounding_action": {
    "strategy": "ax_index",
    "ax_index": 3,
    "norm_x": null,
    "norm_y": null,
    "reasoning": "..."
  },
  "verified_by_assertions": true
}
```
- **Sanitization Rule:** Before writing `live_traces.jsonl`, recursively scrub `os.userInfo().username`, `os.homedir()`, and regex `/Users\/[^/\\\s"']+/g` → `/home/user` across **every** string field (`instruction`, `pruned_ax_tree`, `grounding_action.reasoning`, paths, etc.).
