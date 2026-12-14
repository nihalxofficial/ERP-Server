import type { NextFunction, Request, Response } from "express";
import type { AuthenticatedRequest } from "./auth";
import { prisma } from "../prisma";
import { getContextStoreId } from "../utils/requestContext";

const WRITE_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

const ENTITY_MAP: Record<string, string> = {
  orders: "order",
  products: "product",
  inventory: "product",
  customers: "customer",
  courier: "courier",
  reminders: "courier",
  accounts: "account",
  expenses: "expense",
  reports: "report",
  users: "employee",
  settings: "setting",
  permissions: "setting",
  stores: "setting",
  backups: "setting",
};

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function describeMutation(
  method: string,
  path: string,
  body: Record<string, unknown>,
) {
  const invoice = text(body.invoice);
  const consignmentId = text(body.consignmentId);
  const note = text(body.note);

  if (path.startsWith("/backups")) {
    if (method === "POST" && path === "/backups") {
      return { action: "Database backup created", detail: "Manual snapshot" };
    }
    if (method === "PATCH" && path === "/backups/schedule") {
      return {
        action: "Backup schedule updated",
        detail: `${text(body.frequency) || "off"} · keep ${body.retention ?? 14}`,
      };
    }
    if (method === "POST" && path.includes("/restore")) {
      return { action: "Database restored", detail: "Snapshot restore" };
    }
    if (method === "DELETE") {
      return { action: "Backup deleted", detail: path };
    }
  }
  if (path.startsWith("/stores")) {
    if (path.endsWith("/woocommerce/test")) {
      return { action: "WooCommerce connection tested", detail: "Ping check" };
    }
    if (path.endsWith("/woocommerce/disconnect")) {
      return { action: "WooCommerce disconnected", detail: "Integration disabled" };
    }
    if (path.endsWith("/steadfast/test")) {
      return { action: "SteadFast connection tested", detail: "Ping check" };
    }
    if (path.endsWith("/steadfast/disconnect")) {
      return { action: "SteadFast disconnected", detail: "Integration disabled" };
    }
    if (method === "PATCH") {
      const target = body.woocommerce
        ? "WooCommerce credentials updated"
        : body.steadfast
          ? "SteadFast credentials updated"
          : "Store settings updated";
      return { action: target, detail: text(body.domain) || "Platform configuration" };
    }
  }
  if (method === "POST" && path === "/courier/book") {
    return {
      action: invoice.includes("-R-") ? "Parcel resent" : "Parcel booked",
      detail: `Invoice ${invoice || "—"} · ${text(body.recipientName) || "Recipient"} · COD ${body.codAmount ?? 0}`,
    };
  }
  if (method === "POST" && path === "/courier/resend") {
    return {
      action: body.force
        ? "Parcel resent after confirmation"
        : "Parcel resent",
      detail: `Invoice ${invoice || "—"} · ${text(body.recipientName) || "Recipient"} · COD ${body.codAmount ?? 0}`,
    };
  }
  if (method === "POST" && path === "/courier/returns") {
    return {
      action: "Return request created",
      detail: `${consignmentId ? `Consignment ${consignmentId}` : `Invoice ${invoice || "—"}`} · ${text(body.reason) || "No reason"}`,
    };
  }
  if (method === "POST" && path === "/courier/pickups") {
    return {
      action: "Pickup requested",
      detail: text(body.address) || "Pickup address",
    };
  }
  if (method === "POST" && path === "/courier/received") {
    return {
      action: "Parcel received (barcode scan)",
      detail: `${consignmentId || invoice || "Parcel"} · receiver ${text(body.receiverName) || "—"} · return charge ${body.returnCharge ?? 0}`,
    };
  }
  if (method === "POST" && path === "/products/restock") {
    const items = Array.isArray(body.items) ? body.items.length : 0;
    return {
      action: "Stock restored",
      detail: `${items} line item(s) restored to WooCommerce`,
    };
  }
  if (method === "POST" && path === "/products/bulk-stock") {
    return {
      action: "Bulk stock updated",
      detail: `${Array.isArray(body.ids) ? body.ids.length : 0} product(s) · ${text(body.action) || "adjust"} ${body.quantity ?? 0}`,
    };
  }
  if (method === "POST" && path === "/products/bulk-status") {
    return {
      action: "Bulk product status updated",
      detail: `${Array.isArray(body.ids) ? body.ids.length : 0} product(s) → ${text(body.status) || "—"}`,
    };
  }
  if (method === "POST" && path === "/products") {
    return {
      action: "Product created",
      detail: `${text(body.name) || "Product"} · SKU ${text(body.sku) || "—"}`,
    };
  }
  if (method === "PATCH" && /^\/products\/\d+\/stock$/.test(path)) {
    return {
      action: "Product stock adjusted",
      detail: `${text(body.direction) || "adjust"} ${body.quantity ?? 0}`,
    };
  }
  if (
    method === "PATCH" &&
    /^\/products\/\d+\/variations\/\d+\/stock$/.test(path)
  ) {
    return {
      action: "Variation stock adjusted",
      detail: `${text(body.direction) || "adjust"} ${body.quantity ?? 0}`,
    };
  }
  if (
    method === "POST" &&
    /^\/products\/\d+\/variations$/.test(path)
  ) {
    return { action: "Product variation created", detail: "" };
  }
  if (
    method === "PATCH" &&
    /^\/products\/\d+\/variations\/\d+$/.test(path)
  ) {
    return { action: "Product variation updated", detail: "" };
  }
  if (
    method === "DELETE" &&
    /^\/products\/\d+\/variations\/\d+$/.test(path)
  ) {
    return { action: "Product variation deleted", detail: "" };
  }
  if (method === "PATCH" && /^\/products\/\d+$/.test(path)) {
    const changes: string[] = [];
    if (body.stockQuantity !== undefined)
      changes.push(`stock ${body.stockQuantity}`);
    if (body.regularPrice !== undefined)
      changes.push(`price ${text(body.regularPrice)}`);
    if (body.status !== undefined) changes.push(`status ${text(body.status)}`);
    return {
      action: "Product updated",
      detail: changes.join(" · ") || "Product details updated",
    };
  }
  if (method === "DELETE" && /^\/products\/\d+$/.test(path)) {
    return { action: "Product deleted", detail: "" };
  }
  if (method === "POST" && /^\/orders\/\d+\/assignments$/.test(path)) {
    return {
      action: "Order assigned",
      detail: `to ${text(body.assigneeName) || text(body.assigneeId) || "employee"}`,
    };
  }
  if (
    method === "PATCH" &&
    /^\/orders\/\d+\/assignments\/\d+$/.test(path)
  ) {
    return {
      action: "Order assignment updated",
      detail: `status ${text(body.status)}`,
    };
  }
  if (
    method === "DELETE" &&
    /^\/orders\/\d+\/assignments\/\d+$/.test(path)
  ) {
    return { action: "Order assignment removed", detail: "" };
  }
  if (method === "POST" && /^\/orders\/\d+\/notes$/.test(path)) {
    return { action: "Order note added", detail: note || "Note added" };
  }
  if (method === "POST" && path === "/orders/bulk") {
    return {
      action: "Bulk order status updated",
      detail: `${Array.isArray(body.ids) ? body.ids.length : 0} order(s) → ${text(body.status)}`,
    };
  }
  if (method === "POST" && path === "/orders") {
    return {
      action: "Order created",
      detail: `${text(body.firstName)} ${text(body.lastName)} · ${text(body.status) || "pending"}`,
    };
  }
  if (method === "PATCH" && /^\/orders\/\d+$/.test(path)) {
    return {
      action: "Order updated",
      detail: body.status ? `status ${text(body.status)}` : "Order details updated",
    };
  }
  if (method === "POST" && /^\/customers\/[^/]+\/notes$/.test(path)) {
    return { action: "Customer note added", detail: note || "Note added" };
  }
  if (method === "DELETE" && /^\/customers\/[^/]+\/notes\/\d+$/.test(path)) {
    return { action: "Customer note deleted", detail: "" };
  }
  if (method === "POST" && path === "/expenses") {
    return {
      action: "Expense created",
      detail: `${text(body.category) || "Expense"} · ${body.amount ?? 0}`,
    };
  }
  if (method === "DELETE" && /^\/expenses\/\d+$/.test(path)) {
    return { action: "Expense deleted", detail: "" };
  }
  if (method === "POST" && path === "/users/tasks") {
    return {
      action: "Task assigned",
      detail: `${text(body.title) || "Task"} → ${text(body.userId)}`,
    };
  }
  if (method === "PATCH" && /^\/users\/tasks\/\d+\/status$/.test(path)) {
    return {
      action: "Task status updated",
      detail: `→ ${text(body.status)}`,
    };
  }
  if (method === "POST" && path === "/users/attendance/check-in") {
    return { action: "Attendance check-in", detail: "" };
  }
  if (method === "POST" && path === "/users/attendance/check-out") {
    return { action: "Attendance check-out", detail: "" };
  }
  if (method === "PATCH" && /^\/users\/[^/]+\/role$/.test(path)) {
    return {
      action: "Employee role changed",
      detail: `→ ${text(body.role)}`,
    };
  }
  if (method === "PATCH" && /^\/users\/[^/]+$/.test(path)) {
    return { action: "Employee profile updated", detail: "" };
  }
  if (path === "/permissions") {
    return { action: "Permissions updated", detail: "" };
  }
  if (path === "/uploads") {
    return { action: "Image uploaded", detail: "" };
  }

  return {
    action: `${method} ${path}`,
    detail: "",
  };
}

