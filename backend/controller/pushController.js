const PushSubscription = require("../models/pushSubscriptionSchema");
const catchAsync = require("../utils/catchAsyncError");
const AppError = require("../utils/appError");
const {
  isWebPushConfigured,
  getVapidPublicKey,
} = require("../utils/webPushService");

exports.getVapidPublicKey = (req, res) => {
  res.status(200).json({
    status: "success",
    data: {
      publicKey: getVapidPublicKey(),
      enabled: isWebPushConfigured(),
    },
  });
};

exports.subscribe = catchAsync(async (req, res, next) => {
  const body = req.body?.subscription || req.body || {};
  const endpoint = typeof body.endpoint === "string" ? body.endpoint.trim() : "";
  const p256dh = typeof body.keys?.p256dh === "string" ? body.keys.p256dh.trim() : "";
  const auth = typeof body.keys?.auth === "string" ? body.keys.auth.trim() : "";

  if (!endpoint || !p256dh || !auth) {
    return next(
      new AppError("A valid push subscription with endpoint and keys is required.", 400)
    );
  }

  if (!/^https?:\/\//i.test(endpoint)) {
    return next(new AppError("Invalid push subscription endpoint.", 400));
  }

  const email = req.user.email || null;
  const notificationEmail = req.user.personalNotificationEmail || req.user.email || null;

  await PushSubscription.findOneAndUpdate(
    { endpoint },
    {
      $set: {
        endpoint,
        keys: { p256dh, auth },
        user: req.user._id,
        email,
        notificationEmail,
        userAgent: String(req.headers["user-agent"] || "").slice(0, 500),
      },
    },
    { upsert: true, new: true, setDefaultsOnInsert: true }
  );

  res.status(201).json({
    status: "success",
    message: "Push subscription saved.",
  });
});

exports.unsubscribe = catchAsync(async (req, res, next) => {
  const body = req.body?.subscription || req.body || {};
  const endpoint = typeof body.endpoint === "string" ? body.endpoint.trim() : "";

  if (!endpoint) {
    return next(new AppError("Push subscription endpoint is required.", 400));
  }

  await PushSubscription.deleteOne({ endpoint, user: req.user._id });

  res.status(200).json({
    status: "success",
    message: "Push subscription removed.",
  });
});
