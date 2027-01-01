import { z } from "zod";

export const scanBodySchema = z.object({
  code: z.string().trim().min(1, "Scan a barcode."),
  device: z.string().trim().optional(),
  items: z
    .array(
      z.object({
        lineItemId: z.coerce.number().int().positive(),
        quantity: z.coerce.number().int().positive(),
      }),
    )
    .optional(),
});
