import { z } from "zod";

export const createExpenseSchema = z.object({
  date: z.string().optional(),
  category: z.string().trim().min(1, "Category is required."),
  amount: z.coerce.number().min(0, "Amount must be zero or more."),
  paymentMethod: z.string().trim().optional(),
  referenceId: z.string().trim().optional(),
  note: z.string().trim().optional(),
  createdBy: z.string().trim().optional(),
});

export const createCategorySchema = z.object({
  name: z.string().trim().min(1, "Category name is required."),
});