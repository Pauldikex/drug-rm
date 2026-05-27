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
  try {
    const page = Math.max(1, parseInt(req.query.page as string) || 1);
    const limit = Math.min(100, Math.max(1, parseInt(req.query.limit as string) || 20));
    const skip = (page - 1) * limit;
    const search = (req.query.search as string)?.trim();
    const category = req.query.category as string;
    const sortBy = (req.query.sortBy as string) || "name";
    const sortOrder = (req.query.sortOrder as string) === "desc" ? -1 : 1;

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

    // Build sort object from allowed fields
    const sortObj: Record<string, 1 | -1> = {};
    const allowedSortFields = ["name", "stockQuantity", "purchasePrice", "sellingPrice"];
    if (allowedSortFields.includes(sortBy)) {
      sortObj[sortBy] = sortOrder as 1 | -1;
    } else {
      sortObj["name"] = 1;
    }

    const [drugs, total] = await Promise.all([
      Drug.find(filter).sort(sortObj).skip(skip).limit(limit).lean(),
      Drug.countDocuments(filter),
    ]);

    res.json({ drugs, total, page, totalPages: Math.ceil(total / limit) });
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    console.error("Error fetching drugs:", msg);
    res.status(500).json({ message: "Failed to fetch drugs", error: msg });
  }
});

// ── GET /categories ── Get distinct categories ──────────────────
router.get("/categories", async (_req: Request, res: Response) => {
  try {
    const categories = await Drug.distinct("category", {
      isActive: true,
      category: { $ne: "", $exists: true },
    });
    res.json({ categories });
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    console.error("Error fetching categories:", msg);
    res.status(500).json({ message: "Failed to fetch categories", error: msg });
  }
});

// ── GET /export ── CSV export ───────────────────────────────────
router.get("/export", async (req: Request, res: Response) => {
  try {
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
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    console.error("Error exporting CSV:", msg);
    res.status(500).json({ message: "Failed to export CSV", error: msg });
  }
});

function escapeCsv(val: string): string {
  if (val.includes(",") || val.includes('"') || val.includes("\n")) {
    return `"${val.replace(/"/g, '""')}"`;
  }
  return val;
}

// ── GET /low-stock ── Low stock alerts ──────────────────────────
router.get("/low-stock", async (_req: Request, res: Response) => {
  try {
    const drugs = await Drug.find({
      isActive: true,
      $expr: { $lte: ["$stockQuantity", "$minStockLevel"] },
    })
      .sort({ stockQuantity: 1 })
      .lean();

    res.json({ drugs, total: drugs.length });
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    console.error("Error fetching low stock:", msg);
    res.status(500).json({ message: "Failed to fetch low stock alerts", error: msg });
  }
});

// ── GET /expiring ── Expiring within 30 days ────────────────────
router.get("/expiring", async (_req: Request, res: Response) => {
  try {
    const thirtyDaysFromNow = new Date();
    thirtyDaysFromNow.setDate(thirtyDaysFromNow.getDate() + 30);

    const drugs = await Drug.find({
      isActive: true,
      expiryDate: {
        $gte: new Date(), // today onwards
        $lte: thirtyDaysFromNow,
      },
    })
      .sort({ expiryDate: 1 })
      .select("name strength expiryDate batchNumber location") // add useful fields
      .lean();

    res.json({ drugs, total: drugs.length });
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    res.status(500).json({ message: "Server error", error: msg });
  }
});
// ── GET /alerts ── Combined low stock + expiring alerts ──────────
// ── GET /alerts ──
router.get("/alerts", async (_req: Request, res: Response) => {
  try {
    const now = new Date();
    const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());

    const thirtyDaysLater = new Date(today);
    thirtyDaysLater.setDate(thirtyDaysLater.getDate() + 30);
    thirtyDaysLater.setHours(23, 59, 59, 999);

    const [lowStock, expiring] = await Promise.all([
      // Low Stock
      Drug.find({
        isActive: true,
        minStockLevel: { $exists: true, $ne: null },
        $expr: { $lte: ["$stockQuantity", "$minStockLevel"] },
      })
        .select("name stockQuantity minStockLevel unit category")
        .sort({ stockQuantity: 1 })
        .lean(),

      // Expiring Soon
      Drug.find({
        isActive: true,
        expiryDate: {
          $gte: today,
          $lte: thirtyDaysLater,
        },
      })
        .select("name strength expiryDate unit batchNumber location")
        .sort({ expiryDate: 1 })
        .lean(),
    ]);

    res.json({
      lowStock: { drugs: lowStock, total: lowStock.length },
      expiring: {
        drugs: expiring,
        total: expiring.length,
        dateRange: {
          from: today.toISOString().split("T")[0],
          to: thirtyDaysLater.toISOString().split("T")[0],
        },
      },
    });
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    console.error("Error fetching alerts:", msg);
    res.status(500).json({
      message: "Failed to fetch alerts",
      error: msg,
    });
  }
});

