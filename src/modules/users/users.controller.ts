import { success } from "../../utils/apiResponse";
import asyncHandler from "../../utils/asyncHandler";
import * as usersService from "./users.service";

export const listUsers = asyncHandler(async (req, res) => {
  success(res, await usersService.listUsers(req.query as Record<string, unknown>));
});

export const updateUserRole = asyncHandler(async (req, res) => {
  const id = String(req.params.id || "").trim();
  const role = String(req.body?.role || "").trim();
  const actor = (req as import("../../middlewares/auth").AuthenticatedRequest)
    .user!;

  success(res, await usersService.updateUserRole(id, role, actor.id));
});

export const updateOwnProfile = asyncHandler(async (req, res) => {
  const actor = (req as import("../../middlewares/auth").AuthenticatedRequest)
    .user!;
  success(res, await usersService.updateOwnProfile(actor.id, req.body));
});

export const deleteUser = asyncHandler(async (req, res) => {
  const actor = (req as import("../../middlewares/auth").AuthenticatedRequest)
    .user!;
  success(
    res,
    await usersService.deleteUserAccount(String(req.params.id), {
      id: actor.id,
      role: actor.role,
    }),
  );
});

export const updateUserDetails = asyncHandler(async (req, res) => {
  const actor = (req as import("../../middlewares/auth").AuthenticatedRequest)
    .user!;
  success(
    res,
    await usersService.updateUserDetails(String(req.params.id), req.body, actor),
  );
});

export const getAttendance = asyncHandler(async (req, res) => {
  const user = (req as import("../../middlewares/auth").AuthenticatedRequest)
    .user!;
  const query = req.query as Record<string, unknown>;
  success(
    res,
    await usersService.listAttendance({
      ...query,
      ...(user.role === "admin" ? {} : { userId: user.id }),
    }),
  );
});

export const exportAttendance = asyncHandler(async (req, res) => {
  const user = (req as import("../../middlewares/auth").AuthenticatedRequest)
    .user!;
  const query = req.query as Record<string, unknown>;
  const from = typeof query.from === "string" ? query.from : undefined;
  const to = typeof query.to === "string" ? query.to : undefined;
  success(
    res,
    await usersService.exportAttendanceCsv({
      from,
      to,
      ...(user.role === "admin" ? {} : { userId: user.id }),
    }),
  );
});

export const createCheckIn = asyncHandler(async (req, res) => {
  const actor = (req as import("../../middlewares/auth").AuthenticatedRequest)
    .user!;
  const targetId =
    actor?.role === "admin" ? String(req.body.userId || actor.id) : actor.id;
  success(res, await usersService.checkIn(targetId, req.body.note), 201);
});

export const createCheckOut = asyncHandler(async (req, res) => {
  const actor = (req as import("../../middlewares/auth").AuthenticatedRequest)
    .user!;
  const targetId =
    actor?.role === "admin" ? String(req.body.userId || actor.id) : actor.id;
  success(res, await usersService.checkOut(targetId));
});

export const getTasks = asyncHandler(async (req, res) => {
  success(res, await usersService.listTasks(req.query as Record<string, unknown>));
});

export const createTask = asyncHandler(async (req, res) => {
  const actor = (req as import("../../middlewares/auth").AuthenticatedRequest)
    .user!;
  success(
    res,
    await usersService.createTask({
      ...req.body,
      createdBy: actor.name,
      createdById: actor.id,
      createdByRole: actor.role,
    }),
    201,
  );
});

export const updateTask = asyncHandler(async (req, res) => {
  const actor = (req as import("../../middlewares/auth").AuthenticatedRequest)
    .user!;
  success(
    res,
    await usersService.updateTaskStatus(
      Number(req.params.id),
      req.body.status,
      actor,
    ),
  );
});

export const getAssignableEmployees = asyncHandler(async (_req, res) => {
  success(res, await usersService.getAssignableEmployees());
});
