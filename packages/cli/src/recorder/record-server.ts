import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import {
  ClickButton,
  DriverAdapter,
  QaSpecSchema,
  cropVisualPatch,
  getCachePatchRelPath,
  getCachePath,
  launchManagedProcess,
  slugifySuiteName,
  stringifyYaml,
  writeLockCache,
  type CachedStep,
  type CuaDriverLike,
  type ManagedProcess,
  type NormalizedBox,
  type QaStep,
  type VisualSnapshot,
} from "@deskqa/core";
import { renderRecorderHtml } from "./html.js";

export interface RecordSessionOptions {
  target: string;
  name?: string;
  outPath?: string;
  testProfile?: string;
  appArgs?: string[];
  port?: number;
  openBrowser?: boolean;
  cwd?: string;
  driver?: CuaDriverLike;
}

export interface RecordedVisualStep {
  id: string;
  action: QaStep["action"];
  prompt?: string;
  value?: string;
  norm_x: number;
  norm_y: number;
  target_box: NormalizedBox;
  patch_buffer: Buffer;
  window_width: number;
  window_height: number;
}

export interface RunningRecordSession {
  url: string;
  port: number;
  close: () => Promise<void>;
  waitUntilClosed: Promise<void>;
}

function readJsonBody(req: http.IncomingMessage): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      try {
        const text = Buffer.concat(chunks).toString("utf8").trim();
        resolve(text ? (JSON.parse(text) as Record<string, unknown>) : {});
      } catch (err) {
        reject(err);
      }
    });
    req.on("error", reject);
  });
}

function sendJson(res: http.ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
  });
  res.end(payload);
}

function serializePublicSteps(steps: RecordedVisualStep[]) {
  return steps.map((s) => ({
    id: s.id,
    action: s.action,
    prompt: s.prompt,
    value: s.value,
    norm_x: s.norm_x,
    norm_y: s.norm_y,
    target_box: s.target_box,
    patch_base64: s.patch_buffer.toString("base64"),
  }));
}

function openUrlInBrowser(url: string): void {
  const cmd = process.platform === "darwin" ? "open" : "xdg-open";
  try {
    const child = spawn(cmd, [url], { stdio: "ignore", detached: true });
    child.unref();
  } catch {
    // non-fatal if browser launcher is unavailable
  }
}

