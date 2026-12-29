from __future__ import annotations

import ast
import asyncio
import inspect
from pathlib import Path
from typing import get_type_hints
from unittest.mock import AsyncMock, MagicMock

from deskqa_train import playwright_session as ps_mod
from deskqa_train.playwright_session import BrowserDesktopSession, PlaywrightDesktopSession
from deskqa_train.tasks.common import LocalEnvironment
from deskqa_train.tasks.self_heal_task import (
    evaluate_self_heal,
    setup_self_heal,
    solve_self_heal,
)
from deskqa_train.tasks.visual_bug_task import (
    evaluate_visual_bug,
    setup_visual_bug,
    solve_visual_bug,
)


def test_playwright_session_implements_browser_desktop_session() -> None:
    session = PlaywrightDesktopSession()
    assert isinstance(session, BrowserDesktopSession)

    expected_members = (
        "page",
        "vnc_url",
        "__aenter__",
        "__aexit__",
        "start",
        "serve_static",
        "launch_window",
        "get_element_rect",
        "execute_javascript",
        "execute_action",
        "click_element",
        "right_click_element",
        "screenshot",
        "get_snapshot",
        "close_all_windows",
        "close",
        "extract_heal_target_box",
        "extract_bug_evidence_box",
    )
    for member in expected_members:
        assert hasattr(session, member), f"Missing BrowserDesktopSession member: {member}"


def test_no_dead_native_os_stubs_or_not_implemented_errors() -> None:
    session = PlaywrightDesktopSession()
    removed_methods = ("apps", "run_command", "install_app", "launch_app")
    for name in removed_methods:
        assert not hasattr(PlaywrightDesktopSession, name)
        assert not hasattr(session, name)

    source_path = Path(inspect.getfile(PlaywrightDesktopSession))
    tree = ast.parse(source_path.read_text(encoding="utf-8"))
    pw_cls = next(
        node
        for node in tree.body
        if isinstance(node, ast.ClassDef) and node.name == "PlaywrightDesktopSession"
    )
    not_impl_nodes = [
        node
        for node in ast.walk(pw_cls)
        if isinstance(node, ast.Name) and node.id == "NotImplementedError"
    ]
    assert not_impl_nodes == []


def test_non_browser_lifecycle_and_snapshot_smoke() -> None:
    async def _run() -> None:
        session = PlaywrightDesktopSession()
        assert session.page is None
        assert session.vnc_url == ""
        assert await session.serve_static("/static", "/tmp") is None

        snap = await session.get_snapshot()
        assert snap.windows == []

        await session.close_all_windows()
        await session.close()

        shared_browser = MagicMock()
        shared_browser.close = AsyncMock()
        async with PlaywrightDesktopSession(browser=shared_browser) as ctx_session:
            assert isinstance(ctx_session, BrowserDesktopSession)
            assert ctx_session.vnc_url == ""
        shared_browser.close.assert_not_awaited()

    asyncio.run(_run())


def test_local_environment_and_task_annotations_compatibility() -> None:
    for fn in (
        setup_self_heal,
        solve_self_heal,
        evaluate_self_heal,
        setup_visual_bug,
        solve_visual_bug,
        evaluate_visual_bug,
    ):
        hints = get_type_hints(fn)
        assert hints["session"] is BrowserDesktopSession

    assert "BrowserDesktopSession" in ps_mod.__all__

    async def _run() -> None:
        shared_browser = MagicMock()
        shared_browser.close = AsyncMock()
        env = LocalEnvironment(shared_browser=shared_browser)
        await env.create_sandbox("playwright_local")
        assert isinstance(env.session, BrowserDesktopSession)
        assert isinstance(env.session, PlaywrightDesktopSession)
        assert env.page is None
        await env.close()
        assert env.session is None
        assert env.page is None
        shared_browser.close.assert_not_awaited()

    asyncio.run(_run())
