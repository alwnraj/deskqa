from __future__ import annotations

from typing import Any, Callable, Optional

import cua_bench as cb
from playwright.async_api import Browser

from deskqa_train.playwright_session import (
    BrowserDesktopSession,
    PlaywrightDesktopSession,
)


class LocalEnvironment(cb.Environment):
    """cb.Environment subclass wired to headless PlaywrightDesktopSession without Docker/QEMU."""

    def __init__(
        self,
        env_name: Optional[str] = None,
        *,
        split: str = "train",
        tasks_config_fn: Optional[Callable[..., Any]] = None,
        setup_task_fn: Optional[Callable[..., Any]] = None,
        solve_task_fn: Optional[Callable[..., Any]] = None,
        evaluate_task_fn: Optional[Callable[..., Any]] = None,
        shared_browser: Optional[Browser] = None,
    ) -> None:
        super().__init__(
            env_name=env_name,
            split=split,
            tasks_config_fn=tasks_config_fn,
            setup_task_fn=setup_task_fn,
            solve_task_fn=solve_task_fn,
            evaluate_task_fn=evaluate_task_fn,
        )
        self._shared_browser = shared_browser

    async def reset(
        self, task_id: Optional[int] = None, run_id: Optional[str] = None
    ) -> tuple[bytes, Any]:
        # Allow reusing a single LocalEnvironment across sequential task_ids.
        self.current_task = None
        return await super().reset(task_id=task_id, run_id=run_id)

    async def create_sandbox(
        self,
        provider: str,
        provider_config: dict[str, Any] | None = None,
        setup_config: dict[str, Any] | None = None,
    ) -> None:
        self.session_name = provider
        self.session_config = dict(provider_config or {})
        self.setup_config = dict(setup_config or {})

        session: BrowserDesktopSession = PlaywrightDesktopSession(
            self, browser=self._shared_browser
        )
        await session.start(headless=self.headless)
        self.session = session
        self.page = session.page

    async def _release_sandbox(self) -> None:
        return None
