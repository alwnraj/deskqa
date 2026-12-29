# DeskQA OOD Evaluation Report

- **Generated:** 2026-12-29T01:31:09.316243+00:00
- **Split:** `test_ood` (14 samples)
- **Base Model:** `mlx-community/Qwen3.5-2B-4bit`
- **Specialist Adapter:** `artifacts/specialist-lora`

## Base vs. Specialist (OOD)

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
