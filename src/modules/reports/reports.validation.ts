import { z } from "zod";

export const reportRangeSchema = z.enum(["7days", "30days", "6months", "1year"]);

export const reportsQuerySchema = z.object({
  range: reportRangeSchema.optional().default("30days"),
});

export type ReportRangeKey = z.infer<typeof reportRangeSchema>;
