const express = require("express");
const cors = require("cors");
const helmet = require("helmet");
const mongoose = require("mongoose");
const connectDB = require("./config/db");
const {
  sanitizeInput,
  parseAllowedOrigins,
  apiLimiter,
} = require("./middleware/securityMiddleware");

const AppError = require("./utils/appError");
const authController = require("./controller/authController"); 
const authRoutes = require("./routes/authRoutes");
const classroomRoutes = require("./routes/classroomRoutes");
const marksRoutes = require("./routes/marksRoutes");
const labRoutes = require("./routes/labRoutes");
const labMarkRoutes = require("./routes/labMarkRoutes");
const assignmentRoutes = require("./routes/assignmentRoutes");
const attendanceRoutes = require("./routes/attendanceRoutes");
const linkingRoutes = require("./routes/linkingRoutes");
const pushRoutes = require("./routes/pushRoutes");
const notificationRoutes = require("./routes/notificationRoutes");

const app = express();

app.set("trust proxy", 1);

const allowedOrigins = parseAllowedOrigins(process.env.CLIENT_URL);
const isDevEnvironment = process.env.NODE_ENV === "development";

// Security & Parsing
app.use(helmet());
app.use(
  cors({
    origin: (requestOrigin, callback) => {
      // Allow same-origin / native / health-probe requests without an Origin header
      if (!requestOrigin) return callback(null, true);
      const normalized = String(requestOrigin).trim().replace(/\/+$/, "");
      if (allowedOrigins.includes(normalized)) {
        return callback(null, true);
      }
      if (!allowedOrigins.length && isDevEnvironment && /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(normalized)) {
        return callback(null, true);
      }
      return callback(new AppError("Not allowed by CORS policy.", 403));
    },
    credentials: true,
    methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allowedHeaders: ["Content-Type", "Authorization"],
    maxAge: 86400,
  }),
);

app.use("/api", apiLimiter);

app.use(express.json({ limit: "1mb" }));
app.use(express.urlencoded({ extended: true, limit: "10kb" }));
app.use(sanitizeInput);

// =============================================================================
// RENDER PINGER HEALTH CHECK (Placed before maintenance mode so pinger stays green)
// =============================================================================
app.get("/api/health", (req, res) => {
  res.status(200).json({ status: "awake", timestamp: new Date() });
});

// Root health check so external pingers (e.g. Render) hitting "/" don't 404
app.get("/", (req, res) => {
  res.status(200).json({
    status: "awake",
    message: "PUCIT ClassRoom & Lab Portal API",
    timestamp: new Date(),
  });
});

// dY>` ENSURE DATABASE CONNECTION BEFORE API ROUTES (Serverless / Reconnect Safe)
app.use("/api", async (req, res, next) => {
  if (req.path === "/health") return next();
  if (mongoose.connection.readyState === 1) return next();
  try {
    await connectDB();
    return next();
  } catch (err) {
    return next(new AppError("Database connection temporarily unavailable. Please retry in a moment.", 503));
  }
});

// dY>` GLOBAL MAINTENANCE MODE INTERCEPTOR
app.use(authController.checkMaintenanceMode);

// Route Export Safety Validations
if (typeof authRoutes !== "function") {
  throw new Error(
    "CRASH SOURCE FOUND: ./routes/authRoutes.js is not exporting a router properly!",
  );
}
if (typeof classroomRoutes !== "function") {
  throw new Error(
    "CRASH SOURCE FOUND: ./routes/classroomRoutes.js is not exporting a router properly!",
  );
}
if (typeof marksRoutes !== "function") {
  throw new Error(
    "CRASH SOURCE FOUND: ./routes/marksRoutes.js is not exporting a router properly!",
  );
}
if (typeof labRoutes !== "function") {
  throw new Error(
    "CRASH SOURCE FOUND: ./routes/labRoutes.js is not exporting a router properly!",
  );
}
if (typeof labMarkRoutes !== "function") {
  throw new Error(
    "CRASH SOURCE FOUND: ./routes/labMarkRoutes.js is not exporting a router properly!",
  );
}

