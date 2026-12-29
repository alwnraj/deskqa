import {
  ActionEffect,
  ActionTarget,
  ClickInput,
  ClickPosition,
  CuaDriver,
  GetWindowStateInput,
  HotkeyInput,
  InputDeliveryMode,
  ListWindowsInput,
  PressKeyInput,
  ScrollBy,
  ScrollDirection,
  ScrollInput,
  TypeTextInput,
  type ActionResult,
  type CuaDriverLike,
  type ToolResult,
  type WindowInfo,
  type WindowStateOutput,
} from "@trycua/cua-driver";
import sharp from "sharp";
import { matchFingerprint } from "../cache/fingerprint.js";
import type { StepExpect } from "../schema/qa-spec.js";
import {
  pruneAxElements,
  type PrunedAxElement,
} from "./ax-pruner.js";

export interface PermissionStatus {
  accessibility: boolean;
  screen_recording: boolean;
  raw?: unknown;
}

export interface DriverSnapshot {
  pid: number;
  window_id: bigint;
  snapshot_id: string | null;
  app_name: string | null;
  window_title: string | null;
  elements: PrunedAxElement[];
  ax_hash: string;
  tree_text: string;
  tree_markdown: string | null;
  screenshot_buffer: Buffer | null;
  screenshot_width: number | null;
  screenshot_height: number | null;
  raw_state: WindowStateOutput;
}

export interface WaitStableOptions {
  pid: number;
  windowId: bigint;
  expect?: StepExpect;
  timeoutMs?: number;
  pollIntervalMs?: number;
  requireNonEmptyElements?: boolean;
}

export interface ElementActionOptions {
  deliveryMode?: InputDeliveryMode;
  previousElement?: PrunedAxElement;
  resolveElementAfterRefresh?: (
    elements: PrunedAxElement[]
  ) => PrunedAxElement | null;
}

export interface TypeTextOptions {
  targetElement?: PrunedAxElement;
  deliveryMode?: InputDeliveryMode;
  resolveElementAfterRefresh?: (
    elements: PrunedAxElement[]
  ) => PrunedAxElement | null;
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isStaleCode(code: unknown): boolean {
  return code === "stale_element_token" || code === "stale_revision";
}

export function isStaleTokenError(errOrResult: unknown): boolean {
  if (!errOrResult || typeof errOrResult !== "object") {
    return false;
  }
  const obj = errOrResult as Record<string, unknown>;

  // ActionResult check
  if (obj["effect"] === ActionEffect.Refused && obj["error"] && typeof obj["error"] === "object") {
    const errObj = obj["error"] as Record<string, unknown>;
    if (isStaleCode(errObj["code"])) {
      return true;
    }
  }

  // ToolResult check
  if (obj["isError"] === true && isStaleCode(obj["errorCode"])) {
    return true;
  }
  if (obj["action"] && isStaleTokenError(obj["action"])) {
    return true;
  }

  // DriverError / Error check
  if (isStaleCode(obj["errorCode"]) || isStaleCode(obj["code"])) {
    return true;
  }
  if (obj["inner"] && typeof obj["inner"] === "object") {
    const inner = obj["inner"] as Record<string, unknown>;
    if (isStaleCode(inner["code"])) {
      return true;
    }
    if (
      typeof inner["reason"] === "string" &&
      /stale_element_token|stale_revision/i.test(inner["reason"])
    ) {
      return true;
    }
  }
  if (
    typeof obj["message"] === "string" &&
    /stale_element_token|stale_revision/i.test(obj["message"])
  ) {
    return true;
  }
  return false;
}

function isBackgroundUnavailable(result: ToolResult): boolean {
  if (result.errorCode === "background_unavailable") {
    return true;
  }
  if (
    result.action?.effect === ActionEffect.Refused &&
    result.action.error?.code === "background_unavailable"
  ) {
    return true;
  }
  return false;
}

function defaultResolveElement(
  elements: PrunedAxElement[],
  previous?: PrunedAxElement
): PrunedAxElement | null {
  if (!previous) {
    return null;
  }
  if (previous.automation_id) {
    const byId = elements.find((el) => el.automation_id === previous.automation_id);
    if (byId) {
      return byId;
    }
  }
  if (previous.label) {
    const byRoleLabel = elements.find(
      (el) => el.role === previous.role && el.label === previous.label
    );
    if (byRoleLabel) {
      return byRoleLabel;
    }
  }
  return (
    elements.find(
      (el) =>
        el.role === previous.role && el.sibling_index === previous.sibling_index
    ) ?? null
  );
}

export class DriverAdapter {
  private readonly driver: CuaDriverLike;
  private isShutdown = false;

