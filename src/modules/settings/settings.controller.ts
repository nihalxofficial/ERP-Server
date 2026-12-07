import { success } from "../../utils/apiResponse";
import asyncHandler from "../../utils/asyncHandler";
import { resolveIntegrationAvailability } from "../stores/stores.service";
import * as settingsService from "./settings.service";

export const getSettings = asyncHandler(async (_req, res) => {
  const data = await settingsService.getSettings();
  success(res, data);
});

export const updateSettings = asyncHandler(async (req, res) => {
  const data = await settingsService.updateSettings(req.body.settings);
  success(res, data);
});

export const getCurrency = asyncHandler(async (_req, res) => {
  const { currency, currencySymbol } = await resolveIntegrationAvailability();
  success(res, { currency, currencySymbol });
});
