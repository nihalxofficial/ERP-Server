import { NextFunction, Request, Response } from "express";
import { ZodError } from "zod";
import { prisma } from "../prisma";

export interface AppError extends Error {
  status?: number;
  details?: unknown;
}

export function createAppError(
  message: string,
  status = 500,
  details?: unknown,
): AppError {
  const err = new Error(message) as AppError;
  err.status = status;
  if (details !== undefined) err.details = details;
  return err;
}

const errorHandler = async (
  err: AppError,
  req: Request,
  res: Response,
  _next: NextFunction,
) => {
  if (err instanceof ZodError) {
    res.status(422).json({
      success: false,
      message: err.issues[0]?.message ?? "Validation error",
      errors: err.issues,
    });
    return;
  }

  const code = (err as { code?: string }).code;
  const dbFailure =
    Boolean(code?.startsWith("P")) ||
    /prisma|database|connection|ECONNREFUSED|ETIMEDOUT/i.test(err.message);

  if (dbFailure) {
    const user = (req as Request & { user?: { id?: string; name?: string; role?: string } }).user;
    await prisma.activityLog
      .create({
        data: {
          actor: user?.name ?? "System",
          actorId: user?.id ?? null,
          actorRole: user?.role ?? null,
          action: "db_error",
          entity: "system",
          meta: {
            code: code ?? null,
            message: err.message.slice(0, 500),
            method: req.method,
            path: req.originalUrl.split("?")[0],
          },
        },
      })
      .catch((logError) => console.error("DB failure log failed:", logError));
  }
  if (code === "P2002") {
    res.status(409).json({ success: false, message: "Duplicate value." });
    return;
  }
  if (code === "P2025") {
    res.status(404).json({ success: false, message: "Record not found." });
    return;
  }

  console.error(err.message);
  const payload: { success: false; message: string; details?: unknown } = {
    success: false,
    message: err.status ? err.message : "Internal server error",
  };
  if (err.status && err.details !== undefined) {
    payload.details = err.details;
  }
  res.status(err.status || 500).json(payload);
};

export default errorHandler;
