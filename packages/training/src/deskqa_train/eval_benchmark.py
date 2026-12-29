from __future__ import annotations

import argparse
import gc
import json
import re
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from pydantic import ValidationError

from deskqa_train.generate_dataset import find_repo_root
from deskqa_train.rl_rewards import (
    compute_box_iou,
    reward_self_heal,
    reward_visual_bug,
)
from deskqa_train.schemas import GroundingAction, VisualBugTriage

DEFAULT_EVAL_MODEL = "mlx-community/Qwen3.5-2B-4bit"

_THINK_BLOCK_RE = re.compile(r"<think>[\s\S]*?</think>", re.IGNORECASE)
_THINK_OPEN_RE = re.compile(r"<think>[\s\S]*$", re.IGNORECASE)
_FENCE_RE = re.compile(r"```(?:json)?\s*([\s\S]*?)\s*```", re.IGNORECASE)


def strip_think_and_extract_json(raw: str) -> dict[str, Any] | None:
    if not isinstance(raw, str):
        return None
    cleaned = _THINK_BLOCK_RE.sub("", raw).strip()
    if "<think>" in cleaned.lower():
        cleaned = _THINK_OPEN_RE.sub("", cleaned).strip()
    fence = _FENCE_RE.search(cleaned)
    if fence and fence.group(1):
        cleaned = fence.group(1).strip()
    try:
        parsed = json.loads(cleaned)
    except json.JSONDecodeError:
        start = cleaned.find("{")
        end = cleaned.rfind("}")
        if start == -1 or end <= start:
            return None
        try:
            parsed = json.loads(cleaned[start : end + 1])
        except json.JSONDecodeError:
            return None
    return parsed if isinstance(parsed, dict) else None


def load_meta_split(split: str, *, repo_root: Path | None = None, limit: int | None = None) -> list[dict[str, Any]]:
    root = repo_root or find_repo_root()
    meta_path = root / "datasets" / "splits" / f"{split}.meta.jsonl"
    if not meta_path.exists():
        raise FileNotFoundError(
            f"Missing metadata split at {meta_path}. Run `python -m deskqa_train.build_jsonl` first."
        )
    rows: list[dict[str, Any]] = []
    for line in meta_path.read_text(encoding="utf-8").splitlines():
        stripped = line.strip()
        if stripped:
            rows.append(json.loads(stripped))
    if not rows:
        raise ValueError(f"Metadata split {meta_path} is empty.")
    if limit is not None:
        if limit <= 0:
            raise ValueError("--limit must be a positive integer.")
        rows = rows[:limit]
    return rows


def evaluate_prediction(
    row: dict[str, Any], raw_output: str, latency_ms: float
) -> dict[str, Any]:
    task_type = str(row["task_type"])
    truth = dict(row["truth"])
    parsed = strip_think_and_extract_json(raw_output)

    schema_valid = False
    error_detail: str | None = None
    point_in_box: bool | None = None
    box_iou: float | None = None
    has_bug_match: bool | None = None
    category_match: bool | None = None
    reward = 0.0

    if task_type == "self_heal":
        if parsed is None:
            error_detail = "Output did not contain valid JSON object."
        else:
            try:
                pred = GroundingAction.model_validate(parsed)
                schema_valid = True
                reward = reward_self_heal(parsed, truth)
                raw_box = truth.get("target_norm_box") or truth.get("target_box")
                if isinstance(raw_box, (list, tuple)) and len(raw_box) == 4:
                    x1, y1, x2, y2 = (float(v) for v in raw_box)
                    point_in_box = (
                        x1 <= pred.norm_x <= x2 and y1 <= pred.norm_y <= y2
                    )
                    if pred.target_box is not None:
                        box_iou = round(
                            compute_box_iou(pred.target_box, (x1, y1, x2, y2)), 6
                        )
                    else:
                        box_iou = 0.0
            except ValidationError as exc:
                error_detail = str(exc)
    elif task_type == "visual_bug":
        if parsed is None:
            error_detail = "Output did not contain valid JSON object."
        else:
            try:
                pred = VisualBugTriage.model_validate(parsed)
                schema_valid = True
                reward = reward_visual_bug(parsed, truth)
                has_bug_match = pred.has_bug == bool(truth.get("has_bug"))
                category_match = pred.bug_category == str(truth.get("bug_category"))
            except ValidationError as exc:
                error_detail = str(exc)
    else:
        raise ValueError(f"Unsupported task_type: {task_type}")

    return {
        "id": str(row["id"]),
        "task_type": task_type,
        "template_id": str(row["template_id"]),
        "theme_id": str(row["theme_id"]),
        "schema_valid": schema_valid,
        "reward": round(float(reward), 6),
        "point_in_box": point_in_box,
        "box_iou": box_iou,
        "has_bug_match": has_bug_match,
        "category_match": category_match,
        "latency_ms": round(float(latency_ms), 2),
        "parsed": parsed,
        "error": error_detail,
        "raw_output": raw_output,
    }