// Mount API v1 Routes
// =============================================================================
// MOUNT API ROUTES (Dual-supported for both /api/v1 and /api prefixes)
// =============================================================================

// v1 Mounts
app.use("/api/v1/auth", authRoutes);
app.use("/api/v1/classrooms", classroomRoutes);
app.use("/api/v1/marks", marksRoutes);
app.use("/api/v1/classroommarks", marksRoutes);
app.use("/api/v1/labrooms", labRoutes);
app.use("/api/v1/labmarks", labMarkRoutes);
app.use("/api/v1/assignments", assignmentRoutes);
app.use("/api/v1/attendance", attendanceRoutes);
app.use("/api/v1/linking", linkingRoutes);
app.use("/api/v1/push", pushRoutes);
app.use("/api/v1/notifications", notificationRoutes);

// Legacy / Direct /api Fallback Mounts (Prevents 404s if frontend base URL omits /v1)
app.use("/api/auth", authRoutes);
app.use("/api/classrooms", classroomRoutes);
app.use("/api/marks", marksRoutes);
app.use("/api/classroommarks", marksRoutes);
app.use("/api/labrooms", labRoutes);
app.use("/api/labmarks", labMarkRoutes);
app.use("/api/assignments", assignmentRoutes);
app.use("/api/attendance", attendanceRoutes);
app.use("/api/linking", linkingRoutes);
app.use("/api/push", pushRoutes);
app.use("/api/notifications", notificationRoutes);

// Handle Unhandled Routes (Fixed for Express 5 path-to-regexp compatibility)
app.all(/(.*)/, (req, res, next) => {
  next(new AppError(`Can't find ${req.originalUrl} on this server!`, 404));
});

// =============================================================================
// GLOBAL ERROR HANDLER (Consolidated to prevent request hanging)
// =============================================================================
app.use((err, req, res, next) => {
  const statusCode = err.statusCode || 500;
  const status = err.status || (statusCode >= 500 ? "error" : "fail");
  const isDev = process.env.NODE_ENV === "development";

  if (isDev) {
    console.error("ERROR:", err);
  } else if (statusCode >= 500 || !err.isOperational) {
    console.error(`ERROR ${statusCode}: ${err.message}`);
  }

  let outStatusCode = statusCode;
  let outStatus = status;
  let outMessage = err.message;

  if (err.name === "ValidationError") {
    const errors = Object.values(err.errors || {}).map((el) => el.message);
    outStatusCode = 400;
    outStatus = "fail";
    outMessage = `Invalid input data: ${errors.join(". ")}`;
  } else if (err.code === 11000) {
    const field = Object.keys(err.keyValue || {})[0] || "field";
    outStatusCode = 400;
    outStatus = "fail";
    outMessage = `A record with that ${field} already exists!`;
  } else if (err.name === "CastError") {
    outStatusCode = 400;
    outStatus = "fail";
    outMessage = `Invalid ${err.path}: ${err.value}`;
  } else if (err.name === "MulterError") {
    outStatusCode = 400;
    outStatus = "fail";
    outMessage = err.code === "LIMIT_FILE_SIZE"
      ? "Uploaded file exceeds the 5MB size limit."
      : err.message;
  } else if (err.type === "entity.too.large") {
    outStatusCode = 413;
    outStatus = "fail";
    outMessage = "Request payload is too large.";
  } else if (err.name === "JsonWebTokenError") {
    outStatusCode = 401;
    outStatus = "fail";
    outMessage = "Invalid token. Please log in again!";
  } else if (err.name === "TokenExpiredError") {
    outStatusCode = 401;
    outStatus = "fail";
    outMessage = "Your token has expired! Please log in again.";
  } else if (!err.isOperational && outStatusCode >= 500 && !isDev) {
    outMessage = "Something went wrong on our end. Please try again in a moment.";
  }

  res.status(outStatusCode).json({
    status: outStatus,
    message: outMessage,
    ...(isDev && { stack: err.stack }),
  });
});

module.exports = app;
