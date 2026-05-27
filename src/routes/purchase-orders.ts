import { Router, type Request, type Response } from "express";
import { requireAuth } from "../middleware/auth";
import { PurchaseOrder } from "../models/PurchaseOrder";
import { Supplier } from "../models/Supplier";
import { Drug } from "../models/Drug";
import { NotFoundError, ValidationError } from "../lib/errors";
import { logActivity } from "../lib/activity";

const router = Router();
router.use(requireAuth);

// ── GET / — List purchase orders (paginated, filterable) ────────
router.get("/", async (req: Request, res: Response) => {
  try {
    const page = Math.max(1, parseInt(req.query.page as string) || 1);
    const limit = Math.min(100, Math.max(1, parseInt(req.query.limit as string) || 20));
    const skip = (page - 1) * limit;
    const status = req.query.status as string;
    const search = (req.query.search as string)?.trim();

    const filter: Record<string, unknown> = {};
    if (status && status !== "all") filter.status = status;
    if (search) {
      const escaped = search.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      filter.$or = [
        { poNumber: { $regex: escaped, $options: "i" } },
        { supplierName: { $regex: escaped, $options: "i" } },
      ];
    }

    const [orders, total] = await Promise.all([
      PurchaseOrder.find(filter)
        .populate("supplierId", "name phone email")
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(limit)
        .lean(),
      PurchaseOrder.countDocuments(filter),
    ]);

    res.json({ orders, total, page, totalPages: Math.ceil(total / limit) });
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    console.error("Error fetching purchase orders:", msg);
    res.status(500).json({ message: "Failed to fetch purchase orders", error: msg });
  }
});

// ── GET /summary — Dashboard summary (counts by status, total value) ─
router.get("/summary", async (_req: Request, res: Response) => {
  try {
    const results = await PurchaseOrder.aggregate([
      {
        $group: {
          _id: "$status",
          count: { $sum: 1 },
          totalValue: { $sum: "$total" },
        },
      },
    ]);

    const counts: Record<string, { count: number; totalValue: number }> = {
      draft: { count: 0, totalValue: 0 },
      pending: { count: 0, totalValue: 0 },
      approved: { count: 0, totalValue: 0 },
      ordered: { count: 0, totalValue: 0 },
      received: { count: 0, totalValue: 0 },
      cancelled: { count: 0, totalValue: 0 },
    };

    for (const r of results) {
      counts[r._id] = { count: r.count, totalValue: Math.round(r.totalValue * 100) / 100 };
    }

    // Fetch the 3 most recent non-received, non-cancelled orders
    const openOrders = await PurchaseOrder.find({
      status: { $in: ["pending", "approved", "ordered"] },
    })
      .populate("supplierId", "name")
      .sort({ createdAt: -1 })
      .limit(3)
      .lean();

    const totalOpenValue = openOrders.reduce((s, o) => s + o.total, 0);

    res.json({
      statusCounts: counts,
      openOrders: openOrders.map((o) => ({
        _id: o._id,
        poNumber: o.poNumber,
        supplierName: o.supplierName,
        total: o.total,
        status: o.status,
        itemCount: o.items.length,
        orderedDate: o.orderedDate,
        createdAt: o.createdAt,
      })),
      totalOpenOrders: openOrders.length,
      totalOpenValue: Math.round(totalOpenValue * 100) / 100,
    });
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    console.error("Error fetching purchase order summary:", msg);
    res.status(500).json({ message: "Failed to fetch PO summary", error: msg });
  }
});

