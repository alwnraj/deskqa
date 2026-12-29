import fs from "node:fs";
import path from "node:path";
import { readLockCache, writeLockCache } from "../cache/lock-cache.js";
import { PatchFileSchema, type LockCache } from "../schema/cache.js";

export interface ApproveHealResult {
  run_id: string;
  suite: string;
  cache_path: string;
  patched_steps: string[];
}

export function assertSafeRunId(runId: string): void {
  if (
    !runId ||
    runId.includes("..") ||
    runId.includes("/") ||
    runId.includes("\\") ||
    !/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(runId)
  ) {
    throw new Error(
      `Invalid run_id "${runId}": path traversal or unsafe characters are not allowed.`
    );
  }
}

export function findPatchFileInRunDir(runDir: string): string {
  if (!fs.existsSync(runDir)) {
    throw new Error(`Run directory not found: ${runDir}`);
  }
  const files = fs
    .readdirSync(runDir)
    .filter((f) => f.endsWith(".patch.json"))
    .sort();
  if (files.length === 0) {
    throw new Error(`No .patch.json file found in run directory: ${runDir}`);
  }
  return path.join(runDir, files[0]!);
}

export async function approveHeal(
  runId: string,
  cwd?: string
): Promise<ApproveHealResult> {
  assertSafeRunId(runId);
  const baseDir = cwd ?? process.cwd();
  const runDir = path.resolve(baseDir, ".qa-runs", runId);
  const patchFilePath = findPatchFileInRunDir(runDir);

  const patchDoc = PatchFileSchema.parse(
    JSON.parse(fs.readFileSync(patchFilePath, "utf8"))
  );

  const cachePath = path.isAbsolute(patchDoc.cache_path)
    ? patchDoc.cache_path
    : path.resolve(baseDir, patchDoc.cache_path);

  const now = new Date().toISOString();
  const existingCache = readLockCache(cachePath);
  const nextCache: LockCache = existingCache ?? {
    version: 2,
    suite: patchDoc.suite,
    updatedAt: now,
    steps: {},
  };

  const patchedSteps: string[] = [];
  for (const patch of patchDoc.patches) {
    const srcPatchAbs = path.isAbsolute(patch.new_patch_relpath)
      ? patch.new_patch_relpath
      : path.resolve(baseDir, patch.new_patch_relpath);
    const dstPatchAbs = path.isAbsolute(patch.new_anchor.patch_relpath)
      ? patch.new_anchor.patch_relpath
      : path.resolve(baseDir, patch.new_anchor.patch_relpath);

    if (fs.existsSync(srcPatchAbs)) {
      fs.mkdirSync(path.dirname(dstPatchAbs), { recursive: true });
      fs.copyFileSync(srcPatchAbs, dstPatchAbs);
    }

    nextCache.steps[patch.step_id] = {
      strategy: patch.strategy,
      ...(existingCache?.steps[patch.step_id]?.delivery
        ? { delivery: existingCache.steps[patch.step_id]!.delivery }
        : {}),
      anchor: patch.new_anchor,
      updatedAt: now,
    };
    patchedSteps.push(patch.step_id);
  }
  nextCache.updatedAt = now;

  writeLockCache(cachePath, nextCache);

  const approvedPatch = PatchFileSchema.parse({
    ...patchDoc,
    status: "approved",
  });
  fs.writeFileSync(
    patchFilePath,
    `${JSON.stringify(approvedPatch, null, 2)}\n`,
    "utf8"
  );

  return {
    run_id: runId,
    suite: patchDoc.suite,
    cache_path: path.relative(baseDir, cachePath) || cachePath,
    patched_steps: patchedSteps,
  };
}
