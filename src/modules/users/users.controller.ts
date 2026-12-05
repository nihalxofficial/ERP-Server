import { success } from "../../utils/apiResponse";
import asyncHandler from "../../utils/asyncHandler";
import * as usersService from "./users.service";

export const listUsers = asyncHandler(async (req, res) => {
  success(res, await usersService.listUsers(req.query as Record<string, unknown>));
});

export const updateUserRole = asyncHandler(async (req, res) => {
  const id = String(req.params.id || "").trim();
  const role = String(req.body?.role || "").trim();

  success(res, await usersService.updateUserRole(id, role));
});
