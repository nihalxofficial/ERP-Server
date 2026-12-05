import { Router } from "express";
import { requirePermission } from "../../middlewares/auth";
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
  requirePermission("viewCourier"),
  validateQuery(courierBookingsQuerySchema),
  courierController.getBookings,
);
router.get(
  "/unbooked",
  requirePermission("viewCourier"),
  courierController.getUnbooked,
);
router.get(
  "/track",
  requirePermission("trackParcel"),
  validateQuery(courierTrackQuerySchema),
  courierController.track,
);
router.get(
  "/returns",
  requirePermission("manageReturns"),
  validateQuery(courierReturnsQuerySchema),
  courierController.getReturns,
);
router.post(
  "/returns",
  requirePermission("manageReturns"),
  validateBody(courierReturnBodySchema),
  courierController.createReturn,
);
router.post(
  "/pickups",
  requirePermission("managePickups"),
  validateBody(courierPickupBodySchema),
  courierController.createPickup,
);
router.post(
  "/book",
  requirePermission("bookParcel"),
  validateBody(courierBookBodySchema),
  courierController.bookParcel,
);

router.get(
  "/cancel-requests",
  requirePermission("viewCourier"),
  courierController.getCancelRequests,
);
router.post(
  "/cancel-requests",
  requirePermission("manageReturns"),
  courierController.createCancelRequest,
);
router.patch(
  "/cancel-requests/:id",
  requirePermission("manageReturns"),
  courierController.updateCancelRequest,
);
router.get(
  "/changes",
  requirePermission("viewCourier"),
  courierController.getChanges,
);
router.post(
  "/changes",
  requirePermission("manageReturns"),
  courierController.createChange,
);
router.get(
  "/received",
  requirePermission("viewCourier"),
  courierController.getReceived,
);
router.post(
  "/received",
  requirePermission("scanReceive"),
  courierController.createReceived,
);
router.get(
  "/history",
  requirePermission("viewCourier"),
  courierController.getHistory,
);

export default router;
