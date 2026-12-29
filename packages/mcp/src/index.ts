export {
  isConsoleRedirectedToStderr,
  redirectConsoleToStderr,
} from "./stdout-guard.js";
export {
  QA_TOOL_NAMES,
  createDeskqaMcpServer,
  qaApproveHealInputSchema,
  qaAuthorTestInputSchema,
  qaInspectFailureInputSchema,
  qaRunSuiteInputSchema,
  startMcpServer,
  type DeskqaMcpDependencies,
} from "./server.js";
