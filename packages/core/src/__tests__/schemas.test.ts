import { describe, expect, it } from "vitest";
import {
  GroundingActionSchema,
  LiveTraceRecordSchema,
  LockCacheSchema,
  PatchFileSchema,
  QaSpecSchema,
  RunSummarySchema,
  VisualBugTriageSchema,
  normalizeRunMode,
} from "../index.js";

describe("GroundingActionSchema (v2 pure vision)", () => {
  it("accepts valid pure-vision grounding with target_box", () => {
    const parsed = GroundingActionSchema.parse({
      norm_x: 0.25,
      norm_y: 0.4,
      target_box: [0.15, 0.35, 0.35, 0.45],
      reasoning: "Button matches target prompt visually.",
    });
    expect(parsed.norm_x).toBe(0.25);
    expect(parsed.norm_y).toBe(0.4);
    expect(parsed.target_box).toEqual([0.15, 0.35, 0.35, 0.45]);
  });

  it("accepts null target_box and boundary coords", () => {
    const parsed = GroundingActionSchema.parse({
      norm_x: 0,
      norm_y: 1,
      target_box: null,
      reasoning: "Pointed at corner control.",
    });
    expect(parsed.norm_x).toBe(0);
    expect(parsed.norm_y).toBe(1);
    expect(parsed.target_box).toBeNull();
  });

  it("rejects non-finite, out-of-range coords, and invalid target_box", () => {
    for (const bad of [
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.NEGATIVE_INFINITY,
      -0.01,
      1.01,
    ]) {
      expect(() =>
        GroundingActionSchema.parse({
          norm_x: bad,
          norm_y: 0.5,
          target_box: null,
          reasoning: "Bad norm_x",
        })
      ).toThrow();
      expect(() =>
        GroundingActionSchema.parse({
          norm_x: 0.5,
          norm_y: bad,
          target_box: null,
          reasoning: "Bad norm_y",
        })
      ).toThrow();
    }

    for (const badBox of [
      [0.5, 0.1, 0.5, 0.5],
      [0.6, 0.1, 0.4, 0.5],
      [0.1, 0.6, 0.5, 0.6],
      [0.1, 0.7, 0.5, 0.6],
      [-0.1, 0.1, 0.5, 0.5],
      [0.1, 0.1, 1.1, 0.5],
      [0.1, 0.2, 0.3],
    ]) {
      expect(() =>
        GroundingActionSchema.parse({
          norm_x: 0.5,
          norm_y: 0.5,
          target_box: badBox,
          reasoning: "Invalid target_box",
        })
      ).toThrow();
    }
  });

  it("rejects legacy AX keys, omitted keys, empty reasoning, and extra fields", () => {
    expect(() =>
      GroundingActionSchema.parse({
        strategy: "ax_index",
        ax_index: 1,
        norm_x: null,
        norm_y: null,
        reasoning: "Legacy AX format rejected.",
      })
    ).toThrow();

    expect(() =>
      GroundingActionSchema.parse({
        norm_x: 0.5,
        norm_y: 0.5,
        reasoning: "Missing target_box key.",
      })
    ).toThrow();

    expect(() =>
      GroundingActionSchema.parse({
        norm_x: 0.5,
        norm_y: 0.5,
        target_box: null,
        reasoning: "",
      })
    ).toThrow();

    expect(() =>
      GroundingActionSchema.parse({
        norm_x: 0.5,
        norm_y: 0.5,
        target_box: null,
        reasoning: "Valid reasoning",
        extra_field: true,
      })
    ).toThrow();
  });
});

describe("VisualBugTriageSchema", () => {
  it("accepts clean state and valid bug reports", () => {
    const clean = VisualBugTriageSchema.parse({
      has_bug: false,
      bug_category: "none",
      severity: "none",
      evidence_box: null,
      reasoning: "Layout and controls render cleanly.",
    });
    expect(clean.has_bug).toBe(false);

    const buggy = VisualBugTriageSchema.parse({
      has_bug: true,
      bug_category: "unexpected_error_dialog",
      severity: "blocker",
      evidence_box: [0.22, 0.3, 0.78, 0.68],
      reasoning: "Modal overlay blocks completion.",
    });
    expect(buggy.evidence_box).toEqual([0.22, 0.3, 0.78, 0.68]);
  });

  it("rejects invalid invariants, bad boxes, and extra keys", () => {
    expect(() =>
      VisualBugTriageSchema.parse({
        has_bug: false,
        bug_category: "text_overlap",
        severity: "none",
        evidence_box: null,
        reasoning: "Invalid",
      })
    ).toThrow();

    expect(() =>
      VisualBugTriageSchema.parse({
        has_bug: true,
        bug_category: "none",
        severity: "major",
        evidence_box: null,
        reasoning: "Invalid",
      })
    ).toThrow();

    expect(() =>
      VisualBugTriageSchema.parse({
        has_bug: true,
        bug_category: "text_overlap",
        severity: "minor",
        evidence_box: [0.6, 0.1, 0.4, 0.5],
        reasoning: "Inverted box",
      })
    ).toThrow();

    expect(() =>
      VisualBugTriageSchema.parse({
        has_bug: false,
        bug_category: "none",
        severity: "none",
        evidence_box: null,
        reasoning: "Clean",
        extra: 1,
      })
    ).toThrow();
  });
});

