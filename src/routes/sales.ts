import { Router } from "express";
import { requireAuth } from "../middleware/auth";
import { Sale } from "../models/Sale";
import { Drug } from "../models/Drug";
import { Customer } from "../models/Customer";
import { Prescription } from "../models/Prescription";
import { NotFoundError, ValidationError } from "../lib/errors";
import { logActivity } from "../lib/activity";

const router = Router();
router.use(requireAuth);

// GET / — List sales with pagination & search
router.get("/", async (req, res) => {
  try {
    const page = parseInt(req.query.page as string) || 1;
    const limit = parseInt(req.query.limit as string) || 20;
    const skip = (page - 1) * limit;
    const search = req.query.search as string;

    let filter: Record<string, unknown> = {};
    if (search?.trim()) {
      const escaped = search.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      filter.$or = [
        { invoiceNumber: { $regex: escaped, $options: "i" } },
      ];
    }
    if (req.query.customer_id) {
      filter.customerId = req.query.customer_id;
    }
    if (req.query.payment_method) {
      filter.paymentMethod = req.query.payment_method;
    }
    if (req.query.payment_status) {
      filter.paymentStatus = req.query.payment_status;
    }
    if (req.query.date_from || req.query.date_to) {
      const dateFilter: Record<string, Date> = {};
      if (req.query.date_from) {
        dateFilter.$gte = new Date(req.query.date_from as string);
      }
      if (req.query.date_to) {
        const end = new Date(req.query.date_to as string);
        end.setHours(23, 59, 59, 999);
        dateFilter.$lte = end;
      }
      filter.createdAt = dateFilter;
    }

    const [sales, total] = await Promise.all([
      Sale.find(filter)
        .populate("customerId", "name phone")
        .populate("soldBy", "name")
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(limit)
        .lean(),
      Sale.countDocuments(filter),
    ]);

    res.json({ sales, total, page, totalPages: Math.ceil(total / limit) });
  } catch (error) {
    console.error("Get sales error:", error);
    res.status(500).json({ message: "Internal server error" });
  }
});

// GET /daily-summary — Today's sales breakdown
// Uses UTC-based invoice number prefix (timezone-safe, avoids createdAt UTC/local mismatch)
router.get("/daily-summary", async (_req, res) => {
  try {
    const dateStr = new Date().toISOString().slice(0, 10).replace(/-/g, "");
    const sales = await Sale.find({
      invoiceNumber: { $regex: `^INV-${dateStr}-` },
    }).lean();

    const totalSales = sales.reduce((sum, s) => sum + s.total, 0);
    const totalTransactions = sales.length;
    const cashTotal = sales.filter((s) => s.paymentMethod === "cash").reduce((sum, s) => sum + s.total, 0);
    const cardTotal = sales.filter((s) => s.paymentMethod === "card").reduce((sum, s) => sum + s.total, 0);
    const insuranceTotal = sales.filter((s) => s.paymentMethod === "insurance").reduce((sum, s) => sum + s.total, 0);

    res.json({
      total_sales: totalSales,
      transaction_count: totalTransactions,
      cash_total: cashTotal,
      card_total: cardTotal,
      insurance_total: insuranceTotal,
      average_transaction: totalTransactions > 0 ? totalSales / totalTransactions : 0,
    });
  } catch (error) {
    console.error("Get daily summary error:", error);
    res.status(500).json({ message: "Internal server error" });
  }
});

// GET /today — Legacy endpoint for today's sales total
// Uses UTC-based invoice number prefix (timezone-safe)
router.get("/today", async (_req, res) => {
  try {
    const dateStr = new Date().toISOString().slice(0, 10).replace(/-/g, "");
    const sales = await Sale.find({
      invoiceNumber: { $regex: `^INV-${dateStr}-` },
    }).lean();

    const total_sales = sales.reduce((sum, s) => sum + s.total, 0);

    res.json({ total_sales, transaction_count: sales.length });
  } catch (error) {
    console.error("Get today's sales error:", error);
    const msg = error instanceof Error ? error.message : String(error);
    res.status(500).json({ message: "Internal server error", error: msg });
  }
});

