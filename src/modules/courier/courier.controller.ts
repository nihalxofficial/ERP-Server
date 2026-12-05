import asyncHandler from "../../utils/asyncHandler";
import { success } from "../../utils/apiResponse";
import * as courierService from "./courier.service";
import type {
  CourierStateFilter,
  SteadfastCreateOrderInput,
} from "../../types";

export const getBookings = asyncHandler(async (req, res) => {
  const filter = (req.query.filter as CourierStateFilter) ?? "all";
  const page = Number(req.query.page) || 1;
  const data = await courierService.getCourierBookingsData(filter, page);
  success(res, data);
});

export const getUnbooked = asyncHandler(async (_req, res) => {
  const data = await courierService.getUnbookedWooOrders();
  success(res, data);
});

export const track = asyncHandler(async (req, res) => {
  const mode = (req.query.mode as "cid" | "invoice" | "tracking") ?? "cid";
  const q = String(req.query.q ?? "");
  const data = await courierService.trackParcel(mode, q);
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

export const createPickup = asyncHandler(async (req, res) => {
  const data = await courierService.createSteadfastPickupRequest(req.body);
  success(res, data, 201);
});

export const bookParcel = asyncHandler(async (req, res) => {
  const body = req.body as
    | { items: SteadfastCreateOrderInput[] }
    | SteadfastCreateOrderInput;

  if ("items" in body && Array.isArray(body.items)) {
    const data = await courierService.createSteadfastBulkOrders(body.items);
    success(res, data, 201);
    return;
  }

  const data = await courierService.createSteadfastOrder(
    body as SteadfastCreateOrderInput,
  );
  success(res, data, 201);
});

export const getCancelRequests = asyncHandler(async (req, res) => {
  success(
    res,
    await courierService.listCancelRequests(req.query as Record<string, unknown>),
  );
});

export const createCancelRequest = asyncHandler(async (req, res) => {
  success(res, await courierService.createCancelRequest(req.body), 201);
});

export const updateCancelRequest = asyncHandler(async (req, res) => {
  const id = Number(req.params.id);
  success(res, await courierService.updateCancelRequest(id, req.body));
});

export const getChanges = asyncHandler(async (req, res) => {
  success(
    res,
    await courierService.listCourierChanges(req.query as Record<string, unknown>),
  );
});

export const createChange = asyncHandler(async (req, res) => {
  success(res, await courierService.recordCourierChange(req.body), 201);
});

export const getReceived = asyncHandler(async (req, res) => {
  success(
    res,
    await courierService.listReceivedLogs(req.query as Record<string, unknown>),
  );
});

export const createReceived = asyncHandler(async (req, res) => {
  success(res, await courierService.createReceivedLog(req.body), 201);
});

export const getHistory = asyncHandler(async (req, res) => {
  success(
    res,
    await courierService.listParcelHistory(req.query as Record<string, unknown>),
  );
});