def _safe_rate(num: int, den: int) -> float:
    return round(num / den, 4) if den > 0 else 0.0


def _safe_mean(values: list[float]) -> float:
    return round(sum(values) / len(values), 4) if values else 0.0


def aggregate_metrics(records: list[dict[str, Any]]) -> dict[str, Any]:
    total = len(records)
    schema_valid_count = sum(1 for r in records if r["schema_valid"])
    sh = [r for r in records if r["task_type"] == "self_heal"]
    vb = [r for r in records if r["task_type"] == "visual_bug"]

    sh_box_eval = [r for r in sh if r["point_in_box"] is not None]
    sh_hit = sum(1 for r in sh_box_eval if r["point_in_box"])
    sh_ious = [float(r["box_iou"]) for r in sh if r["box_iou"] is not None]

    vb_has_bug_ok = sum(1 for r in vb if r["has_bug_match"] is True)
    vb_cat_ok = sum(1 for r in vb if r["category_match"] is True)

    return {
        "total": total,
        "schema_valid_count": schema_valid_count,
        "schema_valid_rate": _safe_rate(schema_valid_count, total),
        "overall_mean_reward": _safe_mean([float(r["reward"]) for r in records]),
        "avg_latency_ms": round(
            sum(float(r["latency_ms"]) for r in records) / total, 2
        )
        if total > 0
        else 0.0,
        "self_heal": {
            "count": len(sh),
            "schema_valid_rate": _safe_rate(
                sum(1 for r in sh if r["schema_valid"]), len(sh)
            ),
            "point_in_box_accuracy": _safe_rate(sh_hit, len(sh_box_eval)),
            "mean_box_iou": _safe_mean(sh_ious),
            "mean_reward": _safe_mean([float(r["reward"]) for r in sh]),
        },
        "visual_bug": {
            "count": len(vb),
            "schema_valid_rate": _safe_rate(
                sum(1 for r in vb if r["schema_valid"]), len(vb)
            ),
            "has_bug_accuracy": _safe_rate(vb_has_bug_ok, len(vb)),
            "category_accuracy": _safe_rate(vb_cat_ok, len(vb)),
            "mean_reward": _safe_mean([float(r["reward"]) for r in vb]),
        },
    }


def _release_mlx_memory() -> None:
    gc.collect()
    try:
        import mlx.core as mx

        if hasattr(mx, "clear_cache"):
            mx.clear_cache()
        elif hasattr(mx, "metal") and hasattr(mx.metal, "clear_cache"):
            mx.metal.clear_cache()
    except Exception:
        pass


def _build_prompt(
    mlx_vlm: Any,
    processor: Any,
    config: Any,
    prompt_messages: list[dict[str, Any]],
) -> str:
    try:
        return mlx_vlm.apply_chat_template(
            processor,
            config,
            prompt_messages,
            add_generation_prompt=True,
            num_images=1,
            enable_thinking=False,
        )
    except TypeError:
        return mlx_vlm.apply_chat_template(
            processor,
            config,
            prompt_messages,
            add_generation_prompt=True,
            num_images=1,
        )


def _generate_one(
    mlx_vlm: Any,
    model: Any,
    processor: Any,
    prompt_text: str,
    screenshot_path: str,
    max_tokens: int,
) -> str:
    kwargs: dict[str, Any] = {
        "image": [screenshot_path],
        "temperature": 0.0,
        "max_tokens": max_tokens,
        "enable_thinking": False,
        "verbose": False,
    }
    try:
        result = mlx_vlm.generate(model, processor, prompt_text, **kwargs)
    except TypeError:
        kwargs.pop("enable_thinking", None)
        result = mlx_vlm.generate(model, processor, prompt_text, **kwargs)
    return result.text if hasattr(result, "text") else str(result)


