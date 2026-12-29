import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import vm from "node:vm";
import { describe, expect, it, vi } from "vitest";
import type { CuaDriverLike } from "@trycua/cua-driver";
import {
  ByteRingBuffer,
  injectRendererAccessibilityFlag,
  launchManagedProcess,
  prepareLaunchCommand,
  resolveElectronBinary,
} from "../driver/process-manager.js";
import { evaluateDeterministicAssertions } from "../runner/assertions.js";
import { inspectTarget } from "../runner/inspect.js";

describe("process-manager Electron & ring buffer helpers", () => {
  it("injects --force-renderer-accessibility before entrypoint without duplicates", () => {
    expect(
      injectRendererAccessibilityFlag(["./apps/sample", "--test-profile", "/tmp/p"])
    ).toEqual([
      "--force-renderer-accessibility",
      "./apps/sample",
      "--test-profile",
      "/tmp/p",
    ]);

    expect(
      injectRendererAccessibilityFlag([
        "--force-renderer-accessibility",
        "./apps/sample",
      ])
    ).toEqual(["--force-renderer-accessibility", "./apps/sample"]);
  });

  it("prepares Chromium/Electron launch commands with accessibility flag and direct binary", () => {
    const chromiumLaunch = prepareLaunchCommand("/usr/local/bin/chromium", [
      "--headless",
    ]);
    expect(chromiumLaunch.isElectron).toBe(true);
    expect(chromiumLaunch.binPath).toBe("/usr/local/bin/chromium");
    expect(chromiumLaunch.args[0]).toBe("--force-renderer-accessibility");

    const plainLaunch = prepareLaunchCommand("/bin/echo", ["hello"]);
    expect(plainLaunch.isElectron).toBe(false);
    expect(plainLaunch.args).toEqual(["hello"]);
  });

  it("resolves native Electron binary rather than .bin/electron wrapper", () => {
    const repoRoot = path.resolve(import.meta.dirname, "../../../..");
    const appDir = path.join(repoRoot, "fixtures", "noteflow-app");
    const binPath = resolveElectronBinary(appDir);
    expect(fs.existsSync(binPath)).toBe(true);
    expect(binPath).not.toContain(".bin/electron");
    expect(binPath).not.toMatch(/cli\.js$/);
    if (process.platform === "darwin") {
      expect(binPath).toMatch(/Electron\.app\/Contents\/MacOS\/Electron$/);
    }
  });

  it("bounds ByteRingBuffer to configured capacity", () => {
    const ring = new ByteRingBuffer(1024);
    ring.append("A".repeat(800));
    ring.append("B".repeat(600));
    const text = ring.toString();
    expect(ring.byteLength()).toBe(1024);
    expect(text.endsWith("B".repeat(600))).toBe(true);
    expect(text.length).toBe(1024);
  });

  it("throws cleanly on nonexistent binary without unhandled error event and always shuts down driver", async () => {
    expect(() =>
      launchManagedProcess({
        command: "./nonexistent-path-definitely-missing",
        args: [],
      })
    ).toThrow(/Failed to spawn/);

    const shutdownMock = vi.fn(async () => {});
    const mockDriver = {
      shutdown: shutdownMock,
      callTool: vi.fn(async () => ({
        text: "",
        images: [],
        structuredJson: JSON.stringify({
          accessibility: true,
          screen_recording: true,
        }),
        isError: false,
        degraded: false,
        rawJson: "{}",
      })),
    } as unknown as CuaDriverLike;

    await expect(
      inspectTarget("./nonexistent-path-definitely-missing", {
        driver: mockDriver,
      })
    ).rejects.toThrow(/Failed to spawn/);

    expect(shutdownMock).toHaveBeenCalledTimes(1);

    // Wait > 200ms to confirm async ENOENT 'error' event does not crash Node
    await new Promise((resolve) => setTimeout(resolve, 250));
  });
});

