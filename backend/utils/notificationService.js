const User = require("../models/userSchema");
const Notification = require("../models/notificationSchema");

const normalizeEmail = (value) => String(value || "").trim().toLowerCase();

const cleanText = (value, maxLength) =>
  String(value || "")
    .replace(/<[^>]*>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, maxLength);

const normalizeUrl = (value) => {
  const raw = String(value || "").trim();
  if (!raw) return "/";
  if (/^https?:\/\//i.test(raw) || raw.startsWith("/")) return raw;
  return `/${raw}`;
};

const findUserByEmail = async (email) => {
  const target = normalizeEmail(email);
  if (!target) return null;
  return User.findOne({
    $or: [{ email: target }, { personalNotificationEmail: target }],
  })
    .select("_id name email personalNotificationEmail notificationsEnabled")
    .lean();
};

// Persist one in-app notification for the matching recipient user. OTP flows
// intentionally skip this helper so one-time codes are never kept in the inbox.
const createInAppNotification = async ({
  user = null,
  to = "",
  title,
  body,
  url = "/",
  kind = "general",
} = {}) => {
  try {
    const recipient = user?._id ? user : await findUserByEmail(to);
    if (!recipient?._id) return null;
    if (recipient.notificationsEnabled === false) return null;

    const safeTitle = cleanText(title, 160) || "The Classroom";
    const safeBody = cleanText(body, 500);

    const doc = await Notification.create({
      user: recipient._id,
      title: safeTitle,
      body: safeBody,
      url: normalizeUrl(url),
      kind: cleanText(kind, 40) || "general",
    });

    return doc.toObject();
  } catch (err) {
    console.warn("[notification] Could not save in-app notification:", err?.message || err);
    return null;
  }
};

module.exports = {
  normalizeEmail,
  normalizeUrl,
  cleanText,
  findUserByEmail,
  createInAppNotification,
};
