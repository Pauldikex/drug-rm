import { Router, type CookieOptions } from "express";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import { Profile } from "../models/Profile";
import { requireAuth } from "../middleware/auth";
import { loginSchema, registerSchema, validate } from "../lib/validations";
import { ConflictError, AuthError } from "../lib/errors";

const router = Router();
const JWT_SECRET = process.env.JWT_SECRET || "dev-secret-change-in-production";

const COOKIE_OPTIONS: CookieOptions = {
  httpOnly: true,
  sameSite: "lax",
  secure: process.env.NODE_ENV === "production",
  path: "/",
  maxAge: 60 * 60 * 24 * 7 * 1000, // 7 days
};

function generateToken(user: { id: string; email: string; role: string; name: string }): string {
  return jwt.sign(
    { id: user.id, email: user.email, role: user.role, name: user.name },
    JWT_SECRET,
    { expiresIn: "7d" }
  );
}

function setAuthCookie(res: { cookie: (name: string, value: string, options: CookieOptions) => void }, token: string) {
  res.cookie("auth-token", token, COOKIE_OPTIONS);
}

function clearAuthCookie(res: { clearCookie: (name: string, options: CookieOptions) => void }) {
  res.clearCookie("auth-token", COOKIE_OPTIONS);
}

// POST /api/auth/register
router.post("/register", validate(registerSchema), async (req, res) => {
  const { email, name, role } = req.body;

  // Email is already lowercased by the Zod transform in registerSchema
  const existing = await Profile.findOne({ email });
  if (existing) {
    throw new ConflictError("An account with this email already exists");
  }

  const passwordHash = await bcrypt.hash(req.body.password, 12);

  const user = await Profile.create({
    email,
    name,
    passwordHash,
    role: role ?? "pharmacist",
  });

  const token = generateToken({
    id: user._id.toString(),
    email: user.email,
    role: user.role,
    name: user.name,
  });

  setAuthCookie(res, token);

  res.status(201).json({
    message: "Account created successfully!",
    user: {
      id: user._id.toString(),
      email: user.email,
      name: user.name,
      role: user.role,
    },
  });
});

// POST /api/auth/login
router.post("/login", validate(loginSchema), async (req, res) => {
  const { email, password } = req.body;

  // Email is already lowercased by the Zod transform in loginSchema
  const user = await Profile.findOne({ email });
  if (!user) {
    throw new AuthError("Invalid email or password");
  }

  const valid = await bcrypt.compare(password, user.passwordHash);
  if (!valid) {
    throw new AuthError("Invalid email or password");
  }

  const token = generateToken({
    id: user._id.toString(),
    email: user.email,
    role: user.role,
    name: user.name,
  });

  setAuthCookie(res, token);

  res.json({
    message: "Signed in successfully!",      user: {
        id: user._id.toString(),
        email: user.email,
        name: user.name,
        role: user.role,
      },
  });
});

// POST /api/auth/logout
router.post("/logout", (_req, res) => {
  clearAuthCookie(res);
  res.json({ message: "Logged out successfully" });
});

// GET /api/auth/me
router.get("/me", requireAuth, (req, res) => {
  res.json({ user: req.user });
});

export default router;
