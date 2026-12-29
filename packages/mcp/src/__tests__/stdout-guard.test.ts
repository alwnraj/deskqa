import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import {
  QA_TOOL_NAMES,
  createDeskqaMcpServer,
  qaApproveHealInputSchema,
  qaAuthorTestInputSchema,
  qaInspectFailureInputSchema,
  qaRunSuiteInputSchema,
  redirectConsoleToStderr,
} from "../index.js";

describe("stdout-guard", () => {
  let restore: (() => void) | null = null;

  afterEach(() => {
    restore?.();
    restore = null;
    vi.restoreAllMocks();
  });

  it("redirects console log/info/warn/debug to process.stderr without touching process.stdout", () => {
    const stdoutSpy = vi
      .spyOn(process.stdout, "write")
      .mockImplementation(() => true);
    const stderrSpy = vi
      .spyOn(process.stderr, "write")
      .mockImplementation(() => true);

    const originalStdoutWrite = process.stdout.write;
    restore = redirectConsoleToStderr();

    expect(process.stdout.write).toBe(originalStdoutWrite);

    console.log("hello", 123);
    console.info("info-msg");
    console.warn("warn-msg");
    console.debug("debug-msg");

    expect(stdoutSpy).not.toHaveBeenCalled();
    expect(stderrSpy).toHaveBeenCalledTimes(4);
    expect(stderrSpy.mock.calls[0]?.[0]).toBe("hello 123\n");
    expect(stderrSpy.mock.calls[1]?.[0]).toBe("info-msg\n");
    expect(stderrSpy.mock.calls[2]?.[0]).toBe("warn-msg\n");
    expect(stderrSpy.mock.calls[3]?.[0]).toBe("debug-msg\n");

    process.stdout.write("json-rpc-frame\n");
    expect(stdoutSpy).toHaveBeenCalledTimes(1);
    expect(stdoutSpy).toHaveBeenCalledWith("json-rpc-frame\n");
  });

  it("is idempotent and restores original console methods cleanly", () => {
    const originalLog = console.log;
    const firstRestore = redirectConsoleToStderr();
    const secondRestore = redirectConsoleToStderr();
    expect(secondRestore).toBe(firstRestore);

    restore = firstRestore;
    restore();
    restore = null;

    expect(console.log).toBe(originalLog);
  });
});

describe("createDeskqaMcpServer (v2 pure vision)", () => {
  it("constructs the MCP server and exports valid tool input schemas", () => {
    const server = createDeskqaMcpServer();
    expect(server).toBeDefined();
    expect(QA_TOOL_NAMES).toEqual([
      "qa_run_suite",
      "qa_inspect_failure",
      "qa_author_test",
      "qa_approve_heal",
    ]);

    expect(
      z.object(qaRunSuiteInputSchema).safeParse({
        suite_path: "suite.qa.yaml",
        mode: "replay_strict",
        record_trace: true,
      }).success,
    ).toBe(true);
    expect(
      z.object(qaInspectFailureInputSchema).safeParse({ run_id: "run-123" })
        .success,
    ).toBe(true);
    expect(
      z
        .object(qaAuthorTestInputSchema)
        .safeParse({ app_path: "/Applications/App.app", prompts: ["Click Save"] })
        .success,
    ).toBe(true);
    expect(
      z.object(qaApproveHealInputSchema).safeParse({ run_id: "run-123" })
        .success,
    ).toBe(true);
  });

  it("wires all 4 tools and returns v2 report_path + isError JSON on handler failures", async () => {
    const runSuite = vi.fn(async () => ({
      summary: {
        run_id: "run-mock-1",
        suite: "sample",
        mode: "replay_strict" as const,
        status: "passed" as const,
        exit_code: 0,
        duration_ms: 100,
        llm_calls: 0,
        vlm_base_url: null,
        vlm_model: null,
        tiers_used: ["visual_anchor"],
        steps: [],
        assertions: [],
        visual_bug: null,
        patch_path: null,
        report_path: ".qa-runs/run-mock-1/report.html",
      },
      runDir: "/tmp/.qa-runs/run-mock-1",
      summaryPath: "/tmp/.qa-runs/run-mock-1/summary.json",
      cachePath: "/tmp/.qa-cache/sample.lock.json",
    }));
    const inspectFailure = vi.fn(async () => {
      throw new Error("Run directory not found");
    });
    const authorTest = vi.fn(async () => ({
      yaml: "version: 2\nname: sample\n",
      spec: {
        version: 2 as const,
        name: "sample",
        app: {
          command: "/Applications/Sample.app",
          args: [],
          readinessTimeoutMs: 10000,
        },
        steps: [
          {
            id: "step-1",
            action: "click" as const,
            prompt: "OK button",
          },
        ],
        assertions: [],
      },
      output_path: "/tmp/sample.qa.yaml",
    }));
    const approveHeal = vi.fn(async () => ({
      run_id: "run-mock-1",
      suite: "sample",
      cache_path: ".qa-cache/sample.lock.json",
      patched_steps: ["step-1"],
    }));

    const server = createDeskqaMcpServer({
      runSuite,
      inspectFailure,
      authorTest,
      approveHeal,
    });
    const client = new Client(
      { name: "unit-test-client", version: "0.2.0" },
      { capabilities: {} },
    );
    const [clientTransport, serverTransport] =
      InMemoryTransport.createLinkedPair();

    await Promise.all([
      server.connect(serverTransport),
      client.connect(clientTransport),
    ]);

    try {
      const runRes = await client.callTool({
        name: "qa_run_suite",
        arguments: { suite_path: "suite.qa.yaml", mode: "replay_strict" },
      });
      expect(runRes.isError).not.toBe(true);
      expect(runSuite).toHaveBeenCalledTimes(1);

      const failRes = await client.callTool({
        name: "qa_inspect_failure",
        arguments: { run_id: "missing" },
      });
      expect(failRes.isError).toBe(true);
      const failText = (
        failRes.content as Array<{ type: string; text?: string }>
      )[0]?.text;
      expect(JSON.parse(failText!)).toEqual({
        error: "Run directory not found",
        tool: "qa_inspect_failure",
      });

      const authorRes = await client.callTool({
        name: "qa_author_test",
        arguments: {
          app_path: "/Applications/Sample.app",
          prompts: ["OK button"],
        },
      });
      expect(authorRes.isError).not.toBe(true);
      expect(authorTest).toHaveBeenCalledTimes(1);

      const approveRes = await client.callTool({
        name: "qa_approve_heal",
        arguments: { run_id: "run-mock-1" },
      });
      expect(approveRes.isError).not.toBe(true);
      expect(approveHeal).toHaveBeenCalledWith("run-mock-1", process.cwd());
    } finally {
      await client.close();
      await server.close();
    }
  });
});
