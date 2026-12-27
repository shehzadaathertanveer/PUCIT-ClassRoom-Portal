const jwt = require('jsonwebtoken');
const mongoose = require('mongoose');
const User = require('../models/userSchema');
const Classroom = require('../models/classRoomSchema');
const Labroom = require('../models/labSchema');
const catchAsync = require('../utils/catchAsyncError');
const AppError = require('../utils/appError');

// =============================================================================
// 0. LAST-ACTIVE TRACKING (shared by auth middleware and heartbeat pings)
// =============================================================================
// A user is "active" while they use any protected part of the portal. Writes
// are throttled per user so a burst of parallel requests only produces one
// `lastActive` update. The timestamp is awaited (not fire-and-forget) so the
// Admin Activity Log never misses a write when a request finishes quickly.
const ACTIVITY_WRITE_THROTTLE_MS = 30 * 1000;
const lastActivityWriteAt = new Map();

const pruneActivityThrottleMap = (nowMs) => {
  if (lastActivityWriteAt.size <= 5000) return;
  const cutoff = nowMs - 30 * 60 * 1000;
  for (const [id, writtenAt] of lastActivityWriteAt) {
    if (writtenAt < cutoff) lastActivityWriteAt.delete(id);
  }
};

const touchLastActive = async (user, { force = false } = {}) => {
  const userId = user && (user._id || (typeof user === 'string' ? user : null));
  if (!userId) return null;

  const id = String(userId);
  const nowMs = Date.now();
  const lastWrittenMs = lastActivityWriteAt.get(id) || 0;
  const lastActiveMs =
    user && typeof user === 'object' && user.lastActive
      ? new Date(user.lastActive).getTime() || 0
      : 0;

  // Throttle against the freshest of (in-memory write, stored lastActive).
  const freshestMs = Math.max(lastWrittenMs, lastActiveMs);
  if (!force && freshestMs && nowMs - freshestMs < ACTIVITY_WRITE_THROTTLE_MS) {
    return null;
  }

  const now = new Date(nowMs);
  lastActivityWriteAt.set(id, nowMs);
  pruneActivityThrottleMap(nowMs);

  if (user && typeof user === 'object') user.lastActive = now;

  try {
    await User.updateOne({ _id: id }, { $set: { lastActive: now } });
    return now;
  } catch (err) {
    // Let the next request retry instead of suppressing writes for 30s.
    lastActivityWriteAt.delete(id);
    return null;
  }
};

// =============================================================================
// 1. PROTECT ROUTES (Ensures user is logged in with a valid JWT)
// =============================================================================
exports.protect = catchAsync(async (req, res, next) => {
  let token;

  // Check for Bearer token in headers
  if (
    req.headers.authorization &&
    req.headers.authorization.startsWith('Bearer')
  ) {
    token = req.headers.authorization.split(' ')[1];
  }

  if (!token || token === 'null' || token === 'undefined') {
    return next(
      new AppError('You are not logged in! Please log in to get access.', 401)
    );
  }

  // Safely verify JWT Token
  let decoded;
  try {
    decoded = jwt.verify(token, process.env.JWT_SECRET);
  } catch (err) {
    if (err.name === 'TokenExpiredError') {
      return next(new AppError('Your session has expired! Please log in again.', 401));
    }
    return next(new AppError('Invalid authentication token! Please log in again.', 401));
  }

  // Check if user still exists in database
  const currentUser = await User.findById(decoded.id);
  if (!currentUser) {
    return next(
      new AppError('The user belonging to this token no longer exists.', 401)
    );
  }

  // Check if password was changed after token was issued (if method exists on schema)
  if (typeof currentUser.changedPasswordAfter === 'function' && currentUser.changedPasswordAfter(decoded.iat)) {
    return next(
      new AppError('User recently changed password! Please log in again.', 401)
    );
  }

  // Block accounts that require email verification until OTP is completed
  if (currentUser.requiresEmail && !currentUser.isEmailVerified) {
    return next(
      new AppError(
        'Your email address is not verified! Please complete OTP verification.',
        403
      )
    );
  }

  // Restrict unapproved PENDING_TEACHER accounts
  if (
    currentUser.role === 'PENDING_TEACHER' &&
    !currentUser.isApprovedByAdmin
  ) {
    return next(
      new AppError(
        'Your teacher account is pending Admin approval. Access restricted.',
        403
      )
    );
  }

  // Track last activity for the admin Activity Log. Awaited so every request
  // that should count actually persists, while the per-user throttle keeps
  // normal browsing from writing to MongoDB on every single request.
  await touchLastActive(currentUser);

  // Attach user object to req for downstream controllers
  req.user = currentUser;
  next();
});

