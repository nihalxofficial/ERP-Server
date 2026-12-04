import asyncHandler from "../../utils/asyncHandler";
import { success } from "../../utils/apiResponse";
import * as accountsService from "./accounts.service";
import type { AccountsRangeKey } from "../../types";

export const getAccounts = asyncHandler(async (req, res) => {
  const range = (req.query.range as AccountsRangeKey) ?? "30days";
  const data = await accountsService.getAccountsData(range);
  success(res, data);
});
