import asyncHandler from "../../utils/asyncHandler";
import { timingSafeEqual } from "node:crypto";
import { createAppError } from "../../middlewares/errorHandler";
import { success } from "../../utils/apiResponse";
import { isWeakSecret } from "../../utils/secrets";
import * as courierService from "./courier.service";
import * as ordersService from "../orders/orders.service";
import type {
  CourierSourceFilter,
  CourierStateFilter,
  DashboardRangeKey,
  SteadfastCreateOrderInput,
} from "../../types";

export const getBookings = asyncHandler(async (req, res) => {
  const filter = (req.query.filter as CourierStateFilter) ?? "all";
  const range = (req.query.range as DashboardRangeKey) ?? "all";
  const search = String(req.query.q ?? "");
  const sort = String(req.query.sort ?? "newest");
  const source = (req.query.source as CourierSourceFilter) ?? "all";
  const page = Number(req.query.page) || 1;
  const data = await courierService.getCourierBookingsData(
    filter,
    page,
    range,
    search,
    sort,
    source,
  );
  success(res, data);
});

export const getLabels = asyncHandler(async (req, res) => {
  const filter = (req.query.filter as CourierStateFilter) ?? "all";
  const range = (req.query.range as DashboardRangeKey) ?? "all";
  const search = String(req.query.q ?? "");
  const sort = String(req.query.sort ?? "newest");
  const source = (req.query.source as CourierSourceFilter) ?? "all";
  const data = await courierService.getCourierLabelsData(
    filter,
    range,
    search,
    sort,
    source,
  );
  success(res, data);
});

export const getUnbooked = asyncHandler(async (_req, res) => {
  const data = await courierService.getUnbookedWooOrders();
  success(res, data);
});

export const track = asyncHandler(async (req, res) => {
  const user = (req as import("../../middlewares/auth").AuthenticatedRequest)
    .user;
  const mode = (req.query.mode as "cid" | "invoice" | "tracking") ?? "invoice";
  const q = String(req.query.q ?? "");
  const data = await courierService.trackParcel(mode, q, {
    isAdmin: user?.role === "admin",
  });
  success(res, data);
});

export const getReturns = asyncHandler(async (req, res) => {
  const page = Number(req.query.page) || 1;
  const data = await courierService.listReturnRequests(page);
  success(res, data);
});

export const createReturn = asyncHandler(async (req, res) => {
  const data = await courierService.createSteadfastReturnRequest(req.body);
  success(res, data, 201);
});

export const getReturnRequestDetail = asyncHandler(async (req, res) => {
  const data = await courierService.getReturnRequestDetail(
    String(req.params.id),
  );
  success(res, data);
});

export const getPoliceStations = asyncHandler(async (_req, res) => {
  const data = await courierService.listPoliceStations();
  success(res, data);
});

export const createPickup = asyncHandler(async (req, res) => {
  const data = await courierService.createSteadfastPickupRequest(req.body);
  success(res, data, 201);
});

export const linkBooking = asyncHandler(async (req, res) => {
  const user = (req as import("../../middlewares/auth").AuthenticatedRequest)
    .user;
  const bookingId = Number(req.params.id);
  const consignmentId = String(req.body?.consignmentId ?? "").trim();
  const data = await courierService.linkCourierBookingByConsignment(
    bookingId,
    consignmentId,
    user?.name,
  );
  success(res, data);
});

export const bookParcel = asyncHandler(async (req, res) => {
  const user = (req as import("../../middlewares/auth").AuthenticatedRequest)
    .user;
  const actor = user
    ? { id: user.id, role: user.role, name: user.name }
    : undefined;
  const body = req.body as
    | { items: SteadfastCreateOrderInput[] }
    | SteadfastCreateOrderInput;

  if ("items" in body && Array.isArray(body.items)) {
    const data = await courierService.createSteadfastBulkOrders(
      body.items,
      actor,
    );
    success(res, data, 201);
    return;
  }

  const data = await courierService.createSteadfastOrder(
    body as SteadfastCreateOrderInput,
    { actor },
  );
  success(res, data, 201);
});

export const bookOrders = asyncHandler(async (req, res) => {
  const user = (req as import("../../middlewares/auth").AuthenticatedRequest)
    .user;
  const actor = user
    ? { id: user.id, role: user.role, name: user.name }
    : undefined;
  const orderIds = Array.isArray(req.body?.orderIds)
    ? req.body.orderIds.map((id: unknown) => Number(id))
    : [];
  success(res, await courierService.bookOrdersByIds(orderIds, actor), 201);
});

export const resendParcel = asyncHandler(async (req, res) => {
  const user = (req as import("../../middlewares/auth").AuthenticatedRequest)
    .user;
  const actor = user
    ? { id: user.id, role: user.role, name: user.name }
    : undefined;
  const data = await courierService.resendSteadfastOrder(
    req.body as SteadfastCreateOrderInput,
    actor,
  );
  success(res, data, 201);
});

export const createReceived = asyncHandler(async (req, res) => {  success(res, await courierService.createReceivedLog(req.body), 201);
});


export const reconcileCron = asyncHandler(async (req, res) => {
  const expected = (process.env.CRON_SECRET ?? "").trim();
  const provided = String(
    req.headers["x-backup-key"] ??
      req.headers.authorization?.replace(/^Bearer\s+/i, "") ??
      "",
  ).trim();
  const a = Buffer.from(provided);
  const b = Buffer.from(expected);
  if (!expected || isWeakSecret(expected)) {
    throw createAppError("CRON_SECRET is missing or weak.", 503);
  }
  if (a.length !== b.length || !timingSafeEqual(a, b)) {
    throw createAppError("Invalid reconcile secret.", 401);
  }
  const [steadfast, orders] = await Promise.all([
    courierService.reconcileCourierStatuses(30),
    ordersService.reconcileWooOrders(),
  ]);
  success(res, { steadfast, orders });
});