exports.touchLastActive = touchLastActive;

// =============================================================================
// 2. RESTRICT TO GLOBAL ROLES (e.g. 'ADMIN', 'TEACHER')
// =============================================================================
exports.restrictTo = (...roles) => {
  return (req, res, next) => {
    if (!req.user || !roles.includes(req.user.role)) {
      return next(
        new AppError('You do not have permission to perform this action!', 403)
      );
    }
    next();
  };
};

// =============================================================================
// 3. RESTRICT TO CLASS STAFF (Context-Aware TA & Teacher Authorization)
// =============================================================================
exports.restrictToClassStaff = catchAsync(async (req, res, next) => {
  const user = req.user;

  // Admins and Teachers pass automatically
  if (['ADMIN', 'TEACHER'].includes(user.role)) {
    return next();
  }

  // Safely extract classroom ID from params, body (if present), or query strings
  const classroomId = 
    req.params.classroomId || 
    (req.body && (req.body.classroomId || req.body.classId || req.body.courseId || req.body.classroom)) || 
    req.query.classroomId || 
    req.query.classId;

  if (!classroomId || !mongoose.Types.ObjectId.isValid(classroomId)) {
    return next(new AppError('A valid Classroom ID is required to verify privileges.', 400));
  }

  const classroom = await Classroom.findById(classroomId);
  if (!classroom) {
    return next(new AppError('Classroom not found.', 404));
  }

  // Safely handle both populated and unpopulated teacher fields
  const teacherId = classroom.teacher?._id || classroom.teacher;
  const isClassTeacher = teacherId && teacherId.toString() === user._id.toString();

  // Safely handle both populated and unpopulated TA arrays
  const isAssignedTa = classroom.tas && classroom.tas.some((ta) => {
    const taId = ta?._id || ta;
    return taId && taId.toString() === user._id.toString();
  });

  if (!isClassTeacher && !isAssignedTa) {
    return next(new AppError('You do not have staff or TA privileges for this classroom.', 403));
  }

  // Ensure req.body exists before assignment (prevents crashes on GET requests)
  if (!req.body) {
    req.body = {};
  }
  
  // Standardize req.body for downstream controllers
  req.body.classroomId = classroomId;
  next();
});

// =============================================================================
// 4. RESTRICT TO LAB STAFF (Context-Aware TA & Teacher Authorization for Labs)
// =============================================================================
exports.restrictToLabStaff = catchAsync(async (req, res, next) => {
  const user = req.user;

  // Admins and Teachers pass automatically
  if (['ADMIN', 'TEACHER'].includes(user.role)) {
    return next();
  }

  // Safely extract labroom ID from params, body, or query strings
  const labroomId = 
    req.params.labroomId || 
    (req.body && (req.body.labroomId || req.body.labId || req.body.courseId || req.body.lab)) || 
    req.query.labroomId || 
    req.query.labId;

  if (!labroomId || !mongoose.Types.ObjectId.isValid(labroomId)) {
    return next(new AppError('A valid Labroom ID is required to verify privileges.', 400));
  }

  const labroom = await Labroom.findById(labroomId);
  if (!labroom) {
    return next(new AppError('Labroom not found.', 404));
  }

  // Safely handle both populated and unpopulated lab teacher fields
  const labTeacherId = labroom.teacher?._id || labroom.teacher;
  const isLabTeacher = labTeacherId && labTeacherId.toString() === user._id.toString();

  // Safely handle both populated and unpopulated lab TA arrays
  const isAssignedTa = labroom.tas && labroom.tas.some((ta) => {
    const taId = ta?._id || ta;
    return taId && taId.toString() === user._id.toString();
  });

  if (!isLabTeacher && !isAssignedTa) {
    return next(new AppError('You do not have staff or TA privileges for this labroom.', 403));
  }

  // Ensure req.body exists before assignment
  if (!req.body) {
    req.body = {};
  }
  
  // Standardize req.body for downstream controllers
  req.body.labroomId = labroomId;
  next();
});