import mongoose, { Schema, Document } from "mongoose";

export interface ICustomer extends Document {
  name: string;
  phone?: string;
  email?: string;
  dateOfBirth?: Date;
  address?: string;
  allergies?: string;
  notes?: string;
  loyaltyPoints: number;
  createdBy?: mongoose.Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
}

const CustomerSchema = new Schema<ICustomer>(
  {
    name: { type: String, required: true, trim: true },
    phone: { type: String, trim: true },
    email: { type: String, trim: true, lowercase: true },
    dateOfBirth: { type: Date },
    address: { type: String },
    allergies: { type: String },
    notes: { type: String },
    loyaltyPoints: { type: Number, default: 0 },
    createdBy: { type: Schema.Types.ObjectId, ref: "Profile" },
  },
  { timestamps: true, collection: "customers" }
);

CustomerSchema.index({ name: 1 });
CustomerSchema.index({ phone: 1 });

export const Customer = mongoose.model<ICustomer>("Customer", CustomerSchema);
