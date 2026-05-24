import mongoose, { Schema, Document } from "mongoose";

export interface IPrescriptionItem {
  drugId: mongoose.Types.ObjectId;
  drugName: string;
  dosage: string;
  quantity: number;
  frequency?: string;
  duration?: string;
  instructions?: string;
}

export interface IPrescription extends Document {
  customerId: mongoose.Types.ObjectId;
  doctorName: string;
  diagnosis?: string;
  notes?: string;
  status: "active" | "completed" | "expired";
  issuedDate: Date;
  expiryDate?: Date;
  items: IPrescriptionItem[];
  createdBy?: mongoose.Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
}

const PrescriptionItemSchema = new Schema<IPrescriptionItem>(
  {
    drugId: { type: Schema.Types.ObjectId, ref: "Drug", required: true },
    drugName: { type: String, required: true },
    dosage: { type: String, required: true },
    quantity: { type: Number, required: true, min: 1 },
    frequency: { type: String },
    duration: { type: String },
    instructions: { type: String },
  },
  { _id: false }
);

const PrescriptionSchema = new Schema<IPrescription>(
  {
    customerId: { type: Schema.Types.ObjectId, ref: "Customer", required: true },
    doctorName: { type: String, required: true, trim: true },
    diagnosis: { type: String },
    notes: { type: String },
    status: {
      type: String,
      enum: ["active", "completed", "expired"],
      default: "active",
    },
    issuedDate: { type: Date, default: Date.now },
    expiryDate: { type: Date },
    items: [PrescriptionItemSchema],
    createdBy: { type: Schema.Types.ObjectId, ref: "Profile" },
  },
  { timestamps: true, collection: "prescriptions" }
);

PrescriptionSchema.index({ customerId: 1 });
PrescriptionSchema.index({ status: 1 });

export const Prescription = mongoose.model<IPrescription>("Prescription", PrescriptionSchema);
