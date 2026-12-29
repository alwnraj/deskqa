from __future__ import annotations

import json
import subprocess
import sys
import time
from pathlib import Path
from unittest.mock import patch

import pytest

from deskqa_train import eval_benchmark, serve_mlx, train_sft_mlx, train_sft_torch


class TestTrainSftMlx:
    def test_auto_size_16gb_vs_32gb(self, tmp_path: Path) -> None:
        plan_16 = train_sft_mlx.auto_size_training_config(
            16.0, smoke=True, data_dir=tmp_path, output_path=tmp_path / "out"
        )
        assert plan_16.batch_size == 1
        assert plan_16.grad_checkpoint is True
        assert plan_16.lora_rank == 8
        assert plan_16.iters == 30
        assert plan_16.max_memory_gb == 13.0

        plan_32_full = train_sft_mlx.auto_size_training_config(
            32.0, smoke=False, data_dir=tmp_path, output_path=tmp_path / "out"
        )
        assert plan_32_full.batch_size == 2
        assert plan_32_full.grad_checkpoint is False
        assert plan_32_full.lora_rank == 16
        assert plan_32_full.iters == 500

    def test_build_mlx_train_command(self, tmp_path: Path) -> None:
        plan = train_sft_mlx.auto_size_training_config(
            16.0, smoke=True, data_dir=tmp_path, output_path=tmp_path / "out"
        )
        cmd = train_sft_mlx.build_mlx_train_command(plan, python_executable="/usr/bin/python3")
        assert cmd[:4] == ["/usr/bin/python3", "-m", "mlx_vlm.train", "--task"]
        assert "--train-on-completions" in cmd
        assert "--grad-checkpoint" in cmd
        ds_cfg_idx = cmd.index("--dataset-config") + 1
        assert json.loads(cmd[ds_cfg_idx]) == {
            "chat_template_kwargs": {"enable_thinking": False}
        }

    def test_parse_train_progress(self, tmp_path: Path) -> None:
        progress = tmp_path / "train-progress.jsonl"
        progress.write_text(
            "\n".join(
                [
                    json.dumps({"iteration": 1, "train_loss": 2.4}),
                    json.dumps({"iteration": 2, "train_loss": 1.8}),
                    json.dumps({"iteration": 3, "train_loss": 1.1}),
                    json.dumps({"iteration": 3, "event": "val", "val_loss": 1.25}),
                ]
            )
            + "\n",
            encoding="utf-8",
        )
        parsed = train_sft_mlx.parse_train_progress(progress)
        assert parsed["initial_loss"] == 2.4
        assert parsed["final_loss"] == 1.1
        assert parsed["loss_decreased"] is True
        assert len(parsed["val_losses"]) == 1

    def test_dry_run_cli(self, capsys: pytest.CaptureFixture[str]) -> None:
        rc = train_sft_mlx.main(["--smoke", "--dry-run"])
        assert rc == 0
        payload = json.loads(capsys.readouterr().out)
        assert payload["plan"]["mode"] == "smoke"
        assert "mlx_vlm.train" in payload["command"]


class TestTrainSftTorch:
    def test_auto_size_by_vram(self, tmp_path: Path) -> None:
        small = train_sft_torch.auto_size_torch_config(
            12.0, smoke=True, data_dir=tmp_path, output_path=tmp_path / "out"
        )
        assert small.batch_size == 1
        assert small.gradient_accumulation_steps == 2
        assert small.max_seq_length == 2048
        assert small.quantization == "4bit-nf4"

        large = train_sft_torch.auto_size_torch_config(
            48.0,
            smoke=False,
            model="Qwen/Qwen2.5-VL-3B-Instruct",
            data_dir=tmp_path,
            output_path=tmp_path / "out",
        )
        assert large.batch_size == 2
        assert large.gradient_checkpointing is False
        assert large.lora_rank == 16
        assert large.model == "Qwen/Qwen2.5-VL-3B-Instruct"

    def test_dry_run_cli(self, capsys: pytest.CaptureFixture[str]) -> None:
        rc = train_sft_torch.main(["--full", "--dry-run", "--model", "Qwen/Qwen2.5-VL-3B-Instruct"])
        assert rc == 0
        payload = json.loads(capsys.readouterr().out)
        assert payload["plan"]["mode"] == "full"
        assert payload["plan"]["model"] == "Qwen/Qwen2.5-VL-3B-Instruct"
        assert "Qwen/Qwen3.5-2B" in payload["fallback_models"]

    def test_missing_cuda_or_torch_errors_cleanly(self, tmp_path: Path) -> None:
        plan = train_sft_torch.auto_size_torch_config(
            16.0, smoke=True, data_dir=tmp_path, output_path=tmp_path / "out"
        )
        with pytest.raises(RuntimeError, match="CUDA|Missing CUDA"):
            train_sft_torch.run_torch_training(plan)


