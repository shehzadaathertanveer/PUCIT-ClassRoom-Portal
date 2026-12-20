const mongoose = require("mongoose");
const Notification = require("../models/notificationSchema");
const catchAsync = require("../utils/catchAsyncError");
const AppError = require("../utils/appError");

exports.getNotifications = catchAsync(async (req, res) => {
  const parsedLimit = Number.parseInt(req.query.limit, 10);
  const limit = Number.isFinite(parsedLimit)
    ? Math.min(Math.max(parsedLimit, 1), 100)
    : 30;

  const [notifications, unreadCount] = await Promise.all([
    Notification.find({ user: req.user._id })
      .sort({ createdAt: -1 })
      .limit(limit)
      .lean(),
    Notification.countDocuments({ user: req.user._id, readAt: null }),
  ]);

  res.status(200).json({
    status: "success",
    data: {
      notifications,
      unreadCount,
    },
  });
});

exports.markNotificationRead = catchAsync(async (req, res, next) => {
  const { id } = req.params;
  if (!mongoose.Types.ObjectId.isValid(id)) {
    return next(new AppError("Notification not found.", 404));
  }

  const notification = await Notification.findOneAndUpdate(
    { _id: id, user: req.user._id },
    { $set: { readAt: new Date() } },
    { returnDocument: 'after' }
  ).lean();

  if (!notification) {
    return next(new AppError("Notification not found.", 404));
  }

  const unreadCount = await Notification.countDocuments({
    user: req.user._id,
    readAt: null,
  });

  res.status(200).json({
    status: "success",
    data: {
      notification,
      unreadCount,
    },
  });
});

exports.markAllNotificationsRead = catchAsync(async (req, res) => {
  const now = new Date();
  await Notification.updateMany(
    { user: req.user._id, readAt: null },
    { $set: { readAt: now } }
  );

  res.status(200).json({
    status: "success",
    data: {
      unreadCount: 0,
    },
  });
});
