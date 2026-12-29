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

describe("GroundingActionSchema", () => {
  it("accepts a valid ax_index action", () => {
    const parsed = GroundingActionSchema.parse({
      strategy: "ax_index",
      ax_index: 12,
      norm_x: null,
      norm_y: null,
      reasoning: "Button at index 12 matches target role and label.",
    });
    expect(parsed.strategy).toBe("ax_index");
    expect(parsed.ax_index).toBe(12);
  });

  it("accepts a valid pixel action at boundary values", () => {
    const parsed = GroundingActionSchema.parse({
      strategy: "pixel",
      ax_index: null,
      norm_x: 0,
      norm_y: 1,
      reasoning: "Fallback coordinate inside control bounds.",
    });
    expect(parsed.strategy).toBe("pixel");
    expect(parsed.norm_x).toBe(0);
    expect(parsed.norm_y).toBe(1);
  });

  it("rejects ax_index strategy with null ax_index or non-null coords", () => {
    expect(() =>
      GroundingActionSchema.parse({
        strategy: "ax_index",
        ax_index: null,
        norm_x: null,
        norm_y: null,
        reasoning: "Missing index",
      })
    ).toThrow();

    expect(() =>
      GroundingActionSchema.parse({
        strategy: "ax_index",
        ax_index: 2,
        norm_x: 0.5,
        norm_y: null,
        reasoning: "norm_x should be null",
      })
    ).toThrow();

    expect(() =>
      GroundingActionSchema.parse({
        strategy: "ax_index",
        ax_index: 2,
        norm_x: null,
        norm_y: 0.5,
        reasoning: "norm_y should be null",
      })
    ).toThrow();

    expect(() =>
      GroundingActionSchema.parse({
        strategy: "ax_index",
        ax_index: -1,
        norm_x: null,
        norm_y: null,
        reasoning: "Negative index invalid",
      })
    ).toThrow();

    expect(() =>
      GroundingActionSchema.parse({
        strategy: "ax_index",
        ax_index: 1.5,
        norm_x: null,
        norm_y: null,
        reasoning: "Non-integer index invalid",
      })
    ).toThrow();
  });

  it("rejects pixel strategy with non-null ax_index or null/out-of-range/non-finite coords", () => {
    expect(() =>
      GroundingActionSchema.parse({
        strategy: "pixel",
        ax_index: 0,
        norm_x: 0.4,
        norm_y: 0.6,
        reasoning: "ax_index must be null",
      })
    ).toThrow();

    expect(() =>
      GroundingActionSchema.parse({
        strategy: "pixel",
        ax_index: null,
        norm_x: null,
        norm_y: 0.6,
        reasoning: "norm_x missing",
      })
    ).toThrow();

    for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, -0.01, 1.01]) {
      expect(() =>
        GroundingActionSchema.parse({
          strategy: "pixel",
          ax_index: null,
          norm_x: bad,
          norm_y: 0.5,
          reasoning: "Bad norm_x",
        })
      ).toThrow();

      expect(() =>
        GroundingActionSchema.parse({
          strategy: "pixel",
          ax_index: null,
          norm_x: 0.5,
          norm_y: bad,
          reasoning: "Bad norm_y",
        })
      ).toThrow();
    }
  });

  it("rejects omitted nullable keys on GroundingAction", () => {
    expect(() =>
      GroundingActionSchema.parse({
        strategy: "ax_index",
        ax_index: 12,
        reasoning: "Missing norm_x and norm_y keys.",
      })
    ).toThrow();

    expect(() =>
      GroundingActionSchema.parse({
        strategy: "ax_index",
        ax_index: 12,
        norm_x: null,
        reasoning: "Missing norm_y key.",
      })
    ).toThrow();

    expect(() =>
      GroundingActionSchema.parse({
        strategy: "pixel",
        norm_x: 0.25,
        norm_y: 0.75,
        reasoning: "Missing ax_index key.",
      })
    ).toThrow();
  });

  it("rejects empty reasoning and extra keys", () => {
    expect(() =>
      GroundingActionSchema.parse({
        strategy: "ax_index",
        ax_index: 0,
        norm_x: null,
        norm_y: null,
        reasoning: "",
      })
    ).toThrow();

    expect(() =>
      GroundingActionSchema.parse({
        strategy: "ax_index",
        ax_index: 0,
        norm_x: null,
        norm_y: null,
        reasoning: "Valid reasoning",
        extra_field: true,
      })
    ).toThrow();
  });
});

