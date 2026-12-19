const webpush = require("web-push");
const User = require("../models/userSchema");
const PushSubscription = require("../models/pushSubscriptionSchema");

// Read an env var, treating whitespace-only values as "not set".
const envVal = (key) => {
  const value = process.env[key];
  return typeof value === "string" && value.trim() ? value.trim() : "";
};

const DEFAULT_ICON = "/icons/icon-192x192.png";
const DEFAULT_BADGE = "/icons/icon-96x96.png";

const isWebPushConfigured = () =>
  Boolean(envVal("VAPID_PUBLIC_KEY") && envVal("VAPID_PRIVATE_KEY"));

const getVapidPublicKey = () => envVal("VAPID_PUBLIC_KEY") || null;

let vapidConfiguredFor = "";

const ensureVapidDetails = () => {
  const publicKey = envVal("VAPID_PUBLIC_KEY");
  const privateKey = envVal("VAPID_PRIVATE_KEY");
  if (!publicKey || !privateKey) return false;

  const subject =
    envVal("VAPID_SUBJECT") ||
    envVal("VAPID_EMAIL") ||
    (() => {
      const firstClient = envVal("CLIENT_URL").split(",")[0]?.trim();
      try {
        const url = new URL(firstClient);
        return `mailto:admin@${url.hostname}`;
      } catch {
        return "mailto:admin@localhost";
      }
    })();

  const fingerprint = `${publicKey}|${privateKey}|${subject}`;
  if (vapidConfiguredFor !== fingerprint) {
    webpush.setVapidDetails(subject, publicKey, privateKey);
    vapidConfiguredFor = fingerprint;
  }
  return true;
};

const normalizeUrl = (value) => {
  const raw = String(value || "").trim();
  if (!raw) return "/";
  if (/^https?:\/\//i.test(raw) || raw.startsWith("/")) return raw;
  return `/${raw}`;
};

// Send a Web Push notification to every subscription belonging to `email`
// (matches the account's login email, personal notification email, or user id).
// Never throws; expired endpoints (404/410) are pruned automatically.
const sendWebPushToEmail = async (email, payload = {}) => {
  const target = String(email || "").trim().toLowerCase();
  if (!target || !ensureVapidDetails()) return { sent: 0, failed: 0 };

  try {
    const user = await User.findOne({
      $or: [{ email: target }, { personalNotificationEmail: target }],
    })
      .select("_id")
      .lean();

    const orClauses = [{ email: target }, { notificationEmail: target }];
    if (user?._id) orClauses.push({ user: user._id });

    const subscriptions = await PushSubscription.find({ $or: orClauses }).lean();
    if (!subscriptions.length) return { sent: 0, failed: 0 };

    const title =
      String(payload.title || payload.subject || "The Classroom").trim() ||
      "The Classroom";
    const body = String(payload.body || "")
      .replace(/<[^>]*>/g, " ")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 240);

    const message = JSON.stringify({
      title,
      body,
      url: normalizeUrl(payload.url),
      icon: payload.icon || DEFAULT_ICON,
      badge: payload.badge || DEFAULT_BADGE,
      ...(payload.tag ? { tag: String(payload.tag) } : {}),
    });

    const options = {
      TTL: Number(payload.ttl) > 0 ? Number(payload.ttl) : 60 * 60 * 24,
      urgency: payload.urgency || "normal",
    };

    let sent = 0;
    let failed = 0;

    await Promise.all(
      subscriptions.map(async (subscription) => {
        try {
          await webpush.sendNotification(
            {
              endpoint: subscription.endpoint,
              keys: subscription.keys,
            },
            message,
            options
          );
          sent += 1;
        } catch (err) {
          failed += 1;
          if (err?.statusCode === 404 || err?.statusCode === 410) {
            await PushSubscription.deleteOne({ _id: subscription._id }).catch(
              () => {}
            );
          } else {
            console.warn(
              `[webPush] Delivery failed for subscription ${subscription._id}: ${err?.statusCode || ""} ${err?.message || err}`
            );
          }
        }
      })
    );

    return { sent, failed };
  } catch (err) {
    console.warn("[webPush] Could not dispatch push notification:", err?.message || err);
    return { sent: 0, failed: 0 };
  }
};

module.exports = {
  isWebPushConfigured,
  getVapidPublicKey,
  sendWebPushToEmail,
};
