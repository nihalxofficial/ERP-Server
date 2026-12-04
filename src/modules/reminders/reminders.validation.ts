import { z } from "zod";

export const createReminderSchema = z.object({
  consignmentId: z.string().trim().optional(),
  orderId: z.coerce.number().int().positive().optional(),
  customerName: z.string().trim().min(1, "Customer name is required."),
  phone: z.string().trim().optional(),
  message: z.string().trim().min(1, "Reminder message is required."),
  remindAt: z.string().trim().min(1, "Reminder time is required."),
});

export const updateReminderSchema = z.object({
  status: z.enum(["pending", "done", "dismissed"]),
});
