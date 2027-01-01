import asyncHandler from "../../utils/asyncHandler";
import { success } from "../../utils/apiResponse";
import type { AuthenticatedRequest } from "../../middlewares/auth";
import * as scansService from "./scans.service";

const RANGES = [
  "today",
  "yesterday",
  "7days",
  "30days",
  "6months",
  "1year",
  "all",
] as const;
type Range = (typeof RANGES)[number];

export const scan = asyncHandler(async (req, res) => {
  const user = (req as AuthenticatedRequest).user;
  success(
    res,
    await scansService.scanParcel({
      code: String(req.body?.code ?? ""),
      scannedBy: user?.name,
      actor: user ? { id: user.id, role: user.role, name: user.name } : undefined,
      device: String(req.body?.device ?? ""),
      items: Array.isArray(req.body?.items) ? req.body.items : undefined,
    }),
    201,
  );
});

export const history = asyncHandler(async (req, res) => {
  const user = (req as AuthenticatedRequest).user;
  const query = req.query;
  const range =
    typeof query.range === "string" && RANGES.includes(query.range as Range)
      ? (query.range as Range)
      : "today";
  success(
    res,
    await scansService.listScanHistory({
      q: typeof query.q === "string" ? query.q : "",
      range,
      page: Number(query.page) || 1,
      perPage: Number(query.perPage) || 10,
      actor: user ? { id: user.id, role: user.role, name: user.name } : undefined,
    }),
  );
});
