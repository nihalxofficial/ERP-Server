import type { ReminderRecord } from "../../models";

export async function listReminders(): Promise<{
  items: ReminderRecord[];
  dbConnected: boolean;
}> {
  // TODO (PostgreSQL): Query `SELECT * FROM courier_reminders ORDER BY remind_at ASC`
  return { items: [], dbConnected: false };
}

export async function createReminder(input: {
  consignmentId?: string;
  orderId?: number;
  customerName: string;
  phone?: string;
  message: string;
  remindAt: string;
}): Promise<{ item: ReminderRecord; dbConnected: boolean }> {
  // TODO (PostgreSQL): Insert into `courier_reminders` table and return created row
  const item: ReminderRecord = {
    id: 0,
    consignment_id: input.consignmentId ?? null,
    order_id: input.orderId ?? null,
    customer_name: input.customerName,
    phone: input.phone ?? null,
    message: input.message,
    remind_at: input.remindAt,
    status: "pending",
    created_at: new Date().toISOString(),
  };
  return { item, dbConnected: false };
}

export async function updateReminderStatus(
  id: number,
  status: ReminderRecord["status"],
): Promise<{ id: number; status: ReminderRecord["status"]; dbConnected: boolean }> {
  // TODO (PostgreSQL): Execute `UPDATE courier_reminders SET status = $1 WHERE id = $2`
  return { id, status, dbConnected: false };
}

export async function deleteReminder(
  id: number,
): Promise<{ deleted: boolean; id: number; dbConnected: boolean }> {
  // TODO (PostgreSQL): Execute `DELETE FROM courier_reminders WHERE id = $1`
  return { deleted: false, id, dbConnected: false };
}
