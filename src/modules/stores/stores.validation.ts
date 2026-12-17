import { z } from "zod";

const wooFieldsSchema = z.object({
  domain: z.string().trim().optional().default(""),
  consumerKey: z.string().trim().optional().default(""),
  consumerSecret: z.string().trim().optional().default(""),
  webhookSecret: z.string().trim().optional().default(""),
  wordpressUsername: z.string().trim().optional().default(""),
  wordpressApplicationPassword: z.string().trim().optional().default(""),
  enabled: z.boolean().optional(),
});

const steadfastFieldsSchema = z.object({
  name: z.string().trim().optional(),
  apiKey: z.string().trim().optional().default(""),
  secretKey: z.string().trim().optional().default(""),
  webhookToken: z.string().trim().optional(),
  baseUrl: z.string().trim().optional().default("https://portal.packzy.com/api/v1"),
  autoBook: z.boolean().optional().default(true),
  pickupAddressId: z.coerce.number().int().positive().optional(),
  enabled: z.boolean().optional(),
});

export const createStoreSchema = z.object({
  name: z.string().trim().min(1, "Store name is required."),
  domain: z.string().trim().optional().default(""),
  currency: z.string().trim().min(1).max(10).optional().default("BDT"),
  currencySymbol: z.string().trim().min(1).max(10).optional().default("৳"),
  timeZone: z.string().trim().min(1).optional().default("Asia/Dhaka"),
  isActive: z.boolean().optional().default(false),
  woocommerce: wooFieldsSchema.optional(),
  steadfast: steadfastFieldsSchema.optional(),
});

export const updateStoreSchema = z.object({
  name: z.string().trim().min(1).optional(),
  domain: z.string().trim().optional(),
  currency: z.string().trim().min(1).max(10).optional(),
  currencySymbol: z.string().trim().min(1).max(10).optional(),
  timeZone: z.string().trim().min(1).optional(),
  woocommerce: wooFieldsSchema.optional(),
  steadfast: steadfastFieldsSchema.optional(),
});

export const disconnectSchema = z.object({
  clearCredentials: z.boolean().optional().default(false),
});
