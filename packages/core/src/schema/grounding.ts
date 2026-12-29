import { z } from "zod";

export const NormalizedBoxSchema = z
  .tuple([
    z.number().finite().min(0).max(1),
    z.number().finite().min(0).max(1),
    z.number().finite().min(0).max(1),
    z.number().finite().min(0).max(1),
  ])
  .superRefine(([x1, y1, x2, y2], ctx) => {
    if (!(x1 < x2)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: [2],
        message: "target_box must satisfy x1 < x2",
      });
    }
    if (!(y1 < y2)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: [3],
        message: "target_box must satisfy y1 < y2",
      });
    }
  });

export type NormalizedBox = z.infer<typeof NormalizedBoxSchema>;

export const GroundingActionSchema = z.strictObject({
  norm_x: z.number().finite().min(0).max(1),
  norm_y: z.number().finite().min(0).max(1),
  target_box: NormalizedBoxSchema.nullable(),
  reasoning: z.string().min(1),
});

export type GroundingAction = z.infer<typeof GroundingActionSchema>;