// ── GET /reports ── Sales reports (daily, weekly, monthly) ──────────
router.get("/reports", async (req, res) => {
  try {
    const period = (req.query.period as string) || "daily";
    const dateFrom = req.query.date_from
      ? new Date(req.query.date_from as string)
      : new Date(new Date().setDate(new Date().getDate() - 30));
    const dateTo = req.query.date_to
      ? new Date(req.query.date_to as string)
      : new Date();
    dateTo.setHours(23, 59, 59, 999);

    // Date grouping pipeline
    let dateGroup: Record<string, unknown>;
    if (period === "weekly") {
      dateGroup = {
        year: { $isoWeekYear: "$createdAt" },
        week: { $isoWeek: "$createdAt" },
      };
    } else if (period === "monthly") {
      dateGroup = {
        year: { $year: "$createdAt" },
        month: { $month: "$createdAt" },
      };
    } else {
      // daily
      dateGroup = {
        year: { $year: "$createdAt" },
        month: { $month: "$createdAt" },
        day: { $dayOfMonth: "$createdAt" },
      };
    }

    const pipeline = [
      {
        $match: {
          createdAt: { $gte: dateFrom, $lte: dateTo },
          paymentStatus: { $ne: "refunded" },
        },
      },
      {
        $group: {
          _id: dateGroup,
          totalSales: { $sum: "$total" },
          transactionCount: { $sum: 1 },
          cashTotal: {
            $sum: { $cond: [{ $eq: ["$paymentMethod", "cash"] }, "$total", 0] },
          },
          cardTotal: {
            $sum: { $cond: [{ $eq: ["$paymentMethod", "card"] }, "$total", 0] },
          },
          insuranceTotal: {
            $sum: { $cond: [{ $eq: ["$paymentMethod", "insurance"] }, "$total", 0] },
          },
          avgTransaction: { $avg: "$total" },
        },
      },
      { $sort: { "_id.year": 1 as const, "_id.month": 1 as const, "_id.day": 1 as const } },
    ];

    const results = await Sale.aggregate(pipeline);

    // Format the results into a clean structure
    const formatted = results.map((r) => {
      let label: string;
      if (period === "weekly") {
        label = `${r._id.year}-W${String(r._id.week).padStart(2, "0")}`;
      } else if (period === "monthly") {
        const date = new Date(r._id.year, r._id.month - 1, 1);
        label = date.toLocaleDateString("en-US", { month: "short", year: "numeric" });
      } else {
        const date = new Date(r._id.year, r._id.month - 1, r._id.day);
        label = date.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
      }
      return {
        period: label,
        totalSales: Math.round(r.totalSales * 100) / 100,
        transactionCount: r.transactionCount,
        cashTotal: Math.round(r.cashTotal * 100) / 100,
        cardTotal: Math.round(r.cardTotal * 100) / 100,
        insuranceTotal: Math.round(r.insuranceTotal * 100) / 100,
        avgTransaction: Math.round(r.avgTransaction * 100) / 100,
      };
    });

    // Calculate summary
    const summary = {
      totalSales: formatted.reduce((s, r) => s + r.totalSales, 0),
      totalTransactions: formatted.reduce((s, r) => s + r.transactionCount, 0),
      avgTransaction: formatted.length > 0
        ? Math.round((formatted.reduce((s, r) => s + r.avgTransaction, 0) / formatted.length) * 100) / 100
        : 0,
    };

    res.json({ reports: formatted, summary, period, dateFrom, dateTo });
  } catch (error) {
    console.error("Get sales reports error:", error);
    res.status(500).json({ message: "Internal server error" });
  }
});

