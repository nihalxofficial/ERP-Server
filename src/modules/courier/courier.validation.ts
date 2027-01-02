import { z } from "zod";

export const courierBookingsQuerySchema = z.object({
  filter: z
    .enum([
      "all",
      "in_review",
      "delivery_processing",
      "cod_processing",
      "return_requests",
      "pending",
      "delivered",
      "cancelled",
      "hold",
      "exceptional",
      "manual_link",
    ])
    .optional()
    .default("all"),
  source: z.enum(["all", "external", "internal"]).optional().default("all"),
  range: z
    .enum(["today", "yesterday", "7days", "30days", "6months", "1year", "all"])
    .optional()
    .default("all"),
  q: z.string().trim().max(100).optional().default(""),
  sort: z
    .enum(["newest", "oldest", "invoice", "recipient", "cod-high", "cod-low"])
    .optional()
    .default("newest"),
  page: z.coerce.number().int().min(1).max(999).optional().default(1),
});

export const courierTrackQuerySchema = z.object({
  mode: z.enum(["cid", "invoice", "tracking"]).optional().default("invoice"),
  q: z.string().trim().min(1, "Tracking query is required."),
});

export const courierLinkBodySchema = z.object({
  consignmentId: z.string().trim().min(1, "Consignment ID is required."),
});

export const courierReturnsQuerySchema = z.object({
  page: z.coerce.number().int().min(1).max(999).optional().default(1),
});

const singleBookSchema = z.object({
  invoice: z.string().trim().min(1, "Invoice is required."),
  recipientName: z.string().trim().min(1, "Recipient name is required."),
  recipientPhone: z.string().trim().min(1, "Recipient phone is required."),
  recipientAddress: z.string().trim().min(1, "Recipient address is required."),
  codAmount: z.coerce.number().min(0, "COD amount must be zero or more."),
  note: z.string().optional(),
  itemDescription: z.string().trim().max(200).optional(),
  orderId: z.coerce.number().int().positive().optional(),
  originalInvoice: z.string().trim().max(100).optional(),
  force: z.boolean().optional(),
});

export const courierBookBodySchema = z.union([
  z.object({
    items: z
      .array(singleBookSchema)
      .min(1, "Provide at least 1 parcel.")
      .max(500, "Provide at most 500 parcels."),
  }),
  singleBookSchema,
]);

export const courierReturnBodySchema = z
  .object({
    consignmentId: z.string().trim().optional(),
    invoice: z.string().trim().optional(),
    trackingCode: z.string().trim().optional(),
    reason: z.string().trim().optional(),
  })
  .refine(
    (data) => Boolean(data.consignmentId || data.invoice || data.trackingCode),
    { message: "Consignment ID, invoice, or tracking code is required." },
  );

export const courierPickupBodySchema = z.object({
  address: z.string().trim().min(1, "Pickup address is required."),
  policeStationId: z.coerce
    .number()
    .int()
    .positive("Police station is required."),
  contactNumber: z
    .string()
    .trim()
    .regex(/^01\d{9}$/, "Enter a valid 11-digit contact number."),
  estimQty: z.coerce.number().int().nonnegative().optional(),
  addressId: z.coerce.number().int().positive().optional(),
  note: z.string().trim().optional(),
});


export const courierReceivedBodySchema = z
  .object({
    consignmentId: z.string().trim().optional(),
    trackingCode: z.string().trim().optional(),
    invoice: z.string().trim().optional(),
    orderId: z.coerce.number().int().positive().optional(),
    receiverName: z.string().trim().optional(),
    batchId: z.string().trim().optional(),
    returnCharge: z.coerce.number().min(0).optional().default(0),
    stockRestored: z.boolean().optional().default(false),
    note: z.string().trim().optional(),
  })
  .refine((data) => Boolean(data.consignmentId || data.invoice), {
    message: "Consignment ID or invoice is required.",
  });