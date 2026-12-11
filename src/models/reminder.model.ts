export interface ReminderRecord {
  id: number;
  type: string;
  referenceId: string | null;
  dueAt: string;
  status: "pending" | "done" | "cancelled";
  note: string | null;
  createdAt: string;
  updatedAt: string;
}