import { Router } from "express";
import { validateBody, validateQuery } from "../../middlewares/validate";
import * as courierController from "./courier.controller";
import {
  courierBookBodySchema,
  courierBookingsQuerySchema,
  courierPickupBodySchema,
  courierReturnBodySchema,
  courierReturnsQuerySchema,
  courierTrackQuerySchema,
} from "./courier.validation";

const router = Router();

router.get(
  "/",
  validateQuery(courierBookingsQuerySchema),
  courierController.getBookings,
);
router.get("/unbooked", courierController.getUnbooked);
router.get(
  "/track",
  validateQuery(courierTrackQuerySchema),
  courierController.track,
);
router.get(
  "/returns",
  validateQuery(courierReturnsQuerySchema),
  courierController.getReturns,
);
router.post(
  "/returns",
  validateBody(courierReturnBodySchema),
  courierController.createReturn,
);
router.post(
  "/pickups",
  validateBody(courierPickupBodySchema),
  courierController.createPickup,
);
router.post(
  "/book",
  validateBody(courierBookBodySchema),
  courierController.bookParcel,
);

export default router;
