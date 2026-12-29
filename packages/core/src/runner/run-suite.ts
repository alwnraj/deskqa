import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  ActionEffect,
  InputDeliveryMode,
  ScrollDirection,
  type CuaDriverLike,
  type WindowBounds,
} from "@trycua/cua-driver";
import YAML from "yaml";
import { matchFingerprint } from "../cache/fingerprint.js";
import {
  buildFingerprintFromElement,
  buildPixelHintFromElement,
  getCachePath,
  readLockCache,
  slugifySuiteName,
  writeLockCache,
} from "../cache/lock-cache.js";
import {
  DriverAdapter,
  type DriverSnapshot,
} from "../driver/adapter.js";
import type { PrunedAxElement } from "../driver/ax-pruner.js";
import {
  launchManagedProcess,
  type ManagedProcess,
} from "../driver/process-manager.js";
import { annotateScreenshot } from "../evidence/annotator.js";
import {
  PatchFileSchema,
  RunSummarySchema,
  type CachedStep,
  type Fingerprint,
  type LockCache,
  type PatchEntry,
  type RunSummary,
  type RunSummaryAssertion,
  type RunSummaryStep,
} from "../schema/cache.js";
import type { GroundingAction } from "../schema/grounding.js";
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
import { VlmClient } from "../vlm/client.js";
import { evaluateDeterministicAssertions } from "./assertions.js";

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

export function buildStepInstruction(
  step: QaStep,
  missedFingerprint?: Fingerprint
): string {
  const parts: string[] = [`Action: ${step.action}`];

  if (step.target?.role) {
    parts.push(`role=${step.target.role}`);
  }
  if (step.target?.title) {
    parts.push(`title=${JSON.stringify(step.target.title)}`);
  }
  if (step.target?.identifier) {
    parts.push(`identifier=${step.target.identifier}`);
  }
  if (step.target?.description) {
    parts.push(`description=${JSON.stringify(step.target.description)}`);
  }
  if (step.action === "type" && step.value !== undefined) {
    parts.push(`value=${JSON.stringify(step.value)}`);
  }
  if (missedFingerprint) {
    const prevParts: string[] = [`role=${missedFingerprint.role}`];
    if (missedFingerprint.title) {
      prevParts.push(`title=${JSON.stringify(missedFingerprint.title)}`);
    }
    if (missedFingerprint.identifier) {
      prevParts.push(`identifier=${missedFingerprint.identifier}`);
    }
    if (missedFingerprint.ancestor_roles.length > 0) {
      prevParts.push(`ancestors=${missedFingerprint.ancestor_roles.join(">")}`);
    }
    parts.push(`previous_target=(${prevParts.join(", ")})`);
  }
  if (parts.length === 1) {
    parts.push(`step=${step.id}`);
  }

  return parts.join(" | ");
}

function findElementAtNormalizedPixel(
  elements: PrunedAxElement[],
  normX: number,
  normY: number,
  windowBounds?: WindowBounds | null
): PrunedAxElement | null {
  if (!windowBounds || windowBounds.width <= 0 || windowBounds.height <= 0) {
    return null;
  }
  const px = windowBounds.x + normX * windowBounds.width;
  const py = windowBounds.y + normY * windowBounds.height;

  const hits = elements
    .filter((el) => {
      if (!el.frame) {
        return false;
      }
      return (
        px >= el.frame.x &&
        px <= el.frame.x + el.frame.w &&
        py >= el.frame.y &&
        py <= el.frame.y + el.frame.h
      );
    })
    .sort((a, b) => {
      const areaA = (a.frame?.w ?? 0) * (a.frame?.h ?? 0);
      const areaB = (b.frame?.w ?? 0) * (b.frame?.h ?? 0);
      return areaA - areaB;
    });

  return hits[0] ?? null;
}

function parseScrollDirection(step: QaStep): ScrollDirection {
  const dy = step.delta_y ?? 0;
  const dx = step.delta_x ?? 0;
  if (Math.abs(dy) >= Math.abs(dx)) {
    return dy < 0 ? ScrollDirection.Up : ScrollDirection.Down;
  }
  return dx < 0 ? ScrollDirection.Left : ScrollDirection.Right;
}

