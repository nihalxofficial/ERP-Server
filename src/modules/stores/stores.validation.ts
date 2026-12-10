import { z } from "zod";
import { isSafeStoreUrl } from "../../utils/url";

const safeUrlField = (label: string) =>
  z
    .string()
    .trim()
    .refine((value) => !value || isSafeStoreUrl(value), {
      message: `${label} must be a public HTTPS URL (no http, localhost, private IP, or embedded credentials).`,
    });

const wooFieldsSchema = z.object({
  domain: safeUrlField("Store URL").optional().default(""),
  consumerKey: z.string().trim().optional().default(""),
  consumerSecret: z.string().trim().optional().default(""),
  webhookSecret: z.string().trim().optional().default(""),
  enabled: z.boolean().optional(),
});

const steadfastFieldsSchema = z.object({
  apiKey: z.string().trim().optional().default(""),
  secretKey: z.string().trim().optional().default(""),
  baseUrl: safeUrlField("SteadFast base URL")
    .optional()
    .default("https://portal.packzy.com/api/v1"),
  autoBook: z.boolean().optional().default(true),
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
