import fs from "node:fs";
import path from "node:path";
import { LockCacheSchema, type LockCache } from "../schema/cache.js";

export function slugifySuiteName(suiteName: string): string {
  const slug = suiteName
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return slug.length > 0 ? slug : "suite";
}

export function getCachePath(suiteName: string, cwd?: string): string {
  const slug = slugifySuiteName(suiteName);
  return path.resolve(cwd ?? process.cwd(), ".qa-cache", `${slug}.lock.json`);
}

export function getCachePatchesDir(suiteName: string, cwd?: string): string {
  const slug = slugifySuiteName(suiteName);
  return path.resolve(cwd ?? process.cwd(), ".qa-cache", slug, "patches");
}

export function getCachePatchRelPath(suiteName: string, stepId: string): string {
  const slug = slugifySuiteName(suiteName);
  const safeStep = slugifySuiteName(stepId);
  return path.posix.join(".qa-cache", slug, "patches", `${safeStep}.png`);
}

export function readLockCache(cachePath: string): LockCache | null {
  if (!fs.existsSync(cachePath)) {
    return null;
  }
  const raw = JSON.parse(fs.readFileSync(cachePath, "utf8")) as Record<string, unknown>;
  if (raw["version"] !== 2) {
    // Cleanly ignore legacy v1 AX lock caches so the runner rediscovers visually.
    return null;
  }
  return LockCacheSchema.parse(raw);
}

export function writeLockCache(cachePath: string, cache: LockCache): void {
  const validated = LockCacheSchema.parse(cache);
  fs.mkdirSync(path.dirname(cachePath), { recursive: true });
  fs.writeFileSync(cachePath, `${JSON.stringify(validated, null, 2)}\n`, "utf8");
}
