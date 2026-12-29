# `deskqa` Ground Truth Reference

This document records the verified architecture, workspace packages, schemas, CLI/MCP interfaces, Python training/evaluation pipeline, test commands, and environment-gated boundaries of the `deskqa` repository. All paths in this file are repo-relative.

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
| `@deskqa/cli` | `packages/cli/package.json` | `0.1.0` | `@deskqa/core` (`workspace:*`), `@deskqa/mcp` (`workspace:*`), `commander` (`^12.1.0`) | `@types/node` (`^22.10.0`), `typescript` (`^5.7.3`), `vitest` (`^2.1.8`) |
| `@deskqa/fixture-noteflow` | `fixtures/noteflow-app/package.json` | `0.1.0` | `electron` (`45.8.2`) | — |
| `deskqa-train` | `packages/training/pyproject.toml` | `0.1.0` | `cua-bench==0.4.51`, `playwright==1.66.1`, `pydantic>=2.7,<3.0`, `pillow>=10.0`, `openai>=1.50.0`, `mlx-vlm==0.8.6` (`darwin` + `arm64`) | `pytest>=8.0`; optional `[cuda]`: `torch>=2.4`, `transformers>=4.45`, `peft>=0.13`, `accelerate>=1.0` |

Python environment requires `>=3.12,<3.14` and is managed with `uv` in `packages/training` (`--python 3.13`).

---

## 2. Architecture, 3-Tier Execution & Frozen Schemas

Full schema parity rules are specified in `contracts/schemas.md` and enforced identically by TypeScript Zod schemas (`packages/core/src/schema/`) and Python Pydantic v2 models (`packages/training/src/deskqa_train/schemas.py`).

### 2.1 Three-Tier Execution (`packages/core/src/runner/run-suite.ts`)

1. **Tier 1 — Deterministic AX Cache Replay (`element_background` / `foreground`):**
   - Queries `@trycua/cua-driver` AX snapshots via `DriverAdapter` (`packages/core/src/driver/adapter.ts`) and prunes the tree via `pruneAxElements` (`packages/core/src/driver/ax-pruner.ts`).
   - Scores candidates deterministically in `packages/core/src/cache/fingerprint.ts`:
     - `identifier` exact match (`fp.identifier === el.automation_id`): `+100`
     - Exact `role` + exact `title`: `+80` (else exact `role` + case-insensitive substring `title`: `+50`)
     - `ancestor_roles` tail match: `Math.round(20 * (matchedTail / Math.max(1, fp.ancestor_roles.length)))` (`0..+20`)
     - `sibling_index_hint` match: `+10`
   - Acceptance gate: `topScore >= 85` AND `(topScore - secondScore) >= 15`.
   - Zero VLM calls and zero screenshots in `replay_strict` when Tier 1 matches.
2. **Tier 2 — Bounded Pixel Fallback (`pixel_background` / `foreground`):**
   - Uses cached normalized `pixelHint` (`norm_x`, `norm_y` in `[0, 1]`).
   - False-pass guard: when a step has a cached AX `fingerprint`, Tier 2 is skipped unless `step.allowPixelFallback === true` AND `step.expect` defines `titleContains` or `elementPresent` (emitting `tier2_skipped`).
3. **Tier 3 — Multimodal VLM Self-Heal & Visual Bug Triage (`vlm_tier3`):**
   - Forbidden in `replay_strict` (fails with `ax-snapshot-<step_id>.json` and `screenshots/<step_id>-failed.png`).
   - Enabled in `discover`, `replay_with_heal` (alias `draft_patch`), and `auto_apply`.
   - `VlmClient` (`packages/core/src/vlm/client.ts`) probes `DESKQA_VLM_BASE_URL` or defaults (`http://127.0.0.1:8088/v1`, `http://127.0.0.1:11434/v1`), strips `<think>...</think>` blocks and code fences, validates strict JSON against `GroundingActionSchema` / `VisualBugTriageSchema`, and retries once on validation failure.

### 2.2 Frozen Contracts & Runtime Artifacts

