import { NextFunction, Request, Response } from "express";
import { ZodError } from "zod";

export interface AppError extends Error {
  status?: number;
}

export function createAppError(message: string, status = 500): AppError {
  const err = new Error(message) as AppError;
  err.status = status;
  return err;
}

const errorHandler = (
  err: AppError,
  _req: Request,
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
  if (code === "P2002") {
    res.status(409).json({ success: false, message: "Duplicate value." });
    return;
  }
  if (code === "P2025") {
    res.status(404).json({ success: false, message: "Record not found." });
    return;
  }

  console.error(err.message);
  res.status(err.status || 500).json({
    success: false,
    message: err.status ? err.message : "Internal server error",
  });
};

export default errorHandler;
