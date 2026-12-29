# `deskqa` v2 Ground Truth Reference

This document records the verified architecture, workspace packages, schemas, CLI/MCP interfaces, Python training/evaluation pipeline, test commands, and live E2E verification results for **DeskQA v2** (purely visual, strictly AX-free). All paths in this file are repo-relative.

---

## 1. Verified Workspace Packages & Dependency Versions

Root workspace configuration (`package.json`, `pnpm-workspace.yaml`):
- **Monorepo:** `deskqa-monorepo` (`pnpm@12.30.1`, Node `>=20.0.0`)
- **Workspace globs:** `packages/*`, `fixtures/*`
- **`allowBuilds`:** `electron`, `sharp`, `esbuild`, `@trycua/cua-driver`

| Package | Path | Version | Key Runtime Dependencies | Key Dev Dependencies |
| --- | --- | --- | --- | --- |
| `@deskqa/core` | `packages/core/package.json` | `0.1.0` | `@trycua/cua-driver` (`0.79.3`), `sharp` (`^0.33.5`), `yaml` (`^2.7.0`), `zod` (`^3.24.2`) | `@types/node` (`^22.10.0`), `typescript` (`^5.7.3`), `vitest` (`^2.1.8`) |
| `@deskqa/mcp` | `packages/mcp/package.json` | `0.1.0` | `@deskqa/core` (`workspace:*`), `@modelcontextprotocol/sdk` (`^1.11.0`), `zod` (`^3.24.2`) | `@types/node` (`^22.10.0`), `typescript` (`^5.7.3`), `vitest` (`^2.1.8`) |
| `@deskqa/cli` | `packages/cli/package.json` | `0.1.0` (CLI `--version` `0.2.0`) | `@deskqa/core` (`workspace:*`), `@deskqa/mcp` (`workspace:*`), `commander` (`^12.1.0`) | `@types/node` (`^22.10.0`), `typescript` (`^5.7.3`), `vitest` (`^2.1.8`) |
| `@deskqa/fixture-noteflow` | `fixtures/noteflow-app/package.json` | `0.1.0` | `electron` (`45.8.2`) | — |
| `deskqa-train` | `packages/training/pyproject.toml` | `0.1.0` (`__version__` `0.2.0`) | `cua-bench==0.4.51`, `playwright==1.66.1`, `pydantic>=2.7,<3.0`, `pillow>=10.0`, `openai>=1.50.0`, `mlx-vlm==0.8.6` (`darwin` + `arm64`) | `pytest>=8.0`; optional `[cuda]`: `torch>=2.4`, `transformers>=4.45`, `peft>=0.13`, `accelerate>=1.0` |

Note: `@deskqa/core` re-exports `ActionEffect`, `ActionRoute`, `ClickButton`, `type CuaDriverLike`, and `stringifyYaml` so `@deskqa/cli` stays clean under strict `pnpm` isolation. Python environment requires `>=3.12,<3.14` (`--python 3.13`).

---

## 2. Pure-Vision Architecture, `cua-driver` Findings & Frozen Contracts

Full schema parity rules are specified in `contracts/schemas.md` and enforced identically by TypeScript Zod schemas (`packages/core/src/schema/`) and Python Pydantic v2 models (`packages/training/src/deskqa_train/schemas.py`).

### 2.1 Zero Accessibility Trees & Verified `cua-driver` (`0.79.3`) Contract

- `DriverAdapter` (`packages/core/src/driver/adapter.ts`) always requests `includeAccessibilityTree: false` and `includeScreenshot: true`.
- `packages/core/src/driver/ax-pruner.ts`, `packages/core/src/cache/fingerprint.ts`, and `--force-renderer-accessibility` injection were deleted in v2.
- **Verified macOS `cua-driver` contract finding:** `getWindowState()` returns `snapshotId: "s00000001"`, which is **not** a `capture_id`. Passing it to `ClickPosition.CapturedCoordinates` fails with `DriverError.Tool { errorCode: "capture_id_invalid" }`. `clickNormalizedPixel` uses `ClickPosition.Coordinates.new({ x, y })` in **screenshot pixel space** (`Math.round(normX * screenshotWidth)`, `Math.round(normY * screenshotHeight)`) with `InputDeliveryMode.Background`, `ClickButton`, and `count`.
- `formatDriverError(err)` unwraps UniFFI `DriverError.inner.{tool, errorCode, message}` so `events.ndjson` and `timeline.json` never emit opaque `"DriverError.Tool"` strings.
- **Double-typing guard:** `typeTextAtNormalizedPixel` checks both `computeRegionMad` (`>= 0.5`) and full-frame `computeFrameMad` (`>= 0.15`) before escalating `ActionEffect.Unverifiable` background typing to `Foreground`.
- **macOS host TCC permissions:** Even without reading target-app AX trees, macOS requires **Accessibility** and **Screen & System Audio Recording** granted to the responsible host app (Terminal, iTerm2, Ghostty, VS Code, or Cursor) for `CGEventPost` and window capture.

