import { Router } from "express";
import Notice from "../models/Notice.js";
import Resident from "../models/Resident.js";
import { createWithId } from "../utils/nextId.js";
import { asyncHandler, httpError } from "../middleware/errors.js";
import { logSaved } from "../utils/log.js";
import { pick, str, fmtDateTime } from "../utils/format.js";
import { requireRole, ADMIN, isAdmin, MAINTENANCE, GUARD } from "../middleware/auth.js";
import { notifyUsers } from "../utils/notify.js";
import User from "../models/User.js";

const router = Router();

router.get("/", asyncHandler(async (req, res) => {
  const filter = {};
  for (const k of ["type", "category", "audience"]) if (req.query[k]) filter[k] = str(req.query[k]);
  res.json(await Notice.find(filter).sort({ pinned: -1, createdAt: -1 }));
}));

router.post("/", asyncHandler(async (req, res) => {
  const isStaff =
    req.user?.role === "Maintenance Staff" ||
    req.user?.role === "Security Guard" ||
    req.user?.role === MAINTENANCE ||
    req.user?.role === GUARD;

  if (isStaff) {
    throw httpError(403, "Maintenance team and security guards do not have authority to publish notices, polls, or suggestions.");
  }

  const data = pick(req.body, ["type", "title", "body", "category", "audience", "pinned", "createdBy"]);
  // Only the society admin can publish official notices, polls, and schedule meetings. Residents can post a Suggestion.
  if (!isAdmin(req.user) && data.type !== "Suggestion") {
    throw httpError(403, "Only the society admin can publish notices, polls, and schedule meetings.");
  }
  if (!isAdmin(req.user)) data.pinned = false;
  data.createdBy = req.user.name;
  if (data.type === "Poll") {
    const options = (Array.isArray(req.body.pollOptions) ? req.body.pollOptions : [])
      .map((o) => String(typeof o === "string" ? o : o?.text || "").trim())
      .filter(Boolean);
    if (options.length < 2) throw httpError(400, "A poll needs at least 2 options");
    data.pollOptions = options.map((text) => ({ text }));
    if (req.body.pollDeadline) {
      const deadline = new Date(req.body.pollDeadline);
      if (Number.isNaN(deadline.getTime()) || deadline <= new Date()) {
        throw httpError(400, "Poll deadline must be a valid future date and time");
      }
      data.pollDeadline = deadline;
    }
  }
  const doc = await createWithId(Notice, data, "notice", "NT-");
  logSaved("notices", doc);
  if (isAdmin(req.user)) {
    // Admin announcement -> every resident in the chosen audience gets a notification
    let userFilter = { role: "Resident" };
    if (data.audience === "Tenants" || data.audience === "All Owners") {
      const type = data.audience === "Tenants" ? "Tenant" : "Owner";
      const targetFlats = (await Resident.find({ type }, { flat: 1 })).map((r) => r.flat);
      userFilter.flat = { $in: targetFlats };
    }
    const residents = await User.find(userFilter, { _id: 1 });
    const deadlineText = doc.type === "Poll" && doc.pollDeadline ? ` (Vote by ${fmtDateTime(doc.pollDeadline)})` : "";
    const msg = doc.body.length > 180 ? `${doc.body.slice(0, 177)}...` : doc.body;
    await notifyUsers(residents, {
      type: doc.category === "Security" ? "Security" : "Announcement",
      title: doc.type === "Poll" ? `New poll: ${doc.title}` : doc.title,
      message: `${msg}${deadlineText}`,
      link: "/notices", refId: doc.id, createdBy: req.user.name,
    });
  }
  res.status(201).json(doc);
}));

router.patch("/:id", requireRole(ADMIN), asyncHandler(async (req, res) => {
  const reqId = String(req.params.id || "").trim();
  const query = {
    $or: [
      { id: reqId },
      { id: req.params.id },
      ...(reqId.match(/^[0-9a-fA-F]{24}$/) ? [{ _id: reqId }] : []),
    ],
  };
  const updates = pick(req.body, ["title", "body", "pinned", "category", "audience"]);
  if (req.body.pollDeadline === null || req.body.pollDeadline === "") {
    updates.pollDeadline = null;
  } else if (req.body.pollDeadline) {
    const deadline = new Date(req.body.pollDeadline);
    if (Number.isNaN(deadline.getTime())) {
      throw httpError(400, "Invalid poll deadline date");
    }
    updates.pollDeadline = deadline;
  }
  const doc = await Notice.findOneAndUpdate(query, { $set: updates }, { new: true, runValidators: true });
  if (!doc) throw httpError(404, "Notice not found");
  res.json(doc);
}));