// ── GET /dashboard ──
router.get("/dashboard", async (_req: Request, res: Response) => {
  try {
    const now = new Date();
    const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());

    const thirtyDaysLater = new Date(today);
    thirtyDaysLater.setDate(thirtyDaysLater.getDate() + 30);
    thirtyDaysLater.setHours(23, 59, 59, 999);

    const [totalDrugs, lowStockCount, expiringCount, categories] = await Promise.all([
      Drug.countDocuments({ isActive: true }),

      // Low Stock Count - Improved query
      Drug.countDocuments({
        isActive: true,
        minStockLevel: { $exists: true, $ne: null },
        $expr: { $lte: ["$stockQuantity", "$minStockLevel"] },
      }),

      // Expiring Count
      Drug.countDocuments({
        isActive: true,
        expiryDate: {
          $gte: today,
          $lte: thirtyDaysLater,
        },
      }),

      Drug.distinct("category", {
        isActive: true,
        category: { $exists: true, $nin: [null, ""] },
      }),
    ]);

    res.json({
      totalDrugs,
      lowStockCount,
      expiringCount,
      categoriesCount: categories.length,
    });
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    console.error("Error fetching dashboard:", msg);
    res.status(500).json({
      message: "Failed to fetch dashboard stats",
      error: msg,
    });
  }
});

// ── GET /valuation ── Inventory stock valuation ───────────────────
router.get("/valuation", async (_req: Request, res: Response) => {
  try {
    const drugs = await Drug.find({ isActive: true })
      .select("purchasePrice sellingPrice stockQuantity")
      .lean();

    let totalCostValue = 0;
    let totalRetailValue = 0;
    let totalItems = 0;

    for (const drug of drugs) {
      const qty = drug.stockQuantity || 0;
      totalCostValue += (drug.purchasePrice || 0) * qty;
      totalRetailValue += (drug.sellingPrice || 0) * qty;
      totalItems += qty;
    }

    res.json({
      totalCostValue: Math.round(totalCostValue * 100) / 100,
      totalRetailValue: Math.round(totalRetailValue * 100) / 100,
      potentialProfit: Math.round((totalRetailValue - totalCostValue) * 100) / 100,
      totalItems,
      drugCount: drugs.length,
    });
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    console.error("Error fetching valuation:", msg);
    res.status(500).json({ message: "Failed to fetch inventory valuation", error: msg });
  }
});

// ── GET /:id ── Get single drug ─────────────────────────────────
router.get("/:id", async (req: Request, res: Response) => {
  try {
    const drug = await Drug.findById(req.params.id).lean();
    if (!drug) throw new NotFoundError("Drug not found");
    res.json({ drug });
  } catch (error) {
    if (error instanceof NotFoundError) throw error;
    const msg = error instanceof Error ? error.message : String(error);
    console.error("Error fetching drug:", msg);
    res.status(500).json({ message: "Failed to fetch drug", error: msg });
  }
});

// ── POST / ── Create drug ───────────────────────────────────────
router.post("/", validate(drugSchema), async (req: Request, res: Response) => {
  try {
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
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    console.error("Error creating drug:", msg);
    res.status(500).json({ message: "Failed to create drug", error: msg });
  }
});

// ── PUT /:id ── Update drug ─────────────────────────────────────
router.put("/:id", async (req: Request, res: Response) => {
  try {
    const id = req.params.id as string;
    const update: Record<string, unknown> = {};
    const fields: string[] = [
      "name", "genericName", "category", "manufacturer", "dosageForm",
      "strength", "unit", "purchasePrice", "sellingPrice", "stockQuantity",
      "minStockLevel", "isActive", "isTaxExempt",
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
  } catch (error) {
    if (error instanceof NotFoundError) throw error;
    const msg = error instanceof Error ? error.message : String(error);
    console.error("Error updating drug:", msg);
    res.status(500).json({ message: "Failed to update drug", error: msg });
  }
});

// ── DELETE /:id ── Soft-delete drug ─────────────────────────────
router.delete("/:id", async (req: Request, res: Response) => {
  try {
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
  } catch (error) {
    if (error instanceof NotFoundError) throw error;
    const msg = error instanceof Error ? error.message : String(error);
    console.error("Error deleting drug:", msg);
    res.status(500).json({ message: "Failed to delete drug", error: msg });
  }
});

export default router;
