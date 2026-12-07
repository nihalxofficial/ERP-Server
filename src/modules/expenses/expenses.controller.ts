import { createAppError } from "../../middlewares/errorHandler";
import { success } from "../../utils/apiResponse";
import asyncHandler from "../../utils/asyncHandler";
import * as expensesService from "./expenses.service";

export const getExpenses = asyncHandler(async (_req, res) => {
  const data = await expensesService.listExpenses();
  success(res, data);
});

export const createExpense = asyncHandler(async (req, res) => {
  const actor = (req as import("../../middlewares/auth").AuthenticatedRequest)
    .user!;
  const data = await expensesService.createExpense({
    ...req.body,
    createdBy: actor.name,
  });
  success(res, data, 201);
});

export const deleteExpense = asyncHandler(async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    throw createAppError("Invalid expense id.", 400);
  }
  const data = await expensesService.deleteExpense(id);
  success(res, data);
});
