import { Router } from "express";
import { requireAuth } from "../middleware/auth";
import { Customer } from "../models/Customer";
import { Prescription } from "../models/Prescription";
import { ActivityLog } from "../models/ActivityLog";
import { customerSchema, validate } from "../lib/validations";
import { NotFoundError, ValidationError } from "../lib/errors";
import { logActivity } from "../lib/activity";

const router = Router();
router.use(requireAuth);

// GET / — List customers with search & pagination
router.get("/", async (req, res) => {
  const page = Math.max(1, parseInt(req.query.page as string) || 1);
  const limit = Math.min(100, Math.max(1, parseInt(req.query.limit as string) || 20));
  const skip = (page - 1) * limit;
  const search = req.query.search as string;

  const filter: Record<string, unknown> = {};
  if (search?.trim()) {
    const escaped = search.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    filter.$or = [
      { name: { $regex: escaped, $options: "i" } },
      { phone: { $regex: escaped, $options: "i" } },
      { email: { $regex: escaped, $options: "i" } },
    ];
  }

  const [customers, total] = await Promise.all([
    Customer.find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit).lean(),
    Customer.countDocuments(filter),
  ]);

  res.json({ customers, total, page, totalPages: Math.ceil(total / limit) });
});

// GET /export — Export all customers as CSV
router.get("/export", async (req, res) => {
  const search = req.query.search as string;

  const filter: Record<string, unknown> = {};
  if (search?.trim()) {
    const escaped = search.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    filter.$or = [
      { name: { $regex: escaped, $options: "i" } },
      { phone: { $regex: escaped, $options: "i" } },
      { email: { $regex: escaped, $options: "i" } },
    ];
  }

  const customers = await Customer.find(filter).sort({ createdAt: -1 }).lean();

  const headers = "Name,Phone,Email,Address,Date of Birth,Allergies,Notes,Loyalty Points,Created At\n";
  const rows = customers
    .map((c) => {
      const escape = (val: string) => `"${(val || "").replace(/"/g, '""')}"`;
      return [
        escape(c.name),
        escape(c.phone || ""),
        escape(c.email || ""),
        escape(c.address || ""),
        escape(c.dateOfBirth ? new Date(c.dateOfBirth).toISOString().split("T")[0] : ""),
        escape(c.allergies || ""),
        escape(c.notes || ""),
        String(c.loyaltyPoints ?? 0),
        escape(c.createdAt ? new Date(c.createdAt).toISOString() : ""),
      ].join(",");
    })
    .join("\n");

  res.setHeader("Content-Type", "text/csv");
  res.setHeader("Content-Disposition", `attachment; filename="customers-${Date.now()}.csv"`);
  res.send(headers + rows);
});

// POST / — Create a customer
router.post("/", validate(customerSchema), async (req, res) => {
  const { name, phone, email, address, dateOfBirth, allergies, notes } = req.body;

  const customer = await Customer.create({
    name,
    phone: phone || undefined,
    email: email || undefined,
    address: address || undefined,
    dateOfBirth: dateOfBirth ? new Date(dateOfBirth) : undefined,
    allergies: allergies || undefined,
    notes: notes || undefined,
    createdBy: req.user?.id,
  });

  await logActivity({
    userId: req.user?.id,
    action: "create",
    entityType: "customer",
    entityId: String(customer._id),
    details: { name },
  });

  res.status(201).json({ message: "Customer created", customer });
});

// GET /:id — Get a single customer
router.get("/:id", async (req, res) => {
  const customer = await Customer.findById(req.params.id).lean();
  if (!customer) throw new NotFoundError("Customer not found");
  res.json({ customer });
});

// GET /:id/prescriptions — Get prescription history for a customer
router.get("/:id/prescriptions", async (req, res) => {
  const customer = await Customer.findById(req.params.id).lean();
  if (!customer) throw new NotFoundError("Customer not found");

  const prescriptions = await Prescription.find({ customerId: req.params.id })
    .populate("items.drugId", "name")
    .sort({ createdAt: -1 })
    .lean();

  res.json({ prescriptions });
});

// PUT /:id — Update a customer
router.put("/:id", validate(customerSchema), async (req, res) => {
  const { name, phone, email, address, dateOfBirth, allergies, notes } = req.body;

  const update: Record<string, unknown> = {
    ...(name !== undefined && { name }),
    ...(phone !== undefined && { phone: phone || undefined }),
    ...(email !== undefined && { email: email || undefined }),
    ...(address !== undefined && { address: address || undefined }),
    ...(allergies !== undefined && { allergies: allergies || undefined }),
    ...(notes !== undefined && { notes: notes || undefined }),
  };
  if (dateOfBirth !== undefined) {
    update.dateOfBirth = dateOfBirth ? new Date(dateOfBirth) : undefined;
  }

  const customer = await Customer.findByIdAndUpdate(req.params.id, update, {
    new: true,
    runValidators: true,
  }).lean();

  if (!customer) throw new NotFoundError("Customer not found");

  await logActivity({
    userId: req.user?.id,
    action: "update",
    entityType: "customer",
    entityId: req.params.id as string,
    details: { name },
  });

  res.json({ message: "Customer updated", customer });
});

// PATCH /:id/points — Adjust loyalty points
router.patch("/:id/points", async (req, res) => {
  const { points, reason } = req.body;

  if (typeof points !== "number" || !Number.isInteger(points)) {
    throw new ValidationError("Points must be an integer");
  }

  const customer = await Customer.findById(req.params.id);
  if (!customer) throw new NotFoundError("Customer not found");

  customer.loyaltyPoints = Math.max(0, (customer.loyaltyPoints || 0) + points);
  await customer.save();

  await logActivity({
    userId: req.user?.id,
    action: points >= 0 ? "points_added" : "points_deducted",
    entityType: "customer",
    entityId: req.params.id as string,
    details: { points, reason: reason || "Manual adjustment", newBalance: customer.loyaltyPoints },
  });

  res.json({ message: "Points updated", customer: customer.toObject() });
});

// GET /:id/points-history — Get loyalty points adjustment history
router.get("/:id/points-history", async (req, res) => {
  const customer = await Customer.findById(req.params.id).lean();
  if (!customer) throw new NotFoundError("Customer not found");

  const history = await ActivityLog.find({
    entityType: "customer",
    entityId: req.params.id as string,
    action: { $in: ["points_added", "points_deducted"] },
  })
    .sort({ createdAt: -1 })
    .lean();

  const entries = history.map((entry) => ({
    _id: String(entry._id),
    action: entry.action as "points_added" | "points_deducted",
    points: (entry.details?.points as number) ?? 0,
    reason: (entry.details?.reason as string) ?? "",
    newBalance: (entry.details?.newBalance as number) ?? 0,
    createdAt: entry.createdAt,
  }));

  res.json({ history: entries });
});

// DELETE /:id — Delete a customer
router.delete("/:id", async (req, res) => {
  const customer = await Customer.findByIdAndDelete(req.params.id).lean();
  if (!customer) throw new NotFoundError("Customer not found");

  await logActivity({
    userId: req.user?.id,
    action: "delete",
    entityType: "customer",
    entityId: req.params.id as string,
    details: { name: customer.name },
  });

  res.json({ message: "Customer deleted" });
});

export default router;