// ── GET /auto-generate — Auto-generate POs from reorder points ──
router.get("/auto-generate", async (req: Request, res: Response) => {
  try {
    // Find all drugs below or at minStockLevel
    const lowStockDrugs = await Drug.find({
      isActive: true,
      $expr: { $lte: ["$stockQuantity", "$minStockLevel"] },
      minStockLevel: { $gt: 0 },
    })
      .select("name stockQuantity minStockLevel purchasePrice unit")
      .sort({ stockQuantity: 1 })
      .lean();

    if (lowStockDrugs.length === 0) {
      res.json({ suggestions: [], message: "All stock levels are healthy" });
      return;
    }

    // For each low stock drug, find the best supplier (preferred or cheapest)
    const suggestions: Array<{
      drugId: string;
      drugName: string;
      currentStock: number;
      minStockLevel: number;
      suggestedQuantity: number;
      supplierId: string | null;
      supplierName: string;
      unitPrice: number;
      totalPrice: number;
    }> = [];

    for (const drug of lowStockDrugs) {
      const restockQty = Math.max(
        drug.minStockLevel * 2 - drug.stockQuantity,
        drug.minStockLevel
      );

      // Find suppliers that supply this drug
      const suppliers = await Supplier.find({
        isActive: true,
        "suppliedDrugs.drugId": drug._id,
      })
        .select("name suppliedDrugs leadTimeDays")
        .lean();

      if (suppliers.length === 0) {
        // No supplier found — suggest with null supplier
        suggestions.push({
          drugId: String(drug._id),
          drugName: drug.name,
          currentStock: drug.stockQuantity,
          minStockLevel: drug.minStockLevel,
          suggestedQuantity: restockQty,
          supplierId: null,
          supplierName: "No supplier found",
          unitPrice: drug.purchasePrice,
          totalPrice: Math.round(drug.purchasePrice * restockQty * 100) / 100,
        });
        continue;
      }

      // Find best supplier: preferred first, then cheapest
      let bestSupplier = suppliers[0];
      let bestPrice = drug.purchasePrice;

      for (const s of suppliers) {
        const drugEntry = s.suppliedDrugs.find(
          (d) => String(d.drugId) === String(drug._id)
        );
        if (!drugEntry) continue;

        const isBetter =
          (drugEntry.isPreferred && !bestSupplier.suppliedDrugs.some(
            (d) => String(d.drugId) === String(drug._id) && d.isPreferred
          )) ||
          (drugEntry.price < bestPrice);

        if (isBetter) {
          bestSupplier = s;
          bestPrice = drugEntry.price;
        }
      }

      const drugEntry = bestSupplier.suppliedDrugs.find(
        (d) => String(d.drugId) === String(drug._id)
      );

      suggestions.push({
        drugId: String(drug._id),
        drugName: drug.name,
        currentStock: drug.stockQuantity,
        minStockLevel: drug.minStockLevel,
        suggestedQuantity: restockQty,
        supplierId: String(bestSupplier._id),
        supplierName: bestSupplier.name,
        unitPrice: drugEntry?.price ?? drug.purchasePrice,
        totalPrice: Math.round(
          (drugEntry?.price ?? drug.purchasePrice) * restockQty * 100
        ) / 100,
      });
    }

    res.json({
      suggestions,
      totalItems: suggestions.length,
      estimatedTotal: Math.round(
        suggestions.reduce((s, item) => s + item.totalPrice, 0) * 100
      ) / 100,
      message: suggestions.length > 0
        ? `Found ${suggestions.length} item${suggestions.length !== 1 ? "s" : ""} to reorder`
        : "All stock levels are healthy",
    });
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    console.error("Error auto-generating POs:", msg);
    res.status(500).json({ message: "Failed to analyze stock", error: msg });
  }
});

// ── POST /create-from-suggestions — Create POs from suggestions ─
router.post("/create-from-suggestions", async (req: Request, res: Response) => {
  try {
    const { suggestions, notes } = req.body;

    if (!suggestions?.length) {
      throw new ValidationError("At least one suggestion is required");
    }

    // Group suggestions by supplier
    const bySupplier: Record<
      string,
      {
        supplierId: string;
        supplierName: string;
        items: Array<{
          drugId: string;
          drugName: string;
          quantity: number;
          unitPrice: number;
        }>;
      }
    > = {};

    for (const s of suggestions) {
      if (!s.supplierId) continue; // Skip items without a supplier
      if (!bySupplier[s.supplierId]) {
        bySupplier[s.supplierId] = {
          supplierId: s.supplierId,
          supplierName: s.supplierName,
          items: [],
        };
      }
      bySupplier[s.supplierId].items.push({
        drugId: s.drugId,
        drugName: s.drugName,
        quantity: s.suggestedQuantity,
        unitPrice: s.unitPrice,
      });
    }

    const createdOrders = [];
    const dateStr = new Date().toISOString().slice(0, 10).replace(/-/g, "");

    for (const key of Object.keys(bySupplier)) {
      const group = bySupplier[key];
      const poItems = group.items.map((item) => ({
        drugId: item.drugId,
        drugName: item.drugName,
        quantity: item.quantity,
        unitPrice: item.unitPrice,
        totalPrice: Math.round(item.unitPrice * item.quantity * 100) / 100,
        quantityReceived: 0,
      }));

      const subtotal = poItems.reduce((s, item) => s + item.totalPrice, 0);
      const total = Math.round(subtotal * 100) / 100;

      // Generate PO number
      const count = await PurchaseOrder.countDocuments();
      const poNumber = `PO-${dateStr}-${String(count + 1).padStart(4, "0")}`;

      const order = await PurchaseOrder.create({
        poNumber,
        supplierId: group.supplierId,
        supplierName: group.supplierName,
        items: poItems,
        subtotal,
        tax: 0,
        total,
        status: "draft",
        notes: notes || "Auto-generated from reorder point analysis",
        autoGenerated: true,
        createdBy: req.user?.id,
      });

      createdOrders.push(order);
    }

    await logActivity({
      userId: req.user?.id,
      action: "CREATE",
      entityType: "purchase_order",
      entityId: createdOrders.map((o) => String(o._id)).join(","),
      details: {
        count: createdOrders.length,
        total: createdOrders.reduce((s, o) => s + o.total, 0),
      },
    });

    res.status(201).json({
      message: `Created ${createdOrders.length} purchase order${createdOrders.length !== 1 ? "s" : ""}`,
      orders: createdOrders,
    });
  } catch (error) {
    if (error instanceof ValidationError) {
      res.status(error.statusCode).json({ message: error.message });
      return;
    }
    const msg = error instanceof Error ? error.message : String(error);
    console.error("Error creating POs from suggestions:", msg);
    res.status(500).json({ message: "Failed to create purchase orders", error: msg });
  }
});

