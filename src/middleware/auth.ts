import jwt from "jsonwebtoken";
import type { Request, Response, NextFunction } from "express";
import { AuthError } from "../lib/errors";

const JWT_SECRET = process.env.JWT_SECRET || "dev-secret-change-in-production";

export interface AuthUser {
  id: string;
  email: string;
  role: string;
  name: string;
}

declare global {
  namespace Express {
    interface Request {
      user?: AuthUser;
    }
  }
}

export function requireAuth(
  req: Request,
  _res: Response,
  next: NextFunction
): void {
  const token = req.cookies?.["auth-token"];

  if (!token) {
    throw new AuthError("Authentication required");
  }

  try {
    const decoded = jwt.verify(token, JWT_SECRET) as AuthUser;
    req.user = decoded;
    next();
  } catch {
    throw new AuthError("Invalid or expired token");
  }
}