  constructor(injectedDriver?: CuaDriverLike) {
    this.driver =
      injectedDriver ??
      CuaDriver.create({
        embedded: true,
        claudeCodeCompatibility: false,
      });
  }

  async shutdown(): Promise<void> {
    if (this.isShutdown) {
      return;
    }
    this.isShutdown = true;
    try {
      await this.driver.shutdown();
    } finally {
      const destroyable = this.driver as CuaDriverLike & {
        uniffiDestroy?: () => void;
      };
      destroyable.uniffiDestroy?.();
    }
  }

  async checkPermissions(): Promise<PermissionStatus> {
    const res = await this.driver.callTool(
      "check_permissions",
      JSON.stringify({ prompt: false })
    );
    const payloadText = res.structuredJson ?? res.rawJson ?? "{}";
    let parsed: Record<string, unknown> = {};
    try {
      parsed = JSON.parse(payloadText) as Record<string, unknown>;
    } catch {
      parsed = {};
    }

    const accessibility = Boolean(parsed["accessibility"]);
    const screenRecording = Boolean(parsed["screen_recording"]);

    if (!accessibility || !screenRecording) {
      const missing: string[] = [];
      const cmds: string[] = [];
      if (!accessibility) {
        missing.push("Accessibility");
        cmds.push(
          'open "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility"'
        );
      }
      if (!screenRecording) {
        missing.push("Screen Recording");
        cmds.push(
          'open "x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture"'
        );
      }
      throw new Error(
        `macOS ${missing.join(" and ")} permission(s) missing for the host process. ` +
          `Grant permission in System Settings -> Privacy & Security -> ${missing.join(" & ")}:\n` +
          cmds.join("\n")
      );
    }

    return {
      accessibility,
      screen_recording: screenRecording,
      raw: parsed,
    };
  }

  async discoverWindow(pid: number, timeoutMs = 10000): Promise<WindowInfo> {
    const deadline = Date.now() + timeoutMs;

    while (Date.now() <= deadline) {
      const out = await this.driver.listWindows(ListWindowsInput.new({ pid }));
      const candidates = out.windows.filter(
        (w) =>
          w.kind !== "window_sharing_indicator" &&
          w.bounds.width > 0 &&
          w.bounds.height > 0
      );

      if (candidates.length > 0) {
        candidates.sort((a, b) => {
          const scoreA =
            (a.minimized ? -1000 : 0) +
            (a.isOnScreen ? 500 : 0) +
            (a.layer === 0 ? 100 : 0);
          const scoreB =
            (b.minimized ? -1000 : 0) +
            (b.isOnScreen ? 500 : 0) +
            (b.layer === 0 ? 100 : 0);
          if (scoreB !== scoreA) {
            return scoreB - scoreA;
          }
          const areaA = a.bounds.width * a.bounds.height;
          const areaB = b.bounds.width * b.bounds.height;
          return areaB - areaA;
        });
        return candidates[0]!;
      }

      await delay(150);
    }

    throw new Error(
      `Timed out after ${timeoutMs}ms waiting for an application window for PID ${pid}.`
    );
  }

  async listScopedWindows(pid: number): Promise<WindowInfo[]> {
    const own = await this.driver.listWindows(ListWindowsInput.new({ pid }));
    const onScreen = await this.driver.listWindows(
      ListWindowsInput.new({ onScreenOnly: true })
    );

    const seen = new Set<string>();
    const combined: WindowInfo[] = [];

    for (const w of own.windows) {
      if (w.kind === "window_sharing_indicator") {
        continue;
      }
      const key = w.windowId.toString();
      if (!seen.has(key)) {
        seen.add(key);
        combined.push(w);
      }
    }

    // Include modal sheets (layer === 8, e.g. NSSavePanel/NSOpenPanel) if visible
    for (const w of onScreen.windows) {
      if (w.kind === "window_sharing_indicator") {
        continue;
      }
      if (w.layer === 8) {
        const key = w.windowId.toString();
        if (!seen.has(key)) {
          seen.add(key);
          combined.push(w);
        }
      }
    }

    return combined;
  }

