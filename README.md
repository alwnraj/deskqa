# deskqa

Local-first macOS Desktop GUI QA agent CLI, stdio MCP server, and specialist VLM training flywheel built on [`trycua/cua`](https://github.com/trycua/cua).

---

## Overview & Architecture

`deskqa` executes declarative `.qa.yaml` end-to-end GUI test suites against real desktop applications (such as Electron and native macOS apps) using a 3-tier execution and self-healing architecture:

1. **Tier 1 — Deterministic AX Cache Replay (`replay_strict`)**: Resolves UI targets in the background via `@trycua/cua-driver` (`0.79.3`) Accessibility tree snapshots and deterministic fingerprint scoring (`identifier`, `role`, `title`, `ancestor_roles`, `sibling_index_hint`) stored in `.qa-cache/<suite>.lock.json`. Zero VLM calls on stable UIs.
2. **Tier 2 — Bounded Pixel Fallback**: Optional foreground coordinate fallback using cached normalized hints when `allowPixelFallback: true` is enabled on a step.
3. **Tier 3 — Multimodal VLM Self-Heal & Visual Bug Triage (`replay_with_heal` / `auto_apply`)**: When UI selectors drift, `deskqa` queries an OpenAI-compatible multimodal VLM (such as the local Apple Silicon `mlx-community/Qwen3.5-2B-4bit` specialist served via `mlx-vlm`) to output strict `GroundingAction` (`ax_index` or `pixel`) and `VisualBugTriage` JSON (`contracts/schemas.md`). Drifted selectors produce reviewable `.patch.json` files approved via `deskqa approve <runId>`.
4. **Specialist Training Flywheel (`packages/training`)**: Generates verified synthetic desktop trajectories with `cua-bench==0.4.51` and Playwright, merges sanitized live `--record-trace` exports (`deskqa train export`), fine-tunes `mlx-community/Qwen3.5-2B-4bit` LoRA adapters on Apple Silicon (`train_sft_mlx`) or PyTorch/PEFT on CUDA (`train_sft_torch`), and evaluates OOD generalization (`deskqa eval --split test_ood`).

### Workspace Layout

- `packages/core` (`@deskqa/core`): Zod schemas, `@trycua/cua-driver` process/AX adapter, fingerprint scorer, lock cache, `.qa-runs/` evidence bundler, VLM client, and trace exporter.
- `packages/cli` (`@deskqa/cli`): `deskqa` Commander CLI (`inspect`, `discover`, `run`, `approve`, `train export`, `serve-specialist`, `eval`, `mcp`).
- `packages/mcp` (`@deskqa/mcp`): Stdio MCP server exposing `qa_run_suite`, `qa_inspect_failure`, `qa_author_test`, and `qa_approve_heal` with a `stdout` JSON-RPC guard.
- `packages/training` (`deskqa-train`): Python `3.13` / `uv` synthetic data generator, RL reward functions, OOD split builder, MLX/CUDA trainers, local OpenAI-compatible server, and evaluator.
- `contracts/schemas.md`: Frozen Zod & Pydantic v2 schema parity specification.
- `GROUND_TRUTH.md`: Verified package versions, schemas, CLI/MCP reference, benchmark results, test commands, and environment-gated boundaries.
- `fixtures/noteflow-app`: Real Electron (`45.8.2`) test fixture application.
- `tests/`: Sample `.qa.yaml` suites (e.g. `tests/noteflow-export.qa.yaml`).

---

## Installation

### Prerequisites

- **Node.js** `>= 20.0.0` and **pnpm** `12.30.1`
- **Python** `3.13` and [**uv**](https://docs.astral.sh/uv/)
- **macOS** (Apple Silicon required for `mlx-vlm` local training and serving)

### Setup

1. Install workspace dependencies (`pnpm-workspace.yaml` enables `allowBuilds` for `electron`, `sharp`, `esbuild`, and `@trycua/cua-driver` under `pnpm` v12):

   ```bash
   pnpm install
   ```

   If the `electron@45.8.2` binary was not downloaded during install (for example when build scripts were skipped), install it explicitly:

   ```bash
   node fixtures/noteflow-app/node_modules/electron/install.js
   ```

2. Build all TypeScript packages (`@deskqa/core`, `@deskqa/mcp`, `@deskqa/cli`):

   ```bash
   pnpm build
   ```

3. Sync the Python `3.13` training environment and install Playwright Chromium:

   ```bash
   uv --directory packages/training sync --python 3.13
   uv --directory packages/training run --python 3.13 playwright install chromium
   ```

---

## macOS Accessibility & Screen Recording Setup

`deskqa` inspects live macOS Accessibility trees and captures window screenshots through `@trycua/cua-driver`. Both permissions are **fail-closed**: if missing, `deskqa inspect`, `deskqa discover`, and `deskqa run` exit immediately with an actionable error.

1. Grant **Accessibility** permission:
   - Open `System Settings -> Privacy & Security -> Accessibility`:
     ```bash
     open "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility"
     ```
2. Grant **Screen & System Audio Recording** permission:
   - Open `System Settings -> Privacy & Security -> Screen & System Audio Recording`:
     ```bash
     open "x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture"
     ```

**Responsible Host App Attribution:** macOS attributes TCC permissions to the top-level GUI host application that spawns Node/Electron (e.g., **Terminal**, **iTerm2**, **Ghostty**, **VS Code**, or **Cursor**), not to the `node` binary inside a subshell. Enable the toggle for the terminal or IDE you run `deskqa` from, then restart that terminal/IDE if permissions were just granted.

---

## CLI Usage

Run commands via `node packages/cli/dist/bin.js <subcommand>` (or `./packages/cli/dist/bin.js <subcommand>`, or `deskqa <subcommand>` after linking globally with `pnpm --filter @deskqa/cli link --global`):

### `deskqa inspect <target>`

Inspect a live application path/bundle or `.qa.yaml` target and print its pruned Accessibility tree JSON:

```bash
deskqa inspect ./fixtures/noteflow-app --app-args --test-profile /tmp/noteflow-inspect
deskqa inspect tests/noteflow-export.qa.yaml --app-arg --flag-a --timeout 10000
```

Flags:
- `--app-args <args...>`: Space-separated arguments forwarded to the launched app
- `--app-arg <arg>`: Repeatable single argument forwarded to the launched app
- `--timeout <ms>`: Positive integer readiness timeout in milliseconds

### `deskqa discover <qaYaml>`

Launch the suite in `discover` mode, ground targets, and write `.qa-cache/<suite>.lock.json`:

```bash
deskqa discover tests/noteflow-export.qa.yaml \
  --test-profile /tmp/noteflow-clean \
  --vm local \
  --record-trace
```

Flags:
- `--test-profile <dir>`: Isolated app test-profile directory (overrides `testProfile.defaultDir`)
- `--app-args <args...>` / `--app-arg <arg>`: Extra flags appended to `app.args`
- `--vm <provider>`: `local` (default) or `lume`
- `--record-trace`: Capture verified discovery/self-heal steps under `.qa-traces/<run_id>/`

### `deskqa run <qaYaml>`

Execute a `.qa.yaml` suite and write `.qa-runs/<run_id>/summary.json` and `events.ndjson` (plus screenshots, AX snapshots, and optional `.patch.json`). `summary.json` records `exit_code` (`0` when `status === "passed"`, `1` otherwise—matching the CLI process exit code), `vlm_base_url`, and `vlm_model` (`null` when `llm_calls === 0`), while `events.ndjson` logs `vlm_call` attempts (`grounding` / `visual_check`) and `run_finished` (`status`, `exit_code`, `llm_calls`, `vlm_base_url`, `vlm_model`).

```bash
deskqa run tests/noteflow-export.qa.yaml \
  --mode replay_strict \
  --test-profile /tmp/noteflow-clean \
  --vm local
```

Flags:
- `--mode <mode>`: `discover`, `replay_strict` (default), `replay_with_heal`, `auto_apply`, plus aliases `strict` (`replay_strict`) and `draft_patch` (`replay_with_heal`)
- `--test-profile <dir>`: Isolated app test-profile directory
- `--app-args <args...>` / `--app-arg <arg>`: Extra flags appended to `app.args`
- `--vm <provider>`: `local` (default) or `lume` (`--vm lume` probes the `lume` VM CLI and returns actionable install instructions if missing)
- `--record-trace`: Capture trace records under `.qa-traces/<run_id>/`

Optional VM provider check (`--vm lume`):

```bash
deskqa run tests/noteflow-export.qa.yaml --vm lume
```

### `deskqa approve <runId>`

Apply pending `.qa-runs/<runId>/*.patch.json` selector updates to `.qa-cache/*.lock.json`:

```bash
deskqa approve <run_id>
```

### `deskqa train export`

Export assertion-verified (`verified_by_assertions: true`) live traces from `.qa-traces/` into sanitized JSONL (scrubbing local usernames and home directory paths):

```bash
deskqa train export --out datasets/live_traces.jsonl
```

Flags:
- `--out <path>`: Output JSONL file path (default `datasets/live_traces.jsonl`)

### `deskqa serve-specialist` & VLM Environment Variables

Start the local OpenAI-compatible MLX specialist server (`uv --directory packages/training run --python 3.13 python -m deskqa_train.serve_mlx`):

```bash
deskqa serve-specialist --port 8088 --adapter-path artifacts/specialist-lora
```

Flags:
- `--port <port>`: HTTP port for the specialist server
- `--adapter-path <path>`: Path to LoRA adapter weights

`VlmClient` probes `http://127.0.0.1:8088/v1` and `http://127.0.0.1:11434/v1` by default, or uses:
- `DESKQA_VLM_BASE_URL`: Explicit OpenAI-compatible multimodal endpoint (e.g., `http://127.0.0.1:8088/v1`)
- `DESKQA_VLM_API_KEY`: Optional Bearer token for remote OpenAI-compatible endpoints
- `DESKQA_VLM_MODEL`: Optional model identifier override (defaults to loaded `/v1/models` ID or `mlx-community/Qwen3.5-2B-4bit`)

### `deskqa eval`

Evaluate grounding and visual bug triage accuracy against a dataset split (`uv --directory packages/training run --python 3.13 python -m deskqa_train.eval_benchmark --split <split>`):

```bash
deskqa eval --split test_ood
```

Flags:
- `--split <split>`: Dataset split to evaluate (default `test_ood`)

### `deskqa mcp`

Start the `@deskqa/mcp` server over stdio (redirecting `console.log`/`info`/`warn`/`debug` to `stderr` before initializing `StdioServerTransport` so zero non-JSON-RPC bytes touch `stdout`):

```bash
deskqa mcp
```

---

## MCP Client Configuration

All MCP clients connect over `stdio` using `node <repo>/packages/cli/dist/bin.js mcp` (or `deskqa mcp` if linked globally). Replace `/absolute/path/to/deskqa` with your local clone path.

### Antigravity

Add to your Antigravity MCP configuration:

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

### Claude Code

Register with `claude mcp add` or add to `.mcp.json` / Claude Code settings:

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

### Cursor

Add to `.cursor/mcp.json` (project) or `~/.cursor/mcp.json` (global):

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

### Registered MCP Tools

| Tool | Input Arguments | Description |
| --- | --- | --- |
| `qa_run_suite` | `suite_path`, `mode?`, `test_profile?`, `app_args?`, `record_trace?` | Runs a `.qa.yaml` suite via `@deskqa/core` and returns `summary.json`. |
| `qa_inspect_failure` | `run_id` | Reads `.qa-runs/<run_id>/summary.json`, `app-stderr.log` tail, `ax-snapshot-*.json`, patches, and screenshot paths. |
| `qa_author_test` | `app_path`, `name?`, `output_path?`, `test_profile_dir?` | Inspects a live app AX tree and generates a valid `.qa.yaml` draft. |
| `qa_approve_heal` | `run_id` | Applies pending `.qa-runs/<run_id>/*.patch.json` selector updates to `.qa-cache/*.lock.json`. |

---

## Specialist Training & Full-Scale Overnight Run (`--full`)

The training pipeline synthesizes desktop UI tasks (`self_heal` and `visual_bug`) across OOD-split `(template_id, theme_id)` pairs, validates zero split leakage, and fine-tunes `mlx-community/Qwen3.5-2B-4bit`.

### Smoke Verification Run

```bash
uv --directory packages/training run --python 3.13 python -m deskqa_train.generate_dataset --smoke
uv --directory packages/training run --python 3.13 python -m deskqa_train.build_jsonl
uv --directory packages/training run --python 3.13 python -m deskqa_train.train_sft_mlx --smoke
```

### Full-Scale Overnight Run (Apple Silicon / MLX)

```bash
uv --directory packages/training run --python 3.13 python -m deskqa_train.generate_dataset --full && \
uv --directory packages/training run --python 3.13 python -m deskqa_train.build_jsonl && \
uv --directory packages/training run --python 3.13 python -m deskqa_train.train_sft_mlx --full
```

If you captured verified real-app traces via `deskqa discover --record-trace` or `deskqa run --record-trace`, export them first with `deskqa train export --out datasets/live_traces.jsonl` before running `build_jsonl` so they are merged into the `train` split.

### CUDA Fallback (`train_sft_torch`)

On Linux/CUDA hosts, install the `cuda` optional dependency group and run the PyTorch/PEFT trainer:

```bash
uv --directory packages/training sync --extra cuda --python 3.13
uv --directory packages/training run --python 3.13 python -m deskqa_train.train_sft_torch --full
```

### Benchmark Evaluation

```bash
deskqa eval --split test_ood
```

---

## License

[MIT](./LICENSE)
