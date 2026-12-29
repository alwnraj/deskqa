# TODO

## Codebase Simplification / 50% Reduction

Measured baseline (excluding `pnpm-lock.yaml`): **19,923 authored lines** across 70 files (**13,107** production + **5,688** tests + **1,128** fixtures).

| Area | Files | Lines | Share of Prod |
| --- | ---: | ---: | ---: |
| `packages/core/src` | 22 | 6,225 | 47.5% |
| `packages/training/src` | 16 | 4,187 | 31.9% |
| `packages/cli/src` | 4 | 2,270 | 17.3% |
| `packages/mcp/src` | 3 | 240 | 1.8% |
| `notebooks/` | 1 | 185 | 1.4% |
| **Production total** | **46** | **13,107** | **100%** |
| Tests (`core`, `training`, `cli`, `mcp`) | 18 | 5,688 | — |
| Fixtures (`noteflow-app` + YAML spec) | 5 | 1,128 | — |

### Options

- [ ] **Option 1 — Lossless cleanup (~25–35% smaller, ~3,300–4,500 prod lines removed)**
  - Keep every feature and test; simplify and deduplicate.
  - Core runner & CLI (~1,400–1,800 lines): tighten `packages/core/src/runner/run-suite.ts` (1,106), `packages/core/src/vision/patch-matcher.ts` (706), `packages/cli/src/bin.ts` (684), `packages/core/src/driver/adapter.ts` (544), and `packages/core/src/vlm/client.ts` (510).
  - Inline HTML/CSS/JS surfaces (~700–1,000 lines): deduplicate shared helpers across `packages/cli/src/recorder/html.ts` (1,109) and `packages/core/src/evidence/html-report.ts` (1,069) without sacrificing accessibility or responsive polish.
  - Training stack (~1,000–1,400 lines): slim `packages/training/src/deskqa_train/apps/catalog.py` (1,103) and factor shared scaffolding across `train_sft_mlx.py` (298) and `train_sft_torch.py` (383).
  - Tests (~1,500–2,000 lines): extract shared factories/helpers across `packages/cli/src/__tests__/cli.test.ts` (658) and core/training test suites.

- [ ] **Option 2 — True 50%+ reduction (core visual QA runner scope, ~6,000–6,500 lines remaining)**
  - Move or drop `packages/training` (5,798 total lines: 4,187 prod + 1,611 tests), keeping `notebooks/train_deskqa_colab.ipynb` as the training entry point.
  - Apply ~25–30% cleanup across `packages/core`, `packages/cli`, and `packages/mcp` (`record` → `run` → `report.html` → `approve` → `mcp`).

- [ ] **Option 3 — Hybrid (~45–50% reduction)**
  - Keep minimal MLX training pipeline (`generate_dataset.py`, `build_jsonl.py`, `train_sft_mlx.py`, `serve_mlx.py`).
  - Drop `train_sft_torch.py`, `rl_rewards.py`, and `--vm lume`.
  - Trim `apps/catalog.py` from 4 simulated apps to 2 and apply the TypeScript cleanup from Option 1.

*Note: Reaching 50% without dropping any secondary subsystem would require golfing code into hard-to-maintain shapes or stripping accessibility/audit hardening.*
