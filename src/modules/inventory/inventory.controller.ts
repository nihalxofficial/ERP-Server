import { success } from "../../utils/apiResponse";
import asyncHandler from "../../utils/asyncHandler";
import * as inventoryService from "./inventory.service";

export const getLowStock = asyncHandler(async (req, res) => {
  const data = await inventoryService.listLowStockAlerts(
    req.query as Record<string, unknown>,
  );
  success(res, data);
});
