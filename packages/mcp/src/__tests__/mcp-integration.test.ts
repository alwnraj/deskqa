import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { existsSync, rmSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import type { JSONRPCMessage } from "@modelcontextprotocol/sdk/types.js";
import { afterEach, describe, expect, it } from "vitest";
import { QA_TOOL_NAMES } from "../index.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "../../../..");
const CLI_BIN_PATH = path.join(REPO_ROOT, "packages/cli/dist/bin.js");
const TEST_PROFILE_DIR = "/tmp/noteflow-mcp-test";

class InspectingStdioTransport implements Transport {
  private child: ChildProcessWithoutNullStreams | null = null;
  private stdoutBuffer = "";
  public readonly rawStdoutChunks: string[] = [];
  public readonly rawStdoutLines: string[] = [];
  public readonly nonJsonRpcLines: string[] = [];
  public readonly stderrChunks: string[] = [];

  public onclose?: () => void;
  public onerror?: (error: Error) => void;
  public onmessage?: <T extends JSONRPCMessage>(message: T) => void;

  constructor(
    private readonly command: string,
    private readonly args: string[],
    private readonly cwd: string,
  ) {}

  async start(): Promise<void> {
    if (this.child !== null) {
      return;
    }

    const child = spawn(this.command, this.args, {
      cwd: this.cwd,
      stdio: ["pipe", "pipe", "pipe"],
      env: process.env,
    });
    this.child = child;

    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");

    child.stdout.on("data", (chunk: string) => {
      this.rawStdoutChunks.push(chunk);
      this.stdoutBuffer += chunk;
      let newlineIdx = this.stdoutBuffer.indexOf("\n");
      while (newlineIdx !== -1) {
        const line = this.stdoutBuffer.slice(0, newlineIdx).replace(/\r$/, "");
        this.stdoutBuffer = this.stdoutBuffer.slice(newlineIdx + 1);
        if (line.length > 0) {
          this.rawStdoutLines.push(line);
          try {
            const parsed = JSON.parse(line) as JSONRPCMessage & {
              jsonrpc?: string;
            };
            if (parsed.jsonrpc !== "2.0") {
              this.nonJsonRpcLines.push(line);
            } else {
              this.onmessage?.(parsed);
            }
          } catch {
            this.nonJsonRpcLines.push(line);
          }
        }
        newlineIdx = this.stdoutBuffer.indexOf("\n");
      }
    });

    child.stderr.on("data", (chunk: string) => {
      this.stderrChunks.push(chunk);
    });

    child.on("error", (err) => {
      this.onerror?.(err);
    });

    child.on("close", () => {
      if (this.stdoutBuffer.trim().length > 0) {
        this.nonJsonRpcLines.push(this.stdoutBuffer);
      }
      this.onclose?.();
    });
  }

  async send(message: JSONRPCMessage): Promise<void> {
    if (!this.child || this.child.killed) {
      throw new Error("MCP child process is not running");
    }
    const serialized = `${JSON.stringify(message)}\n`;
    await new Promise<void>((resolve, reject) => {
      this.child!.stdin.write(serialized, (err) => {
        if (err) {
          reject(err);
        } else {
          resolve();
        }
      });
    });
  }

  async close(): Promise<void> {
    const child = this.child;
    if (!child) {
      return;
    }
    this.child = null;

    if (!child.killed && child.exitCode === null) {
      child.stdin.end();
      await new Promise<void>((resolve) => {
        const timer = setTimeout(() => {
          if (child.exitCode === null) {
            child.kill("SIGKILL");
          }
          resolve();
        }, 2000);
        child.once("close", () => {
          clearTimeout(timer);
          resolve();
        });
        child.kill("SIGTERM");
      });
    }
    this.onclose?.();
  }
}

describe("deskqa mcp stdio integration", () => {
  let transport: InspectingStdioTransport | null = null;
  let client: Client | null = null;

  afterEach(async () => {
    try {
      await client?.close();
    } catch {
      // ignore close errors during teardown
    }
    try {
      await transport?.close();
    } catch {
      // ignore close errors during teardown
    }
    client = null;
    transport = null;
    rmSync(TEST_PROFILE_DIR, { recursive: true, force: true });
  });

  it(
    "serves all 4 tools over stdio with zero non-JSON-RPC stdout bytes and runs qa_run_suite + qa_inspect_failure",
    async () => {
      expect(
        existsSync(CLI_BIN_PATH),
        `Expected built CLI binary at ${CLI_BIN_PATH}`,
      ).toBe(true);

      rmSync(TEST_PROFILE_DIR, { recursive: true, force: true });

      transport = new InspectingStdioTransport(
        process.execPath,
        [CLI_BIN_PATH, "mcp"],
        REPO_ROOT,
      );
      client = new Client(
        { name: "deskqa-mcp-integration-test", version: "0.1.0" },
        { capabilities: {} },
      );

      await client.connect(transport);

      const toolsList = await client.listTools();
      const toolNames = toolsList.tools.map((t) => t.name).sort();
      expect(toolNames).toEqual([...QA_TOOL_NAMES].sort());

      const runResult = await client.callTool({
        name: "qa_run_suite",
        arguments: {
          suite_path: "tests/noteflow-export.qa.yaml",
          mode: "replay_strict",
          test_profile: TEST_PROFILE_DIR,
        },
      });

      expect(runResult.isError).not.toBe(true);
      const runTextItem = (
        runResult.content as Array<{ type: string; text?: string }>
      ).find((item) => item.type === "text");
      expect(runTextItem?.text).toBeTruthy();

      const summary = JSON.parse(runTextItem!.text!) as {
        run_id: string;
        suite: string;
        status: string;
      };
      expect(typeof summary.run_id).toBe("string");
      expect(summary.run_id.length).toBeGreaterThan(0);
      expect(summary.status).toBe("passed");

      const inspectResult = await client.callTool({
        name: "qa_inspect_failure",
        arguments: {
          run_id: summary.run_id,
        },
      });

      expect(inspectResult.isError).not.toBe(true);
      const inspectTextItem = (
        inspectResult.content as Array<{ type: string; text?: string }>
      ).find((item) => item.type === "text");
      expect(inspectTextItem?.text).toBeTruthy();

      const diagnostics = JSON.parse(inspectTextItem!.text!) as Record<
        string,
        unknown
      >;
      expect(diagnostics.run_id).toBe(summary.run_id);

      // Verify zero non-JSON-RPC bytes were emitted on stdout
      expect(transport.rawStdoutLines.length).toBeGreaterThan(0);
      expect(transport.nonJsonRpcLines).toEqual([]);
    },
    120_000,
  );
});
