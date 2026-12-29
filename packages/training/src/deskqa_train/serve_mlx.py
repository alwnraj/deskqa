from __future__ import annotations

import argparse
import json
import os
import signal
import subprocess
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path
from typing import Any

from deskqa_train.generate_dataset import find_repo_root

DEFAULT_SERVE_HOST = "127.0.0.1"
DEFAULT_SERVE_PORT = 8088
DEFAULT_SERVE_MODEL = "mlx-community/Qwen3.5-2B-4bit"


def default_adapter_path() -> Path:
    return (find_repo_root() / "artifacts" / "specialist-lora").resolve()


def validate_adapter_path(adapter_path: Path) -> Path:
    resolved = adapter_path.expanduser().resolve()
    remediation = (
        "uv --directory packages/training run --python 3.13 "
        "python -m deskqa_train.train_sft_mlx --smoke"
    )
    if not resolved.exists():
        raise FileNotFoundError(
            f"Adapter path does not exist: {resolved}. "
            f"Train the specialist adapter first with:\n  {remediation}"
        )
    if resolved.is_dir():
        weights = resolved / "adapters.safetensors"
        if not weights.exists():
            raise FileNotFoundError(
                f"Adapter weights file missing: {weights}. "
                f"Train the specialist adapter first with:\n  {remediation}"
            )
    return resolved


def build_serve_command(
    *,
    host: str,
    port: int,
    model: str,
    adapter_path: Path,
    python_executable: str | None = None,
) -> list[str]:
    return [
        python_executable or sys.executable,
        "-m",
        "mlx_vlm.server",
        "--host",
        host,
        "--port",
        str(port),
        "--model",
        model,
        "--adapter-path",
        str(adapter_path),
    ]


def _http_get_json(url: str, timeout: float = 2.0) -> tuple[int, dict[str, Any] | None]:
    req = urllib.request.Request(url, method="GET")
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        status = getattr(resp, "status", 200)
        raw = resp.read().decode("utf-8", errors="replace")
        try:
            data = json.loads(raw) if raw.strip() else None
        except json.JSONDecodeError:
            data = None
        return status, data if isinstance(data, dict) else None


def check_server_ready(base_url: str, timeout: float = 2.0) -> tuple[bool, dict[str, Any] | None]:
    normalized = base_url.rstrip("/")
    try:
        status, health = _http_get_json(f"{normalized}/health", timeout=timeout)
        if status == 200 and health is not None:
            failures = health.get("preload_failures")
            if failures:
                raise RuntimeError(f"mlx_vlm.server preload failed: {failures}")
            if health.get("model_ready") is True or (
                health.get("status") == "healthy"
                and health.get("preload_in_progress") is False
                and health.get("loaded_model")
            ):
                return True, health
            return False, health
    except urllib.error.HTTPError as exc:
        if exc.code != 404:
            return False, None
    except urllib.error.URLError:
        return False, None

    try:
        status, models = _http_get_json(f"{normalized}/v1/models", timeout=timeout)
        if status == 200 and models is not None:
            entries = models.get("data") or []
            if any(isinstance(m, dict) and m.get("loaded") is True for m in entries):
                return True, models
            if entries:
                return True, models
    except (urllib.error.URLError, urllib.error.HTTPError):
        return False, None

    return False, None


def terminate_process_group(
    proc: subprocess.Popen[Any], grace_seconds: float = 5.0
) -> None:
    if proc.poll() is not None:
        return

    try:
        pgid = os.getpgid(proc.pid)
    except OSError:
        pgid = None

    try:
        if pgid is not None:
            os.killpg(pgid, signal.SIGTERM)
        else:
            proc.terminate()
    except OSError:
        return

    deadline = time.monotonic() + grace_seconds
    while time.monotonic() < deadline:
        if proc.poll() is not None:
            return
        time.sleep(0.1)

    try:
        if pgid is not None:
            os.killpg(pgid, signal.SIGKILL)
        else:
            proc.kill()
    except OSError:
        pass
    try:
        proc.wait(timeout=2.0)
    except subprocess.TimeoutExpired:
        pass


