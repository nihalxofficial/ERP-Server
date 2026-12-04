import asyncHandler from "../../utils/asyncHandler";
import { success } from "../../utils/apiResponse";
import * as dashboardService from "./dashboard.service";
import type { DashboardRangeKey } from "../../types";

export const getDashboard = asyncHandler(async (req, res) => {
  const range = (req.query.range as DashboardRangeKey) ?? "30days";
  const wooRange = (req.query.wooRange as DashboardRangeKey) ?? range;
  const data = await dashboardService.getDashboardData(range, wooRange);
  success(res, data);
});

export const getWooRange = asyncHandler(async (req, res) => {
  const range = (req.query.range as DashboardRangeKey) ?? "30days";
  const data = await dashboardService.getWooRangeSnapshot(range);
  success(res, data);
});

export const getSteadfastRange = asyncHandler(async (req, res) => {
  const range = (req.query.range as DashboardRangeKey) ?? "30days";
  const data = await dashboardService.getSteadfastRangeSnapshot(range);
  success(res, data);
});
