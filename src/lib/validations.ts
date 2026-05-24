import { z } from "zod";
import type { Request, Response, NextFunction } from "express";
import { ValidationError } from "./errors";

// ── Login Schema ────────────────────────────────────────────────
export const loginSchema = z.object({
  email: z
    .string()
    .min(1, "Email is required")
    .email("Enter a valid email address")
    .max(255, "Email must be at most 255 characters")
    .trim()
    .toLowerCase(),
  password: z
    .string()
    .min(1, "Password is required")
    .min(12, "Password must be at least 12 characters")
    .max(128, "Password must be at most 128 characters"),
});

// ── Register Schema ─────────────────────────────────────────────
export const registerSchema = z.object({
  name: z
    .string()
    .min(1, "Name is required")
    .min(2, "Name must be at least 2 characters")
    .max(100, "Name must be at most 100 characters")
    .trim()
    .regex(/^[a-zA-ZÀ-ÿ'\-\. ]+$/, "Name can only contain letters, spaces, and basic punctuation"),
  email: z
    .string()
    .min(1, "Email is required")
    .email("Enter a valid email address")
    .max(255, "Email must be at most 255 characters")
    .trim()
    .toLowerCase(),
  password: z
    .string()
    .min(1, "Password is required")
    .min(12, "Password must be at least 12 characters")
    .max(128, "Password must be at most 128 characters")
    .regex(/[A-Za-z]/, "Password must contain at least one letter")
    .regex(/[0-9]/, "Password must contain at least one number"),
  role: z
    .enum(["admin", "pharmacist"])
    .optional()
    .default("pharmacist"),
});

// ── Customer Schema ─────────────────────────────────────────────
export const customerSchema = z.object({
  name: z
    .string()
    .min(1, "Name is required")
    .min(2, "Name must be at least 2 characters")
    .max(100, "Name must be at most 100 characters")
    .trim(),
  phone: z
    .string()
    .max(20, "Phone must be at most 20 characters")
    .trim()
    .optional()
    .or(z.literal("")),
  email: z
    .string()
    .max(255, "Email must be at most 255 characters")
    .email("Enter a valid email address")
    .trim()
    .toLowerCase()
    .optional()
    .or(z.literal("")),
  address: z
    .string()
    .max(500, "Address must be at most 500 characters")
    .trim()
    .optional()
    .or(z.literal("")),
  dateOfBirth: z
    .string()
    .optional()
    .or(z.literal("")),
  allergies: z
    .string()
    .max(500, "Allergies must be at most 500 characters")
    .trim()
    .optional()
    .or(z.literal("")),
  notes: z
    .string()
    .max(1000, "Notes must be at most 1000 characters")
    .trim()
    .optional()
    .or(z.literal("")),
});

export type CustomerInput = z.infer<typeof customerSchema>;

// ── Drug Schema ─────────────────────────────────────────────────
export const drugSchema = z.object({
  name: z
    .string()
    .min(1, "Drug name is required")
    .min(2, "Drug name must be at least 2 characters")
    .max(200, "Drug name must be at most 200 characters")
    .trim(),
  genericName: z
    .string()
    .max(200, "Generic name must be at most 200 characters")
    .trim()
    .optional()
    .or(z.literal("")),
  category: z
    .string()
    .max(100, "Category must be at most 100 characters")
    .trim()
    .optional()
    .or(z.literal("")),
  manufacturer: z
    .string()
    .max(200, "Manufacturer must be at most 200 characters")
    .trim()
    .optional()
    .or(z.literal("")),
  dosageForm: z
    .string()
    .max(100, "Dosage form must be at most 100 characters")
    .trim()
    .optional()
    .or(z.literal("")),
  strength: z
    .string()
    .max(100, "Strength must be at most 100 characters")
    .trim()
    .optional()
    .or(z.literal("")),
  unit: z
    .string()
    .max(50, "Unit must be at most 50 characters")
    .trim()
    .default("tablet"),
  purchasePrice: z
    .number()
    .min(0, "Purchase price cannot be negative")
    .default(0),
  sellingPrice: z
    .number()
    .min(0, "Selling price cannot be negative")
    .nonnegative("Selling price is required"),
  stockQuantity: z
    .number()
    .int("Stock quantity must be a whole number")
    .min(0, "Stock quantity cannot be negative")
    .default(0),
  minStockLevel: z
    .number()
    .int("Minimum stock level must be a whole number")
    .min(0, "Minimum stock level cannot be negative")
    .default(10),
  expiryDate: z
    .string()
    .optional()
    .or(z.literal("")),
});

export type DrugInput = z.infer<typeof drugSchema>;

// ── Validation Middleware ───────────────────────────────────────
/**
 * Express middleware factory that validates `req.body` against a Zod schema.
 * On failure it throws a {@link ValidationError} which is caught by the
 * global error handler. On success the parsed (and transformed) data
 * replaces `req.body` and the request proceeds.
 */
export function validate(schema: z.ZodSchema) {
  return (req: Request, _res: Response, next: NextFunction): void => {
    const result = schema.safeParse(req.body);
    if (!result.success) {
      const message = result.error.issues[0]?.message ?? "Validation failed";
      throw new ValidationError(message);
    }
    req.body = result.data;
    next();
  };
}
