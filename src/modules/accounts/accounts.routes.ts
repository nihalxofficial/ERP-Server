import { Router } from "express";
import { requirePermission } from "../../middlewares/auth";
import { validateQuery } from "../../middlewares/validate";
import * as accountsController from "./accounts.controller";
import { accountsQuerySchema } from "./accounts.validation";

const router = Router();

router.get(
  "/payments/:id",
  requirePermission("viewAccounts"),
  accountsController.getPaymentDetail,
);
router.get(
  "/",
  requirePermission("viewAccounts"),
  validateQuery(accountsQuerySchema),
  accountsController.getAccounts,
);

export default router;
