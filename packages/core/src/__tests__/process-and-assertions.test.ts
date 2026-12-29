import fs from "node:fs";
import os from "node:os";
import path from "node:path";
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
});
