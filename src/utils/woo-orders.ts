import { wooWrite } from "./woocommerce";
import type {
  OrderCreateInput,
  OrderNoteInput,
  OrderUpdateInput,
  WooOrder,
  WooOrderNote,
} from "../types";

function billingPayload(
  input: OrderCreateInput | OrderUpdateInput,
): Record<string, string> {
  const billing: Record<string, string> = {};
  const set = (key: string, value: string | undefined) => {
    if (value !== undefined) billing[key] = value;
  };

  set("first_name", input.firstName);
  set("last_name", input.lastName);
  set("email", input.email);
  set("phone", input.phone);
  set("address_1", input.address);
  set("city", input.city);
  set("state", input.state);
  set("postcode", input.postcode);
  set("country", input.country);

  return billing;
}

export async function createOrder(input: OrderCreateInput): Promise<WooOrder> {
  const billing = billingPayload(input);
  const paymentMethod = input.paymentMethod ?? "cod";

  return wooWrite<WooOrder>("/orders", "POST", {
    status: input.status ?? "pending",
    payment_method: paymentMethod,
    payment_method_title:
      paymentMethod === "cod" ? "Cash on delivery" : "Online payment",
    set_paid: false,
    billing,
    shipping: billing,
    line_items: [{ product_id: input.productId, quantity: input.quantity }],
    customer_note: input.customerNote ?? "",
  });
}

export async function updateOrder(
  id: number,
  input: OrderUpdateInput,
): Promise<WooOrder> {
  const payload: Record<string, unknown> = {};
  if (input.status) payload.status = input.status;

  const billing = billingPayload(input);
  if (Object.keys(billing).length > 0) payload.billing = billing;
  if (input.customerNote !== undefined) payload.customer_note = input.customerNote;

  return wooWrite<WooOrder>(`/orders/${id}`, "PUT", payload);
}

export async function updateOrderMeta(
  id: number,
  meta: Array<{ key: string; value: string }>,
): Promise<WooOrder> {
  return wooWrite<WooOrder>(`/orders/${id}`, "PUT", { meta_data: meta });
}

export async function deleteOrder(id: number): Promise<WooOrder> {
  return wooWrite<WooOrder>(`/orders/${id}?force=true`, "DELETE");
}

export async function createOrderNote(
  id: number,
  input: OrderNoteInput,
): Promise<WooOrderNote> {
  return wooWrite<WooOrderNote>(`/orders/${id}/notes`, "POST", {
    note: input.note,
    customer_note: input.customerNote ?? false,
  });
}