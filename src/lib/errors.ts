import type { Request, Response, NextFunction } from "express";
import * as fs from "fs";
import * as path from "path";

// ── Debug log path (relative to src/lib/) ───────────────────────
const debugLogPath = path.join(__dirname, "..", "..", "debug-error.log");

function writeDebugLog(msg: string) {
  try {
    fs.appendFileSync(debugLogPath, `${new Date().toISOString()} ${msg}\n`);
  } catch {
    // Silently fail - we don't want a crash logging a crash
  }
}

/**
 * Formats an error into a human-readable string with timestamp.
 */
function formatError(err: unknown, req?: Request): string {
  const ts = new Date().toISOString();
  const method = req ? req.method : "?";
  const url = req ? req.originalUrl || req.path : "?";

  if (err instanceof Error) {
    return `[${ts}] ${method} ${url} - ${err.name}: ${err.message}\n${err.stack || "(no stack)"}`;
  }

  return `[${ts}] ${method} ${url} - Non-Error thrown: ${String(err)}`;
}

/**
 * Log an error to ALL possible outputs so it can't be missed.
 */
export function logError(err: unknown, req?: Request): void {
  const msg = formatError(err, req);

  // Write to stderr (visible in terminal)
  process.stderr.write("\n!!! ERROR !!!\n" + msg + "\n!!! END ERROR !!!\n\n");

  // Write to stdout (visible in most node process managers)
  console.log("\n=== ERROR ===");
  console.error(err instanceof Error ? err : new Error(String(err)));
  console.log("=== END ERROR ===\n");

  // Append to debug-error.log
  writeDebugLog(msg);
}

// ── Application Error Classes ──────────────────────────────────

/**
 * Base application error with an HTTP status code.
 */
export class AppError extends Error {
  public readonly statusCode: number;
  public readonly isOperational: boolean;

  constructor(message: string, statusCode: number, isOperational = true) {
    super(message);
    this.name = this.constructor.name;
    this.statusCode = statusCode;
    this.isOperational = isOperational;
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

export class ValidationError extends AppError {
  constructor(message = "Validation failed") {
    super(message, 400);
  }
}

export class AuthError extends AppError {
  constructor(message = "Authentication required") {
    super(message, 401);
  }
}

export class ForbiddenError extends AppError {
  constructor(message = "Access denied") {
    super(message, 403);
  }
}

export class NotFoundError extends AppError {
  constructor(message = "Resource not found") {
    super(message, 404);
  }
}

export class ConflictError extends AppError {
  constructor(message = "Resource already exists") {
    super(message, 409);
  }
}

/**
 * Global Express error-handling middleware.
 *
 * Express 5 catches errors thrown in async route handlers and forwards
 * them here. This handler:
 * 1. Logs the error to every possible output (stderr, console, debug file)
 * 2. Returns the appropriate HTTP response (404/500/etc)
 * 3. Has its own try/catch so if sending the response fails, it doesn't
 *    cause a secondary crash.
 */
export function globalErrorHandler(
  err: Error,
  req: Request,
  res: Response,
  _next: NextFunction
): void {
  // Always log first, no matter what
  logError(err, req);

  // ── Operational errors (expected application errors: 401, 404, 409, etc.) ──
  if (err instanceof AppError && err.isOperational) {
    try {
      // Prevent double-send if headers already sent
      if (res.headersSent) {
        return;
      }
      res.status(err.statusCode).json({ message: err.message });
    } catch (sendErr) {
      logError(sendErr, req);
    }
    return;
  }

  // ── Mongoose errors ────────────────────────────────────────────
  if (err.name === "CastError") {
    try {
      if (!res.headersSent) {
        res.status(400).json({ message: "Invalid ID format" });
      }
    } catch (sendErr) {
      logError(sendErr, req);
    }
    return;
  }

  if (err.name === "ValidationError") {
    try {
      if (!res.headersSent) {
        res.status(400).json({ message: err.message });
      }
    } catch (sendErr) {
      logError(sendErr, req);
    }
    return;
  }

  // ── Unexpected errors ──────────────────────────────────────────
  try {
    if (res.headersSent) {
      return;
    }
    res.status(500).json({
      message: "Internal server error",
      error: process.env.NODE_ENV === "production" ? undefined : err.message,
    });
  } catch (sendErr) {
    logError(sendErr, req);
  }
}