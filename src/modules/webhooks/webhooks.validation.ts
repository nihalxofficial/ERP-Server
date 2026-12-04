import { z } from "zod";

export const wooWebhookHeadersSchema = z.object({
  "x-wc-webhook-signature": z.string().optional(),
  "x-wc-webhook-topic": z.string().optional(),
});
