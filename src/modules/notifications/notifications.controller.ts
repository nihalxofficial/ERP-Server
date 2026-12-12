import asyncHandler from "../../utils/asyncHandler";
import { success } from "../../utils/apiResponse";
import type { AuthenticatedRequest } from "../../middlewares/auth";
import { listAccessibleWooStores } from "../stores/stores.service";
import * as notificationsService from "./notifications.service";

async function accessibleStoreIds(req: unknown, userId: string, role: string) {
  if (role === "admin") return undefined;
  const stores = await listAccessibleWooStores(userId, role);
  return stores.map((store) => store.id);
}

export const getNotifications = asyncHandler(async (req, res) => {
  const user = (req as AuthenticatedRequest).user!;
  const page = Number(req.query.page) || 1;
  const storeIds = await accessibleStoreIds(req, user.id, user.role);
  success(
    res,
    await notificationsService.listNotifications(user.id, page, 10, storeIds),
  );
});

export const getCount = asyncHandler(async (req, res) => {
  const user = (req as AuthenticatedRequest).user!;
  const storeIds = await accessibleStoreIds(req, user.id, user.role);
  success(res, {
    unread: await notificationsService.unreadNotificationCount(
      user.id,
      storeIds,
    ),
  });
});

export const markRead = asyncHandler(async (req, res) => {
  const user = (req as AuthenticatedRequest).user!;
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    success(res, { ok: false });
    return;
  }
  success(res, await notificationsService.markNotificationRead(user.id, id));
});

export const markAllRead = asyncHandler(async (req, res) => {
  const user = (req as AuthenticatedRequest).user!;
  const storeIds = await accessibleStoreIds(req, user.id, user.role);
  success(
    res,
    await notificationsService.markAllNotificationsRead(user.id, storeIds),
  );
});