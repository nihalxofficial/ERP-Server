import { createAppError } from "../../middlewares/errorHandler";
import asyncHandler from "../../utils/asyncHandler";
import { success } from "../../utils/apiResponse";
import * as ordersService from "./orders.service";
import type { OrderListFilters } from "../../types";

function parseId(raw: string): number {
  const id = Number(raw);
  if (!Number.isInteger(id) || id <= 0) {
    throw createAppError("Invalid order id.", 400);
  }
  return id;
}

export const getOrders = asyncHandler(async (req, res) => {
  const q = req.query as Record<string, unknown>;
  const filters: OrderListFilters = {
    status: (q.status as OrderListFilters["status"]) ?? "any",
    search: String(q.q ?? ""),
    page: Number(q.page) || 1,
    range: (q.range as OrderListFilters["range"]) ?? "30days",
    sort: (q.sort as OrderListFilters["sort"]) ?? "date-desc",
  };
  const data = await ordersService.getOrdersPageData(filters);
  success(res, data);
});

export const bulkUpdate = asyncHandler(async (req, res) => {
  const data = await ordersService.bulkUpdateOrders(req.body);
  success(res, data);
});

export const getOrder = asyncHandler(async (req, res) => {
  const id = parseId(String(req.params.id));
  const data = await ordersService.getOrderDetail(id);
  success(res, data);
});

export const updateOrder = asyncHandler(async (req, res) => {
  const id = parseId(String(req.params.id));
  const actor = (req as import("../../middlewares/auth").AuthenticatedRequest)
    .user;
  const data = await ordersService.updateOrder(id, req.body, {
    id: actor?.id,
    name: actor?.name,
  });
  success(res, data);
});

export const getTimeline = asyncHandler(async (req, res) => {
  const id = parseId(String(req.params.id));
  success(res, await ordersService.getOrderTimeline(id));
});



export const createOrderNote = asyncHandler(async (req, res) => {
  const id = parseId(String(req.params.id));
  const actor = (req as import("../../middlewares/auth").AuthenticatedRequest)
    .user!;
  const data = await ordersService.createOrderNote(id, {
    ...req.body,
    actorId: actor.id,
    actorName: actor.name,
    actorRole: actor.role,
  });
  success(res, data, 201);
});

export const refundOrder = asyncHandler(async (req, res) => {
  const id = parseId(String(req.params.id));
  const data = await ordersService.refundOrder(id, req.body);
  success(res, data, 201);
});

export const getAssignments = asyncHandler(async (req, res) => {
  const id = parseId(String(req.params.id));
  success(res, await ordersService.listOrderAssignments(id));
});

export const bulkAssign = asyncHandler(async (req, res) => {
  const ids = Array.isArray(req.body?.ids)
    ? req.body.ids.map((id: unknown) => Number(id))
    : [];
  const actor = (req as import("../../middlewares/auth").AuthenticatedRequest)
    .user!;
  success(
    res,
    await ordersService.bulkAssignOrders(ids, {
      assigneeId: String(req.body?.assigneeId ?? ""),
      assigneeName: req.body?.assigneeName,
      note: req.body?.note,
      actorId: actor.id,
      actorName: actor.name,
      actorRole: actor.role,
    }),
  );
});

export const getAssignmentsPage = asyncHandler(async (req, res) => {
  const user = (req as import("../../middlewares/auth").AuthenticatedRequest)
    .user!;
  const query = req.query;
  success(
    res,
    await ordersService.getAssignmentsPage({
      userId: user.id,
      role: user.role,
      q: typeof query.q === "string" ? query.q : "",
      status: typeof query.status === "string" ? query.status : "any",
      sort: typeof query.sort === "string" ? query.sort : "created-desc",
      range:
        typeof query.range === "string"
          ? (query.range as "today" | "yesterday" | "7days" | "30days" | "6months" | "1year" | "all")
          : "all",
      page: Number(query.page) || 1,
      perPage: Number(query.perPage) || 10,
    }),
  );
});

export const getMyAssignments = asyncHandler(async (req, res) => {
  const user = (req as import("../../middlewares/auth").AuthenticatedRequest)
    .user!;
  success(res, await ordersService.listMyAssignments(user.id));
});

export const getAllAssignments = asyncHandler(async (_req, res) => {
  success(res, await ordersService.listAllAssignments());
});export const createAssignment = asyncHandler(async (req, res) => {
  const id = parseId(String(req.params.id));
  const actor = (req as import("../../middlewares/auth").AuthenticatedRequest)
    .user!;
  success(
    res,
    await ordersService.createOrderAssignment(id, {
      ...req.body,
      actorId: actor.id,
      actorName: actor.name,
      actorRole: actor.role,
    }),
    201,
  );
});

export const updateAssignment = asyncHandler(async (req, res) => {
  const id = parseId(String(req.params.id));
  const assignmentId = parseId(String(req.params.assignmentId));
  const actor = (req as import("../../middlewares/auth").AuthenticatedRequest)
    .user!;
  success(
    res,
    await ordersService.updateOrderAssignment(id, assignmentId, {
      ...req.body,
      actorId: actor.id,
      actorName: actor.name,
      actorRole: actor.role,
    }),
  );
});

export const deleteAssignment = asyncHandler(async (req, res) => {
  const id = parseId(String(req.params.id));
  const assignmentId = parseId(String(req.params.assignmentId));
  const actor = (req as import("../../middlewares/auth").AuthenticatedRequest)
    .user!;
  success(
    res,
    await ordersService.deleteOrderAssignment(id, assignmentId, {
      actorId: actor.id,
      actorName: actor.name,
      actorRole: actor.role,
    }),
  );
});

export const getActivity = asyncHandler(async (req, res) => {
  const id = parseId(String(req.params.id));
  success(res, await ordersService.listOrderActivity(id));
});