- **`GroundingAction`** (`packages/core/src/schema/grounding.ts`, `packages/training/src/deskqa_train/schemas.py`):
  - `z.strictObject` / `ConfigDict(extra="forbid", allow_inf_nan=False)`
  - `strategy: "ax_index" | "pixel"`
  - `ax_index`: integer `>= 0` when `strategy === "ax_index"`, else `null`
  - `norm_x`, `norm_y`: finite floats in `[0.0, 1.0]` when `strategy === "pixel"`, else `null`
  - `reasoning`: non-empty string
- **`VisualBugTriage`** (`packages/core/src/schema/triage.ts`, `packages/training/src/deskqa_train/schemas.py`):
  - `has_bug: boolean`
  - `bug_category`: `"none" | "text_overlap" | "clipped_modal" | "stuck_spinner" | "unexpected_error_dialog" | "broken_layout_blank" | "disabled_primary_cta"`
  - `severity`: `"none" | "minor" | "major" | "blocker"`
  - `evidence_box`: `[x1, y1, x2, y2]` finite floats in `[0.0, 1.0]` with `x1 < x2` and `y1 < y2`, or `null`
  - `reasoning`: non-empty string
  - Invariant: `has_bug === false` requires `bug_category === "none"`, `severity === "none"`, `evidence_box === null`; `has_bug === true` forbids `"none"` for both.
- **`.qa.yaml` Spec** (`packages/core/src/schema/qa-spec.ts`):
  - Canonical modes: `discover | replay_strict | replay_with_heal | auto_apply`; accepted aliases: `strict` → `replay_strict`, `draft_patch` → `replay_with_heal`.
  - Direct Electron launch (`app.command: "electron"` resolves the native Electron binary via `resolveElectronBinary` in `packages/core/src/driver/process-manager.ts`, injecting `--force-renderer-accessibility`, never `npx`).
  - `${TEST_PROFILE_DIR}` isolation with `cleanBeforeRun` (default `true`).
  - Assertions: `file_exists`, `file_size_min_bytes`, `process_alive` (`no_stderr_patterns`), `visual_check` (`fail_on_severity`, skipped in `replay_strict`).
- **`.qa-cache/<suite-slug>.lock.json` & `.patch.json`** (`packages/core/src/schema/cache.ts`):
  - Lock cache stores `strategy`, `fingerprint`, `pixelHint`, and `updatedAt` per `step_id`.
  - `replay_with_heal` writes `.qa-runs/<run_id>/<suite-slug>.patch.json` (`status: "pending"`); `deskqa approve <runId>` / `qa_approve_heal` applies patches and updates status to `"approved"`.
- **`.qa-runs/<run_id>/` Evidence Bundle**:
  - `summary.json`: strictly `<= 1800` characters pretty-printed (`< 500` tokens, enforced by `fitCompactSummary`), containing `run_id`, `suite`, `mode`, `status` (`"passed" | "failed" | "error"`), `exit_code` (`0` when `"passed"`, `1` otherwise), `duration_ms`, `llm_calls`, `vlm_base_url` (`null` when `llm_calls === 0`), `vlm_model` (`null` when `llm_calls === 0`), `tiers_used`, `steps`, `assertions`, `visual_bug`, and `patch_path`. `inspectFailure` (`packages/core/src/runner/mcp-helpers.ts`) normalizes legacy pre-upgrade `summary.json` files missing `exit_code` / `vlm_base_url` / `vlm_model` on read.
  - `events.ndjson`: structured lifecycle lines including `run_started`, `app_launched`, `window_discovered`, `step_completed` / `step_failed`, `tier1_miss`, `tier2_skipped`, `vlm_call` (`purpose: "grounding" | "visual_check"`, `step_id` or `assertion_id`, `ok: boolean`, `vlm_base_url`, `vlm_model`), `trace_recorded`, `cache_written`, `patch_written`, `run_error`, and `run_finished` (`status`, `exit_code`, `llm_calls`, `vlm_base_url`, `vlm_model`).
  - `screenshots/`: `sharp`-annotated PNGs (`packages/core/src/evidence/annotator.ts`) using WCAG-contrasted badge text (`pickReadableTextColor`).
  - `ax-snapshot-<step_id>.json` and `app-stderr.log` (64 KiB `ByteRingBuffer`).
