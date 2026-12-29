#!/usr/bin/env node
import { spawn } from "node:child_process";
import { existsSync, readdirSync, realpathSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Command, InvalidArgumentError, Option } from "commander";
import {
  RunModeInputSchema,
  approveHeal,
  exportTraces,
  inspectTarget,
  runSuite,
  type RunModeInput,
  type RunSummary,
} from "@deskqa/core";
import { startMcpServer } from "@deskqa/mcp";
import {
  startRecordSession,
  type RecordSessionOptions,
  type RunningRecordSession,
} from "./recorder/record-server.js";

export type VmProvider = "local" | "lume";

export interface UvRunnerOptions {
  trainingDir: string;
  moduleName: string;
  args: string[];
}

export type InspectTargetOptions = {
  appArgs?: string[];
  timeoutMs?: number;
  cwd?: string;
};

export type InspectTargetFn = (
  target: string,
  options?: InspectTargetOptions,
) => Promise<unknown>;

export type RunSuiteOptions = {
  mode?: RunModeInput;
  testProfile?: string;
  appArgs?: string[];
  vm?: VmProvider;
  recordTrace?: boolean;
  cwd?: string;
};

export interface RunSuiteResult {
  summary: RunSummary;
  runDir: string;
  summaryPath: string;
  cachePath: string;
}

export type RunSuiteFn = (
  specPath: string,
  options?: RunSuiteOptions,
) => Promise<RunSuiteResult>;

export interface ApproveHealResult {
  run_id: string;
  suite: string;
  cache_path: string;
  patched_steps: string[];
}

export type ApproveHealFn = (
  runId: string,
  cwd?: string,
) => Promise<ApproveHealResult>;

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

export type ExportTracesFn = (
  options: ExportTracesOptions,
) => Promise<ExportTracesResult>;

export type StartRecordSessionFn = (
  options: RecordSessionOptions,
) => Promise<RunningRecordSession>;

export interface CliDependencies {
  startMcpServer?: () => Promise<unknown>;
  runUvModule?: (options: UvRunnerOptions) => Promise<number>;
  inspectTarget?: InspectTargetFn;
  runSuite?: RunSuiteFn;
  approveHeal?: ApproveHealFn;
  exportTraces?: ExportTracesFn;
  startRecordSession?: StartRecordSessionFn;
  openReport?: (reportPath: string) => void;
  stdout?: (line: string) => void;
  stderr?: (line: string) => void;
  exit?: (code: number) => void;
}

function collectRepeatableArg(value: string, previous: string[] = []): string[] {
  return [...previous, value];
}

function mergeAppArgs(opts: { appArgs?: string[]; appArg?: string[] }): string[] {
  return [...(opts.appArgs ?? []), ...(opts.appArg ?? [])];
}

function parseTimeoutMs(value: string): number {
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || !Number.isInteger(parsed) || parsed <= 0) {
    throw new InvalidArgumentError(
      `Invalid --timeout value "${value}". Expected a positive integer in milliseconds.`,
    );
  }
  return parsed;
}

function parsePort(value: string): string {
  const parsed = Number(value);
  if (
    !Number.isFinite(parsed) ||
    !Number.isInteger(parsed) ||
    parsed < 1 ||
    parsed > 65535
  ) {
    throw new InvalidArgumentError(
      `Invalid --port value "${value}". Expected an integer between 1 and 65535.`,
    );
  }
  return String(parsed);
}

export function resolveTrainingDir(cwd: string = process.cwd()): string {
  const fromCwd = path.resolve(cwd, "packages/training");
  if (existsSync(path.join(fromCwd, "pyproject.toml"))) {
    return fromCwd;
  }

  const moduleDir = path.dirname(fileURLToPath(import.meta.url));
  const fromModule = path.resolve(moduleDir, "../../training");
  if (existsSync(path.join(fromModule, "pyproject.toml"))) {
    return fromModule;
  }

  return "packages/training";
}

