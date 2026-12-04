import { success } from "../../utils/apiResponse";
import asyncHandler from "../../utils/asyncHandler";
import * as inventoryService from "./inventory.service";

export const getMovements = asyncHandler(async (_req, res) => {
  const data = await inventoryService.listStockMovements();
  success(res, data);
});

export const createMovement = asyncHandler(async (req, res) => {
  const data = await inventoryService.recordStockMovement(req.body);
  success(res, data, 201);
});
