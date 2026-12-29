import { z } from "zod";
import { NormalizedBoxSchema } from "./grounding.js";
import { DeliveryModeSchema, RunModeSchema } from "./qa-spec.js";
import { VisualBugTriageSchema } from "./triage.js";

export const WindowSizeSchema = z.strictObject({
  width: z.number().int().positive(),
  height: z.number().int().positive(),
});
export type WindowSize = z.infer<typeof WindowSizeSchema>;

export const VisualAnchorSchema = z.strictObject({
  norm_x: z.number().finite().min(0).max(1),
  norm_y: z.number().finite().min(0).max(1),
  target_box: NormalizedBoxSchema,
  patch_relpath: z.string().min(1),
  recorded_window_size: WindowSizeSchema,
  match_threshold: z.number().finite().min(0.5).max(1).default(0.88),
});
export type VisualAnchor = z.infer<typeof VisualAnchorSchema>;

export const CacheStrategySchema = z.enum([
  "visual_anchor",
  "visual_search",
  "vlm_visual",
]);
export type CacheStrategy = z.infer<typeof CacheStrategySchema>;

export const CachedStepSchema = z.strictObject({
  strategy: CacheStrategySchema,
  delivery: DeliveryModeSchema.optional(),
  anchor: VisualAnchorSchema,
  updatedAt: z.string().min(1),
});
export type CachedStep = z.infer<typeof CachedStepSchema>;

export const LockCacheSchema = z.strictObject({
  version: z.literal(2),
  suite: z.string().min(1),
  updatedAt: z.string().min(1),
  steps: z.record(z.string(), CachedStepSchema),
});
export type LockCache = z.infer<typeof LockCacheSchema>;

export const PatchEntrySchema = z.strictObject({
  step_id: z.string().min(1),
  old_anchor: VisualAnchorSchema.optional(),
  new_anchor: VisualAnchorSchema,
  old_patch_relpath: z.string().min(1).optional(),
  new_patch_relpath: z.string().min(1),
  strategy: CacheStrategySchema,
  vlm_reasoning: z.string().min(1),
});
export type PatchEntry = z.infer<typeof PatchEntrySchema>;

export const PatchStatusSchema = z.enum(["pending", "approved", "applied", "rejected"]);
export type PatchStatus = z.infer<typeof PatchStatusSchema>;

export const PatchFileSchema = z.strictObject({
  version: z.literal(2),
  run_id: z.string().min(1),
  suite: z.string().min(1),
  cache_path: z.string().min(1),
  status: PatchStatusSchema,
  patches: z.array(PatchEntrySchema),
});
export type PatchFile = z.infer<typeof PatchFileSchema>;

export const TimelineStepSchema = z.strictObject({
  step_id: z.string().min(1),
  action: z.string().min(1),
  prompt: z.string().optional(),
  tier: z.string().min(1),
  ok: z.boolean(),
  duration_ms: z.number().finite().min(0),
  match_score: z.number().finite().min(-1).max(1).nullable(),
  clicked_norm_x: z.number().finite().min(0).max(1).nullable(),
  clicked_norm_y: z.number().finite().min(0).max(1).nullable(),
  target_box: NormalizedBoxSchema.nullable(),
  before_screenshot: z.string().nullable(),
  after_screenshot: z.string().nullable(),
  annotated_screenshot: z.string().nullable(),
  reasoning: z.string().nullable(),
});
export type TimelineStep = z.infer<typeof TimelineStepSchema>;

export const RunTimelineSchema = z.strictObject({
  version: z.literal(2),
  run_id: z.string().min(1),
  suite: z.string().min(1),
  mode: RunModeSchema,
  steps: z.array(TimelineStepSchema),
});
export type RunTimeline = z.infer<typeof RunTimelineSchema>;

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
  report_path: z.string().nullable(),
});
export type RunSummary = z.infer<typeof RunSummarySchema>;
