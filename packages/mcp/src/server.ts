import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import {
  RunModeInputSchema,
  approveHeal,
  authorTest,
  inspectFailure,
  runSuite,
} from "@deskqa/core";
import { z } from "zod";
import { redirectConsoleToStderr } from "./stdout-guard.js";

export const QA_TOOL_NAMES = [
  "qa_run_suite",
  "qa_inspect_failure",
  "qa_author_test",
  "qa_approve_heal",
] as const;

export const qaRunSuiteInputSchema = {
  suite_path: z.string().min(1),
  mode: RunModeInputSchema.optional(),
  test_profile: z.string().optional(),
  app_args: z.array(z.string()).optional(),
  record_trace: z.boolean().optional(),
};

export const qaInspectFailureInputSchema = {
  run_id: z.string().min(1),
};

export const qaAuthorTestInputSchema = {
  app_path: z.string().min(1),
  name: z.string().optional(),
  output_path: z.string().optional(),
  test_profile_dir: z.string().optional(),
  prompts: z.array(z.string().min(1)).optional(),
};

export const qaApproveHealInputSchema = {
  run_id: z.string().min(1),
};

export interface DeskqaMcpDependencies {
  runSuite?: typeof runSuite;
  inspectFailure?: typeof inspectFailure;
  authorTest?: typeof authorTest;
  approveHeal?: typeof approveHeal;
}

function formatToolResult(payload: unknown, isError = false) {
  return {
    content: [
      {
        type: "text" as const,
        text: JSON.stringify(payload, null, 2),
      },
    ],
    ...(isError ? { isError: true } : {}),
  };
}

function formatToolError(tool: string, err: unknown) {
  const message = err instanceof Error ? err.message : String(err);
  return formatToolResult({ error: message, tool }, true);
}

export function createDeskqaMcpServer(
  deps: DeskqaMcpDependencies = {},
): McpServer {
  const executeRunSuite = deps.runSuite ?? runSuite;
  const executeInspectFailure = deps.inspectFailure ?? inspectFailure;
  const executeAuthorTest = deps.authorTest ?? authorTest;
  const executeApproveHeal = deps.approveHeal ?? approveHeal;

  const server = new McpServer({
    name: "deskqa",
    version: "0.2.0",
  });

  server.tool(
    "qa_run_suite",
    "Execute a DeskQA test suite (.qa.yaml) and return run summary JSON.",
    qaRunSuiteInputSchema,
    async (input) => {
      try {
        const result = await executeRunSuite(input.suite_path, {
          mode: input.mode,
          testProfile: input.test_profile,
          appArgs: input.app_args,
          recordTrace: input.record_trace,
          cwd: process.cwd(),
        });
        return formatToolResult(result.summary);
      } catch (err) {
        return formatToolError("qa_run_suite", err);
      }
    },
  );

  server.tool(
    "qa_inspect_failure",
    "Inspect visual timeline, report.html path, patch diff, logs, and screenshots for a DeskQA run.",
    qaInspectFailureInputSchema,
    async (input) => {
      try {
        const diagnostics = await executeInspectFailure(
          input.run_id,
          process.cwd(),
        );
        return formatToolResult(diagnostics);
      } catch (err) {
        return formatToolError("qa_inspect_failure", err);
      }
    },
  );

  server.tool(
    "qa_author_test",
    "Inspect a live application screenshot and author a draft vision-only .qa.yaml v2 suite.",
    qaAuthorTestInputSchema,
    async (input) => {
      try {
        const authored = await executeAuthorTest({
          appPath: input.app_path,
          name: input.name,
          outputPath: input.output_path,
          testProfileDir: input.test_profile_dir,
          prompts: input.prompts,
          cwd: process.cwd(),
        });
        return formatToolResult(authored);
      } catch (err) {
        return formatToolError("qa_author_test", err);
      }
    },
  );

  server.tool(
    "qa_approve_heal",
    "Approve and apply pending .patch.json updates from a run to .qa-cache/*.lock.json.",
    qaApproveHealInputSchema,
    async (input) => {
      try {
        const approval = await executeApproveHeal(input.run_id, process.cwd());
        return formatToolResult(approval);
      } catch (err) {
        return formatToolError("qa_approve_heal", err);
      }
    },
  );

  return server;
}

export async function startMcpServer(): Promise<McpServer> {
  // Guard stdout before importing/initializing StdioServerTransport so no
  // non-JSON-RPC console output can corrupt the MCP transport stream.
  redirectConsoleToStderr();
  const { StdioServerTransport } = await import(
    "@modelcontextprotocol/sdk/server/stdio.js"
  );
  const server = createDeskqaMcpServer();
  const transport = new StdioServerTransport();
  await server.connect(transport);
  return server;
}