def serve(
    *,
    host: str = DEFAULT_SERVE_HOST,
    port: int = DEFAULT_SERVE_PORT,
    model: str = DEFAULT_SERVE_MODEL,
    adapter_path: Path | None = None,
    startup_timeout: float = 120.0,
) -> int:
    resolved_adapter = validate_adapter_path(adapter_path or default_adapter_path())
    cmd = build_serve_command(
        host=host,
        port=port,
        model=model,
        adapter_path=resolved_adapter,
    )
    base_url = f"http://{host}:{port}"

    print(
        f"[deskqa serve-specialist] Starting mlx_vlm.server on {base_url}/v1 "
        f"(model={model}, adapter={resolved_adapter})",
        file=sys.stderr,
        flush=True,
    )

    proc = subprocess.Popen(
        cmd,
        stdout=sys.stderr,
        stderr=sys.stderr,
        start_new_session=True,
    )

    stop_requested = False

    def _handle_signal(signum: int, _frame: Any) -> None:
        nonlocal stop_requested
        stop_requested = True
        print(
            f"[deskqa serve-specialist] Received signal {signum}; shutting down server...",
            file=sys.stderr,
            flush=True,
        )
        terminate_process_group(proc)

    prev_sigint = signal.getsignal(signal.SIGINT)
    prev_sigterm = signal.getsignal(signal.SIGTERM)
    signal.signal(signal.SIGINT, _handle_signal)
    signal.signal(signal.SIGTERM, _handle_signal)

    try:
        deadline = time.monotonic() + startup_timeout
        ready_info: dict[str, Any] | None = None
        while not stop_requested:
            rc = proc.poll()
            if rc is not None:
                print(
                    f"[deskqa serve-specialist] mlx_vlm.server exited prematurely with code {rc}.",
                    file=sys.stderr,
                    flush=True,
                )
                return rc if rc != 0 else 1

            is_ready, info = check_server_ready(base_url, timeout=2.0)
            if is_ready:
                ready_info = info
                break

            if time.monotonic() >= deadline:
                print(
                    f"[deskqa serve-specialist] Timed out after {startup_timeout:.0f}s waiting for {base_url}/health.",
                    file=sys.stderr,
                    flush=True,
                )
                terminate_process_group(proc)
                return 1
            time.sleep(0.5)

        if not stop_requested:
            loaded_adapter = (
                ready_info.get("loaded_adapter")
                if isinstance(ready_info, dict)
                else str(resolved_adapter)
            )
            print(
                f"[deskqa serve-specialist] Ready at {base_url}/v1 "
                f"(model={model}, adapter={loaded_adapter or resolved_adapter})",
                file=sys.stderr,
                flush=True,
            )

        while not stop_requested:
            rc = proc.poll()
            if rc is not None:
                return rc
            time.sleep(0.25)

        return 0
    finally:
        signal.signal(signal.SIGINT, prev_sigint)
        signal.signal(signal.SIGTERM, prev_sigterm)
        terminate_process_group(proc)


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Serve local MLX VLM specialist with OpenAI-compatible HTTP API."
    )
    parser.add_argument("--host", default=DEFAULT_SERVE_HOST)
    parser.add_argument("--port", type=int, default=DEFAULT_SERVE_PORT)
    parser.add_argument("--model", default=DEFAULT_SERVE_MODEL)
    parser.add_argument("--adapter-path", type=Path, default=default_adapter_path())
    parser.add_argument("--startup-timeout", type=float, default=120.0)
    return parser.parse_args(argv)


def main(argv: list[str] | None = None) -> int:
    args = parse_args(argv)
    try:
        return serve(
            host=args.host,
            port=args.port,
            model=args.model,
            adapter_path=args.adapter_path,
            startup_timeout=args.startup_timeout,
        )
    except FileNotFoundError as exc:
        print(f"[deskqa serve-specialist] Error: {exc}", file=sys.stderr, flush=True)
        return 1
    except Exception as exc:
        print(f"[deskqa serve-specialist] Error: {exc}", file=sys.stderr, flush=True)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