describe("normalizeRunMode & v2 Spec/Cache/Patch/Trace Schemas", () => {
  it("normalizes canonical and aliased run modes", () => {
    expect(normalizeRunMode("discover")).toBe("discover");
    expect(normalizeRunMode("replay_strict")).toBe("replay_strict");
    expect(normalizeRunMode("replay_with_heal")).toBe("replay_with_heal");
    expect(normalizeRunMode("auto_apply")).toBe("auto_apply");
    expect(normalizeRunMode("strict")).toBe("replay_strict");
    expect(normalizeRunMode("draft_patch")).toBe("replay_with_heal");
    expect(() => normalizeRunMode("unknown_mode")).toThrow(/Invalid run mode/);
  });

  it("validates a v2 visual QaSpec document", () => {
    const spec = QaSpecSchema.parse({
      version: 2,
      name: "sample-workflow",
      app: {
        command: "electron",
        args: ["./app", "--test-profile", "${TEST_PROFILE_DIR}"],
      },
      testProfile: {
        defaultDir: "/tmp/sample-profile",
      },
      steps: [
        {
          id: "step-1",
          action: "click",
          prompt: "Primary action button in the header",
          hint_box: [0.1, 0.2, 0.3, 0.3],
          match_threshold: 0.9,
          expect: {
            visualStableMs: 300,
            requireVisualChange: true,
          },
        },
      ],
      assertions: [
        {
          id: "out-exists",
          type: "file_exists",
          path: "${TEST_PROFILE_DIR}/output.dat",
        },
        {
          id: "out-size",
          type: "file_size_min_bytes",
          path: "${TEST_PROFILE_DIR}/output.dat",
          min_bytes: 512,
        },
        {
          id: "proc-ok",
          type: "process_alive",
          no_stderr_patterns: ["FATAL:"],
        },
        {
          id: "visual-ok",
          type: "visual_check",
        },
      ],
    });
    expect(spec.version).toBe(2);
    expect(spec.testProfile?.cleanBeforeRun).toBe(true);
    expect(spec.app.readinessTimeoutMs).toBe(10000);
  });

  it("validates v2 LockCache, PatchFile, RunSummary, and LiveTraceRecord", () => {
    const anchor = {
      norm_x: 0.2,
      norm_y: 0.3,
      target_box: [0.1, 0.25, 0.3, 0.35] as [number, number, number, number],
      patch_relpath: ".qa-cache/sample-workflow/patches/step-1.png",
      recorded_window_size: { width: 1024, height: 720 },
      match_threshold: 0.88,
    };

    const lock = LockCacheSchema.parse({
      version: 2,
      suite: "sample-workflow",
      updatedAt: "2026-12-29T02:10:00.000Z",
      steps: {
        "step-1": {
          strategy: "visual_anchor",
          delivery: "background",
          anchor,
          updatedAt: "2026-12-29T02:10:00.000Z",
        },
      },
    });
    expect(lock.steps["step-1"]?.strategy).toBe("visual_anchor");

    const patch = PatchFileSchema.parse({
      version: 2,
      run_id: "run-001",
      suite: "sample-workflow",
      cache_path: ".qa-cache/sample-workflow.lock.json",
      status: "pending",
      patches: [
        {
          step_id: "step-1",
          old_anchor: anchor,
          new_anchor: { ...anchor, norm_x: 0.25 },
          old_patch_relpath: ".qa-runs/run-001/patches/step-1-old.png",
          new_patch_relpath: ".qa-runs/run-001/patches/step-1-new.png",
          strategy: "vlm_visual",
          vlm_reasoning: "Matched updated button visually.",
        },
      ],
    });
    expect(patch.status).toBe("pending");

    const summary = RunSummarySchema.parse({
      run_id: "run-001",
      suite: "sample-workflow",
      mode: "replay_strict",
      status: "passed",
      exit_code: 0,
      duration_ms: 1200,
      llm_calls: 0,
      vlm_base_url: null,
      vlm_model: null,
      tiers_used: ["visual_anchor"],
      steps: [{ id: "step-1", tier: "visual_anchor", ok: true }],
      assertions: [{ id: "out-exists", type: "file_exists", ok: true, detail: "exists" }],
      visual_bug: null,
      patch_path: null,
      report_path: ".qa-runs/run-001/report.html",
    });
    expect(summary.report_path).toBe(".qa-runs/run-001/report.html");

    const trace = LiveTraceRecordSchema.parse({
      id: "live-run-001-step-1",
      task_type: "self_heal",
      template_id: "live_trace_replay",
      theme_id: "sample-workflow",
      screenshot_path: ".qa-traces/run-001/screenshots/step-1.png",
      instruction: "Click the primary action button",
      target_norm_box: [0.1, 0.25, 0.3, 0.35],
      grounding_action: {
        norm_x: 0.2,
        norm_y: 0.3,
        target_box: [0.1, 0.25, 0.3, 0.35],
        reasoning: "Exact button match visually.",
      },
      verified_by_assertions: true,
    });
    expect(trace.verified_by_assertions).toBe(true);
  });
});
