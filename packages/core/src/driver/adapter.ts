import {
  ActionEffect,
  ActionTarget,
  ClickButton,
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
import type { NormalizedBox } from "../schema/grounding.js";
import type { StepExpect } from "../schema/qa-spec.js";
import {
  computeFrameDHash,
  computeFrameMad,
  computeRegionMad,
} from "../vision/frame-diff.js";
import { normalizeBoxAroundPoint } from "../vision/patch-matcher.js";

export interface PermissionStatus {
  accessibility: boolean;
  screen_recording: boolean;
  raw?: unknown;
}

export interface VisualSnapshot {
  pid: number;
  window_id: bigint;
  snapshot_id: string | null;
  app_name: string | null;
  window_title: string | null;
  frame_hash: string;
  screenshot_buffer: Buffer;
  screenshot_width: number;
  screenshot_height: number;
  raw_state: WindowStateOutput;
}

export interface WaitStableOptions {
  pid: number;
  windowId: bigint;
  expect?: StepExpect;
  timeoutMs?: number;
  pollIntervalMs?: number;
  madThreshold?: number;
}

export interface ClickNormalizedOptions {
  deliveryMode?: InputDeliveryMode;
  button?: ClickButton;
  count?: number;
  existingSnap?: VisualSnapshot;
}

export interface TypeTextNormalizedOptions {
  deliveryMode?: InputDeliveryMode;
  targetBox?: NormalizedBox | null;
  existingSnap?: VisualSnapshot;
  changeMadThreshold?: number;
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function formatDriverError(err: unknown): string {
  if (err && typeof err === "object") {
    const rec = err as {
      tag?: unknown;
      message?: unknown;
      inner?: { errorCode?: unknown; message?: unknown; tool?: unknown };
    };
    if (rec.inner && typeof rec.inner === "object") {
      const code =
        typeof rec.inner.errorCode === "string" ? rec.inner.errorCode : null;
      const msg =
        typeof rec.inner.message === "string" ? rec.inner.message : null;
      const tool = typeof rec.inner.tool === "string" ? rec.inner.tool : null;
      const parts = [
        tool ? `${tool}:` : null,
        code ? `[${code}]` : null,
        msg,
      ].filter(Boolean);
      if (parts.length > 0) {
        return parts.join(" ");
      }
    }
    if (typeof rec.message === "string" && rec.message.length > 0) {
      return rec.message;
    }
  }
  return err instanceof Error ? err.message : String(err);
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
        `macOS host ${missing.join(" and ")} permission(s) missing (required by cua-driver for ` +
          `CGEventPost input / screen capture; target apps do not need AX trees). ` +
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

  async getSnapshot(pid: number, windowId: bigint): Promise<VisualSnapshot> {
    const state = await this.driver.getWindowState(
      GetWindowStateInput.new({
        pid,
        windowId,
        includeAccessibilityTree: false,
        includeScreenshot: true,
        timeoutMs: 2000,
      })
    );

    const base64 = state.images?.[0]?.dataBase64;
    if (!base64) {
      throw new Error(
        `Missing screenshot image from cua-driver for window ${windowId.toString()}.`
      );
    }
    const screenshotBuffer = Buffer.from(base64, "base64");

    let width = state.screenshotWidth ?? 0;
    let height = state.screenshotHeight ?? 0;
    if (width <= 0 || height <= 0) {
      try {
        const meta = await sharp(screenshotBuffer).metadata();
        width = meta.width ?? 0;
        height = meta.height ?? 0;
      } catch {
        // fallback below
      }
    }
    if (width <= 0 || height <= 0) {
      width = state.windowBounds?.width ?? 0;
      height = state.windowBounds?.height ?? 0;
    }
    if (width <= 0 || height <= 0) {
      throw new Error(
        `Unable to determine screenshot dimensions for window ${windowId.toString()}.`
      );
    }

    const frameHash = await computeFrameDHash(screenshotBuffer);

    return {
      pid: state.pid,
      window_id: state.windowId,
      snapshot_id: state.snapshotId ?? null,
      app_name: state.appName ?? null,
      window_title: state.windowTitle ?? null,
      frame_hash: frameHash,
      screenshot_buffer: screenshotBuffer,
      screenshot_width: width,
      screenshot_height: height,
      raw_state: state,
    };
  }

  async clickNormalizedPixel(
    pid: number,
    windowId: bigint,
    normX: number,
    normY: number,
    options?: ClickNormalizedOptions
  ): Promise<ActionResult> {
    const snap = options?.existingSnap ?? (await this.getSnapshot(pid, windowId));
    const clampedX = Math.min(1, Math.max(0, normX));
    const clampedY = Math.min(1, Math.max(0, normY));
    const x = Math.round(clampedX * snap.screenshot_width);
    const y = Math.round(clampedY * snap.screenshot_height);

    const position = ClickPosition.Coordinates.new({ x, y });

    return this.driver.click(
      ClickInput.new({
        target: ActionTarget.Window.new({ pid, windowId }),
        position,
        deliveryMode: options?.deliveryMode ?? InputDeliveryMode.Background,
        button: options?.button ?? ClickButton.Left,
        count: options?.count ?? 1,
      })
    );
  }

  async typeTextAtNormalizedPixel(
    pid: number,
    windowId: bigint,
    normX: number,
    normY: number,
    text: string,
    options?: TypeTextNormalizedOptions
  ): Promise<ToolResult> {
    const beforeSnap =
      options?.existingSnap ?? (await this.getSnapshot(pid, windowId));
    const deliveryMode = options?.deliveryMode ?? InputDeliveryMode.Background;

    await this.clickNormalizedPixel(pid, windowId, normX, normY, {
      deliveryMode,
      existingSnap: beforeSnap,
    });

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

    if (!unconfirmed || deliveryMode === InputDeliveryMode.Foreground) {
      return result;
    }

    const afterSnap = await this.getSnapshot(pid, windowId);
    const localBox = normalizeBoxAroundPoint(
      normX,
      normY,
      beforeSnap.screenshot_width,
      beforeSnap.screenshot_height,
      options?.targetBox
    );
    const [localMad, frameMad] = await Promise.all([
      computeRegionMad(
        beforeSnap.screenshot_buffer,
        afterSnap.screenshot_buffer,
        localBox
      ),
      computeFrameMad(
        beforeSnap.screenshot_buffer,
        afterSnap.screenshot_buffer
      ),
    ]);
    const threshold = options?.changeMadThreshold ?? 0.5;
    if (localMad >= threshold || frameMad >= 0.15) {
      return result;
    }

    // No visible change in the target region — escalate focus once to Foreground.
    await this.clickNormalizedPixel(pid, windowId, normX, normY, {
      deliveryMode: InputDeliveryMode.Foreground,
      existingSnap: afterSnap,
    });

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

  private satisfiesExpect(snap: VisualSnapshot, expect?: StepExpect): boolean {
    if (!expect) {
      return true;
    }
    if (
      expect.titleContains &&
      !(snap.window_title ?? "").includes(expect.titleContains)
    ) {
      return false;
    }
    return true;
  }

  async waitUntilVisuallyStable(
    options: WaitStableOptions
  ): Promise<VisualSnapshot> {
    const pollIntervalMs = options.pollIntervalMs ?? 150;
    const stableRequiredMs = options.expect?.visualStableMs ?? 300;
    const requiredSamples = stableRequiredMs === 0 ? 1 : 2;
    const madThreshold = options.madThreshold ?? 1.2;
    const timeoutMs =
      options.timeoutMs ?? options.expect?.timeoutMs ?? 10000;
    const deadline = Date.now() + timeoutMs;

    let previousSnap: VisualSnapshot | null = null;
    let stableSince = 0;
    let consecutiveStable = 0;

    while (true) {
      const currentSnap = await this.getSnapshot(options.pid, options.windowId);
      const now = Date.now();
      const expectOk = this.satisfiesExpect(currentSnap, options.expect);

      if (previousSnap === null) {
        stableSince = now;
        consecutiveStable = 1;
      } else {
        const mad = await computeFrameMad(
          previousSnap.screenshot_buffer,
          currentSnap.screenshot_buffer
        );
        if (mad <= madThreshold) {
          consecutiveStable += 1;
        } else {
          stableSince = now;
          consecutiveStable = 1;
        }
      }

      previousSnap = currentSnap;
      const stableElapsed = now - stableSince;
      if (
        expectOk &&
        consecutiveStable >= requiredSamples &&
        stableElapsed >= stableRequiredMs
      ) {
        return currentSnap;
      }

      if (now >= deadline) {
        if (expectOk && stableRequiredMs === 0) {
          return currentSnap;
        }
        throw new Error(
          `Timed out after ${timeoutMs}ms waiting for window ${options.windowId.toString()} to stabilize visually` +
            (options.expect?.titleContains
              ? ` (titleContains="${options.expect.titleContains}")`
              : "")
        );
      }

      await delay(pollIntervalMs);
    }
  }
}
