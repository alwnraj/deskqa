from __future__ import annotations

from dataclasses import dataclass
from typing import Any, Literal, Optional, Protocol, runtime_checkable

from cua_bench.types import (
    ClickAction,
    DoneAction,
    DoubleClickAction,
    KeyAction,
    MoveToAction,
    RightClickAction,
    ScrollAction,
    Snapshot,
    TypeAction,
    WaitAction,
    WindowSnapshot,
)
from playwright.async_api import Browser, BrowserContext, Page, Playwright, async_playwright


__all__ = [
    "BrowserDesktopSession",
    "PlaywrightDesktopSession",
]


@runtime_checkable
class BrowserDesktopSession(Protocol):
    """Protocol for headless browser/DOM sessions without native OS shell or app-registry APIs."""

    @property
    def page(self) -> Optional[Page]: ...

    @property
    def vnc_url(self) -> str: ...

    async def __aenter__(self) -> BrowserDesktopSession: ...

    async def __aexit__(self, exc_type: Any, exc_val: Any, exc_tb: Any) -> None: ...

    async def start(
        self,
        config: Any = None,
        headless: Optional[bool] = None,
    ) -> None: ...

    async def serve_static(self, url_path: str, local_path: str) -> None: ...

    async def launch_window(
        self,
        url: Optional[str] = None,
        *,
        html: Optional[str] = None,
        folder: Optional[str] = None,
        title: str = "Window",
        x: Optional[int] = None,
        y: Optional[int] = None,
        width: int = 1280,
        height: int = 800,
        icon: Optional[str] = None,
        use_inner_size: bool = False,
        title_bar_style: str = "default",
    ) -> str: ...

    async def get_element_rect(
        self,
        pid: int | str,
        selector: str,
        *,
        space: Literal["window", "screen"] = "window",
        timeout: float = 0.5,
    ) -> dict[str, Any] | None: ...

    async def execute_javascript(self, pid: int | str, javascript: str) -> Any: ...

    async def execute_action(self, action: Any) -> None: ...

    async def click_element(self, pid: int | str, selector: str) -> None: ...

    async def right_click_element(self, pid: int | str, selector: str) -> None: ...

    async def screenshot(self) -> bytes: ...

    async def get_snapshot(self) -> Snapshot: ...

    async def close_all_windows(self) -> None: ...

    async def close(self) -> None: ...

    async def extract_heal_target_box(
        self, pid: int | str | None = None
    ) -> tuple[float, float, float, float] | None: ...

    async def extract_bug_evidence_box(
        self, pid: int | str | None = None
    ) -> tuple[float, float, float, float] | None: ...


