import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import YAML from "yaml";
import type { CuaDriverLike } from "@trycua/cua-driver";
import { DriverAdapter } from "../driver/adapter.js";
import type { PrunedAxElement } from "../driver/ax-pruner.js";
import {
  launchManagedProcess,
  type ManagedProcess,
} from "../driver/process-manager.js";
import { QaSpecSchema } from "../schema/qa-spec.js";

export interface InspectOptions {
  appArgs?: string[];
  timeoutMs?: number;
  cwd?: string;
  driver?: CuaDriverLike;
}

export interface InspectResult {
  target: string;
  pid: number;
  window_id: string;
  app_name: string | null;
  window_title: string | null;
  snapshot_id: string | null;
  ax_hash: string;
  elements: PrunedAxElement[];
  tree_markdown: string | null;
}

interface ResolvedInspectTarget {
  command: string;
  args: string[];
  cwd: string;
  targetDir?: string;
  timeoutMs: number;
  tempProfileDir?: string;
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
      tempProfileDir,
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
    const snap = await adapter.waitUntilStableOrExpect({
      pid: proc.pid,
      windowId: win.windowId,
      expect: { axStableMs: 300 },
      timeoutMs: resolved.timeoutMs,
      requireNonEmptyElements: true,
    });

    return {
      target,
      pid: proc.pid,
      window_id: win.windowId.toString(),
      app_name: snap.app_name,
      window_title: snap.window_title,
      snapshot_id: snap.snapshot_id,
      ax_hash: snap.ax_hash,
      elements: snap.elements,
      tree_markdown: snap.tree_markdown,
    };
  } finally {
    await proc?.terminate();
    await adapter.shutdown();
  }
}
