import asyncHandler from "../../utils/asyncHandler";
import { success } from "../../utils/apiResponse";
import * as customersService from "./customers.service";
import type { CustomerListFilters } from "../../types";

export const getCustomers = asyncHandler(async (req, res) => {
  const filters = req.query as unknown as CustomerListFilters;
  const data = await customersService.getCustomersPageData(filters);
  success(res, data);
});

export const getCustomer = asyncHandler(async (req, res) => {
  const data = await customersService.getCustomerDetail(String(req.params.id));
  success(res, data);
});
