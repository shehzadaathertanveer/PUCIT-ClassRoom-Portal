const path = require("path");
const multer = require("multer");
const { rateLimit } = require("express-rate-limit");
const AppError = require("../utils/appError");

const DANGEROUS_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const SPREADSHEET_EXTS = new Set([".xlsx", ".xls", ".csv"]);
const SPREADSHEET_MIMES = new Set([
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  "application/vnd.ms-excel",
  "text/csv",
  "application/csv",
  "text/plain",
  "application/octet-stream", // Some browsers send octet-stream for .xlsx/.csv
]);

/**
 * Recursively strips NoSQL query operators (`$...`), dotted keys (`a.b`),
 * prototype-pollution keys, and null bytes from parsed JSON payloads and
 * Express query/param objects in-place (compatible with Express 5 read-only
 * `req.query` getter).
 */
const sanitizeValue = (value, depth = 0) => {
  if (depth > 20 || value === null || value === undefined) return value;

  if (typeof value === "string") {
    return value.includes("\0") ? value.replace(/\0/g, "") : value;
  }

  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i += 1) {
      value[i] = sanitizeValue(value[i], depth + 1);
    }
    return value;
  }

  if (typeof value === "object") {
    if (value instanceof Date || Buffer.isBuffer(value)) return value;
    for (const key of Object.keys(value)) {
      if (key.startsWith("$") || key.includes(".") || DANGEROUS_KEYS.has(key)) {
        delete value[key];
      } else {
        value[key] = sanitizeValue(value[key], depth + 1);
      }
    }
  }

  return value;
};

const sanitizeInput = (req, res, next) => {
  if (req.body && typeof req.body === "object") sanitizeValue(req.body);
  if (req.params && typeof req.params === "object") sanitizeValue(req.params);
  if (req.query && typeof req.query === "object") sanitizeValue(req.query);
  next();
};

/**
 * Normalize CLIENT_URL / allowed CORS origins (strip trailing slashes and blanks)
 * so Vercel/Netlify preview or production origins never fail CORS due to a `/`.
 */
const parseAllowedOrigins = (raw) =>
  String(raw || "")
    .split(",")
    .map((s) => s.trim().replace(/\/+$/, ""))
    .filter(Boolean);

const createJsonRateLimiter = ({ windowMs, max, message, skip }) =>
  rateLimit({
    windowMs,
    max,
    standardHeaders: true,
    legacyHeaders: false,
    skip,
    handler: (req, res) => {
      res.status(429).json({
        status: "error",
        message,
      });
    },
  });

const apiLimiter = createJsonRateLimiter({
  windowMs: 15 * 60 * 1000,
  max: 5000,
  message: "Too many requests from this IP. Please wait a moment and try again.",
  skip: (req) => req.method === "OPTIONS" || req.path === "/health",
});

const authLimiter = createJsonRateLimiter({
  windowMs: 15 * 60 * 1000,
  max: 200,
  message: "Too many authentication attempts. Please wait 15 minutes and try again.",
});

const otpLimiter = createJsonRateLimiter({
  windowMs: 15 * 60 * 1000,
  max: 60,
  message: "Too many verification attempts. Please wait 15 minutes before retrying.",
});

const escapeHtml = (value) =>
  String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");

const isRoomStaff = (user, room) => {
  if (!user || !room) return false;
  if (["ADMIN", "TEACHER"].includes(user.role)) return true;
  const userId = String(user._id);
  const teacherId = room.teacher?._id || room.teacher;
  if (teacherId && String(teacherId) === userId) return true;
  const creatorId = room.createdBy?._id || room.createdBy;
  if (creatorId && String(creatorId) === userId) return true;
  return Array.isArray(room.tas) && room.tas.some((ta) => String(ta?._id || ta) === userId);
};

const isRoomMember = (user, room) => {
  if (!user || !room) return false;
  if (isRoomStaff(user, room)) return true;
  const userId = String(user._id);
  return Array.isArray(room.students) && room.students.some((s) => String(s?._id || s) === userId);
};

/**
 * Strips private staff-only fields (anonymous complaints, recheck requests,
 * and classmates' contact/identity details) before sending a classroom/labroom
 * document to a non-staff viewer while preserving `students.length`.
 */
const redactRoomForViewer = (roomDoc, user) => {
  if (!roomDoc) return roomDoc;
  const plain = typeof roomDoc.toObject === "function" ? roomDoc.toObject() : { ...roomDoc };
  if (isRoomStaff(user, plain)) return plain;

  plain.complaints = [];
  plain.recheckRequests = [];
  plain.smartSearchRejectedRolls = [];

  if (plain.teacher && typeof plain.teacher === "object") {
    plain.teacher = {
      _id: plain.teacher._id,
      name: plain.teacher.name,
      email: plain.teacher.email,
    };
  }

  if (Array.isArray(plain.tas)) {
    plain.tas = plain.tas.map((ta) =>
      ta && typeof ta === "object"
        ? { _id: ta._id, name: ta.name, rollNo: ta.rollNo }
        : ta,
    );
  }

  if (Array.isArray(plain.students)) {
    plain.students = plain.students.map((s) => ({ _id: s?._id || s }));
  }

  return plain;
};

const spreadsheetUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024, files: 1 },
  fileFilter: (req, file, cb) => {
    const ext = path.extname(String(file.originalname || "")).toLowerCase();
    const mime = String(file.mimetype || "").toLowerCase();
    if (!SPREADSHEET_EXTS.has(ext) || (mime && !SPREADSHEET_MIMES.has(mime))) {
      return cb(new AppError("Only Excel (.xlsx, .xls) or CSV (.csv) files are allowed.", 400));
    }
    return cb(null, true);
  },
});

module.exports = {
  sanitizeInput,
  parseAllowedOrigins,
  apiLimiter,
  authLimiter,
  otpLimiter,
  escapeHtml,
  isRoomStaff,
  isRoomMember,
  redactRoomForViewer,
  spreadsheetUpload,
};
