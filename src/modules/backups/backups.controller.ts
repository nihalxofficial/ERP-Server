import { timingSafeEqual } from "node:crypto";
import { createAppError } from "../../middlewares/errorHandler";
import { success } from "../../utils/apiResponse";
import { isWeakSecret } from "../../utils/secrets";
import asyncHandler from "../../utils/asyncHandler";
import * as backupsService from "./backups.service";

function parseId(raw: string): number {
  const id = Number(raw);
  if (!Number.isInteger(id) || id <= 0) {
    throw createAppError("Invalid backup id.", 400);
  }
  return id;
}

export const listBackups = asyncHandler(async (_req, res) => {
  const data = await backupsService.listBackups();
  success(res, data);
});

export const createBackup = asyncHandler(async (_req, res) => {
  const data = await backupsService.createBackup("manual");
  success(res, data, 201);
});

export const updateSchedule = asyncHandler(async (req, res) => {
  const data = await backupsService.updateBackupSchedule(req.body);
  success(res, data);
});

export const downloadBackup = asyncHandler(async (req, res) => {
  const id = parseId(String(req.params.id));
  const data = await backupsService.downloadBackup(id);
  success(res, data);
});

export const restoreBackup = asyncHandler(async (req, res) => {
  const id = parseId(String(req.params.id));
  const data = await backupsService.restoreBackupById(id);
  success(res, data);
});

export const restoreBackupFile = asyncHandler(async (req, res) => {
  const data = await backupsService.restoreFromContent(
    String(req.body?.content ?? ""),
  );
  success(res, data);
});

export const deleteBackup = asyncHandler(async (req, res) => {
  const id = parseId(String(req.params.id));
  const data = await backupsService.deleteBackup(id);
  success(res, data);
});

export const runCronBackup = asyncHandler(async (req, res) => {
  const expected = (process.env.CRON_SECRET ?? "").trim();
  const provided = String(
    req.headers["x-backup-key"] ??
      req.headers.authorization?.replace(/^Bearer\s+/i, "") ??
      "",
  ).trim();

  const a = Buffer.from(provided);
  const b = Buffer.from(expected);
  if (!expected || isWeakSecret(expected)) {
    throw createAppError("CRON_SECRET is missing or weak.", 503);
  }
  if (a.length !== b.length || !timingSafeEqual(a, b)) {
    throw createAppError("Invalid backup cron secret.", 401);
  }

  const data = await backupsService.runScheduledBackupIfDue();
  success(res, data);
});