describe("evaluateDeterministicAssertions", () => {
  it("evaluates file_exists, file_size_min_bytes, and process_alive with stderr patterns", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "deskqa-assert-"));
    try {
      const reportPath = path.join(tmpDir, "report.pdf");
      fs.writeFileSync(reportPath, Buffer.alloc(1500, 0x25));

      const passing = evaluateDeterministicAssertions(
        [
          {
            id: "exists",
            type: "file_exists",
            path: "${TEST_PROFILE_DIR}/report.pdf",
          },
          {
            id: "size",
            type: "file_size_min_bytes",
            path: "${TEST_PROFILE_DIR}/report.pdf",
            min_bytes: 1024,
          },
          {
            id: "alive",
            type: "process_alive",
            no_stderr_patterns: ["FATAL:", "Uncaught Exception"],
          },
          {
            id: "visual",
            type: "visual_check",
            fail_on_severity: ["major", "blocker"],
          },
        ],
        {
          isAlive: () => true,
          getStderrText: () => "INFO: started cleanly\n",
          testProfileDir: tmpDir,
        }
      );

      expect(passing).toHaveLength(3);
      expect(passing.every((a) => a.ok)).toBe(true);

      const failing = evaluateDeterministicAssertions(
        [
          {
            id: "size-too-large",
            type: "file_size_min_bytes",
            path: "${TEST_PROFILE_DIR}/report.pdf",
            min_bytes: 4096,
          },
          {
            id: "alive-stderr",
            type: "process_alive",
            no_stderr_patterns: ["FATAL:"],
          },
        ],
        {
          isAlive: () => false,
          getStderrText: () => "FATAL: disk write failure\n",
          testProfileDir: tmpDir,
        }
      );

      expect(failing[0]?.ok).toBe(false);
      expect(failing[1]?.ok).toBe(false);
      expect(failing[1]?.detail).toContain("Process exited unexpectedly");
      expect(failing[1]?.detail).toContain("FATAL:");
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

describe("fixture UI accessibility, theming, and DOM performance", () => {
  it("enforces dark mode, modal inert/Escape trap, aria-current, sandbox, and in-place list updates", () => {
    const repoRoot = path.resolve(import.meta.dirname, "../../../..");
    const appDir = path.join(repoRoot, "fixtures", "noteflow-app");
    const html = fs.readFileSync(path.join(appDir, "index.html"), "utf8");
    const renderer = fs.readFileSync(path.join(appDir, "renderer.js"), "utf8");
    const mainJs = fs.readFileSync(path.join(appDir, "main.js"), "utf8");

    expect(html).toContain("prefers-color-scheme: dark");
    expect(html).toContain(":focus-visible");
    expect(html).toContain("prefers-reduced-motion: reduce");
    expect(html).toContain("min-height: 44px;");
    expect(html).toContain('<h2 id="notes-heading"');
    expect(html).toContain('aria-label="Editor Workspace"');
    expect(html).toContain('id="app-shell"');
    expect(html).not.toContain("sidebar-brand");

    expect(renderer).toContain('setAttribute("aria-current", "true")');
    expect(renderer).toContain("appShellEl.inert = true");
    expect(renderer).toContain("appShellEl.inert = false");
    expect(renderer).toContain('event.key === "Escape"');
    expect(renderer).toContain("updateNoteListItemInPlace");
    expect(renderer).toContain("derivePreview");

    const inputMatch = renderer.match(
      /editorEl\.addEventListener\("input",\s*\(\)\s*=>\s*\{([\s\S]*?)\}\);/
    );
    expect(inputMatch).not.toBeNull();
    expect(inputMatch?.[1]).not.toContain("renderNoteList(");

    expect(mainJs).toContain("sandbox: true");
    expect(mainJs).toContain("nativeTheme.shouldUseDarkColors");
  });

  it("enforces H1, H2, M1, M2, L2, L3 fixes on fixtures/noteflow-app", async () => {
    const repoRoot = path.resolve(import.meta.dirname, "../../../..");
    const appDir = path.join(repoRoot, "fixtures", "noteflow-app");
    const html = fs.readFileSync(path.join(appDir, "index.html"), "utf8");
    const rendererCode = fs.readFileSync(path.join(appDir, "renderer.js"), "utf8");
    const mainCode = fs.readFileSync(path.join(appDir, "main.js"), "utf8");

    // H1: --border-control split from --border-subtle and applied to interactive controls
    expect(html).toContain("--border-subtle: #cfc8b8;");
    expect(html).toContain("--border-control: #7f7665;");
    expect(html).toContain("--border-subtle: #3d3831;");
    expect(html).toContain("--border-control: #887f72;");
    const cssRule = (selectorPattern: string): string => {
      const match = html.match(
        new RegExp(`${selectorPattern}\\s*\\{([\\s\\S]*?)\\}`)
      );
      expect(match).not.toBeNull();
      return match![1]!;
    };
    expect(cssRule("\\.sidebar")).toContain("var(--border-subtle)");
    expect(cssRule("\\.topbar")).toContain("var(--border-subtle)");
    expect(cssRule("\\.btn-export")).toContain("var(--border-control)");
    expect(cssRule("\\.editor-textarea")).toContain("var(--border-control)");
    expect(cssRule("\\.note-item\\.active")).toContain("var(--border-control)");

    // H2: <aside> uses aria-label="Sidebar" without conflicting aria-labelledby="notes-heading"
    const asideMatch = html.match(/<aside\b([^>]*)>/);
    expect(asideMatch).not.toBeNull();
    expect(asideMatch![1]).toContain('aria-label="Sidebar"');
    expect(asideMatch![1]).not.toContain("aria-labelledby");
    expect(html).toContain('<ul id="note-list" class="note-list" aria-label="Notes">');

    // M1: Prose line measure capped on .editor-textarea
    const editorCss = cssRule("\\.editor-textarea");
    expect(editorCss).toContain("max-width: 72ch;");
    expect(editorCss).toContain("margin-inline: auto;");

    // L2: Active note elevation & start indicator in dark mode
    expect(html).toContain("--bg-active-note: var(--bg-surface);");
    expect(html).toContain("--bg-active-note: #2d2924;");
    const activeNoteCss = cssRule("\\.note-item\\.active");
    expect(activeNoteCss).toContain("background: var(--bg-active-note);");
    expect(activeNoteCss).toContain("border-inline-start: 3px solid var(--accent);");

    // L3 (index.html): No hardcoded q4-plan.pdf in default modal description
    const modalDescMatch = html.match(
      /<p id="error-modal-desc"[^>]*>([\s\S]*?)<\/p>/
    );
    expect(modalDescMatch).not.toBeNull();
    expect(modalDescMatch![1]).not.toContain("q4-plan.pdf");
    expect(modalDescMatch![1]).toContain("Unable to write the PDF to disk.");

    // M2 (main.js): Dynamic nativeTheme backgroundColor + listener cleanup on closed
    expect(mainCode).toContain("getWindowBackgroundColor");
    expect(mainCode).toContain('nativeTheme.on("updated"');
    expect(mainCode).toContain('nativeTheme.removeListener("updated"');

    const nativeThemeMock = Object.assign(new EventEmitter(), {
      shouldUseDarkColors: false,
    });
    const createdWindows: Array<
      EventEmitter & {
        options: Record<string, unknown>;
        setBackgroundColor: ReturnType<typeof vi.fn>;
        loadFile: ReturnType<typeof vi.fn>;
        isDestroyed: () => boolean;
        destroy: ReturnType<typeof vi.fn>;
      }
    > = [];
    let readyPromise: Promise<void> | null = null;
    class MockBrowserWindow extends EventEmitter {
      options: Record<string, unknown>;
      setBackgroundColor = vi.fn();
      loadFile = vi.fn();
      isDestroyed = () => false;
      destroy = vi.fn();
      constructor(options: Record<string, unknown>) {
        super();
        this.options = options;
        createdWindows.push(this);
      }
    }
    const mockElectron = {
      app: {
        setName: vi.fn(),
        whenReady: () => ({
          then: (cb: () => void) => {
            readyPromise = Promise.resolve().then(cb);
            return readyPromise;
          },
        }),
        on: vi.fn(),
        quit: vi.fn(),
        exit: vi.fn(),
      },
      BrowserWindow: MockBrowserWindow,
      ipcMain: { handle: vi.fn() },
      nativeTheme: nativeThemeMock,
    };
    const mockRequire = (id: string) => {
      if (id === "electron") return mockElectron;
      if (id === "node:fs" || id === "fs") return fs;
      if (id === "node:path" || id === "path") return path;
      throw new Error(`Unexpected require: ${id}`);
    };
    vm.runInNewContext(mainCode, {
      __dirname: appDir,
      process: { argv: ["electron", "main.js"], on: vi.fn() },
      require: mockRequire,
      Buffer,
      setTimeout,
      console,
    });
    await readyPromise;

    expect(createdWindows).toHaveLength(1);
    const win = createdWindows[0]!;
    expect(win.options.backgroundColor).toBe("#f6f4ef");
    expect(nativeThemeMock.listenerCount("updated")).toBe(1);

    nativeThemeMock.shouldUseDarkColors = true;
    nativeThemeMock.emit("updated");
    expect(win.setBackgroundColor).toHaveBeenLastCalledWith("#161513");

    nativeThemeMock.shouldUseDarkColors = false;
    nativeThemeMock.emit("updated");
    expect(win.setBackgroundColor).toHaveBeenLastCalledWith("#f6f4ef");
    expect(win.setBackgroundColor).toHaveBeenCalledTimes(2);

    win.emit("closed");
    expect(nativeThemeMock.listenerCount("updated")).toBe(0);
    nativeThemeMock.shouldUseDarkColors = true;
    nativeThemeMock.emit("updated");
    expect(win.setBackgroundColor).toHaveBeenCalledTimes(2);

    // L3 (renderer.js): Dynamic filename interpolation & fallback in status & error modal
    expect(rendererCode).toContain("getExportFilename");
    class MockHTMLElement {
      id: string;
      textContent = "";
      value = "";
      className = "";
      hidden = false;
      inert = false;
      type = "";
      isConnected = true;
      innerHTML = "";
      attrs = new Map<string, string>();
      listeners = new Map<string, Array<(event?: unknown) => unknown>>();
      classes = new Set<string>();
      children: MockHTMLElement[] = [];
      classList = {
        toggle: (cls: string, force?: boolean) => {
          const shouldAdd = force ?? !this.classes.has(cls);
          if (shouldAdd) this.classes.add(cls);
          else this.classes.delete(cls);
        },
        add: (cls: string) => {
          this.classes.add(cls);
        },
      };
      constructor(id = "") {
        this.id = id;
      }
      setAttribute(name: string, val: string) {
        this.attrs.set(name, val);
      }
      removeAttribute(name: string) {
        this.attrs.delete(name);
      }
      addEventListener(type: string, fn: (event?: unknown) => unknown) {
        const list = this.listeners.get(type) ?? [];
        list.push(fn);
        this.listeners.set(type, list);
      }
      async dispatch(type: string, event?: unknown) {
        for (const fn of this.listeners.get(type) ?? []) {
          await fn(event);
        }
      }
      appendChild(child: MockHTMLElement) {
        this.children.push(child);
      }
      focus() {
        mockDocument.activeElement = this;
      }
      contains(el: unknown) {
        return el === this || this.children.includes(el as MockHTMLElement);
      }
      querySelectorAll() {
        return [elements.get("error-modal-close")!];
      }
    }

    const elements = new Map<string, MockHTMLElement>();
    for (const id of [
      "app-shell",
      "new-note-btn",
      "note-list",
      "active-note-title",
      "status-pill",
      "export-pdf-btn",
      "note-editor",
      "error-modal-backdrop",
      "error-modal",
      "error-modal-title",
      "error-modal-desc",
      "error-modal-close",
    ]) {
      const el = new MockHTMLElement(id);
      if (id === "error-modal-backdrop") el.hidden = true;
      elements.set(id, el);
    }

    const docListeners = new Map<string, Array<(event?: unknown) => unknown>>();
    const mockDocument = {
      activeElement: elements.get("export-pdf-btn")!,
      getElementById: (id: string) => elements.get(id) ?? null,
      createElement: () => new MockHTMLElement(),
      addEventListener: (type: string, fn: (event?: unknown) => unknown) => {
        const list = docListeners.get(type) ?? [];
        list.push(fn);
        docListeners.set(type, list);
      },
    };
    const exportPdfMock = vi.fn();
    const mockWindow = {
      noteflow: {
        getConfig: async () => ({
          mutateUi: false,
          injectBug: false,
          testProfileDir: "/tmp/noteflow-profile",
        }),
        exportPdf: exportPdfMock,
      },
    };

    vm.runInNewContext(rendererCode, {
      document: mockDocument,
      window: mockWindow,
      HTMLElement: MockHTMLElement,
      Map,
      String,
      Array,
    });

    const exportBtn = elements.get("export-pdf-btn")!;
    const statusPill = elements.get("status-pill")!;
    const errorDesc = elements.get("error-modal-desc")!;
    const errorTitle = elements.get("error-modal-title")!;
    const errorBackdrop = elements.get("error-modal-backdrop")!;
    const errorCloseBtn = elements.get("error-modal-close")!;
    const appShell = elements.get("app-shell")!;

    exportPdfMock.mockResolvedValueOnce({
      ok: true,
      path: "/tmp/custom-run/acme-report.pdf",
    });
    await exportBtn.dispatch("click");
    expect(statusPill.textContent).toBe("Exported acme-report.pdf");

    exportPdfMock.mockResolvedValueOnce({
      ok: false,
      error: "Export Failed: Permission Denied",
      path: "C:\\exports\\quarterly-summary.pdf",
    });
    await exportBtn.dispatch("click");
    expect(errorTitle.textContent).toBe("Export Failed: Permission Denied");
    expect(errorDesc.textContent).toBe(
      "Unable to write quarterly-summary.pdf to disk. The export operation has been aborted."
    );
    expect(errorBackdrop.hidden).toBe(false);
    expect(appShell.inert).toBe(true);

    await errorCloseBtn.dispatch("click");
    expect(errorBackdrop.hidden).toBe(true);
    expect(appShell.inert).toBe(false);

    exportPdfMock.mockResolvedValueOnce({
      ok: false,
      error: "Export Failed: Disk Error",
    });
    await exportBtn.dispatch("click");
    expect(errorDesc.textContent).toBe(
      "Unable to write the PDF to disk. The export operation has been aborted."
    );

    await errorCloseBtn.dispatch("click");
    exportPdfMock.mockResolvedValueOnce({ ok: true });
    await exportBtn.dispatch("click");
    expect(statusPill.textContent).toBe("Exported the PDF");
  });
});
