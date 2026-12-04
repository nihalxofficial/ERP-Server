import { z } from "zod";

export const customersQuerySchema = z.object({
  q: z.string().max(100).optional().default(""),
  page: z.coerce.number().int().min(1).max(999).optional().default(1),
  filter: z.enum(["all", "repeat", "cancelled", "single"]).optional().default("all"),
  sort: z
    .enum(["recent", "orders-desc", "spent-desc", "cancelled-desc"])
    .optional()
    .default("recent"),
});
