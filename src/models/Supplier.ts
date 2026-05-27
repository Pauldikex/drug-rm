import mongoose, { Schema, Document } from "mongoose";

export interface ISuppliedDrug {
  drugId: mongoose.Types.ObjectId;
  drugName: string;
  price: number;
  isPreferred: boolean;
  minOrderQuantity: number;
}

export interface ISupplier extends Document {
  name: string;
  contactPerson?: string;
  email?: string;
  phone?: string;
  address?: string;
  leadTimeDays: number;
  notes?: string;
  suppliedDrugs: ISuppliedDrug[];
  isActive: boolean;
  createdBy?: mongoose.Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
}

const SuppliedDrugSchema = new Schema<ISuppliedDrug>(
  {
    drugId: { type: Schema.Types.ObjectId, ref: "Drug", required: true },
    drugName: { type: String, required: true },
    price: { type: Number, required: true, min: 0 },
    isPreferred: { type: Boolean, default: false },
    minOrderQuantity: { type: Number, default: 0, min: 0 },
  },
  { _id: false }
);

const SupplierSchema = new Schema<ISupplier>(
  {
    name: { type: String, required: true, trim: true },
    contactPerson: { type: String, trim: true },
    email: { type: String, trim: true, lowercase: true },
    phone: { type: String, trim: true },
    address: { type: String, trim: true },
    leadTimeDays: { type: Number, default: 7, min: 0 },
    notes: { type: String, trim: true },
    suppliedDrugs: [SuppliedDrugSchema],
    isActive: { type: Boolean, default: true },
    createdBy: { type: Schema.Types.ObjectId, ref: "Profile" },
  },
  { timestamps: true, collection: "suppliers" }
);

SupplierSchema.index({ name: 1 });
SupplierSchema.index({ "suppliedDrugs.drugId": 1 });

export const Supplier = mongoose.model<ISupplier>("Supplier", SupplierSchema);