  async getSnapshot(
    pid: number,
    windowId: bigint,
    includeScreenshot = false
  ): Promise<DriverSnapshot> {
    const state = await this.driver.getWindowState(
      GetWindowStateInput.new({
        pid,
        windowId,
        treeFormat: "elements",
        includeAccessibilityTree: true,
        includeScreenshot,
        timeoutMs: 2000,
      })
    );

    const pruned = pruneAxElements(state.elements ?? []);

    let screenshotBuffer: Buffer | null = null;
    let screenshotWidth: number | null = state.screenshotWidth ?? null;
    let screenshotHeight: number | null = state.screenshotHeight ?? null;

    if (includeScreenshot && state.images.length > 0 && state.images[0]?.dataBase64) {
      screenshotBuffer = Buffer.from(state.images[0].dataBase64, "base64");
      if (screenshotWidth === null || screenshotHeight === null) {
        try {
          const meta = await sharp(screenshotBuffer).metadata();
          screenshotWidth = meta.width ?? null;
          screenshotHeight = meta.height ?? null;
        } catch {
          // keep null if metadata decode fails
        }
      }
    }

    return {
      pid: state.pid,
      window_id: state.windowId,
      snapshot_id: state.snapshotId ?? null,
      app_name: state.appName ?? null,
      window_title: state.windowTitle ?? null,
      elements: pruned.elements,
      ax_hash: pruned.ax_hash,
      tree_text: pruned.tree_text,
      tree_markdown: state.treeMarkdown ?? null,
      screenshot_buffer: screenshotBuffer,
      screenshot_width: screenshotWidth,
      screenshot_height: screenshotHeight,
      raw_state: state,
    };
  }

  private async resolveFreshToken(
    pid: number,
    windowId: bigint,
    options?: ElementActionOptions
  ): Promise<string | null> {
    const fresh = await this.getSnapshot(pid, windowId, false);
    const resolved = options?.resolveElementAfterRefresh
      ? options.resolveElementAfterRefresh(fresh.elements)
      : defaultResolveElement(fresh.elements, options?.previousElement);
    return resolved?.element_token ?? null;
  }

  async clickElement(
    pid: number,
    windowId: bigint,
    elementToken: string,
    options?: ElementActionOptions
  ): Promise<ActionResult> {
    const deliveryMode = options?.deliveryMode ?? InputDeliveryMode.Background;

    const invoke = async (token: string): Promise<ActionResult> =>
      this.driver.click(
        ClickInput.new({
          target: ActionTarget.Window.new({ pid, windowId }),
          position: ClickPosition.Element.new({ elementToken: token }),
          deliveryMode,
        })
      );

    try {
      const result = await invoke(elementToken);
      if (isStaleTokenError(result)) {
        const refreshedToken = await this.resolveFreshToken(pid, windowId, options);
        if (refreshedToken) {
          return await invoke(refreshedToken);
        }
      }
      return result;
    } catch (err) {
      if (isStaleTokenError(err)) {
        const refreshedToken = await this.resolveFreshToken(pid, windowId, options);
        if (refreshedToken) {
          return await invoke(refreshedToken);
        }
      }
      throw err;
    }
  }

  private async callPointerElementTool(
    toolName: "double_click" | "right_click",
    pid: number,
    windowId: bigint,
    elementToken: string,
    options?: ElementActionOptions
  ): Promise<ToolResult> {
    const deliveryModeStr =
      options?.deliveryMode === InputDeliveryMode.Foreground
        ? "foreground"
        : "background";

    const invoke = async (token: string): Promise<ToolResult> =>
      this.driver.callTool(
        toolName,
        JSON.stringify({
          pid,
          window_id: Number(windowId),
          element_token: token,
          delivery_mode: deliveryModeStr,
        })
      );

    try {
      const res = await invoke(elementToken);
      if (isStaleTokenError(res)) {
        const refreshedToken = await this.resolveFreshToken(pid, windowId, options);
        if (refreshedToken) {
          return await invoke(refreshedToken);
        }
      }
      return res;
    } catch (err) {
      if (isStaleTokenError(err)) {
        const refreshedToken = await this.resolveFreshToken(pid, windowId, options);
        if (refreshedToken) {
          return await invoke(refreshedToken);
        }
      }
      throw err;
    }
  }

