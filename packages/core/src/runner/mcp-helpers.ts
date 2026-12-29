import fs from "node:fs";
import path from "node:path";
import type { CuaDriverLike } from "@trycua/cua-driver";
import YAML from "yaml";
import { slugifySuiteName } from "../cache/lock-cache.js";
import {
  PatchFileSchema,
  RunSummarySchema,
  type PatchFile,
  type RunSummary,
} from "../schema/cache.js";
import {
  QaSpecSchema,
  type QaSpec,
  type QaStep,
} from "../schema/qa-spec.js";
import { assertSafeRunId } from "./approve.js";
import { inspectTarget } from "./inspect.js";

export interface InspectFailureResult {
  run_id: string;
  run_dir: string;
  summary: RunSummary;
  stderr_tail: string;
  ax_snapshots: Array<{ file: string; data: unknown }>;
  patch: PatchFile | null;
  screenshots: string[];
}

export interface AuthorTestOptions {
  appPath: string;
  name?: string;
  outputPath?: string;
  testProfileDir?: string;
  cwd?: string;
  driver?: CuaDriverLike;
}

export interface AuthorTestResult {
  yaml: string;
  spec: QaSpec;
  output_path: string | null;
}

function readTail(filePath: string, maxBytes = 4096): string {
  if (!fs.existsSync(filePath)) {
    return "";
  }
  const buf = fs.readFileSync(filePath);
  if (buf.length <= maxBytes) {
    return buf.toString("utf8");
  }
  return buf.subarray(buf.length - maxBytes).toString("utf8");
}

export async function inspectFailure(
  runId: string,
  cwd?: string
): Promise<InspectFailureResult> {
  assertSafeRunId(runId);
  const baseDir = cwd ?? process.cwd();
  const runDir = path.resolve(baseDir, ".qa-runs", runId);

  if (!fs.existsSync(runDir)) {
    throw new Error(`Run directory not found: ${runDir}`);
  }

  const summaryPath = path.join(runDir, "summary.json");
  if (!fs.existsSync(summaryPath)) {
    throw new Error(`summary.json not found in run directory: ${runDir}`);
  }

  const rawSummary: unknown = JSON.parse(fs.readFileSync(summaryPath, "utf8"));
  const normalizedSummary =
    rawSummary && typeof rawSummary === "object" && !Array.isArray(rawSummary)
      ? (() => {
          const obj = { ...(rawSummary as Record<string, unknown>) };
          if (obj["exit_code"] === undefined) {
            obj["exit_code"] = obj["status"] === "passed" ? 0 : 1;
          }
          if (obj["vlm_base_url"] === undefined) {
            obj["vlm_base_url"] = null;
          }
          if (obj["vlm_model"] === undefined) {
            obj["vlm_model"] = null;
          }
          return obj;
        })()
      : rawSummary;

  const summary = RunSummarySchema.parse(normalizedSummary);
  const stderrTail = readTail(path.join(runDir, "app-stderr.log"), 4096);

  const dirEntries = fs.readdirSync(runDir).sort();
  const axSnapshots = dirEntries
    .filter((f) => f.startsWith("ax-snapshot-") && f.endsWith(".json"))
    .map((f) => ({
      file: f,
      data: JSON.parse(fs.readFileSync(path.join(runDir, f), "utf8")) as unknown,
    }));

  const patchName = dirEntries.find((f) => f.endsWith(".patch.json"));
  const patch = patchName
    ? PatchFileSchema.parse(
        JSON.parse(fs.readFileSync(path.join(runDir, patchName), "utf8"))
      )
    : null;

  const screenshotsDir = path.join(runDir, "screenshots");
  const screenshots = fs.existsSync(screenshotsDir)
    ? fs
        .readdirSync(screenshotsDir)
        .filter((f) => f.endsWith(".png"))
        .sort()
        .map((f) => path.join(screenshotsDir, f))
    : [];

  return {
    run_id: runId,
    run_dir: runDir,
    summary,
    stderr_tail: stderrTail,
    ax_snapshots: axSnapshots,
    patch,
    screenshots,
  };
}

