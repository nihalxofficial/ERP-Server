import { Router } from "express";
import { validateQuery } from "../../middlewares/validate";
import * as customersController from "./customers.controller";
import { customersQuerySchema } from "./customers.validation";

const router = Router();

router.get(
  "/",
  validateQuery(customersQuerySchema),
  customersController.getCustomers,
);
router.get("/:id", customersController.getCustomer);
router.get("/:id/notes", customersController.getNotes);
router.post("/:id/notes", customersController.createNote);
router.delete("/:id/notes/:noteId", customersController.deleteNote);

export default router;