describe("VisualBugTriageSchema", () => {
  it("accepts a clean state with has_bug false", () => {
    const parsed = VisualBugTriageSchema.parse({
      has_bug: false,
      bug_category: "none",
      severity: "none",
      evidence_box: null,
      reasoning: "Layout and controls render cleanly with no defects.",
    });
    expect(parsed.has_bug).toBe(false);
    expect(parsed.evidence_box).toBeNull();
  });

  it("accepts a valid bug report with ordered evidence_box", () => {
    const parsed = VisualBugTriageSchema.parse({
      has_bug: true,
      bug_category: "unexpected_error_dialog",
      severity: "blocker",
      evidence_box: [0.22, 0.3, 0.78, 0.68],
      reasoning: "Modal overlay blocks completion.",
    });
    expect(parsed.has_bug).toBe(true);
    expect(parsed.evidence_box).toEqual([0.22, 0.3, 0.78, 0.68]);
  });

  it("accepts has_bug true with null evidence_box when global defect", () => {
    const parsed = VisualBugTriageSchema.parse({
      has_bug: true,
      bug_category: "broken_layout_blank",
      severity: "major",
      evidence_box: null,
      reasoning: "Entire main content area rendered blank.",
    });
    expect(parsed.evidence_box).toBeNull();
  });

  it("rejects has_bug false invariants when category, severity, or evidence_box is non-none/non-null", () => {
    expect(() =>
      VisualBugTriageSchema.parse({
        has_bug: false,
        bug_category: "text_overlap",
        severity: "none",
        evidence_box: null,
        reasoning: "Invalid bug_category for has_bug=false",
      })
    ).toThrow();

    expect(() =>
      VisualBugTriageSchema.parse({
        has_bug: false,
        bug_category: "none",
        severity: "minor",
        evidence_box: null,
        reasoning: "Invalid severity for has_bug=false",
      })
    ).toThrow();

    expect(() =>
      VisualBugTriageSchema.parse({
        has_bug: false,
        bug_category: "none",
        severity: "none",
        evidence_box: [0.1, 0.1, 0.2, 0.2],
        reasoning: "Invalid evidence_box for has_bug=false",
      })
    ).toThrow();
  });

  it("rejects has_bug true with none category or none severity", () => {
    expect(() =>
      VisualBugTriageSchema.parse({
        has_bug: true,
        bug_category: "none",
        severity: "major",
        evidence_box: null,
        reasoning: "Missing bug_category",
      })
    ).toThrow();

    expect(() =>
      VisualBugTriageSchema.parse({
        has_bug: true,
        bug_category: "clipped_modal",
        severity: "none",
        evidence_box: null,
        reasoning: "Missing severity",
      })
    ).toThrow();
  });

  it("rejects NaN, Infinity, inverted, degenerate, or out-of-range evidence_box", () => {
    const badBoxes: unknown[] = [
      [Number.NaN, 0.1, 0.5, 0.5],
      [0.1, Number.POSITIVE_INFINITY, 0.5, 0.5],
      [0.1, 0.1, Number.NEGATIVE_INFINITY, 0.5],
      [0.1, 0.1, 0.5, 1.2],
      [-0.1, 0.1, 0.5, 0.5],
      [0.5, 0.1, 0.5, 0.5], // x1 === x2
      [0.6, 0.1, 0.5, 0.5], // x1 > x2
      [0.1, 0.5, 0.5, 0.5], // y1 === y2
      [0.1, 0.6, 0.5, 0.5], // y1 > y2
      [0.1, 0.2, 0.3], // wrong length
    ];

    for (const box of badBoxes) {
      expect(() =>
        VisualBugTriageSchema.parse({
          has_bug: true,
          bug_category: "text_overlap",
          severity: "minor",
          evidence_box: box,
          reasoning: "Invalid box",
        })
      ).toThrow();
    }
  });

  it("rejects omitted nullable keys on VisualBugTriage", () => {
    expect(() =>
      VisualBugTriageSchema.parse({
        has_bug: false,
        bug_category: "none",
        severity: "none",
        reasoning: "Missing evidence_box key when has_bug is false.",
      })
    ).toThrow();

    expect(() =>
      VisualBugTriageSchema.parse({
        has_bug: true,
        bug_category: "broken_layout_blank",
        severity: "major",
        reasoning: "Missing evidence_box key when has_bug is true.",
      })
    ).toThrow();
  });

  it("rejects extra keys on VisualBugTriage", () => {
    expect(() =>
      VisualBugTriageSchema.parse({
        has_bug: false,
        bug_category: "none",
        severity: "none",
        evidence_box: null,
        reasoning: "Clean",
        unexpected: 123,
      })
    ).toThrow();
  });
});

