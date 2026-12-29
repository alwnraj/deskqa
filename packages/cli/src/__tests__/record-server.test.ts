import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { describe, expect, it, vi } from "vitest";
import {
  ActionEffect,
  ActionRoute,
  type CuaDriverLike,
} from "@deskqa/core";
import { startRecordSession } from "../recorder/record-server.js";

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    c ^= buf[i]!;
    for (let k = 0; k < 8; k += 1) {
      c = (c >>> 1) ^ (c & 1 ? 0xedb88320 : 0);
    }
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, "ascii");
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

async function makeTestFrame(width = 480, height = 320): Promise<Buffer> {
  const raw = Buffer.alloc((width * 4 + 1) * height);
  for (let y = 0; y < height; y += 1) {
    const rowStart = y * (width * 4 + 1);
    raw[rowStart] = 0; // filter None
    for (let x = 0; x < width; x += 1) {
      const idx = rowStart + 1 + x * 4;
      const inBtn = x >= 40 && x < 180 && y >= 48 && y < 92;
      raw[idx] = inBtn ? 29 : 246;
      raw[idx + 1] = inBtn ? 77 : 244;
      raw[idx + 2] = inBtn ? 114 : 239;
      raw[idx + 3] = 255;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  const idat = zlib.deflateSync(raw);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", idat),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

describe("startRecordSession", () => {
  it("serves HTML canvas, captures steps, supports undo, saves v2 YAML + lock cache + patch PNG, and tears down cleanly", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "deskqa-rec-"));
    const pngBuf = await makeTestFrame();
    const clickSpy = vi.fn(async () => ({
      effect: ActionEffect.Confirmed,
      route: ActionRoute.SyntheticEvents,
    }));

    const driver = {
      shutdown: vi.fn(async () => {}),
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
      listWindows: vi.fn(async () => ({
        windows: [
          {
            windowId: 12n,
            pid: 1,
            appName: "Sample",
            title: "Sample Window",
            bounds: { x: 0, y: 0, width: 480, height: 320 },
            isOnScreen: true,
            layer: 0,
          },
        ],
      })),
      getWindowState: vi.fn(async (input: { pid: number; windowId: bigint }) => ({
        pid: input.pid,
        windowId: input.windowId,
        snapshotId: "snap-rec-1",
        appName: "Sample",
        windowTitle: "Sample Window",
        images: [{ mimeType: "image/png", dataBase64: pngBuf.toString("base64") }],
        screenshotWidth: 480,
        screenshotHeight: 320,
        elements: [],
      })),
      click: clickSpy,
    } as unknown as CuaDriverLike;

    const session = await startRecordSession({
      target: process.execPath,
      name: "demo-rec",
      outPath: "tests/demo-rec.qa.yaml",
      testProfile: path.join(tmpDir, "profile"),
      appArgs: ["-e", "setInterval(() => {}, 1000)"],
      port: 0,
      openBrowser: false,
      cwd: tmpDir,
      driver,
    });

    try {
      const htmlRes = await fetch(`${session.url}/`);
      expect(htmlRes.status).toBe(200);
      const html = await htmlRes.text();
      expect(html.toLowerCase()).toContain("deskqa");
      expect(html).toContain("prefers-color-scheme: dark");
      expect(html).toContain('tabindex="0"');
      expect(html).toContain('aria-live="polite"');
      expect(html).toContain("prefers-reduced-motion: reduce");
      expect(html).toContain('<form id="step-form"');
      expect(html).toContain("touch-action: none;");
      expect(html).toContain('id="undo-btn" disabled');
      expect(html).toContain('id="save-btn" disabled');
      expect(html).toContain("label[hidden] { display: none; }");
      expect(html).toContain('vector-effect="non-scaling-stroke"');
      expect(html).toContain('id="error-alert"');
      expect(html).toContain("input::placeholder");
      expect(html.match(/class="btn-primary"/g)?.length).toBe(1);
      expect(html).not.toContain('style="');

      const stateRes = await fetch(`${session.url}/api/state`);
      expect(stateRes.status).toBe(200);
      const state = (await stateRes.json()) as {
        name: string;
        width: number;
        height: number;
        steps: unknown[];
      };
      expect(state.name).toBe("demo-rec");
      expect(state.width).toBe(480);
      expect(state.height).toBe(320);
      expect(state.steps).toEqual([]);

      const frameRes = await fetch(`${session.url}/api/frame.png`);
      expect(frameRes.status).toBe(200);
      expect(frameRes.headers.get("content-type")).toContain("image/png");
      const frameBytes = Buffer.from(await frameRes.arrayBuffer());
      expect(frameBytes.byteLength).toBeGreaterThan(100);

      // Record two steps, then undo the second
      const step1Res = await fetch(`${session.url}/api/step`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "click",
          prompt: "Primary button",
          norm_x: 110 / 480,
          norm_y: 70 / 320,
          target_box: [40 / 480, 48 / 320, 180 / 480, 92 / 320],
        }),
      });
      expect(step1Res.status).toBe(200);
      expect(clickSpy).toHaveBeenCalledTimes(1);

      const step2Res = await fetch(`${session.url}/api/step`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "click",
          prompt: "Accidental click",
          norm_x: 0.8,
          norm_y: 0.8,
        }),
      });
      expect(step2Res.status).toBe(200);
      const after2 = (await step2Res.json()) as { steps: unknown[] };
      expect(after2.steps).toHaveLength(2);

      const undoRes = await fetch(`${session.url}/api/undo`, { method: "POST" });
      expect(undoRes.status).toBe(200);
      const afterUndo = (await undoRes.json()) as { steps: Array<{ prompt?: string }> };
      expect(afterUndo.steps).toHaveLength(1);
      expect(afterUndo.steps[0]?.prompt).toBe("Primary button");

      const saveRes = await fetch(`${session.url}/api/save`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: "demo-rec" }),
      });
      expect(saveRes.status).toBe(200);
      const saved = (await saveRes.json()) as {
        spec_path: string;
        cache_path: string;
        steps_saved: number;
      };
      expect(saved.steps_saved).toBe(1);

      const specAbs = path.resolve(tmpDir, saved.spec_path);
      const cacheAbs = path.resolve(tmpDir, saved.cache_path);
      expect(fs.existsSync(specAbs)).toBe(true);
      expect(fs.existsSync(cacheAbs)).toBe(true);
      expect(fs.readFileSync(specAbs, "utf8")).toContain("version: 2");

      const lock = JSON.parse(fs.readFileSync(cacheAbs, "utf8")) as {
        version: number;
        steps: Record<string, { anchor: { patch_relpath: string } }>;
      };
      expect(lock.version).toBe(2);
      const firstStep = Object.values(lock.steps)[0]!;
      expect(fs.existsSync(path.resolve(tmpDir, firstStep.anchor.patch_relpath))).toBe(
        true
      );

      await session.waitUntilClosed;
    } finally {
      await session.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
