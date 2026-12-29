import { z } from "zod";

export const RunModeSchema = z.enum([
  "discover",
  "replay_strict",
  "replay_with_heal",
  "auto_apply",
]);
export type RunMode = z.infer<typeof RunModeSchema>;

export const RunModeInputSchema = z.enum([
  "discover",
  "replay_strict",
  "replay_with_heal",
  "auto_apply",
  "strict",
  "draft_patch",
]);
export type RunModeInput = z.infer<typeof RunModeInputSchema>;

export function normalizeRunMode(mode: string): RunMode {
  switch (mode) {
    case "strict":
      return "replay_strict";
    case "draft_patch":
      return "replay_with_heal";
    case "discover":
    case "replay_strict":
    case "replay_with_heal":
    case "auto_apply":
      return mode;
    default:
      throw new Error(
        `Invalid run mode: "${mode}". Expected one of: discover, replay_strict, replay_with_heal, auto_apply, strict, draft_patch`
      );
  }
}

export const StepActionSchema = z.enum([
  "click",
  "double_click",
  "right_click",
  "type",
  "hotkey",
  "press_key",
  "scroll",
  "wait",
]);
export type StepAction = z.infer<typeof StepActionSchema>;

export const DeliveryModeSchema = z.enum(["background", "foreground"]);
export type DeliveryMode = z.infer<typeof DeliveryModeSchema>;

export const StepTargetSchema = z.strictObject({
  role: z.string().min(1).optional(),
  title: z.string().optional(),
  identifier: z.string().min(1).optional(),
  ancestor_roles: z.array(z.string()).optional(),
  sibling_index_hint: z.number().int().min(0).optional(),
  description: z.string().min(1).optional(),
});
export type StepTarget = z.infer<typeof StepTargetSchema>;

export const StepExpectSchema = z.strictObject({
  axStableMs: z.number().int().min(0).optional(),
  timeoutMs: z.number().int().positive().optional(),
  titleContains: z.string().min(1).optional(),
  elementPresent: StepTargetSchema.optional(),
});
export type StepExpect = z.infer<typeof StepExpectSchema>;

export const QaStepSchema = z.strictObject({
  id: z.string().min(1),
  action: StepActionSchema,
  target: StepTargetSchema.optional(),
  value: z.string().optional(),
  keys: z.array(z.string().min(1)).optional(),
  key: z.string().min(1).optional(),
  delta_x: z.number().finite().optional(),
  delta_y: z.number().finite().optional(),
  delivery: DeliveryModeSchema.optional(),
  allowPixelFallback: z.boolean().optional(),
  expect: StepExpectSchema.optional(),
});
export type QaStep = z.infer<typeof QaStepSchema>;

export const FileExistsAssertionSchema = z.strictObject({
  id: z.string().min(1),
  type: z.literal("file_exists"),
  path: z.string().min(1),
});
export type FileExistsAssertion = z.infer<typeof FileExistsAssertionSchema>;

export const FileSizeMinBytesAssertionSchema = z.strictObject({
  id: z.string().min(1),
  type: z.literal("file_size_min_bytes"),
  path: z.string().min(1),
  min_bytes: z.number().int().min(0),
});
export type FileSizeMinBytesAssertion = z.infer<typeof FileSizeMinBytesAssertionSchema>;

export const ProcessAliveAssertionSchema = z.strictObject({
  id: z.string().min(1),
  type: z.literal("process_alive"),
  no_stderr_patterns: z.array(z.string()).default([]),
});
export type ProcessAliveAssertion = z.infer<typeof ProcessAliveAssertionSchema>;

export const VisualCheckAssertionSchema = z.strictObject({
  id: z.string().min(1),
  type: z.literal("visual_check"),
  fail_on_severity: z
    .array(z.enum(["minor", "major", "blocker"]))
    .default(["major", "blocker"]),
});
export type VisualCheckAssertion = z.infer<typeof VisualCheckAssertionSchema>;

export const QaAssertionSchema = z.discriminatedUnion("type", [
  FileExistsAssertionSchema,
  FileSizeMinBytesAssertionSchema,
  ProcessAliveAssertionSchema,
  VisualCheckAssertionSchema,
]);
export type QaAssertion = z.infer<typeof QaAssertionSchema>;

export const QaAppConfigSchema = z.strictObject({
  command: z.string().min(1),
  args: z.array(z.string()).default([]),
  cwd: z.string().min(1).optional(),
  readinessTimeoutMs: z.number().int().positive().default(10000),
});
export type QaAppConfig = z.infer<typeof QaAppConfigSchema>;

export const QaTestProfileSchema = z.strictObject({
  defaultDir: z.string().min(1),
  cleanBeforeRun: z.boolean().default(true),
});
export type QaTestProfile = z.infer<typeof QaTestProfileSchema>;

export const QaSpecSchema = z.strictObject({
  version: z.literal(1),
  name: z.string().min(1),
  app: QaAppConfigSchema,
  testProfile: QaTestProfileSchema.optional(),
  steps: z.array(QaStepSchema).min(1),
  assertions: z.array(QaAssertionSchema).default([]),
});
export type QaSpec = z.infer<typeof QaSpecSchema>;
