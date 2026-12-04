import { success } from "../../utils/apiResponse";
import asyncHandler from "../../utils/asyncHandler";
import * as activityService from "./activity.service";

export const getActivityLogs = asyncHandler(async (req, res) => {
  const domain = String(req.query.domain ?? "all");
  const limit = Number(req.query.limit) || 50;
  const data = await activityService.listActivityLogs(domain, limit);
  success(res, data);
});
