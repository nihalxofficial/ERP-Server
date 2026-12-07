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
