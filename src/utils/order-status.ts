import type { WooOrderStatus } from "../types";

export type EditableOrderStatus = Exclude<WooOrderStatus, "trash">;

export interface OrderStatusOption {
  value: EditableOrderStatus;
  label: string;
}

// Single source of truth for order statuses used by filters, edit, bulk
// actions, sidebar links, and API validation.
export const ORDER_STATUS_OPTIONS: OrderStatusOption[] = [
  { value: "pending", label: "Pending" },
  { value: "processing", label: "Processing" },
  { value: "on-hold", label: "On hold" },
  { value: "completed", label: "Completed" },
  { value: "cancelled", label: "Cancelled" },
  { value: "refunded", label: "Refunded" },
  { value: "failed", label: "Failed" },
];

export const ORDER_FILTER_OPTIONS: Array<{
  value: string;
  label: string;
}> = [
  { value: "any", label: "All statuses" },
  ...ORDER_STATUS_OPTIONS.map((option) => ({
    value: option.value,
    label: option.label,
  })),
];

export function isEditableOrderStatus(
  value: string,
): value is EditableOrderStatus {
  return ORDER_STATUS_OPTIONS.some((option) => option.value === value);
}
