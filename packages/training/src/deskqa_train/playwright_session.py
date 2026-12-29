from __future__ import annotations

import json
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
    "PrunedDomElement",
]


@dataclass(frozen=True)
class PrunedDomElement:
    ax_index: int
    role: str
    label: str | None
    automation_id: str | None
    value: str | None
    enabled: bool
    ancestor_roles: list[str]
    frame: dict[str, int]
    selector: str
    is_heal_target: bool


_AX_WALKER_JS = r"""
() => {
  const results = [];
  const root = document.body;
  if (!root) return results;

  function mapRole(el) {
    const tag = el.tagName.toLowerCase();
    const ariaRole = (el.getAttribute('role') || '').toLowerCase();
    if (ariaRole === 'list') return 'AXList';
    if (ariaRole === 'tablist') return 'AXTabGroup';
    if (ariaRole === 'tab') return 'AXTab';
    if (ariaRole === 'dialog' || ariaRole === 'alertdialog') return 'AXSheet';
    if (ariaRole === 'status') return 'AXGroup';
    if (tag === 'button') return 'AXButton';
    if (tag === 'textarea') return 'AXTextArea';
    if (tag === 'input') {
      const t = (el.getAttribute('type') || 'text').toLowerCase();
      if (t === 'checkbox') return 'AXCheckBox';
      if (t === 'radio') return 'AXRadioButton';
      return 'AXTextField';
    }
    if (tag === 'a') return 'AXLink';
    if (tag === 'h1' || tag === 'h2' || tag === 'h3') return 'AXHeading';
    if (tag === 'ul' || tag === 'ol') return 'AXList';
    if (tag === 'div' || tag === 'span' || tag === 'p' || tag === 'label') {
      if (el.classList.contains('brand') || el.classList.contains('section-label') || el.classList.contains('status-pill')) {
        return 'AXStaticText';
      }
      return null;
    }
    return null;
  }

  function getAncestors(el) {
    const roles = ['AXWindow', 'AXWebArea'];
    const chain = [];
    let cur = el.parentElement;
    while (cur && cur !== document.body) {
      const aria = (cur.getAttribute('role') || '').toLowerCase();
      const tag = cur.tagName.toLowerCase();
      if (aria === 'list' || tag === 'ul' || tag === 'ol') chain.push('AXList');
      else if (aria === 'tablist') chain.push('AXTabGroup');
      else if (aria === 'dialog' || aria === 'alertdialog') chain.push('AXSheet');
      else if (tag === 'h1' || tag === 'h2' || tag === 'h3') chain.push('AXHeading');
      cur = cur.parentElement;
    }
    chain.reverse();
    return roles.concat(chain);
  }

  function buildSelector(el, idx) {
    if (el.getAttribute('data-heal-target') === 'true') {
      return '[data-heal-target="true"]';
    }
    if (el.id) {
      return '#' + CSS.escape(el.id);
    }
    el.setAttribute('data-deskqa-idx', String(idx));
    return `[data-deskqa-idx="${idx}"]`;
  }

  const all = root.querySelectorAll('*');
  for (const el of all) {
    const style = window.getComputedStyle(el);
    if (style.visibility === 'hidden' || style.display === 'none' || style.opacity === '0') {
      continue;
    }
    const role = mapRole(el);
    if (!role) continue;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) continue;

    const ariaLabel = el.getAttribute('aria-label');
    const text = (el.innerText || el.textContent || '').trim();
    const label = (ariaLabel && ariaLabel.trim()) || (role !== 'AXList' && role !== 'AXTabGroup' ? text : null) || null;
    const automationId = el.id || null;
    let value = null;
    if (role === 'AXStaticText' && label) value = label;
    else if (role === 'AXTextArea' || role === 'AXTextField') value = el.value || null;
    else if (role === 'AXCheckBox') value = el.checked ? '1' : '0';

    const enabled = !el.disabled && el.getAttribute('aria-disabled') !== 'true';
    const axIndex = results.length;
    results.push({
      ax_index: axIndex,
      role,
      label,
      automation_id: automationId,
      value,
      enabled,
      ancestor_roles: getAncestors(el),
      frame: {
        x: Math.round(rect.left),
        y: Math.round(rect.top),
        w: Math.round(rect.width),
        h: Math.round(rect.height),
      },
      selector: buildSelector(el, axIndex),
      is_heal_target: el.getAttribute('data-heal-target') === 'true',
    });
  }
  return results;
}
"""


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

    async def extract_pruned_ax_tree(
        self, pid: int | str | None = None
    ) -> tuple[str, list[PrunedDomElement], int | None]: ...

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

    async def extract_pruned_ax_tree(
        self, pid: int | str | None = None
    ) -> tuple[str, list[PrunedDomElement], int | None]:
        page = self._resolve_page(pid)
        raw_list = await page.evaluate(_AX_WALKER_JS)
        elements: list[PrunedDomElement] = []
        lines: list[str] = []
        target_ax_index: int | None = None

        for item in raw_list:
            el = PrunedDomElement(
                ax_index=int(item["ax_index"]),
                role=str(item["role"]),
                label=item["label"],
                automation_id=item["automation_id"],
                value=item["value"],
                enabled=bool(item["enabled"]),
                ancestor_roles=list(item["ancestor_roles"]),
                frame=dict(item["frame"]),
                selector=str(item["selector"]),
                is_heal_target=bool(item["is_heal_target"]),
            )
            elements.append(el)
            if el.is_heal_target and target_ax_index is None:
                target_ax_index = el.ax_index

            parts = [f"[{el.ax_index}]", el.role]
            if el.label:
                parts.append(json.dumps(el.label))
            if el.automation_id:
                parts.append(f"id={el.automation_id}")
            if el.value:
                parts.append(f"val={json.dumps(el.value)}")
            if not el.enabled:
                parts.append("disabled")
            if el.ancestor_roles:
                parts.append(f"in={'>'.join(el.ancestor_roles[-2:])}")
            f = el.frame
            parts.append(f"frame=({f['x']},{f['y']},{f['w']},{f['h']})")
            lines.append(" ".join(parts))

        return "\n".join(lines), elements, target_ax_index

    async def extract_bug_evidence_box(
        self, pid: int | str | None = None
    ) -> tuple[float, float, float, float] | None:
        page = self._resolve_page(pid)
        viewport = page.viewport_size
        if not viewport:
            return None
        w = float(viewport["width"])
        h = float(viewport["height"])
        rect = await page.evaluate(
            """() => {
              const el = document.querySelector('[data-bug-target="true"]');
              if (!el) return null;
              const r = el.getBoundingClientRect();
              return { left: r.left, top: r.top, right: r.right, bottom: r.bottom };
            }"""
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
