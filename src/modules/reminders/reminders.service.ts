import type { ReminderRecord } from "../../models";
import { prisma } from "../../prisma";
import { createAppError } from "../../middlewares/errorHandler";
import { getCurrentStoreId } from "../stores/stores.service";

const FINAL_STATUSES = ["done", "cancelled", "dismissed"];

type ReminderRow = {
  id: number;
  type: string;
  referenceId: string | null;
  dueAt: Date;
  status: string;
  note: string | null;
  createdAt: Date;
  updatedAt: Date;
};

function toRecord(row: ReminderRow): ReminderRecord {
  return {
    id: row.id,
    type: row.type,
    referenceId: row.referenceId,
    dueAt: row.dueAt.toISOString(),
    status:
      row.status === "dismissed"
        ? "cancelled"
        : (row.status as ReminderRecord["status"]),
    note: row.note,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export async function listReminders(): Promise<{
  items: ReminderRecord[];
  dbConnected: boolean;
}> {
  const storeId = await getCurrentStoreId();
  const rows = await prisma.reminder.findMany({
    where: { ...(storeId ? { storeId } : {}) },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
  });

  return { items: rows.map(toRecord), dbConnected: true };
}

function parseDueAt(raw: string): Date {
  const trimmed = raw.trim();
  const hasOffset = /(?:Z|[+-]\d{2}:?\d{2})$/i.test(trimmed);
  const normalized = hasOffset ? trimmed : `${trimmed}+06:00`;
  const parsed = new Date(normalized);
  return Number.isNaN(parsed.getTime()) ? new Date() : parsed;
}

export async function createReminder(input: {
  type: string;
  referenceId?: string;
  dueAt: string;
  note?: string;
}): Promise<{ item: ReminderRecord; dbConnected: boolean }> {
  const storeId = await getCurrentStoreId();
  const safeDueAt = parseDueAt(input.dueAt);

  const row = await prisma.reminder.create({
    data: {
      storeId,
      type: input.type,
      referenceId: input.referenceId || null,
      dueAt: safeDueAt,
      note: input.note || null,
    },
  });

  return { item: toRecord(row), dbConnected: true };
}

export async function updateReminderStatus(
  id: number,
  status: ReminderRecord["status"],
): Promise<{ id: number; status: ReminderRecord["status"]; dbConnected: boolean }> {
  const storeId = await getCurrentStoreId();
  if (!storeId) {
    throw createAppError("Select a store before updating a reminder.", 403);
  }
  const existing = await prisma.reminder.findFirst({
    where: { id, storeId },
    select: { status: true },
  });
  if (!existing) {
    throw createAppError("Reminder not found.", 404);
  }
  if (FINAL_STATUSES.includes(existing.status)) {
    throw createAppError(
      "This reminder is already final (done or cancelled) and cannot be changed.",
      409,
    );
  }

  await prisma.reminder.update({
    where: { id },
    data: { status },
  });

  return { id, status, dbConnected: true };
}

export async function deleteReminder(
  id: number,
): Promise<{ deleted: boolean; id: number; dbConnected: boolean }> {
  const storeId = await getCurrentStoreId();
  if (!storeId) {
    throw createAppError("Select a store before deleting a reminder.", 403);
  }
  const exists = await prisma.reminder.findFirst({
    where: { id, storeId },
    select: { id: true },
  });

  if (!exists) {
    return { deleted: false, id, dbConnected: true };
  }

  await prisma.reminder.delete({ where: { id } });
  return { deleted: true, id, dbConnected: true };
}