// ── POST / — Create manual purchase order ───────────────────────
router.post("/", async (req: Request, res: Response) => {
  try {
    const { supplierId, items, notes } = req.body;

    if (!supplierId) throw new ValidationError("Supplier is required");
    if (!items?.length) throw new ValidationError("At least one item is required");

    const supplier = await Supplier.findById(supplierId).lean();
    if (!supplier) throw new NotFoundError("Supplier not found");

    const poItems = items.map((item: any) => {
      if (!item.drugId || !item.quantity || item.quantity < 1) {
        throw new ValidationError("Each item must have a drugId and quantity of at least 1");
      }
      const unitPrice = item.unitPrice || 0;
      return {
        drugId: item.drugId,
        drugName: item.drugName || "",
        quantity: item.quantity,
        unitPrice,
        totalPrice: Math.round(unitPrice * item.quantity * 100) / 100,
        quantityReceived: 0,
      };
    });

    const subtotal = poItems.reduce((s: number, item: any) => s + item.totalPrice, 0);
    const tax = req.body.tax || 0;
    const total = Math.round((subtotal + tax) * 100) / 100;

    // Generate PO number
    const dateStr = new Date().toISOString().slice(0, 10).replace(/-/g, "");
    const count = await PurchaseOrder.countDocuments();
    const poNumber = `PO-${dateStr}-${String(count + 1).padStart(4, "0")}`;

    const order = await PurchaseOrder.create({
      poNumber,
      supplierId,
      supplierName: supplier.name,
      items: poItems,
      subtotal,
      tax,
      total,
      status: "draft",
      notes: notes || undefined,
      autoGenerated: false,
      createdBy: req.user?.id,
    });

    await logActivity({
      userId: req.user?.id,
      action: "CREATE",
      entityType: "purchase_order",
      entityId: String(order._id),
      details: { poNumber, total, supplierName: supplier.name },
    });

    res.status(201).json({ message: "Purchase order created", order });
  } catch (error) {
    if (error instanceof NotFoundError || error instanceof ValidationError) {
      res.status(error.statusCode).json({ message: error.message });
      return;
    }
    const msg = error instanceof Error ? error.message : String(error);
    console.error("Error creating purchase order:", msg);
    res.status(500).json({ message: "Failed to create purchase order", error: msg });
  }
});

// ── GET /:id — Get single purchase order ────────────────────────
router.get("/:id", async (req: Request, res: Response) => {
  try {
    const order = await PurchaseOrder.findById(req.params.id)
      .populate("supplierId", "name phone email address")
      .populate("createdBy", "name")
      .lean();
    if (!order) throw new NotFoundError("Purchase order not found");
    res.json({ order });
  } catch (error) {
    if (error instanceof NotFoundError) throw error;
    const msg = error instanceof Error ? error.message : String(error);
    console.error("Error fetching purchase order:", msg);
    res.status(500).json({ message: "Failed to fetch purchase order", error: msg });
  }
});

