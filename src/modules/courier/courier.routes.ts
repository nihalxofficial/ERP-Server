import { Router } from "express";
import { requirePermission } from "../../middlewares/auth";
import { validateBody, validateQuery } from "../../middlewares/validate";
import * as courierController from "./courier.controller";
import {
  courierBookBodySchema,
  courierBookingsQuerySchema,
  courierLinkBodySchema,
  courierPickupBodySchema,
  courierReceivedBodySchema,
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
  "/labels",
  requirePermission("viewCourier"),
  validateQuery(courierBookingsQuerySchema),
  courierController.getLabels,
);
router.get(
  "/unbooked",
  requirePermission("bookParcel"),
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
router.get(
  "/returns/:id",
  requirePermission("manageReturns"),
  courierController.getReturnRequestDetail,
);
router.post(
  "/returns",
  requirePermission("manageReturns"),
  validateBody(courierReturnBodySchema),
  courierController.createReturn,
);
router.get(
  "/police-stations",
  requirePermission("courier.pickup"),
  courierController.getPoliceStations,
);
router.post(
  "/pickups",
  requirePermission("courier.pickup"),
  validateBody(courierPickupBodySchema),
  courierController.createPickup,
);
router.post(
  "/bookings/:id/link",
  requirePermission("bookParcel"),
  validateBody(courierLinkBodySchema),
  courierController.linkBooking,
);
router.post(
  "/book",
  requirePermission("bookParcel"),
  validateBody(courierBookBodySchema),
  courierController.bookParcel,
);
router.post(
  "/book-orders",
  requirePermission("courier.book"),
  courierController.bookOrders,
);
router.post(
  "/resend",
  requirePermission("resendParcel"),
  validateBody(courierBookBodySchema),
  courierController.resendParcel,
);

router.post(
  "/received",
  requirePermission("courier.scan"),
  validateBody(courierReceivedBodySchema),
  courierController.createReceived,
);

export default router;

