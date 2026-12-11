import { z } from "zod";

export const scanBodySchema = z.object({
  code: z.string().trim().min(1, "Scan a barcode."),
});
