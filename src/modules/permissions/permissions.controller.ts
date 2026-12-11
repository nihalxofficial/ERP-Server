import { success } from "../../utils/apiResponse";
import asyncHandler from "../../utils/asyncHandler";
import type { AuthenticatedRequest } from "../../middlewares/auth";
import * as permissionsService from "./permissions.service";

export const listUsers = asyncHandler(async (_req, res) => {
  success(res, await permissionsService.listUsersPermissions());
});

export const updateUser = asyncHandler(async (req, res) => {
  const userId = String(req.params.userId || "").trim();
  const values =
    req.body && typeof req.body.values === "object" ? req.body.values : {};
  const storeIds = Array.isArray(req.body?.storeIds)
    ? req.body.storeIds.map((id: unknown) => Number(id))
    : undefined;
  const actor = (req as AuthenticatedRequest).user;

  success(
    res,
    await permissionsService.updateUserPermissions(userId, values, storeIds, {
      id: actor?.id,
      name: actor?.name,
    }),
  );
});
