import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

const DEFAULT_RING_BUFFER_BYTES = 64 * 1024;

export class ByteRingBuffer {
  private readonly capacity: number;
  private chunks: Buffer[] = [];
  private totalBytes = 0;

  constructor(capacityBytes = DEFAULT_RING_BUFFER_BYTES) {
    this.capacity = Math.max(1024, capacityBytes);
  }

  append(data: Buffer | string): void {
    const buf = typeof data === "string" ? Buffer.from(data, "utf8") : data;
    if (buf.length === 0) {
      return;
    }
    if (buf.length >= this.capacity) {
      this.chunks = [buf.subarray(buf.length - this.capacity)];
      this.totalBytes = this.capacity;
      return;
    }
    this.chunks.push(buf);
    this.totalBytes += buf.length;
    while (this.totalBytes > this.capacity && this.chunks.length > 0) {
      const first = this.chunks[0]!;
      const excess = this.totalBytes - this.capacity;
      if (first.length <= excess) {
        this.chunks.shift();
        this.totalBytes -= first.length;
      } else {
        this.chunks[0] = first.subarray(excess);
        this.totalBytes -= excess;
      }
    }
  }

  toString(): string {
    if (this.chunks.length === 0) {
      return "";
    }
    return Buffer.concat(this.chunks, this.totalBytes).toString("utf8");
  }

  byteLength(): number {
    return this.totalBytes;
  }
}

function resolveNativeElectronWalkingUp(startDir: string): string | null {
  let current = path.resolve(startDir);
  while (true) {
    try {
      const req = createRequire(path.join(current, "package.json"));
      const electronPath = req("electron");
      if (typeof electronPath === "string" && fs.existsSync(electronPath)) {
        return electronPath;
      }
    } catch {
      // walk up to parent directory
    }
    const parent = path.dirname(current);
    if (parent === current) {
      break;
    }
    current = parent;
  }
  return null;
}

function findElectronBinWalkingUp(startDir: string): string | null {
  let current = path.resolve(startDir);
  while (true) {
    const candidate = path.join(current, "node_modules", ".bin", "electron");
    if (fs.existsSync(candidate)) {
      return candidate;
    }
    const parent = path.dirname(current);
    if (parent === current) {
      break;
    }
    current = parent;
  }
  return null;
}

export function resolveElectronBinary(targetDir?: string): string {
  const searchRoots = [
    ...(targetDir ? [path.resolve(targetDir)] : []),
    process.cwd(),
  ];

  // 1. Prefer native Electron binary (e.g. Electron.app/Contents/MacOS/Electron)
  //    so child.pid is the real GUI process rather than the .bin/electron Node wrapper.
  for (const root of searchRoots) {
    const nativePath = resolveNativeElectronWalkingUp(root);
    if (nativePath) {
      return nativePath;
    }
  }

  try {
    const req = createRequire(import.meta.url);
    const electronPath = req("electron");
    if (typeof electronPath === "string" && fs.existsSync(electronPath)) {
      return electronPath;
    }
  } catch {
    // ignore
  }

  // 2. Fallback to node_modules/.bin/electron only if native resolution failed
  for (const root of searchRoots) {
    const binPath = findElectronBinWalkingUp(root);
    if (binPath) {
      return binPath;
    }
  }

  throw new Error(
    "Unable to resolve local 'electron' binary. Ensure dependencies are installed (`pnpm install`) and avoid invoking via `npx`."
  );
}

export function isElectronOrChromiumTarget(command: string, args: string[]): boolean {
  const base = path.basename(command).toLowerCase();
  if (
    base === "electron" ||
    base.includes("electron") ||
    base.includes("chromium") ||
    base.includes("chrome")
  ) {
    return true;
  }
  for (const arg of args) {
    if (!arg || arg.startsWith("-")) {
      continue;
    }
    const pkgPath = path.join(arg, "package.json");
    if (fs.existsSync(pkgPath)) {
      try {
        const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8")) as {
          dependencies?: Record<string, string>;
          devDependencies?: Record<string, string>;
        };
        if (pkg.dependencies?.["electron"] || pkg.devDependencies?.["electron"]) {
          return true;
        }
      } catch {
        // ignore invalid package.json
      }
    }
    break;
  }
  return false;
}

export function injectRendererAccessibilityFlag(args: string[]): string[] {
  if (args.includes("--force-renderer-accessibility")) {
    return [...args];
  }
  return ["--force-renderer-accessibility", ...args];
}

export interface LaunchCommandSpec {
  binPath: string;
  args: string[];
  isElectron: boolean;
}

export function prepareLaunchCommand(
  command: string,
  args: string[],
  options?: { cwd?: string; targetDir?: string }
): LaunchCommandSpec {
  const trimmed = command.trim();
  const base = path.basename(trimmed).toLowerCase();
  const targetDir =
    options?.targetDir ??
    (args[0] && !args[0].startsWith("-") ? path.resolve(options?.cwd ?? process.cwd(), args[0]) : options?.cwd);

  const isElectronCmd = base === "electron";
  const binPath = isElectronCmd ? resolveElectronBinary(targetDir) : trimmed;
  const isElectron = isElectronCmd || isElectronOrChromiumTarget(binPath, args);
  const finalArgs = isElectron ? injectRendererAccessibilityFlag(args) : [...args];

  return {
    binPath,
    args: finalArgs,
    isElectron,
  };
}

