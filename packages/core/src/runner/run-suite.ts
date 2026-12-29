import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  ActionEffect,
  ClickButton,
  InputDeliveryMode,
  ScrollDirection,
  type CuaDriverLike,
} from "@trycua/cua-driver";
import YAML from "yaml";
import {
  getCachePatchRelPath,
  getCachePatchesDir,
  getCachePath,
  readLockCache,
  slugifySuiteName,
  writeLockCache,
} from "../cache/lock-cache.js";
import {
  DriverAdapter,
  formatDriverError,
  type VisualSnapshot,
} from "../driver/adapter.js";
import {
  launchManagedProcess,
  type ManagedProcess,
} from "../driver/process-manager.js";
import { annotateScreenshot } from "../evidence/annotator.js";
import { writeHtmlReport } from "../evidence/html-report.js";
import {
  PatchFileSchema,
  RunSummarySchema,
  RunTimelineSchema,
  type CachedStep,
  type LockCache,
  type PatchEntry,
  type PatchFile,
  type RunSummary,
  type RunSummaryAssertion,
  type RunSummaryStep,
  type RunTimeline,
  type TimelineStep,
  type VisualAnchor,
} from "../schema/cache.js";
import type { GroundingAction, NormalizedBox } from "../schema/grounding.js";
import {
  QaSpecSchema,
  normalizeRunMode,
  type QaSpec,
  type QaStep,
  type RunMode,
  type RunModeInput,
} from "../schema/qa-spec.js";
import { TraceBundleSchema } from "../schema/trace.js";
import type { VisualBugTriage } from "../schema/triage.js";
import { computeFrameMad } from "../vision/frame-diff.js";
import {
  cropVisualPatch,
  matchPatchAtAnchor,
  normalizeBoxAroundPoint,
  searchPatchInWindow,
} from "../vision/patch-matcher.js";
import { VlmClient } from "../vlm/client.js";
import { evaluateDeterministicAssertions } from "./assertions.js";

const COMPACT_SUMMARY_MAX_CHARS = 1800;

export interface RunSuiteOptions {
  mode?: RunModeInput;
  testProfile?: string;
  appArgs?: string[];
  vm?: "local" | "lume";
  recordTrace?: boolean;
  cwd?: string;
  vlmClient?: VlmClient;
  driver?: CuaDriverLike;
}

export interface RunSuiteResult {
  summary: RunSummary;
  runDir: string;
  summaryPath: string;
  cachePath: string;
}

export function checkLumeAvailability(): void {
  try {
    execFileSync("lume", ["--version"], { stdio: "pipe" });
  } catch {
    throw new Error(
      "lume CLI is not installed or not on PATH. Install Lume via:\n" +
        "  brew install trycua/cli/lume\n" +
        "See: https://github.com/trycua/cua/tree/main/libs/lume"
    );
  }
}

function generateRunId(): string {
  const ts = new Date().toISOString().replace(/[:.]/g, "-");
  const suffix = crypto.randomBytes(3).toString("hex");
  return `${ts}-${suffix}`;
}

function resolveDeliveryMode(step: QaStep): InputDeliveryMode {
  return step.delivery === "foreground"
    ? InputDeliveryMode.Foreground
    : InputDeliveryMode.Background;
}

export function buildStepInstruction(step: QaStep): string {
  const parts: string[] = [`Action: ${step.action}`];
  if (step.prompt) {
    parts.push(step.prompt);
  } else {
    parts.push(`step=${step.id}`);
  }
  if (step.action === "type" && step.value !== undefined) {
    parts.push(`(text to type: ${JSON.stringify(step.value)})`);
  }
  return parts.join(" | ");
}

function parseScrollDirection(step: QaStep): ScrollDirection {
  const dy = step.delta_y ?? 0;
  const dx = step.delta_x ?? 0;
  if (Math.abs(dy) >= Math.abs(dx)) {
    return dy < 0 ? ScrollDirection.Up : ScrollDirection.Down;
  }
  return dx < 0 ? ScrollDirection.Left : ScrollDirection.Right;
}