### 2.2 Three-Tier Visual Execution (`packages/core/src/runner/run-suite.ts`)

1. **Tier 1 — `visual_anchor` (0 LLM calls):**
   - Native-resolution local ROI ZNCC (`matchPatchAtAnchor` in `packages/core/src/vision/patch-matcher.ts`, `±8px` jitter window, zero downscaling to avoid subpixel aliasing on thin UI borders). Checks exact cached offset first (fast-path break when `score >= 0.995`). Rejects flat/solid patches (`norm < 1e-6`).
   - Verified on live `1365×960` NoteFlow captures: `ZNCC = 1.0000` on all 3 steps (vs. `0.7112` when downscaled to `640px`).
2. **Tier 2 — `visual_search` (0 LLM calls):**
   - Window-wide coarse-to-fine ZNCC (`stride=4` → `stride=1`) scaled by window ratio with Non-Maximum Suppression (`radius=16px`) and ambiguity margin guard (`0.08`), followed by native-resolution `±4px` verification on the top 2 peaks when `scale < 1`.
3. **Tier 3 — `vlm_visual`:**
   - Pure-vision grounding via `VlmClient.groundVisualTarget` sending the full window screenshot (plus optional previous cropped patch PNG) and returning strict `{ norm_x, norm_y, target_box, reasoning }`. Forbidden in `replay_strict`.
   - Emits v2 `.patch.json` and `patches/{step}-old.png` / `{step}-new.png` in `replay_with_heal` (`draft_patch`). `deskqa approve <runId>` copies `{step}-new.png` into `.qa-cache/<suite>/patches/<step>.png` and promotes `new_anchor`.

### 2.3 Frozen Schemas (`contracts/schemas.md`)

- **`GroundingAction`** (`z.strictObject` / `ConfigDict(extra="forbid", allow_inf_nan=False)`):
  - `norm_x`, `norm_y`: finite floats in `[0.0, 1.0]`
  - `target_box`: `[x1, y1, x2, y2]` finite floats in `[0.0, 1.0]` with `x1 < x2` and `y1 < y2`, or `null`
  - `reasoning`: non-empty string
- **`VisualBugTriage`**: identical strict v2 contract (`has_bug`, `bug_category`, `severity`, `evidence_box`, `reasoning`).
- **`.qa.yaml` (`version: 2`):** `prompt`, optional `hint_box` and `match_threshold`, `expect: { visualStableMs?, timeoutMs?, titleContains?, requireVisualChange? }`.
- **`.qa-cache/<suite>.lock.json` (`version: 2`)** & **`.qa-runs/<run_id>/`**:
  - `summary.json` (`<= 1800` chars pretty-printed, includes `report_path`)
  - `timeline.json` (`version: 2`, `{ version, run_id, suite, mode, steps[] }`)
  - `report.html` (self-contained HTML report with inline base64 PNGs, Warm Ink & Parchment light/dark tokens, Before/After/Annotated toggles, bug overlay, Old vs. Healed patch diff, assertions, stderr tail)
  - `events.ndjson`, `screenshots/`, `patches/`, `app-stderr.log`
- **`.qa-traces/<run_id>/` (`version: 2`):** Drops `pruned_ax_tree`, exports optional `target_norm_box`, scrubs usernames and home paths.

---

## 3. Verified CLI Subcommands & MCP Tools

### 3.1 CLI (`packages/cli/src/bin.ts`, `0.2.0`)

`record <target>` (zero-build HTML canvas on `127.0.0.1:4173`), `open [runId]`, `inspect <target>`, `discover <qaYaml>`, `run <qaYaml>`, `approve <runId>`, `train export`, `serve-specialist`, `eval`, `mcp`.

### 3.2 MCP Server (`packages/mcp/src/server.ts`, `0.2.0`)

Stdio server with `stdout` JSON-RPC guard exposing `qa_run_suite`, `qa_inspect_failure` (returns `summary`, `report_path`, `timeline`, `patch`, `screenshots`, `stderr_tail`), `qa_author_test` (accepts optional `prompts`), and `qa_approve_heal`.

---

## 4. Python Training Pipeline (`BrowserDesktopSession` & Colab Notebook)

- `BrowserDesktopSession` Protocol & `PlaywrightDesktopSession` (`packages/training/src/deskqa_train/playwright_session.py`): AX walker (`PrunedDomElement`, `_AX_WALKER_JS`, `extract_pruned_ax_tree`) removed; replaced with `extract_heal_target_box(pid)` and `extract_bug_evidence_box(pid)`.
- `generate_dataset.py --smoke`: **112 trajectories** (`48` pure-vision `self_heal`, `64` balanced `visual_bug`), `oracle_pass_rate: 1.0`, `224` tracing rows.
- `build_jsonl.py`: `train: 84`, `val: 14`, `test_ood: 14`, `skipped_legacy_live_traces: 2` (gracefully skips legacy v1 `ax_index` rows). Zero `(template_id, theme_id)` leakage verified by `pytest`.
- `rl_rewards.py`: pure-vision `reward_self_heal` (`0.10` schema + `0.70` point-in-box [or distance decay up to `0.35`] + `0.20 * IoU`).
- `eval_benchmark.py`: pure-vision `point_in_box_accuracy` and `mean_box_iou` (replacing `exact_ax_index_accuracy`).
- Ready-to-run Colab notebook: `notebooks/train_deskqa_colab.ipynb` (valid nbformat 4.5 JSON for T4/L4/A100 GPU fine-tuning via `train_sft_torch.py`). Heavy v2 GPU fine-tuning is deferred until run on Colab/MLX.

