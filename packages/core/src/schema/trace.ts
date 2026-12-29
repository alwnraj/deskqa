import { z } from "zod";
import { GroundingActionSchema } from "./grounding.js";

export const TraceStepRecordSchema = z.strictObject({
  step_id: z.string().min(1),
  instruction: z.string().min(1),
  pruned_ax_tree: z.string(),
  screenshot_relpath: z.string().min(1),
  grounding_action: GroundingActionSchema,
  verified_by_assertions: z.boolean(),
});
export type TraceStepRecord = z.infer<typeof TraceStepRecordSchema>;

export const TraceBundleSchema = z.strictObject({
  version: z.literal(1),
  run_id: z.string().min(1),
  suite: z.string().min(1),
  created_at: z.string().min(1),
  steps: z.array(TraceStepRecordSchema),
});
export type TraceBundle = z.infer<typeof TraceBundleSchema>;

export const LiveTraceRecordSchema = z.strictObject({
  id: z.string().min(1),
  task_type: z.literal("self_heal"),
  template_id: z.string().min(1),
  theme_id: z.string().min(1),
  screenshot_path: z.string().min(1),
  instruction: z.string().min(1),
  pruned_ax_tree: z.string(),
  grounding_action: GroundingActionSchema,
  verified_by_assertions: z.literal(true),
});
export type LiveTraceRecord = z.infer<typeof LiveTraceRecordSchema>;
