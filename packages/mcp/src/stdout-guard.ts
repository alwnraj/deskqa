import { format } from "node:util";

type ConsoleMethodName = "log" | "info" | "warn" | "debug";

const REDIRECTED_METHODS: readonly ConsoleMethodName[] = [
  "log",
  "info",
  "warn",
  "debug",
];

let activeRestore: (() => void) | null = null;

/**
 * Redirects `console.log`, `console.info`, `console.warn`, and `console.debug`
 * to `process.stderr` so that `process.stdout` remains strictly reserved for
 * MCP JSON-RPC frames. Leaves `process.stdout` untouched.
 *
 * Returns a restore function that reverts `console` methods back to their
 * previous implementations.
 */
export function redirectConsoleToStderr(): () => void {
  if (activeRestore !== null) {
    return activeRestore;
  }

  const originals: Record<ConsoleMethodName, (...args: unknown[]) => void> = {
    log: console.log,
    info: console.info,
    warn: console.warn,
    debug: console.debug,
  };

  for (const method of REDIRECTED_METHODS) {
    console[method] = (...args: unknown[]): void => {
      process.stderr.write(`${format(...args)}\n`);
    };
  }

  let restored = false;
  const restore = (): void => {
    if (restored) {
      return;
    }
    restored = true;
    for (const method of REDIRECTED_METHODS) {
      console[method] = originals[method];
    }
    if (activeRestore === restore) {
      activeRestore = null;
    }
  };

  activeRestore = restore;
  return restore;
}

export function isConsoleRedirectedToStderr(): boolean {
  return activeRestore !== null;
}
