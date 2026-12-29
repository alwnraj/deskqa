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
  type WindowStateOutput,
} from "@trycua/cua-driver";
import sharp from "sharp";
import { writeLockCache } from "../cache/lock-cache.js";
import {
  buildStepInstruction,
  fitCompactSummary,
  runSuite,
} from "../runner/run-suite.js";
import { RunSummarySchema } from "../schema/cache.js";
import { VlmClient } from "../vlm/client.js";

function createTestSpec(dir: string, profileDir: string): string {
  const outFile = path.join(profileDir, "artifact.txt");
  const specPath = path.join(dir, "sample.qa.yaml");
  const script = `const fs = require("fs"); fs.mkdirSync(${JSON.stringify(profileDir)}, { recursive: true }); fs.writeFileSync(${JSON.stringify(outFile)}, "x".repeat(2048)); setInterval(() => {}, 1000);`;

  const yamlText = `version: 1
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
    target:
      role: AXButton
      title: Primary Action
      identifier: primary-btn
      ancestor_roles: [AXGroup]
      sibling_index_hint: 0
      description: "Primary button"
    expect:
      axStableMs: 50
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

async function makeMockDriverWithWindow(
  elements: WindowStateOutput["elements"],
  clickSpy?: ReturnType<typeof vi.fn>
): Promise<{ driver: CuaDriverLike; screenshotCalls: number[] }> {
  const pngBuf = await sharp({
    create: {
      width: 400,
      height: 300,
      channels: 4,
      background: { r: 240, g: 240, b: 240, alpha: 1 },
    },
  })
    .png()
    .toBuffer();

  const screenshotCalls: number[] = [];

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
          windowId: 77n,
          pid: 1,
          appName: "SampleApp",
          title: "Sample",
          bounds: { x: 0, y: 0, width: 400, height: 300 },
          isOnScreen: true,
          layer: 0,
        },
      ],
    })),
    getWindowState: vi.fn(async (input: GetWindowStateInput) => {
      screenshotCalls.push(input.includeScreenshot ? 1 : 0);
      return {
        pid: input.pid,
        windowId: input.windowId,
        snapshotId: "snap-1",
        appName: "SampleApp",
        windowTitle: "Sample",
        windowBounds: { x: 0, y: 0, width: 400, height: 300 },
        images: input.includeScreenshot
          ? [{ mimeType: "image/png", dataBase64: pngBuf.toString("base64") }]
          : [],
        screenshotWidth: input.includeScreenshot ? 400 : undefined,
        screenshotHeight: input.includeScreenshot ? 300 : undefined,
        elements,
      };
    }),
    click:
      clickSpy ??
      vi.fn(async () => ({
        effect: ActionEffect.Confirmed,
        route: ActionRoute.Accessibility,
      })),
  } as unknown as CuaDriverLike;

  return { driver, screenshotCalls };
}

describe("runSuite", () => {
  it("replays Tier 1 in replay_strict with 0 LLM calls, 0 screenshots, and compact summary.json", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "deskqa-run-t1-"));
    const profileDir = path.join(tmpDir, "profile");
    try {
      const specPath = createTestSpec(tmpDir, profileDir);
      writeLockCache(path.join(tmpDir, ".qa-cache", "sample-suite.lock.json"), {
        version: 1,
        suite: "sample-suite",
        updatedAt: new Date().toISOString(),
        steps: {
          "click-primary": {
            strategy: "element_background",
            fingerprint: {
              identifier: "primary-btn",
              role: "AXButton",
              title: "Primary Action",
              ancestor_roles: ["AXGroup"],
              sibling_index_hint: 0,
            },
            pixelHint: { norm_x: 0.2, norm_y: 0.2 },
            updatedAt: new Date().toISOString(),
          },
        },
      });

      const { driver, screenshotCalls } = await makeMockDriverWithWindow([
        {
          elementIndex: 0n,
          role: "AXGroup",
          depth: 0,
        },
        {
          elementIndex: 1n,
          role: "AXButton",
          depth: 1,
          parentIndex: 0n,
          elementToken: "s1:1",
          automationId: "primary-btn",
          label: "Primary Action",
          frame: { x: 40, y: 40, w: 80, h: 30 },
        },
      ]);

      // Pass a pre-resolved VlmClient to verify 0-call runs never leak stale VLM metadata
      const preResolvedVlm = new VlmClient({
        baseUrl: "http://127.0.0.1:8088/v1",
        model: "stale-model",
        fetchFn: vi.fn(async () => {
          return new Response(
            JSON.stringify({
              choices: [
                {
                  message: {
                    content:
                      '{"has_bug":false,"bug_category":"none","severity":"none","evidence_box":null,"reasoning":"clean"}',
                  },
                },
              ],
            }),
            { status: 200 }
          );
        }) as unknown as typeof fetch,
      });
      await preResolvedVlm.resolveEndpointAndModel();

      const res = await runSuite(specPath, {
        mode: "strict",
        cwd: tmpDir,
        driver,
        vlmClient: preResolvedVlm,
      });

      expect(res.summary.mode).toBe("replay_strict");
      expect(res.summary.status).toBe("passed");
      expect(res.summary.exit_code).toBe(0);
      expect(res.summary.llm_calls).toBe(0);
      expect(res.summary.vlm_base_url).toBeNull();
      expect(res.summary.vlm_model).toBeNull();
      expect(res.summary.tiers_used).toEqual(["element_background"]);
      expect(screenshotCalls.every((flag) => flag === 0)).toBe(true);
      expect(
        fs.readFileSync(res.summaryPath, "utf8").length
      ).toBeLessThanOrEqual(1800);

      const events = fs
        .readFileSync(path.join(res.runDir, "events.ndjson"), "utf8")
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line) as Record<string, unknown>);
      const finishedEvent = events.find((e) => e["type"] === "run_finished");
      expect(finishedEvent).toMatchObject({
        type: "run_finished",
        status: "passed",
        exit_code: 0,
        llm_calls: 0,
        vlm_base_url: null,
        vlm_model: null,
      });
      expect(events.some((e) => e["type"] === "vlm_call")).toBe(false);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("enforces Tier-2 false-pass guard and emits .patch.json via Tier 3 in replay_with_heal", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "deskqa-run-heal-"));
    const profileDir = path.join(tmpDir, "profile");
    try {
      const specPath = createTestSpec(tmpDir, profileDir);
      writeLockCache(path.join(tmpDir, ".qa-cache", "sample-suite.lock.json"), {
        version: 1,
        suite: "sample-suite",
        updatedAt: new Date().toISOString(),
        steps: {
          "click-primary": {
            strategy: "element_background",
            fingerprint: {
              identifier: "primary-btn",
              role: "AXButton",
              title: "Primary Action",
              ancestor_roles: ["AXGroup"],
              sibling_index_hint: 0,
            },
            pixelHint: { norm_x: 0.2, norm_y: 0.2 },
            updatedAt: new Date().toISOString(),
          },
        },
      });

      const clickSpy = vi.fn(async (input: ClickInput) => {
        // Must NEVER use Tier-2 CapturedCoordinates when cached AX fingerprint missed
        expect(input.position.tag).toBe(ClickPosition_Tags.Element);
        return {
          effect: ActionEffect.Confirmed,
          route: ActionRoute.Accessibility,
        };
      });

      const { driver } = await makeMockDriverWithWindow(
        [
          { elementIndex: 0n, role: "AXGroup", depth: 0 },
          {
            elementIndex: 1n,
            role: "AXButton",
            depth: 1,
            parentIndex: 0n,
            elementToken: "s1:1",
            automationId: "renamed-btn",
            label: "Confirm Action",
            frame: { x: 100, y: 120, w: 90, h: 32 },
          },
        ],
        clickSpy
      );

      let vlmIdx = 0;
      const vlmClient = new VlmClient({
        baseUrl: "http://127.0.0.1:8088/v1",
        model: "test-vlm",
        fetchFn: vi.fn(async () => {
          vlmIdx += 1;
          const content =
            vlmIdx === 1
              ? JSON.stringify({
                  strategy: "ax_index",
                  ax_index: 0,
                  norm_x: null,
                  norm_y: null,
                  reasoning: "Healed to renamed Confirm Action button.",
                })
              : JSON.stringify({
                  has_bug: false,
                  bug_category: "none",
                  severity: "none",
                  evidence_box: null,
                  reasoning: "No visual bugs.",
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
        driver,
        vlmClient,
      });

      expect(res.summary.mode).toBe("replay_with_heal");
      expect(res.summary.status).toBe("passed");
      expect(res.summary.exit_code).toBe(0);
      expect(res.summary.llm_calls).toBe(2);
      expect(res.summary.vlm_base_url).toBe("http://127.0.0.1:8088/v1");
      expect(res.summary.vlm_model).toBe("test-vlm");
      expect(res.summary.tiers_used).toEqual(["vlm_tier3"]);

      const events = fs
        .readFileSync(path.join(res.runDir, "events.ndjson"), "utf8")
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line) as Record<string, unknown>);
      const vlmCalls = events.filter((e) => e["type"] === "vlm_call");
      expect(vlmCalls).toHaveLength(2);
      expect(vlmCalls[0]).toMatchObject({
        type: "vlm_call",
        purpose: "grounding",
        step_id: "click-primary",
        ok: true,
        vlm_base_url: "http://127.0.0.1:8088/v1",
        vlm_model: "test-vlm",
      });
      expect(vlmCalls[1]).toMatchObject({
        type: "vlm_call",
        purpose: "visual_check",
        assertion_id: "visual-ok",
        ok: true,
        vlm_base_url: "http://127.0.0.1:8088/v1",
        vlm_model: "test-vlm",
      });
      expect(events.find((e) => e["type"] === "run_finished")).toMatchObject({
        type: "run_finished",
        status: "passed",
        exit_code: 0,
        llm_calls: 2,
        vlm_base_url: "http://127.0.0.1:8088/v1",
        vlm_model: "test-vlm",
      });
      expect(res.summary.patch_path).toBeTruthy();
      expect(
        fs.existsSync(
          path.join(res.runDir, "screenshots", "click-primary-healed.png")
        )
      ).toBe(true);
      expect(
        fs.existsSync(
          path.join(
            tmpDir,
            ".qa-traces",
            res.summary.run_id,
            "screenshots",
            "click-primary.png"
          )
        )
      ).toBe(true);
      const traceJsonPath = path.join(
        tmpDir,
        ".qa-traces",
        res.summary.run_id,
        "trace.json"
      );
      expect(fs.existsSync(traceJsonPath)).toBe(true);
      const traceBundle = JSON.parse(fs.readFileSync(traceJsonPath, "utf8")) as {
        steps: Array<{ verified_by_assertions: boolean }>;
      };
      expect(traceBundle.steps[0]?.verified_by_assertions).toBe(true);
      const patchFile = path.join(tmpDir, res.summary.patch_path!);
      expect(fs.existsSync(patchFile)).toBe(true);
      const patchData = JSON.parse(fs.readFileSync(patchFile, "utf8")) as {
        status: string;
        patches: Array<{ new_fingerprint?: { identifier?: string } }>;
      };
      expect(patchData.status).toBe("pending");
      expect(patchData.patches[0]?.new_fingerprint?.identifier).toBe("renamed-btn");
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("forbids Tier 3 in replay_strict when Tier 1 misses and keeps llm_calls at 0", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "deskqa-run-strict-miss-"));
    const profileDir = path.join(tmpDir, "profile");
    try {
      const specPath = createTestSpec(tmpDir, profileDir);
      const { driver } = await makeMockDriverWithWindow([
        {
          elementIndex: 0n,
          role: "AXButton",
          depth: 0,
          elementToken: "s1:0",
          label: "Unrelated",
        },
      ]);

      const res = await runSuite(specPath, {
        mode: "replay_strict",
        cwd: tmpDir,
        driver,
      });

      expect(res.summary.status).toBe("failed");
      expect(res.summary.exit_code).toBe(1);
      expect(res.summary.llm_calls).toBe(0);
      expect(res.summary.vlm_base_url).toBeNull();
      expect(res.summary.vlm_model).toBeNull();
      expect(res.summary.steps[0]?.ok).toBe(false);
      expect(
        fs.existsSync(path.join(res.runDir, "ax-snapshot-click-primary.json"))
      ).toBe(true);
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

  it("buildStepInstruction preserves role, title, identifier, description, and missed fingerprint", () => {
    const instruction = buildStepInstruction(
      {
        id: "click-primary",
        action: "click",
        target: {
          role: "AXButton",
          title: "Primary Action",
          identifier: "primary-btn",
          description: "Sidebar button that opens a blank item",
        },
      },
      {
        role: "AXButton",
        title: "Old Action",
        identifier: "old-btn",
        ancestor_roles: ["AXGroup"],
      }
    );

    expect(instruction).toContain("Action: click");
    expect(instruction).toContain("role=AXButton");
    expect(instruction).toContain('title="Primary Action"');
    expect(instruction).toContain("identifier=primary-btn");
    expect(instruction).toContain(
      'description="Sidebar button that opens a blank item"'
    );
    expect(instruction).toContain("previous_target=");
    expect(instruction).toContain('title="Old Action"');
    expect(instruction).toContain("identifier=old-btn");
    expect(instruction).toContain("ancestors=AXGroup");
  });

  it("records failed vlm_call metadata for HTTP errors vs unreachable auto-discovery", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "deskqa-run-vlm-fail-"));
    const profileDir = path.join(tmpDir, "profile");
    const prevBase = process.env["DESKQA_VLM_BASE_URL"];
    delete process.env["DESKQA_VLM_BASE_URL"];
    try {
      const specPath = createTestSpec(tmpDir, profileDir);
      const { driver } = await makeMockDriverWithWindow([
        {
          elementIndex: 0n,
          role: "AXButton",
          depth: 0,
          elementToken: "s1:0",
          label: "Primary Action",
        },
      ]);

      // Case 1: Reachable VLM endpoint resolves /models, then fails HTTP 500 on /chat/completions
      const httpErrVlm = new VlmClient({
        baseUrl: "http://127.0.0.1:8088/v1",
        fetchFn: vi.fn(async (url: string | URL | Request) => {
          if (String(url).endsWith("/models")) {
            return new Response(
              JSON.stringify({ data: [{ id: "resolved-test-model", loaded: true }] }),
              { status: 200 }
            );
          }
          return new Response("boom", { status: 500 });
        }) as unknown as typeof fetch,
      });

      const httpErrRes = await runSuite(specPath, {
        mode: "discover",
        cwd: tmpDir,
        driver,
        vlmClient: httpErrVlm,
      });
      expect(httpErrRes.summary.status).toBe("failed");
      expect(httpErrRes.summary.exit_code).toBe(1);
      expect(httpErrRes.summary.llm_calls).toBe(2);
      expect(httpErrRes.summary.vlm_base_url).toBe("http://127.0.0.1:8088/v1");
      expect(httpErrRes.summary.vlm_model).toBe("resolved-test-model");

      const httpErrEvents = fs
        .readFileSync(path.join(httpErrRes.runDir, "events.ndjson"), "utf8")
        .trim()
        .split("\n")
        .map((l) => JSON.parse(l) as Record<string, unknown>);
      const errVlmCalls = httpErrEvents.filter((e) => e["type"] === "vlm_call");
      expect(errVlmCalls).toHaveLength(2);
      expect(errVlmCalls[0]).toMatchObject({
        type: "vlm_call",
        purpose: "grounding",
        step_id: "click-primary",
        ok: false,
        vlm_base_url: "http://127.0.0.1:8088/v1",
        vlm_model: "resolved-test-model",
      });
      expect(errVlmCalls[1]).toMatchObject({
        type: "vlm_call",
        purpose: "visual_check",
        assertion_id: "visual-ok",
        ok: false,
        vlm_base_url: "http://127.0.0.1:8088/v1",
        vlm_model: "resolved-test-model",
      });

      // Case 2: Unreachable auto-discovery leaves vlm_base_url and vlm_model null
      const unreachableVlm = new VlmClient({
        fetchFn: vi.fn(async () => {
          throw new Error("ECONNREFUSED");
        }) as unknown as typeof fetch,
      });
      const unreachableRes = await runSuite(specPath, {
        mode: "discover",
        cwd: tmpDir,
        driver,
        vlmClient: unreachableVlm,
      });
      expect(unreachableRes.summary.status).toBe("failed");
      expect(unreachableRes.summary.exit_code).toBe(1);
      expect(unreachableRes.summary.vlm_base_url).toBeNull();
      expect(unreachableRes.summary.vlm_model).toBeNull();

      const unreachableEvents = fs
        .readFileSync(path.join(unreachableRes.runDir, "events.ndjson"), "utf8")
        .trim()
        .split("\n")
        .map((l) => JSON.parse(l) as Record<string, unknown>);
      const unreachableCalls = unreachableEvents.filter(
        (e) => e["type"] === "vlm_call"
      );
      expect(unreachableCalls[0]).toMatchObject({
        type: "vlm_call",
        purpose: "grounding",
        ok: false,
        vlm_base_url: null,
        vlm_model: null,
      });
    } finally {
      if (prevBase !== undefined) {
        process.env["DESKQA_VLM_BASE_URL"] = prevBase;
      }
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("fitCompactSummary keeps pretty-printed summary.json <= 1800 bytes under adversarial input without corrupting patch_path", () => {
    const adversarial = RunSummarySchema.parse({
      run_id: "2026-12-29T00-00-00-000Z-abcdef",
      suite: "adversarial-long-suite-name",
      mode: "replay_with_heal",
      status: "failed",
      exit_code: 1,
      duration_ms: 9876,
      llm_calls: 2,
      vlm_base_url: `https://vlm.internal.example.com/${"segment/".repeat(40)}v1`,
      vlm_model: `org/very-long-specialist-model-name-${"x".repeat(160)}`,
      tiers_used: ["element_background", "vlm_tier3"],
      steps: [
        { id: "step-1-open-editor", tier: "element_background", ok: true },
        { id: "step-2-click-export", tier: "vlm_tier3", ok: true },
      ],
      assertions: [
        {
          id: "assert-1",
          type: "file_exists",
          ok: true,
          detail: `File exists check detail: ${"a".repeat(250)}`,
        },
        {
          id: "assert-2",
          type: "file_size_min_bytes",
          ok: true,
          detail: `File size check detail: ${"b".repeat(250)}`,
        },
        {
          id: "assert-3",
          type: "process_alive",
          ok: true,
          detail: `Process alive detail: ${"c".repeat(250)}`,
        },
        {
          id: "assert-4",
          type: "visual_check",
          ok: false,
          detail: `Visual check failure detail: ${"d".repeat(250)}`,
        },
      ],
      visual_bug: {
        has_bug: true,
        bug_category: "unexpected_error_dialog",
        severity: "blocker",
        evidence_box: [0.1, 0.2, 0.9, 0.8],
        reasoning: `Detailed visual bug reasoning: ${"r".repeat(300)}`,
      },
      patch_path: ".qa-runs/2026-12-29T00-00-00-000Z-abcdef/adversarial-long-suite-name.patch.json",
    });

    const compacted = fitCompactSummary(adversarial);
    RunSummarySchema.parse(compacted);
    const prettyDisk = `${JSON.stringify(compacted, null, 2)}\n`;
    expect(prettyDisk.length).toBeLessThanOrEqual(1800);
    expect(compacted.patch_path).toBe(adversarial.patch_path);
  });
});
