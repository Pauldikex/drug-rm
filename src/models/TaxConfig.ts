import mongoose, { Schema, Document } from "mongoose";

export interface ITaxConfig extends Document {
  name: string;
  rate: number;
  active: boolean;
  createdAt: Date;
  updatedAt: Date;
}

const TaxConfigSchema = new Schema<ITaxConfig>(
  {
    name: { type: String, required: true, trim: true },
    rate: { type: Number, required: true, min: 0, max: 100 },
    active: { type: Boolean, default: false },
  },
  { timestamps: true, collection: "tax_configs" }
);

export const TaxConfig = mongoose.model<ITaxConfig>("TaxConfig", TaxConfigSchema);
