import mongoose, { Schema, Document } from "mongoose";

export interface IProfile extends Document {
  email: string;
  name: string;
  passwordHash: string;
  role: "admin" | "pharmacist";
  createdAt: Date;
  updatedAt: Date;
}

const ProfileSchema = new Schema<IProfile>(
  {
    email: { type: String, required: true, unique: true, lowercase: true, trim: true },
    name: { type: String, required: true, trim: true },
    passwordHash: { type: String, required: true },
    role: { type: String, enum: ["admin", "pharmacist"], default: "pharmacist" },
  },
  { timestamps: true, collection: "profiles" }
);


export const Profile = mongoose.model<IProfile>("Profile", ProfileSchema);
