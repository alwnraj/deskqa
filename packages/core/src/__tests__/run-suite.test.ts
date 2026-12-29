import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  ActionEffect,
  ActionRoute,
  ClickPosition_Tags,
  type ClickInput,
  type CuaDriverLike,
  type GetWindowStateInput,
} from "@trycua/cua-driver";
import sharp from "sharp";
import {
  getCachePatchRelPath,
  writeLockCache,
} from "../cache/lock-cache.js";
import {
  buildStepInstruction,
  runSuite,
} from "../runner/run-suite.js";
import { cropVisualPatch } from "../vision/patch-matcher.js";
import { VlmClient } from "../vlm/client.js";

async function renderScene(
  btn: { x: number; y: number; w: number; h: number; label: string; fill?: string },
  width = 480,
  height = 320
): Promise<Buffer> {
  const svg = `<svg width="${width}" height="${height}" xmlns="http://www.w3.org/2000/svg">
    <rect width="${width}" height="${height}" fill="#f6f4ef" />
    <rect x="${btn.x}" y="${btn.y}" width="${btn.w}" height="${btn.h}" rx="6" fill="${btn.fill ?? "#1d4d72"}" stroke="#0d2336" stroke-width="2" />
    <text x="${btn.x + btn.w / 2}" y="${btn.y + btn.h / 2 + 5}" font-family="sans-serif" font-size="14" fill="#ffffff" text-anchor="middle">${btn.label}</text>
  </svg>`;
  return sharp(Buffer.from(svg)).png().toBuffer();
}

function createTestSpec(dir: string, profileDir: string): string {
  const outFile = path.join(profileDir, "artifact.txt");
  const specPath = path.join(dir, "sample.qa.yaml");
  const script = `const fs = require("fs"); fs.mkdirSync(${JSON.stringify(profileDir)}, { recursive: true }); fs.writeFileSync(${JSON.stringify(outFile)}, "x".repeat(2048)); setInterval(() => {}, 1000);`;

  const yamlText = `version: 2
name: sample-suite
app:
  command: ${JSON.stringify(process.execPath)}
  args: ["-e", ${JSON.stringify(script)}]
  readinessTimeoutMs: 5000
testProfile:
  defaultDir: ${JSON.stringify(profileDir)}
  cleanBeforeRun: true
steps:
  - id: click-primary
    action: click
    prompt: "Primary button in the workspace"
    expect:
      visualStableMs: 50
assertions:
  - id: artifact-exists
    type: file_exists
    path: "\${TEST_PROFILE_DIR}/artifact.txt"
  - id: artifact-size
    type: file_size_min_bytes
    path: "\${TEST_PROFILE_DIR}/artifact.txt"
    min_bytes: 1024
  - id: proc-alive
    type: process_alive
    no_stderr_patterns: ["FATAL:"]
  - id: visual-ok
    type: visual_check
    fail_on_severity: ["major", "blocker"]
`;
  fs.writeFileSync(specPath, yamlText, "utf8");
  return specPath;
}

function makeMockDriver(
  pngBuffer: Buffer,
  clickSpy?: ReturnType<typeof vi.fn>
): CuaDriverLike {
  return {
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
          windowId: 77n,
          pid: 1,
          appName: "SampleApp",
          title: "Sample",
          bounds: { x: 0, y: 0, width: 480, height: 320 },
          isOnScreen: true,
          layer: 0,
        },
      ],
    })),
    getWindowState: vi.fn(async (input: GetWindowStateInput) => {
      expect(input.includeAccessibilityTree).toBe(false);
      expect(input.includeScreenshot).toBe(true);
      return {
        pid: input.pid,
        windowId: input.windowId,
        snapshotId: "snap-1",
        appName: "SampleApp",
        windowTitle: "Sample",
        windowBounds: { x: 0, y: 0, width: 480, height: 320 },
        images: [{ mimeType: "image/png", dataBase64: pngBuffer.toString("base64") }],
        screenshotWidth: 480,
        screenshotHeight: 320,
        elements: [],
      };
    }),
    click:
      clickSpy ??
      vi.fn(async () => ({
        effect: ActionEffect.Confirmed,
        route: ActionRoute.SyntheticEvents,
      })),
  } as unknown as CuaDriverLike;
}