async function executeElementAction(
  adapter: DriverAdapter,
  pid: number,
  windowId: bigint,
  step: QaStep,
  element: PrunedAxElement,
  windowBounds?: WindowBounds | null
): Promise<void> {
  if (!element.element_token) {
    throw new Error(
      `Element [${element.ax_index}] (${element.role}) has no element_token.`
    );
  }
  const deliveryMode = resolveDeliveryMode(step);
  const resolveAfterRefresh = (els: PrunedAxElement[]): PrunedAxElement | null => {
    if (element.automation_id) {
      const byId = els.find((e) => e.automation_id === element.automation_id);
      if (byId) return byId;
    }
    if (element.label) {
      const byRoleLabel = els.find(
        (e) => e.role === element.role && e.label === element.label
      );
      if (byRoleLabel) return byRoleLabel;
    }
    return (
      els.find(
        (e) =>
          e.role === element.role && e.sibling_index === element.sibling_index
      ) ?? null
    );
  };

  switch (step.action) {
    case "click": {
      const res = await adapter.clickElement(pid, windowId, element.element_token, {
        deliveryMode,
        previousElement: element,
        resolveElementAfterRefresh: resolveAfterRefresh,
      });
      if (res.effect === ActionEffect.Refused) {
        throw new Error(
          `Click refused: ${res.error?.code ?? "unknown"} ${res.error?.hint ?? ""}`.trim()
        );
      }
      return;
    }
    case "double_click": {
      const res = await adapter.doubleClickElement(
        pid,
        windowId,
        element.element_token,
        {
          deliveryMode,
          previousElement: element,
          resolveElementAfterRefresh: resolveAfterRefresh,
        }
      );
      if (res.isError) {
        throw new Error(`double_click failed: ${res.errorCode ?? res.text}`);
      }
      return;
    }
    case "right_click": {
      const res = await adapter.rightClickElement(
        pid,
        windowId,
        element.element_token,
        {
          deliveryMode,
          previousElement: element,
          resolveElementAfterRefresh: resolveAfterRefresh,
        }
      );
      if (res.isError) {
        throw new Error(`right_click failed: ${res.errorCode ?? res.text}`);
      }
      return;
    }
    case "type": {
      const res = await adapter.typeText(pid, windowId, step.value ?? "", {
        targetElement: element,
        deliveryMode,
        resolveElementAfterRefresh: resolveAfterRefresh,
      });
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
      const x = element.frame && windowBounds
        ? Math.round(element.frame.x - windowBounds.x + element.frame.w / 2)
        : Math.round((windowBounds?.width ?? 400) / 2);
      const y = element.frame && windowBounds
        ? Math.round(element.frame.y - windowBounds.y + element.frame.h / 2)
        : Math.round((windowBounds?.height ?? 300) / 2);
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

async function executePixelFallbackAction(
  adapter: DriverAdapter,
  pid: number,
  windowId: bigint,
  step: QaStep,
  normX: number,
  normY: number
): Promise<void> {
  const deliveryMode = resolveDeliveryMode(step);
  const res = await adapter.clickNormalizedPixel(
    pid,
    windowId,
    normX,
    normY,
    deliveryMode
  );
  if (res.effect === ActionEffect.Refused) {
    throw new Error(
      `Pixel click refused: ${res.error?.code ?? "unknown"} ${res.error?.hint ?? ""}`.trim()
    );
  }
  if (step.action === "type") {
    const typeRes = await adapter.typeText(pid, windowId, step.value ?? "");
    if (typeRes.isError) {
      throw new Error(`type after pixel focus failed: ${typeRes.errorCode ?? typeRes.text}`);
    }
  }
}

function elementToNormBox(
  el: PrunedAxElement | null,
  windowBounds?: WindowBounds | null
): [number, number, number, number] | null {
  if (!el?.frame || !windowBounds || windowBounds.width <= 0 || windowBounds.height <= 0) {
    return null;
  }
  const clamp = (n: number): number => Math.min(1, Math.max(0, n));
  const x1 = clamp((el.frame.x - windowBounds.x) / windowBounds.width);
  const y1 = clamp((el.frame.y - windowBounds.y) / windowBounds.height);
  const x2 = clamp((el.frame.x + el.frame.w - windowBounds.x) / windowBounds.width);
  const y2 = clamp((el.frame.y + el.frame.h - windowBounds.y) / windowBounds.height);
  if (x1 >= x2 || y1 >= y2) {
    return null;
  }
  return [x1, y1, x2, y2];
}

function truncateStr(s: string, maxLen: number): string {
  if (s.length <= maxLen) {
    return s;
  }
  return `${s.slice(0, Math.max(0, maxLen - 3))}...`;
}

export function fitCompactSummary(summary: RunSummary): RunSummary {
  const maxChars = 1800;
  const serializedLength = (candidate: RunSummary): number =>
    `${JSON.stringify(candidate, null, 2)}\n`.length;

  let candidate: RunSummary = {
    ...summary,
    assertions: summary.assertions.map((a) => ({
      ...a,
      detail: truncateStr(a.detail, 120),
    })),
    visual_bug: summary.visual_bug
      ? {
          ...summary.visual_bug,
          reasoning: truncateStr(summary.visual_bug.reasoning, 160),
        }
      : null,
  };

  if (serializedLength(candidate) <= maxChars) {
    return candidate;
  }

  candidate = {
    ...candidate,
    assertions: candidate.assertions.map((a) => ({
      ...a,
      detail: truncateStr(a.detail, 48),
    })),
    visual_bug: candidate.visual_bug
      ? {
          ...candidate.visual_bug,
          reasoning: truncateStr(candidate.visual_bug.reasoning, 64),
        }
      : null,
  };

  if (serializedLength(candidate) <= maxChars) {
    return candidate;
  }

  candidate = {
    ...candidate,
    assertions: candidate.assertions.map((a) => ({
      ...a,
      detail: truncateStr(a.detail, 20),
    })),
    visual_bug: candidate.visual_bug
      ? {
          ...candidate.visual_bug,
          reasoning: truncateStr(candidate.visual_bug.reasoning, 32),
        }
      : null,
  };

  if (serializedLength(candidate) <= maxChars) {
    return candidate;
  }

  candidate = {
    ...candidate,
    vlm_base_url:
      candidate.vlm_base_url !== null
        ? truncateStr(candidate.vlm_base_url, 64)
        : null,
    vlm_model:
      candidate.vlm_model !== null ? truncateStr(candidate.vlm_model, 64) : null,
  };

  if (serializedLength(candidate) <= maxChars) {
    return candidate;
  }

  candidate = {
    ...candidate,
    vlm_base_url:
      candidate.vlm_base_url !== null
        ? truncateStr(candidate.vlm_base_url, 32)
        : null,
    vlm_model:
      candidate.vlm_model !== null ? truncateStr(candidate.vlm_model, 32) : null,
  };

  return candidate;
}

export async function runSuite(
  specPath: string,
  options?: RunSuiteOptions
): Promise<RunSuiteResult> {
  const startedAt = Date.now();
  const cwd = options?.cwd ?? process.cwd();

  if (options?.vm === "lume") {
    checkLumeAvailability();
  }

  const absSpecPath = path.resolve(cwd, specPath);
  const rawYaml = fs.readFileSync(absSpecPath, "utf8");
  const spec: QaSpec = QaSpecSchema.parse(YAML.parse(rawYaml));
  const mode: RunMode = normalizeRunMode(options?.mode ?? "replay_strict");
  const suiteSlug = slugifySuiteName(spec.name);
  const cachePath = getCachePath(spec.name, cwd);
  const existingCache = readLockCache(cachePath);

  const testProfileDir =
    options?.testProfile ??
    spec.testProfile?.defaultDir ??
    path.join(os.tmpdir(), `deskqa-profile-${suiteSlug}`);

  if (spec.testProfile?.cleanBeforeRun !== false) {
    fs.rmSync(testProfileDir, { recursive: true, force: true });
  }
  fs.mkdirSync(testProfileDir, { recursive: true });

  const interpolatedArgs = [
    ...spec.app.args.map((a) =>
      a.replaceAll("${TEST_PROFILE_DIR}", testProfileDir)
    ),
    ...(options?.appArgs ?? []),
  ];

  const appCwd = spec.app.cwd ? path.resolve(cwd, spec.app.cwd) : cwd;
  const firstEntryArg = interpolatedArgs.find((a) => !a.startsWith("-"));
  const targetDir = firstEntryArg
    ? path.resolve(appCwd, firstEntryArg)
    : appCwd;

  const runId = generateRunId();
  const runDir = path.resolve(cwd, ".qa-runs", runId);
  fs.mkdirSync(runDir, { recursive: true });

  const eventsPath = path.join(runDir, "events.ndjson");
  const summaryPath = path.join(runDir, "summary.json");
  const stderrLogPath = path.join(runDir, "app-stderr.log");
  const screenshotsDir = path.join(runDir, "screenshots");

  const writeScreenshotArtifact = async (
    filename: string,
    pngBuffer: Buffer,
    annotations: Array<{
      box?: [number, number, number, number] | null;
      label: string;
      color?: string;
    }>
  ): Promise<void> => {
    fs.mkdirSync(screenshotsDir, { recursive: true });
    const annotated = await annotateScreenshot(pngBuffer, annotations);
    fs.writeFileSync(path.join(screenshotsDir, filename), annotated);
  };

  const emitEvent = (type: string, data: Record<string, unknown> = {}): void => {
    const line = JSON.stringify({
      ts: new Date().toISOString(),
      type,
      ...data,
    });
    fs.appendFileSync(eventsPath, `${line}\n`, "utf8");
  };

  const writeAxSnapshotArtifact = (stepId: string, snap: DriverSnapshot): void => {
    const outPath = path.join(runDir, `ax-snapshot-${stepId}.json`);
    fs.writeFileSync(
      outPath,
      JSON.stringify(
        {
          step_id: stepId,
          ax_hash: snap.ax_hash,
          window_title: snap.window_title,
          elements: snap.elements,
        },
        null,
        2
      ),
      "utf8"
    );
  };

  const adapter = new DriverAdapter(options?.driver);
  let proc: ManagedProcess | undefined;
  let vlmInstance: VlmClient | undefined = options?.vlmClient;
  const getVlm = (): VlmClient => {
    if (!vlmInstance) {
      vlmInstance = new VlmClient();
    }
    return vlmInstance;
  };

  const stepResults: RunSummaryStep[] = [];
  const tiersUsedSet = new Set<string>();
  let llmCalls = 0;
  let visualBug: VisualBugTriage | null = null;
  let patchPath: string | null = null;
  const patches: PatchEntry[] = [];
  const updatedCacheSteps: Record<string, CachedStep> = {
    ...(existingCache?.steps ?? {}),
  };
  const recordedTraces: Array<{
    step_id: string;
    instruction: string;
    pruned_ax_tree: string;
    screenshot_relpath: string;
    grounding_action: GroundingAction;
  }> = [];
  let assertions: RunSummaryAssertion[] = [];
  let fatalError: Error | null = null;

  emitEvent("run_started", { run_id: runId, suite: spec.name, mode });

  try {
    await adapter.checkPermissions();

    proc = launchManagedProcess({
      command: spec.app.command,
      args: interpolatedArgs,
      cwd: appCwd,
      targetDir,
    });
    emitEvent("app_launched", { pid: proc.pid, binPath: proc.binPath });

    const win = await adapter.discoverWindow(proc.pid, spec.app.readinessTimeoutMs);
    emitEvent("window_discovered", {
      pid: proc.pid,
      window_id: win.windowId.toString(),
      title: win.title,
    });

    let currentSnap = await adapter.waitUntilStableOrExpect({
      pid: proc.pid,
      windowId: win.windowId,
      expect: { axStableMs: 300 },
      timeoutMs: spec.app.readinessTimeoutMs,
      requireNonEmptyElements: true,
    });

    for (const step of spec.steps) {
      let stepTier = "none";
      let stepOk = false;

      try {
        if (step.action === "wait") {
          stepTier = "wait";
          currentSnap = await adapter.waitUntilStableOrExpect({
            pid: proc.pid,
            windowId: win.windowId,
            expect: step.expect,
            timeoutMs: step.expect?.timeoutMs ?? spec.app.readinessTimeoutMs,
          });
          stepOk = true;
        } else if (
          (step.action === "press_key" ||
            step.action === "hotkey" ||
            step.action === "scroll") &&
          !step.target
        ) {
          stepTier = "direct_input";
          if (step.action === "press_key") {
            const res = await adapter.pressKey(
              proc.pid,
              win.windowId,
              step.key ?? step.value ?? ""
            );
            if (res.isError) throw new Error(res.errorCode ?? res.text);
          } else if (step.action === "hotkey") {
            const res = await adapter.hotkey(proc.pid, win.windowId, step.keys ?? []);
            if (res.isError) throw new Error(res.errorCode ?? res.text);
          } else {
            const bounds = currentSnap.raw_state.windowBounds;
            const res = await adapter.scroll(
              proc.pid,
              win.windowId,
              Math.round((bounds?.width ?? 400) / 2),
              Math.round((bounds?.height ?? 300) / 2),
              parseScrollDirection(step),
              3n,
              resolveDeliveryMode(step)
            );
            if (res.isError) throw new Error(res.errorCode ?? res.text);
          }
          stepOk = true;
        } else {
          // Refresh lightweight AX snapshot (no screenshot) for deterministic replay
          currentSnap = await adapter.getSnapshot(proc.pid, win.windowId, false);
          const cachedStep = existingCache?.steps[step.id];

          let executed = false;

          // Tier 1: element_background (0 LLM calls) in replay modes
          if (mode !== "discover" && cachedStep?.fingerprint) {
            const match = matchFingerprint(
              cachedStep.fingerprint,
              currentSnap.elements
            );
            if (match.matched && match.element) {
              stepTier =
                step.delivery === "foreground"
                  ? "foreground"
                  : "element_background";
              await executeElementAction(
                adapter,
                proc.pid,
                win.windowId,
                step,
                match.element,
                currentSnap.raw_state.windowBounds
              );
              executed = true;
              stepOk = true;
            } else {
              emitEvent("tier1_miss", {
                step_id: step.id,
                reason: match.reason,
                top_score: match.topScore,
                margin: match.margin,
              });
            }
          }

          // Tier 2: pixel_background / foreground (0 LLM calls) with false-pass guard
          if (!executed && mode !== "discover") {
            const hasCachedAxFingerprint = Boolean(cachedStep?.fingerprint);
            const hasSemanticExpect = Boolean(
              step.expect?.titleContains || step.expect?.elementPresent
            );
            const allowPixel =
              Boolean(cachedStep?.pixelHint) &&
              (!hasCachedAxFingerprint ||
                (step.allowPixelFallback === true && hasSemanticExpect));

            if (allowPixel && cachedStep?.pixelHint) {
              stepTier =
                step.delivery === "foreground"
                  ? "foreground"
                  : "pixel_background";
              await executePixelFallbackAction(
                adapter,
                proc.pid,
                win.windowId,
                step,
                cachedStep.pixelHint.norm_x,
                cachedStep.pixelHint.norm_y
              );
              executed = true;
              stepOk = true;
            } else if (hasCachedAxFingerprint && cachedStep?.pixelHint) {
              emitEvent("tier2_skipped", {
                step_id: step.id,
                reason: "cached_ax_fingerprint_missed_guard",
              });
            }
          }

          // Strict mode forbids Tier 3
          if (!executed && mode === "replay_strict") {
            writeAxSnapshotArtifact(step.id, currentSnap);
            throw new Error(
              `Step "${step.id}" failed Tier-1 replay in replay_strict mode (LLM calls forbidden).`
            );
          }

          // Tier 3: VLM Grounding / Self-Heal
          if (!executed) {
            const snapWithShot = await adapter.getSnapshot(
              proc.pid,
              win.windowId,
              true
            );
            currentSnap = snapWithShot;
            if (!snapWithShot.screenshot_buffer) {
              throw new Error(
                `Missing window screenshot for Tier-3 grounding on step "${step.id}".`
              );
            }

            const vlm = getVlm();
            llmCalls += 1;
            const instruction = buildStepInstruction(
              step,
              cachedStep?.fingerprint
            );
            const roleByAxIndex = Object.fromEntries(
              snapWithShot.elements.map((e) => [e.ax_index, e.role])
            );
            let groundingOk = false;
            let grounding: GroundingAction;
            try {
              grounding = await vlm.groundAction({
                screenshotBuffer: snapWithShot.screenshot_buffer,
                instruction,
                prunedAxTree: snapWithShot.tree_text,
                validAxIndices: snapWithShot.elements.map((e) => e.ax_index),
                stepId: step.id,
                ...(step.target?.role ? { expectedRole: step.target.role } : {}),
                roleByAxIndex,
              });
              groundingOk = true;
            } finally {
              const meta = vlm.getEndpointMetadata();
              emitEvent("vlm_call", {
                purpose: "grounding",
                step_id: step.id,
                ok: groundingOk,
                vlm_base_url: meta.baseUrl,
                vlm_model: meta.model,
              });
            }

            let groundedEl: PrunedAxElement | null = null;
            if (grounding.strategy === "ax_index" && grounding.ax_index !== null) {
              groundedEl =
                snapWithShot.elements.find(
                  (e) => e.ax_index === grounding.ax_index
                ) ?? null;
            } else if (
              grounding.strategy === "pixel" &&
              grounding.norm_x !== null &&
              grounding.norm_y !== null
            ) {
              groundedEl = findElementAtNormalizedPixel(
                snapWithShot.elements,
                grounding.norm_x,
                grounding.norm_y,
                snapWithShot.raw_state.windowBounds
              );
            }

            if (groundedEl && groundedEl.element_token) {
              await executeElementAction(
                adapter,
                proc.pid,
                win.windowId,
                step,
                groundedEl,
                snapWithShot.raw_state.windowBounds
              );
            } else if (
              grounding.strategy === "pixel" &&
              grounding.norm_x !== null &&
              grounding.norm_y !== null
            ) {
              await executePixelFallbackAction(
                adapter,
                proc.pid,
                win.windowId,
                step,
                grounding.norm_x,
                grounding.norm_y
              );
            } else {
              writeAxSnapshotArtifact(step.id, snapWithShot);
              throw new Error(
                `Tier-3 grounding returned unexecutable target for step "${step.id}".`
              );
            }

            stepTier = "vlm_tier3";
            stepOk = true;
            writeAxSnapshotArtifact(step.id, snapWithShot);

            if (mode === "replay_with_heal" || mode === "auto_apply") {
              const healedBox =
                elementToNormBox(groundedEl, snapWithShot.raw_state.windowBounds) ??
                (grounding.norm_x !== null && grounding.norm_y !== null
                  ? [
                      Math.max(0, grounding.norm_x - 0.03),
                      Math.max(0, grounding.norm_y - 0.03),
                      Math.min(1, grounding.norm_x + 0.03),
                      Math.min(1, grounding.norm_y + 0.03),
                    ]
                  : null);
              await writeScreenshotArtifact(
                `${step.id}-healed.png`,
                snapWithShot.screenshot_buffer,
                [
                  {
                    box: healedBox,
                    label: `HEALED: ${step.id}`,
                    color: "#b45309",
                  },
                ]
              );
            }

            if (options?.recordTrace) {
              const traceScreenshotsDir = path.resolve(
                cwd,
                ".qa-traces",
                runId,
                "screenshots"
              );
              fs.mkdirSync(traceScreenshotsDir, { recursive: true });
              const tracePngPath = path.join(traceScreenshotsDir, `${step.id}.png`);
              fs.writeFileSync(tracePngPath, snapWithShot.screenshot_buffer);
              recordedTraces.push({
                step_id: step.id,
                instruction,
                pruned_ax_tree: snapWithShot.tree_text,
                screenshot_relpath: `.qa-traces/${runId}/screenshots/${step.id}.png`,
                grounding_action: grounding,
              });
            }

            const newFingerprint = groundedEl
              ? buildFingerprintFromElement(groundedEl)
              : undefined;
            const newPixelHint = groundedEl
              ? buildPixelHintFromElement(
                  groundedEl,
                  snapWithShot.raw_state.windowBounds
                )
              : grounding.norm_x !== null && grounding.norm_y !== null
                ? { norm_x: grounding.norm_x, norm_y: grounding.norm_y }
                : undefined;

            const cachedStrategy: CachedStep["strategy"] =
              step.delivery === "foreground"
                ? "foreground"
                : groundedEl?.element_token
                  ? "element_background"
                  : "pixel_background";

            updatedCacheSteps[step.id] = {
              strategy: cachedStrategy,
              ...(newFingerprint ? { fingerprint: newFingerprint } : {}),
              ...(newPixelHint ? { pixelHint: newPixelHint } : {}),
              updatedAt: new Date().toISOString(),
            };

            if (mode === "replay_with_heal") {
              patches.push({
                step_id: step.id,
                ...(cachedStep?.fingerprint
                  ? { old_fingerprint: cachedStep.fingerprint }
                  : {}),
                ...(newFingerprint ? { new_fingerprint: newFingerprint } : {}),
                ...(newPixelHint ? { new_pixel_hint: newPixelHint } : {}),
                strategy: cachedStrategy,
                vlm_reasoning: grounding.reasoning,
              });
            }
          }

          // Post-step deterministic wait
          currentSnap = await adapter.waitUntilStableOrExpect({
            pid: proc.pid,
            windowId: win.windowId,
            expect: {
              ...step.expect,
              axStableMs: step.expect?.axStableMs ?? 0,
            },
            timeoutMs: step.expect?.timeoutMs ?? spec.app.readinessTimeoutMs,
          });
        }

        tiersUsedSet.add(stepTier);
        stepResults.push({ id: step.id, tier: stepTier, ok: stepOk });
        emitEvent("step_completed", {
          step_id: step.id,
          tier: stepTier,
          ok: stepOk,
        });
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        if (stepTier === "none") {
          stepTier = "failed";
        }
        tiersUsedSet.add(stepTier);
        stepResults.push({ id: step.id, tier: stepTier, ok: false });
        writeAxSnapshotArtifact(step.id, currentSnap);
        try {
          const failSnap = await adapter.getSnapshot(proc.pid, win.windowId, true);
          if (failSnap.screenshot_buffer) {
            await writeScreenshotArtifact(
              `${step.id}-failed.png`,
              failSnap.screenshot_buffer,
              [{ label: `FAILED: ${step.id}`, color: "#b91c1c" }]
            );
          }
        } catch {
          // ignore if window/process already exited
        }
        emitEvent("step_failed", {
          step_id: step.id,
          tier: stepTier,
          error: message,
        });
        break;
      }
    }

    // Evaluate deterministic assertions BEFORE teardown!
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
        const detSnap = await adapter.getSnapshot(proc.pid, win.windowId, true);
        if (detSnap.screenshot_buffer) {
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
        }
      } catch {
        // ignore if screenshot capture fails
      }
    }

    // Evaluate visual_check assertions
    const visualChecks = spec.assertions.filter(
      (a) => a.type === "visual_check"
    );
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
          const snapShot = await adapter.getSnapshot(
            proc.pid,
            win.windowId,
            true
          );
          if (!snapShot.screenshot_buffer) {
            throw new Error("Missing screenshot for visual_check");
          }
          const vlm = getVlm();
          llmCalls += 1;
          let triageOk = false;
          try {
            visualBug = await vlm.triageVisualBug({
              screenshotBuffer: snapShot.screenshot_buffer,
              contextText: `Suite: ${spec.name}, window: ${snapShot.window_title ?? ""}`,
            });
            triageOk = true;
          } finally {
            const meta = vlm.getEndpointMetadata();
            emitEvent("vlm_call", {
              purpose: "visual_check",
              assertion_id: vc.id,
              ok: triageOk,
              vlm_base_url: meta.baseUrl,
              vlm_model: meta.model,
            });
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
            detail: `visual_check error: ${(err as Error).message}`,
          });
        }
      }
    }

    fs.writeFileSync(stderrLogPath, proc.getStderrText(), "utf8");
  } catch (err) {
    fatalError = err instanceof Error ? err : new Error(String(err));
    emitEvent("run_error", { error: fatalError.message });
    if (proc) {
      fs.writeFileSync(stderrLogPath, proc.getStderrText(), "utf8");
    }
  } finally {
    await proc?.terminate();
    await adapter.shutdown();
  }

  const allStepsOk =
    stepResults.length === spec.steps.length && stepResults.every((s) => s.ok);
  const allDetOk = assertions
    .filter((a) => a.type !== "visual_check")
    .every((a) => a.ok);
  const allAssertionsOk = assertions.every((a) => a.ok);

  if (options?.recordTrace && recordedTraces.length > 0) {
    const traceDir = path.resolve(cwd, ".qa-traces", runId);
    fs.mkdirSync(traceDir, { recursive: true });
    const verified = !fatalError && allStepsOk && allDetOk;
    const bundle = TraceBundleSchema.parse({
      version: 1,
      run_id: runId,
      suite: spec.name,
      created_at: new Date().toISOString(),
      steps: recordedTraces.map((t) => ({
        ...t,
        verified_by_assertions: verified,
      })),
    });
    fs.writeFileSync(
      path.join(traceDir, "trace.json"),
      `${JSON.stringify(bundle, null, 2)}\n`,
      "utf8"
    );
    emitEvent("trace_recorded", {
      run_id: runId,
      steps: bundle.steps.length,
      verified_by_assertions: verified,
    });
  }

  if (
    !fatalError &&
    (mode === "discover" || mode === "auto_apply") &&
    allStepsOk &&
    allDetOk &&
    Object.keys(updatedCacheSteps).length > 0
  ) {
    const nextCache: LockCache = {
      version: 1,
      suite: spec.name,
      updatedAt: new Date().toISOString(),
      steps: updatedCacheSteps,
    };
    writeLockCache(cachePath, nextCache);
    emitEvent("cache_written", { cache_path: cachePath });
  }

  if (mode === "replay_with_heal" && patches.length > 0) {
    const patchFilePath = path.join(runDir, `${suiteSlug}.patch.json`);
    const patchDoc = PatchFileSchema.parse({
      version: 1,
      run_id: runId,
      suite: spec.name,
      cache_path: path.relative(cwd, cachePath),
      status: "pending",
      patches,
    });
    fs.writeFileSync(
      patchFilePath,
      `${JSON.stringify(patchDoc, null, 2)}\n`,
      "utf8"
    );
    patchPath = path.relative(cwd, patchFilePath);
    emitEvent("patch_written", { patch_path: patchPath });
  }

  const status: RunSummary["status"] = fatalError
    ? "error"
    : allStepsOk && allAssertionsOk
      ? "passed"
      : "failed";
  const exitCode = status === "passed" ? 0 : 1;
  const vlmMetadata =
    llmCalls > 0
      ? (vlmInstance?.getEndpointMetadata() ?? { baseUrl: null, model: null })
      : { baseUrl: null, model: null };

  const rawSummary: RunSummary = {
    run_id: runId,
    suite: spec.name,
    mode,
    status,
    exit_code: exitCode,
    duration_ms: Date.now() - startedAt,
    llm_calls: llmCalls,
    vlm_base_url: vlmMetadata.baseUrl,
    vlm_model: vlmMetadata.model,
    tiers_used: Array.from(tiersUsedSet),
    steps: stepResults,
    assertions,
    visual_bug: visualBug,
    patch_path: patchPath,
  };

  const summary = RunSummarySchema.parse(fitCompactSummary(rawSummary));
  fs.writeFileSync(summaryPath, `${JSON.stringify(summary, null, 2)}\n`, "utf8");
  emitEvent("run_finished", {
    status: summary.status,
    exit_code: summary.exit_code,
    llm_calls: llmCalls,
    vlm_base_url: summary.vlm_base_url,
    vlm_model: summary.vlm_model,
  });

  return {
    summary,
    runDir,
    summaryPath,
    cachePath,
  };
}
