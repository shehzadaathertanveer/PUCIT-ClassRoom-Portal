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

const normalizeEmail = (value) => String(value || "").trim().toLowerCase();

const isWebPushConfigured = () =>
  Boolean(envVal("VAPID_PUBLIC_KEY") && envVal("VAPID_PRIVATE_KEY"));

const getVapidPublicKey = () => envVal("VAPID_PUBLIC_KEY") || null;

let vapidConfiguredFor = "";
let vapidErrorLoggedFor = "";

const resolveVapidSubject = () => {
  let subject =
    envVal("VAPID_SUBJECT") ||
    envVal("VAPID_EMAIL") ||
    (() => {
      const firstClient = envVal("CLIENT_URL").split(",")[0]?.trim();
      try {
        return `mailto:admin@${new URL(firstClient).hostname}`;
      } catch {
        return "mailto:admin@localhost";
      }
    })();

  // web-push requires a mailto: or https: subject.
  if (subject && !subject.includes(":") && subject.includes("@")) {
    subject = `mailto:${subject}`;
  }
  return subject;
};

const ensureVapidDetails = () => {
  const publicKey = envVal("VAPID_PUBLIC_KEY");
  const privateKey = envVal("VAPID_PRIVATE_KEY");
  if (!publicKey || !privateKey) return false;

  const subject = resolveVapidSubject();
  const fingerprint = `${publicKey}|${privateKey}|${subject}`;
  if (vapidConfiguredFor === fingerprint) return true;

  try {
    webpush.setVapidDetails(subject, publicKey, privateKey);
    vapidConfiguredFor = fingerprint;
    return true;
  } catch (err) {
    const message = err?.message || String(err);
    if (vapidErrorLoggedFor !== fingerprint) {
      console.error(`[webPush] Invalid VAPID configuration: ${message}`);
      vapidErrorLoggedFor = fingerprint;
    }
    return false;
  }
};

if (!isWebPushConfigured()) {
  console.warn(
    "[webPush] VAPID_PUBLIC_KEY / VAPID_PRIVATE_KEY are not configured. Push notifications are disabled until those environment variables are set."
  );
}

const normalizeUrl = (value) => {
  const raw = String(value || "").trim();
  if (!raw) return "/";
  if (/^https?:\/\//i.test(raw) || raw.startsWith("/")) return raw;
  return `/${raw}`;
};

const buildUserSubscriptionQuery = (user = {}) => {
  const clauses = [];
  if (user?._id) clauses.push({ user: user._id });

  const email = normalizeEmail(user?.email);
  const notificationEmail = normalizeEmail(user?.personalNotificationEmail || user?.email);

  if (email) {
    clauses.push({ email });
    clauses.push({ notificationEmail: email });
  }
  if (notificationEmail) {
    clauses.push({ notificationEmail });
  }

  return clauses.length ? { $or: clauses } : null;
};

const buildEmailSubscriptionQuery = (target, user = null) => {
  const clauses = [{ email: target }, { notificationEmail: target }];
  if (user?._id) clauses.push({ user: user._id });
  return { $or: clauses };
};

const deliverToSubscriptions = async (subscriptions, payload = {}) => {
  const total = Array.isArray(subscriptions) ? subscriptions.length : 0;
  if (!total || !ensureVapidDetails()) return { sent: 0, failed: 0, total };

  const title =
    String(payload.title || payload.subject || "The Classroom").trim() ||
    "The Classroom";
  const body = String(payload.body || "")
    .replace(/<[^>]*>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 240);

  const notificationId = payload.notificationId ? String(payload.notificationId) : "";
  const tag = payload.tag
    ? String(payload.tag)
    : notificationId
      ? `notif-${notificationId}`
      : undefined;

  const message = JSON.stringify({
    title,
    body,
    url: normalizeUrl(payload.url),
    icon: payload.icon || DEFAULT_ICON,
    badge: payload.badge || DEFAULT_BADGE,
    kind: payload.kind || "general",
    notificationId: notificationId || undefined,
    ...(tag ? { tag } : {}),
    sentAt: new Date().toISOString(),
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
        const statusCode = err?.statusCode;
        if (statusCode === 404 || statusCode === 410) {
          await PushSubscription.deleteOne({ _id: subscription._id }).catch(() => {});
          console.warn(
            `[webPush] Removed expired subscription ${subscription._id} (${statusCode}).`
          );
        } else {
          const detail =
            typeof err?.body === "string" ? err.body.replace(/\s+/g, " ").slice(0, 240) : "";
          console.warn(
            `[webPush] Delivery failed for subscription ${subscription._id}: ${statusCode || ""} ${err?.message || err}${detail ? ` | ${detail}` : ""}`
          );
        }
      }
    })
  );

  return { sent, failed, total };
};