def evaluate_model_on_rows(
    *,
    model_id: str,
    adapter_path: Path | None,
    rows: list[dict[str, Any]],
    max_tokens: int = 512,
) -> dict[str, Any]:
    import mlx_vlm

    load_start = time.perf_counter()
    model, processor = mlx_vlm.load(
        model_id,
        adapter_path=str(adapter_path) if adapter_path is not None else None,
    )
    load_ms = round((time.perf_counter() - load_start) * 1000.0, 2)
    config = getattr(model, "config", None)
    if config is None and hasattr(mlx_vlm, "utils") and hasattr(mlx_vlm.utils, "load_config"):
        config = mlx_vlm.utils.load_config(model_id)

    samples: list[dict[str, Any]] = []
    try:
        for row in rows:
            prompt_messages = [
                {"role": m["role"], "content": m["content"]}
                for m in row["messages"][:-1]
            ]
            prompt_text = _build_prompt(mlx_vlm, processor, config, prompt_messages)
            t0 = time.perf_counter()
            raw_output = _generate_one(
                mlx_vlm,
                model,
                processor,
                prompt_text,
                str(row["screenshot_path"]),
                max_tokens,
            )
            latency_ms = (time.perf_counter() - t0) * 1000.0
            samples.append(evaluate_prediction(row, raw_output, latency_ms))
    finally:
        del model, processor
        _release_mlx_memory()

    return {
        "model": model_id,
        "adapter_path": str(adapter_path) if adapter_path is not None else None,
        "load_ms": load_ms,
        "metrics": aggregate_metrics(samples),
        "samples": samples,
    }


def _fmt_pct(val: float) -> str:
    return f"{val * 100:.1f}%"


def _fmt_delta_pct(base_val: float, spec_val: float) -> str:
    diff = (spec_val - base_val) * 100.0
    sign = "+" if diff >= 0 else ""
    return f"{sign}{diff:.1f} pp"


def _fmt_delta_float(base_val: float, spec_val: float, suffix: str = "") -> str:
    diff = spec_val - base_val
    sign = "+" if diff >= 0 else ""
    return f"{sign}{diff:.4f}{suffix}" if not suffix else f"{sign}{diff:.1f}{suffix}"


def render_eval_markdown(report: dict[str, Any]) -> str:
    base = report["base"]["metrics"]
    spec = report["specialist"]["metrics"]

    lines = [
        "# DeskQA OOD Evaluation Report",
        "",
        f"- **Generated:** {report['generated_at']}",
        f"- **Split:** `{report['split']}` ({report['num_samples']} samples)",
        f"- **Base Model:** `{report['model']}`",
        f"- **Specialist Adapter:** `{report['adapter_path']}`",
        "",
        "## Base vs. Specialist (OOD)",
        "",
        "| Metric | Base | Specialist | Delta |",
        "| --- | ---: | ---: | ---: |",
        f"| Schema-Valid Rate | {_fmt_pct(base['schema_valid_rate'])} | {_fmt_pct(spec['schema_valid_rate'])} | {_fmt_delta_pct(base['schema_valid_rate'], spec['schema_valid_rate'])} |",
        f"| Self-Heal Point-in-Box Acc ({base['self_heal']['count']}) | {_fmt_pct(base['self_heal']['point_in_box_accuracy'])} | {_fmt_pct(spec['self_heal']['point_in_box_accuracy'])} | {_fmt_delta_pct(base['self_heal']['point_in_box_accuracy'], spec['self_heal']['point_in_box_accuracy'])} |",
        f"| Self-Heal Mean Box IoU | {base['self_heal']['mean_box_iou']:.4f} | {spec['self_heal']['mean_box_iou']:.4f} | {_fmt_delta_float(base['self_heal']['mean_box_iou'], spec['self_heal']['mean_box_iou'])} |",
        f"| Self-Heal Mean Reward | {base['self_heal']['mean_reward']:.4f} | {spec['self_heal']['mean_reward']:.4f} | {_fmt_delta_float(base['self_heal']['mean_reward'], spec['self_heal']['mean_reward'])} |",
        f"| Visual Bug `has_bug` Acc ({base['visual_bug']['count']}) | {_fmt_pct(base['visual_bug']['has_bug_accuracy'])} | {_fmt_pct(spec['visual_bug']['has_bug_accuracy'])} | {_fmt_delta_pct(base['visual_bug']['has_bug_accuracy'], spec['visual_bug']['has_bug_accuracy'])} |",
        f"| Visual Bug Category Acc | {_fmt_pct(base['visual_bug']['category_accuracy'])} | {_fmt_pct(spec['visual_bug']['category_accuracy'])} | {_fmt_delta_pct(base['visual_bug']['category_accuracy'], spec['visual_bug']['category_accuracy'])} |",
        f"| Visual Bug Mean Reward | {base['visual_bug']['mean_reward']:.4f} | {spec['visual_bug']['mean_reward']:.4f} | {_fmt_delta_float(base['visual_bug']['mean_reward'], spec['visual_bug']['mean_reward'])} |",
        f"| Overall Mean Reward | {base['overall_mean_reward']:.4f} | {spec['overall_mean_reward']:.4f} | {_fmt_delta_float(base['overall_mean_reward'], spec['overall_mean_reward'])} |",
        f"| Avg Latency (ms) | {base['avg_latency_ms']:.1f} | {spec['avg_latency_ms']:.1f} | {_fmt_delta_float(base['avg_latency_ms'], spec['avg_latency_ms'], ' ms')} |",
        "",
    ]
    return "\n".join(lines)


