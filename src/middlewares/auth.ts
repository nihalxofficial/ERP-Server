import type { NextFunction, Request, Response } from "express";
import { createRemoteJWKSet, jwtVerify } from "jose-cjs";
import {
  getUserPermissions,
  resolvePermissionKey,
  type PermissionKey,
} from "../modules/permissions/permissions.service";
import { prisma } from "../prisma";

interface AuthUser {
  id: string;
  name: string;
  email: string;
  role: string;
  status: string;
}

export type AuthenticatedRequest = Request & { user?: AuthUser };

const authBase = (
  process.env.BETTER_AUTH_URL ??
  process.env.CLIENT_URL ??
  "http://localhost:3000"
).replace(/\/+$/, "");

const jwks = createRemoteJWKSet(
  new URL(`${authBase}/api/auth/jwks`),
);

function bearerToken(req: Request): string | null {
  const header = req.headers.authorization;
  if (!header?.startsWith("Bearer ")) return null;
  const token = header.slice(7).trim();
  return token || null;
}

export async function requireAuth(
  req: Request,
  res: Response,
  next: NextFunction,
) {
  const token = bearerToken(req);
  if (!token) {
    res.status(401).json({ success: false, error: "Authentication required." });
    return;
  }

  try {
    const { payload } = await jwtVerify(token, jwks);
    const id = typeof payload.sub === "string" ? payload.sub : "";
    const email = typeof payload.email === "string" ? payload.email : "";

    const user = await prisma.user.findFirst({
      where: id ? { id } : { email },
      select: {
        id: true,
        name: true,
        email: true,
        role: true,
        status: true,
      },
    });

    if (!user) {
      res.status(401).json({ success: false, error: "User not found." });
      return;
    }

    if (user.status !== "active") {
      res.status(403).json({ success: false, error: "Account is suspended." });
      return;
    }

    (req as AuthenticatedRequest).user = user;
    next();
  } catch {
    res.status(401).json({ success: false, error: "Invalid session token." });
  }
}

export function requireRole(...roles: string[]) {
  return (req: Request, res: Response, next: NextFunction) => {
    const user = (req as AuthenticatedRequest).user;
    if (!user) {
      res.status(401).json({ success: false, error: "Authentication required." });
      return;
    }
    if (roles.length > 0 && !roles.includes(user.role)) {
      res.status(403).json({ success: false, error: "Role is not allowed." });
      return;
    }
    next();
  };
}

export function requirePermission(permission: PermissionKey) {
  return async (req: Request, res: Response, next: NextFunction) => {
    const user = (req as AuthenticatedRequest).user;
    if (!user) {
      res.status(401).json({ success: false, error: "Authentication required." });
      return;
    }

    try {
      const permissions = await getUserPermissions(user.id, user.role);
      if (!permissions[resolvePermissionKey(permission)]) {
        res.status(403).json({
          success: false,
          error: `Permission denied: ${permission}.`,
        });
        return;
      }
      next();
    } catch {
      res.status(500).json({
        success: false,
        error: "Permission check failed.",
      });
    }
  };
}
