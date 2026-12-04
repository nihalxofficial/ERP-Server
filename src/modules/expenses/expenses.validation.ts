import { z } from "zod";

export const createExpenseSchema = z.object({
  title: z.string().trim().min(1, "Expense title is required."),
  category: z
    .enum(["shipping", "ads", "packaging", "salary", "rent", "other"])
    .optional()
    .default("other"),
  amount: z.coerce.number().min(0, "Amount must be zero or more."),
  note: z.string().trim().optional(),
  incurredAt: z.string().optional(),
});
