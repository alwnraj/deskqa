import { describe, expect, it, vi } from "vitest";
import {
  ActionEffect,
  ActionRoute,
  ClickButton,
  ClickPosition_Tags,
  InputDeliveryMode,
  type ActionResult,
  type ClickInput,
  type CuaDriverLike,
  type GetWindowStateInput,
  type ToolResult,
  type WindowStateOutput,
} from "@trycua/cua-driver";
import sharp from "sharp";
import { DriverAdapter } from "../driver/adapter.js";

async function solidPng(
  width: number,
  height: number,
  r: number,
  g: number,
  b: number
): Promise<Buffer> {
  return sharp({
    create: {
      width,
      height,
      channels: 4,
      background: { r, g, b, alpha: 1 },
    },
  })
    .png()
    .toBuffer();
}

function makeWindowState(
  pngBuf: Buffer,
  overrides?: Partial<WindowStateOutput>
): WindowStateOutput {
  return {
    pid: 1234,
    windowId: 99n,
    snapshotId: "snap-1",
    appName: "SampleApp",
    windowTitle: "Main Window",
    images: [{ mimeType: "image/png", dataBase64: pngBuf.toString("base64") }],
    screenshotWidth: 800,
    screenshotHeight: 600,
    elements: [],
    ...overrides,
  };
}

function makeMockDriver(overrides: Partial<CuaDriverLike>): CuaDriverLike {
  return {
    shutdown: vi.fn(async () => {}),
    callTool: vi.fn(),
    click: vi.fn(),
    clipboardRead: vi.fn(),
    clipboardWrite: vi.fn(),
    drag: vi.fn(),
    endSession: vi.fn(),
    executionMode: vi.fn(() => 0),
    getAgentCursorState: vi.fn(),
    getCursorPosition: vi.fn(),
    getDesktopState: vi.fn(),
    getScreenSize: vi.fn(),
    getSession: vi.fn(),
    getWindowState: vi.fn(),
    hotkey: vi.fn(),
    invokeMenu: vi.fn(),
    isAvailable: vi.fn(() => true),
    listApps: vi.fn(),
    listHostSessionsJson: vi.fn(),
    listSessions: vi.fn(),
    listToolsJson: vi.fn(),
    listWindows: vi.fn(),
    metadata: vi.fn(),
    moveCursor: vi.fn(),
    parseVisualRegions: vi.fn(),
    pressKey: vi.fn(),
    runtimeScopePrefix: vi.fn(),
    scroll: vi.fn(),
    setAgentCursorBadge: vi.fn(),
    setAgentCursorEnabled: vi.fn(),
    setAgentCursorMotion: vi.fn(),
    setAgentCursorTheme: vi.fn(),
    setWindowFrame: vi.fn(),
    socketPath: vi.fn(() => ""),
    startSession: vi.fn(),
    typeText: vi.fn(),
    verifyState: vi.fn(),
    ...overrides,
  } as unknown as CuaDriverLike;
}