// ── PUT /:id/status — Update PO status ──────────────────────────
router.put("/:id/status", async (req: Request, res: Response) => {
  try {
    const id = req.params.id as string;
    const { status, notes } = req.body;

    const validStatuses = ["draft", "pending", "approved", "ordered", "received", "cancelled"];
    if (!validStatuses.includes(status)) {
      throw new ValidationError(`Invalid status. Must be one of: ${validStatuses.join(", ")}`);
    }

    const update: Record<string, unknown> = { status };
    if (status === "ordered") update.orderedDate = new Date();
    if (status === "received") update.receivedDate = new Date();
    if (notes !== undefined) update.notes = notes;

    const order = await PurchaseOrder.findByIdAndUpdate(id, update, {
      new: true,
    }).lean();

    if (!order) throw new NotFoundError("Purchase order not found");

    // If received, update stock for each drug
    if (status === "received") {
      for (const item of order.items) {
        await Drug.findByIdAndUpdate(item.drugId, {
          $inc: { stockQuantity: item.quantity - item.quantityReceived },
        });
        // Update quantityReceived to match ordered quantity
        await PurchaseOrder.updateOne(
          { _id: id, "items.drugId": item.drugId },
          { $set: { "items.$.quantityReceived": item.quantity } }
        );
      }
    }

    await logActivity({
      userId: req.user?.id,
      action: "UPDATE",
      entityType: "purchase_order",
      entityId: id,
      details: { poNumber: order.poNumber, status, previousStatus: status },
    });

    res.json({ message: `Purchase order ${status}`, order });
  } catch (error) {
    if (error instanceof NotFoundError || error instanceof ValidationError) {
      res.status(error.statusCode).json({ message: error.message });
      return;
    }
    const msg = error instanceof Error ? error.message : String(error);
    console.error("Error updating PO status:", msg);
    res.status(500).json({ message: "Failed to update purchase order", error: msg });
  }
});

// ── PUT /:id — Update purchase order (draft only) ───────────────
router.put("/:id", async (req: Request, res: Response) => {
  try {
    const id = req.params.id as string;
    const existing = await PurchaseOrder.findById(id).lean();
    if (!existing) throw new NotFoundError("Purchase order not found");
    if (existing.status !== "draft") {
      throw new ValidationError("Only draft purchase orders can be edited");
    }

    const update: Record<string, unknown> = {};

    if (req.body.items) {
      const items = req.body.items.map((item: any) => {
        const unitPrice = item.unitPrice || 0;
        return {
          drugId: item.drugId,
          drugName: item.drugName || "",
          quantity: item.quantity,
          unitPrice,
          totalPrice: Math.round(unitPrice * item.quantity * 100) / 100,
          quantityReceived: 0,
        };
      });
      update.items = items;
      update.subtotal = items.reduce((s: number, i: any) => s + i.totalPrice, 0);
      update.tax = req.body.tax ?? existing.tax;
      update.total = Math.round((update.subtotal as number + (update.tax as number)) * 100) / 100;
    }

    if (req.body.notes !== undefined) update.notes = req.body.notes;

    const order = await PurchaseOrder.findByIdAndUpdate(id, update, {
      new: true,
      runValidators: true,
    }).lean();

    res.json({ message: "Purchase order updated", order });
  } catch (error) {
    if (error instanceof NotFoundError || error instanceof ValidationError) {
      res.status(error.statusCode).json({ message: error.message });
      return;
    }
    const msg = error instanceof Error ? error.message : String(error);
    console.error("Error updating purchase order:", msg);
    res.status(500).json({ message: "Failed to update purchase order", error: msg });
  }
});

// ── DELETE /:id — Delete purchase order (draft only) ────────────
router.delete("/:id", async (req: Request, res: Response) => {
  try {
    const id = req.params.id as string;
    const order = await PurchaseOrder.findById(id).lean();
    if (!order) throw new NotFoundError("Purchase order not found");
    if (order.status !== "draft") {
      throw new ValidationError("Only draft purchase orders can be deleted");
    }

    await PurchaseOrder.findByIdAndDelete(id);

    await logActivity({
      userId: req.user?.id,
      action: "DELETE",
      entityType: "purchase_order",
      entityId: id,
      details: { poNumber: order.poNumber },
    });

    res.json({ message: "Purchase order deleted" });
  } catch (error) {
    if (error instanceof NotFoundError || error instanceof ValidationError) {
      res.status(error.statusCode).json({ message: error.message });
      return;
    }
    const msg = error instanceof Error ? error.message : String(error);
    console.error("Error deleting purchase order:", msg);
    res.status(500).json({ message: "Failed to delete purchase order", error: msg });
  }
});

export default router;
