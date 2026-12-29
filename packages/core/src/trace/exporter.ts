import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { slugifySuiteName } from "../cache/lock-cache.js";
import {
  LiveTraceRecordSchema,
  TraceBundleSchema,
  type LiveTraceRecord,
} from "../schema/trace.js";

export interface ExportTracesOptions {
  outPath: string;
  tracesDir?: string;
  cwd?: string;
}

export interface ExportTracesResult {
  exported: number;
  skipped: number;
  outPath: string;
}

function getSafeUserIdentity(): { username: string; homedir: string } {
  let username = "";
  try {
    username = os.userInfo().username;
  } catch {
    username = process.env["USER"] ?? process.env["USERNAME"] ?? "";
  }
  const homedir = os.homedir();
  return { username, homedir };
}

export function sanitizeTraceString(
  input: string,
  identity = getSafeUserIdentity()
): string {
  let out = input;

  if (identity.homedir && identity.homedir.length > 1) {
    out = out.split(identity.homedir).join("/home/user");
    const posixHome = identity.homedir.replaceAll("\\", "/");
    if (posixHome !== identity.homedir) {
      out = out.split(posixHome).join("/home/user");
    }
  }

  out = out.replace(/\/Users\/[^/\\\s"']+/g, "/home/user");
  out = out.replace(/[A-Za-z]:\\Users\\[^/\\\s"']+/g, "C:\\Users\\user");

  if (identity.username && identity.username.length >= 2) {
    out = out.split(identity.username).join("user");
  }

  return out;
}

function sanitizeRecordStrings<T>(
  value: T,
  identity: { username: string; homedir: string }
): T {
  if (typeof value === "string") {
    return sanitizeTraceString(value, identity) as unknown as T;
  }
  if (Array.isArray(value)) {
    return value.map((item) => sanitizeRecordStrings(item, identity)) as unknown as T;
  }
  if (value !== null && typeof value === "object") {
    const result: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      result[k] = sanitizeRecordStrings(v, identity);
    }
    return result as T;
  }
  return value;
}

export async function exportTraces(
  options: ExportTracesOptions
): Promise<ExportTracesResult> {
  const cwd = options.cwd ?? process.cwd();
  const tracesDir = options.tracesDir
    ? path.resolve(cwd, options.tracesDir)
    : path.resolve(cwd, ".qa-traces");
  const outPath = path.resolve(cwd, options.outPath);

  fs.mkdirSync(path.dirname(outPath), { recursive: true });

  if (!fs.existsSync(tracesDir)) {
    fs.writeFileSync(outPath, "", "utf8");
    return { exported: 0, skipped: 0, outPath };
  }

  const identity = getSafeUserIdentity();
  const entries = fs
    .readdirSync(tracesDir, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name)
    .sort();

  const lines: string[] = [];
  let exported = 0;
  let skipped = 0;

  for (const runFolder of entries) {
    const traceJsonPath = path.join(tracesDir, runFolder, "trace.json");
    if (!fs.existsSync(traceJsonPath)) {
      continue;
    }

    const raw = JSON.parse(fs.readFileSync(traceJsonPath, "utf8")) as Record<
      string,
      unknown
    >;
    if (raw["version"] !== 2) {
      // Skip legacy v1 AX traces
      continue;
    }

    const bundle = TraceBundleSchema.parse(raw);

    for (const step of bundle.steps) {
      if (step.verified_by_assertions !== true) {
        skipped += 1;
        continue;
      }

      const rawRecord: LiveTraceRecord = {
        id: `live-${bundle.run_id}-${step.step_id}`,
        task_type: "self_heal",
        template_id: "live_trace_replay",
        theme_id: slugifySuiteName(bundle.suite),
        screenshot_path: step.screenshot_relpath,
        instruction: step.instruction,
        ...(step.target_norm_box !== undefined
          ? { target_norm_box: step.target_norm_box }
          : {}),
        grounding_action: step.grounding_action,
        verified_by_assertions: true,
      };

      const sanitized = LiveTraceRecordSchema.parse(
        sanitizeRecordStrings(rawRecord, identity)
      );
      lines.push(JSON.stringify(sanitized));
      exported += 1;
    }
  }

  fs.writeFileSync(
    outPath,
    lines.length > 0 ? `${lines.join("\n")}\n` : "",
    "utf8"
  );

  return {
    exported,
    skipped,
    outPath,
  };
}
