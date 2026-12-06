import { z } from "zod";

export const activityQuerySchema = z.object({
  domain: z
    .enum([
      "all",
      "dashboard",
      "order",
      "product",
      "customer",
      "courier",
      "expense",
      "report",
      "employee",
      "setting",
    ])
    .optional()
    .default("all"),
  limit: z.coerce.number().int().min(1).max(200).optional().default(30),
  q: z.string().trim().max(100).optional().default(""),
  date: z.string().trim().max(10).optional().default(""),
  role: z
    .enum(["all", "admin", "employee", "user"])
    .optional()
    .default("all"),
  page: z.coerce.number().int().min(1).max(999).optional().default(1),
});
