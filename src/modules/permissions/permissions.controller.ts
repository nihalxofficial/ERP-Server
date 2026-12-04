import { success } from "../../utils/apiResponse";
import asyncHandler from "../../utils/asyncHandler";
import * as permissionsService from "./permissions.service";

export const getPermissions = asyncHandler(async (_req, res) => {
  success(res, await permissionsService.listRolePermissions());
});

export const updateRole = asyncHandler(async (req, res) => {
  const role = String(req.params.role || "").trim();
  const values =
    req.body && typeof req.body.values === "object" ? req.body.values : {};

  success(
    res,
    await permissionsService.updateRolePermissions(role, values),
  );
});