def write_eval_reports(report: dict[str, Any], out_dir: Path) -> tuple[Path, Path]:
    out_dir.mkdir(parents=True, exist_ok=True)
    json_path = out_dir / "eval-report.json"
    md_path = out_dir / "eval-report.md"
    json_path.write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")
    md_path.write_text(render_eval_markdown(report), encoding="utf-8")
    return json_path, md_path


def _format_artifact_path(path: Path, root: Path) -> str:
    resolved = path.resolve()
    resolved_root = root.resolve()
    if resolved.is_relative_to(resolved_root):
        return resolved.relative_to(resolved_root).as_posix()
    return str(resolved)


def run_benchmark(
    *,
    split: str = "test_ood",
    model: str = DEFAULT_EVAL_MODEL,
    adapter_path: Path | None = None,
    out_dir: Path | None = None,
    limit: int | None = None,
    max_tokens: int = 512,
) -> dict[str, Any]:
    root = find_repo_root().resolve()
    resolved_adapter = (adapter_path or (root / "artifacts" / "specialist-lora")).resolve()
    if not resolved_adapter.exists() or not (resolved_adapter / "adapters.safetensors").exists():
        raise FileNotFoundError(
            f"Specialist adapter weights not found at {resolved_adapter}. "
            "Run `uv --directory packages/training run --python 3.13 python -m deskqa_train.train_sft_mlx --smoke` first."
        )

    rows = load_meta_split(split, repo_root=root, limit=limit)
    base_res = evaluate_model_on_rows(
        model_id=model,
        adapter_path=None,
        rows=rows,
        max_tokens=max_tokens,
    )
    spec_res = evaluate_model_on_rows(
        model_id=model,
        adapter_path=resolved_adapter,
        rows=rows,
        max_tokens=max_tokens,
    )
    adapter_label = _format_artifact_path(resolved_adapter, root)
    spec_res["adapter_path"] = adapter_label

    report = {
        "generated_at": datetime.now(timezone.utc).isoformat(),
        "split": split,
        "num_samples": len(rows),
        "model": model,
        "adapter_path": adapter_label,
        "base": base_res,
        "specialist": spec_res,
    }
    resolved_out = (out_dir or (root / "artifacts")).resolve()
    json_path, md_path = write_eval_reports(report, resolved_out)
    report["report_paths"] = {
        "json": _format_artifact_path(json_path, root),
        "markdown": _format_artifact_path(md_path, root),
    }
    return report


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    root = find_repo_root()
    parser = argparse.ArgumentParser(
        description="Evaluate Base vs. Specialist MLX VLM sequentially on a dataset split."
    )
    parser.add_argument("--split", default="test_ood")
    parser.add_argument("--model", default=DEFAULT_EVAL_MODEL)
    parser.add_argument(
        "--adapter-path",
        type=Path,
        default=root / "artifacts" / "specialist-lora",
    )
    parser.add_argument(
        "--out-dir",
        type=Path,
        default=root / "artifacts",
    )
    parser.add_argument("--limit", type=int, default=None)
    parser.add_argument("--max-tokens", type=int, default=512)
    return parser.parse_args(argv)


def main(argv: list[str] | None = None) -> int:
    args = parse_args(argv)
    report = run_benchmark(
        split=args.split,
        model=args.model,
        adapter_path=args.adapter_path,
        out_dir=args.out_dir,
        limit=args.limit,
        max_tokens=args.max_tokens,
    )
    print(render_eval_markdown(report))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
