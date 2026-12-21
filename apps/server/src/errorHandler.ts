import type { NextFunction, Request, Response } from "express";

const DB_UNAVAILABLE_CODES = new Set([
  "P1001",
  "P1002",
  "P1008",
  "P1017",
  "ECONNREFUSED",
  "ECONNRESET",
  "ETIMEDOUT",
  "ENOTFOUND",
  "EAI_AGAIN",
  "EHOSTUNREACH",
  "ENETUNREACH",
  "08000",
  "08001",
  "08003",
  "08004",
  "08006",
  "57P01",
  "57P02",
  "57P03",
]);

function checkSingleError(error: unknown): boolean {
  if (typeof error !== "object" || error === null) {
    return false;
  }

  const record = error as { name?: unknown; code?: unknown };

  if (record.name === "PrismaClientInitializationError") {
    return true;
  }

  if (typeof record.code === "string" && DB_UNAVAILABLE_CODES.has(record.code)) {
    return true;
  }

  return false;
}

export function isDatabaseUnavailableError(error: unknown): boolean {
  const seen = new Set<unknown>();
  let current: unknown = error;

  while (current !== undefined && current !== null && !seen.has(current)) {
    seen.add(current);
    if (checkSingleError(current)) {
      return true;
    }
    if (typeof current === "object" && "cause" in current) {
      current = (current as { cause?: unknown }).cause;
    } else {
      break;
    }
  }

  return false;
}

export function globalErrorHandler(
  error: unknown,
  _req: Request,
  res: Response,
  next: NextFunction,
): void {
  // Log full error details on the server only.
  console.error("Unhandled server error:", error);

  if (res.headersSent) {
    next(error);
    return;
  }

  if (isDatabaseUnavailableError(error)) {
    res.status(503).json({
      error: {
        code: "DATABASE_UNAVAILABLE",
        message: "The database is temporarily unavailable. Please try again shortly.",
      },
    });
    return;
  }

  res.status(500).json({
    error: {
      code: "INTERNAL_ERROR",
      message: "Something went wrong on the server. Please try again shortly.",
    },
  });
}
