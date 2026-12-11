import { createAppError } from "../../middlewares/errorHandler";
import { success } from "../../utils/apiResponse";
import asyncHandler from "../../utils/asyncHandler";
import type { AuthenticatedRequest } from "../../middlewares/auth";
import * as storesService from "./stores.service";

function parseId(raw: string): number {
  const id = Number(raw);
  if (!Number.isInteger(id) || id <= 0) {
    throw createAppError("Invalid store id.", 400);
  }
  return id;
}

export const getStores = asyncHandler(async (_req, res) => {
  const data = await storesService.listStores();
  success(res, data);
});

export const listWooOptions = asyncHandler(async (req, res) => {
  const user = (req as AuthenticatedRequest).user;
  const data = await storesService.listAccessibleWooStores(
    user?.id ?? "",
    user?.role ?? "employee",
  );
  success(res, data);
});

export const createStore = asyncHandler(async (req, res) => {
  const data = await storesService.createStore(req.body);
  success(res, data, 201);
});

export const updateStore = asyncHandler(async (req, res) => {
  const id = parseId(String(req.params.id));
  const data = await storesService.updateStore(id, req.body);
  success(res, data);
});

export const deleteStore = asyncHandler(async (req, res) => {
  const id = parseId(String(req.params.id));
  const data = await storesService.deleteStore(id);
  success(res, data);
});

export const activateStore = asyncHandler(async (req, res) => {
  const id = parseId(String(req.params.id));
  const data = await storesService.activateStore(id);
  success(res, data);
});

export const testWooCommerce = asyncHandler(async (req, res) => {
  const id = parseId(String(req.params.id));
  const data = await storesService.testWooCommerceConnection(id);
  success(res, data);
});

export const disconnectWooCommerce = asyncHandler(async (req, res) => {
  const id = parseId(String(req.params.id));
  const clearCredentials = Boolean(req.body?.clearCredentials);
  const data = await storesService.disconnectWooCommerce(id, clearCredentials);
  success(res, data);
});

export const testSteadfast = asyncHandler(async (req, res) => {
  const id = parseId(String(req.params.id));
  const data = await storesService.testSteadfastConnection(id);
  success(res, data);
});

export const disconnectSteadfast = asyncHandler(async (req, res) => {
  const id = parseId(String(req.params.id));
  const clearCredentials = Boolean(req.body?.clearCredentials);
  const data = await storesService.disconnectSteadfast(id, clearCredentials);
  success(res, data);
});
