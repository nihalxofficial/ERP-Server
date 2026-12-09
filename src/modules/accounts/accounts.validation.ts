import { z } from "zod";

const accountsRangeSchema = z.enum([
  "7days",
  "30days",
  "90days",
  "6months",
  "1year",
]);

export const accountsQuerySchema = z.object({
  range: accountsRangeSchema.optional().default("30days"),
  page: z.coerce.number().int().positive().optional(),
});
