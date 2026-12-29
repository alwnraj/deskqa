import fs from "node:fs";
import path from "node:path";
import type { QaAssertion } from "../schema/qa-spec.js";
import type { RunSummaryAssertion } from "../schema/cache.js";

export interface AssertionContext {
  isAlive: () => boolean;
  getStderrText: () => string;
  testProfileDir?: string;
  cwd?: string;
}

export function resolveAssertionPath(
  rawPath: string,
  testProfileDir?: string,
  cwd?: string
): string {
  const substituted = testProfileDir
    ? rawPath.replaceAll("${TEST_PROFILE_DIR}", testProfileDir)
    : rawPath;
  return path.isAbsolute(substituted)
    ? substituted
    : path.resolve(cwd ?? process.cwd(), substituted);
}

export function evaluateDeterministicAssertion(
  assertion: QaAssertion,
  context: AssertionContext
): RunSummaryAssertion | null {
  switch (assertion.type) {
    case "file_exists": {
      const targetPath = resolveAssertionPath(
        assertion.path,
        context.testProfileDir,
        context.cwd
      );
      const exists = fs.existsSync(targetPath);
      return {
        id: assertion.id,
        type: assertion.type,
        ok: exists,
        detail: exists
          ? `File exists: ${targetPath}`
          : `Expected file does not exist: ${targetPath}`,
      };
    }

    case "file_size_min_bytes": {
      const targetPath = resolveAssertionPath(
        assertion.path,
        context.testProfileDir,
        context.cwd
      );
      if (!fs.existsSync(targetPath)) {
        return {
          id: assertion.id,
          type: assertion.type,
          ok: false,
          detail: `File does not exist: ${targetPath}`,
        };
      }
      const stat = fs.statSync(targetPath);
      const ok = stat.size >= assertion.min_bytes;
      return {
        id: assertion.id,
        type: assertion.type,
        ok,
        detail: ok
          ? `File size ${stat.size} >= ${assertion.min_bytes} bytes`
          : `File size ${stat.size} < ${assertion.min_bytes} bytes`,
      };
    }

    case "process_alive": {
      const alive = context.isAlive();
      const stderrText = context.getStderrText();
      const matchedPatterns = assertion.no_stderr_patterns.filter((pat) =>
        stderrText.includes(pat)
      );
      const ok = alive && matchedPatterns.length === 0;
      const details: string[] = [];
      if (!alive) {
        details.push("Process exited unexpectedly");
      }
      if (matchedPatterns.length > 0) {
        details.push(
          `Matched forbidden stderr patterns: ${matchedPatterns.join(", ")}`
        );
      }
      return {
        id: assertion.id,
        type: assertion.type,
        ok,
        detail: ok ? "Process alive with clean stderr" : details.join("; "),
      };
    }

    case "visual_check":
      return null;
  }
}

export function evaluateDeterministicAssertions(
  assertions: QaAssertion[],
  context: AssertionContext
): RunSummaryAssertion[] {
  const results: RunSummaryAssertion[] = [];
  for (const assertion of assertions) {
    const res = evaluateDeterministicAssertion(assertion, context);
    if (res !== null) {
      results.push(res);
    }
  }
  return results;
}