// Send a Web Push notification to every subscription belonging to `email`
// (matches the account's login email, personal notification email, or user id).
// Never throws; expired endpoints (404/410) are pruned automatically.
const sendWebPushToEmail = async (email, payload = {}) => {
  const target = normalizeEmail(email);
  if (!target || !ensureVapidDetails()) return { sent: 0, failed: 0, total: 0 };

  try {
    const user = await User.findOne({
      $or: [{ email: target }, { personalNotificationEmail: target }],
    })
      .select("_id name email personalNotificationEmail notificationsEnabled")
      .lean();

    if (user && user.notificationsEnabled === false) {
      return { sent: 0, failed: 0, total: 0, skipped: true };
    }

    const subscriptions = await PushSubscription.find(
      buildEmailSubscriptionQuery(target, user)
    ).lean();

    return await deliverToSubscriptions(subscriptions, payload);
  } catch (err) {
    console.warn("[webPush] Could not dispatch push notification:", err?.message || err);
    return { sent: 0, failed: 0, total: 0 };
  }
};

// Send a Web Push notification to the subscriptions linked to a known user.
const sendWebPushToUser = async (userOrId, payload = {}) => {
  if (!ensureVapidDetails()) return { sent: 0, failed: 0, total: 0 };

  try {
    let user = userOrId;
    if (!user || typeof user !== "object" || !user.email) {
      const id = userOrId?._id || userOrId;
      if (!id) return { sent: 0, failed: 0, total: 0 };
      user = await User.findById(id)
        .select("_id name email personalNotificationEmail notificationsEnabled")
        .lean();
    }
    if (!user?._id) return { sent: 0, failed: 0, total: 0 };
    if (user.notificationsEnabled === false) {
      return { sent: 0, failed: 0, total: 0, skipped: true };
    }

    const query = buildUserSubscriptionQuery(user);
    if (!query) return { sent: 0, failed: 0, total: 0 };

    const subscriptions = await PushSubscription.find(query).lean();
    return await deliverToSubscriptions(subscriptions, payload);
  } catch (err) {
    console.warn("[webPush] Could not dispatch push notification:", err?.message || err);
    return { sent: 0, failed: 0, total: 0 };
  }
};

// Remove every stored push endpoint for a user (used when they switch
// notifications off in settings).
const removeAllPushSubscriptionsForUser = async (userOrId) => {
  try {
    let user = userOrId;
    if (!user || typeof user !== "object" || !user.email) {
      const id = userOrId?._id || userOrId;
      if (!id) return 0;
      user = await User.findById(id)
        .select("_id email personalNotificationEmail")
        .lean();
    }
    const query = buildUserSubscriptionQuery(user);
    if (!query) return 0;
    const result = await PushSubscription.deleteMany(query);
    return result?.deletedCount || 0;
  } catch (err) {
    console.warn("[webPush] Could not remove push subscriptions:", err?.message || err);
    return 0;
  }
};

const getUserPushSubscriptionCount = async (userOrId) => {
  try {
    let user = userOrId;
    if (!user || typeof user !== "object" || !user.email) {
      const id = userOrId?._id || userOrId;
      if (!id) return 0;
      user = await User.findById(id)
        .select("_id email personalNotificationEmail")
        .lean();
    }
    if (!user?._id) return 0;

    const query = buildUserSubscriptionQuery(user);
    if (!query) return 0;

    return await PushSubscription.countDocuments(query);
  } catch (err) {
    console.warn("[webPush] Could not count push subscriptions:", err?.message || err);
    return 0;
  }
};

module.exports = {
  isWebPushConfigured,
  getVapidPublicKey,
  sendWebPushToEmail,
  sendWebPushToUser,
  getUserPushSubscriptionCount,
  removeAllPushSubscriptionsForUser,
};
