import { z } from "zod";

const accountsRangeSchema = z.enum([
  "today",
  "7days",
  "30days",
  "90days",
  "6months",
  "1year",
  "all",
]);

export const accountsQuerySchema = z.object({
  range: accountsRangeSchema.optional().default("30days"),
  page: z.coerce.number().int().positive().optional(),
});
