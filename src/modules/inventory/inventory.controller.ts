import { success } from "../../utils/apiResponse";
import asyncHandler from "../../utils/asyncHandler";
import * as inventoryService from "./inventory.service";

export const getMovements = asyncHandler(async (req, res) => {
  const data = await inventoryService.listStockMovements(
    req.query as Record<string, unknown>,
  );
  success(res, data);
});

export const createMovement = asyncHandler(async (req, res) => {
  const body = req.body as {
    productId: number;
    variationId?: number;
    productName: string;
    direction: string;
    quantity: number;
    referenceOrderId?: number;
    note?: string;
  };
  const data = await inventoryService.recordStockMovement({
    productId: body.productId,
    variationId: body.variationId,
    productName: body.productName,
    direction: body.direction,
    quantity: body.quantity,
    orderId: body.referenceOrderId,
    note: body.note,
  });
  success(res, data, 201);
});

export const getLowStock = asyncHandler(async (req, res) => {
  const data = await inventoryService.listLowStockAlerts(
    req.query as Record<string, unknown>,
  );
  success(res, data);
});
