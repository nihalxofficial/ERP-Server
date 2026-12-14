import asyncHandler from "../../utils/asyncHandler";
import { success } from "../../utils/apiResponse";
import * as customersService from "./customers.service";
import type { CustomerListFilters } from "../../types";

export const getCustomers = asyncHandler(async (req, res) => {
  const filters = req.query as unknown as CustomerListFilters;
  const data = await customersService.getCustomersPageData(filters);
  success(res, data);
});

export const getCustomer = asyncHandler(async (req, res) => {
  const data = await customersService.getCustomerDetail(String(req.params.id));
  success(res, data);
});

export const getNotes = asyncHandler(async (req, res) => {
  success(res, await customersService.listCustomerNotes(String(req.params.id)));
});

export const createNote = asyncHandler(async (req, res) => {
  const actor = (req as import("../../middlewares/auth").AuthenticatedRequest)
    .user!;
  success(
    res,
    await customersService.createCustomerNote(String(req.params.id), {
      ...req.body,
      createdBy: actor.name,
      createdById: actor.id,
    }),
    201,
  );
});

export const deleteNote = asyncHandler(async (req, res) => {
  const noteId = Number(req.params.noteId);
  success(
    res,
    await customersService.deleteCustomerNote(String(req.params.id), noteId),
  );
});

export const assignCustomer = asyncHandler(async (req, res) => {
  const actor = (req as import("../../middlewares/auth").AuthenticatedRequest)
    .user!;
  success(
    res,
    await customersService.assignCustomer({
      ...req.body,
      actorName: actor.name,
    }),
    201,
  );
});

export const bulkAssignCustomers = asyncHandler(async (req, res) => {
  const actor = (req as import("../../middlewares/auth").AuthenticatedRequest)
    .user!;
  success(
    res,
    await customersService.bulkAssignCustomers({
      items: Array.isArray(req.body?.items) ? req.body.items : [],
      assigneeId: String(req.body?.assigneeId ?? ""),
      assigneeName: req.body?.assigneeName,
      note: req.body?.note,
      actorName: actor.name,
    }),
  );
});

export const getCustomerAssignments = asyncHandler(async (req, res) => {
  const actor = (req as import("../../middlewares/auth").AuthenticatedRequest)
    .user!;
  success(
    res,
    await customersService.listCustomerAssignments({
      userId: actor.id,
      all: actor.role === "admin",
    }),
  );
});

export const updateCustomerAssignment = asyncHandler(async (req, res) => {
  const id = Number(req.params.id);
  success(
    res,
    await customersService.updateCustomerAssignmentStatus({
      id,
      status: String(req.body?.status ?? ""),
    }),
  );
});

export const getCustomerAssignmentsPage = asyncHandler(async (req, res) => {
  const actor = (req as import("../../middlewares/auth").AuthenticatedRequest)
    .user!;
  const query = req.query;
  success(
    res,
    await customersService.getCustomerAssignmentsPage({
      userId: actor.id,
      role: actor.role,
      q: typeof query.q === "string" ? query.q : "",
      status: typeof query.status === "string" ? query.status : "any",
      sort: typeof query.sort === "string" ? query.sort : "created-desc",
      range: typeof query.range === "string" ? query.range : "all",
      page: Number(query.page) || 1,
      perPage: Number(query.perPage) || 20,
    }),
  );
});