function fitCompactSummary(summary: RunSummary): RunSummary {
  const serialize = (s: RunSummary) => JSON.stringify(s, null, 2);
  let candidate: RunSummary = structuredClone(summary);
  if (serialize(candidate).length <= COMPACT_SUMMARY_MAX_CHARS) {
    return RunSummarySchema.parse(candidate);
  }

  // Stage 1: shorten assertion details and visual_bug reasoning
  candidate.assertions = candidate.assertions.map((a) => ({
    ...a,
    detail: a.detail.length > 80 ? `${a.detail.slice(0, 77)}...` : a.detail,
  }));
  if (candidate.visual_bug && candidate.visual_bug.reasoning.length > 80) {
    candidate.visual_bug = {
      ...candidate.visual_bug,
      reasoning: `${candidate.visual_bug.reasoning.slice(0, 77)}...`,
    };
  }
  if (serialize(candidate).length <= COMPACT_SUMMARY_MAX_CHARS) {
    return RunSummarySchema.parse(candidate);
  }

  // Stage 2: aggressively cap strings & drop long endpoint strings if needed
  candidate.assertions = candidate.assertions.map((a) => ({
    ...a,
    detail: a.detail.length > 36 ? `${a.detail.slice(0, 33)}...` : a.detail,
  }));
  if (candidate.visual_bug && candidate.visual_bug.reasoning.length > 36) {
    candidate.visual_bug = {
      ...candidate.visual_bug,
      reasoning: `${candidate.visual_bug.reasoning.slice(0, 33)}...`,
    };
  }
  if (serialize(candidate).length <= COMPACT_SUMMARY_MAX_CHARS) {
    return RunSummarySchema.parse(candidate);
  }

  // Stage 3: compact step & assertion arrays while preserving patch_path / report_path
  if (candidate.steps.length > 8) {
    candidate.steps = candidate.steps.slice(-8);
  }
  if (candidate.assertions.length > 6) {
    const failed = candidate.assertions.filter((a) => !a.ok);
    const passed = candidate.assertions.filter((a) => a.ok);
    candidate.assertions = [...failed, ...passed].slice(0, 6);
  }
  if (candidate.vlm_base_url && candidate.vlm_base_url.length > 64) {
    candidate.vlm_base_url = `${candidate.vlm_base_url.slice(0, 61)}...`;
  }
  if (candidate.vlm_model && candidate.vlm_model.length > 64) {
    candidate.vlm_model = `${candidate.vlm_model.slice(0, 61)}...`;
  }
  if (serialize(candidate).length <= COMPACT_SUMMARY_MAX_CHARS) {
    return RunSummarySchema.parse(candidate);
  }

  candidate.assertions = candidate.assertions.map((a) => ({
    ...a,
    detail: a.ok ? "ok" : "failed",
  }));
  return RunSummarySchema.parse(candidate);
}

function isStepPointerAction(action: QaStep["action"]): boolean {
  return (
    action === "click" ||
    action === "double_click" ||
    action === "right_click" ||
    action === "type" ||
    action === "scroll"
  );
}

async function executeVisualAction(
  adapter: DriverAdapter,
  pid: number,
  windowId: bigint,
  step: QaStep,
  normX: number,
  normY: number,
  targetBox: NormalizedBox | null,
  existingSnap: VisualSnapshot
): Promise<void> {
  const deliveryMode = resolveDeliveryMode(step);

  switch (step.action) {
    case "click": {
      const res = await adapter.clickNormalizedPixel(pid, windowId, normX, normY, {
        deliveryMode,
        button: ClickButton.Left,
        count: 1,
        existingSnap,
      });
      if (res.effect === ActionEffect.Refused) {
        throw new Error(
          `Click refused: ${res.error?.code ?? "unknown"} ${res.error?.hint ?? ""}`.trim()
        );
      }
      return;
    }
    case "double_click": {
      const res = await adapter.clickNormalizedPixel(pid, windowId, normX, normY, {
        deliveryMode,
        button: ClickButton.Left,
        count: 2,
        existingSnap,
      });
      if (res.effect === ActionEffect.Refused) {
        throw new Error(
          `Double-click refused: ${res.error?.code ?? "unknown"} ${res.error?.hint ?? ""}`.trim()
        );
      }
      return;
    }
    case "right_click": {
      const res = await adapter.clickNormalizedPixel(pid, windowId, normX, normY, {
        deliveryMode,
        button: ClickButton.Right,
        count: 1,
        existingSnap,
      });
      if (res.effect === ActionEffect.Refused) {
        throw new Error(
          `Right-click refused: ${res.error?.code ?? "unknown"} ${res.error?.hint ?? ""}`.trim()
        );
      }
      return;
    }
    case "type": {
      const res = await adapter.typeTextAtNormalizedPixel(
        pid,
        windowId,
        normX,
        normY,
        step.value ?? "",
        {
          deliveryMode,
          targetBox,
          existingSnap,
        }
      );
      if (res.isError) {
        throw new Error(`type failed: ${res.errorCode ?? res.text}`);
      }
      return;
    }
    case "press_key": {
      const res = await adapter.pressKey(
        pid,
        windowId,
        step.key ?? step.value ?? ""
      );
      if (res.isError) {
        throw new Error(`press_key failed: ${res.errorCode ?? res.text}`);
      }
      return;
    }
    case "hotkey": {
      const res = await adapter.hotkey(pid, windowId, step.keys ?? []);
      if (res.isError) {
        throw new Error(`hotkey failed: ${res.errorCode ?? res.text}`);
      }
      return;
    }
    case "scroll": {
      const x = Math.round(normX * existingSnap.screenshot_width);
      const y = Math.round(normY * existingSnap.screenshot_height);
      const res = await adapter.scroll(
        pid,
        windowId,
        x,
        y,
        parseScrollDirection(step),
        3n,
        deliveryMode
      );
      if (res.isError) {
        throw new Error(`scroll failed: ${res.errorCode ?? res.text}`);
      }
      return;
    }
    case "wait":
      return;
  }
}

