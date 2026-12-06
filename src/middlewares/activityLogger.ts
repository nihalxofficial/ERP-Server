import type { NextFunction, Request, Response } from "express";
import type { AuthenticatedRequest } from "./auth";
import { prisma } from "../prisma";

const WRITE_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

const ENTITY_MAP: Record<string, string> = {
  orders: "order",
  products: "product",
  inventory: "product",
  customers: "customer",
  courier: "courier",
  reminders: "courier",
  accounts: "account",
  expenses: "expense",
  reports: "report",
  users: "employee",
  settings: "setting",
  permissions: "setting",
};

export function logActivity(
  req: Request,
  res: Response,
  next: NextFunction,
) {
  if (!WRITE_METHODS.has(req.method)) {
    next();
    return;
  }

  res.on("finish", () => {
    if (res.statusCode >= 400) return;

    const user = (req as AuthenticatedRequest).user;
    if (!user) return;

    const cleanPath = req.originalUrl.split("?")[0];
    const segments = cleanPath.split("/").filter(Boolean);
    const root = segments[1] ?? "";
    const entity = ENTITY_MAP[root] ?? root;
    const entityId = segments[2] ?? null;

    void prisma.activityLog
      .create({
        data: {
          actor: user.name,
          actorId: user.id,
          actorRole: user.role,
          action: `${req.method} ${cleanPath}`,
          entity,
          entityId: entityId && entityId !== "undefined" ? entityId : null,
          meta: { params: req.params },
        },
      })
      .catch(() => undefined);
  });

  next();
}
