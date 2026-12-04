import { z } from "zod";

export const createMovementSchema = z.object({
  productId: z.coerce.number().int().positive(),
  variationId: z.coerce.number().int().positive().optional(),
  productName: z.string().trim().min(1),
  direction: z.enum(["in", "out", "return_restock"]),
  quantity: z.coerce.number().int().positive(),
  referenceOrderId: z.coerce.number().int().positive().optional(),
  note: z.string().trim().optional(),
});