describe("normalizeRunMode & Spec/Cache/Trace Schemas", () => {
  it("normalizes canonical and aliased run modes", () => {
    expect(normalizeRunMode("discover")).toBe("discover");
    expect(normalizeRunMode("replay_strict")).toBe("replay_strict");
    expect(normalizeRunMode("replay_with_heal")).toBe("replay_with_heal");
    expect(normalizeRunMode("auto_apply")).toBe("auto_apply");
    expect(normalizeRunMode("strict")).toBe("replay_strict");
    expect(normalizeRunMode("draft_patch")).toBe("replay_with_heal");
    expect(() => normalizeRunMode("unknown_mode")).toThrow(/Invalid run mode/);
  });

  it("validates a generic QaSpec document", () => {
    const spec = QaSpecSchema.parse({
      version: 1,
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
          target: {
            role: "AXButton",
            title: "Primary Action",
            identifier: "primary-btn",
            ancestor_roles: ["AXGroup", "AXWebArea"],
            sibling_index_hint: 0,
            description: "Triggers the primary action",
          },
          expect: {
            axStableMs: 300,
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
    expect(spec.testProfile?.cleanBeforeRun).toBe(true);
    expect(spec.app.readinessTimeoutMs).toBe(10000);
  });

  it("validates LockCache, PatchFile, RunSummary, and LiveTraceRecord", () => {
    const lock = LockCacheSchema.parse({
      version: 1,
      suite: "sample-workflow",
      updatedAt: "2026-12-28T02:10:00.000Z",
      steps: {
        "step-1": {
          strategy: "element_background",
          fingerprint: {
            identifier: "primary-btn",
            role: "AXButton",
            title: "Primary Action",
            ancestor_roles: ["AXGroup"],
            sibling_index_hint: 0,
          },
          pixelHint: { norm_x: 0.2, norm_y: 0.3 },
          updatedAt: "2026-12-28T02:10:00.000Z",
        },
      },
    });
    expect(lock.steps["step-1"]?.strategy).toBe("element_background");

    const patch = PatchFileSchema.parse({
      version: 1,
      run_id: "run-001",
      suite: "sample-workflow",
      cache_path: ".qa-cache/sample-workflow.lock.json",
      status: "pending",
      patches: [
        {
          step_id: "step-1",
          old_fingerprint: { role: "AXButton", title: "Primary Action" },
          new_fingerprint: { role: "AXButton", title: "Confirm Action" },
          new_pixel_hint: { norm_x: 0.25, norm_y: 0.35 },
          strategy: "element_background",
          vlm_reasoning: "Matched updated button title.",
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
      tiers_used: ["element_background"],
      steps: [{ id: "step-1", tier: "element_background", ok: true }],
      assertions: [{ id: "out-exists", type: "file_exists", ok: true, detail: "exists" }],
      visual_bug: null,
      patch_path: null,
    });
    expect(summary.llm_calls).toBe(0);
    expect(summary.exit_code).toBe(0);
    expect(summary.vlm_base_url).toBeNull();
    expect(summary.vlm_model).toBeNull();

    const vlmSummary = RunSummarySchema.parse({
      run_id: "run-002",
      suite: "sample-workflow",
      mode: "replay_with_heal",
      status: "failed",
      exit_code: 1,
      duration_ms: 1500,
      llm_calls: 1,
      vlm_base_url: "http://127.0.0.1:8088/v1",
      vlm_model: "mlx-community/Qwen3.5-2B-4bit",
      tiers_used: ["vlm_tier3"],
      steps: [{ id: "step-1", tier: "vlm_tier3", ok: true }],
      assertions: [{ id: "out-exists", type: "file_exists", ok: false, detail: "missing" }],
      visual_bug: null,
      patch_path: ".qa-runs/run-002/sample-workflow.patch.json",
    });
    expect(vlmSummary.exit_code).toBe(1);
    expect(vlmSummary.vlm_base_url).toBe("http://127.0.0.1:8088/v1");
    expect(vlmSummary.vlm_model).toBe("mlx-community/Qwen3.5-2B-4bit");

    // Rejects omitted required fields or invalid exit_code
    expect(() =>
      RunSummarySchema.parse({
        run_id: "run-003",
        suite: "sample-workflow",
        mode: "replay_strict",
        status: "passed",
        duration_ms: 100,
        llm_calls: 0,
        tiers_used: [],
        steps: [],
        assertions: [],
        visual_bug: null,
        patch_path: null,
      })
    ).toThrow();

    expect(() =>
      RunSummarySchema.parse({
        run_id: "run-004",
        suite: "sample-workflow",
        mode: "replay_strict",
        status: "failed",
        exit_code: -1,
        duration_ms: 100,
        llm_calls: 0,
        vlm_base_url: null,
        vlm_model: null,
        tiers_used: [],
        steps: [],
        assertions: [],
        visual_bug: null,
        patch_path: null,
      })
    ).toThrow();

    const trace = LiveTraceRecordSchema.parse({
      id: "live-run-001-step-1",
      task_type: "self_heal",
      template_id: "live_trace_replay",
      theme_id: "sample-workflow",
      screenshot_path: "/home/user/deskqa/.qa-traces/run-001/step-1.png",
      instruction: "Click the primary action button",
      pruned_ax_tree: "[0] AXButton 'Confirm Action'",
      grounding_action: {
        strategy: "ax_index",
        ax_index: 0,
        norm_x: null,
        norm_y: null,
        reasoning: "Exact button match at index 0.",
      },
      verified_by_assertions: true,
    });
    expect(trace.verified_by_assertions).toBe(true);
  });
});
