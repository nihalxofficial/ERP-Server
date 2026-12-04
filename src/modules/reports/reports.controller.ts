import asyncHandler from "../../utils/asyncHandler";
import { success } from "../../utils/apiResponse";
import * as reportsService from "./reports.service";
import type { ReportRangeKey } from "./reports.validation";

export const getReports = asyncHandler(async (req, res) => {
  const range = (req.query.range as ReportRangeKey) ?? "30days";
  const data = await reportsService.getReportsData(range);
  success(res, data);
});
