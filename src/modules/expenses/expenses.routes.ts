import { Router } from "express";
import { validateBody } from "../../middlewares/validate";
import * as expensesController from "./expenses.controller";
import { createExpenseSchema } from "./expenses.validation";

const router = Router();

router.get("/", expensesController.getExpenses);
router.post(
  "/",
  validateBody(createExpenseSchema),
  expensesController.createExpense,
);
router.delete("/:id", expensesController.deleteExpense);

export default router;
