import { z } from "zod";
import { RunModeSchema } from "./qa-spec.js";
import { VisualBugTriageSchema } from "./triage.js";

export const FingerprintSchema = z.strictObject({
  identifier: z.string().min(1).optional(),
  role: z.string().min(1),
  title: z.string().optional(),
  ancestor_roles: z.array(z.string()).default([]),
  sibling_index_hint: z.number().int().min(0).optional(),
});
export type Fingerprint = z.infer<typeof FingerprintSchema>;

export const PixelHintSchema = z.strictObject({
  norm_x: z.number().finite().min(0).max(1),
  norm_y: z.number().finite().min(0).max(1),
});
export type PixelHint = z.infer<typeof PixelHintSchema>;

export const CacheStrategySchema = z.enum([
  "element_background",
  "pixel_background",
  "foreground",
]);
export type CacheStrategy = z.infer<typeof CacheStrategySchema>;

export const CachedStepSchema = z.strictObject({
  strategy: CacheStrategySchema,
  fingerprint: FingerprintSchema.optional(),
  pixelHint: PixelHintSchema.optional(),
  updatedAt: z.string().min(1),
});
export type CachedStep = z.infer<typeof CachedStepSchema>;

export const LockCacheSchema = z.strictObject({
  version: z.literal(1),
  suite: z.string().min(1),
  updatedAt: z.string().min(1),
  steps: z.record(z.string(), CachedStepSchema),
});
export type LockCache = z.infer<typeof LockCacheSchema>;

export const PatchEntrySchema = z.strictObject({
  step_id: z.string().min(1),
  old_fingerprint: FingerprintSchema.optional(),
  new_fingerprint: FingerprintSchema.optional(),
  new_pixel_hint: PixelHintSchema.optional(),
  strategy: CacheStrategySchema,
  vlm_reasoning: z.string().min(1),
});
export type PatchEntry = z.infer<typeof PatchEntrySchema>;

export const PatchStatusSchema = z.enum(["pending", "approved", "applied", "rejected"]);
export type PatchStatus = z.infer<typeof PatchStatusSchema>;

export const PatchFileSchema = z.strictObject({
  version: z.literal(1),
  run_id: z.string().min(1),
  suite: z.string().min(1),
  cache_path: z.string().min(1),
  status: PatchStatusSchema,
  patches: z.array(PatchEntrySchema),
});
export type PatchFile = z.infer<typeof PatchFileSchema>;

export const RunSummaryStepSchema = z.strictObject({
  id: z.string().min(1),
  tier: z.string().min(1),
  ok: z.boolean(),
});
export type RunSummaryStep = z.infer<typeof RunSummaryStepSchema>;

export const RunSummaryAssertionSchema = z.strictObject({
  id: z.string().min(1),
  type: z.string().min(1),
  ok: z.boolean(),
  detail: z.string(),
});
export type RunSummaryAssertion = z.infer<typeof RunSummaryAssertionSchema>;

export const RunStatusSchema = z.enum(["passed", "failed", "error"]);
export type RunStatus = z.infer<typeof RunStatusSchema>;

export const RunSummarySchema = z.strictObject({
  run_id: z.string().min(1),
  suite: z.string().min(1),
  mode: RunModeSchema,
  status: RunStatusSchema,
  exit_code: z.number().int().min(0),
  duration_ms: z.number().finite().min(0),
  llm_calls: z.number().int().min(0),
  vlm_base_url: z.string().nullable(),
  vlm_model: z.string().nullable(),
  tiers_used: z.array(z.string()),
  steps: z.array(RunSummaryStepSchema),
  assertions: z.array(RunSummaryAssertionSchema),
  visual_bug: VisualBugTriageSchema.nullable(),
  patch_path: z.string().nullable(),
});
export type RunSummary = z.infer<typeof RunSummarySchema>;
