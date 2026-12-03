import { Request, Response } from "express";
import { success } from "../../utils/apiResponse";
import type { SteadfastParcelStateKey } from "../../types";
import { steadfastService as service } from "./steadfast.service";

export const balance = async (_req: Request, res: Response) => {
  success(res, await service.getSteadfastBalance());
};

export const parcelStates = async (_req: Request, res: Response) => {
  success(res, await service.getSteadfastParcelStates());
};

export const parcelsByState = async (req: Request, res: Response) => {
  success(
    res,
    await service.getSteadfastParcelsByState(
      req.params.state as SteadfastParcelStateKey,
      Number(req.query.page) || 1,
    ),
  );
};

export const stats = async (req: Request, res: Response) => {
  success(
    res,
    await service.getSteadfastStats(
      String(req.query.from ?? ""),
      String(req.query.to ?? ""),
    ),
  );
};

export const payments = async (req: Request, res: Response) => {
  success(res, await service.getSteadfastPayments(Number(req.query.page) || 1));
};

export const fraudScore = async (req: Request, res: Response) => {
  success(res, await service.getSteadfastFraudScore(String(req.params.phone)));
};

export const tracking = async (req: Request, res: Response) => {
  success(
    res,
    await service.getSteadfastTrackingStatus(
      (req.query.mode as "cid" | "invoice" | "tracking") ?? "cid",
      String(req.query.query ?? ""),
    ),
  );
};

export const returnRequests = async (req: Request, res: Response) => {
  success(res, await service.getSteadfastReturnRequests(Number(req.query.page) || 1));
};

export const createOrder = async (req: Request, res: Response) => {
  success(res, await service.createSteadfastOrder(req.body), 201);
};

export const createBulkOrders = async (req: Request, res: Response) => {
  success(res, await service.createSteadfastBulkOrders(req.body.items ?? []), 201);
};

export const createReturnRequest = async (req: Request, res: Response) => {
  success(res, await service.createSteadfastReturnRequest(req.body), 201);
};

export const createPickupRequest = async (req: Request, res: Response) => {
  success(res, await service.createSteadfastPickupRequest(req.body), 201);
};