export async function startRecordSession(
  options: RecordSessionOptions
): Promise<RunningRecordSession> {
  const cwd = options.cwd ?? process.cwd();
  const absTarget = path.resolve(cwd, options.target);
  const isLocalElectron =
    fs.existsSync(absTarget) &&
    (fs.statSync(absTarget).isDirectory() || absTarget.endsWith(".js"));

  const defaultName = slugifySuiteName(
    options.name ?? path.basename(options.target, path.extname(options.target))
  );
  const testProfileDir = path.resolve(
    options.testProfile ?? path.join(os.tmpdir(), `${defaultName}-record-profile`)
  );
  fs.mkdirSync(testProfileDir, { recursive: true });

  const command = isLocalElectron ? "electron" : options.target;
  const appArgs = isLocalElectron
    ? [options.target, "--test-profile", testProfileDir, ...(options.appArgs ?? [])]
    : [...(options.appArgs ?? [])];

  const adapter = new DriverAdapter(options.driver);
  let proc: ManagedProcess | undefined;
  let winId = 0n;
  let currentSnap: VisualSnapshot;
  const steps: RecordedVisualStep[] = [];
  let closed = false;

  let resolveClosed!: () => void;
  const waitUntilClosed = new Promise<void>((resolve) => {
    resolveClosed = resolve;
  });

  await adapter.checkPermissions();
  proc = launchManagedProcess({
    command,
    args: appArgs,
    cwd,
    targetDir: isLocalElectron
      ? fs.statSync(absTarget).isDirectory()
        ? absTarget
        : path.dirname(absTarget)
      : undefined,
  });

  try {
    const win = await adapter.discoverWindow(proc.pid, 10000);
    winId = win.windowId;
    currentSnap = await adapter.waitUntilVisuallyStable({
      pid: proc.pid,
      windowId: winId,
      expect: { visualStableMs: 300 },
      timeoutMs: 10000,
    });
  } catch (err) {
    await proc.terminate();
    await adapter.shutdown();
    throw err;
  }

  let server: http.Server;

  const close = async (): Promise<void> => {
    if (closed) {
      return;
    }
    closed = true;
    process.off("SIGINT", onSignal);
    process.off("SIGTERM", onSignal);
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
    }).catch(() => {});
    await proc?.terminate();
    await adapter.shutdown();
    resolveClosed();
  };

  const onSignal = () => {
    void close();
  };

  server = http.createServer(async (req, res) => {
    const reqUrl = new URL(req.url ?? "/", "http://127.0.0.1");
    try {
      if (req.method === "GET" && reqUrl.pathname === "/") {
        const html = renderRecorderHtml(defaultName);
        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
        res.end(html);
        return;
      }

      if (req.method === "GET" && reqUrl.pathname === "/api/state") {
        sendJson(res, 200, {
          name: defaultName,
          target: options.target,
          window_title: currentSnap.window_title,
          width: currentSnap.screenshot_width,
          height: currentSnap.screenshot_height,
          steps: serializePublicSteps(steps),
        });
        return;
      }

      if (req.method === "GET" && reqUrl.pathname === "/api/frame.png") {
        currentSnap = await adapter.getSnapshot(proc!.pid, winId);
        res.writeHead(200, {
          "Content-Type": "image/png",
          "Cache-Control": "no-store",
        });
        res.end(currentSnap.screenshot_buffer);
        return;
      }

      if (req.method === "POST" && reqUrl.pathname === "/api/step") {
        const body = await readJsonBody(req);
        const action = String(body["action"] ?? "click") as QaStep["action"];
        const prompt =
          typeof body["prompt"] === "string" && body["prompt"].trim().length > 0
            ? body["prompt"].trim()
            : undefined;
        const value =
          typeof body["value"] === "string" ? body["value"] : undefined;
        const normX = Math.min(1, Math.max(0, Number(body["norm_x"] ?? 0.5)));
        const normY = Math.min(1, Math.max(0, Number(body["norm_y"] ?? 0.5)));
        const rawBox = body["target_box"];
        const inputBox =
          Array.isArray(rawBox) &&
          rawBox.length === 4 &&
          rawBox.every((n) => typeof n === "number" && Number.isFinite(n)) &&
          rawBox[0] < rawBox[2] &&
          rawBox[1] < rawBox[3]
            ? (rawBox as NormalizedBox)
            : null;

        currentSnap = await adapter.getSnapshot(proc!.pid, winId);
        const crop = await cropVisualPatch(currentSnap.screenshot_buffer, {
          normX,
          normY,
          box: inputBox,
        });

        if (action === "click") {
          await adapter.clickNormalizedPixel(proc!.pid, winId, normX, normY, {
            button: ClickButton.Left,
            count: 1,
            existingSnap: currentSnap,
          });
        } else if (action === "double_click") {
          await adapter.clickNormalizedPixel(proc!.pid, winId, normX, normY, {
            button: ClickButton.Left,
            count: 2,
            existingSnap: currentSnap,
          });
        } else if (action === "right_click") {
          await adapter.clickNormalizedPixel(proc!.pid, winId, normX, normY, {
            button: ClickButton.Right,
            count: 1,
            existingSnap: currentSnap,
          });
        } else if (action === "type") {
          await adapter.typeTextAtNormalizedPixel(
            proc!.pid,
            winId,
            normX,
            normY,
            value ?? "",
            {
              targetBox: crop.target_box,
              existingSnap: currentSnap,
            }
          );
        }

        currentSnap = await adapter.waitUntilVisuallyStable({
          pid: proc!.pid,
          windowId: winId,
          expect: { visualStableMs: 300 },
          timeoutMs: 8000,
        });

        const stepIdx = steps.length + 1;
        const stepId = `step-${stepIdx}-${slugifySuiteName(prompt ?? action).slice(0, 24)}`;
        steps.push({
          id: stepId,
          action,
          ...(prompt ? { prompt } : {}),
          ...(value !== undefined ? { value } : {}),
          norm_x: Number(normX.toFixed(4)),
          norm_y: Number(normY.toFixed(4)),
          target_box: crop.target_box,
          patch_buffer: crop.buffer,
          window_width: currentSnap.screenshot_width,
          window_height: currentSnap.screenshot_height,
        });

        sendJson(res, 200, {
          steps: serializePublicSteps(steps),
        });
        return;
      }

      if (req.method === "POST" && reqUrl.pathname === "/api/undo") {
        steps.pop();
        sendJson(res, 200, { steps: serializePublicSteps(steps) });
        return;
      }

      if (req.method === "POST" && reqUrl.pathname === "/api/save") {
        const body = await readJsonBody(req);
        const suiteName = slugifySuiteName(
          typeof body["name"] === "string" && body["name"].trim().length > 0
            ? body["name"]
            : defaultName
        );
        const specPath = path.resolve(
          cwd,
          options.outPath ?? path.join("tests", `${suiteName}.qa.yaml`)
        );
        const cachePath = getCachePath(suiteName, cwd);

        const qaSteps: QaStep[] =
          steps.length > 0
            ? steps.map((s) => ({
                id: s.id,
                action: s.action,
                ...(s.prompt ? { prompt: s.prompt } : {}),
                ...(s.action === "type" ? { value: s.value ?? "" } : {}),
                hint_box: s.target_box,
                expect: { visualStableMs: 300 },
              }))
            : [
                {
                  id: "wait-initial",
                  action: "wait",
                  prompt: "Wait for window to stabilize",
                  expect: { visualStableMs: 300 },
                },
              ];

        const spec = QaSpecSchema.parse({
          version: 2,
          name: suiteName,
          app: {
            command: isLocalElectron ? "electron" : options.target,
            args: isLocalElectron
              ? [options.target, "--test-profile", "${TEST_PROFILE_DIR}"]
              : ["--test-profile", "${TEST_PROFILE_DIR}"],
            readinessTimeoutMs: 10000,
          },
          testProfile: {
            defaultDir: `/tmp/${suiteName}-clean`,
            cleanBeforeRun: true,
          },
          steps: qaSteps,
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

        fs.mkdirSync(path.dirname(specPath), { recursive: true });
        fs.writeFileSync(specPath, stringifyYaml(spec), "utf8");

        const now = new Date().toISOString();
        const cacheSteps: Record<string, CachedStep> = {};
        for (const s of steps) {
          if (s.action === "wait") continue;
          const patchRel = getCachePatchRelPath(suiteName, s.id);
          const patchAbs = path.resolve(cwd, patchRel);
          fs.mkdirSync(path.dirname(patchAbs), { recursive: true });
          fs.writeFileSync(patchAbs, s.patch_buffer);

          cacheSteps[s.id] = {
            strategy: "visual_anchor",
            anchor: {
              norm_x: s.norm_x,
              norm_y: s.norm_y,
              target_box: s.target_box,
              patch_relpath: patchRel,
              recorded_window_size: {
                width: s.window_width,
                height: s.window_height,
              },
              match_threshold: 0.88,
            },
            updatedAt: now,
          };
        }

        writeLockCache(cachePath, {
          version: 2,
          suite: suiteName,
          updatedAt: now,
          steps: cacheSteps,
        });

        sendJson(res, 200, {
          suite: suiteName,
          spec_path: path.relative(cwd, specPath) || specPath,
          cache_path: path.relative(cwd, cachePath) || cachePath,
          steps_saved: steps.length,
        });
        setTimeout(() => {
          void close();
        }, 150);
        return;
      }

      sendJson(res, 404, { error: "Not found" });
    } catch (err) {
      sendJson(res, 500, {
        error: err instanceof Error ? err.message : String(err),
      });
    }
  });

  const listenPort = options.port ?? 4173;
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(listenPort, "127.0.0.1", () => resolve());
  });

  const address = server.address();
  const actualPort =
    address && typeof address === "object" ? address.port : listenPort;
  const url = `http://127.0.0.1:${actualPort}`;

  process.once("SIGINT", onSignal);
  process.once("SIGTERM", onSignal);

  if (options.openBrowser !== false) {
    openUrlInBrowser(url);
  }

  return {
    url,
    port: actualPort,
    close,
    waitUntilClosed,
  };
}