// ── GET /top-drugs ── Top selling drugs by revenue & quantity ──────
router.get("/top-drugs", async (req, res) => {
  try {
    const limit = Math.min(50, parseInt(req.query.limit as string) || 10);
    const dateFrom = req.query.date_from
      ? new Date(req.query.date_from as string)
      : new Date(new Date().setDate(new Date().getDate() - 30));
    const dateTo = req.query.date_to
      ? new Date(req.query.date_to as string)
      : new Date();
    dateTo.setHours(23, 59, 59, 999);

    const pipeline = [
      {
        $match: {
          createdAt: { $gte: dateFrom, $lte: dateTo },
          paymentStatus: { $ne: "refunded" },
        },
      },
      { $unwind: "$items" },
      {
        $group: {
          _id: "$items.drugId",
          drugName: { $first: "$items.drugName" },
          totalQuantity: { $sum: "$items.quantity" },
          totalRevenue: {
            $sum: { $multiply: ["$items.quantity", "$items.unitPrice"] },
          },
          saleCount: { $addToSet: "$_id" },
        },
      },
      {
        $project: {
          drugName: 1,
          totalQuantity: 1,
          totalRevenue: { $round: ["$totalRevenue", 2] },
          saleCount: { $size: "$saleCount" },
        },
      },
      { $sort: { totalRevenue: -1 as const } },
      { $limit: limit },
    ];

    const topDrugs = await Sale.aggregate(pipeline);

    const totalRevenue = topDrugs.reduce((s, d) => s + d.totalRevenue, 0);

    res.json({
      topDrugs: topDrugs.map((d, i) => ({
        rank: i + 1,
        drugId: d._id,
        drugName: d.drugName,
        totalQuantity: d.totalQuantity,
        totalRevenue: d.totalRevenue,
        saleCount: d.saleCount,
        percentage: totalRevenue > 0 ? Math.round((d.totalRevenue / totalRevenue) * 10000) / 100 : 0,
      })),
      totalRevenue: Math.round(totalRevenue * 100) / 100,
      dateFrom,
      dateTo,
    });
  } catch (error) {
    console.error("Get top drugs error:", error);
    res.status(500).json({ message: "Internal server error" });
  }
});

// ── GET /revenue ── Revenue analytics with trend data ──────────────
router.get("/revenue", async (req, res) => {
  try {
    const granularity = (req.query.granularity as string) || "daily";
    const dateFrom = req.query.date_from
      ? new Date(req.query.date_from as string)
      : new Date(new Date().setDate(new Date().getDate() - 90));
    const dateTo = req.query.date_to
      ? new Date(req.query.date_to as string)
      : new Date();
    dateTo.setHours(23, 59, 59, 999);

    // Determine date grouping
    let dateGroup: Record<string, unknown>;
    let sortFields: Record<string, 1 | -1>;
    if (granularity === "weekly") {
      dateGroup = {
        year: { $isoWeekYear: "$createdAt" },
        week: { $isoWeek: "$createdAt" },
      };
      sortFields = { "_id.year": 1, "_id.week": 1 };
    } else if (granularity === "monthly") {
      dateGroup = {
        year: { $year: "$createdAt" },
        month: { $month: "$createdAt" },
      };
      sortFields = { "_id.year": 1, "_id.month": 1 };
    } else {
      dateGroup = {
        year: { $year: "$createdAt" },
        month: { $month: "$createdAt" },
        day: { $dayOfMonth: "$createdAt" },
      };
      sortFields = { "_id.year": 1, "_id.month": 1, "_id.day": 1 };
    }

    const pipeline = [
      {
        $match: {
          createdAt: { $gte: dateFrom, $lte: dateTo },
          paymentStatus: { $ne: "refunded" },
        },
      },
      {
        $group: {
          _id: dateGroup,
          revenue: { $sum: "$total" },
          transactions: { $sum: 1 },
          discountTotal: { $sum: "$discount" },
          taxTotal: { $sum: "$tax" },
          costOfGoods: { $sum: { $sum: "$items.unitPrice" } }, // approximate
        },
      },
      { $sort: sortFields },
      {
        $project: {
          revenue: { $round: ["$revenue", 2] },
          transactions: 1,
          discountTotal: { $round: ["$discountTotal", 2] },
          taxTotal: { $round: ["$taxTotal", 2] },
        },
      },
    ];

    const trendData = await Sale.aggregate(pipeline);

    // Format the results
    const formatted = trendData.map((r) => {
      let label: string;
      if (granularity === "weekly") {
        label = `${r._id.year}-W${String(r._id.week).padStart(2, "0")}`;
      } else if (granularity === "monthly") {
        const date = new Date(r._id.year, r._id.month - 1, 1);
        label = date.toLocaleDateString("en-US", { month: "short", year: "numeric" });
      } else {
        const date = new Date(r._id.year, r._id.month - 1, r._id.day);
        label = date.toLocaleDateString("en-US", { month: "short", day: "numeric" });
      }
      return {
        period: label,
        revenue: r.revenue,
        transactions: r.transactions,
        discounts: r.discountTotal,
        taxes: r.taxTotal,
      };
    });

    // Compute totals and analytics
    const totalRevenue = formatted.reduce((s, r) => s + r.revenue, 0);
    const totalTransactions = formatted.reduce((s, r) => s + r.transactions, 0);
    const totalDiscounts = formatted.reduce((s, r) => s + r.discounts, 0);
    const totalTaxes = formatted.reduce((s, r) => s + r.taxes, 0);

    // Growth rate (compare last period to previous)
    let growthRate = 0;
    if (formatted.length >= 2) {
      const last = formatted[formatted.length - 1].revenue;
      const prev = formatted[formatted.length - 2].revenue;
      growthRate = prev > 0 ? Math.round(((last - prev) / prev) * 10000) / 100 : 0;
    }

    res.json({
      trend: formatted,
      summary: {
        totalRevenue: Math.round(totalRevenue * 100) / 100,
        totalTransactions,
        totalDiscounts: Math.round(totalDiscounts * 100) / 100,
        totalTaxes: Math.round(totalTaxes * 100) / 100,
        averageRevenue: formatted.length > 0
          ? Math.round((totalRevenue / formatted.length) * 100) / 100
          : 0,
        growthRate,
      },
      granularity,
      dateFrom,
      dateTo,
    });
  } catch (error) {
    console.error("Get revenue analytics error:", error);
    res.status(500).json({ message: "Internal server error" });
  }
});

