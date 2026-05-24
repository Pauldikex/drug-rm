import { Router } from "express";
import { requireAuth } from "../middleware/auth";
import { Prescription } from "../models/Prescription";
const router = Router();
router.use(requireAuth);

router.get("/", async (req, res) => {
  try {
    const page = parseInt(req.query.page as string) || 1;
    const limit = parseInt(req.query.limit as string) || 20;
    const skip = (page - 1) * limit;
    const status = req.query.status as string;

    const filter: Record<string, unknown> = {};
    if (status) filter.status = status;

    const [prescriptions, total] = await Promise.all([
      Prescription.find(filter)
        .populate("customerId", "name phone")
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(limit)
        .lean(),
      Prescription.countDocuments(filter),
    ]);

    res.json({ prescriptions, total, page, totalPages: Math.ceil(total / limit) });
  } catch (error) {
    console.error("Get prescriptions error:", error);
    res.status(500).json({ message: "Internal server error" });
  }
});

router.post("/", async (req, res) => {
  try {
    const { customer_id, doctor_name, diagnosis, notes, items, expiry_date } = req.body;

    if (!customer_id || !doctor_name) {
      res.status(400).json({ message: "Customer ID and doctor name are required" });
      return;
    }

    const prescription = await Prescription.create({
      customerId: customer_id,
      doctorName: doctor_name,
      diagnosis,
      notes,
      items: items || [],
      expiryDate: expiry_date ? new Date(expiry_date) : undefined,
      createdBy: req.user?.id,
    });

    const populated = await Prescription.findById(prescription._id)
      .populate("customerId", "name phone")
      .lean();

    res.status(201).json({ message: "Prescription created", prescription: populated });
  } catch (error) {
    console.error("Create prescription error:", error);
    res.status(500).json({ message: "Internal server error" });
  }
});

router.get("/:id", async (req, res) => {
  try {
    const prescription = await Prescription.findById(req.params.id)
      .populate("customerId", "name phone")
      .populate("items.drugId", "name sellingPrice")
      .lean();

    if (!prescription) {
      res.status(404).json({ message: "Prescription not found" });
      return;
    }
    res.json({ prescription });
  } catch {
    res.status(404).json({ message: "Prescription not found" });
  }
});

router.put("/:id", async (req, res) => {
  try {
    const update: Record<string, unknown> = {};
    const fields = ["doctorName", "diagnosis", "notes", "status", "items"];
    for (const field of fields) {
      if (req.body[field] !== undefined) update[field] = req.body[field];
    }
    if (req.body.expiryDate) update.expiryDate = new Date(req.body.expiryDate);

    const prescription = await Prescription.findByIdAndUpdate(req.params.id, update, {
      new: true,
      runValidators: true,
    })
      .populate("customerId", "name phone")
      .lean();

    if (!prescription) {
      res.status(404).json({ message: "Prescription not found" });
      return;
    }
    res.json({ message: "Prescription updated", prescription });
  } catch {
    res.status(404).json({ message: "Prescription not found" });
  }
});

export default router;
