# DeskQA OOD Evaluation Report

- **Generated:** 2026-12-28T19:25:26.779390+00:00
- **Split:** `test_ood` (14 samples)
- **Base Model:** `mlx-community/Qwen3.5-2B-4bit`
- **Specialist Adapter:** `/Users/AlwinRajkumar/Desktop/resume/deskqa/artifacts/specialist-lora`

## Base vs. Specialist (OOD)

| Metric | Base | Specialist | Delta |
| --- | ---: | ---: | ---: |
| Schema-Valid Rate | 21.4% | 78.6% | +57.1 pp |
| Self-Heal Exact `ax_index` Acc (6) | 0.0% | 100.0% | +100.0 pp |
| Self-Heal Mean Reward | 0.0167 | 1.0000 | +0.9833 |
| Visual Bug `has_bug` Acc (8) | 12.5% | 62.5% | +50.0 pp |
| Visual Bug Category Acc | 0.0% | 50.0% | +50.0 pp |
| Visual Bug Mean Reward | 0.0638 | 0.5545 | +0.4907 |
| Overall Mean Reward | 0.0436 | 0.7454 | +0.7018 |
| Avg Latency (ms) | 6319.9 | 5473.5 | -846.5 ms |
