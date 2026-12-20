const PushSubscription = require("../models/pushSubscriptionSchema");
const catchAsync = require("../utils/catchAsyncError");
const AppError = require("../utils/appError");
const {
  isWebPushConfigured,
  getVapidPublicKey,
  sendWebPushToUser,
  getUserPushSubscriptionCount,
} = require("../utils/webPushService");
const { createInAppNotification } = require("../utils/notificationService");

exports.getVapidPublicKey = (req, res) => {
  res.status(200).json({
    status: "success",
    data: {
      publicKey: getVapidPublicKey(),
      enabled: isWebPushConfigured(),
    },
  });
};

exports.getPushStatus = catchAsync(async (req, res) => {
  const subscriptions = await getUserPushSubscriptionCount(req.user);
  res.status(200).json({
    status: "success",
    data: {
      configured: isWebPushConfigured(),
      publicKey: getVapidPublicKey(),
      subscriptions,
      subscriptionCount: subscriptions,
      notificationsEnabled: req.user.notificationsEnabled !== false,
    },
  });
});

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

  const email = req.user.email ? String(req.user.email).toLowerCase() : null;
  const notificationEmail = req.user.personalNotificationEmail
    ? String(req.user.personalNotificationEmail).toLowerCase()
    : email;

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
    { upsert: true, returnDocument: 'after', setDefaultsOnInsert: true }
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

// Send a diagnostic notification to the logged-in user's subscribed devices.
// Also saves an in-app notification so the banner/bubble can be verified.
exports.sendTestPush = catchAsync(async (req, res, next) => {
  if (!isWebPushConfigured()) {
    return next(
      new AppError(
        "Push notifications are not configured on the server. Set VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY and VAPID_SUBJECT in the backend environment.",
        503
      )
    );
  }

  const title = "Test notification";
  const body = "Push notifications are working on this device.";
  const url = "/";
  const kind = "test";

  const notification = await createInAppNotification({
    user: req.user,
    title,
    body,
    url,
    kind,
  });

  const result = await sendWebPushToUser(req.user, {
    title,
    body,
    url,
    kind,
    notificationId: notification?._id ? String(notification._id) : "",
  });

  const message =
    result.total === 0
      ? "No push subscription was found for your account on this device. Tap “Enable” first."
      : result.sent > 0
        ? `Test push accepted by ${result.sent} of ${result.total} subscribed device${result.total === 1 ? "" : "s"}.`
        : `Push delivery failed for ${result.failed} device${result.failed === 1 ? "" : "s"}. Check the server logs.`;

  res.status(200).json({
    status: "success",
    message,
    data: {
      configured: true,
      subscriptions: result.total,
      sent: result.sent,
      failed: result.failed,
      total: result.total,
      message,
      notification,
    },
  });
});
