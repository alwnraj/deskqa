import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import YAML from "yaml";
import type { CuaDriverLike } from "@trycua/cua-driver";
import { DriverAdapter } from "../driver/adapter.js";
import {
  launchManagedProcess,
  type ManagedProcess,
} from "../driver/process-manager.js";
import { QaSpecSchema } from "../schema/qa-spec.js";

export interface InspectOptions {
  appArgs?: string[];
  timeoutMs?: number;
  cwd?: string;
  outPath?: string;
  driver?: CuaDriverLike;
}

export interface InspectResult {
  target: string;
  pid: number;
  window_id: string;
  app_name: string | null;
  window_title: string | null;
  snapshot_id: string | null;
  frame_hash: string;
  screenshot_width: number;
  screenshot_height: number;
  screenshot_path: string | null;
  screenshot_base64?: string;
}

interface ResolvedInspectTarget {
  command: string;
  args: string[];
  cwd: string;
  targetDir?: string;
  timeoutMs: number;
}

function resolveTarget(target: string, options?: InspectOptions): ResolvedInspectTarget {
  const cwd = options?.cwd ?? process.cwd();
  const absTarget = path.resolve(cwd, target);
  const extraArgs = options?.appArgs ?? [];

  if (
    (absTarget.endsWith(".yaml") || absTarget.endsWith(".yml")) &&
    fs.existsSync(absTarget)
  ) {
    const raw = fs.readFileSync(absTarget, "utf8");
    const parsed = QaSpecSchema.parse(YAML.parse(raw));
    const tempProfileDir =
      parsed.testProfile?.defaultDir ??
      fs.mkdtempSync(path.join(os.tmpdir(), "deskqa-inspect-"));
    fs.mkdirSync(tempProfileDir, { recursive: true });

    const args = parsed.app.args.map((a) =>
      a.replaceAll("${TEST_PROFILE_DIR}", tempProfileDir)
    );
    return {
      command: parsed.app.command,
      args: [...args, ...extraArgs],
      cwd: parsed.app.cwd ? path.resolve(cwd, parsed.app.cwd) : cwd,
      timeoutMs: options?.timeoutMs ?? parsed.app.readinessTimeoutMs,
    };
  }

  if (fs.existsSync(absTarget)) {
    const stat = fs.statSync(absTarget);
    if (stat.isDirectory() || absTarget.endsWith(".js")) {
      return {
        command: "electron",
        args: [absTarget, ...extraArgs],
        cwd,
        targetDir: stat.isDirectory() ? absTarget : path.dirname(absTarget),
        timeoutMs: options?.timeoutMs ?? 10000,
      };
    }
  }

  return {
    command: target,
    args: [...extraArgs],
    cwd,
    timeoutMs: options?.timeoutMs ?? 10000,
  };
}

export async function inspectTarget(
  target: string,
  options?: InspectOptions
): Promise<InspectResult> {
  const resolved = resolveTarget(target, options);
  const adapter = new DriverAdapter(options?.driver);
  let proc: ManagedProcess | undefined;

  try {
    await adapter.checkPermissions();

    proc = launchManagedProcess({
      command: resolved.command,
      args: resolved.args,
      cwd: resolved.cwd,
      targetDir: resolved.targetDir,
    });

    const win = await adapter.discoverWindow(proc.pid, resolved.timeoutMs);
    const snap = await adapter.waitUntilVisuallyStable({
      pid: proc.pid,
      windowId: win.windowId,
      expect: { visualStableMs: 300 },
      timeoutMs: resolved.timeoutMs,
    });

    let screenshotPath: string | null = null;
    if (options?.outPath) {
      screenshotPath = path.resolve(options.cwd ?? process.cwd(), options.outPath);
      fs.mkdirSync(path.dirname(screenshotPath), { recursive: true });
      fs.writeFileSync(screenshotPath, snap.screenshot_buffer);
    }

    return {
      target,
      pid: proc.pid,
      window_id: win.windowId.toString(),
      app_name: snap.app_name,
      window_title: snap.window_title,
      snapshot_id: snap.snapshot_id,
      frame_hash: snap.frame_hash,
      screenshot_width: snap.screenshot_width,
      screenshot_height: snap.screenshot_height,
      screenshot_path: screenshotPath,
      ...(screenshotPath
        ? {}
        : { screenshot_base64: snap.screenshot_buffer.toString("base64") }),
    };
  } finally {
    await proc?.terminate();
    await adapter.shutdown();
  }
}