  async doubleClickElement(
    pid: number,
    windowId: bigint,
    elementToken: string,
    options?: ElementActionOptions
  ): Promise<ToolResult> {
    return this.callPointerElementTool(
      "double_click",
      pid,
      windowId,
      elementToken,
      options
    );
  }

  async rightClickElement(
    pid: number,
    windowId: bigint,
    elementToken: string,
    options?: ElementActionOptions
  ): Promise<ToolResult> {
    return this.callPointerElementTool(
      "right_click",
      pid,
      windowId,
      elementToken,
      options
    );
  }

  async clickNormalizedPixel(
    pid: number,
    windowId: bigint,
    normX: number,
    normY: number,
    deliveryMode: InputDeliveryMode = InputDeliveryMode.Background
  ): Promise<ActionResult> {
    const snap = await this.getSnapshot(pid, windowId, true);
    let width = snap.screenshot_width;
    let height = snap.screenshot_height;

    if ((width === null || height === null) && snap.screenshot_buffer) {
      const meta = await sharp(snap.screenshot_buffer).metadata();
      width = meta.width ?? null;
      height = meta.height ?? null;
    }
    if (width === null || height === null) {
      width = snap.raw_state.windowBounds?.width ?? 0;
      height = snap.raw_state.windowBounds?.height ?? 0;
    }
    if (width <= 0 || height <= 0) {
      throw new Error(
        `Cannot compute pixel coordinates: missing screenshot dimensions for window ${windowId.toString()}.`
      );
    }

    const x = Math.round(normX * width);
    const y = Math.round(normY * height);

    const position = snap.snapshot_id
      ? ClickPosition.CapturedCoordinates.new({
          x,
          y,
          captureId: snap.snapshot_id,
        })
      : ClickPosition.Coordinates.new({ x, y });

    return this.driver.click(
      ClickInput.new({
        target: ActionTarget.Window.new({ pid, windowId }),
        position,
        deliveryMode,
      })
    );
  }

  async typeText(
    pid: number,
    windowId: bigint,
    text: string,
    options?: TypeTextOptions
  ): Promise<ToolResult> {
    const targetEl = options?.targetElement;
    if (targetEl?.element_token) {
      await this.clickElement(pid, windowId, targetEl.element_token, {
        deliveryMode: options?.deliveryMode ?? InputDeliveryMode.Background,
        previousElement: targetEl,
        resolveElementAfterRefresh: options?.resolveElementAfterRefresh,
      });
    }

    const result = await this.driver.typeText(
      TypeTextInput.new({
        text,
        target: ActionTarget.Window.new({ pid, windowId }),
      })
    );

    const unconfirmed =
      isBackgroundUnavailable(result) ||
      result.action?.effect === ActionEffect.Unverifiable ||
      result.action?.effect === ActionEffect.SuspectedNoop;

    if (!unconfirmed || !targetEl) {
      return result;
    }

    // Verify whether value already took effect before escalating to Foreground
    const afterSnap = await this.getSnapshot(pid, windowId, false);
    const updatedEl = defaultResolveElement(afterSnap.elements, targetEl);
    if (updatedEl?.value && updatedEl.value.includes(text)) {
      return result;
    }

    // Escalate focus to Foreground and retry typing
    if (updatedEl?.element_token) {
      await this.clickElement(pid, windowId, updatedEl.element_token, {
        deliveryMode: InputDeliveryMode.Foreground,
        previousElement: updatedEl,
      });
    } else if (targetEl.frame && afterSnap.raw_state.windowBounds) {
      const bounds = afterSnap.raw_state.windowBounds;
      if (bounds.width > 0 && bounds.height > 0) {
        const normX = Math.min(
          1,
          Math.max(
            0,
            (targetEl.frame.x - bounds.x + targetEl.frame.w / 2) / bounds.width
          )
        );
        const normY = Math.min(
          1,
          Math.max(
            0,
            (targetEl.frame.y - bounds.y + targetEl.frame.h / 2) / bounds.height
          )
        );
        await this.clickNormalizedPixel(
          pid,
          windowId,
          normX,
          normY,
          InputDeliveryMode.Foreground
        );
      }
    }

    return this.driver.typeText(
      TypeTextInput.new({
        text,
        target: ActionTarget.Window.new({ pid, windowId }),
      })
    );
  }

