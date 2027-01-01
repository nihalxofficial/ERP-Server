import asyncHandler from "../../utils/asyncHandler";
import { success } from "../../utils/apiResponse";
import type { AuthenticatedRequest } from "../../middlewares/auth";
import * as reportsService from "./reports.service";
import type { ReportRangeKey } from "./reports.validation";

export const getReports = asyncHandler(async (req, res) => {
  const user = (req as AuthenticatedRequest).user;
  const range = (req.query.range as ReportRangeKey) ?? "30days";
  const data = await reportsService.getReportsData(range, {
    isAdmin: user?.role === "admin",
  });
  success(res, data);
});

export const getPerformance = asyncHandler(async (req, res) => {
  const user = (req as AuthenticatedRequest).user!;
  success(
    res,
    await reportsService.getPerformance({ id: user.id, role: user.role }),
  );
});
