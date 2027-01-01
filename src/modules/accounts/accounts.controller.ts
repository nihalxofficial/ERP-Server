import asyncHandler from "../../utils/asyncHandler";
import { success } from "../../utils/apiResponse";
import type { AuthenticatedRequest } from "../../middlewares/auth";
import * as accountsService from "./accounts.service";
import type { AccountsRangeKey } from "../../types";

export const getAccounts = asyncHandler(async (req, res) => {
  const user = (req as AuthenticatedRequest).user;
  const range = (req.query.range as AccountsRangeKey) ?? "30days";
  const pageValue = Number(req.query.page);
  const page = Number.isInteger(pageValue) && pageValue > 0 ? pageValue : 1;
  const data = await accountsService.getAccountsData(range, page, {
    isAdmin: user?.role === "admin",
  });
  success(res, data);
});

export const getPaymentDetail = asyncHandler(async (req, res) => {
  const user = (req as AuthenticatedRequest).user;
  const data = await accountsService.getPaymentDetail(String(req.params.id), {
    isAdmin: user?.role === "admin",
  });
  success(res, data);
});
