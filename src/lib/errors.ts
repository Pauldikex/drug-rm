import type { Request, Response, NextFunction } from "express";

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
 * Catches all errors thrown (or passed via next(error)) in route handlers
 * and returns a consistent JSON response.
 *
 * Express 5 automatically catches errors thrown in async handlers, so this
 * middleware will receive them without needing express-async-errors.
 */
export function globalErrorHandler(
  err: Error,
  _req: Request,
  res: Response,
  _next: NextFunction
): void {
  if (err instanceof AppError && err.isOperational) {
    // Known / operational error – send the intended status and message
    res.status(err.statusCode).json({ message: err.message });
    return;
  }

  // Unexpected / programming error – log full details, send generic response
  console.error("Unexpected error:", err);
  res.status(500).json({ message: "Internal server error" });
}