- **`.qa-traces/<run_id>/` & `datasets/live_traces.jsonl`** (`packages/core/src/schema/trace.ts`, `packages/core/src/trace/exporter.ts`):
  - `--record-trace` captures verified Discovery/Tier-3 grounding steps (`trace.json` + PNGs).
  - `deskqa train export` exports only `verified_by_assertions === true` steps and scrubs local usernames, `os.homedir()`, `/Users/<name>`, and `C:\Users\<name>` paths.

---

## 3. `BrowserDesktopSession` & `PlaywrightDesktopSession` Boundary

Defined in `packages/training/src/deskqa_train/playwright_session.py` and consumed by `LocalEnvironment` (`packages/training/src/deskqa_train/tasks/common.py`) and task modules (`self_heal_task.py`, `visual_bug_task.py`):
- `@runtime_checkable class BrowserDesktopSession(Protocol)` defines the exact headless browser/DOM session surface used across synthetic trajectory generation:
  - Properties: `page`, `vnc_url`
  - Async methods: `__aenter__`, `__aexit__`, `start`, `serve_static`, `launch_window`, `get_element_rect`, `execute_javascript`, `execute_action`, `click_element`, `right_click_element`, `screenshot`, `get_snapshot`, `close_all_windows`, `close`, `extract_pruned_ax_tree`, `extract_bug_evidence_box`
- `PlaywrightDesktopSession` implements `BrowserDesktopSession` cleanly without dead native-OS `NotImplementedError` stubs (`apps`, `run_command`, `install_app`, `launch_app` were removed).

---

## 4. Verified CLI Subcommands & MCP Tools

### 4.1 CLI (`packages/cli/src/bin.ts`, binary `packages/cli/dist/bin.js`)

| Command | Arguments & Verified Flags | Behavior |
| --- | --- | --- |
| `deskqa inspect <target>` | `--app-args <args...>`, `--app-arg <arg>`, `--timeout <ms>` | Launches app/spec target, prints pruned AX JSON, exits `0` on success / `1` on error. |
| `deskqa discover <qaYaml>` | `--test-profile <dir>`, `--app-args <args...>`, `--app-arg <arg>`, `--vm <local\|lume>`, `--record-trace` | Runs suite in `discover` mode, writes `.qa-cache/<suite>.lock.json`, exits with `result.summary.exit_code`. |
| `deskqa run <qaYaml>` | `--mode <discover\|replay_strict\|replay_with_heal\|auto_apply\|strict\|draft_patch>`, `--test-profile <dir>`, `--app-args <args...>`, `--app-arg <arg>`, `--vm <local\|lume>`, `--record-trace` | Executes suite, writes `.qa-runs/<run_id>/summary.json`, exits with `result.summary.exit_code` (`0` on pass, `1` on fail/error). |
| `deskqa approve <runId>` | `<runId>` | Applies `.qa-runs/<runId>/*.patch.json` updates to `.qa-cache/*.lock.json`. |
| `deskqa train export` | `--out <path>` (default `datasets/live_traces.jsonl`) | Exports sanitized, assertion-verified live traces from `.qa-traces/`. |
| `deskqa serve-specialist` | `--port <port>`, `--adapter-path <path>` | Spawns `uv --directory packages/training run --python 3.13 python -m deskqa_train.serve_mlx`. |
| `deskqa eval` | `--split <split>` (default `test_ood`) | Spawns `uv --directory packages/training run --python 3.13 python -m deskqa_train.eval_benchmark --split <split>`. |
| `deskqa mcp` | — | Starts `@deskqa/mcp` over stdio. |

### 4.2 MCP Server (`packages/mcp/src/server.ts`, `packages/mcp/src/stdout-guard.ts`)

- Redirects `console.log`, `console.info`, `console.warn`, and `console.debug` to `stderr` before importing `StdioServerTransport` so zero non-JSON-RPC bytes reach `stdout`.
- Registered tools (`QA_TOOL_NAMES`):
  - `qa_run_suite` (`suite_path`, `mode?`, `test_profile?`, `app_args?`, `record_trace?`)
  - `qa_inspect_failure` (`run_id`)
  - `qa_author_test` (`app_path`, `name?`, `output_path?`, `test_profile_dir?`)
  - `qa_approve_heal` (`run_id`)

