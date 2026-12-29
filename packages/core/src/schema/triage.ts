import { z } from "zod";

export const BugCategorySchema = z.enum([
  "none",
  "text_overlap",
  "clipped_modal",
  "stuck_spinner",
  "unexpected_error_dialog",
  "broken_layout_blank",
  "disabled_primary_cta",
]);
export type BugCategory = z.infer<typeof BugCategorySchema>;

export const BugSeveritySchema = z.enum(["none", "minor", "major", "blocker"]);
export type BugSeverity = z.infer<typeof BugSeveritySchema>;

export const EvidenceBoxSchema = z
  .tuple([
    z.number().finite().min(0).max(1),
    z.number().finite().min(0).max(1),
    z.number().finite().min(0).max(1),
    z.number().finite().min(0).max(1),
  ])
  .superRefine((box, ctx) => {
    const [x1, y1, x2, y2] = box;
    if (x1 >= x2) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: [2],
        message: "evidence_box requires x1 < x2",
      });
    }
    if (y1 >= y2) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: [3],
        message: "evidence_box requires y1 < y2",
      });
    }
  });
export type EvidenceBox = z.infer<typeof EvidenceBoxSchema>;

export const VisualBugTriageSchema = z
  .strictObject({
    has_bug: z.boolean(),
    bug_category: BugCategorySchema,
    severity: BugSeveritySchema,
    evidence_box: EvidenceBoxSchema.nullable(),
    reasoning: z.string().min(1),
  })
  .superRefine((val, ctx) => {
    if (!val.has_bug) {
      if (val.bug_category !== "none") {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["bug_category"],
          message: "bug_category must be 'none' when has_bug is false",
        });
      }
      if (val.severity !== "none") {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["severity"],
          message: "severity must be 'none' when has_bug is false",
        });
      }
      if (val.evidence_box !== null) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["evidence_box"],
          message: "evidence_box must be null when has_bug is false",
        });
      }
    } else {
      if (val.bug_category === "none") {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["bug_category"],
          message: "bug_category must not be 'none' when has_bug is true",
        });
      }
      if (val.severity === "none") {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["severity"],
          message: "severity must not be 'none' when has_bug is true",
        });
      }
    }
  });

export type VisualBugTriage = z.infer<typeof VisualBugTriageSchema>;