export interface LaunchProcessOptions {
  command: string;
  args: string[];
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  targetDir?: string;
  stderrBufferBytes?: number;
}

export class ManagedProcess {
  readonly pid: number;
  readonly binPath: string;
  readonly args: string[];
  private readonly child: ChildProcess;
  private readonly stdoutBuf: ByteRingBuffer;
  private readonly stderrBuf: ByteRingBuffer;
  private exited = false;
  private terminated = false;
  private listenersRegistered = false;
  private spawnError: Error | null = null;
  private exitPromise: Promise<void>;
  private readonly onSigInt: () => void;
  private readonly onSigTerm: () => void;
  private readonly onExit: () => void;

  constructor(child: ChildProcess, binPath: string, args: string[], bufferBytes = DEFAULT_RING_BUFFER_BYTES) {
    this.child = child;
    this.binPath = binPath;
    this.args = args;
    this.stdoutBuf = new ByteRingBuffer(bufferBytes);
    this.stderrBuf = new ByteRingBuffer(bufferBytes);

    this.onSigInt = () => {
      this.forceKillGroup();
    };
    this.onSigTerm = () => {
      this.forceKillGroup();
    };
    this.onExit = () => {
      if (this.isAlive()) {
        this.forceKillGroup();
      }
    };

    let resolveExit!: () => void;
    this.exitPromise = new Promise<void>((resolve) => {
      resolveExit = resolve;
    });

    // Attach error/exit listeners BEFORE checking child.pid so async ENOENT/EACCES
    // 'error' events emitted on the next tick never become unhandled exceptions.
    child.on("error", (err) => {
      this.spawnError = err;
      this.stderrBuf.append(`${err.message}\n`);
      this.exited = true;
      this.cleanupListeners();
      resolveExit();
    });

    child.once("exit", () => {
      this.exited = true;
      this.cleanupListeners();
      resolveExit();
    });

    if (!child.pid) {
      this.exited = true;
      throw new Error(
        `Failed to spawn process "${binPath}": ${this.spawnError?.message ?? "process did not receive a PID"}`
      );
    }

    this.pid = child.pid;

    child.stdout?.on("data", (chunk: Buffer | string) => {
      this.stdoutBuf.append(chunk);
    });
    child.stderr?.on("data", (chunk: Buffer | string) => {
      this.stderrBuf.append(chunk);
    });

    this.listenersRegistered = true;
    process.once("SIGINT", this.onSigInt);
    process.once("SIGTERM", this.onSigTerm);
    process.once("exit", this.onExit);
  }

  private cleanupListeners(): void {
    if (!this.listenersRegistered) {
      return;
    }
    this.listenersRegistered = false;
    process.off("SIGINT", this.onSigInt);
    process.off("SIGTERM", this.onSigTerm);
    process.off("exit", this.onExit);
  }

  isAlive(): boolean {
    return !this.exited && this.child.exitCode === null && this.child.signalCode === null;
  }

  getStderrText(): string {
    return this.stderrBuf.toString();
  }

  getStdoutText(): string {
    return this.stdoutBuf.toString();
  }

  private sendSignal(signal: NodeJS.Signals): void {
    try {
      process.kill(-this.pid, signal);
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code === "ESRCH") {
        return;
      }
      try {
        this.child.kill(signal);
      } catch {
        // already exited
      }
    }
  }

  private forceKillGroup(): void {
    if (!this.isAlive()) {
      return;
    }
    this.sendSignal("SIGKILL");
  }

  async terminate(graceMs = 2000): Promise<void> {
    if (this.terminated || !this.isAlive()) {
      this.terminated = true;
      this.cleanupListeners();
      return;
    }
    this.terminated = true;

    this.sendSignal("SIGTERM");

    const deadline = Date.now() + Math.max(100, graceMs);
    while (this.isAlive() && Date.now() < deadline) {
      await Promise.race([
        this.exitPromise,
        new Promise<void>((resolve) => setTimeout(resolve, 50)),
      ]);
    }

    if (this.isAlive()) {
      this.sendSignal("SIGKILL");
      await Promise.race([
        this.exitPromise,
        new Promise<void>((resolve) => setTimeout(resolve, 500)),
      ]);
    }

    this.cleanupListeners();
  }
}

export function launchManagedProcess(options: LaunchProcessOptions): ManagedProcess {
  const prepared = prepareLaunchCommand(options.command, options.args, {
    cwd: options.cwd,
    targetDir: options.targetDir,
  });

  const child = spawn(prepared.binPath, prepared.args, {
    detached: true,
    cwd: options.cwd ?? process.cwd(),
    env: options.env ?? process.env,
    stdio: ["ignore", "pipe", "pipe"],
  });

  return new ManagedProcess(child, prepared.binPath, prepared.args, options.stderrBufferBytes);
}