export async function spawnUvPythonModule(
  options: UvRunnerOptions,
): Promise<number> {
  const uvArgs = [
    "--directory",
    options.trainingDir,
    "run",
    "--python",
    "3.13",
    "python",
    "-m",
    options.moduleName,
    ...options.args,
  ];

  return await new Promise<number>((resolve, reject) => {
    const useProcessGroup = process.platform !== "win32";
    const child = spawn("uv", uvArgs, {
      stdio: "inherit",
      detached: useProcessGroup,
    });

    let settled = false;
    let signalForwarded = false;
    let forceKillTimer: ReturnType<typeof setTimeout> | null = null;

    const terminateChildGroup = (sig: NodeJS.Signals) => {
      if (child.pid === undefined) {
        return;
      }
      if (useProcessGroup) {
        try {
          process.kill(-child.pid, sig);
          return;
        } catch (err) {
          if ((err as NodeJS.ErrnoException).code === "ESRCH") {
            return;
          }
        }
      }
      try {
        child.kill(sig);
      } catch {
        // ignore if child already exited
      }
    };

    const scheduleForceKill = () => {
      if (forceKillTimer !== null) {
        return;
      }
      forceKillTimer = setTimeout(() => {
        if (!settled) {
          terminateChildGroup("SIGKILL");
        }
      }, 3000);
      forceKillTimer.unref();
    };

    const forwardSigint = () => {
      signalForwarded = true;
      terminateChildGroup("SIGINT");
      scheduleForceKill();
    };
    const forwardSigterm = () => {
      signalForwarded = true;
      terminateChildGroup("SIGTERM");
      scheduleForceKill();
    };
    const onProcessExit = () => {
      if (!settled) {
        terminateChildGroup("SIGKILL");
      }
    };

    process.on("SIGINT", forwardSigint);
    process.on("SIGTERM", forwardSigterm);
    process.once("exit", onProcessExit);

    const cleanup = () => {
      if (forceKillTimer !== null) {
        clearTimeout(forceKillTimer);
        forceKillTimer = null;
      }
      process.off("SIGINT", forwardSigint);
      process.off("SIGTERM", forwardSigterm);
      process.off("exit", onProcessExit);
    };

    child.on("error", (err) => {
      settled = true;
      cleanup();
      reject(err);
    });

    child.on("close", (code, signal) => {
      settled = true;
      cleanup();
      if (signal || (signalForwarded && (code === null || code === 0))) {
        resolve(1);
        return;
      }
      resolve(code ?? 0);
    });
  });
}

function isPassingRunStatus(status: string): boolean {
  return status === "passed" || status === "pass";
}

