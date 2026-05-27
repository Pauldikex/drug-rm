import mongoose, { Schema, Document } from "mongoose";

export interface IDrug extends Document {
  name: string;
  genericName?: string;
  category?: string;
  manufacturer?: string;
  dosageForm?: string;
  strength?: string;
  unit: string;
  purchasePrice: number;
  sellingPrice: number;
  stockQuantity: number;
  minStockLevel: number;
  expiryDate?: Date;
  isActive: boolean;
  isTaxExempt: boolean;
  createdBy?: mongoose.Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
}

const DrugSchema = new Schema<IDrug>(
  {
    name: { type: String, required: true, trim: true },
    genericName: { type: String, trim: true },
    category: { type: String, trim: true },
    manufacturer: { type: String, trim: true },
    dosageForm: { type: String, trim: true },
    strength: { type: String, trim: true },
    unit: { type: String, default: "tablet", trim: true },
    purchasePrice: { type: Number, default: 0, min: 0 },
    sellingPrice: { type: Number, default: 0, min: 0 },
    stockQuantity: { type: Number, default: 0, min: 0 },
    minStockLevel: { type: Number, default: 10, min: 0 },
    expiryDate: { type: Date },
    isActive: { type: Boolean, default: true },
    isTaxExempt: { type: Boolean, default: false },
    createdBy: { type: Schema.Types.ObjectId, ref: "Profile" },
  },
  { timestamps: true, collection: "drugs" }
);

DrugSchema.index({ name: 1 });
DrugSchema.index({ category: 1 });
DrugSchema.index({ expiryDate: 1 });
DrugSchema.index({ stockQuantity: 1 });

export const Drug = mongoose.model<IDrug>("Drug", DrugSchema);
