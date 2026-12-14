import { z } from "zod";

const editableOrderStatus = z.enum([
  "pending",
  "processing",
  "on-hold",
  "completed",
  "cancelled",
  "refunded",
  "failed",
]);

export const ordersQuerySchema = z.object({
  status: z
    .union([
      z.literal("any"),
      editableOrderStatus,
      z.literal("return"),
      z.literal("resend"),
      z.literal("booked"),
      z.literal("steadfast_pending"),
    ])
    .optional()
    .default("any"),
  q: z.string().max(100).optional().default(""),
  page: z.coerce.number().int().min(1).max(999).optional().default(1),
  range: z
    .enum(["today", "yesterday", "7days", "30days", "6months", "1year", "all"])
    .optional()
    .default("30days"),
  sort: z
    .enum(["date-desc", "date-asc", "id-desc", "id-asc", "modified-desc"])
    .optional()
    .default("date-desc"),
});

export const updateOrderBodySchema = z.object({
  status: editableOrderStatus.optional(),
  name: z.string().optional(),
  firstName: z.string().optional(),
  lastName: z.string().optional(),
  email: z.string().optional(),
  phone: z.string().optional(),
  company: z.string().optional(),
  address: z.string().optional(),
  address2: z.string().optional(),
  city: z.string().optional(),
  state: z.string().optional(),
  postcode: z.string().optional(),
  country: z.string().optional(),
  codAmount: z.coerce.number().min(0).optional(),
  productName: z.string().optional(),
  invoice: z.string().optional(),
  customerNote: z.string().optional(),
});

export const bulkOrderBodySchema = z.object({
  ids: z
    .array(z.coerce.number().int().positive())
    .min(1, "Select between 1 and 50 orders.")
    .max(50, "Select between 1 and 50 orders."),
  status: editableOrderStatus,
});

export const orderNoteBodySchema = z.object({
  note: z.string().trim().min(1, "Note is required."),
  customerNote: z.boolean().optional().default(false),
});
