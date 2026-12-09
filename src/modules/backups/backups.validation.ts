import { z } from "zod";

export const updateBackupScheduleSchema = z.object({
  frequency: z.enum(["off", "daily", "weekly"]),
  retention: z.coerce.number().int().min(1).max(90),
});

export const restoreSnapshotSchema = z.object({
  content: z.string().min(1, "Backup content is required."),
});
