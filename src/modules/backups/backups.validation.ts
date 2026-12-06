import { z } from "zod";

export const updateBackupScheduleSchema = z.object({
  frequency: z.enum(["off", "daily", "weekly"]),
  retention: z.coerce.number().int().min(1).max(90),
});

export const restoreSnapshotSchema = z.object({
  version: z.literal(1),
  exportedAt: z.string().optional(),
  tables: z.record(z.string(), z.array(z.record(z.string(), z.unknown()))),
});
