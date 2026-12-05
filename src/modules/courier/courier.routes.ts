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
router.get("/cancel-requests", courierController.getCancelRequests);
router.post("/cancel-requests", courierController.createCancelRequest);
router.patch("/cancel-requests/:id", courierController.updateCancelRequest);
router.get("/changes", courierController.getChanges);
router.post("/changes", courierController.createChange);
router.get("/received", courierController.getReceived);
router.post("/received", courierController.createReceived);
router.get("/history", courierController.getHistory);
