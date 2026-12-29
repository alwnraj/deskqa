import { describe, expect, it, vi } from "vitest";
import {
  ActionEffect,
  ActionRoute,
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

function makeWindowState(overrides?: Partial<WindowStateOutput>): WindowStateOutput {
  return {
    pid: 1234,
    windowId: 99n,
    snapshotId: "snap-1",
    appName: "SampleApp",
    windowTitle: "Main Window",
    images: [],
    elements: [
      {
        elementIndex: 0n,
        role: "AXButton",
        depth: 1,
        elementToken: "s1:0",
        automationId: "submit-btn",
        label: "Submit",
        enabled: true,
      },
    ],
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
    getWindowState: vi.fn(async () => makeWindowState()),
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

describe("DriverAdapter", () => {
  it("fails closed with actionable remediation when macOS permissions are missing", async () => {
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

  it("retries clickElement once on stale_element_token ActionResult", async () => {
    const clickMock = vi
      .fn<(input: ClickInput) => Promise<ActionResult>>()
      .mockResolvedValueOnce({
        effect: ActionEffect.Refused,
        route: ActionRoute.Accessibility,
        error: { code: "stale_element_token", hint: "Re-snapshot required" },
      })
      .mockResolvedValueOnce({
        effect: ActionEffect.Confirmed,
        route: ActionRoute.Accessibility,
      });

    const getWindowStateMock = vi.fn(async (_input: GetWindowStateInput) =>
      makeWindowState({
        snapshotId: "snap-2",
        elements: [
          {
            elementIndex: 0n,
            role: "AXButton",
            depth: 1,
            elementToken: "s2:0",
            automationId: "submit-btn",
            label: "Submit",
          },
        ],
      })
    );

    const adapter = new DriverAdapter(
      makeMockDriver({
        click: clickMock,
        getWindowState: getWindowStateMock,
      })
    );

    const result = await adapter.clickElement(1234, 99n, "s1:0", {
      previousElement: {
        ax_index: 0,
        element_index: 0,
        element_token: "s1:0",
        role: "AXButton",
        label: "Submit",
        value: null,
        automation_id: "submit-btn",
        enabled: true,
        selected: null,
        in_web_content: null,
        actions: [],
        ancestor_roles: [],
        sibling_index: 0,
        frame: null,
      },
    });

    expect(result.effect).toBe(ActionEffect.Confirmed);
    expect(clickMock).toHaveBeenCalledTimes(2);
    expect(getWindowStateMock).toHaveBeenCalledTimes(1);
    const secondCallPos = clickMock.mock.calls[1]![0].position;
    expect(secondCallPos.tag).toBe(ClickPosition_Tags.Element);
    if (secondCallPos.tag === ClickPosition_Tags.Element) {
      expect(secondCallPos.inner.elementToken).toBe("s2:0");
    }
  });

  it("retries clickElement once on thrown stale_revision error", async () => {
    const clickMock = vi
      .fn<(input: ClickInput) => Promise<ActionResult>>()
      .mockRejectedValueOnce(new Error("DriverError.Tool: stale_revision"))
      .mockResolvedValueOnce({
        effect: ActionEffect.Confirmed,
        route: ActionRoute.Accessibility,
      });

    const getWindowStateMock = vi.fn(async () =>
      makeWindowState({
        elements: [
          {
            elementIndex: 0n,
            role: "AXButton",
            depth: 1,
            elementToken: "s3:0",
            automationId: "submit-btn",
            label: "Submit",
          },
        ],
      })
    );

    const adapter = new DriverAdapter(
      makeMockDriver({
        click: clickMock,
        getWindowState: getWindowStateMock,
      })
    );

    const res = await adapter.clickElement(1234, 99n, "s1:0", {
      resolveElementAfterRefresh: (els) => els[0] ?? null,
    });
    expect(res.effect).toBe(ActionEffect.Confirmed);
    expect(clickMock).toHaveBeenCalledTimes(2);
  });

  it("uses snake_case wire keys for double_click / right_click via callTool", async () => {
    const callToolMock = vi.fn(async (): Promise<ToolResult> => ({
      text: "ok",
      images: [],
      isError: false,
      degraded: false,
      rawJson: "{}",
    }));

    const adapter = new DriverAdapter(makeMockDriver({ callTool: callToolMock }));
    await adapter.doubleClickElement(1234, 99n, "s1:7");
    await adapter.rightClickElement(1234, 99n, "s1:8");

    expect(callToolMock).toHaveBeenNthCalledWith(
      1,
      "double_click",
      JSON.stringify({
        pid: 1234,
        window_id: 99,
        element_token: "s1:7",
        delivery_mode: "background",
      })
    );
    expect(callToolMock).toHaveBeenNthCalledWith(
      2,
      "right_click",
      JSON.stringify({
        pid: 1234,
        window_id: 99,
        element_token: "s1:8",
        delivery_mode: "background",
      })
    );
  });

  it("captures screenshot and uses CapturedCoordinates for clickNormalizedPixel", async () => {
    const pngBuf = await sharp({
      create: {
        width: 800,
        height: 600,
        channels: 4,
        background: { r: 255, g: 255, b: 255, alpha: 1 },
      },
    })
      .png()
      .toBuffer();

    const clickMock = vi.fn(
      async (_input: ClickInput): Promise<ActionResult> => ({
        effect: ActionEffect.Confirmed,
        route: ActionRoute.SyntheticEvents,
      })
    );

    const adapter = new DriverAdapter(
      makeMockDriver({
        getWindowState: vi.fn(async () =>
          makeWindowState({
            snapshotId: "cap-42",
            images: [{ mimeType: "image/png", dataBase64: pngBuf.toString("base64") }],
          })
        ),
        click: clickMock,
      })
    );

    await adapter.clickNormalizedPixel(
      1234,
      99n,
      0.5,
      0.25,
      InputDeliveryMode.Background
    );

    expect(clickMock).toHaveBeenCalledTimes(1);
    const pos = clickMock.mock.calls[0]![0].position;
    expect(pos.tag).toBe(ClickPosition_Tags.CapturedCoordinates);
    if (pos.tag === ClickPosition_Tags.CapturedCoordinates) {
      expect(pos.inner).toEqual({ x: 400, y: 150, captureId: "cap-42" });
    }
  });

  it("polls waitUntilStableOrExpect until AX hash stabilizes", async () => {
    const getWindowStateMock = vi
      .fn()
      .mockResolvedValueOnce(
        makeWindowState({
          elements: [
            {
              elementIndex: 0n,
              role: "AXButton",
              depth: 1,
              elementToken: "s1:0",
              label: "Loading",
            },
          ],
        })
      )
      .mockResolvedValue(
        makeWindowState({
          elements: [
            {
              elementIndex: 0n,
              role: "AXButton",
              depth: 1,
              elementToken: "s2:0",
              label: "Ready",
            },
          ],
        })
      );

    const adapter = new DriverAdapter(
      makeMockDriver({ getWindowState: getWindowStateMock })
    );

    const snap = await adapter.waitUntilStableOrExpect({
      pid: 1234,
      windowId: 99n,
      expect: { axStableMs: 50 },
      pollIntervalMs: 25,
      timeoutMs: 2000,
    });

    expect(snap.elements[0]?.label).toBe("Ready");
    expect(getWindowStateMock.mock.calls.length).toBeGreaterThanOrEqual(3);
  });
});
