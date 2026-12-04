import type { ReminderRecord } from "../../models";
import { prisma } from "../../prisma";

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
    status: row.status as ReminderRecord["status"],
    note: row.note,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export async function listReminders(): Promise<{
  items: ReminderRecord[];
  dbConnected: boolean;
}> {
  const rows = await prisma.reminder.findMany({
    orderBy: [{ dueAt: "asc" }, { id: "asc" }],
  });

  return { items: rows.map(toRecord), dbConnected: true };
}

export async function createReminder(input: {
  type: string;
  referenceId?: string;
  dueAt: string;
  note?: string;
}): Promise<{ item: ReminderRecord; dbConnected: boolean }> {
  const dueAt = new Date(input.dueAt);
  const safeDueAt = Number.isNaN(dueAt.getTime()) ? new Date() : dueAt;

  const row = await prisma.reminder.create({
    data: {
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
  await prisma.reminder.update({
    where: { id },
    data: { status },
  });

  return { id, status, dbConnected: true };
}

export async function deleteReminder(
  id: number,
): Promise<{ deleted: boolean; id: number; dbConnected: boolean }> {
  const exists = await prisma.reminder.findUnique({
    where: { id },
    select: { id: true },
  });

  if (!exists) {
    return { deleted: false, id, dbConnected: true };
  }

  await prisma.reminder.delete({ where: { id } });
  return { deleted: true, id, dbConnected: true };
}