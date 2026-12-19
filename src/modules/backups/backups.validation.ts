import { z } from "zod";

export const updateBackupScheduleSchema = z.object({
  frequency: z.enum(["off", "daily", "weekly"]),
  retention: z.coerce.number().int().min(1).max(90),
  time: z
    .string()
    .regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Time must use HH:mm (24-hour) format.")
    .optional(),
});

export const restoreSnapshotSchema = z.object({
  content: z.string().min(1, "Backup content is required."),
});