export function createCliProgram(deps: CliDependencies = {}): Command {
  const startMcp = deps.startMcpServer ?? startMcpServer;
  const runUv = deps.runUvModule ?? spawnUvPythonModule;
  const runInspect = deps.inspectTarget ?? inspectTarget;
  const executeSuite = deps.runSuite ?? runSuite;
  const runApproveHeal = deps.approveHeal ?? approveHeal;
  const runExportTraces = deps.exportTraces ?? exportTraces;
  const runRecord = deps.startRecordSession ?? startRecordSession;
  const openReportFile =
    deps.openReport ??
    ((reportPath: string) => {
      const cmd = process.platform === "darwin" ? "open" : "xdg-open";
      const child = spawn(cmd, [reportPath], { stdio: "ignore", detached: true });
      child.unref();
    });
  const writeOut =
    deps.stdout ?? ((line: string) => process.stdout.write(`${line}\n`));
  const writeErr =
    deps.stderr ?? ((line: string) => process.stderr.write(`${line}\n`));
  const setExitCode =
    deps.exit ??
    ((code: number) => {
      process.exitCode = code;
    });

  const program = new Command();
  program
    .name("deskqa")
    .description("Purely visual, AX-free desktop QA runner CLI and MCP server")
    .version("0.2.0");

  program
    .command("record")
    .description("Launch a zero-build visual HTML canvas to record a .qa.yaml v2 suite")
    .argument("<target>", "Application bundle/directory or binary path")
    .option("--name <suite>", "Suite name for output YAML and patch cache")
    .option("--out <yaml>", "Output .qa.yaml path")
    .option("--test-profile <dir>", "Isolated app test-profile directory")
    .option("--app-args <args...>", "Arguments forwarded to the launched app")
    .option(
      "--app-arg <arg>",
      "Repeatable single argument forwarded to the launched app",
      collectRepeatableArg,
      [],
    )
    .option("--port <port>", "Local HTTP port for the recorder canvas", parsePort)
    .option("--no-open", "Do not automatically open the browser")
    .action(
      async (
        target: string,
        opts: {
          name?: string;
          out?: string;
          testProfile?: string;
          appArgs?: string[];
          appArg?: string[];
          port?: string;
          open: boolean;
        },
      ) => {
        try {
          const session = await runRecord({
            target,
            name: opts.name,
            outPath: opts.out,
            testProfile: opts.testProfile,
            appArgs: mergeAppArgs(opts),
            port: opts.port ? Number(opts.port) : 4173,
            openBrowser: opts.open,
            cwd: process.cwd(),
          });
          writeOut(`DeskQA visual recorder running at ${session.url}`);
          await session.waitUntilClosed;
          setExitCode(0);
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          writeErr(`[deskqa record] Error: ${message}`);
          setExitCode(1);
        }
      },
    );

  program
    .command("open")
    .description("Open a run's self-contained report.html in the default browser")
    .argument("[runId]", "Run ID under .qa-runs/ (defaults to latest run)")
    .action((runId?: string) => {
      try {
        const runsDir = path.resolve(process.cwd(), ".qa-runs");
        let targetRunId = runId;
        if (!targetRunId) {
          if (!existsSync(runsDir)) {
            throw new Error("No .qa-runs/ directory found.");
          }
          const dirs = readdirSync(runsDir)
            .filter((name) => {
              const p = path.join(runsDir, name);
              return statSync(p).isDirectory() && existsSync(path.join(p, "report.html"));
            })
            .sort()
            .reverse();
          targetRunId = dirs[0];
          if (!targetRunId) {
            throw new Error("No run report.html found under .qa-runs/.");
          }
        }
        const reportPath = path.join(runsDir, targetRunId, "report.html");
        if (!existsSync(reportPath)) {
          throw new Error(`Report not found: ${reportPath}`);
        }
        openReportFile(reportPath);
        writeOut(reportPath);
        setExitCode(0);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        writeErr(`[deskqa open] Error: ${message}`);
        setExitCode(1);
      }
    });

  program
    .command("inspect")
    .description("Inspect an application path or .qa.yaml suite target")
    .argument("<target>", "Application bundle/directory or .qa.yaml path")
    .option("--app-args <args...>", "Arguments forwarded to the launched app")
    .option(
      "--app-arg <arg>",
      "Repeatable single argument forwarded to the launched app",
      collectRepeatableArg,
      [],
    )
    .option(
      "--timeout <ms>",
      "Timeout in milliseconds waiting for app readiness",
      parseTimeoutMs,
    )
    .action(
      async (
        target: string,
        opts: { appArgs?: string[]; appArg?: string[]; timeout?: number },
      ) => {
        const appArgs = mergeAppArgs(opts);
        try {
          const result = await runInspect(target, {
            appArgs,
            timeoutMs: opts.timeout,
            cwd: process.cwd(),
          });
          writeOut(JSON.stringify(result, null, 2));
          setExitCode(0);
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          writeErr(`[deskqa inspect] Error: ${message}`);
          setExitCode(1);
        }
      },
    );

  program
    .command("discover")
    .description("Discover and lock element locators for a .qa.yaml suite")
    .argument("<qaYaml>", "Path to .qa.yaml suite")
    .option("--test-profile <dir>", "Isolated app test-profile directory")
    .option("--app-args <args...>", "Arguments forwarded to the launched app")
    .option(
      "--app-arg <arg>",
      "Repeatable single argument forwarded to the launched app",
      collectRepeatableArg,
      [],
    )
    .addOption(
      new Option("--vm <provider>", "Execution environment provider")
        .choices(["local", "lume"])
        .default("local"),
    )
    .option("--record-trace", "Record live grounding/triage trace JSONL", false)
    .action(
      async (
        qaYaml: string,
        opts: {
          testProfile?: string;
          appArgs?: string[];
          appArg?: string[];
          vm: VmProvider;
          recordTrace: boolean;
        },
      ) => {
        const appArgs = mergeAppArgs(opts);
        try {
          const result = await executeSuite(qaYaml, {
            mode: "discover",
            testProfile: opts.testProfile,
            appArgs,
            vm: opts.vm,
            recordTrace: opts.recordTrace,
            cwd: process.cwd(),
          });
          writeOut(
            JSON.stringify(
              {
                summary: result.summary,
                runDir: result.runDir,
                summaryPath: result.summaryPath,
                cachePath: result.cachePath,
              },
              null,
              2,
            ),
          );
          setExitCode(
            result.summary.exit_code ??
              (isPassingRunStatus(result.summary.status) ? 0 : 1),
          );
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          writeErr(`[deskqa discover] Error: ${message}`);
          setExitCode(1);
        }
      },
    );

  program
    .command("run")
    .description("Execute a .qa.yaml test suite")
    .argument("<qaYaml>", "Path to .qa.yaml suite")
    .addOption(
      new Option("--mode <mode>", "Suite execution mode")
        .choices(RunModeInputSchema.options)
        .default("replay_strict"),
    )
    .option("--test-profile <dir>", "Isolated app test-profile directory")
    .option("--app-args <args...>", "Arguments forwarded to the launched app")
    .option(
      "--app-arg <arg>",
      "Repeatable single argument forwarded to the launched app",
      collectRepeatableArg,
      [],
    )
    .addOption(
      new Option("--vm <provider>", "Execution environment provider")
        .choices(["local", "lume"])
        .default("local"),
    )
    .option("--record-trace", "Record live grounding/triage trace JSONL", false)
    .action(
      async (
        qaYaml: string,
        opts: {
          mode?: string;
          testProfile?: string;
          appArgs?: string[];
          appArg?: string[];
          vm: VmProvider;
          recordTrace: boolean;
        },
      ) => {
        const mode = RunModeInputSchema.parse(opts.mode ?? "replay_strict");
        const appArgs = mergeAppArgs(opts);
        try {
          const result = await executeSuite(qaYaml, {
            mode,
            testProfile: opts.testProfile,
            appArgs,
            vm: opts.vm,
            recordTrace: opts.recordTrace,
            cwd: process.cwd(),
          });
          writeOut(
            JSON.stringify(
              {
                summary: result.summary,
                runDir: result.runDir,
                summaryPath: result.summaryPath,
                cachePath: result.cachePath,
              },
              null,
              2,
            ),
          );
          setExitCode(
            result.summary.exit_code ??
              (isPassingRunStatus(result.summary.status) ? 0 : 1),
          );
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          writeErr(`[deskqa run] Error: ${message}`);
          setExitCode(1);
        }
      },
    );

  program
    .command("approve")
    .description(
      "Apply pending .patch.json updates from a run to .qa-cache/*.lock.json",
    )
    .argument("<runId>", "Run ID under .qa-runs/")
    .action(async (runId: string) => {
      try {
        const result = await runApproveHeal(runId, process.cwd());
        writeOut(JSON.stringify(result, null, 2));
        setExitCode(0);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        writeErr(`[deskqa approve] Error: ${message}`);
        setExitCode(1);
      }
    });

  const trainCmd = program
    .command("train")
    .description("Training dataset and model management commands");

  trainCmd
    .command("export")
    .description("Export captured live traces into training JSONL format")
    .option(
      "--out <path>",
      "Output JSONL file path",
      "datasets/live_traces.jsonl",
    )
    .action(async (opts: { out: string }) => {
      try {
        const result = await runExportTraces({
          outPath: opts.out,
          cwd: process.cwd(),
        });
        writeOut(JSON.stringify(result, null, 2));
        setExitCode(0);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        writeErr(`[deskqa train export] Error: ${message}`);
        setExitCode(1);
      }
    });

  program
    .command("serve-specialist")
    .description("Start the local MLX specialist server via uv")
    .option("--port <port>", "HTTP port for the specialist server", parsePort)
    .option("--adapter-path <path>", "Path to LoRA adapter weights")
    .action(async (opts: { port?: string; adapterPath?: string }) => {
      const args: string[] = [];
      if (opts.port !== undefined) {
        args.push("--port", opts.port);
      }
      if (opts.adapterPath !== undefined) {
        args.push(
          "--adapter-path",
          path.resolve(process.cwd(), opts.adapterPath),
        );
      }
      try {
        const exitCode = await runUv({
          trainingDir: resolveTrainingDir(),
          moduleName: "deskqa_train.serve_mlx",
          args,
        });
        setExitCode(exitCode);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        writeErr(`[deskqa serve-specialist] Error: ${message}`);
        setExitCode(1);
      }
    });

  program
    .command("eval")
    .description("Evaluate grounding and triage models on a dataset split")
    .option("--split <split>", "Dataset split to evaluate", "test_ood")
    .action(async (opts: { split: string }) => {
      try {
        const exitCode = await runUv({
          trainingDir: resolveTrainingDir(),
          moduleName: "deskqa_train.eval_benchmark",
          args: ["--split", opts.split],
        });
        setExitCode(exitCode);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        writeErr(`[deskqa eval] Error: ${message}`);
        setExitCode(1);
      }
    });

  program
    .command("mcp")
    .description("Start the DeskQA MCP server over stdio")
    .action(async () => {
      try {
        await startMcp();
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        writeErr(`[deskqa mcp] Error: ${message}`);
        setExitCode(1);
      }
    });

  return program;
}

function isExecutedAsMain(): boolean {
  const entry = process.argv[1];
  if (!entry) {
    return false;
  }
  try {
    return realpathSync(entry) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isExecutedAsMain()) {
  const program = createCliProgram();
  await program.parseAsync(process.argv);
}
