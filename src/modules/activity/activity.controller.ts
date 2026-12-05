import { success } from "../../utils/apiResponse";
import asyncHandler from "../../utils/asyncHandler";
import * as activityService from "./activity.service";

export const getActivityLogs = asyncHandler(async (req, res) => {
  const domain = String(req.query.domain ?? "all");
  const limit = Number(req.query.limit) || 30;
  const data = await activityService.listActivityLogs(
    domain,
    limit,
    req.query as Record<string, unknown>,
  );
  success(res, data);
});
