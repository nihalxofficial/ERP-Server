import { createAppError } from "../../middlewares/errorHandler";
import { success } from "../../utils/apiResponse";
import asyncHandler from "../../utils/asyncHandler";
import * as remindersService from "./reminders.service";

function parseId(raw: string): number {
  const id = Number(raw);
  if (!Number.isInteger(id) || id <= 0) {
    throw createAppError("Invalid reminder id.", 400);
  }
  return id;
}

export const getReminders = asyncHandler(async (_req, res) => {
  const data = await remindersService.listReminders();
  success(res, data);
});

export const createReminder = asyncHandler(async (req, res) => {
  const data = await remindersService.createReminder(req.body);
  success(res, data, 201);
});

export const updateReminder = asyncHandler(async (req, res) => {
  const id = parseId(String(req.params.id));
  const data = await remindersService.updateReminderStatus(id, req.body.status);
  success(res, data);
});

export const deleteReminder = asyncHandler(async (req, res) => {
  const id = parseId(String(req.params.id));
  const data = await remindersService.deleteReminder(id);
  success(res, data);
});
