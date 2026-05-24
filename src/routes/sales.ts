import { Router } from "express";
import { requireAuth } from "../middleware/auth";
import { Sale } from "../models/Sale";
const router = Router();
router.use(requireAuth);

router.get("/", async (req, res) => {
  try {
    const page = parseInt(req.query.page as string) || 1;
    const limit = parseInt(req.query.limit as string) || 20;
    const skip = (page - 1) * limit;

    const [sales, total] = await Promise.all([
      Sale.find()
        .populate("customerId", "name phone")
        .populate("soldBy", "name")
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(limit)
        .lean(),
      Sale.countDocuments(),
    ]);

    res.json({ sales, total, page, totalPages: Math.ceil(total / limit) });
  } catch (error) {
    console.error("Get sales error:", error);
    res.status(500).json({ message: "Internal server error" });
  }
});

router.post("/", async (req, res) => {
  try {
    const { items, payment_method, customer_id, prescription_id, discount, tax } = req.body;

    if (!items?.length || !payment_method) {
      res.status(400).json({ message: "Items and payment method are required" });
      return;
    }

    // Generate invoice number
    const dateStr = new Date().toISOString().slice(0, 10).replace(/-/g, "");
    const count = await Sale.countDocuments({
      createdAt: { $gte: new Date(new Date().setHours(0, 0, 0, 0)) },
    });
    const invoiceNumber = `INV-${dateStr}-${String(count + 1).padStart(4, "0")}`;

    const subtotal = items.reduce(
      (sum: number, item: { quantity: number; unitPrice: number }) =>
        sum + item.quantity * item.unitPrice,
      0
    );
    const disc = discount || 0;
    const taxAmount = tax || 0;
    const total = subtotal - disc + taxAmount;

    const sale = await Sale.create({
      invoiceNumber,
      customerId: customer_id || undefined,
      prescriptionId: prescription_id || undefined,
      subtotal,
      discount: disc,
      tax: taxAmount,
      total,
      paymentMethod: payment_method,
      items,
      soldBy: req.user?.id,
    });

    const populated = await Sale.findById(sale._id)
      .populate("customerId", "name phone")
      .populate("soldBy", "name")
      .lean();

    res.status(201).json({ message: "Sale completed", sale: populated });
  } catch (error) {
    console.error("Create sale error:", error);
    res.status(500).json({ message: "Internal server error" });
  }
});

router.get("/today", async (_req, res) => {
  try {
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const tomorrow = new Date(today);
    tomorrow.setDate(tomorrow.getDate() + 1);

    const sales = await Sale.find({
      createdAt: { $gte: today, $lt: tomorrow },
    }).lean();

    const total_sales = sales.reduce((sum, s) => sum + s.total, 0);

    res.json({ total_sales, transaction_count: sales.length });
  } catch {
    res.status(500).json({ message: "Internal server error" });
  }
});

export default router;
