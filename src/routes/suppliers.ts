import { Router, type Request, type Response } from "express";
import { requireAuth } from "../middleware/auth";
import { Supplier, type ISuppliedDrug } from "../models/Supplier";
import { Drug } from "../models/Drug";
import { NotFoundError, ValidationError } from "../lib/errors";
import { logActivity } from "../lib/activity";

const router = Router();
router.use(requireAuth);

// Helper: escape regex characters
function escapeRegex(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

// ── GET / — List suppliers (paginated, searchable) ──────────────
router.get("/", async (req: Request, res: Response) => {
  try {
    const page = Math.max(1, parseInt(req.query.page as string) || 1);
    const limit = Math.min(100, Math.max(1, parseInt(req.query.limit as string) || 20));
    const skip = (page - 1) * limit;
    const search = (req.query.search as string)?.trim();

    const filter: Record<string, unknown> = { isActive: true };
    if (search) {
      const escaped = escapeRegex(search);
      filter.$or = [
        { name: { $regex: escaped, $options: "i" } },
        { contactPerson: { $regex: escaped, $options: "i" } },
        { email: { $regex: escaped, $options: "i" } },
        { phone: { $regex: escaped, $options: "i" } },
      ];
    }

    const [suppliers, total] = await Promise.all([
      Supplier.find(filter).sort({ name: 1 }).skip(skip).limit(limit).lean(),
      Supplier.countDocuments(filter),
    ]);

    res.json({ suppliers, total, page, totalPages: Math.ceil(total / limit) });
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    console.error("Error fetching suppliers:", msg);
    res.status(500).json({ message: "Failed to fetch suppliers", error: msg });
  }
});

// ── GET /all — Get all suppliers (for dropdowns) ────────────────
router.get("/all", async (_req: Request, res: Response) => {
  try {
    const suppliers = await Supplier.find({ isActive: true })
      .select("name phone email leadTimeDays")
      .sort({ name: 1 })
      .lean();
    res.json({ suppliers });
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    console.error("Error fetching all suppliers:", msg);
    res.status(500).json({ message: "Failed to fetch suppliers", error: msg });
  }
});

// ── GET /:id — Get single supplier with full details ────────────
router.get("/:id", async (req: Request, res: Response) => {
  try {
    const supplier = await Supplier.findById(req.params.id).lean();
    if (!supplier) throw new NotFoundError("Supplier not found");
    res.json({ supplier });
  } catch (error) {
    if (error instanceof NotFoundError) throw error;
    const msg = error instanceof Error ? error.message : String(error);
    console.error("Error fetching supplier:", msg);
    res.status(500).json({ message: "Failed to fetch supplier", error: msg });
  }
});

// ── POST / — Create supplier ────────────────────────────────────
router.post("/", async (req: Request, res: Response) => {
  try {
    const { name, contactPerson, email, phone, address, leadTimeDays, notes, suppliedDrugs } = req.body;

    if (!name?.trim()) {
      throw new ValidationError("Supplier name is required");
    }

    // Validate supplied drugs if provided
    if (suppliedDrugs?.length) {
      for (const drug of suppliedDrugs) {
        if (!drug.drugId || drug.price === undefined || drug.price < 0) {
          throw new ValidationError("Each supplied drug must have a drugId and a valid price");
        }
        const exists = await Drug.findById(drug.drugId);
        if (!exists) throw new NotFoundError(`Drug not found: ${drug.drugId}`);
      }
    }

    const supplier = await Supplier.create({
      name: name.trim(),
      contactPerson: contactPerson?.trim() || undefined,
      email: email?.trim() || undefined,
      phone: phone?.trim() || undefined,
      address: address?.trim() || undefined,
      leadTimeDays: leadTimeDays ?? 7,
      notes: notes?.trim() || undefined,
      suppliedDrugs: suppliedDrugs?.map((d: any) => ({
        drugId: d.drugId,
        drugName: d.drugName || "",
        price: d.price,
        isPreferred: d.isPreferred ?? false,
        minOrderQuantity: d.minOrderQuantity ?? 0,
      })) || [],
      createdBy: req.user?.id,
    });

    await logActivity({
      userId: req.user?.id,
      action: "CREATE",
      entityType: "supplier",
      entityId: String(supplier._id),
      details: { name: supplier.name },
    });

    res.status(201).json({ message: "Supplier created", supplier });
  } catch (error) {
    if (error instanceof NotFoundError || error instanceof ValidationError) {
      res.status(error.statusCode).json({ message: error.message });
      return;
    }
    const msg = error instanceof Error ? error.message : String(error);
    console.error("Error creating supplier:", msg);
    res.status(500).json({ message: "Failed to create supplier", error: msg });
  }
});

// ── PUT /:id — Update supplier ──────────────────────────────────
router.put("/:id", async (req: Request, res: Response) => {
  try {
    const id = req.params.id as string;
    const allowedFields = [
      "name", "contactPerson", "email", "phone", "address",
      "leadTimeDays", "notes", "isActive",
    ];

    const update: Record<string, unknown> = {};
    for (const field of allowedFields) {
      if (req.body[field] !== undefined) update[field] = req.body[field];
    }

    // Handle suppliedDrugs update
    if (req.body.suppliedDrugs !== undefined) {
      const drugs = req.body.suppliedDrugs as any[];
      for (const d of drugs) {
        if (!d.drugId || d.price === undefined || d.price < 0) {
          throw new ValidationError("Each supplied drug must have a drugId and a valid price");
        }
      }
      update.suppliedDrugs = drugs;
    }

    const supplier = await Supplier.findByIdAndUpdate(id, update, {
      new: true,
      runValidators: true,
    }).lean();

    if (!supplier) throw new NotFoundError("Supplier not found");

    await logActivity({
      userId: req.user?.id,
      action: "UPDATE",
      entityType: "supplier",
      entityId: id,
      details: { name: supplier.name },
    });

    res.json({ message: "Supplier updated", supplier });
  } catch (error) {
    if (error instanceof NotFoundError || error instanceof ValidationError) {
      res.status(error.statusCode).json({ message: error.message });
      return;
    }
    const msg = error instanceof Error ? error.message : String(error);
    console.error("Error updating supplier:", msg);
    res.status(500).json({ message: "Failed to update supplier", error: msg });
  }
});

// ── DELETE /:id — Soft-delete supplier ──────────────────────────
router.delete("/:id", async (req: Request, res: Response) => {
  try {
    const id = req.params.id as string;
    const supplier = await Supplier.findByIdAndUpdate(
      id,
      { isActive: false },
      { new: true }
    ).lean();

    if (!supplier) throw new NotFoundError("Supplier not found");

    await logActivity({
      userId: req.user?.id,
      action: "DELETE",
      entityType: "supplier",
      entityId: id,
      details: { name: supplier.name },
    });

    res.json({ message: "Supplier deleted" });
  } catch (error) {
    if (error instanceof NotFoundError) throw error;
    const msg = error instanceof Error ? error.message : String(error);
    console.error("Error deleting supplier:", msg);
    res.status(500).json({ message: "Failed to delete supplier", error: msg });
  }
});

// ── GET /:id/price-comparison — Compare prices for a drug ───────
router.get("/price-comparison/:drugId", async (req: Request, res: Response) => {
  try {
    const drugId = req.params.drugId;
    const drug = await Drug.findById(drugId).lean();
    if (!drug) throw new NotFoundError("Drug not found");

    const suppliers = await Supplier.find({
      isActive: true,
      "suppliedDrugs.drugId": drugId,
    })
      .select("name phone email leadTimeDays suppliedDrugs")
      .sort({ name: 1 })
      .lean();

    const prices = suppliers.map((s) => {
      const drugEntry = s.suppliedDrugs.find(
        (d) => String(d.drugId) === drugId
      );
      return {
        supplierId: s._id,
        supplierName: s.name,
        phone: s.phone,
        email: s.email,
        leadTimeDays: s.leadTimeDays,
        price: drugEntry?.price ?? 0,
        isPreferred: drugEntry?.isPreferred ?? false,
        minOrderQuantity: drugEntry?.minOrderQuantity ?? 0,
      };
    });

    // Sort by price ascending, preferred first
    prices.sort((a, b) => {
      if (a.isPreferred && !b.isPreferred) return -1;
      if (!a.isPreferred && b.isPreferred) return 1;
      return a.price - b.price;
    });

    res.json({
      drug: { _id: drug._id, name: drug.name, sellingPrice: drug.sellingPrice },
      suppliers: prices,
    });
  } catch (error) {
    if (error instanceof NotFoundError) throw error;
    const msg = error instanceof Error ? error.message : String(error);
    console.error("Error fetching price comparison:", msg);
    res.status(500).json({ message: "Failed to fetch price comparison", error: msg });
  }
});

export default router;