export function logActivity(
  req: Request,
  res: Response,
  next: NextFunction,
) {
  if (!WRITE_METHODS.has(req.method)) {
    next();
    return;
  }

  const originalJson = res.json.bind(res);
  let logged = false;

  res.json = ((body: unknown) => {
    if (logged || res.statusCode >= 400) {
      return originalJson(body);
    }
    logged = true;

    const user = (req as AuthenticatedRequest).user;
    if (!user) {
      return originalJson(body);
    }

    const cleanPath = req.originalUrl.split("?")[0];
    const path = cleanPath.replace(/^\/api/, "");
    const segments = cleanPath.split("/").filter(Boolean);
    const root = segments[1] ?? "";
    const entity = ENTITY_MAP[root] ?? root;
    const bodyData =
      req.body && typeof req.body === "object"
        ? (req.body as Record<string, unknown>)
        : {};
    const described = describeMutation(req.method, path, bodyData);
    const failed = res.statusCode >= 400;
    const errorBody =
      body && typeof body === "object"
        ? (body as Record<string, unknown>)
        : {};
    const errorMessage =
      text(errorBody.message) || text(errorBody.error) || `HTTP ${res.statusCode}`;
    const action = failed ? `${described.action} failed` : described.action;
    const detail = failed
      ? [described.detail, errorMessage].filter(Boolean).join(" - ")
      : described.detail;
    const entityId =
      text(bodyData.orderId) ||
      text(bodyData.userId) ||
      segments[2] ||
      null;

    void prisma.activityLog
      .create({
        data: {
          storeId: getContextStoreId() ?? null,
          actor: user.name,
          actorId: user.id,
          actorRole: user.role,
          action,
          entity,
          entityId: entityId && entityId !== "undefined" ? entityId : null,
          meta: { detail, method: req.method, path },
        },
      })
      .catch(() => undefined)
      .finally(() => originalJson(body));

    return res;
  }) as Response["json"];

  next();
}