class TestServeMlx:
    def test_parse_args_defaults_and_overrides(self) -> None:
        defaults = serve_mlx.parse_args([])
        assert defaults.host == "127.0.0.1"
        assert defaults.port == 8088
        assert defaults.model == "mlx-community/Qwen3.5-2B-4bit"
        assert defaults.adapter_path.name == "specialist-lora"

        custom = serve_mlx.parse_args(
            ["--host", "0.0.0.0", "--port", "9001", "--adapter-path", "/tmp/custom-lora"]
        )
        assert custom.host == "0.0.0.0"
        assert custom.port == 9001
        assert custom.adapter_path == Path("/tmp/custom-lora")

    def test_missing_adapter_exits_nonzero_with_remediation(
        self, tmp_path: Path, capsys: pytest.CaptureFixture[str]
    ) -> None:
        missing = tmp_path / "does-not-exist"
        rc = serve_mlx.main(["--adapter-path", str(missing)])
        assert rc != 0
        err = capsys.readouterr().err
        assert "train_sft_mlx --smoke" in err

        empty_dir = tmp_path / "empty-adapter"
        empty_dir.mkdir()
        rc2 = serve_mlx.main(["--adapter-path", str(empty_dir)])
        assert rc2 != 0
        err2 = capsys.readouterr().err
        assert "adapters.safetensors" in err2

    def test_build_serve_command(self, tmp_path: Path) -> None:
        cmd = serve_mlx.build_serve_command(
            host="127.0.0.1",
            port=8088,
            model="mlx-community/Qwen3.5-2B-4bit",
            adapter_path=tmp_path,
            python_executable="/opt/py313",
        )
        assert cmd == [
            "/opt/py313",
            "-m",
            "mlx_vlm.server",
            "--host",
            "127.0.0.1",
            "--port",
            "8088",
            "--model",
            "mlx-community/Qwen3.5-2B-4bit",
            "--adapter-path",
            str(tmp_path),
        ]

    def test_check_server_ready_states(self) -> None:
        with patch.object(
            serve_mlx,
            "_http_get_json",
            return_value=(200, {"status": "healthy", "model_ready": False, "preload_in_progress": True}),
        ):
            ready, _ = serve_mlx.check_server_ready("http://127.0.0.1:8088")
            assert ready is False

        with patch.object(
            serve_mlx,
            "_http_get_json",
            return_value=(200, {"status": "healthy", "model_ready": True, "loaded_adapter": "/tmp/a"}),
        ):
            ready, info = serve_mlx.check_server_ready("http://127.0.0.1:8088")
            assert ready is True
            assert info is not None and info["loaded_adapter"] == "/tmp/a"

        with patch.object(
            serve_mlx,
            "_http_get_json",
            return_value=(200, {"status": "healthy", "preload_failures": ["boom"]}),
        ):
            with pytest.raises(RuntimeError, match="preload failed"):
                serve_mlx.check_server_ready("http://127.0.0.1:8088")

    def test_terminate_process_group_cleans_up_session(self) -> None:
        proc = subprocess.Popen(
            [sys.executable, "-c", "import time; time.sleep(30)"],
            start_new_session=True,
        )
        time.sleep(0.05)
        assert proc.poll() is None
        serve_mlx.terminate_process_group(proc, grace_seconds=1.0)
        assert proc.poll() is not None


