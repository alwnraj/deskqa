# deskqa v2

Purely visual, AX-free desktop QA runner for developers and coding agents:

`deskqa record` → `deskqa run` → self-contained `report.html` → stdio MCP.

`deskqa` never reads accessibility trees (`includeAccessibilityTree: false`, zero `--force-renderer-accessibility` injection). It captures real window pixels via [`trycua/cua`](https://github.com/trycua/cua) (`@trycua/cua-driver`), replays deterministically with local ZNCC visual patch matching (0 LLM calls on stable or shifted UIs), escalates to a pure-vision VLM only when visuals change or break, and writes a single self-contained HTML report with Before / After / Annotated screenshots and Old vs. Healed patch diffs.

---

## Core Architecture

1. **Tier 1 — `visual_anchor` (0 LLM calls):** Zero-Mean Normalized Cross-Correlation (ZNCC) around cached `(norm_x, norm_y)` (`±8px` jitter tolerance).
2. **Tier 2 — `visual_search` (0 LLM calls):** Coarse-to-fine window-wide ZNCC (`stride=4` → `stride=1`) scaled by window ratio with Non-Maximum Suppression (`radius=16px`) and ambiguity margin guard (`0.08`). Survives pure layout shifts; cleanly misses renamed or restyled controls.
3. **Tier 3 — `vlm_visual`:** Pure-vision VLM grounding sending the full window screenshot (plus optional previous cropped patch PNG) and returning strict JSON:
   `{ "norm_x": number, "norm_y": number, "target_box": [x1, y1, x2, y2] | null, "reasoning": string }`.
   Forbidden in `replay_strict`. Emits reviewable v2 `.patch.json` + `{step}-old.png` / `{step}-new.png` diffs in `replay_with_heal` / `draft_patch`.
4. **Self-Contained Evidence (`report.html`):** Every run writes `.qa-runs/<run_id>/report.html` (embedded base64 PNGs, Before/After/Annotated toggles, crosshairs, visual bug overlay, Old vs. Healed patch diff, assertions table, stderr tail), `timeline.json`, and compact `summary.json` (`<= 1800` chars).
5. **Local Specialist Flywheel (`packages/training` + Colab):** Generates pure-vision synthetic desktop tasks via `cua-bench` + Playwright across 4 templates × 4 WCAG AA themes (`train` / `val` / `test_ood` with zero `(template_id, theme_id)` leakage) and includes a ready-to-run Google Colab notebook at [`notebooks/train_deskqa_colab.ipynb`](./notebooks/train_deskqa_colab.ipynb).

### Workspace Layout

- `packages/core` (`@deskqa/core`): v2 Zod schemas, pure-vision `DriverAdapter`, `vision/` (`frame-diff.ts`, `patch-matcher.ts`), `html-report.ts`, `sharp` annotator, lock cache, VLM client, and sanitized trace exporter.
- `packages/cli` (`@deskqa/cli`): `deskqa` v0.2.0 CLI (`record`, `open`, `inspect`, `discover`, `run`, `approve`, `train export`, `serve-specialist`, `eval`, `mcp`) including the zero-build visual recorder canvas (`packages/cli/src/recorder/`).
- `packages/mcp` (`@deskqa/mcp`): Stdio MCP server (`qa_run_suite`, `qa_inspect_failure`, `qa_author_test`, `qa_approve_heal`) with strict `stdout` JSON-RPC isolation.
- `packages/training` (`deskqa-train`): Pure-vision Pydantic v2 schemas, Playwright browser task suite (`BrowserDesktopSession` Protocol), OOD split builder, verifiable GRPO rewards, MLX/CUDA QLoRA trainers, local server, and evaluator.
- `notebooks/train_deskqa_colab.ipynb`: Ready-to-run Colab T4/L4/A100 training & evaluation notebook.
- `contracts/schemas.md`: Frozen v2 Zod ↔ Pydantic schema contract.
- `fixtures/noteflow-app`: Real Electron (`45.8.2`) test fixture (`--test-profile`, `--mutate-ui`, `--inject-bug`).

---

## Installation

### Prerequisites

- **Node.js** `>= 20.0.0` and **pnpm** `12.30.1`
- **Python** `3.13` and [**uv**](https://docs.astral.sh/uv/)
- **macOS** (Apple Silicon required for `mlx-vlm` local serving/training)

### Setup

```bash
pnpm install
pnpm build
uv --directory packages/training sync --python 3.13
uv --directory packages/training run --python 3.13 playwright install chromium
```

If `electron@45.8.2` binary download was skipped during install:

```bash
node fixtures/noteflow-app/node_modules/electron/install.js
```

---

## macOS Host Permissions

Even though `deskqa` never reads target-app accessibility trees, macOS still requires the **responsible host app** (Terminal, iTerm2, Ghostty, VS Code, or Cursor) to hold both permissions for `cua-driver` window capture and `CGEventPost` input dispatch:

```bash
open "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility"
open "x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture"
```

`deskqa` fails closed with these exact remediation commands if either permission is missing.

---

## CLI Usage

Run via `node packages/cli/dist/bin.js <subcommand>` (or `deskqa <subcommand>` after `pnpm --filter @deskqa/cli link --global`):

### `deskqa record <target>`

Launch the zero-build visual HTML canvas (`http://127.0.0.1:4173`) to click/drag bounding boxes on a live window screenshot and save a v2 `*.qa.yaml`, `.qa-cache/<suite>.lock.json`, and cropped patch PNGs:

```bash
deskqa record ./fixtures/noteflow-app --name my-flow --out tests/my-flow.qa.yaml
```

Flags: `--name <suite>`, `--out <yaml>`, `--test-profile <dir>`, `--app-args <args...>`, `--app-arg <arg>`, `--port <port>`, `--no-open`.

### `deskqa run <qaYaml>` & `deskqa discover <qaYaml>`

```bash
# Deterministic 0-LLM replay (Tier 1 visual_anchor -> Tier 2 visual_search)
deskqa run tests/noteflow-export.qa.yaml --mode replay_strict --test-profile /tmp/noteflow-clean

# Tier-3 visual self-heal into reviewable .patch.json + patch diffs
deskqa run tests/noteflow-export.qa.yaml \
  --mode replay_with_heal \
  --test-profile /tmp/noteflow-heal \
  --app-args --mutate-ui \
  --record-trace

# Discover via pure-vision VLM from scratch
deskqa discover tests/noteflow-export.qa.yaml --test-profile /tmp/noteflow-clean
```

Modes: `discover`, `replay_strict` (`strict`), `replay_with_heal` (`draft_patch`), `auto_apply`.  
Optional flags: `--test-profile <dir>`, `--app-args <args...>`, `--app-arg <arg>`, `--vm local|lume`, `--record-trace`.

### `deskqa open [runId]`

Open `.qa-runs/<runId>/report.html` (or the latest run report if `runId` is omitted) in your default browser:

```bash
deskqa open
```

### `deskqa approve <runId>`

Promote pending `.qa-runs/<runId>/*.patch.json` anchors and `{step}-new.png` crops into `.qa-cache/`:

```bash
deskqa approve <run_id>
```

### `deskqa inspect <target>`

Capture window metadata, dimensions, dHash, and a screenshot PNG (or base64) with zero AX tree:

```bash
deskqa inspect ./fixtures/noteflow-app --app-args --test-profile /tmp/noteflow-inspect
```

### `deskqa train export`, `serve-specialist`, `eval`, and `mcp`

```bash
deskqa train export --out datasets/live_traces.jsonl
deskqa serve-specialist --port 8088 --adapter-path artifacts/specialist-lora
deskqa eval --split test_ood
deskqa mcp
```

VLM environment variables:
- `DESKQA_VLM_BASE_URL`: OpenAI-compatible multimodal endpoint (probes `http://127.0.0.1:8088/v1` and `http://127.0.0.1:11434/v1` by default)
- `DESKQA_VLM_API_KEY`: Optional Bearer token
- `DESKQA_VLM_MODEL`: Optional model identifier override

---

## MCP Client Configuration

```json
{
  "mcpServers": {
    "deskqa": {
      "command": "node",
      "args": ["/absolute/path/to/deskqa/packages/cli/dist/bin.js", "mcp"]
    }
  }
}
```

Tools exposed over stdio: `qa_run_suite`, `qa_inspect_failure` (returns `summary`, `report_path`, `timeline`, `patch`, `screenshots`, `stderr_tail`), `qa_author_test` (accepts optional `prompts`), and `qa_approve_heal`.

---

## Pure-Vision Specialist Training (Colab or Apple Silicon)

Generate leak-free v2 pure-vision splits locally:

```bash
uv --directory packages/training run --python 3.13 python -m deskqa_train.generate_dataset --smoke
uv --directory packages/training run --python 3.13 python -m deskqa_train.build_jsonl
uv --directory packages/training run --python 3.13 pytest -v
```

For full GPU fine-tuning on **T4 / L4 / A100**, open [`notebooks/train_deskqa_colab.ipynb`](./notebooks/train_deskqa_colab.ipynb) in Google Colab (trains `Qwen/Qwen3.5-2B` or `Qwen/Qwen2.5-VL-3B-Instruct` via `train_sft_torch.py`, evaluates pure-vision point-in-box accuracy and mean box IoU on `test_ood`, and downloads the adapter zip).

On Apple Silicon (`darwin arm64`):

```bash
uv --directory packages/training run --python 3.13 python -m deskqa_train.train_sft_mlx --full
```

---

## License

[MIT](./LICENSE)