// A resident clicked "Acknowledge" -> reads + 1 (deduped per user)
router.post("/:id/read", asyncHandler(async (req, res) => {
  const readerId = req.user.username || req.user.email || req.user._id.toString();
  const reqId = String(req.params.id || "").trim();
  const query = {
    $or: [
      { id: reqId },
      { id: req.params.id },
      ...(reqId.match(/^[0-9a-fA-F]{24}$/) ? [{ _id: reqId }] : []),
    ],
  };
  const doc = await Notice.findOne(query);
  if (!doc) throw httpError(404, "Notice not found");
  if (!doc.readers) doc.readers = [];
  if (!doc.readers.includes(readerId)) {
    doc.readers.push(readerId);
    doc.reads = (doc.reads || 0) + 1;
    await doc.save();
  }
  res.json(doc);
}));

// Poll vote. Allows voting on choices without discarding other votes. Tapping an option toggles that choice.
router.post("/:id/vote", asyncHandler(async (req, res) => {
  const isStaff =
    req.user?.role === "Maintenance Staff" ||
    req.user?.role === "Security Guard" ||
    req.user?.role === MAINTENANCE ||
    req.user?.role === GUARD;

  if (isStaff) {
    throw httpError(403, "Maintenance team and security guards do not have authority to vote in resident polls.");
  }

  const reqId = String(req.params.id || "").trim();
  const query = {
    $or: [
      { id: reqId },
      { id: req.params.id },
      ...(reqId.match(/^[0-9a-fA-F]{24}$/) ? [{ _id: reqId }] : []),
    ],
  };
  const doc = await Notice.findOne(query);
  if (!doc) throw httpError(404, "Notice not found");
  if (doc.type !== "Poll") throw httpError(400, "This notice is not a poll");
  if (doc.pollDeadline && new Date(doc.pollDeadline) <= new Date()) {
    throw httpError(403, "Voting for this poll has closed (deadline passed).");
  }
  const index = Number(req.body.optionIndex);
  if (!Number.isInteger(index) || index < 0 || index >= (doc.pollOptions || []).length) {
    throw httpError(400, "Invalid poll option");
  }

  const voter =
    req.body.voter ||
    req.user?.username ||
    req.user?.email ||
    req.user?.name ||
    "resident";

  if (!doc.voters) doc.voters = [];

  const alreadyVotedOption = doc.voters.some(
    (v) => v.voter === voter && v.optionIndex === index
  );

  if (alreadyVotedOption) {
    doc.voters = doc.voters.filter(
      (v) => !(v.voter === voter && v.optionIndex === index)
    );
  } else {
    doc.voters.push({ voter, optionIndex: index });
  }

  await doc.save();
  logSaved("notices (vote)", doc);
  res.json(doc);
}));

router.delete("/:id", asyncHandler(async (req, res) => {
  const reqId = String(req.params.id || "").trim();
  const query = {
    $or: [
      { id: reqId },
      { id: req.params.id },
      ...(reqId.match(/^[0-9a-fA-F]{24}$/) ? [{ _id: reqId }] : []),
    ],
  };
  const doc = await Notice.findOne(query);
  if (!doc) throw httpError(404, "Notice not found");

  const role = String(req.user?.role || "").toLowerCase();
  const isSocietyAdmin = role === "admin" || role === "secretary";
  const isCreator = doc.createdBy && (doc.createdBy === req.user?.name || doc.createdBy === req.user?.username);

  if (!isSocietyAdmin && !isCreator) {
    throw httpError(403, "You do not have permission to delete this notice");
  }

  await doc.deleteOne();
  res.json({ deleted: req.params.id, message: "Notice deleted successfully" });
}));

export default router;
