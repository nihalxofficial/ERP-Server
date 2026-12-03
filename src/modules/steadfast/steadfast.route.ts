import { Router } from "express";
import asyncHandler from "../../utils/asyncHandler";
import * as controller from "./steadfast.controller";

const router = Router();

router.get("/get_balance", asyncHandler(controller.balance));
router.get("/parcel_states", asyncHandler(controller.parcelStates));
router.get("/parcel_states/:state", asyncHandler(controller.parcelsByState));
router.get("/stats", asyncHandler(controller.stats));
router.get("/payments", asyncHandler(controller.payments));
router.get("/fraud_check/score/:phone", asyncHandler(controller.fraudScore));
router.get("/tracking", asyncHandler(controller.tracking));
router.get("/get_return_requests", asyncHandler(controller.returnRequests));

router.post("/create_order", asyncHandler(controller.createOrder));
router.post("/create_order/bulk-order/extended", asyncHandler(controller.createBulkOrders));
router.post("/create_return_request", asyncHandler(controller.createReturnRequest));
router.post("/create_pickup_request", asyncHandler(controller.createPickupRequest));

export default router;