import mongoose from "mongoose";

const schema = new mongoose.Schema(
  {
    key: { type: String, unique: true, default: "society-utilities" },
    energyPercent: { type: Number, default: 62, min: 0, max: 100 },
    energyKwh: { type: Number, default: 186, min: 0 },
    energyLabel: { type: String, default: "Moderate Usage", trim: true },
    lastMonthEnergyPercent: { type: Number, default: 58, min: 0, max: 100 },
    waterPercent: { type: Number, default: 45, min: 0, max: 100 },
    waterKl: { type: Number, default: 8.2, min: 0 },
    waterLabel: { type: String, default: "Efficient Usage", trim: true },
    lastMonthWaterPercent: { type: Number, default: 49, min: 0, max: 100 },
    updatedBy: { type: String, default: "System", trim: true },
  },
  { timestamps: true }
);

schema.set("toJSON", {
  transform(doc, ret) {
    delete ret._id;
    delete ret.__v;
    return ret;
  },
});

export default mongoose.models.UtilityMetrics || mongoose.model("UtilityMetrics", schema);
