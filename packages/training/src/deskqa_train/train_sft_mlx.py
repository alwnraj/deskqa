from __future__ import annotations

import argparse
import json
import os
import subprocess
import sys
from dataclasses import asdict, dataclass
from pathlib import Path
from typing import Any

from deskqa_train.generate_dataset import find_repo_root

DEFAULT_MLX_MODEL = "mlx-community/Qwen3.5-2B-4bit"


@dataclass(frozen=True)
class MlxTrainPlan:
    mode: str
    model: str
    data_dir: str
    output_path: str
    progress_file: str
    host_ram_gb: float
    batch_size: int
    gradient_accumulation_steps: int
    max_seq_length: int
    grad_checkpoint: bool
    lora_rank: int
    lora_alpha: float
    learning_rate: float
    iters: int
    steps_per_report: int
    steps_per_eval: int
    steps_per_save: int
    max_memory_gb: float


def get_host_ram_gb() -> float:
    if sys.platform == "darwin":
        try:
            out = subprocess.check_output(
                ["sysctl", "-n", "hw.memsize"], text=True, timeout=3
            ).strip()
            return round(int(out) / (1024**3), 2)
        except Exception:
            pass
    try:
        pages = os.sysconf("SC_PHYS_PAGES")
        page_size = os.sysconf("SC_PAGE_SIZE")
        if pages > 0 and page_size > 0:
            return round((pages * page_size) / (1024**3), 2)
    except Exception:
        pass
    return 16.0


def auto_size_training_config(
    host_ram_gb: float,
    *,
    smoke: bool,
    model: str = DEFAULT_MLX_MODEL,
    data_dir: Path | None = None,
    output_path: Path | None = None,
    iters_override: int | None = None,
) -> MlxTrainPlan:
    repo_root = find_repo_root()
    resolved_data = (data_dir or (repo_root / "datasets" / "splits")).resolve()
    resolved_out = (output_path or (repo_root / "artifacts" / "specialist-lora")).resolve()
    progress_file = resolved_out / "train-progress.jsonl"

    if host_ram_gb <= 18.0:
        batch_size = 1
        grad_accum = 1 if smoke else 4
        grad_checkpoint = True
        max_seq_length = 3072
        max_memory_gb = round(max(8.0, host_ram_gb - 3.0), 1)
        lora_rank = 8 if smoke else 16
        lora_alpha = 16.0 if smoke else 32.0
        default_iters = 30 if smoke else 400
    else:
        batch_size = 2 if host_ram_gb >= 32.0 else 1
        grad_accum = 2 if smoke else 4
        grad_checkpoint = host_ram_gb < 32.0
        max_seq_length = 4096
        max_memory_gb = round(max(12.0, host_ram_gb - 4.0), 1)
        lora_rank = 8 if smoke else 16
        lora_alpha = 16.0 if smoke else 32.0
        default_iters = 40 if smoke else 500

    iters = iters_override if iters_override is not None else default_iters
    steps_per_eval = 10 if smoke else 50
    steps_per_save = 10 if smoke else 50

    return MlxTrainPlan(
        mode="smoke" if smoke else "full",
        model=model,
        data_dir=str(resolved_data),
        output_path=str(resolved_out),
        progress_file=str(progress_file),
        host_ram_gb=host_ram_gb,
        batch_size=batch_size,
        gradient_accumulation_steps=grad_accum,
        max_seq_length=max_seq_length,
        grad_checkpoint=grad_checkpoint,
        lora_rank=lora_rank,
        lora_alpha=lora_alpha,
        learning_rate=1e-4,
        iters=iters,
        steps_per_report=1,
        steps_per_eval=steps_per_eval,
        steps_per_save=steps_per_save,
        max_memory_gb=max_memory_gb,
    )


def build_mlx_train_command(
    plan: MlxTrainPlan, *, python_executable: str | None = None
) -> list[str]:
    cmd = [
        python_executable or sys.executable,
        "-m",
        "mlx_vlm.train",
        "--task",
        "vlm",
        "--algorithm",
        "sft",
        "--train-type",
        "lora",
        "--model",
        plan.model,
        "--data",
        plan.data_dir,
        "--train-split",
        "train",
        "--validation-split",
        "val",
        "--output-path",
        plan.output_path,
        "--batch-size",
        str(plan.batch_size),
        "--gradient-accumulation-steps",
        str(plan.gradient_accumulation_steps),
        "--max-seq-length",
        str(plan.max_seq_length),
        "--train-on-completions",
        "--lora-rank",
        str(plan.lora_rank),
        "--lora-alpha",
        str(plan.lora_alpha),
        "--learning-rate",
        str(plan.learning_rate),
        "--iters",
        str(plan.iters),
        "--steps-per-report",
        str(plan.steps_per_report),
        "--steps-per-eval",
        str(plan.steps_per_eval),
        "--steps-per-save",
        str(plan.steps_per_save),
        "--val-batches",
        "-1",
        "--max-memory-gb",
        str(plan.max_memory_gb),
        "--progress-file",
        plan.progress_file,
        "--dataset-config",
        json.dumps({"chat_template_kwargs": {"enable_thinking": False}}),
    ]
    if plan.grad_checkpoint:
        cmd.append("--grad-checkpoint")
    return cmd