// ── GET /profit ── Profit analysis (revenue vs cost) ─────────────
router.get("/profit", async (req, res) => {
  try {
    const period = (req.query.period as string) || "daily";
    const dateFrom = req.query.date_from
      ? new Date(req.query.date_from as string)
      : new Date(new Date().setDate(new Date().getDate() - 30));
    const dateTo = req.query.date_to
      ? new Date(req.query.date_to as string)
      : new Date();
    dateTo.setHours(23, 59, 59, 999);

    // Date grouping
    let dateGroup: Record<string, unknown>;
    if (period === "weekly") {
      dateGroup = {
        year: { $isoWeekYear: "$createdAt" },
        week: { $isoWeek: "$createdAt" },
      };
    } else if (period === "monthly") {
      dateGroup = {
        year: { $year: "$createdAt" },
        month: { $month: "$createdAt" },
      };
    } else {
      dateGroup = {
        year: { $year: "$createdAt" },
        month: { $month: "$createdAt" },
        day: { $dayOfMonth: "$createdAt" },
      };
    }

    const pipeline = [
      {
        $match: {
          createdAt: { $gte: dateFrom, $lte: dateTo },
          paymentStatus: { $ne: "refunded" },
        },
      },
      { $unwind: "$items" },
      {
        $group: {
          _id: dateGroup,
          totalRevenue: { $sum: { $multiply: ["$items.quantity", "$items.unitPrice"] } },
          totalCost: {
            $sum: { $multiply: ["$items.quantity", { $ifNull: ["$items.unitCost", 0] }] },
          },
          transactionCount: { $addToSet: "$_id" },
        },
      },
      {
        $project: {
          totalRevenue: { $round: ["$totalRevenue", 2] },
          totalCost: { $round: ["$totalCost", 2] },
          grossProfit: { $round: [{ $subtract: ["$totalRevenue", "$totalCost"] }, 2] },
          margin: {
            $cond: {
              if: { $gt: ["$totalRevenue", 0] },
              then: {
                $round: [
                  {
                    $multiply: [
                      { $divide: [{ $subtract: ["$totalRevenue", "$totalCost"] }, "$totalRevenue"] },
                      100,
                    ],
                  },
                  1,
                ],
              },
              else: 0,
            },
          },
          transactionCount: { $size: "$transactionCount" },
        },
      },
      { $sort: { "_id.year": 1 as const, "_id.month": 1 as const, "_id.day": 1 as const } },
    ];

    const results = await Sale.aggregate(pipeline);

    // Format results
    const formatted = results.map((r) => {
      let label: string;
      if (period === "weekly") {
        label = `${r._id.year}-W${String(r._id.week).padStart(2, "0")}`;
      } else if (period === "monthly") {
        const date = new Date(r._id.year, r._id.month - 1, 1);
        label = date.toLocaleDateString("en-US", { month: "short", year: "numeric" });
      } else {
        const date = new Date(r._id.year, r._id.month - 1, r._id.day);
        label = date.toLocaleDateString("en-US", { month: "short", day: "numeric" });
      }
      return {
        period: label,
        totalRevenue: r.totalRevenue,
        totalCost: r.totalCost,
        grossProfit: r.grossProfit,
        margin: r.margin,
        transactionCount: r.transactionCount,
      };
    });

    // Summary
    const totalRevenue = formatted.reduce((s, r) => s + r.totalRevenue, 0);
    const totalCost = formatted.reduce((s, r) => s + r.totalCost, 0);
    const grossProfit = totalRevenue - totalCost;
    const overallMargin = totalRevenue > 0 ? Math.round((grossProfit / totalRevenue) * 1000) / 10 : 0;
    const totalTransactions = formatted.reduce((s, r) => s + r.transactionCount, 0);

    res.json({
      profitData: formatted,
      summary: {
        totalRevenue: Math.round(totalRevenue * 100) / 100,
        totalCost: Math.round(totalCost * 100) / 100,
        grossProfit: Math.round(grossProfit * 100) / 100,
        overallMargin,
        totalTransactions,
      },
      period,
      dateFrom,
      dateTo,
    });
  } catch (error) {
    console.error("Get profit analysis error:", error);
    res.status(500).json({ message: "Internal server error" });
  }
});

