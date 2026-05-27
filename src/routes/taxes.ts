import { Router, type Request, type Response } from "express";
import { requireAuth } from "../middleware/auth";
import { TaxConfig } from "../models/TaxConfig";
import { NotFoundError } from "../lib/errors";

const router = Router();
router.use(requireAuth);

// GET / — List all tax configs
router.get("/", async (_req: Request, res: Response) => {
  try {
    const taxes = await TaxConfig.find().sort({ createdAt: 1 }).lean();
    res.json({ taxes });
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    console.error("Error fetching taxes:", msg);
    res.status(500).json({ message: "Failed to fetch taxes", error: msg });
  }
});

// POST / — Create a tax config
router.post("/", async (req: Request, res: Response) => {
  try {
    const { name, rate } = req.body;
    if (!name?.trim()) {
      res.status(400).json({ message: "Tax name is required" });
      return;
    }
    if (rate == null || rate < 0 || rate > 100) {
      res.status(400).json({ message: "Rate must be between 0 and 100" });
      return;
    }

    // If setting this tax active, deactivate all others
    if (req.body.active) {
      await TaxConfig.updateMany({}, { active: false });
    }

    const tax = await TaxConfig.create({ name: name.trim(), rate, active: req.body.active ?? false });
    res.status(201).json({ message: "Tax created", tax });
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    console.error("Error creating tax:", msg);
    res.status(500).json({ message: "Failed to create tax", error: msg });
  }
});

// PUT /:id — Update a tax config
router.put("/:id", async (req: Request, res: Response) => {
  try {
    const id = req.params.id as string;
    const { name, rate, active } = req.body;

    // If activating this tax, deactivate all others
    if (active) {
      await TaxConfig.updateMany({}, { active: false });
    }

    const update: Record<string, unknown> = {};
    if (name !== undefined) update.name = name.trim();
    if (rate !== undefined) update.rate = rate;
    if (active !== undefined) update.active = active;

    const tax = await TaxConfig.findByIdAndUpdate(id, update, {
      new: true,
      runValidators: true,
    }).lean();

    if (!tax) throw new NotFoundError("Tax not found");
    res.json({ message: "Tax updated", tax });
  } catch (error) {
    if (error instanceof NotFoundError) {
      res.status(404).json({ message: error.message });
      return;
    }
    const msg = error instanceof Error ? error.message : String(error);
    console.error("Error updating tax:", msg);
    res.status(500).json({ message: "Failed to update tax", error: msg });
  }
});

// DELETE /:id — Delete a tax config
router.delete("/:id", async (req: Request, res: Response) => {
  try {
    const id = req.params.id as string;
    const tax = await TaxConfig.findByIdAndDelete(id).lean();
    if (!tax) throw new NotFoundError("Tax not found");
    res.json({ message: "Tax deleted" });
  } catch (error) {
    if (error instanceof NotFoundError) {
      res.status(404).json({ message: error.message });
      return;
    }
    const msg = error instanceof Error ? error.message : String(error);
    console.error("Error deleting tax:", msg);
    res.status(500).json({ message: "Failed to delete tax", error: msg });
  }
});

export default router;
