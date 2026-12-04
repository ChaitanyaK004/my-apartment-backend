import { Router } from "express";
import UtilityMetrics from "../models/UtilityMetrics.js";
import { requireRole } from "../middleware/auth.js";
import { asyncHandler, httpError } from "../middleware/errors.js";
import { bus } from "../utils/notify.js";

const router = Router();
const KEY = "society-utilities";

function defaultEnergyLabel(pct) {
  if (pct < 45) return "Low Usage";
  if (pct <= 75) return "Moderate Usage";
  return "High Usage";
}

function defaultWaterLabel(pct) {
  if (pct < 60) return "Efficient Usage";
  if (pct <= 80) return "Moderate Usage";
  return "High Usage";
}

function parsePercent(val, field) {
  const n = Number(val);
  if (!Number.isFinite(n) || n < 0 || n > 100) {
    throw httpError(400, `${field} must be a percentage between 0 and 100`);
  }
  return Math.round(n);
}

function parseReading(val, field) {
  const n = Number(val);
  if (!Number.isFinite(n) || n < 0 || n > 100000) {
    throw httpError(400, `${field} must be a valid non-negative number`);
  }
  return Math.round(n * 10) / 10;
}

// GET /api/utilities - fetch current society energy & water usage metrics
router.get("/", asyncHandler(async (req, res) => {
  let doc = await UtilityMetrics.findOne({ key: KEY });
  if (!doc) {
    doc = await UtilityMetrics.create({ key: KEY });
  }
  res.json(doc);
}));

// PUT /api/utilities - Admin updates energy & water usage settings
router.put("/", requireRole("Admin"), asyncHandler(async (req, res) => {
  let doc = await UtilityMetrics.findOne({ key: KEY });
  if (!doc) {
    doc = new UtilityMetrics({ key: KEY });
  }

  const {
    energyPercent,
    energyKwh,
    energyLabel,
    lastMonthEnergyPercent,
    waterPercent,
    waterKl,
    waterLabel,
    lastMonthWaterPercent,
  } = req.body || {};

  if (energyPercent !== undefined) {
    doc.energyPercent = parsePercent(energyPercent, "Energy usage percentage");
    if (energyKwh === undefined) {
      doc.energyKwh = Math.round(doc.energyPercent * 3);
    }
    doc.energyLabel = typeof energyLabel === "string" && energyLabel.trim()
      ? energyLabel.trim().slice(0, 40)
      : defaultEnergyLabel(doc.energyPercent);
  }
  if (energyKwh !== undefined) {
    doc.energyKwh = parseReading(energyKwh, "Energy usage (kWh)");
  }
  if (typeof energyLabel === "string" && energyLabel.trim()) {
    doc.energyLabel = energyLabel.trim().slice(0, 40);
  }
  if (lastMonthEnergyPercent !== undefined) {
    doc.lastMonthEnergyPercent = parsePercent(lastMonthEnergyPercent, "Last month energy percentage");
  }

  if (waterPercent !== undefined) {
    doc.waterPercent = parsePercent(waterPercent, "Water usage percentage");
    if (waterKl === undefined) {
      doc.waterKl = Math.round(doc.waterPercent * 0.18 * 10) / 10;
    }
    doc.waterLabel = typeof waterLabel === "string" && waterLabel.trim()
      ? waterLabel.trim().slice(0, 40)
      : defaultWaterLabel(doc.waterPercent);
  }
  if (waterKl !== undefined) {
    doc.waterKl = parseReading(waterKl, "Water usage (kL)");
  }
  if (typeof waterLabel === "string" && waterLabel.trim()) {
    doc.waterLabel = waterLabel.trim().slice(0, 40);
  }
  if (lastMonthWaterPercent !== undefined) {
    doc.lastMonthWaterPercent = parsePercent(lastMonthWaterPercent, "Last month water percentage");
  }

  doc.updatedBy = req.user.name || req.user.username || "Admin";
  await doc.save();

  const payload = doc.toJSON();
  bus.emit("utilities:updated", payload);
  res.json(payload);
}));

export default router;
