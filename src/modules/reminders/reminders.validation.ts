import { z } from "zod";

export const createReminderSchema = z.object({
  type: z.string().trim().min(1, "Reminder type is required."),
  referenceId: z.string().trim().optional(),
  dueAt: z.string().trim().min(1, "Reminder time is required."),
  note: z.string().trim().optional(),
});

export const updateReminderSchema = z.object({
  status: z.enum(["pending", "done", "cancelled"]),
});