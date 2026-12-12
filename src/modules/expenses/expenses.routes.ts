import { Router } from "express";
import { requirePermission } from "../../middlewares/auth";
import { validateBody } from "../../middlewares/validate";
import * as expensesController from "./expenses.controller";
import { createExpenseSchema, createCategorySchema } from "./expenses.validation";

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
router.get(
  "/categories",
  requirePermission("viewAccounts"),
  expensesController.getCategories,
);
router.post(
  "/categories",
  requirePermission("manageExpense"),
  validateBody(createCategorySchema),
  expensesController.createCategory,
);
router.delete(
  "/categories/:categoryId",
  requirePermission("deleteExpense"),
  expensesController.deleteCategory,
);
router.delete(
  "/:id",
  requirePermission("deleteExpense"),
  expensesController.deleteExpense,
);

export default router;