def parse_train_progress(progress_file: Path) -> dict[str, Any]:
    if not progress_file.exists():
        return {"events": 0, "train_losses": [], "val_losses": []}

    train_losses: list[dict[str, Any]] = []
    val_losses: list[dict[str, Any]] = []
    events = 0
    for line in progress_file.read_text(encoding="utf-8").splitlines():
        raw = line.strip()
        if not raw:
            continue
        events += 1
        row = json.loads(raw)
        step = row.get("iteration", row.get("step", row.get("iter")))
        loss_val = row.get("train_loss", row.get("loss"))
        val_loss = row.get("val_loss")
        kind = str(row.get("event", row.get("type", ""))).lower()
        if loss_val is not None and "val" not in kind:
            train_losses.append({"step": step, "loss": float(loss_val)})
        if val_loss is not None:
            val_losses.append({"step": step, "loss": float(val_loss)})

    initial_loss = train_losses[0]["loss"] if train_losses else None
    final_loss = train_losses[-1]["loss"] if train_losses else None
    first_window = (
        sum(x["loss"] for x in train_losses[:3]) / min(3, len(train_losses))
        if train_losses
        else None
    )
    last_window = (
        sum(x["loss"] for x in train_losses[-3:]) / min(3, len(train_losses))
        if train_losses
        else None
    )
    min_loss = min((x["loss"] for x in train_losses), default=None)

    return {
        "events": events,
        "train_losses": train_losses,
        "val_losses": val_losses,
        "initial_loss": initial_loss,
        "final_loss": final_loss,
        "first_3_mean_loss": round(first_window, 4) if first_window is not None else None,
        "last_3_mean_loss": round(last_window, 4) if last_window is not None else None,
        "min_loss": min_loss,
        "loss_decreased": (
            (final_loss < initial_loss or last_window < first_window)
            if (initial_loss is not None and final_loss is not None and first_window is not None and last_window is not None)
            else False
        ),
    }


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description="Fine-tune local VLM specialist with 4-bit QLoRA via mlx_vlm.train."
    )
    group = parser.add_mutually_exclusive_group()
    group.add_argument("--smoke", action="store_true", help="Short smoke fine-tune run.")
    group.add_argument("--full", action="store_true", help="Full-scale overnight run.")
    parser.add_argument("--model", default=DEFAULT_MLX_MODEL)
    parser.add_argument("--data", type=Path, default=None)
    parser.add_argument("--output-path", type=Path, default=None)
    parser.add_argument("--iters", type=int, default=None)
    parser.add_argument("--dry-run", action="store_true")
    args = parser.parse_args(argv)

    smoke = not args.full
    host_ram_gb = get_host_ram_gb()
    plan = auto_size_training_config(
        host_ram_gb,
        smoke=smoke,
        model=args.model,
        data_dir=args.data,
        output_path=args.output_path,
        iters_override=args.iters,
    )

    if args.dry_run:
        print(json.dumps({"plan": asdict(plan), "command": build_mlx_train_command(plan)}, indent=2))
        return 0

    data_path = Path(plan.data_dir)
    if not (data_path / "train.jsonl").exists():
        raise FileNotFoundError(
            f"Missing training split at {data_path / 'train.jsonl'}. Run build_jsonl first."
        )

    out_dir = Path(plan.output_path)
    out_dir.mkdir(parents=True, exist_ok=True)
    progress_path = Path(plan.progress_file)
    if progress_path.exists():
        progress_path.unlink()

    cmd = build_mlx_train_command(plan)
    subprocess.run(cmd, check=True)

    adapter_weights = out_dir / "adapters.safetensors"
    if not adapter_weights.exists():
        raise RuntimeError(
            f"Training finished without producing {adapter_weights}."
        )

    progress = parse_train_progress(progress_path)
    summary = {
        "mode": plan.mode,
        "model": plan.model,
        "host_ram_gb": plan.host_ram_gb,
        "adapter_path": str(out_dir),
        "adapters_safetensors": str(adapter_weights),
        "initial_loss": progress["initial_loss"],
        "final_loss": progress["final_loss"],
        "first_3_mean_loss": progress["first_3_mean_loss"],
        "last_3_mean_loss": progress["last_3_mean_loss"],
        "min_loss": progress["min_loss"],
        "loss_decreased": progress["loss_decreased"],
        "val_losses": progress["val_losses"],
    }
    print(json.dumps(summary, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