class PlaywrightDesktopSession:
    """Headless Playwright implementation of BrowserDesktopSession.

    Implements the browser-window and DOM inspection subset used by LocalEnvironment
    and synthetic QA tasks without native Docker/QEMU OS shell or app-registry methods.
    """

    def __init__(
        self,
        env: Any = None,
        *,
        browser: Optional[Browser] = None,
    ) -> None:
        self.env = env
        self._shared_browser = browser
        self._playwright: Optional[Playwright] = None
        self._browser: Optional[Browser] = browser
        self._context: Optional[BrowserContext] = None
        self._pages: dict[str, Page] = {}
        self._window_meta: dict[str, dict[str, Any]] = {}
        self._active_pid: Optional[str] = None
        self._counter = 0

    async def __aenter__(self) -> PlaywrightDesktopSession:
        await self.start()
        return self

    async def __aexit__(self, exc_type: Any, exc_val: Any, exc_tb: Any) -> None:
        await self.close()

    async def start(
        self,
        config: Any = None,
        headless: Optional[bool] = None,
    ) -> None:
        if self._browser is None:
            self._playwright = await async_playwright().start()
            use_headless = True if headless is None else headless
            self._browser = await self._playwright.chromium.launch(headless=use_headless)

    async def serve_static(self, url_path: str, local_path: str) -> None:
        return None

    async def launch_window(
        self,
        url: Optional[str] = None,
        *,
        html: Optional[str] = None,
        folder: Optional[str] = None,
        title: str = "Window",
        x: Optional[int] = None,
        y: Optional[int] = None,
        width: int = 1280,
        height: int = 800,
        icon: Optional[str] = None,
        use_inner_size: bool = False,
        title_bar_style: str = "default",
    ) -> str:
        if self._browser is None:
            await self.start()
        assert self._browser is not None

        if self._context is not None:
            await self._context.close()
            self._pages.clear()
            self._window_meta.clear()

        self._context = await self._browser.new_context(
            viewport={"width": width, "height": height},
            device_scale_factor=1,
        )
        page = await self._context.new_page()
        if html is not None:
            await page.set_content(html, wait_until="load")
        elif url is not None:
            await page.goto(url, wait_until="load")
        await page.evaluate("() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))")

        self._counter += 1
        pid = f"pw-{self._counter}"
        self._pages[pid] = page
        self._window_meta[pid] = {
            "pid": pid,
            "url": url,
            "title": title,
            "x": x or 0,
            "y": y or 0,
            "width": width,
            "height": height,
        }
        self._active_pid = pid
        return pid

    def _resolve_page(self, pid: int | str | None = None) -> Page:
        if pid is not None and str(pid) in self._pages:
            return self._pages[str(pid)]
        if self._active_pid and self._active_pid in self._pages:
            return self._pages[self._active_pid]
        raise RuntimeError("No active Playwright page in session.")

    @property
    def page(self) -> Optional[Page]:
        if self._active_pid and self._active_pid in self._pages:
            return self._pages[self._active_pid]
        return None

    @property
    def vnc_url(self) -> str:
        return ""

    async def get_element_rect(
        self,
        pid: int | str,
        selector: str,
        *,
        space: Literal["window", "screen"] = "window",
        timeout: float = 0.5,
    ) -> dict[str, Any] | None:
        page = self._resolve_page(pid)
        loc = page.locator(selector).first
        box = await loc.bounding_box(timeout=max(100, int(timeout * 1000)))
        if not box:
            return None
        return {
            "x": float(box["x"]),
            "y": float(box["y"]),
            "width": float(box["width"]),
            "height": float(box["height"]),
        }

    async def execute_javascript(self, pid: int | str, javascript: str) -> Any:
        page = self._resolve_page(pid)
        return await page.evaluate(javascript)

    async def execute_action(self, action: Any) -> None:
        page = self._resolve_page()
        if isinstance(action, ClickAction):
            await page.mouse.click(action.x, action.y)
        elif isinstance(action, DoubleClickAction):
            await page.mouse.dblclick(action.x, action.y)
        elif isinstance(action, RightClickAction):
            await page.mouse.click(action.x, action.y, button="right")
        elif isinstance(action, MoveToAction):
            await page.mouse.move(action.x, action.y)
        elif isinstance(action, TypeAction):
            await page.keyboard.type(action.text)
        elif isinstance(action, KeyAction):
            await page.keyboard.press(action.key)
        elif isinstance(action, ScrollAction):
            await page.mouse.wheel(action.delta_x, action.delta_y)
        elif isinstance(action, (WaitAction, DoneAction)):
            pass

    async def click_element(self, pid: int | str, selector: str) -> None:
        rect = await self.get_element_rect(pid, selector)
        if rect is None:
            raise RuntimeError(f"Element not found for selector: {selector}")
        cx = rect["x"] + rect["width"] / 2.0
        cy = rect["y"] + rect["height"] / 2.0
        await self.execute_action(ClickAction(x=int(round(cx)), y=int(round(cy))))

    async def right_click_element(self, pid: int | str, selector: str) -> None:
        rect = await self.get_element_rect(pid, selector)
        if rect is None:
            raise RuntimeError(f"Element not found for selector: {selector}")
        cx = rect["x"] + rect["width"] / 2.0
        cy = rect["y"] + rect["height"] / 2.0
        await self.execute_action(RightClickAction(x=int(round(cx)), y=int(round(cy))))

    async def screenshot(self) -> bytes:
        page = self._resolve_page()
        return await page.screenshot(type="png")

    async def get_snapshot(self) -> Snapshot:
        windows = [
            WindowSnapshot(
                window_type="webview",
                pid=meta["pid"],
                url=meta["url"],
                title=meta["title"],
                x=meta["x"],
                y=meta["y"],
                width=meta["width"],
                height=meta["height"],
                active=(meta["pid"] == self._active_pid),
            )
            for meta in self._window_meta.values()
        ]
        return Snapshot(windows=windows)

    async def close_all_windows(self) -> None:
        if self._context is not None:
            await self._context.close()
            self._context = None
        self._pages.clear()
        self._window_meta.clear()
        self._active_pid = None

    async def close(self) -> None:
        await self.close_all_windows()
        if self._shared_browser is None:
            if self._browser is not None:
                await self._browser.close()
                self._browser = None
            if self._playwright is not None:
                await self._playwright.stop()
                self._playwright = None

    async def _extract_normalized_rect(
        self, selector: str, pid: int | str | None = None
    ) -> tuple[float, float, float, float] | None:
        page = self._resolve_page(pid)
        viewport = page.viewport_size
        if not viewport:
            return None
        w = float(viewport["width"])
        h = float(viewport["height"])
        rect = await page.evaluate(
            """(sel) => {
              const el = document.querySelector(sel);
              if (!el) return null;
              const r = el.getBoundingClientRect();
              return { left: r.left, top: r.top, right: r.right, bottom: r.bottom };
            }""",
            selector,
        )
        if not rect:
            return None
        x1 = max(0.0, min(1.0, round(float(rect["left"]) / w, 4)))
        y1 = max(0.0, min(1.0, round(float(rect["top"]) / h, 4)))
        x2 = max(0.0, min(1.0, round(float(rect["right"]) / w, 4)))
        y2 = max(0.0, min(1.0, round(float(rect["bottom"]) / h, 4)))
        if x1 >= x2 or y1 >= y2:
            return None
        return (x1, y1, x2, y2)

    async def extract_heal_target_box(
        self, pid: int | str | None = None
    ) -> tuple[float, float, float, float] | None:
        return await self._extract_normalized_rect('[data-heal-target="true"]', pid)

    async def extract_bug_evidence_box(
        self, pid: int | str | None = None
    ) -> tuple[float, float, float, float] | None:
        return await self._extract_normalized_rect('[data-bug-target="true"]', pid)
