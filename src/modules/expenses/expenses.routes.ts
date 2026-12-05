import { Router } from "express";
import { requirePermission } from "../../middlewares/auth";
import { validateBody } from "../../middlewares/validate";
import * as expensesController from "./expenses.controller";
import { createExpenseSchema } from "./expenses.validation";

const router = Router();

router.get(
  "/",
  requirePermission("viewAccounts"),
  expensesController.getExpenses,
);
router.post(
  "/",
  requirePermission("manageExpense"),
  validateBody(createExpenseSchema),
  expensesController.createExpense,
);
router.delete(
  "/:id",
  requirePermission("deleteExpense"),
  expensesController.deleteExpense,
);

export default router;