function buildStepId(role: string, title: string | null, index: number): string {
  const base = title
    ? slugifySuiteName(title)
    : slugifySuiteName(role.replace(/^AX/i, ""));
  return `step-${index + 1}-${base}`.slice(0, 48);
}

export async function authorTest(
  options: AuthorTestOptions
): Promise<AuthorTestResult> {
  const baseDir = options.cwd ?? process.cwd();
  const inspection = await inspectTarget(options.appPath, {
    cwd: baseDir,
    driver: options.driver,
  });

  const suiteName = slugifySuiteName(
    options.name ??
      inspection.app_name ??
      path.basename(options.appPath, path.extname(options.appPath))
  );
  const defaultProfileDir =
    options.testProfileDir ?? `/tmp/${suiteName}-profile`;

  const interactiveElements = inspection.elements.filter((el) => {
    const isTextInput = el.role === "AXTextArea" || el.role === "AXTextField";
    const isButtonLike =
      el.role === "AXButton" ||
      el.role === "AXCheckBox" ||
      el.role === "AXRadioButton" ||
      el.role === "AXMenuItem" ||
      el.role === "AXPopUpButton" ||
      el.role === "AXLink";
    return (isTextInput || isButtonLike) && el.enabled !== false;
  });

  const steps: QaStep[] = interactiveElements.slice(0, 8).map((el, idx) => {
    const isTextInput = el.role === "AXTextArea" || el.role === "AXTextField";
    return {
      id: buildStepId(el.role, el.label, idx),
      action: isTextInput ? "type" : "click",
      target: {
        role: el.role,
        ...(el.label ? { title: el.label } : {}),
        ...(el.automation_id ? { identifier: el.automation_id } : {}),
        ancestor_roles: el.ancestor_roles.slice(-2),
        sibling_index_hint: el.sibling_index,
        description: `${isTextInput ? "Enter text in" : "Click"} ${el.label ?? el.role}`,
      },
      ...(isTextInput ? { value: "Sample Input" } : { expect: { axStableMs: 300 } }),
    };
  });

  if (steps.length === 0) {
    steps.push({
      id: "wait-initial",
      action: "wait",
      expect: { axStableMs: 300 },
    });
  }

  const absTarget = path.resolve(baseDir, options.appPath);
  const isElectronApp =
    fs.existsSync(absTarget) &&
    (fs.statSync(absTarget).isDirectory() || absTarget.endsWith(".js"));

  const spec = QaSpecSchema.parse({
    version: 1,
    name: suiteName,
    app: {
      command: isElectronApp ? "electron" : options.appPath,
      args: isElectronApp
        ? [options.appPath, "--test-profile", "${TEST_PROFILE_DIR}"]
        : ["--test-profile", "${TEST_PROFILE_DIR}"],
      readinessTimeoutMs: 10000,
    },
    testProfile: {
      defaultDir: defaultProfileDir,
      cleanBeforeRun: true,
    },
    steps,
    assertions: [
      {
        id: "app-healthy",
        type: "process_alive",
        no_stderr_patterns: [
          "Uncaught Exception",
          "FATAL:",
          "UnhandledPromiseRejection",
        ],
      },
      {
        id: "no-visual-bugs",
        type: "visual_check",
        fail_on_severity: ["major", "blocker"],
      },
    ],
  });

  const yamlText = YAML.stringify(spec);
  let resolvedOutputPath: string | null = null;
  if (options.outputPath) {
    resolvedOutputPath = path.resolve(baseDir, options.outputPath);
    fs.mkdirSync(path.dirname(resolvedOutputPath), { recursive: true });
    fs.writeFileSync(resolvedOutputPath, yamlText, "utf8");
  }

  return {
    yaml: yamlText,
    spec,
    output_path: resolvedOutputPath,
  };
}
