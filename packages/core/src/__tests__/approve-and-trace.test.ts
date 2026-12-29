import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import type { CuaDriverLike } from "@trycua/cua-driver";
import sharp from "sharp";
import {
  getCachePatchRelPath,
  readLockCache,
  writeLockCache,
} from "../cache/lock-cache.js";
import { approveHeal } from "../runner/approve.js";
import { authorTest, inspectFailure } from "../runner/mcp-helpers.js";
import { exportTraces } from "../trace/exporter.js";

describe("approveHeal & inspectFailure (v2 pure vision)", () => {
  it("copies healed patch PNG into .qa-cache, updates v2 lock cache, and inspects v2 report/timeline", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "deskqa-approve-"));
    try {
      const cacheRel = ".qa-cache/sample-suite.lock.json";
      const cacheAbs = path.join(tmpDir, cacheRel);
      const patchRel = getCachePatchRelPath("sample-suite", "click-primary");
      const oldAnchor = {
        norm_x: 0.1,
        norm_y: 0.2,
        target_box: [0.05, 0.15, 0.15, 0.25] as [number, number, number, number],
        patch_relpath: patchRel,
        recorded_window_size: { width: 480, height: 320 },
        match_threshold: 0.88,
      };
      const newAnchor = {
        ...oldAnchor,
        norm_x: 0.4,
        norm_y: 0.5,
        target_box: [0.35, 0.45, 0.45, 0.55] as [number, number, number, number],
      };

      writeLockCache(cacheAbs, {
        version: 2,
        suite: "sample-suite",
        updatedAt: "2026-12-29T00:00:00.000Z",
        steps: {
          "click-primary": {
            strategy: "visual_anchor",
            delivery: "background",
            anchor: oldAnchor,
            updatedAt: "2026-12-29T00:00:00.000Z",
          },
        },
      });

      const runId = "run-heal-001";
      const runDir = path.join(tmpDir, ".qa-runs", runId);
      fs.mkdirSync(path.join(runDir, "screenshots"), { recursive: true });
      fs.mkdirSync(path.join(runDir, "patches"), { recursive: true });

      const newPatchPng = await sharp({
        create: {
          width: 48,
          height: 32,
          channels: 4,
          background: { r: 29, g: 77, b: 114, alpha: 1 },
        },
      })
        .png()
        .toBuffer();
      const newPatchRel = `.qa-runs/${runId}/patches/click-primary-new.png`;
      fs.writeFileSync(path.join(tmpDir, newPatchRel), newPatchPng);
      fs.writeFileSync(
        path.join(runDir, "screenshots", "click-primary-healed.png"),
        newPatchPng
      );
      fs.writeFileSync(
        path.join(runDir, "report.html"),
        "<!doctype html><html><body>report</body></html>",
        "utf8"
      );
      fs.writeFileSync(
        path.join(runDir, "timeline.json"),
        JSON.stringify({
          version: 2,
          run_id: runId,
          suite: "sample-suite",
          mode: "replay_with_heal",
          steps: [],
        })
      );
      fs.writeFileSync(
        path.join(runDir, "summary.json"),
        JSON.stringify({
          run_id: runId,
          suite: "sample-suite",
          mode: "replay_with_heal",
          status: "passed",
          exit_code: 0,
          duration_ms: 420,
          llm_calls: 1,
          vlm_base_url: "http://127.0.0.1:8088/v1",
          vlm_model: "test-model",
          tiers_used: ["vlm_visual"],
          steps: [{ id: "click-primary", tier: "vlm_visual", ok: true }],
          assertions: [
            { id: "alive", type: "process_alive", ok: true, detail: "ok" },
          ],
          visual_bug: null,
          patch_path: `.qa-runs/${runId}/sample-suite.patch.json`,
          report_path: `.qa-runs/${runId}/report.html`,
        })
      );
      const patchPath = path.join(runDir, "sample-suite.patch.json");
      fs.writeFileSync(
        patchPath,
        JSON.stringify({
          version: 2,
          run_id: runId,
          suite: "sample-suite",
          cache_path: cacheRel,
          status: "pending",
          patches: [
            {
              step_id: "click-primary",
              old_anchor: oldAnchor,
              new_anchor: newAnchor,
              new_patch_relpath: newPatchRel,
              strategy: "vlm_visual",
              vlm_reasoning: "Matched shifted button visually.",
            },
          ],
        })
      );
      fs.writeFileSync(path.join(runDir, "app-stderr.log"), "line 1\nline 2\n", "utf8");

      await expect(approveHeal("../escape", tmpDir)).rejects.toThrow(/Invalid run_id/);
      await expect(inspectFailure("foo/bar", tmpDir)).rejects.toThrow(/Invalid run_id/);

      const inspection = await inspectFailure(runId, tmpDir);
      expect(inspection.summary.run_id).toBe(runId);
      expect(inspection.stderr_tail).toContain("line 2");
      expect(inspection.report_path).toBe(path.join(runDir, "report.html"));
      expect(inspection.timeline?.version).toBe(2);
      expect(inspection.screenshots).toHaveLength(1);
      expect(inspection.patch?.status).toBe("pending");

      const approved = await approveHeal(runId, tmpDir);
      expect(approved.patched_steps).toEqual(["click-primary"]);

      const updatedCache = readLockCache(cacheAbs);
      expect(updatedCache?.steps["click-primary"]?.anchor.norm_x).toBe(0.4);
      expect(fs.existsSync(path.resolve(tmpDir, patchRel))).toBe(true);
      expect(
        fs.readFileSync(path.resolve(tmpDir, patchRel)).equals(newPatchPng)
      ).toBe(true);

      const updatedPatch = JSON.parse(fs.readFileSync(patchPath, "utf8")) as {
        status: string;
      };
      expect(updatedPatch.status).toBe("approved");
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("normalizes legacy pre-upgrade v1 summary.json objects cleanly in inspectFailure", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "deskqa-legacy-inspect-"));
    try {
      const legacyId = "run-legacy-fail";
      const legacyDir = path.join(tmpDir, ".qa-runs", legacyId);
      fs.mkdirSync(legacyDir, { recursive: true });
      fs.writeFileSync(
        path.join(legacyDir, "summary.json"),
        JSON.stringify({
          run_id: legacyId,
          suite: "legacy-suite",
          mode: "replay_strict",
          status: "failed",
          duration_ms: 150,
          llm_calls: 0,
          tiers_used: [],
          steps: [{ id: "step-1", tier: "failed", ok: false }],
          assertions: [],
          visual_bug: null,
          patch_path: null,
        })
      );

      const res = await inspectFailure(legacyId, tmpDir);
      expect(res.summary.exit_code).toBe(1);
      expect(res.summary.vlm_base_url).toBeNull();
      expect(res.summary.vlm_model).toBeNull();
      expect(res.summary.report_path).toBeNull();
      expect(res.report_path).toBeNull();
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

describe("exportTraces (v2 pure vision)", () => {
  it("exports verified v2 steps, skips unverified and legacy v1 traces, and scrubs local paths", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "deskqa-trace-"));
    try {
      const username = os.userInfo().username;
      const homedir = os.homedir();

      const v2Dir = path.join(tmpDir, ".qa-traces", "run-v2");
      const v1Dir = path.join(tmpDir, ".qa-traces", "run-v1");
      fs.mkdirSync(v2Dir, { recursive: true });
      fs.mkdirSync(v1Dir, { recursive: true });

      fs.writeFileSync(
        path.join(v2Dir, "trace.json"),
        JSON.stringify({
          version: 2,
          run_id: "run-v2",
          suite: "Sample Suite",
          created_at: "2026-12-29T00:00:00.000Z",
          steps: [
            {
              step_id: "step-1",
              instruction: `Click open in ${homedir}/docs and /Users/SomeOtherDev/proj (owner ${username})`,
              screenshot_relpath: ".qa-traces/run-v2/screenshots/step-1.png",
              target_norm_box: [0.1, 0.2, 0.3, 0.4],
              grounding_action: {
                norm_x: 0.2,
                norm_y: 0.3,
                target_box: [0.1, 0.2, 0.3, 0.4],
                reasoning: `Matched button under ${homedir} for ${username}`,
              },
              verified_by_assertions: true,
            },
            {
              step_id: "step-unverified",
              instruction: "Skip me",
              screenshot_relpath: ".qa-traces/run-v2/screenshots/step-2.png",
              grounding_action: {
                norm_x: 0.2,
                norm_y: 0.3,
                target_box: null,
                reasoning: "Not verified",
              },
              verified_by_assertions: false,
            },
          ],
        })
      );

      fs.writeFileSync(
        path.join(v1Dir, "trace.json"),
        JSON.stringify({
          version: 1,
          run_id: "run-v1",
          suite: "Legacy",
          created_at: "2026-12-28T00:00:00.000Z",
          steps: [],
        })
      );

      const outPath = path.join(tmpDir, "datasets", "live_traces.jsonl");
      const res = await exportTraces({ outPath, cwd: tmpDir });
      expect(res.exported).toBe(1);
      expect(res.skipped).toBe(1);

      const lines = fs.readFileSync(outPath, "utf8").trim().split("\n");
      expect(lines).toHaveLength(1);
      const rec = JSON.parse(lines[0]!) as Record<string, unknown>;
      expect(rec["pruned_ax_tree"]).toBeUndefined();
      expect(rec["target_norm_box"]).toEqual([0.1, 0.2, 0.3, 0.4]);
      expect(String(rec["instruction"])).not.toContain(homedir);
      expect(String(rec["instruction"])).not.toContain("/Users/");
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

describe("authorTest (v2 pure vision)", () => {
  it("inspects target visually and emits v2 YAML with prompt steps", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "deskqa-author-"));
    try {
      const pngBuf = await sharp({
        create: {
          width: 480,
          height: 320,
          channels: 4,
          background: { r: 245, g: 245, b: 245, alpha: 1 },
        },
      })
        .png()
        .toBuffer();

      const mockDriver = {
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
              windowId: 55n,
              pid: 1,
              appName: "SampleApp",
              title: "Sample",
              bounds: { x: 0, y: 0, width: 480, height: 320 },
              isOnScreen: true,
              layer: 0,
            },
          ],
        })),
        getWindowState: vi.fn(async (input: { pid: number; windowId: bigint }) => ({
          pid: input.pid,
          windowId: input.windowId,
          snapshotId: "snap-1",
          appName: "SampleApp",
          windowTitle: "Sample",
          images: [{ mimeType: "image/png", dataBase64: pngBuf.toString("base64") }],
          screenshotWidth: 480,
          screenshotHeight: 320,
          elements: [],
        })),
      } as unknown as CuaDriverLike;

      const outYaml = path.join(tmpDir, "generated.qa.yaml");
      const res = await authorTest({
        appPath: process.execPath,
        name: "authored-sample",
        prompts: ["Click the primary button"],
        outputPath: outYaml,
        cwd: tmpDir,
        driver: mockDriver,
      });

      expect(res.spec.version).toBe(2);
      expect(res.spec.steps[0]?.prompt).toBe("Click the primary button");
      expect(fs.existsSync(outYaml)).toBe(true);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