---

## 5. Python Training Pipeline, Split Invariants & Verified OOD Benchmark

### 5.1 Pipeline Modules (`packages/training/src/deskqa_train/`)

- `apps/catalog.py`: 4 templates (`notes_app`, `settings_app`, `invoice_app`, `workspace_app`) × 4 WCAG AA themes (`light_classic`, `dark_compact`, `high_contrast`, `warm_paper`) = **16 `(template_id, theme_id)` pairs**, 3 resolutions (`1024x768`, `1280x800`, `1440x900`), and 7 `bug_category` classes (`none` + 6 defect injectors).
- `generate_dataset.py`: Runs `cua-bench` `LocalEnvironment` + Playwright across all 16 pairs (`--smoke` generates `112` trajectories: `48` `self_heal` + `64` `visual_bug`, 100% oracle pass rate, `224` tracing rows) and writes `datasets/generated/trajectories.jsonl` + `artifacts/dataset-preview/*.png`.
- `build_jsonl.py`: Deterministic OOD pair split with strict leakage assertions:
  - `val` (`valid`): `("notes_app", "high_contrast")`, `("settings_app", "light_classic")` (**14** rows)
  - `test_ood`: `("invoice_app", "dark_compact")`, `("workspace_app", "warm_paper")` (**14** rows)
  - `train`: remaining **12** synthetic `(template_id, theme_id)` pairs (**84** synthetic rows) + any sanitized `datasets/live_traces.jsonl` rows (`live_trace_replay`, **2** rows currently present on disk → **86** `train` rows total).
  - Cross-validated against both Pydantic v2 (`schemas.py`) and built `@deskqa/core` Zod schemas (`test_dataset_and_leakage.py`).
- `rl_rewards.py`: Scalar `[0.0, 1.0]` reward functions (`reward_self_heal`, `reward_visual_bug`, `compute_box_iou`).
- `train_sft_mlx.py`: Apple Silicon 4-bit QLoRA trainer (`mlx-community/Qwen3.5-2B-4bit`, `mlx_vlm.train`), RAM-autosized. Fresh `--smoke` run on 16.0 GiB Apple Silicon host (`30` iterations, `lora_rank=8`, `lora_alpha=16.0`): `initial_loss=1.8409` → `final_loss=0.0099` (`first_3_mean_loss=1.1804` → `last_3_mean_loss=0.0282`, `min_loss=0.0032`, `loss_decreased=true`).
- `train_sft_torch.py`: CUDA QLoRA/PEFT fallback (`Qwen/Qwen3.5-2B` / `Qwen/Qwen2.5-VL-3B-Instruct`), VRAM-autosized with fail-closed `RuntimeError` when CUDA deps or GPU are absent.
- `serve_mlx.py`: Launches `mlx_vlm.server` on `127.0.0.1:8088` and polls `/health` / `/v1/models`.
- `eval_benchmark.py`: Sequential Base vs. Specialist OOD evaluation writing repo-relative `adapter_path` and `report_paths` to `artifacts/eval-report.json` and `artifacts/eval-report.md`.

### 5.2 Freshly Measured `--smoke` OOD Evaluation (`artifacts/eval-report.md`)

Evaluated `2026-12-29T01:31:09.316243+00:00` on `test_ood` (`14` samples: `6` `self_heal`, `8` `visual_bug`), base model `mlx-community/Qwen3.5-2B-4bit`, adapter `artifacts/specialist-lora`:

| Metric | Base | Specialist | Delta |
| --- | ---: | ---: | ---: |
| Schema-Valid Rate | 35.7% | 71.4% | +35.7 pp |
| Self-Heal Exact `ax_index` Acc (6) | 0.0% | 100.0% | +100.0 pp |
| Self-Heal Mean Reward | 0.0167 | 1.0000 | +0.9833 |
| Visual Bug `has_bug` Acc (8) | 37.5% | 50.0% | +12.5 pp |
| Visual Bug Category Acc | 12.5% | 50.0% | +37.5 pp |
| Visual Bug Mean Reward | 0.2187 | 0.5000 | +0.2813 |
| Overall Mean Reward | 0.1321 | 0.7143 | +0.5822 |
| Avg Latency (ms) | 6414.6 | 6551.0 | +136.4 ms |

