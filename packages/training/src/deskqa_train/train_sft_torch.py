from __future__ import annotations

import argparse
import importlib
import json
from dataclasses import asdict, dataclass
from pathlib import Path
from typing import Any

from deskqa_train.generate_dataset import find_repo_root

DEFAULT_TORCH_MODEL = "Qwen/Qwen3.5-2B"
DEFAULT_TORCH_FALLBACK_MODEL = "Qwen/Qwen2.5-VL-3B-Instruct"


@dataclass(frozen=True)
class TorchTrainPlan:
    mode: str
    model: str
    data_dir: str
    output_path: str
    progress_file: str
    cuda_available: bool
    vram_gb: float
    quantization: str
    batch_size: int
    gradient_accumulation_steps: int
    max_seq_length: int
    gradient_checkpointing: bool
    lora_rank: int
    lora_alpha: int
    lora_dropout: float
    learning_rate: float
    iters: int
    epochs: int
    bf16: bool


def detect_cuda_vram_gb() -> tuple[bool, float]:
    """Return (cuda_available, total_vram_gb) without requiring torch at import time."""
    try:
        torch = importlib.import_module("torch")
    except ImportError:
        return False, 0.0

    try:
        if not torch.cuda.is_available():
            return False, 0.0
        props = torch.cuda.get_device_properties(0)
        return True, round(float(props.total_memory) / (1024**3), 2)
    except Exception:
        return False, 0.0


def auto_size_torch_config(
    vram_gb: float,
    *,
    cuda_available: bool = True,
    smoke: bool,
    model: str = DEFAULT_TORCH_MODEL,
    data_dir: Path | None = None,
    output_path: Path | None = None,
    iters_override: int | None = None,
) -> TorchTrainPlan:
    repo_root = find_repo_root()
    resolved_data = (data_dir or (repo_root / "datasets" / "splits")).resolve()
    resolved_out = (output_path or (repo_root / "artifacts" / "specialist-lora")).resolve()
    progress_file = resolved_out / "train-progress.jsonl"

    effective_vram = vram_gb if vram_gb > 0 else 16.0
    if effective_vram <= 12.0:
        batch_size = 1
        grad_accum = 2 if smoke else 8
        max_seq_length = 2048
        gradient_checkpointing = True
        lora_rank = 8
        lora_alpha = 16
        default_iters = 30 if smoke else 400
    elif effective_vram <= 20.0:
        batch_size = 1
        grad_accum = 1 if smoke else 4
        max_seq_length = 3072
        gradient_checkpointing = True
        lora_rank = 8 if smoke else 16
        lora_alpha = 16 if smoke else 32
        default_iters = 30 if smoke else 500
    else:
        batch_size = 2 if effective_vram >= 40.0 else 1
        grad_accum = 2 if smoke else 4
        max_seq_length = 4096
        gradient_checkpointing = effective_vram < 40.0
        lora_rank = 16
        lora_alpha = 32
        default_iters = 40 if smoke else 600

    iters = iters_override if iters_override is not None else default_iters
    epochs = 1 if smoke else 3

    return TorchTrainPlan(
        mode="smoke" if smoke else "full",
        model=model,
        data_dir=str(resolved_data),
        output_path=str(resolved_out),
        progress_file=str(progress_file),
        cuda_available=cuda_available,
        vram_gb=round(vram_gb, 2),
        quantization="4bit-nf4",
        batch_size=batch_size,
        gradient_accumulation_steps=grad_accum,
        max_seq_length=max_seq_length,
        gradient_checkpointing=gradient_checkpointing,
        lora_rank=lora_rank,
        lora_alpha=lora_alpha,
        lora_dropout=0.05,
        learning_rate=1e-4,
        iters=iters,
        epochs=epochs,
        bf16=True,
    )


def _load_split_rows(jsonl_path: Path) -> list[dict[str, Any]]:
    if not jsonl_path.exists():
        raise FileNotFoundError(f"Missing dataset split: {jsonl_path}")
    rows: list[dict[str, Any]] = []
    for line in jsonl_path.read_text(encoding="utf-8").splitlines():
        stripped = line.strip()
        if stripped:
            rows.append(json.loads(stripped))
    return rows