---

## 5. Verified v2 Build, Test & Live E2E Results

### 5.1 Automated Tests & Audits

- `pnpm build && pnpm typecheck`: **PASS** across all workspace packages.
- `pnpm test`: **64 Vitest tests passed** (`@deskqa/core`: 45 across 8 files; `@deskqa/cli`: 14 across 2 files incl. `record-server.test.ts`; `@deskqa/mcp`: 5 across 2 files incl. real stdio integration) + `@deskqa/fixture-noteflow` JS syntax checks.
- `uv --directory packages/training run --python 3.13 pytest -q`: **94 passed** (incl. Zod ↔ Pydantic cross-validation against built `@deskqa/core/dist/index.js`, zero OOD leakage, zero fixture strings, and UI WCAG AA/1.4.11 contrast).
- Production fixture-string grep (`packages/core/src`, `packages/cli/src`, `packages/mcp/src`, `packages/training/src`): **`CLEAN_NO_FIXTURE_STRINGS`**.

### 5.2 Live Vision-Only E2E Measurements (`fixtures/noteflow-app` + `cua-driver` `0.79.3`)

- **`deskqa inspect ./fixtures/noteflow-app`:** Passed (`window_title: "NoteFlow"`, `1365×960`, zero AX tree).
- **`startRecordSession` HTTP API (`/api/step`, `/api/save`):** All 3 steps HTTP `200`, `save` HTTP `200`, `q4-plan.pdf` created; wrote live v2 `.qa-cache/noteflow-export.lock.json` and 3 patch PNGs.
- **Tier-1 0-LLM `replay_strict` (`2026-12-29T07-27-32-711Z-8b1093`):**
  - `exit_code: 0`, `status: "passed"`, `llm_calls: 0`, `duration_ms: 7662` (Electron launch + 4×300ms visual stability polls + full `1365×960` PNG evidence + self-contained `report.html`).
  - All 3 steps matched `visual_anchor` with `match_score: 1` (`ZNCC 1.0000`).
  - `q4-plan.pdf`: `1712 >= 1024` bytes. Single `"Q4 Launch Plan"` verified visually (double-typing guard fixed).
- **`--inject-bug` (`replay_strict`, `2026-12-29T07-27-40-562Z-a7f91a`):** `exit_code: 1`, all 3 steps `ok: true`, failed `pdf-created` & `pdf-nonempty`, `assertion-failed.png` captured over the real `"Export Failed: Disk Error"` modal.
- **Raw 2B base `mlx-community/Qwen3.5-2B-4bit` (no v2 adapter) — honest observations:**
  - `discover` (`2026-12-29T07-23-21-645Z-3e883f`): passed end-to-end (`exit_code: 0`, `llm_calls: 4`, `q4-plan.pdf` 1669 bytes), but emitted a solid flat textarea interior `[0.3, 0.3, 0.7, 0.7]` (correctly rejected by ZNCC flat-patch guard on replay) and corner boxes for buttons.
  - `--inject-bug` with `replay_with_heal` (`2026-12-29T07-27-48-489Z-c6782c`): `exit_code: 1`, `llm_calls: 1`, flagged `has_bug: true` on the real error modal, but misclassified the dimmed backdrop as `broken_layout_blank` (`major`, `[0, 0, 1, 1]`) instead of `unexpected_error_dialog` (`blocker`). This motivates running v2 fine-tuning via `notebooks/train_deskqa_colab.ipynb` or `train_sft_mlx --full`.
- **MCP Stdio E2E (`@deskqa/mcp`):** **5/5 passed** (`7.8s`), zero non-JSON-RPC bytes on `stdout`, `qa_run_suite` + `qa_inspect_failure` verified against live v2 cache.

---

## 6. Environment-Gated Items & Tracking Boundaries

- **`train_sft_torch` (CUDA GPU):** Validated locally via `TestTrainSftTorch` (`auto_size_torch_config`, `--dry-run`, fail-closed `RuntimeError`). Run full GPU training in `notebooks/train_deskqa_colab.ipynb`.
- **`--vm lume`:** Fails closed with `brew install trycua/cli/lume` when `lume` CLI is absent.
- **Metal GPU inside sandboxes:** `mlx_vlm` requires native host access outside restricted sandboxes.
- **Gitignored local outputs:** `node_modules/`, `.venv/`, `dist/`, `.qa-runs/`, `.qa-traces/`, `.qa-cache/`, `datasets/generated/`, `datasets/splits/`, `datasets/live_traces.jsonl`, `artifacts/specialist-lora/`, `*.log`.