class TestEvalBenchmark:
    def test_strip_think_and_extract_json(self) -> None:
        raw = (
            "<think>\nLet me analyze the screenshot.\n</think>\n"
            "```json\n"
            '{"norm_x":0.25,"norm_y":0.4,"target_box":[0.15,0.35,0.35,0.45],"reasoning":"Matched button."}\n'
            "```"
        )
        parsed = eval_benchmark.strip_think_and_extract_json(raw)
        assert parsed == {
            "norm_x": 0.25,
            "norm_y": 0.4,
            "target_box": [0.15, 0.35, 0.35, 0.45],
            "reasoning": "Matched button.",
        }

        unclosed = '<think>partial reasoning {"a": 1}'
        assert eval_benchmark.strip_think_and_extract_json(unclosed) is None

    def test_evaluate_prediction_and_aggregate_metrics(self, tmp_path: Path) -> None:
        sh_row = {
            "id": "sh-1",
            "task_type": "self_heal",
            "template_id": "invoice_app",
            "theme_id": "dark_compact",
            "truth": {
                "norm_x": 0.25,
                "norm_y": 0.4,
                "target_box": [0.15, 0.35, 0.35, 0.45],
                "target_norm_box": [0.15, 0.35, 0.35, 0.45],
                "reasoning": "Target button",
            },
        }
        vb_row = {
            "id": "vb-1",
            "task_type": "visual_bug",
            "template_id": "workspace_app",
            "theme_id": "warm_paper",
            "truth": {
                "has_bug": True,
                "bug_category": "unexpected_error_dialog",
                "severity": "blocker",
                "evidence_box": [0.2, 0.3, 0.8, 0.7],
                "reasoning": "Error modal visible",
            },
        }

        r1 = eval_benchmark.evaluate_prediction(
            sh_row,
            '<think>ok</think>{"norm_x":0.25,"norm_y":0.4,"target_box":[0.15,0.35,0.35,0.45],"reasoning":"Found"}',
            120.0,
        )
        r2 = eval_benchmark.evaluate_prediction(
            vb_row,
            '{"has_bug":true,"bug_category":"unexpected_error_dialog","severity":"blocker","evidence_box":[0.2,0.3,0.8,0.7],"reasoning":"Modal"}',
            180.0,
        )
        r3_bad = eval_benchmark.evaluate_prediction(
            vb_row,
            '{"has_bug":false,"bug_category":"unexpected_error_dialog","severity":"none","evidence_box":null,"reasoning":"Invalid"}',
            90.0,
        )

        metrics = eval_benchmark.aggregate_metrics([r1, r2, r3_bad])
        assert metrics["total"] == 3
        assert metrics["schema_valid_count"] == 2
        assert metrics["schema_valid_rate"] == pytest.approx(0.6667, abs=1e-4)
        assert metrics["self_heal"]["point_in_box_accuracy"] == 1.0
        assert metrics["self_heal"]["mean_box_iou"] == 1.0
        assert metrics["visual_bug"]["has_bug_accuracy"] == 0.5
        assert metrics["visual_bug"]["category_accuracy"] == 0.5
        assert metrics["avg_latency_ms"] == pytest.approx(130.0, abs=0.01)

        report = {
            "generated_at": "2026-12-28T00:00:00+00:00",
            "split": "test_ood",
            "num_samples": 3,
            "model": "mlx-community/Qwen3.5-2B-4bit",
            "adapter_path": str(tmp_path / "specialist-lora"),
            "base": {"metrics": metrics},
            "specialist": {"metrics": metrics},
        }
        json_path, md_path = eval_benchmark.write_eval_reports(report, tmp_path)
        assert json_path.exists()
        assert md_path.exists()
        md_text = md_path.read_text(encoding="utf-8")
        assert "| Schema-Valid Rate | 66.7% | 66.7% | +0.0 pp |" in md_text
        assert "| Self-Heal Point-in-Box Acc (1) |" in md_text
        assert "| Self-Heal Mean Box IoU |" in md_text

    def test_missing_adapter_raises(self, tmp_path: Path) -> None:
        with pytest.raises(FileNotFoundError, match="Specialist adapter weights not found"):
            eval_benchmark.run_benchmark(
                adapter_path=tmp_path / "missing",
                out_dir=tmp_path,
            )

    def test_run_benchmark_formats_repo_relative_vs_external_paths(
        self, tmp_path: Path
    ) -> None:
        fake_repo = tmp_path / "repo"
        repo_adapter = fake_repo / "artifacts" / "specialist-lora"
        repo_adapter.mkdir(parents=True)
        (repo_adapter / "adapters.safetensors").write_bytes(b"stub")
        repo_artifacts = fake_repo / "artifacts"

        ext_adapter = tmp_path / "external-lora"
        ext_adapter.mkdir(parents=True)
        (ext_adapter / "adapters.safetensors").write_bytes(b"stub")
        ext_out = tmp_path / "external-out"

        sample_metrics = eval_benchmark.aggregate_metrics([])

        def fake_eval_rows(
            *,
            model_id: str,
            adapter_path: Path | None,
            rows: list[dict[str, object]],
            max_tokens: int = 512,
        ) -> dict[str, object]:
            return {
                "model": model_id,
                "adapter_path": str(adapter_path) if adapter_path is not None else None,
                "load_ms": 1.0,
                "metrics": sample_metrics,
                "samples": [],
            }

        with (
            patch.object(eval_benchmark, "find_repo_root", return_value=fake_repo),
            patch.object(eval_benchmark, "load_meta_split", return_value=[]),
            patch.object(eval_benchmark, "evaluate_model_on_rows", side_effect=fake_eval_rows),
        ):
            repo_report = eval_benchmark.run_benchmark(
                split="test_ood",
                adapter_path=repo_adapter,
                out_dir=repo_artifacts,
            )
            assert repo_report["adapter_path"] == "artifacts/specialist-lora"
            assert repo_report["specialist"]["adapter_path"] == "artifacts/specialist-lora"
            assert repo_report["report_paths"] == {
                "json": "artifacts/eval-report.json",
                "markdown": "artifacts/eval-report.md",
            }
            written_json = json.loads(
                (repo_artifacts / "eval-report.json").read_text(encoding="utf-8")
            )
            assert written_json["adapter_path"] == "artifacts/specialist-lora"
            assert written_json["specialist"]["adapter_path"] == "artifacts/specialist-lora"
            written_md = (repo_artifacts / "eval-report.md").read_text(encoding="utf-8")
            assert "**Specialist Adapter:** `artifacts/specialist-lora`" in written_md

            ext_report = eval_benchmark.run_benchmark(
                split="test_ood",
                adapter_path=ext_adapter,
                out_dir=ext_out,
            )
            assert ext_report["adapter_path"] == str(ext_adapter.resolve())
            assert ext_report["specialist"]["adapter_path"] == str(ext_adapter.resolve())
            assert ext_report["report_paths"] == {
                "json": str((ext_out / "eval-report.json").resolve()),
                "markdown": str((ext_out / "eval-report.md").resolve()),
            }
