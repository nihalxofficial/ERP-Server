export interface ExpenseRecord {
  id: number;
  date: string;
  category: string;
  amount: number;
  paymentMethod: string | null;
  referenceId: string | null;
  note: string | null;
  createdBy: string | null;
  createdAt: string;
}