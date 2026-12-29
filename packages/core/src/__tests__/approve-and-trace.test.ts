import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import type { CuaDriverLike } from "@trycua/cua-driver";
import sharp from "sharp";
import { readLockCache, writeLockCache } from "../cache/lock-cache.js";
import { approveHeal } from "../runner/approve.js";
import { authorTest, inspectFailure } from "../runner/mcp-helpers.js";
import { exportTraces } from "../trace/exporter.js";

describe("approveHeal & inspectFailure", () => {
  it("applies pending patch to lock cache, marks patch approved, and inspects failure bundle", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "deskqa-approve-"));
    try {
      const cacheRel = ".qa-cache/sample-suite.lock.json";
      const cacheAbs = path.join(tmpDir, cacheRel);
      writeLockCache(cacheAbs, {
        version: 1,
        suite: "sample-suite",
        updatedAt: "2026-12-28T00:00:00.000Z",
        steps: {
          "click-primary": {
            strategy: "element_background",
            fingerprint: {
              identifier: "old-btn",
              role: "AXButton",
              title: "Old Label",
              ancestor_roles: ["AXGroup"],
              sibling_index_hint: 0,
            },
            pixelHint: { norm_x: 0.1, norm_y: 0.2 },
            updatedAt: "2026-12-28T00:00:00.000Z",
          },
        },
      });

      const runId = "run-heal-001";
      const runDir = path.join(tmpDir, ".qa-runs", runId);
      fs.mkdirSync(path.join(runDir, "screenshots"), { recursive: true });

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
          tiers_used: ["vlm_tier3"],
          steps: [{ id: "click-primary", tier: "vlm_tier3", ok: true }],
          assertions: [
            { id: "alive", type: "process_alive", ok: true, detail: "ok" },
          ],
          visual_bug: null,
          patch_path: `.qa-runs/${runId}/sample-suite.patch.json`,
        })
      );

      const patchPath = path.join(runDir, "sample-suite.patch.json");
      fs.writeFileSync(
        patchPath,
        JSON.stringify({
          version: 1,
          run_id: runId,
          suite: "sample-suite",
          cache_path: cacheRel,
          status: "pending",
          patches: [
            {
              step_id: "click-primary",
              old_fingerprint: {
                identifier: "old-btn",
                role: "AXButton",
                title: "Old Label",
                ancestor_roles: ["AXGroup"],
                sibling_index_hint: 0,
              },
              new_fingerprint: {
                identifier: "new-btn",
                role: "AXButton",
                title: "New Label",
                ancestor_roles: ["AXGroup"],
                sibling_index_hint: 1,
              },
              new_pixel_hint: { norm_x: 0.3, norm_y: 0.4 },
              strategy: "element_background",
              vlm_reasoning: "Matched updated button.",
            },
          ],
        })
      );

      fs.writeFileSync(
        path.join(runDir, "app-stderr.log"),
        "line 1\nline 2\n",
        "utf8"
      );
      fs.writeFileSync(
        path.join(runDir, "ax-snapshot-click-primary.json"),
        JSON.stringify({ step_id: "click-primary", elements: [] })
      );
      const dummyPng = await sharp({
        create: {
          width: 100,
          height: 80,
          channels: 4,
          background: { r: 0, g: 0, b: 0, alpha: 1 },
        },
      })
        .png()
        .toBuffer();
      fs.writeFileSync(
        path.join(runDir, "screenshots", "click-primary-healed.png"),
        dummyPng
      );

      // Reject path traversal
      await expect(approveHeal("../escape", tmpDir)).rejects.toThrow(
        /Invalid run_id/
      );
      await expect(inspectFailure("foo/bar", tmpDir)).rejects.toThrow(
        /Invalid run_id/
      );

      const inspection = await inspectFailure(runId, tmpDir);
      expect(inspection.summary.run_id).toBe(runId);
      expect(inspection.stderr_tail).toContain("line 2");
      expect(inspection.ax_snapshots).toHaveLength(1);
      expect(inspection.screenshots).toHaveLength(1);
      expect(inspection.patch?.status).toBe("pending");

      const approved = await approveHeal(runId, tmpDir);
      expect(approved.patched_steps).toEqual(["click-primary"]);

      const updatedCache = readLockCache(cacheAbs);
      expect(updatedCache?.steps["click-primary"]?.fingerprint?.identifier).toBe(
        "new-btn"
      );
      expect(updatedCache?.steps["click-primary"]?.fingerprint?.title).toBe(
        "New Label"
      );

      const updatedPatch = JSON.parse(fs.readFileSync(patchPath, "utf8")) as {
        status: string;
      };
      expect(updatedPatch.status).toBe("approved");
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("normalizes legacy pre-upgrade summary.json objects in inspectFailure", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "deskqa-legacy-inspect-"));
    try {
      const passedRunId = "run-legacy-pass";
      const passedDir = path.join(tmpDir, ".qa-runs", passedRunId);
      fs.mkdirSync(passedDir, { recursive: true });
      fs.writeFileSync(
        path.join(passedDir, "summary.json"),
        JSON.stringify({
          run_id: passedRunId,
          suite: "legacy-suite",
          mode: "replay_strict",
          status: "passed",
          duration_ms: 100,
          llm_calls: 0,
          tiers_used: ["element_background"],
          steps: [{ id: "step-1", tier: "element_background", ok: true }],
          assertions: [],
          visual_bug: null,
          patch_path: null,
        })
      );

      const failedRunId = "run-legacy-fail";
      const failedDir = path.join(tmpDir, ".qa-runs", failedRunId);
      fs.mkdirSync(failedDir, { recursive: true });
      fs.writeFileSync(
        path.join(failedDir, "summary.json"),
        JSON.stringify({
          run_id: failedRunId,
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

      const passedInspect = await inspectFailure(passedRunId, tmpDir);
      expect(passedInspect.summary.exit_code).toBe(0);
      expect(passedInspect.summary.vlm_base_url).toBeNull();
      expect(passedInspect.summary.vlm_model).toBeNull();

      const failedInspect = await inspectFailure(failedRunId, tmpDir);
      expect(failedInspect.summary.exit_code).toBe(1);
      expect(failedInspect.summary.vlm_base_url).toBeNull();
      expect(failedInspect.summary.vlm_model).toBeNull();
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

describe("exportTraces", () => {
  it("exports only verified_by_assertions=true steps and scrubs username/homedir/Users paths", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "deskqa-trace-"));
    try {
      const username = os.userInfo().username;
      const homedir = os.homedir();

      const verifiedRunDir = path.join(tmpDir, ".qa-traces", "run-ok");
      const failedRunDir = path.join(tmpDir, ".qa-traces", "run-fail");
      fs.mkdirSync(verifiedRunDir, { recursive: true });
      fs.mkdirSync(failedRunDir, { recursive: true });

      fs.writeFileSync(
        path.join(verifiedRunDir, "trace.json"),
        JSON.stringify({
          version: 1,
          run_id: "run-ok",
          suite: "Sample Suite",
          created_at: "2026-12-28T00:00:00.000Z",
          steps: [
            {
              step_id: "step-1",
              instruction: `Click open in ${homedir}/docs and /Users/SomeOtherDev/proj (owner ${username})`,
              pruned_ax_tree: `[0] AXButton "Open ${homedir}/file.txt" user=${username}`,
              screenshot_relpath: ".qa-traces/run-ok/screenshots/step-1.png",
              grounding_action: {
                strategy: "ax_index",
                ax_index: 0,
                norm_x: null,
                norm_y: null,
                reasoning: `Matched button under ${homedir} for ${username}`,
              },
              verified_by_assertions: true,
            },
            {
              step_id: "step-unverified",
              instruction: "Should be skipped",
              pruned_ax_tree: '[1] AXButton "Skip"',
              screenshot_relpath: ".qa-traces/run-ok/screenshots/step-unverified.png",
              grounding_action: {
                strategy: "ax_index",
                ax_index: 1,
                norm_x: null,
                norm_y: null,
                reasoning: "Not verified",
              },
              verified_by_assertions: false,
            },
          ],
        })
      );

      fs.writeFileSync(
        path.join(failedRunDir, "trace.json"),
        JSON.stringify({
          version: 1,
          run_id: "run-fail",
          suite: "Sample Suite",
          created_at: "2026-12-28T00:01:00.000Z",
          steps: [
            {
              step_id: "step-bad",
              instruction: "Failed assertions must be skipped",
              pruned_ax_tree: '[0] AXButton "Bad"',
              screenshot_relpath: ".qa-traces/run-fail/screenshots/step-bad.png",
              grounding_action: {
                strategy: "ax_index",
                ax_index: 0,
                norm_x: null,
                norm_y: null,
                reasoning: "Should not export",
              },
              verified_by_assertions: false,
            },
          ],
        })
      );

      const outPath = path.join(tmpDir, "datasets", "live_traces.jsonl");
      const res = await exportTraces({ outPath, cwd: tmpDir });

      expect(res.exported).toBe(1);
      expect(res.skipped).toBe(2);

      const lines = fs
        .readFileSync(outPath, "utf8")
        .trim()
        .split("\n")
        .filter(Boolean);
      expect(lines).toHaveLength(1);

      const rec = JSON.parse(lines[0]!) as {
        id: string;
        screenshot_path: string;
        instruction: string;
        pruned_ax_tree: string;
        grounding_action: { reasoning: string };
        verified_by_assertions: boolean;
      };
      expect(rec.id).toBe("live-run-ok-step-1");
      expect(rec.screenshot_path).toBe(".qa-traces/run-ok/screenshots/step-1.png");
      expect(rec.verified_by_assertions).toBe(true);
      expect(rec.instruction).not.toContain(homedir);
      expect(rec.instruction).not.toContain("/Users/");
      expect(rec.pruned_ax_tree).not.toContain(homedir);
      expect(rec.grounding_action.reasoning).not.toContain(homedir);
      if (username.length >= 2 && username !== "user") {
        expect(rec.instruction).not.toContain(username);
        expect(rec.pruned_ax_tree).not.toContain(username);
        expect(rec.grounding_action.reasoning).not.toContain(username);
      }
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

describe("authorTest", () => {
  it("inspects target via driver and outputs valid QaSpec YAML", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "deskqa-author-"));
    try {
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
              bounds: { x: 0, y: 0, width: 600, height: 400 },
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
          images: [],
          elements: [
            {
              elementIndex: 0n,
              role: "AXButton",
              depth: 1,
              elementToken: "s1:0",
              automationId: "start-btn",
              label: "Start",
              enabled: true,
            },
          ],
        })),
      } as unknown as CuaDriverLike;

      const outYaml = path.join(tmpDir, "generated.qa.yaml");
      const res = await authorTest({
        appPath: process.execPath,
        name: "authored-sample",
        outputPath: outYaml,
        cwd: tmpDir,
        driver: mockDriver,
      });

      expect(res.spec.name).toBe("authored-sample");
      expect(res.spec.steps[0]?.target?.identifier).toBe("start-btn");
      expect(fs.existsSync(outYaml)).toBe(true);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
