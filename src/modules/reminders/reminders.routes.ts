import { Router } from "express";
import { validateBody } from "../../middlewares/validate";
import * as remindersController from "./reminders.controller";
import {
  createReminderSchema,
  updateReminderSchema,
} from "./reminders.validation";

const router = Router();

router.get("/", remindersController.getReminders);
router.post(
  "/",
  validateBody(createReminderSchema),
  remindersController.createReminder,
);
router.patch(
  "/:id",
  validateBody(updateReminderSchema),
  remindersController.updateReminder,
);
router.delete("/:id", remindersController.deleteReminder);

export default router;
