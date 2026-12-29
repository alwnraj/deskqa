import fs from "node:fs";
import path from "node:path";
import type { WindowBounds } from "@trycua/cua-driver";
import type { PrunedAxElement } from "../driver/ax-pruner.js";
import {
  LockCacheSchema,
  type Fingerprint,
  type LockCache,
  type PixelHint,
} from "../schema/cache.js";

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

export function readLockCache(cachePath: string): LockCache | null {
  if (!fs.existsSync(cachePath)) {
    return null;
  }
  const raw = fs.readFileSync(cachePath, "utf8");
  return LockCacheSchema.parse(JSON.parse(raw));
}

export function writeLockCache(cachePath: string, cache: LockCache): void {
  const validated = LockCacheSchema.parse(cache);
  fs.mkdirSync(path.dirname(cachePath), { recursive: true });
  fs.writeFileSync(cachePath, `${JSON.stringify(validated, null, 2)}\n`, "utf8");
}

export function buildFingerprintFromElement(el: PrunedAxElement): Fingerprint {
  return {
    ...(el.automation_id ? { identifier: el.automation_id } : {}),
    role: el.role,
    ...(el.label ? { title: el.label } : {}),
    ancestor_roles: [...el.ancestor_roles],
    sibling_index_hint: el.sibling_index,
  };
}

export function buildPixelHintFromElement(
  el: PrunedAxElement,
  windowBounds?: WindowBounds | null
): PixelHint | undefined {
  if (!el.frame || !windowBounds) {
    return undefined;
  }
  if (windowBounds.width <= 0 || windowBounds.height <= 0) {
    return undefined;
  }
  const centerX = el.frame.x - windowBounds.x + el.frame.w / 2;
  const centerY = el.frame.y - windowBounds.y + el.frame.h / 2;
  const clamp = (n: number): number =>
    Math.min(1, Math.max(0, Number(n.toFixed(4))));

  return {
    norm_x: clamp(centerX / windowBounds.width),
    norm_y: clamp(centerY / windowBounds.height),
  };
}
