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
import { globalErrorHandler } from "./lib/errors";
import { connectDB } from "./lib/database";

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

// Health check
app.get("/api/health", (_req: Request, res: Response) => {
  res.json({ status: "ok", timestamp: new Date().toISOString() });
});

// Global error handler (must be registered after all routes)
app.use(globalErrorHandler);

// Connect to MongoDB, then start listening
connectDB()
  .then(() => {
    app.listen(PORT, () => {
      console.log(`Server running on http://localhost:${PORT}`);
    });
  })
  .catch((err) => {
    console.error("Failed to connect to MongoDB, exiting:", err.message);
    process.exit(1);
  });
