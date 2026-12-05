import { Router } from "express";
import * as usersController from "./users.controller";

const router = Router();

router.get("/", usersController.listUsers);
router.patch("/:id/role", usersController.updateUserRole);

export default router;