export async function runSuite(
  specPath: string,
  options?: RunSuiteOptions
): Promise<RunSuiteResult> {
  const startedAt = Date.now();
  const cwd = options?.cwd ?? process.cwd();
  const vm = options?.vm ?? "local";
  if (vm === "lume") {
    checkLumeAvailability();
  }

  const absSpecPath = path.resolve(cwd, specPath);
  if (!fs.existsSync(absSpecPath)) {
    throw new Error(`QA spec file not found: ${absSpecPath}`);
  }
  const spec: QaSpec = QaSpecSchema.parse(
    YAML.parse(fs.readFileSync(absSpecPath, "utf8"))
  );
  const mode: RunMode = normalizeRunMode(options?.mode ?? "replay_strict");

  const runId = generateRunId();
  const runDir = path.resolve(cwd, ".qa-runs", runId);
  const screenshotsDir = path.join(runDir, "screenshots");
  const runPatchesDir = path.join(runDir, "patches");
  fs.mkdirSync(screenshotsDir, { recursive: true });
  fs.mkdirSync(runPatchesDir, { recursive: true });

  const eventsPath = path.join(runDir, "events.ndjson");
  const summaryPath = path.join(runDir, "summary.json");
  const timelinePath = path.join(runDir, "timeline.json");
  const stderrLogPath = path.join(runDir, "app-stderr.log");
  const cachePath = getCachePath(spec.name, cwd);
  const cachePatchesDir = getCachePatchesDir(spec.name, cwd);
  const suiteSlug = slugifySuiteName(spec.name);

  const emitEvent = (type: string, data: Record<string, unknown> = {}) => {
    const line = JSON.stringify({ ts: new Date().toISOString(), type, ...data });
    fs.appendFileSync(eventsPath, `${line}\n`, "utf8");
  };

  const writeScreenshotArtifact = async (
    filename: string,
    pngBuffer: Buffer,
    annotations?: Parameters<typeof annotateScreenshot>[1]
  ): Promise<string> => {
    const outPath = path.join(screenshotsDir, filename);
    const finalBuf =
      annotations && annotations.length > 0
        ? await annotateScreenshot(pngBuffer, annotations)
        : pngBuffer;
    fs.writeFileSync(outPath, finalBuf);
    return path.posix.join("screenshots", filename);
  };

  const testProfileDir = path.resolve(
    options?.testProfile ??
      spec.testProfile?.defaultDir ??
      path.join(os.tmpdir(), `deskqa-profile-${suiteSlug}`)
  );
  if (spec.testProfile?.cleanBeforeRun !== false) {
    fs.rmSync(testProfileDir, { recursive: true, force: true });
  }
  fs.mkdirSync(testProfileDir, { recursive: true });

  const existingCache = readLockCache(cachePath);
  const updatedCacheSteps: Record<string, CachedStep> = {
    ...(existingCache?.steps ?? {}),
  };

  const stepResults: RunSummaryStep[] = [];
  const timelineSteps: TimelineStep[] = [];
  const tiersUsedSet = new Set<string>();
  const patches: PatchEntry[] = [];
  const recordedTraces: Array<{
    step_id: string;
    instruction: string;
    screenshot_relpath: string;
    target_norm_box: NormalizedBox | null;
    grounding_action: GroundingAction;
  }> = [];

  let assertions: RunSummaryAssertion[] = [];
  let visualBug: VisualBugTriage | null = null;
  let patchRelPath: string | null = null;
  let patchDoc: PatchFile | null = null;
  let llmCalls = 0;
  let vlmClientInstance: VlmClient | undefined = options?.vlmClient;
  const getVlm = (): VlmClient => {
    if (!vlmClientInstance) {
      vlmClientInstance = new VlmClient();
    }
    return vlmClientInstance;
  };
  const getActiveVlmMetadata = (): { baseUrl: string | null; model: string | null } => {
    if (llmCalls === 0 || !vlmClientInstance) {
      return { baseUrl: null, model: null };
    }
    return vlmClientInstance.getEndpointMetadata();
  };

  let hadFatalError = false;
  let proc: ManagedProcess | undefined;
  const adapter = new DriverAdapter(options?.driver);

  emitEvent("run_started", {
    run_id: runId,
    suite: spec.name,
    mode,
  });

  try {
    await adapter.checkPermissions();

    const substitutedArgs = spec.app.args.map((arg) =>
      arg.replaceAll("${TEST_PROFILE_DIR}", testProfileDir)
    );
    const launchArgs = [...substitutedArgs, ...(options?.appArgs ?? [])];
    const appCwd = spec.app.cwd ? path.resolve(cwd, spec.app.cwd) : cwd;

    proc = launchManagedProcess({
      command: spec.app.command,
      args: launchArgs,
      cwd: appCwd,
    });
    emitEvent("app_launched", { pid: proc.pid, binPath: proc.binPath });

    const win = await adapter.discoverWindow(proc.pid, spec.app.readinessTimeoutMs);
    emitEvent("window_discovered", {
      pid: proc.pid,
      window_id: win.windowId.toString(),
      title: win.title ?? null,
    });

    let currentSnap: VisualSnapshot = await adapter.waitUntilVisuallyStable({
      pid: proc.pid,
      windowId: win.windowId,
      expect: { visualStableMs: 300 },
      timeoutMs: spec.app.readinessTimeoutMs,
    });

    for (let idx = 0; idx < spec.steps.length; idx += 1) {
      const step = spec.steps[idx]!;
      const stepStart = Date.now();
      const prefix = `step-${String(idx + 1).padStart(2, "0")}-${slugifySuiteName(step.id)}`;
      const beforeRel = await writeScreenshotArtifact(
        `${prefix}-before.png`,
        currentSnap.screenshot_buffer
      );

      let stepTier = "none";
      let stepOk = false;
      let matchScore: number | null = null;
      let clickedNormX: number | null = null;
      let clickedNormY: number | null = null;
      let matchedBox: NormalizedBox | null = null;
      let reasoning: string | null = null;
      let afterRel: string | null = null;
      let annotatedRel: string | null = null;

      try {
        if (!isStepPointerAction(step.action)) {
          await executeVisualAction(
            adapter,
            proc.pid,
            win.windowId,
            step,
            0.5,
            0.5,
            null,
            currentSnap
          );
          stepTier = step.action === "wait" ? "wait" : "keyboard";
          stepOk = true;
          currentSnap = await adapter.waitUntilVisuallyStable({
            pid: proc.pid,
            windowId: win.windowId,
            expect: step.expect,
            timeoutMs: step.expect?.timeoutMs ?? spec.app.readinessTimeoutMs,
          });
          afterRel = await writeScreenshotArtifact(
            `${prefix}-after.png`,
            currentSnap.screenshot_buffer
          );
          annotatedRel = afterRel;
        } else {
          const cachedStep = existingCache?.steps[step.id];
          const allowTier12 = mode !== "discover" && Boolean(cachedStep);
          let resolved = false;
          let previousPatchBuf: Buffer | undefined;

          if (allowTier12 && cachedStep) {
            const absCachedPatch = path.resolve(cwd, cachedStep.anchor.patch_relpath);
            if (fs.existsSync(absCachedPatch)) {
              previousPatchBuf = fs.readFileSync(absCachedPatch);

              // Tier 1: Local Anchor ZNCC (0 LLM calls)
              const t1 = await matchPatchAtAnchor(
                currentSnap.screenshot_buffer,
                previousPatchBuf,
                cachedStep.anchor,
                {
                  width: currentSnap.screenshot_width,
                  height: currentSnap.screenshot_height,
                }
              );
              if (t1.matched) {
                stepTier = "visual_anchor";
                matchScore = t1.score;
                clickedNormX = t1.norm_x;
                clickedNormY = t1.norm_y;
                matchedBox = t1.target_box;
                reasoning = `Tier 1 anchor match (ZNCC ${t1.score})`;
                resolved = true;
              } else {
                emitEvent("tier1_miss", {
                  step_id: step.id,
                  reason: t1.reason,
                  score: t1.score,
                });

                // Tier 2: Window-wide coarse-to-fine ZNCC search (0 LLM calls)
                const threshold =
                  step.match_threshold ?? cachedStep.anchor.match_threshold ?? 0.88;
                const t2 = await searchPatchInWindow(
                  currentSnap.screenshot_buffer,
                  previousPatchBuf,
                  cachedStep.anchor.recorded_window_size,
                  threshold
                );
                if (t2.matched) {
                  stepTier = "visual_search";
                  matchScore = t2.score;
                  clickedNormX = t2.norm_x;
                  clickedNormY = t2.norm_y;
                  matchedBox = t2.target_box;
                  reasoning = `Tier 2 window search match (ZNCC ${t2.score}, margin ${t2.margin})`;
                  resolved = true;
                } else {
                  emitEvent("tier2_miss", {
                    step_id: step.id,
                    reason: t2.reason,
                    score: t2.score,
                    margin: t2.margin,
                  });
                }
              }
            } else {
              emitEvent("tier1_miss", {
                step_id: step.id,
                reason: "cached_patch_missing",
              });
            }
          }

          if (resolved && clickedNormX !== null && clickedNormY !== null) {
            annotatedRel = await writeScreenshotArtifact(
              `${prefix}-annotated.png`,
              currentSnap.screenshot_buffer,
              [
                {
                  box: matchedBox,
                  label: `${stepTier}: ${step.id} (${matchScore?.toFixed(2) ?? ""})`,
                  color: "#047857",
                },
              ]
            );
            await executeVisualAction(
              adapter,
              proc.pid,
              win.windowId,
              step,
              clickedNormX,
              clickedNormY,
              matchedBox,
              currentSnap
            );
            stepOk = true;
          } else {
            // Tier 3: Pure-Vision VLM Grounding
            if (mode === "replay_strict") {
              throw new Error(
                `Visual cache miss on step "${step.id}" in replay_strict mode (Tier 3 VLM forbidden).`
              );
            }

            const vlm = getVlm();
            const instruction = buildStepInstruction(step);
            llmCalls += 1;
            let grounding: GroundingAction;
            try {
              grounding = await vlm.groundVisualTarget({
                screenshotBuffer: currentSnap.screenshot_buffer,
                instruction,
                previousPatchBuffer: previousPatchBuf,
                previousBox: cachedStep?.anchor.target_box ?? step.hint_box ?? null,
                stepId: step.id,
              });
              const meta = vlm.getEndpointMetadata();
              emitEvent("vlm_call", {
                purpose: "grounding",
                step_id: step.id,
                ok: true,
                vlm_base_url: meta.baseUrl,
                vlm_model: meta.model,
              });
            } catch (err) {
              const meta = vlm.getEndpointMetadata();
              emitEvent("vlm_call", {
                purpose: "grounding",
                step_id: step.id,
                ok: false,
                vlm_base_url: meta.baseUrl,
                vlm_model: meta.model,
              });
              throw err;
            }

            const croppedBox = normalizeBoxAroundPoint(
              grounding.norm_x,
              grounding.norm_y,
              currentSnap.screenshot_width,
              currentSnap.screenshot_height,
              grounding.target_box
            );

            stepTier = "vlm_visual";
            clickedNormX = grounding.norm_x;
            clickedNormY = grounding.norm_y;
            matchedBox = croppedBox;
            reasoning = grounding.reasoning;

            annotatedRel = await writeScreenshotArtifact(
              `${prefix}-annotated.png`,
              currentSnap.screenshot_buffer,
              [
                {
                  box: croppedBox,
                  label:
                    mode === "discover"
                      ? `DISCOVERED: ${step.id}`
                      : `HEALED: ${step.id}`,
                  color: mode === "discover" ? "#1d4d72" : "#b45309",
                },
              ]
            );

            // Crop reference patch BEFORE executing action so visual state is unmutated
            const safeStepSlug = slugifySuiteName(step.id);
            const runNewPatchAbs = path.join(runPatchesDir, `${safeStepSlug}-new.png`);
            const runNewPatchRel = path.posix.join(
              ".qa-runs",
              runId,
              "patches",
              `${safeStepSlug}-new.png`
            );
            const cropRes = await cropVisualPatch(
              currentSnap.screenshot_buffer,
              {
                normX: grounding.norm_x,
                normY: grounding.norm_y,
                box: croppedBox,
              },
              runNewPatchAbs
            );

            let runOldPatchRel: string | undefined;
            if (previousPatchBuf) {
              const runOldPatchAbs = path.join(runPatchesDir, `${safeStepSlug}-old.png`);
              fs.writeFileSync(runOldPatchAbs, previousPatchBuf);
              runOldPatchRel = path.posix.join(
                ".qa-runs",
                runId,
                "patches",
                `${safeStepSlug}-old.png`
              );
            }

            const cachePatchRel = getCachePatchRelPath(spec.name, step.id);
            if (mode === "discover" || mode === "auto_apply") {
              fs.mkdirSync(cachePatchesDir, { recursive: true });
              fs.writeFileSync(path.resolve(cwd, cachePatchRel), cropRes.buffer);
            }

            const newAnchor: VisualAnchor = {
              norm_x: grounding.norm_x,
              norm_y: grounding.norm_y,
              target_box: cropRes.target_box,
              patch_relpath: cachePatchRel,
              recorded_window_size: {
                width: currentSnap.screenshot_width,
                height: currentSnap.screenshot_height,
              },
              match_threshold:
                step.match_threshold ?? cachedStep?.anchor.match_threshold ?? 0.88,
            };

            if (options?.recordTrace) {
              const traceScreenshotsDir = path.resolve(
                cwd,
                ".qa-traces",
                runId,
                "screenshots"
              );
              fs.mkdirSync(traceScreenshotsDir, { recursive: true });
              fs.writeFileSync(
                path.join(traceScreenshotsDir, `${safeStepSlug}.png`),
                currentSnap.screenshot_buffer
              );
              recordedTraces.push({
                step_id: step.id,
                instruction,
                screenshot_relpath: `.qa-traces/${runId}/screenshots/${safeStepSlug}.png`,
                target_norm_box: cropRes.target_box,
                grounding_action: grounding,
              });
            }

            await executeVisualAction(
              adapter,
              proc.pid,
              win.windowId,
              step,
              grounding.norm_x,
              grounding.norm_y,
              cropRes.target_box,
              currentSnap
            );
            stepOk = true;

            updatedCacheSteps[step.id] = {
              strategy: "visual_anchor",
              ...(step.delivery ? { delivery: step.delivery } : {}),
              anchor: newAnchor,
              updatedAt: new Date().toISOString(),
            };

            if (mode === "replay_with_heal") {
              patches.push({
                step_id: step.id,
                ...(cachedStep?.anchor ? { old_anchor: cachedStep.anchor } : {}),
                new_anchor: newAnchor,
                ...(runOldPatchRel ? { old_patch_relpath: runOldPatchRel } : {}),
                new_patch_relpath: runNewPatchRel,
                strategy: "visual_anchor",
                vlm_reasoning: grounding.reasoning,
              });
            }
          }

          // Post-step visual stability wait
          const preActionBuf = currentSnap.screenshot_buffer;
          currentSnap = await adapter.waitUntilVisuallyStable({
            pid: proc.pid,
            windowId: win.windowId,
            expect: {
              ...step.expect,
              visualStableMs: step.expect?.visualStableMs ?? 300,
            },
            timeoutMs: step.expect?.timeoutMs ?? spec.app.readinessTimeoutMs,
          });
          afterRel = await writeScreenshotArtifact(
            `${prefix}-after.png`,
            currentSnap.screenshot_buffer
          );

          if (step.expect?.requireVisualChange) {
            const mad = await computeFrameMad(
              preActionBuf,
              currentSnap.screenshot_buffer
            );
            if (mad < 0.25) {
              throw new Error(
                `Expected visible change after step "${step.id}" (MAD=${mad.toFixed(3)} < 0.25).`
              );
            }
          }
        }

        tiersUsedSet.add(stepTier);
        stepResults.push({ id: step.id, tier: stepTier, ok: stepOk });
        timelineSteps.push({
          step_id: step.id,
          action: step.action,
          ...(step.prompt ? { prompt: step.prompt } : {}),
          tier: stepTier,
          ok: stepOk,
          duration_ms: Date.now() - stepStart,
          match_score: matchScore,
          clicked_norm_x: clickedNormX,
          clicked_norm_y: clickedNormY,
          target_box: matchedBox,
          before_screenshot: beforeRel,
          after_screenshot: afterRel,
          annotated_screenshot: annotatedRel,
          reasoning,
        });
        emitEvent("step_completed", {
          step_id: step.id,
          tier: stepTier,
          ok: stepOk,
          match_score: matchScore,
        });
      } catch (err) {
        const message = formatDriverError(err);
        if (stepTier === "none") {
          stepTier = "failed";
        }
        tiersUsedSet.add(stepTier);
        stepResults.push({ id: step.id, tier: stepTier, ok: false });
        try {
          const failSnap = await adapter.getSnapshot(proc.pid, win.windowId);
          annotatedRel = await writeScreenshotArtifact(
            `${prefix}-failed.png`,
            failSnap.screenshot_buffer,
            [{ label: `FAILED: ${step.id}`, color: "#b91c1c" }]
          );
          afterRel = await writeScreenshotArtifact(
            `${prefix}-after.png`,
            failSnap.screenshot_buffer
          );
        } catch {
          // ignore if window already exited
        }
        timelineSteps.push({
          step_id: step.id,
          action: step.action,
          ...(step.prompt ? { prompt: step.prompt } : {}),
          tier: stepTier,
          ok: false,
          duration_ms: Date.now() - stepStart,
          match_score: matchScore,
          clicked_norm_x: clickedNormX,
          clicked_norm_y: clickedNormY,
          target_box: matchedBox,
          before_screenshot: beforeRel,
          after_screenshot: afterRel,
          annotated_screenshot: annotatedRel,
          reasoning: message,
        });
        emitEvent("step_failed", {
          step_id: step.id,
          tier: stepTier,
          error: message,
        });
        break;
      }
    }

    // Evaluate deterministic assertions BEFORE teardown
    const detAssertions = evaluateDeterministicAssertions(spec.assertions, {
      isAlive: () => proc?.isAlive() ?? false,
      getStderrText: () => proc?.getStderrText() ?? "",
      testProfileDir,
      cwd,
    });
    assertions = [...detAssertions];

    const failedDet = detAssertions.filter((a) => !a.ok);
    if (failedDet.length > 0 && proc.isAlive()) {
      try {
        const detSnap = await adapter.getSnapshot(proc.pid, win.windowId);
        await writeScreenshotArtifact(
          "assertion-failed.png",
          detSnap.screenshot_buffer,
          [
            {
              label: `ASSERTION FAILED: ${failedDet.map((a) => a.id).join(", ")}`,
              color: "#b91c1c",
            },
          ]
        );
      } catch {
        // ignore if screenshot fails
      }
    }

    // Evaluate visual_check assertions
    const visualChecks = spec.assertions.filter((a) => a.type === "visual_check");
    for (const vc of visualChecks) {
      if (mode === "replay_strict") {
        assertions.push({
          id: vc.id,
          type: vc.type,
          ok: true,
          detail: "skipped in replay_strict",
        });
      } else {
        try {
          const snapShot = await adapter.getSnapshot(proc.pid, win.windowId);
          const vlm = getVlm();
          llmCalls += 1;
          try {
            visualBug = await vlm.triageVisualBug({
              screenshotBuffer: snapShot.screenshot_buffer,
              contextText: `Suite: ${spec.name}, window: ${snapShot.window_title ?? ""}`,
            });
            const meta = vlm.getEndpointMetadata();
            emitEvent("vlm_call", {
              purpose: "visual_check",
              assertion_id: vc.id,
              ok: true,
              vlm_base_url: meta.baseUrl,
              vlm_model: meta.model,
            });
          } catch (err) {
            const meta = vlm.getEndpointMetadata();
            emitEvent("vlm_call", {
              purpose: "visual_check",
              assertion_id: vc.id,
              ok: false,
              vlm_base_url: meta.baseUrl,
              vlm_model: meta.model,
            });
            throw err;
          }
          if (visualBug.has_bug) {
            await writeScreenshotArtifact(
              "visual-bug.png",
              snapShot.screenshot_buffer,
              [
                {
                  box: visualBug.evidence_box,
                  label: `${visualBug.bug_category} [${visualBug.severity}]`,
                  color: "#b91c1c",
                },
              ]
            );
          }
          const failedBySeverity =
            visualBug.has_bug &&
            vc.fail_on_severity.includes(
              visualBug.severity as "minor" | "major" | "blocker"
            );
          assertions.push({
            id: vc.id,
            type: vc.type,
            ok: !failedBySeverity,
            detail: visualBug.has_bug
              ? `${visualBug.bug_category} (${visualBug.severity}): ${visualBug.reasoning}`
              : "no visual bugs detected",
          });
        } catch (err) {
          assertions.push({
            id: vc.id,
            type: vc.type,
            ok: false,
            detail: `visual_check error: ${formatDriverError(err)}`,
          });
        }
      }
    }
  } catch (err) {
    hadFatalError = true;
    const message = formatDriverError(err);
    emitEvent("run_error", { error: message });
  } finally {
    const stderrText = proc?.getStderrText() ?? "";
    fs.writeFileSync(stderrLogPath, stderrText, "utf8");
    await proc?.terminate();
    await adapter.shutdown();
  }

  const allStepsOk =
    stepResults.length === spec.steps.length && stepResults.every((s) => s.ok);
  const allAssertionsOk = assertions.every((a) => a.ok);
  const passed = !hadFatalError && allStepsOk && allAssertionsOk;
  const status: RunSummary["status"] = hadFatalError
    ? "error"
    : passed
      ? "passed"
      : "failed";
  const exitCode = status === "passed" ? 0 : 1;

  if (options?.recordTrace && recordedTraces.length > 0) {
    const traceDir = path.resolve(cwd, ".qa-traces", runId);
    fs.mkdirSync(traceDir, { recursive: true });
    const traceBundle = TraceBundleSchema.parse({
      version: 2,
      run_id: runId,
      suite: spec.name,
      created_at: new Date().toISOString(),
      steps: recordedTraces.map((rt) => ({
        ...rt,
        verified_by_assertions: passed,
      })),
    });
    fs.writeFileSync(
      path.join(traceDir, "trace.json"),
      `${JSON.stringify(traceBundle, null, 2)}\n`,
      "utf8"
    );
    emitEvent("trace_recorded", {
      run_id: runId,
      steps: recordedTraces.length,
      verified_by_assertions: passed,
    });
  }

  if (passed && (mode === "discover" || mode === "auto_apply")) {
    const nextCache: LockCache = {
      version: 2,
      suite: spec.name,
      updatedAt: new Date().toISOString(),
      steps: updatedCacheSteps,
    };
    writeLockCache(cachePath, nextCache);
    emitEvent("cache_written", { cache_path: cachePath });
  }

  if (mode === "replay_with_heal" && patches.length > 0) {
    const patchFileName = `${suiteSlug}.patch.json`;
    const absPatchPath = path.join(runDir, patchFileName);
    patchRelPath = path.posix.join(".qa-runs", runId, patchFileName);
    patchDoc = PatchFileSchema.parse({
      version: 2,
      run_id: runId,
      suite: spec.name,
      cache_path: path.relative(cwd, cachePath) || cachePath,
      status: "pending",
      patches,
    });
    fs.writeFileSync(absPatchPath, `${JSON.stringify(patchDoc, null, 2)}\n`, "utf8");
    emitEvent("patch_written", { patch_path: patchRelPath });
  }

  const timeline: RunTimeline = RunTimelineSchema.parse({
    version: 2,
    run_id: runId,
    suite: spec.name,
    mode,
    steps: timelineSteps,
  });
  fs.writeFileSync(timelinePath, `${JSON.stringify(timeline, null, 2)}\n`, "utf8");

  const reportRelPath = path.posix.join(".qa-runs", runId, "report.html");
  const vlmMeta = getActiveVlmMetadata();
  const compactSummary = fitCompactSummary({
    run_id: runId,
    suite: spec.name,
    mode,
    status,
    exit_code: exitCode,
    duration_ms: Date.now() - startedAt,
    llm_calls: llmCalls,
    vlm_base_url: vlmMeta.baseUrl,
    vlm_model: vlmMeta.model,
    tiers_used: Array.from(tiersUsedSet),
    steps: stepResults,
    assertions,
    visual_bug: visualBug,
    patch_path: patchRelPath,
    report_path: reportRelPath,
  });

  const stderrTail = fs.existsSync(stderrLogPath)
    ? fs.readFileSync(stderrLogPath, "utf8").slice(-4096)
    : "";
  writeHtmlReport(runDir, {
    summary: compactSummary,
    timeline,
    patch: patchDoc,
    stderrTail,
    runDir,
  });
  emitEvent("report_written", { report_path: reportRelPath });

  fs.writeFileSync(
    summaryPath,
    `${JSON.stringify(compactSummary, null, 2)}\n`,
    "utf8"
  );
  emitEvent("run_finished", {
    status: compactSummary.status,
    exit_code: compactSummary.exit_code,
    llm_calls: compactSummary.llm_calls,
    vlm_base_url: compactSummary.vlm_base_url,
    vlm_model: compactSummary.vlm_model,
  });

  return {
    summary: compactSummary,
    runDir,
    summaryPath,
    cachePath,
  };
}