  async pressKey(
    pid: number,
    windowId: bigint,
    key: string,
    modifiers?: string[]
  ): Promise<ToolResult> {
    return this.driver.pressKey(
      PressKeyInput.new({
        key,
        target: ActionTarget.Window.new({ pid, windowId }),
        ...(modifiers ? { modifiers } : {}),
      })
    );
  }

  async hotkey(pid: number, windowId: bigint, keys: string[]): Promise<ToolResult> {
    return this.driver.hotkey(
      HotkeyInput.new({
        keys,
        target: ActionTarget.Window.new({ pid, windowId }),
      })
    );
  }

  async scroll(
    pid: number,
    windowId: bigint,
    x: number,
    y: number,
    direction: ScrollDirection,
    amount = 3n,
    deliveryMode: InputDeliveryMode = InputDeliveryMode.Background
  ): Promise<ToolResult> {
    return this.driver.scroll(
      ScrollInput.new({
        x,
        y,
        direction,
        target: ActionTarget.Window.new({ pid, windowId }),
        by: ScrollBy.Line,
        amount,
        deliveryMode,
      })
    );
  }

  private satisfiesExpect(snap: DriverSnapshot, expect?: StepExpect): boolean {
    if (!expect) {
      return true;
    }
    if (
      expect.titleContains &&
      !(snap.window_title ?? "").includes(expect.titleContains)
    ) {
      return false;
    }
    if (expect.elementPresent) {
      const fp = {
        identifier: expect.elementPresent.identifier,
        role: expect.elementPresent.role ?? "AXButton",
        title: expect.elementPresent.title,
        ancestor_roles: expect.elementPresent.ancestor_roles ?? [],
        sibling_index_hint: expect.elementPresent.sibling_index_hint,
      };
      const match = matchFingerprint(fp, snap.elements);
      if (!match.matched) {
        return false;
      }
    }
    return true;
  }

  async waitUntilStableOrExpect(
    options: WaitStableOptions
  ): Promise<DriverSnapshot> {
    const pollIntervalMs = options.pollIntervalMs ?? 150;
    const stableRequiredMs = options.expect?.axStableMs ?? 300;
    const requiredSamples = stableRequiredMs === 0 ? 1 : 2;
    const requireNonEmpty = options.requireNonEmptyElements ?? false;
    const timeoutMs =
      options.timeoutMs ?? options.expect?.timeoutMs ?? 10000;
    const deadline = Date.now() + timeoutMs;

    let lastHash: string | null = null;
    let stableSince = 0;
    let consecutiveSame = 0;
    let latestSnap: DriverSnapshot | null = null;

    while (true) {
      latestSnap = await this.getSnapshot(options.pid, options.windowId, false);
      const now = Date.now();
      const expectOk = this.satisfiesExpect(latestSnap, options.expect);
      const elementsReady = !requireNonEmpty || latestSnap.elements.length > 0;

      if (elementsReady && latestSnap.ax_hash === lastHash) {
        consecutiveSame += 1;
      } else {
        lastHash = elementsReady ? latestSnap.ax_hash : null;
        stableSince = now;
        consecutiveSame = elementsReady ? 1 : 0;
      }

      const stableElapsed = now - stableSince;
      if (
        expectOk &&
        elementsReady &&
        consecutiveSame >= requiredSamples &&
        stableElapsed >= stableRequiredMs
      ) {
        return latestSnap;
      }

      if (now >= deadline) {
        if (expectOk && elementsReady && stableRequiredMs === 0) {
          return latestSnap;
        }
        throw new Error(
          `Timed out after ${timeoutMs}ms waiting for window ${options.windowId.toString()} to stabilize` +
            (options.expect?.titleContains
              ? ` (titleContains="${options.expect.titleContains}")`
              : "")
        );
      }

      await delay(pollIntervalMs);
    }
  }
}