// ── GET /profit/today ── Today's profit summary (timezone-safe via invoice prefix) ─
router.get("/profit/today", async (_req, res) => {
  try {
    const dateStr = new Date().toISOString().slice(0, 10).replace(/-/g, "");
    const sales = await Sale.find({
      invoiceNumber: { $regex: `^INV-${dateStr}-` },
    }).lean();

    let totalRevenue = 0;
    let totalCost = 0;
    let transactionCount = 0;
    let cashTotal = 0;
    let cardTotal = 0;
    let insuranceTotal = 0;

    for (const sale of sales) {
      transactionCount++;
      totalRevenue += sale.total;
      if (sale.paymentMethod === "cash") cashTotal += sale.total;
      else if (sale.paymentMethod === "card") cardTotal += sale.total;
      else if (sale.paymentMethod === "insurance") insuranceTotal += sale.total;

      for (const item of sale.items) {
        totalCost += (item.unitCost || 0) * item.quantity;
      }
    }

    totalRevenue = Math.round(totalRevenue * 100) / 100;
    totalCost = Math.round(totalCost * 100) / 100;
    const grossProfit = Math.round((totalRevenue - totalCost) * 100) / 100;
    const overallMargin = totalRevenue > 0 ? Math.round(((totalRevenue - totalCost) / totalRevenue) * 1000) / 10 : 0;

    res.json({
      totalRevenue,
      totalCost,
      grossProfit,
      overallMargin,
      transactionCount,
      cashTotal: Math.round(cashTotal * 100) / 100,
      cardTotal: Math.round(cardTotal * 100) / 100,
      insuranceTotal: Math.round(insuranceTotal * 100) / 100,
    });
  } catch (error) {
    console.error("Get today's profit error:", error);
    res.status(500).json({ message: "Internal server error" });
  }
});

