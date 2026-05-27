// Load .env FIRST before any local imports
import "dotenv/config";

import express, { Request, Response } from "express";
import cors from "cors";
import cookieParser from "cookie-parser";

import authRoutes from "./routes/auth";
import customerRoutes from "./routes/customers";
import inventoryRoutes from "./routes/inventory";
import prescriptionRoutes from "./routes/prescriptions";
import salesRoutes from "./routes/sales";
import taxRoutes from "./routes/taxes";
import supplierRoutes from "./routes/suppliers";
import purchaseOrderRoutes from "./routes/purchase-orders";
import { logError } from "./lib/errors";
import { connectDB } from "./lib/database";

// ── Global process-level error handlers ─────────────────────────
// These catch ANY error that escapes Express's error handling.
process.on("unhandledRejection", (reason: unknown) => {
  logError(reason instanceof Error ? reason : new Error(String(reason)));
  console.error("UNHANDLED REJECTION! The server may be unstable.");
});

process.on("uncaughtException", (err: Error) => {
  logError(err);
  console.error("UNCAUGHT EXCEPTION! Shutting down.");
  process.exit(1);
});

const app = express();
const PORT = process.env.PORT || 9090;

// Middleware
app.use(
  cors({
    origin:
      process.env.NODE_ENV === "production"
        ? process.env.FRONTEND_URL
        : "http://localhost:5173",
    credentials: true,
  })
);
app.use(express.json());
app.use(cookieParser());

// API Routes
app.use("/api/auth", authRoutes);
app.use("/api/customers", customerRoutes);
app.use("/api/inventory", inventoryRoutes);
app.use("/api/prescriptions", prescriptionRoutes);
app.use("/api/sales", salesRoutes);
app.use("/api/taxes", taxRoutes);
app.use("/api/suppliers", supplierRoutes);
app.use("/api/purchase-orders", purchaseOrderRoutes);

// Health check
app.get("/api/health", (_req: Request, res: Response) => {
  res.json({ status: "ok", timestamp: new Date().toISOString() });
});

// Minimal error handler — just converts errors to JSON so frontend doesn't get HTML
app.use((err: any, _req: Request, res: Response, _next: any) => {
  const status = err.statusCode || 500;
  if (!res.headersSent) res.status(status).json({ message: err.message || "Internal server error" });
});

// Connect to MongoDB, then start listening
connectDB()
  .then(() => {
    app.listen(PORT, () => {
      console.log(`Server running on http://localhost:${PORT}`);
    });
  })
  .catch((err) => {
    logError(err);
    console.error("Failed to connect to MongoDB, exiting:", err.message);
    process.exit(1);
  });
