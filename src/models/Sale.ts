import mongoose, { Schema, Document } from "mongoose";

export interface ISaleItem {
  drugId: mongoose.Types.ObjectId;
  drugName: string;
  quantity: number;
  unitPrice: number;
  totalPrice: number;
  unitCost: number;
}

export interface ISale extends Document {
  invoiceNumber: string;
  customerId?: mongoose.Types.ObjectId;
  prescriptionId?: mongoose.Types.ObjectId;
  subtotal: number;
  discount: number;
  tax: number;
  taxName?: string;
  taxRate?: number;
  total: number;
  paymentMethod: "cash" | "card" | "insurance";
  paymentStatus: "paid" | "pending" | "refunded";
  loyaltyPointsUsed: number;
  items: ISaleItem[];
  soldBy?: mongoose.Types.ObjectId;
  createdAt: Date;
}

const SaleItemSchema = new Schema<ISaleItem>(
  {
    drugId: { type: Schema.Types.ObjectId, ref: "Drug", required: true },
    drugName: { type: String, required: true },
    quantity: { type: Number, required: true, min: 1 },
    unitPrice: { type: Number, required: true, min: 0 },
    totalPrice: { type: Number, required: true, min: 0 },
    unitCost: { type: Number, required: true, min: 0 },
  },
  { _id: false }
);

const SaleSchema = new Schema<ISale>(
  {
    invoiceNumber: { type: String, required: true, unique: true },
    customerId: { type: Schema.Types.ObjectId, ref: "Customer" },
    prescriptionId: { type: Schema.Types.ObjectId, ref: "Prescription" },
    subtotal: { type: Number, default: 0, min: 0 },
    discount: { type: Number, default: 0, min: 0 },
    tax: { type: Number, default: 0, min: 0 },
    taxName: { type: String },
    taxRate: { type: Number },
    total: { type: Number, default: 0, min: 0 },
    paymentMethod: {
      type: String,
      enum: ["cash", "card", "insurance"],
      default: "cash",
    },
    paymentStatus: {
      type: String,
      enum: ["paid", "pending", "refunded"],
      default: "paid",
    },
    loyaltyPointsUsed: { type: Number, default: 0, min: 0 },
    items: [SaleItemSchema],
    soldBy: { type: Schema.Types.ObjectId, ref: "Profile" },
  },
  { timestamps: true, collection: "sales" }
);

SaleSchema.index({ createdAt: -1 });
SaleSchema.index({ customerId: 1 });

export const Sale = mongoose.model<ISale>("Sale", SaleSchema);