// ── GET /profit-by-drug ── Top profit-generating drugs ────────────
router.get("/profit-by-drug", async (req, res) => {
  try {
    const limit = Math.min(50, parseInt(req.query.limit as string) || 20);
    const dateFrom = req.query.date_from
      ? new Date(req.query.date_from as string)
      : new Date(new Date().setDate(new Date().getDate() - 30));
    const dateTo = req.query.date_to
      ? new Date(req.query.date_to as string)
      : new Date();
    dateTo.setHours(23, 59, 59, 999);

    const pipeline = [
      {
        $match: {
          createdAt: { $gte: dateFrom, $lte: dateTo },
          paymentStatus: { $ne: "refunded" },
        },
      },
      { $unwind: "$items" },
      {
        $group: {
          _id: "$items.drugId",
          drugName: { $first: "$items.drugName" },
          totalQuantity: { $sum: "$items.quantity" },
          totalRevenue: {
            $sum: { $multiply: ["$items.quantity", "$items.unitPrice"] },
          },
          totalCost: {
            $sum: { $multiply: ["$items.quantity", { $ifNull: ["$items.unitCost", 0] }] },
          },
          saleCount: { $addToSet: "$_id" },
        },
      },
      {
        $project: {
          drugName: 1,
          totalQuantity: 1,
          totalRevenue: { $round: ["$totalRevenue", 2] },
          totalCost: { $round: ["$totalCost", 2] },
          grossProfit: { $round: [{ $subtract: ["$totalRevenue", "$totalCost"] }, 2] },
          margin: {
            $cond: {
              if: { $gt: ["$totalRevenue", 0] },
              then: {
                $round: [
                  { $multiply: [{ $divide: [{ $subtract: ["$totalRevenue", "$totalCost"] }, "$totalRevenue"] }, 100] },
                  1,
                ],
              },
              else: 0,
            },
          },
          saleCount: { $size: "$saleCount" },
        },
      },
      { $sort: { grossProfit: -1 as const } },
      { $limit: limit },
    ];

    const results = await Sale.aggregate(pipeline);

    const totalProfit = results.reduce((s, d) => s + d.grossProfit, 0);
    const totalRevenue = results.reduce((s, d) => s + d.totalRevenue, 0);
    const totalCost = results.reduce((s, d) => s + d.totalCost, 0);

    res.json({
      drugs: results.map((d, i) => ({
        rank: i + 1,
        drugId: d._id,
        drugName: d.drugName,
        totalQuantity: d.totalQuantity,
        totalRevenue: d.totalRevenue,
        totalCost: d.totalCost,
        grossProfit: d.grossProfit,
        margin: d.margin,
        saleCount: d.saleCount,
        percentageOfProfit:
          totalProfit > 0 ? Math.round((d.grossProfit / totalProfit) * 10000) / 100 : 0,
      })),
      summary: {
        totalRevenue: Math.round(totalRevenue * 100) / 100,
        totalCost: Math.round(totalCost * 100) / 100,
        totalProfit: Math.round(totalProfit * 100) / 100,
        overallMargin:
          totalRevenue > 0
            ? Math.round(((totalRevenue - totalCost) / totalRevenue) * 1000) / 10
            : 0,
      },
      dateFrom,
      dateTo,
    });
  } catch (error) {
    console.error("Get profit by drug error:", error);
    res.status(500).json({ message: "Internal server error" });
  }
});

// ── GET /recent ── Recent sales (for dashboard feed) ────────────────
router.get("/recent", async (_req, res) => {
  try {
    const sales = await Sale.find({ paymentStatus: { $ne: "refunded" } })
      .populate("customerId", "name phone")
      .populate("soldBy", "name")
      .sort({ createdAt: -1 })
      .limit(5)
      .lean();

    res.json({
      sales: sales.map((s) => ({
        _id: s._id,
        invoiceNumber: s.invoiceNumber,
        total: s.total,
        paymentMethod: s.paymentMethod,
        paymentStatus: s.paymentStatus,
        customerName:
          s.customerId && typeof s.customerId === "object"
            ? (s.customerId as { name: string }).name
            : "Walk-in Customer",
        soldByName:
          s.soldBy && typeof s.soldBy === "object"
            ? (s.soldBy as { name: string }).name
            : undefined,
        itemCount: s.items.length,
        createdAt: s.createdAt,
      })),
    });
  } catch (error) {
    console.error("Get recent sales error:", error);
    res.status(500).json({ message: "Internal server error" });
  }
});

// GET /:id — Get a single sale with full details
router.get("/:id", async (req, res) => {
  try {
    const sale = await Sale.findById(req.params.id)
      .populate("customerId", "name phone loyaltyPoints")
      .populate("soldBy", "name")
      .lean();

    if (!sale) throw new NotFoundError("Sale not found");
    res.json({ sale });
  } catch (error) {
    console.error("Get sale error:", error);
    res.status(500).json({ message: "Internal server error" });
  }
});

