import { Router } from "express";
import { validateQuery } from "../../middlewares/validate";
import * as accountsController from "./accounts.controller";
import { accountsQuerySchema } from "./accounts.validation";

const router = Router();

router.get(
  "/",
  validateQuery(accountsQuerySchema),
  accountsController.getAccounts,
);

export default router;
