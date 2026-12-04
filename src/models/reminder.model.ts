export interface ReminderRecord {
  id: number;
  type: string;
  referenceId: string | null;
  dueAt: string;
  status: "pending" | "done" | "dismissed";
  note: string | null;
  createdAt: string;
  updatedAt: string;
}