// POST / — Create a sale
router.post("/", async (req, res) => {
  try {
    const {
      items,
      payment_method,
      customer_id,
      discount,
      tax,
      tax_name,
      tax_rate,
      loyalty_points_redeemed,
      payment_status,
    } = req.body;

    if (!items?.length) {
      throw new ValidationError("At least one item is required");
    }
    if (!payment_method || !["cash", "card", "insurance"].includes(payment_method)) {
      throw new ValidationError("Valid payment method is required (cash, card, or insurance)");
    }

    // ── Validate stock & prepare sale items ────────────────────
    const saleItems: Array<{
      drugId: string;
      drugName: string;
      quantity: number;
      unitPrice: number;
      totalPrice: number;
      unitCost: number;
    }> = [];

    for (const item of items) {
      if (!item.drugId || !item.quantity || item.quantity < 1) {
        throw new ValidationError("Each item must have a drugId and quantity of at least 1");
      }

      const drug = await Drug.findById(item.drugId);
      if (!drug) throw new NotFoundError(`Drug not found: ${item.drugId}`);

      if (drug.stockQuantity < item.quantity) {
        throw new ValidationError(
          `Insufficient stock for ${drug.name}. Available: ${drug.stockQuantity}, requested: ${item.quantity}`
        );
      }

      saleItems.push({
        drugId: drug._id.toString(),
        drugName: drug.name,
        quantity: item.quantity,
        unitPrice: drug.sellingPrice,
        totalPrice: drug.sellingPrice * item.quantity,
        unitCost: drug.purchasePrice,
      });
    }

    // ── Deduct stock ───────────────────────────────────────────
    for (const item of saleItems) {
      await Drug.findByIdAndUpdate(item.drugId, {
        $inc: { stockQuantity: -item.quantity },
      });
    }

    // ── Calculate totals ───────────────────────────────────────
    const subtotal = saleItems.reduce((sum, item) => sum + item.totalPrice, 0);
    const loyaltyDiscount = loyalty_points_redeemed
      ? Math.min(loyalty_points_redeemed, subtotal * 0.5) // max 50% off with points
      : 0;
    const totalDiscount = (discount || 0) + loyaltyDiscount;
    const taxAmount = tax || 0;
    const total = Math.max(0, subtotal - totalDiscount + taxAmount);

    // ── Generate invoice number + create with retry on duplicate ──
    // Stock has already been deducted above, so we must not re-deduct on retry.
    // Only Sale.create + subsequent operations are in the retry loop.
    const dateStr = new Date().toISOString().slice(0, 10).replace(/-/g, "");
    const prefix = `INV-${dateStr}-`;
    const MAX_RETRIES = 10;

    // ── Build sale object (without invoiceNumber yet) ────────────
    const saleData: Record<string, unknown> = {
      customerId: customer_id || undefined,
      subtotal,
      discount: totalDiscount,
      tax: taxAmount,
      total,
      paymentMethod: payment_method,
      paymentStatus: payment_status || "paid",
      loyaltyPointsUsed: Math.floor(loyaltyDiscount),
      items: saleItems,
      soldBy: req.user?.id,
    };
    if (tax_name) saleData.taxName = tax_name;
    if (tax_rate != null) saleData.taxRate = tax_rate;

    let sale;
    let invoiceNumber = "";
    let lastError: unknown;

    for (let attempt = 0; attempt < MAX_RETRIES; attempt++) {
      // Compute the next invoice number
      if (attempt === 0) {
        // First attempt: find highest existing sequence for today
        const latestSale = await Sale.findOne({
          invoiceNumber: { $regex: `^${prefix}` },
        })
          .sort({ invoiceNumber: -1 })
          .select("invoiceNumber")
          .lean();

        let sequence = 1;
        if (latestSale) {
          const seq = parseInt(latestSale.invoiceNumber.slice(prefix.length), 10);
          sequence = isNaN(seq) ? 1 : seq + 1;
        }
        invoiceNumber = `${prefix}${String(sequence).padStart(4, "0")}`;
      } else {
        // Retry: increment from the previous attempt
        const seq = parseInt(invoiceNumber.slice(prefix.length), 10);
        invoiceNumber = `${prefix}${String(isNaN(seq) ? 1 : seq + 1).padStart(4, "0")}`;
      }

      saleData.invoiceNumber = invoiceNumber;

      try {
        sale = await Sale.create(saleData);
        lastError = undefined;
        break; // success
      } catch (err: unknown) {
        lastError = err;
        const mongoErr = err as { code?: number };
        if (mongoErr.code === 11000 && attempt < MAX_RETRIES - 1) {
          // Duplicate invoice number — retry with next sequence
          continue;
        }
        // Non-E11000 error or exhausted retries — fall through to throw
        break;
      }
    }

    if (!sale || lastError) {
      throw lastError || new Error("Failed to create sale after retries");
    }

    // ── Update customer loyalty points ─────────────────────────
    if (customer_id) {
      const pointsEarned = Math.floor(total * 0.1); // 1 point per $10 spent (0.1 point per $1)
      await Customer.findByIdAndUpdate(customer_id, {
        $inc: { loyaltyPoints: pointsEarned - Math.floor(loyaltyDiscount) },
      });

      await logActivity({
        userId: req.user?.id,
        action: "points_added",
        entityType: "customer",
        entityId: customer_id,
        details: {
          points: pointsEarned,
          reason: `Sale ${invoiceNumber} - earned ${pointsEarned} points`,
          newBalance: 0, // We'll just log the earned amount
        },
      });

      if (loyaltyDiscount > 0) {
        await logActivity({
          userId: req.user?.id,
          action: "points_deducted",
          entityType: "customer",
          entityId: customer_id,
          details: {
            points: Math.floor(loyaltyDiscount),
            reason: `Sale ${invoiceNumber} - redeemed ${Math.floor(loyaltyDiscount)} points`,
            newBalance: 0,
          },
        });
      }
    }

    // ── Log sale activity ──────────────────────────────────────
    await logActivity({
      userId: req.user?.id,
      action: "create",
      entityType: "sale",
      entityId: String(sale._id),
      details: {
        invoiceNumber,
        total,
        paymentMethod: payment_method,
        itemCount: items.length,
      },
    });

    // ── Auto-create prescription for customer purchases ────────
    if (customer_id) {
      try {
        // Fetch drug details for dosage info
        const drugIds = saleItems.map((i) => i.drugId);
        const drugs = await Drug.find({ _id: { $in: drugIds } }).lean();
        const drugMap = new Map(drugs.map((d) => [d._id.toString(), d]));

        const prescriptionItems = saleItems.map((item) => {
          const drug = drugMap.get(item.drugId);
          return {
            drugId: item.drugId,
            drugName: item.drugName,
            dosage: drug?.strength || "as directed",
            quantity: item.quantity,
            frequency: "as needed",
            duration: undefined,
            instructions: undefined,
          };
        });

        const prescription = await Prescription.create({
          customerId: customer_id,
          doctorName: req.user?.name || "Pharmacist",
          diagnosis: "POS Sale - " + invoiceNumber,
          status: "active",
          issuedDate: new Date(),
          items: prescriptionItems,
          createdBy: req.user?.id,
        });

        // Link the prescription to the sale for reference
        await Sale.findByIdAndUpdate(sale._id, { prescriptionId: prescription._id });
      } catch (rxError) {
        // Non-blocking: don't fail the sale if prescription creation fails
        console.error("Auto-prescription creation failed:", rxError);
      }
    }

    // ── Return populated sale ──────────────────────────────────
    const populated = await Sale.findById(sale._id)
      .populate("customerId", "name phone")
      .populate("soldBy", "name")
      .lean();

    res.status(201).json({ message: "Sale completed", sale: populated });
  } catch (error) {
    console.error("Create sale error:", error);
    if (error instanceof ValidationError || error instanceof NotFoundError) {
      res.status(error.statusCode).json({ message: error.message });
    } else {
      res.status(500).json({ message: "Internal server error" });
    }
  }
});

export default router;