def _format_hf_messages(row: dict[str, Any], image_obj: Any) -> list[dict[str, Any]]:
    formatted: list[dict[str, Any]] = []
    messages = row["messages"]
    placed_image = False
    for msg in messages:
        role = msg["role"]
        content = msg["content"]
        if role == "user" and not placed_image:
            formatted.append(
                {
                    "role": "user",
                    "content": [
                        {"type": "image", "image": image_obj},
                        {"type": "text", "text": str(content)},
                    ],
                }
            )
            placed_image = True
        else:
            formatted.append({"role": role, "content": str(content)})
    return formatted


def run_torch_training(plan: TorchTrainPlan) -> dict[str, Any]:
    missing: list[str] = []
    mods: dict[str, Any] = {}
    for pkg in ("torch", "transformers", "peft"):
        try:
            mods[pkg] = importlib.import_module(pkg)
        except ImportError:
            missing.append(pkg)
    if missing:
        raise RuntimeError(
            f"Missing CUDA training dependencies ({', '.join(missing)}). "
            "Install optional CUDA extras via `uv --directory packages/training sync --extra cuda`."
        )

    torch = mods["torch"]
    transformers = mods["transformers"]
    peft = mods["peft"]

    if not torch.cuda.is_available():
        raise RuntimeError(
            "CUDA GPU is not available for train_sft_torch. "
            "Run on a CUDA machine or use `python -m deskqa_train.train_sft_mlx` on Apple Silicon."
        )

    from PIL import Image

    data_dir = Path(plan.data_dir)
    train_rows = _load_split_rows(data_dir / "train.jsonl")
    if not train_rows:
        raise ValueError(f"Training split {data_dir / 'train.jsonl'} is empty.")

    out_dir = Path(plan.output_path)
    out_dir.mkdir(parents=True, exist_ok=True)
    progress_path = Path(plan.progress_file)
    if progress_path.exists():
        progress_path.unlink()

    compute_dtype = (
        torch.bfloat16
        if plan.bf16 and torch.cuda.is_bf16_supported()
        else torch.float16
    )

    quant_config = None
    try:
        importlib.import_module("bitsandbytes")
        quant_config = transformers.BitsAndBytesConfig(
            load_in_4bit=True,
            bnb_4bit_quant_type="nf4",
            bnb_4bit_use_double_quant=True,
            bnb_4bit_compute_dtype=compute_dtype,
        )
    except ImportError:
        quant_config = None

    processor = transformers.AutoProcessor.from_pretrained(
        plan.model, trust_remote_code=True
    )
    model_cls = getattr(
        transformers,
        "AutoModelForImageTextToText",
        getattr(transformers, "AutoModelForVision2Seq", None),
    )
    if model_cls is None:
        raise RuntimeError("Installed transformers does not expose a VLM AutoModel class.")

    load_kwargs: dict[str, Any] = {
        "torch_dtype": compute_dtype,
        "device_map": "auto",
        "trust_remote_code": True,
    }
    if quant_config is not None:
        load_kwargs["quantization_config"] = quant_config

    model = model_cls.from_pretrained(plan.model, **load_kwargs)
    if plan.gradient_checkpointing and hasattr(model, "gradient_checkpointing_enable"):
        model.gradient_checkpointing_enable()

    if quant_config is not None and hasattr(peft, "prepare_model_for_kbit_training"):
        model = peft.prepare_model_for_kbit_training(model)

    lora_config = peft.LoraConfig(
        r=plan.lora_rank,
        lora_alpha=plan.lora_alpha,
        lora_dropout=plan.lora_dropout,
        bias="none",
        task_type="CAUSAL_LM",
        target_modules=[
            "q_proj",
            "k_proj",
            "v_proj",
            "o_proj",
            "gate_proj",
            "up_proj",
            "down_proj",
        ],
    )
    model = peft.get_peft_model(model, lora_config)
    model.train()

    optimizer = torch.optim.AdamW(
        [p for p in model.parameters() if p.requires_grad],
        lr=plan.learning_rate,
    )
    optimizer.zero_grad()

    losses: list[float] = []
    step = 0
    accum = 0
    micro_idx = 0
    while step < plan.iters:
        row = train_rows[micro_idx % len(train_rows)]
        micro_idx += 1

        with Image.open(row["images"][0]) as img:
            rgb_image = img.convert("RGB")

        full_msgs = _format_hf_messages(row, rgb_image)
        prompt_msgs = full_msgs[:-1]

        prompt_text = processor.apply_chat_template(
            prompt_msgs, tokenize=False, add_generation_prompt=True
        )
        full_text = processor.apply_chat_template(
            full_msgs, tokenize=False, add_generation_prompt=False
        )

        prompt_inputs = processor(
            text=[prompt_text],
            images=[rgb_image],
            return_tensors="pt",
            truncation=True,
            max_length=plan.max_seq_length,
        )
        batch = processor(
            text=[full_text],
            images=[rgb_image],
            return_tensors="pt",
            truncation=True,
            max_length=plan.max_seq_length,
        )
        prompt_len = int(prompt_inputs["input_ids"].shape[1])

        device = next(model.parameters()).device
        batch = {
            k: v.to(device) if hasattr(v, "to") else v for k, v in batch.items()
        }
        labels = batch["input_ids"].clone()
        labels[:, :prompt_len] = -100
        batch["labels"] = labels

        outputs = model(**batch)
        loss = outputs.loss / float(plan.gradient_accumulation_steps)
        loss.backward()
        accum += 1

        if accum >= plan.gradient_accumulation_steps:
            optimizer.step()
            optimizer.zero_grad()
            accum = 0
            step += 1
            raw_loss = float(outputs.loss.detach().cpu().item())
            losses.append(raw_loss)
            with progress_path.open("a", encoding="utf-8") as fh:
                fh.write(json.dumps({"iteration": step, "train_loss": raw_loss}) + "\n")

    model.save_pretrained(str(out_dir))
    processor.save_pretrained(str(out_dir))

    return {
        "mode": plan.mode,
        "model": plan.model,
        "vram_gb": plan.vram_gb,
        "adapter_path": str(out_dir),
        "initial_loss": losses[0] if losses else None,
        "final_loss": losses[-1] if losses else None,
        "loss_decreased": bool(losses and losses[-1] < losses[0]),
    }


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description=(
            "CUDA fallback 4-bit QLoRA / PEFT trainer for deskqa specialist VLM. "
            f"Supports models like {DEFAULT_TORCH_MODEL} and {DEFAULT_TORCH_FALLBACK_MODEL}."
        )
    )
    group = parser.add_mutually_exclusive_group()
    group.add_argument("--smoke", action="store_true", help="Short smoke fine-tune run.")
    group.add_argument("--full", action="store_true", help="Full-scale QLoRA run.")
    parser.add_argument("--model", default=DEFAULT_TORCH_MODEL)
    parser.add_argument("--data", type=Path, default=None)
    parser.add_argument("--output-path", type=Path, default=None)
    parser.add_argument("--iters", type=int, default=None)
    parser.add_argument("--dry-run", action="store_true")
    args = parser.parse_args(argv)

    smoke = not args.full
    cuda_available, vram_gb = detect_cuda_vram_gb()
    plan = auto_size_torch_config(
        vram_gb,
        cuda_available=cuda_available,
        smoke=smoke,
        model=args.model,
        data_dir=args.data,
        output_path=args.output_path,
        iters_override=args.iters,
    )

    if args.dry_run:
        print(
            json.dumps(
                {
                    "plan": asdict(plan),
                    "fallback_models": [DEFAULT_TORCH_MODEL, DEFAULT_TORCH_FALLBACK_MODEL],
                },
                indent=2,
            )
        )
        return 0

    summary = run_torch_training(plan)
    print(json.dumps(summary, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
