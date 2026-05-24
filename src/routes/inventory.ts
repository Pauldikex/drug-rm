import { Router, type Request, type Response } from "express";
import { requireAuth } from "../middleware/auth";
import { Drug } from "../models/Drug";
import { drugSchema, validate } from "../lib/validations";
import { NotFoundError } from "../lib/errors";
import { logActivity } from "../lib/activity";

const router = Router();
router.use(requireAuth);

// Helper: escape special regex characters in user-provided strings
function escapeRegex(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

// ── GET / ── List drugs (paginated, searchable, filterable) ─────
router.get("/", async (req: Request, res: Response) => {
  const page = Math.max(1, parseInt(req.query.page as string) || 1);
  const limit = Math.min(100, Math.max(1, parseInt(req.query.limit as string) || 20));
  const skip = (page - 1) * limit;
  const search = (req.query.search as string)?.trim();
  const category = req.query.category as string;

  const filter: Record<string, unknown> = { isActive: true };
  if (search) {
    const escaped = escapeRegex(search);
    filter.$or = [
      { name: { $regex: escaped, $options: "i" } },
      { genericName: { $regex: escaped, $options: "i" } },
      { manufacturer: { $regex: escaped, $options: "i" } },
      { category: { $regex: escaped, $options: "i" } },
    ];
  }
  if (category && category !== "all") {
    filter.category = category;
  }

  const [drugs, total] = await Promise.all([
    Drug.find(filter).sort({ name: 1 }).skip(skip).limit(limit).lean(),
    Drug.countDocuments(filter),
  ]);

  res.json({ drugs, total, page, totalPages: Math.ceil(total / limit) });
});

// ── GET /categories ── Get distinct categories ──────────────────
router.get("/categories", async (_req: Request, res: Response) => {
  const categories = await Drug.distinct("category", {
    isActive: true,
    category: { $ne: "", $exists: true },
  });
  res.json({ categories });
});

// ── GET /export ── CSV export ───────────────────────────────────
router.get("/export", async (req: Request, res: Response) => {
  const search = (req.query.search as string)?.trim();

  const filter: Record<string, unknown> = { isActive: true };
  if (search) {
    const escaped = escapeRegex(search);
    filter.$or = [
      { name: { $regex: escaped, $options: "i" } },
      { genericName: { $regex: escaped, $options: "i" } },
      { manufacturer: { $regex: escaped, $options: "i" } },
    ];
  }

  const drugs = await Drug.find(filter).sort({ name: 1 }).lean();

  const headers = [
    "Name", "Generic Name", "Category", "Manufacturer",
    "Dosage Form", "Strength", "Unit",
    "Purchase Price", "Selling Price",
    "Stock Quantity", "Min Stock Level",
    "Expiry Date", "Created At",
  ];

  const rows = drugs.map((d) => [
    escapeCsv(d.name),
    escapeCsv(d.genericName ?? ""),
    escapeCsv(d.category ?? ""),
    escapeCsv(d.manufacturer ?? ""),
    escapeCsv(d.dosageForm ?? ""),
    escapeCsv(d.strength ?? ""),
    escapeCsv(d.unit),
    d.purchasePrice.toString(),
    d.sellingPrice.toString(),
    d.stockQuantity.toString(),
    d.minStockLevel.toString(),
    d.expiryDate ? new Date(d.expiryDate).toISOString().split("T")[0] : "",
    d.createdAt ? new Date(d.createdAt).toISOString().split("T")[0] : "",
  ]);

  const csv = [headers.join(","), ...rows.map((r) => r.join(","))].join("\n");

  res.setHeader("Content-Type", "text/csv");
  res.setHeader("Content-Disposition", `attachment; filename="inventory-${Date.now()}.csv"`);
  res.send(csv);
});

function escapeCsv(val: string): string {
  if (val.includes(",") || val.includes('"') || val.includes("\n")) {
    return `"${val.replace(/"/g, '""')}"`;
  }
  return val;
}

// ── GET /low-stock ── Low stock alerts ──────────────────────────
router.get("/low-stock", async (_req: Request, res: Response) => {
  const drugs = await Drug.find({
    isActive: true,
    $expr: { $lte: ["$stockQuantity", "$minStockLevel"] },
  })
    .sort({ stockQuantity: 1 })
    .lean();

  res.json({ drugs, total: drugs.length });
});

// ── GET /expiring ── Expiring within 30 days ────────────────────
router.get("/expiring", async (_req: Request, res: Response) => {
  const thirtyDays = new Date();
  thirtyDays.setDate(thirtyDays.getDate() + 30);

  const drugs = await Drug.find({
    isActive: true,
    expiryDate: { $lte: thirtyDays, $gte: new Date() },
  })
    .sort({ expiryDate: 1 })
    .lean();

  res.json({ drugs, total: drugs.length });
});

// ── GET /:id ── Get single drug ─────────────────────────────────
router.get("/:id", async (req: Request, res: Response) => {
  const drug = await Drug.findById(req.params.id).lean();
  if (!drug) throw new NotFoundError("Drug not found");
  res.json({ drug });
});

// ── POST / ── Create drug ───────────────────────────────────────
router.post("/", validate(drugSchema), async (req: Request, res: Response) => {
  const data = req.body;

  const drug = await Drug.create({
    name: data.name,
    genericName: data.genericName || undefined,
    category: data.category || undefined,
    manufacturer: data.manufacturer || undefined,
    dosageForm: data.dosageForm || undefined,
    strength: data.strength || undefined,
    unit: data.unit || "tablet",
    purchasePrice: data.purchasePrice ?? 0,
    sellingPrice: data.sellingPrice,
    stockQuantity: data.stockQuantity ?? 0,
    minStockLevel: data.minStockLevel ?? 10,
    expiryDate: data.expiryDate ? new Date(data.expiryDate) : undefined,
    createdBy: req.user?.id,
  });

  await logActivity({
    userId: req.user?.id,
    action: "CREATE",
    entityType: "drug",
    entityId: String(drug._id),
    details: { name: drug.name },
  });

  res.status(201).json({ message: "Drug added", drug });
});

// ── PUT /:id ── Update drug ─────────────────────────────────────
router.put("/:id", async (req: Request, res: Response) => {
  const id = req.params.id as string;
  const update: Record<string, unknown> = {};
  const fields: string[] = [
    "name", "genericName", "category", "manufacturer", "dosageForm",
    "strength", "unit", "purchasePrice", "sellingPrice", "stockQuantity",
    "minStockLevel", "isActive",
  ];
  for (const field of fields) {
    if (req.body[field] !== undefined) update[field] = req.body[field];
  }
  if (req.body.expiryDate !== undefined) {
    update.expiryDate = req.body.expiryDate ? new Date(req.body.expiryDate) : undefined;
  }

  const drug = await Drug.findByIdAndUpdate(id, update, {
    new: true,
    runValidators: true,
  }).lean();

  if (!drug) throw new NotFoundError("Drug not found");

  await logActivity({
    userId: req.user?.id,
    action: "UPDATE",
    entityType: "drug",
    entityId: id,
    details: { name: drug.name },
  });

  res.json({ message: "Drug updated", drug });
});

// ── DELETE /:id ── Soft-delete drug ─────────────────────────────
router.delete("/:id", async (req: Request, res: Response) => {
  const id = req.params.id as string;
  const drug = await Drug.findByIdAndUpdate(
    id,
    { isActive: false },
    { new: true }
  ).lean();

  if (!drug) throw new NotFoundError("Drug not found");

  await logActivity({
    userId: req.user?.id,
    action: "DELETE",
    entityType: "drug",
    entityId: id,
    details: { name: drug.name },
  });

  res.json({ message: "Drug deleted" });
});

export default router;