---

## 6. Canonical Build, Check & Test Commands

Always run `pnpm build` before running `pnpm test` or `pytest`, because `packages/mcp` integration tests invoke `packages/cli/dist/bin.js` and `packages/training/tests/test_dataset_and_leakage.py` imports `packages/core/dist/index.js`.

```bash
# 1. Build all TypeScript packages & verify fixture JS syntax
pnpm build

# 2. Typecheck all packages & fixture JS
pnpm typecheck

# 3. Run all Vitest & fixture checks (core: 58, mcp: 5, cli: 12, fixture-noteflow: 3 node --check)
pnpm test

# 4. Run Python training, schema parity, accessibility, session & OOD split tests (88 passed)
uv --directory packages/training run --python 3.13 pytest -q

# 5. Live Electron QA verification (requires host Accessibility & Screen Recording TCC permissions)
node packages/cli/dist/bin.js run tests/noteflow-export.qa.yaml --mode replay_strict --test-profile /tmp/deskqa-pass
node packages/cli/dist/bin.js run tests/noteflow-export.qa.yaml --mode replay_strict --test-profile /tmp/deskqa-bug --app-args --inject-bug
```

Verified pass counts:
- `pnpm build`: clean (`@deskqa/fixture-noteflow`, `@deskqa/core`, `@deskqa/mcp`, `@deskqa/cli`)
- `pnpm typecheck`: clean across all workspace packages
- `pnpm test`: **75** Vitest tests passed (`@deskqa/core`: 58 across 8 files; `@deskqa/mcp`: 5 across 2 files; `@deskqa/cli`: 12 across 1 file) + `@deskqa/fixture-noteflow` `node --check` passed
- `uv --directory packages/training run --python 3.13 pytest -q`: **88 passed**

---

## 7. Environment-Gated Items & Artifact Tracking Boundaries

### 7.1 Environment-Gated Items

1. **`deskqa_train.train_sft_torch` (CUDA GPU training):** Apple Silicon (`darwin arm64`) hosts have no NVIDIA CUDA GPU and do not install `[cuda]` extras (`torch`, `transformers`, `peft`, `accelerate`). Validated locally via `TestTrainSftTorch` (`auto_size_torch_config`, `--dry-run`, and fail-closed `RuntimeError` guards).
2. **`--vm lume` (live Lume macOS VM execution):** `lume` CLI is not installed on the local host. Validated locally via `checkLumeAvailability()` in `packages/core/src/runner/run-suite.ts` and CLI/core unit tests (fails closed with `brew install trycua/cli/lume` guidance).
3. **Metal GPU inside sandboxed subshells:** `mlx_vlm` raises `ImportError: [metal::load_device] No Metal device available` inside restricted sandboxes; `--smoke` training and `eval_benchmark` require native host Metal GPU + HuggingFace cache access.
4. **macOS TCC Permissions:** Live `deskqa inspect` / `discover` / `run` against Electron/desktop apps require **Accessibility** and **Screen & System Audio Recording** permissions granted to the responsible GUI host app (Terminal, iTerm2, Ghostty, VS Code, or Cursor).

### 7.2 Gitignored vs. Tracked Artifacts (`.gitignore`)

- **Tracked:** `GROUND_TRUTH.md`, `README.md`, `contracts/schemas.md`, `.impeccable.md`, `tests/noteflow-export.qa.yaml`, `fixtures/noteflow-app/*`, `packages/*`, `artifacts/eval-report.md`, `artifacts/eval-report.json`, `artifacts/dataset-preview/*.png`.
- **Gitignored runtime/local outputs:** `node_modules/`, `.venv/`, `dist/`, `*.tsbuildinfo`, `.qa-runs/`, `.qa-traces/`, `.qa-cache/`, `datasets/generated/`, `datasets/splits/`, `datasets/live_traces.jsonl`, `artifacts/specialist-lora/`, `*.log`.