describe("DriverAdapter (v2 pure vision)", () => {
  it("fails closed with host-permission remediation when macOS permissions are missing", async () => {
    const driver = makeMockDriver({
      callTool: vi.fn(async () => ({
        text: "",
        images: [],
        structuredJson: JSON.stringify({
          accessibility: false,
          screen_recording: true,
        }),
        isError: false,
        degraded: false,
        rawJson: "{}",
      })),
    });

    const adapter = new DriverAdapter(driver);
    await expect(adapter.checkPermissions()).rejects.toThrow(
      /Privacy_Accessibility/
    );
  });

  it("always requests includeAccessibilityTree=false and includeScreenshot=true", async () => {
    const pngBuf = await solidPng(800, 600, 240, 240, 240);
    const getWindowStateMock = vi.fn(async (input: GetWindowStateInput) => {
      expect(input.includeAccessibilityTree).toBe(false);
      expect(input.includeScreenshot).toBe(true);
      return makeWindowState(pngBuf, { snapshotId: "vis-1" });
    });

    const adapter = new DriverAdapter(
      makeMockDriver({ getWindowState: getWindowStateMock })
    );
    const snap = await adapter.getSnapshot(1234, 99n);
    expect(snap.snapshot_id).toBe("vis-1");
    expect(snap.screenshot_width).toBe(800);
    expect(snap.screenshot_height).toBe(600);
    expect(snap.frame_hash.length).toBeGreaterThan(0);
    expect(getWindowStateMock).toHaveBeenCalledTimes(1);
  });

  it("uses screenshot-space Coordinates, ClickButton, and count in clickNormalizedPixel", async () => {
    const pngBuf = await solidPng(800, 600, 255, 255, 255);
    const clickMock = vi.fn(
      async (_input: ClickInput): Promise<ActionResult> => ({
        effect: ActionEffect.Confirmed,
        route: ActionRoute.SyntheticEvents,
      })
    );

    const adapter = new DriverAdapter(
      makeMockDriver({
        getWindowState: vi.fn(async () =>
          makeWindowState(pngBuf, { snapshotId: "cap-42" })
        ),
        click: clickMock,
      })
    );

    await adapter.clickNormalizedPixel(1234, 99n, 0.5, 0.25, {
      deliveryMode: InputDeliveryMode.Background,
      button: ClickButton.Right,
      count: 2,
    });

    expect(clickMock).toHaveBeenCalledTimes(1);
    const callArg = clickMock.mock.calls[0]![0];
    expect(callArg.button).toBe(ClickButton.Right);
    expect(callArg.count).toBe(2);
    expect(callArg.deliveryMode).toBe(InputDeliveryMode.Background);
    expect(callArg.position.tag).toBe(ClickPosition_Tags.Coordinates);
    if (callArg.position.tag === ClickPosition_Tags.Coordinates) {
      expect(callArg.position.inner).toEqual({
        x: 400,
        y: 150,
      });
    }
  });

  it("escalates typeTextAtNormalizedPixel to Foreground when background action shows zero region MAD change", async () => {
    const staticPng = await solidPng(400, 300, 240, 240, 240);
    const clickMock = vi.fn(
      async (_input: ClickInput): Promise<ActionResult> => ({
        effect: ActionEffect.Confirmed,
        route: ActionRoute.SyntheticEvents,
      })
    );
    const typeMock = vi.fn(
      async (): Promise<ToolResult> => ({
        text: "ok",
        images: [],
        isError: false,
        degraded: false,
        rawJson: "{}",
        action: {
          effect: ActionEffect.Unverifiable,
          route: ActionRoute.SyntheticEvents,
        },
      })
    );

    const adapter = new DriverAdapter(
      makeMockDriver({
        getWindowState: vi.fn(async () =>
          makeWindowState(staticPng, {
            screenshotWidth: 400,
            screenshotHeight: 300,
          })
        ),
        click: clickMock,
        typeText: typeMock,
      })
    );

    await adapter.typeTextAtNormalizedPixel(1234, 99n, 0.5, 0.5, "hello", {
      deliveryMode: InputDeliveryMode.Background,
      targetBox: [0.25, 0.25, 0.75, 0.75],
    });

    expect(clickMock).toHaveBeenCalledTimes(2);
    expect(clickMock.mock.calls[0]![0].deliveryMode).toBe(
      InputDeliveryMode.Background
    );
    expect(clickMock.mock.calls[1]![0].deliveryMode).toBe(
      InputDeliveryMode.Foreground
    );
    expect(typeMock).toHaveBeenCalledTimes(2);
  });

  it("does NOT escalate typeTextAtNormalizedPixel when target region visibly changed", async () => {
    const beforePng = await solidPng(400, 300, 240, 240, 240);
    const afterPng = await solidPng(400, 300, 20, 20, 20);
    const clickMock = vi.fn(
      async (): Promise<ActionResult> => ({
        effect: ActionEffect.Confirmed,
        route: ActionRoute.SyntheticEvents,
      })
    );
    const typeMock = vi.fn(
      async (): Promise<ToolResult> => ({
        text: "ok",
        images: [],
        isError: false,
        degraded: false,
        rawJson: "{}",
        action: {
          effect: ActionEffect.Unverifiable,
          route: ActionRoute.SyntheticEvents,
        },
      })
    );

    const getWindowStateMock = vi
      .fn()
      .mockResolvedValueOnce(
        makeWindowState(beforePng, {
          screenshotWidth: 400,
          screenshotHeight: 300,
        })
      )
      .mockResolvedValueOnce(
        makeWindowState(afterPng, {
          screenshotWidth: 400,
          screenshotHeight: 300,
        })
      );

    const adapter = new DriverAdapter(
      makeMockDriver({
        getWindowState: getWindowStateMock,
        click: clickMock,
        typeText: typeMock,
      })
    );

    await adapter.typeTextAtNormalizedPixel(1234, 99n, 0.5, 0.5, "hello", {
      deliveryMode: InputDeliveryMode.Background,
      targetBox: [0.25, 0.25, 0.75, 0.75],
    });

    expect(clickMock).toHaveBeenCalledTimes(1);
    expect(typeMock).toHaveBeenCalledTimes(1);
  });

  it("polls waitUntilVisuallyStable until pixel MAD stabilizes", async () => {
    const frameA = await solidPng(320, 200, 250, 250, 250);
    const frameB = await solidPng(320, 200, 30, 30, 30);

    const getWindowStateMock = vi
      .fn()
      .mockResolvedValueOnce(
        makeWindowState(frameA, { screenshotWidth: 320, screenshotHeight: 200 })
      )
      .mockResolvedValue(
        makeWindowState(frameB, { screenshotWidth: 320, screenshotHeight: 200 })
      );

    const adapter = new DriverAdapter(
      makeMockDriver({ getWindowState: getWindowStateMock })
    );

    const snap = await adapter.waitUntilVisuallyStable({
      pid: 1234,
      windowId: 99n,
      expect: { visualStableMs: 50 },
      pollIntervalMs: 25,
      timeoutMs: 2000,
    });

    expect(snap.screenshot_width).toBe(320);
    expect(getWindowStateMock.mock.calls.length).toBeGreaterThanOrEqual(3);
  });
});
