import { Router } from "express";
import { validateQuery } from "../../middlewares/validate";
import * as reportsController from "./reports.controller";
import { reportsQuerySchema } from "./reports.validation";

const router = Router();

router.get("/", validateQuery(reportsQuerySchema), reportsController.getReports);

export default router;
