import { z } from "zod";

export const GroundingStrategySchema = z.enum(["ax_index", "pixel"]);
export type GroundingStrategy = z.infer<typeof GroundingStrategySchema>;

export const GroundingActionSchema = z
  .strictObject({
    strategy: GroundingStrategySchema,
    ax_index: z.number().int().min(0).nullable(),
    norm_x: z.number().finite().min(0).max(1).nullable(),
    norm_y: z.number().finite().min(0).max(1).nullable(),
    reasoning: z.string().min(1),
  })
  .superRefine((val, ctx) => {
    if (val.strategy === "ax_index") {
      if (val.ax_index === null) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["ax_index"],
          message: "ax_index must be a non-negative integer when strategy is 'ax_index'",
        });
      }
      if (val.norm_x !== null) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["norm_x"],
          message: "norm_x must be null when strategy is 'ax_index'",
        });
      }
      if (val.norm_y !== null) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["norm_y"],
          message: "norm_y must be null when strategy is 'ax_index'",
        });
      }
    } else if (val.strategy === "pixel") {
      if (val.ax_index !== null) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["ax_index"],
          message: "ax_index must be null when strategy is 'pixel'",
        });
      }
      if (val.norm_x === null) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["norm_x"],
          message: "norm_x must be a finite number in [0, 1] when strategy is 'pixel'",
        });
      }
      if (val.norm_y === null) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["norm_y"],
          message: "norm_y must be a finite number in [0, 1] when strategy is 'pixel'",
        });
      }
    }
  });

export type GroundingAction = z.infer<typeof GroundingActionSchema>;
