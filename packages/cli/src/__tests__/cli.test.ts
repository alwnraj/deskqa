import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  createCliProgram,
  type RunSuiteResult,
  type UvRunnerOptions,
} from "../bin.js";

function makeRunSuiteResult(
  overrides: Partial<RunSuiteResult["summary"]> = {},
): RunSuiteResult {
  const status = overrides.status ?? "passed";
  return {
    summary: {
      run_id: "run-001",
      suite: "sample-suite",
      mode: "replay_strict",
      status,
      exit_code: status === "passed" ? 0 : 1,
      duration_ms: 1200,
      llm_calls: 0,
      vlm_base_url: null,
      vlm_model: null,
      tiers_used: ["ax"],
      steps: [{ id: "step-1", tier: "ax", ok: true }],
      assertions: [],
      visual_bug: null,
      patch_path: null,
      report_path: "/tmp/.qa-runs/run-001/report.html",
      ...overrides,
    },
    runDir: "/tmp/.qa-runs/run-001",
    summaryPath: "/tmp/.qa-runs/run-001/summary.json",
    cachePath: "/tmp/.qa-cache/sample-suite.lock.json",
  };
}

describe("deskqa CLI", () => {
  it("registers all required top-level and nested subcommands", () => {
    const program = createCliProgram();
    const commandNames = program.commands.map((cmd) => cmd.name());

    expect(commandNames).toEqual([
      "record",
      "open",
      "inspect",
      "discover",
      "run",
      "approve",
      "train",
      "serve-specialist",
      "eval",
      "mcp",
    ]);
    expect(program.version()).toBe("0.2.0");

    const trainCmd = program.commands.find((cmd) => cmd.name() === "train");
    expect(trainCmd?.commands.map((cmd) => cmd.name())).toEqual(["export"]);
  });

  it("includes expected options in subcommand help output", () => {
    const program = createCliProgram();

    const inspectHelp = program.commands
      .find((cmd) => cmd.name() === "inspect")
      ?.helpInformation();
    expect(inspectHelp).toContain("--app-args");
    expect(inspectHelp).toContain("--app-arg");
    expect(inspectHelp).toContain("--timeout");

    const runHelp = program.commands
      .find((cmd) => cmd.name() === "run")
      ?.helpInformation();
    expect(runHelp).toContain("--mode");
    expect(runHelp).toContain("--test-profile");
    expect(runHelp).toContain("--app-args");
    expect(runHelp).toContain("--app-arg");
    expect(runHelp).toContain("--vm");
    expect(runHelp).toContain("--record-trace");

    const discoverHelp = program.commands
      .find((cmd) => cmd.name() === "discover")
      ?.helpInformation();
    expect(discoverHelp).toContain("--test-profile");
    expect(discoverHelp).toContain("--app-args");
    expect(discoverHelp).toContain("--vm");
    expect(discoverHelp).toContain("--record-trace");

    const trainExportHelp = program.commands
      .find((cmd) => cmd.name() === "train")
      ?.commands.find((cmd) => cmd.name() === "export")
      ?.helpInformation();
    expect(trainExportHelp).toContain("--out");

    const evalHelp = program.commands
      .find((cmd) => cmd.name() === "eval")
      ?.helpInformation();
    expect(evalHelp).toContain("--split");

    const serveHelp = program.commands
      .find((cmd) => cmd.name() === "serve-specialist")
      ?.helpInformation();
    expect(serveHelp).toContain("--port");
    expect(serveHelp).toContain("--adapter-path");
  });

  it("parses flags for run, discover, train export, eval, serve-specialist, and mcp", async () => {
    const stdout = vi.fn();
    const stderr = vi.fn();
    const exit = vi.fn();
    const startMcpServer = vi.fn(async () => undefined);
    const runUvModule = vi.fn(async (_opts: UvRunnerOptions) => 0);
    const runSuite = vi.fn(async () => makeRunSuiteResult());
    const exportTraces = vi.fn(async ({ outPath }: { outPath: string }) => ({
      exported: 3,
      skipped: 1,
      outPath,
    }));

    const program = createCliProgram({
      stdout,
      stderr,
      exit,
      startMcpServer,
      runUvModule,
      runSuite,
      exportTraces,
    });
    program.exitOverride();

    await program.parseAsync([
      "node",
      "deskqa",
      "run",
      "suite.qa.yaml",
      "--mode",
      "strict",
      "--test-profile",
      "/tmp/profile",
      "--app-arg",
      "--flag-a",
      "--app-arg",
      "--flag-b",
      "--vm",
      "lume",
      "--record-trace",
    ]);
    expect(runSuite).toHaveBeenCalledWith("suite.qa.yaml", {
      mode: "strict",
      testProfile: "/tmp/profile",
      appArgs: ["--flag-a", "--flag-b"],
      vm: "lume",
      recordTrace: true,
      cwd: process.cwd(),
    });
    expect(stdout).toHaveBeenCalledWith(
      expect.stringContaining('"summaryPath": "/tmp/.qa-runs/run-001/summary.json"'),
    );
    expect(exit).toHaveBeenCalledWith(0);

    await program.parseAsync([
      "node",
      "deskqa",
      "discover",
      "suite.qa.yaml",
      "--test-profile",
      "/tmp/discover-profile",
      "--app-args",
      "--seed=1",
      "--record-trace",
    ]);
    expect(runSuite).toHaveBeenLastCalledWith("suite.qa.yaml", {
      mode: "discover",
      testProfile: "/tmp/discover-profile",
      appArgs: ["--seed=1"],
      vm: "local",
      recordTrace: true,
      cwd: process.cwd(),
    });

    await program.parseAsync([
      "node",
      "deskqa",
      "train",
      "export",
      "--out",
      "datasets/out.jsonl",
    ]);
    expect(exportTraces).toHaveBeenCalledWith({
      outPath: "datasets/out.jsonl",
      cwd: process.cwd(),
    });
    expect(stdout).toHaveBeenCalledWith(
      JSON.stringify(
        { exported: 3, skipped: 1, outPath: "datasets/out.jsonl" },
        null,
        2,
      ),
    );

    await program.parseAsync(["node", "deskqa", "eval", "--split", "test_iid"]);
    expect(runUvModule).toHaveBeenCalledWith(
      expect.objectContaining({
        moduleName: "deskqa_train.eval_benchmark",
        args: ["--split", "test_iid"],
      }),
    );

    await program.parseAsync([
      "node",
      "deskqa",
      "serve-specialist",
      "--port",
      "8123",
      "--adapter-path",
      "artifacts/adapter",
    ]);
    expect(runUvModule).toHaveBeenCalledWith(
      expect.objectContaining({
        moduleName: "deskqa_train.serve_mlx",
        args: [
          "--port",
          "8123",
          "--adapter-path",
          path.resolve(process.cwd(), "artifacts/adapter"),
        ],
      }),
    );

    await program.parseAsync(["node", "deskqa", "mcp"]);
    expect(startMcpServer).toHaveBeenCalledTimes(1);
  });

  it("wires `record` to startRecordSession with flags and closes cleanly", async () => {
    const stdout = vi.fn();
    const stderr = vi.fn();
    const exit = vi.fn();
    const startRecordSession = vi.fn(async () => ({
      url: "http://127.0.0.1:4199",
      port: 4199,
      close: vi.fn(async () => {}),
      waitUntilClosed: Promise.resolve(),
    }));

    const program = createCliProgram({
      startRecordSession,
      stdout,
      stderr,
      exit,
    });
    program.exitOverride();

    await program.parseAsync([
      "node",
      "deskqa",
      "record",
      "./sample-app",
      "--name",
      "demo-flow",
      "--out",
      "tests/demo-flow.qa.yaml",
      "--port",
      "4199",
      "--no-open",
    ]);

    expect(startRecordSession).toHaveBeenCalledWith({
      target: "./sample-app",
      name: "demo-flow",
      outPath: "tests/demo-flow.qa.yaml",
      testProfile: undefined,
      appArgs: [],
      port: 4199,
      openBrowser: false,
      cwd: process.cwd(),
    });
    expect(stdout).toHaveBeenCalledWith(
      "DeskQA visual recorder running at http://127.0.0.1:4199",
    );
    expect(stderr).not.toHaveBeenCalled();
    expect(exit).toHaveBeenCalledWith(0);
  });

  it("exits 1 when `run` or `discover` finishes with non-passing status", async () => {
    const stdout = vi.fn();
    const stderr = vi.fn();
    const exit = vi.fn();
    const failedResult = makeRunSuiteResult({
      status: "failed",
      steps: [{ id: "step-1", tier: "ax", ok: false }],
    });
    const runSuite = vi.fn(async () => failedResult);

    const program = createCliProgram({
      runSuite,
      stdout,
      stderr,
      exit,
    });
    program.exitOverride();

    await program.parseAsync(["node", "deskqa", "run", "suite.qa.yaml"]);

    expect(runSuite).toHaveBeenCalledWith("suite.qa.yaml", {
      mode: "replay_strict",
      testProfile: undefined,
      appArgs: [],
      vm: "local",
      recordTrace: false,
      cwd: process.cwd(),
    });
    expect(stdout).toHaveBeenCalledWith(JSON.stringify(failedResult, null, 2));
    expect(stderr).not.toHaveBeenCalled();
    expect(exit).toHaveBeenCalledWith(1);

    // Propagates explicit summary.exit_code for both discover and run
    exit.mockClear();
    const customDiscover = makeRunSuiteResult({ status: "failed", exit_code: 2 });
    runSuite.mockResolvedValueOnce(customDiscover);
    await program.parseAsync(["node", "deskqa", "discover", "suite.qa.yaml"]);
    expect(exit).toHaveBeenCalledWith(2);

    exit.mockClear();
    const customRun = makeRunSuiteResult({ status: "error", exit_code: 3 });
    runSuite.mockResolvedValueOnce(customRun);
    await program.parseAsync(["node", "deskqa", "run", "suite.qa.yaml"]);
    expect(exit).toHaveBeenCalledWith(3);
  });

  it("writes runSuite errors to stderr and exits 1 for `discover` and `run`", async () => {
    const stdout = vi.fn();
    const stderr = vi.fn();
    const exit = vi.fn();
    const runSuite = vi.fn(async () => {
      throw new Error("lume VM provider is not installed");
    });

    const program = createCliProgram({
      runSuite,
      stdout,
      stderr,
      exit,
    });
    program.exitOverride();

    await program.parseAsync([
      "node",
      "deskqa",
      "discover",
      "suite.qa.yaml",
      "--vm",
      "lume",
    ]);

    expect(stdout).not.toHaveBeenCalled();
    expect(stderr).toHaveBeenCalledWith(
      "[deskqa discover] Error: lume VM provider is not installed",
    );
    expect(exit).toHaveBeenLastCalledWith(1);

    await program.parseAsync(["node", "deskqa", "run", "suite.qa.yaml"]);
    expect(stderr).toHaveBeenCalledWith(
      "[deskqa run] Error: lume VM provider is not installed",
    );
    expect(exit).toHaveBeenLastCalledWith(1);
  });

  it("rejects unknown --vm provider values on `discover` and `run`", async () => {
    const runSuite = vi.fn(async () => makeRunSuiteResult());
    const program = createCliProgram({ runSuite });
    program.exitOverride();
    program.configureOutput({
      writeOut: () => {},
      writeErr: () => {},
    });

    await expect(
      program.parseAsync([
        "node",
        "deskqa",
        "discover",
        "suite.qa.yaml",
        "--vm",
        "docker",
      ]),
    ).rejects.toThrow();

    await expect(
      program.parseAsync([
        "node",
        "deskqa",
        "run",
        "suite.qa.yaml",
        "--vm",
        "qemu",
      ]),
    ).rejects.toThrow();

    expect(runSuite).not.toHaveBeenCalled();
  });

  it("wires `inspect` to inspectTarget, prints JSON to stdout, and exits 0", async () => {
    const stdout = vi.fn();
    const stderr = vi.fn();
    const exit = vi.fn();
    const fakeResult = {
      target: "/Applications/Sample.app",
      kind: "app",
      elements: [{ role: "AXButton", title: "Submit" }],
    };
    const inspectTarget = vi.fn(async () => fakeResult);

    const program = createCliProgram({
      inspectTarget,
      stdout,
      stderr,
      exit,
    });
    program.exitOverride();

    await program.parseAsync([
      "node",
      "deskqa",
      "inspect",
      "/Applications/Sample.app",
      "--app-args",
      "--headless",
      "--app-arg",
      "--profile=/tmp/test",
      "--timeout",
      "7500",
    ]);

    expect(inspectTarget).toHaveBeenCalledWith("/Applications/Sample.app", {
      appArgs: ["--headless", "--profile=/tmp/test"],
      timeoutMs: 7500,
      cwd: process.cwd(),
    });
    expect(stdout).toHaveBeenCalledWith(JSON.stringify(fakeResult, null, 2));
    expect(stderr).not.toHaveBeenCalled();
    expect(exit).toHaveBeenCalledWith(0);
  });

  it("writes inspectTarget errors to stderr and sets exit code 1", async () => {
    const stdout = vi.fn();
    const stderr = vi.fn();
    const exit = vi.fn();
    const inspectTarget = vi.fn(async () => {
      throw new Error("Accessibility permission denied for target");
    });

    const program = createCliProgram({
      inspectTarget,
      stdout,
      stderr,
      exit,
    });
    program.exitOverride();

    await program.parseAsync(["node", "deskqa", "inspect", "missing.qa.yaml"]);

    expect(stdout).not.toHaveBeenCalled();
    expect(stderr).toHaveBeenCalledWith(
      "[deskqa inspect] Error: Accessibility permission denied for target",
    );
    expect(exit).toHaveBeenCalledWith(1);
  });

  it("rejects non-positive integer values for inspect --timeout", async () => {
    const inspectTarget = vi.fn(async () => ({}));
    const program = createCliProgram({ inspectTarget });
    program.exitOverride();
    program.configureOutput({
      writeOut: () => {},
      writeErr: () => {},
    });

    await expect(
      program.parseAsync([
        "node",
        "deskqa",
        "inspect",
        "/Applications/Sample.app",
        "--timeout",
        "0",
      ]),
    ).rejects.toThrow();
    expect(inspectTarget).not.toHaveBeenCalled();
  });

  it("wires `approve` to approveHeal, prints JSON, and handles errors", async () => {
    const stdout = vi.fn();
    const stderr = vi.fn();
    const exit = vi.fn();
    const approvalResult = {
      run_id: "run-heal-42",
      suite: "sample-suite",
      cache_path: ".qa-cache/sample-suite.lock.json",
      patched_steps: ["step-2", "step-4"],
    };
    const approveHeal = vi.fn(async () => approvalResult);

    const program = createCliProgram({
      approveHeal,
      stdout,
      stderr,
      exit,
    });
    program.exitOverride();

    await program.parseAsync(["node", "deskqa", "approve", "run-heal-42"]);
    expect(approveHeal).toHaveBeenCalledWith("run-heal-42", process.cwd());
    expect(stdout).toHaveBeenCalledWith(
      JSON.stringify(approvalResult, null, 2),
    );
    expect(stderr).not.toHaveBeenCalled();
    expect(exit).toHaveBeenCalledWith(0);

    stdout.mockClear();
    stderr.mockClear();
    exit.mockClear();
    approveHeal.mockRejectedValueOnce(new Error("Patch file not found"));

    await program.parseAsync(["node", "deskqa", "approve", "missing-run"]);
    expect(stdout).not.toHaveBeenCalled();
    expect(stderr).toHaveBeenCalledWith(
      "[deskqa approve] Error: Patch file not found",
    );
    expect(exit).toHaveBeenCalledWith(1);
  });

  it("wires `train export` to exportTraces with default --out and handles errors", async () => {
    const stdout = vi.fn();
    const stderr = vi.fn();
    const exit = vi.fn();
    const exportResult = {
      exported: 10,
      skipped: 2,
      outPath: "datasets/live_traces.jsonl",
    };
    const exportTraces = vi.fn(async () => exportResult);

    const program = createCliProgram({
      exportTraces,
      stdout,
      stderr,
      exit,
    });
    program.exitOverride();

    await program.parseAsync(["node", "deskqa", "train", "export"]);
    expect(exportTraces).toHaveBeenCalledWith({
      outPath: "datasets/live_traces.jsonl",
      cwd: process.cwd(),
    });
    expect(stdout).toHaveBeenCalledWith(JSON.stringify(exportResult, null, 2));
    expect(stderr).not.toHaveBeenCalled();
    expect(exit).toHaveBeenCalledWith(0);

    stdout.mockClear();
    stderr.mockClear();
    exit.mockClear();
    exportTraces.mockRejectedValueOnce(new Error("No traces directory found"));

    await program.parseAsync([
      "node",
      "deskqa",
      "train",
      "export",
      "--out",
      "datasets/custom.jsonl",
    ]);
    expect(stdout).not.toHaveBeenCalled();
    expect(stderr).toHaveBeenCalledWith(
      "[deskqa train export] Error: No traces directory found",
    );
    expect(exit).toHaveBeenCalledWith(1);
  });

  it("propagates non-zero exit codes, handles spawn errors, and validates --port on serve-specialist and eval", async () => {
    const stdout = vi.fn();
    const stderr = vi.fn();
    const exit = vi.fn();
    const runUvModule = vi.fn(async (_opts: UvRunnerOptions) => 2);

    const program = createCliProgram({
      runUvModule,
      stdout,
      stderr,
      exit,
    });
    program.exitOverride();
    program.configureOutput({
      writeOut: () => {},
      writeErr: () => {},
    });

    await program.parseAsync(["node", "deskqa", "eval"]);
    expect(runUvModule).toHaveBeenLastCalledWith(
      expect.objectContaining({
        moduleName: "deskqa_train.eval_benchmark",
        args: ["--split", "test_ood"],
      }),
    );
    expect(exit).toHaveBeenLastCalledWith(2);

    await program.parseAsync([
      "node",
      "deskqa",
      "serve-specialist",
      "--port",
      "8088",
      "--adapter-path",
      "/tmp/custom-adapter",
    ]);
    expect(runUvModule).toHaveBeenLastCalledWith(
      expect.objectContaining({
        moduleName: "deskqa_train.serve_mlx",
        args: ["--port", "8088", "--adapter-path", "/tmp/custom-adapter"],
      }),
    );
    expect(exit).toHaveBeenLastCalledWith(2);

    runUvModule.mockRejectedValueOnce(new Error("uv ENOENT"));
    await program.parseAsync(["node", "deskqa", "serve-specialist"]);
    expect(stderr).toHaveBeenLastCalledWith(
      "[deskqa serve-specialist] Error: uv ENOENT",
    );
    expect(exit).toHaveBeenLastCalledWith(1);

    runUvModule.mockRejectedValueOnce(new Error("eval crashed"));
    await program.parseAsync(["node", "deskqa", "eval", "--split", "test_ood"]);
    expect(stderr).toHaveBeenLastCalledWith(
      "[deskqa eval] Error: eval crashed",
    );
    expect(exit).toHaveBeenLastCalledWith(1);

    await expect(
      program.parseAsync([
        "node",
        "deskqa",
        "serve-specialist",
        "--port",
        "70000",
      ]),
    ).rejects.toThrow();

    await expect(
      program.parseAsync([
        "node",
        "deskqa",
        "serve-specialist",
        "--port",
        "abc",
      ]),
    ).rejects.toThrow();
  });
});
