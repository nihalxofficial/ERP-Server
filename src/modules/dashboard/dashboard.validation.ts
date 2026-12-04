import { z } from "zod";

export const dashboardRangeSchema = z.enum([
  "today",
  "7days",
  "30days",
  "6months",
  "1year",
  "all",
]);

export const dashboardQuerySchema = z.object({
  range: dashboardRangeSchema.optional().default("30days"),
  wooRange: dashboardRangeSchema.optional(),
  sfRange: dashboardRangeSchema.optional(),
});

export const dashboardRangeQuerySchema = z.object({
  range: dashboardRangeSchema.optional().default("30days"),
});
