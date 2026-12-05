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

export const updateUserDetails = asyncHandler(async (req, res) => {
  const actor = (req as import("../../middlewares/auth").AuthenticatedRequest)
    .user;
  success(
    res,
    await usersService.updateUserDetails(String(req.params.id), req.body, actor),
  );
});

export const getAttendance = asyncHandler(async (req, res) => {
  success(res, await usersService.listAttendance(req.query as Record<string, unknown>));
});

export const createCheckIn = asyncHandler(async (req, res) => {
  success(res, await usersService.checkIn(String(req.body.userId), req.body.note), 201);
});

export const createCheckOut = asyncHandler(async (req, res) => {
  success(res, await usersService.checkOut(String(req.body.userId)));
});

export const getTasks = asyncHandler(async (req, res) => {
  success(res, await usersService.listTasks(req.query as Record<string, unknown>));
});

export const createTask = asyncHandler(async (req, res) => {
  success(res, await usersService.createTask(req.body), 201);
});

export const updateTask = asyncHandler(async (req, res) => {
  const actor = (req as import("../../middlewares/auth").AuthenticatedRequest)
    .user;
  success(
    res,
    await usersService.updateTaskStatus(
      Number(req.params.id),
      req.body.status,
      actor,
    ),
  );
});
