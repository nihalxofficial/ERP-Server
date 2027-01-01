import express, { Router } from "express";
import { validateBody } from "../../middlewares/validate";
import * as backupsController from "./backups.controller";
import {
  restoreSnapshotSchema,
  updateBackupScheduleSchema,
} from "./backups.validation";

const router = Router();

router.get("/", backupsController.listBackups);
router.post("/", backupsController.createBackup);
router.patch(
  "/schedule",
  validateBody(updateBackupScheduleSchema),
  backupsController.updateSchedule,
);
router.post(
  "/restore-file",
  express.json({ limit: "500mb" }),
  validateBody(restoreSnapshotSchema),
  backupsController.restoreBackupFile,
);
router.get("/:id/download", backupsController.downloadBackup);
router.post("/:id/restore", backupsController.restoreBackup);
router.delete("/:id", backupsController.deleteBackup);

export default router;
