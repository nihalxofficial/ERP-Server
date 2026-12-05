import { z } from "zod";

export const activityQuerySchema = z.object({
  domain: z
    .enum(["all", "order", "product", "courier", "expense", "setting"])
    .optional()
    .default("all"),
  limit: z.coerce.number().int().min(1).max(200).optional().default(30),
  q: z.string().trim().max(100).optional().default(""),
  page: z.coerce.number().int().min(1).max(999).optional().default(1),
});