describe("runSuite (v2 pure vision)", () => {
  it("replays Tier 1 visual_anchor in replay_strict with 0 LLM calls and generates report.html + timeline.json", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "deskqa-run-t1-"));
    const profileDir = path.join(tmpDir, "profile");
    try {
      const specPath = createTestSpec(tmpDir, profileDir);
      const scene = await renderScene({ x: 40, y: 48, w: 140, h: 44, label: "Primary" });
      const patchRel = getCachePatchRelPath("sample-suite", "click-primary");
      const crop = await cropVisualPatch(
        scene,
        { normX: 110 / 480, normY: 70 / 320, box: [36 / 480, 44 / 320, 184 / 480, 96 / 320] },
        path.resolve(tmpDir, patchRel)
      );

      writeLockCache(path.join(tmpDir, ".qa-cache", "sample-suite.lock.json"), {
        version: 2,
        suite: "sample-suite",
        updatedAt: new Date().toISOString(),
        steps: {
          "click-primary": {
            strategy: "visual_anchor",
            delivery: "background",
            anchor: {
              norm_x: 110 / 480,
              norm_y: 70 / 320,
              target_box: crop.target_box,
              patch_relpath: patchRel,
              recorded_window_size: { width: 480, height: 320 },
              match_threshold: 0.88,
            },
            updatedAt: new Date().toISOString(),
          },
        },
      });

      const clickSpy = vi.fn(async (input: ClickInput) => {
        expect(input.position.tag).toBe(ClickPosition_Tags.Coordinates);
        return {
          effect: ActionEffect.Confirmed,
          route: ActionRoute.SyntheticEvents,
        };
      });
      const driver = makeMockDriver(scene, clickSpy);

      const res = await runSuite(specPath, {
        mode: "strict",
        cwd: tmpDir,
        driver,
      });

      expect(res.summary.mode).toBe("replay_strict");
      expect(res.summary.status).toBe("passed");
      expect(res.summary.exit_code).toBe(0);
      expect(res.summary.llm_calls).toBe(0);
      expect(res.summary.tiers_used).toEqual(["visual_anchor"]);
      expect(res.summary.report_path).toBe(`.qa-runs/${res.summary.run_id}/report.html`);
      expect(fs.existsSync(path.join(res.runDir, "report.html"))).toBe(true);
      expect(fs.existsSync(path.join(res.runDir, "timeline.json"))).toBe(true);
      expect(fs.readFileSync(res.summaryPath, "utf8").length).toBeLessThanOrEqual(1800);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("escalates to Tier 2 visual_search when control shifts position (0 LLM calls)", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "deskqa-run-t2-"));
    const profileDir = path.join(tmpDir, "profile");
    try {
      const specPath = createTestSpec(tmpDir, profileDir);
      const originalScene = await renderScene({ x: 40, y: 48, w: 140, h: 44, label: "Primary" });
      const shiftedScene = await renderScene({ x: 220, y: 180, w: 140, h: 44, label: "Primary" });
      const patchRel = getCachePatchRelPath("sample-suite", "click-primary");
      const crop = await cropVisualPatch(
        originalScene,
        { normX: 110 / 480, normY: 70 / 320, box: [36 / 480, 44 / 320, 184 / 480, 96 / 320] },
        path.resolve(tmpDir, patchRel)
      );

      writeLockCache(path.join(tmpDir, ".qa-cache", "sample-suite.lock.json"), {
        version: 2,
        suite: "sample-suite",
        updatedAt: new Date().toISOString(),
        steps: {
          "click-primary": {
            strategy: "visual_anchor",
            delivery: "background",
            anchor: {
              norm_x: 110 / 480,
              norm_y: 70 / 320,
              target_box: crop.target_box,
              patch_relpath: patchRel,
              recorded_window_size: { width: 480, height: 320 },
              match_threshold: 0.88,
            },
            updatedAt: new Date().toISOString(),
          },
        },
      });

      const res = await runSuite(specPath, {
        mode: "replay_strict",
        cwd: tmpDir,
        driver: makeMockDriver(shiftedScene),
      });

      expect(res.summary.status).toBe("passed");
      expect(res.summary.llm_calls).toBe(0);
      expect(res.summary.tiers_used).toEqual(["visual_search"]);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("escalates to Tier 3 vlm_visual, emits v2 .patch.json with patch PNGs, and records v2 trace", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "deskqa-run-heal-"));
    const profileDir = path.join(tmpDir, "profile");
    try {
      const specPath = createTestSpec(tmpDir, profileDir);
      const originalScene = await renderScene({ x: 40, y: 48, w: 140, h: 44, label: "Primary" });
      const mutatedScene = await renderScene({
        x: 220,
        y: 180,
        w: 140,
        h: 44,
        label: "ZZZZZZ",
        fill: "#f6f4ef",
      });
      const patchRel = getCachePatchRelPath("sample-suite", "click-primary");
      const crop = await cropVisualPatch(
        originalScene,
        { normX: 110 / 480, normY: 70 / 320, box: [36 / 480, 44 / 320, 184 / 480, 96 / 320] },
        path.resolve(tmpDir, patchRel)
      );

      writeLockCache(path.join(tmpDir, ".qa-cache", "sample-suite.lock.json"), {
        version: 2,
        suite: "sample-suite",
        updatedAt: new Date().toISOString(),
        steps: {
          "click-primary": {
            strategy: "visual_anchor",
            delivery: "background",
            anchor: {
              norm_x: 110 / 480,
              norm_y: 70 / 320,
              target_box: crop.target_box,
              patch_relpath: patchRel,
              recorded_window_size: { width: 480, height: 320 },
              match_threshold: 0.88,
            },
            updatedAt: new Date().toISOString(),
          },
        },
      });

      let vlmIdx = 0;
      const vlmClient = new VlmClient({
        baseUrl: "http://127.0.0.1:8088/v1",
        model: "test-vlm",
        fetchFn: vi.fn(async () => {
          vlmIdx += 1;
          const content =
            vlmIdx === 1
              ? JSON.stringify({
                  norm_x: 290 / 480,
                  norm_y: 202 / 320,
                  target_box: [220 / 480, 180 / 320, 360 / 480, 224 / 320],
                  reasoning: "Healed to renamed control.",
                })
              : JSON.stringify({
                  has_bug: false,
                  bug_category: "none",
                  severity: "none",
                  evidence_box: null,
                  reasoning: "No visual defects.",
                });
          return new Response(
            JSON.stringify({ choices: [{ message: { content } }] }),
            { status: 200 }
          );
        }) as unknown as typeof fetch,
      });

      const res = await runSuite(specPath, {
        mode: "draft_patch",
        recordTrace: true,
        cwd: tmpDir,
        driver: makeMockDriver(mutatedScene),
        vlmClient,
      });

      expect(res.summary.status).toBe("passed");
      expect(res.summary.llm_calls).toBe(2);
      expect(res.summary.tiers_used).toEqual(["vlm_visual"]);
      expect(res.summary.patch_path).toBeTruthy();

      const patchDoc = JSON.parse(
        fs.readFileSync(path.join(tmpDir, res.summary.patch_path!), "utf8")
      ) as {
        version: number;
        status: string;
        patches: Array<{ new_patch_relpath: string; old_patch_relpath?: string }>;
      };
      expect(patchDoc.version).toBe(2);
      expect(patchDoc.status).toBe("pending");
      expect(
        fs.existsSync(path.resolve(tmpDir, patchDoc.patches[0]!.new_patch_relpath))
      ).toBe(true);
      expect(
        fs.existsSync(path.resolve(tmpDir, patchDoc.patches[0]!.old_patch_relpath!))
      ).toBe(true);

      const traceJsonPath = path.join(
        tmpDir,
        ".qa-traces",
        res.summary.run_id,
        "trace.json"
      );
      const trace = JSON.parse(fs.readFileSync(traceJsonPath, "utf8")) as {
        version: number;
        steps: Array<{ verified_by_assertions: boolean; pruned_ax_tree?: unknown }>;
      };
      expect(trace.version).toBe(2);
      expect(trace.steps[0]?.verified_by_assertions).toBe(true);
      expect(trace.steps[0]?.pruned_ax_tree).toBeUndefined();
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("forbids Tier 3 in replay_strict on visual miss and keeps llm_calls at 0", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "deskqa-run-miss-"));
    const profileDir = path.join(tmpDir, "profile");
    try {
      const specPath = createTestSpec(tmpDir, profileDir);
      const scene = await renderScene({ x: 40, y: 48, w: 140, h: 44, label: "Primary" });
      const res = await runSuite(specPath, {
        mode: "replay_strict",
        cwd: tmpDir,
        driver: makeMockDriver(scene),
      });

      expect(res.summary.status).toBe("failed");
      expect(res.summary.exit_code).toBe(1);
      expect(res.summary.llm_calls).toBe(0);
      expect(fs.existsSync(path.join(res.runDir, "report.html"))).toBe(true);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("fails closed on --vm lume when lume CLI is not installed", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "deskqa-lume-"));
    const profileDir = path.join(tmpDir, "profile");
    try {
      const specPath = createTestSpec(tmpDir, profileDir);
      await expect(
        runSuite(specPath, { vm: "lume", cwd: tmpDir })
      ).rejects.toThrow(/brew install trycua\/cli\/lume/);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("buildStepInstruction formats pure visual prompt without AX fields", () => {
    const instruction = buildStepInstruction({
      id: "click-primary",
      action: "click",
      prompt: "Primary button in top-left sidebar",
    });
    expect(instruction).toBe("Action: click | Primary button in top-left sidebar");
  });
});
