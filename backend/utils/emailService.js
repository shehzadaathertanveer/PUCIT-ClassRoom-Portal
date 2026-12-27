const https = require("https");
const nodemailer = require("nodemailer");
const PlatformSetting = require("../models/platformSettingSchema");
const { sendWebPushToEmail } = require("./webPushService");
const { createInAppNotification } = require("./notificationService");

// Read an env var, treating whitespace-only values as "not set". This matters
// because a blank `KEY=` line in one env file must not shadow a real value from
// another file or from the hosting dashboard.
const envVal = (key) => {
  const value = process.env[key];
  return typeof value === "string" && value.trim() ? value.trim() : "";
};

// Brevo API keys look like "xkeysib-..."; SMTP keys look like "xsmtpsib-...".
const isBrevoApiKey = (value) => /^xkeysib-/i.test(value || "");
const isBrevoSmtpKey = (value) => /^xsmtpsib-/i.test(value || "");

// Collect every usable Brevo API key. Accept it from either variable because the
// names have been swapped by mistake in the past; ignore SMTP keys here — they
// can never authenticate the REST API.
const getBrevoApiKeys = () => {
  const candidates = [envVal("BREVO_API_KEY"), envVal("BREVO_SMTP_PASS")];
  const keys = candidates.filter((value) => isBrevoApiKey(value));
  // Legacy: an unprefixed key was historically used directly as the API key.
  for (const value of candidates) {
    if (value && !isBrevoApiKey(value) && !isBrevoSmtpKey(value) && !keys.includes(value)) {
      keys.push(value);
    }
  }
  return [...new Set(keys)];
};

// Brevo SMTP credentials. The SMTP login is the Brevo account email; the
// password is the SMTP key. Be forgiving about where they were stored.
const getBrevoSmtpCredentials = () => {
  const user = envVal("BREVO_SMTP_USER") || envVal("EMAIL_USER");
  let pass = envVal("BREVO_SMTP_PASS");
  if (isBrevoApiKey(pass)) pass = ""; // an API key cannot log in to SMTP
  if (!pass && isBrevoSmtpKey(envVal("BREVO_API_KEY"))) pass = envVal("BREVO_API_KEY");
  if (!pass && isBrevoSmtpKey(envVal("EMAIL_PASS"))) pass = envVal("EMAIL_PASS");
  return { user, pass };
};

const getGmailCredentials = () => ({
  user: envVal("EMAIL_USER"),
  pass: envVal("EMAIL_PASS"),
});

const getEmailProviderStatus = () => ({
  brevoApi: getBrevoApiKeys().length > 0,
  brevoSmtp: Boolean(getBrevoSmtpCredentials().user && getBrevoSmtpCredentials().pass),
  gmailSmtp: Boolean(getGmailCredentials().user && getGmailCredentials().pass),
  sender:
    envVal("BREVO_FROM_EMAIL") || envVal("EMAIL_USER") || envVal("BREVO_SMTP_USER") || null,
});

// Guard against accidental duplicate deliveries: if the exact same email
// (recipient + subject) was already delivered within the window, drop it. This
// catches a controller action firing twice or a client retry. Different
// recipients (bulk mail) use different keys, so distinct mail is unaffected.
const recentSends = new Map();
const DUPLICATE_WINDOW_MS = 90 * 1000;

const wasSentRecently = (to, subject) => {
  const key = `${String(to).toLowerCase()}|${subject}`;
  const sentAt = recentSends.get(key);
  if (!sentAt) return false;
  if (Date.now() - sentAt > DUPLICATE_WINDOW_MS) {
    recentSends.delete(key);
    return false;
  }
  return true;
};

const markSent = (to, subject) => {
  const key = `${String(to).toLowerCase()}|${subject}`;
  const now = Date.now();
  for (const [k, sentAt] of recentSends) {
    if (now - sentAt > DUPLICATE_WINDOW_MS) recentSends.delete(k);
  }
  recentSends.set(key, now);
};

const configuredProviders = Object.entries(getEmailProviderStatus())
  .filter(([key, value]) => key !== "sender" && value)
  .map(([key]) => key);
if (configuredProviders.length > 0) {
  console.log(`[emailService] Providers available: ${configuredProviders.join(", ")}`);
} else {
  console.warn(
    "[emailService] NO email provider is configured. Set BREVO_API_KEY, BREVO_SMTP_USER/BREVO_SMTP_PASS, or EMAIL_USER/EMAIL_PASS.",
  );
}

// ---------------------------------------------------------------------------
// Daily email quota accounting (fixed calendar-day window).
//
//   dailyQuotaHardCap   total NON-OTP emails allowed per calendar day
//                       (default 300). Once reached, every ordinary email is
//                       refused and sendStyledEmail returns false. OTP /
//                       critical mail (registration, password recovery, inbox
//                       activation) ALWAYS goes through — the cap exists purely
//                       to reserve the daily budget for exactly those
//                       verification emails, so students can ALWAYS register or
//                       recover a password even when the cap is exhausted, and
//                       everything returns to normal after the next reset.
//
//   otpReserveThreshold once this many emails were sent **today**, only OTP
//                       mail is sent — routine notifications are dropped loudly
//                       (returns false). This guarantees users can always
//                       register/recover a password even near the daily ceiling.
//                       Default 250.
//
//   importantThreshold  optional middle layer: above it, routine notifications
//                       are dropped but critical + important admin mail still
//                       goes. Default = dailyQuotaHardCap (DISABLED).
//
// All three can be changed LIVE by an ADMIN from the dashboard. They are
// stored in PlatformSetting("emailQuotaConfig"); the EMAIL_* env vars below act
// only as fallback defaults. The daily counter lives in PlatformSetting
// ("emailQuota") so restarts do not reset it, and it auto-resets at
// EMAIL_QUOTA_RESET_TIME (default 05:11) in EMAIL_QUOTA_RESET_TIMEZONE (default
// Asia/Karachi) even if no email is sent that day.
// ---------------------------------------------------------------------------

// Coerce a value into a non-negative integer, or null if invalid/unset.
const asQuotaInt = (x) => {
  const n = Number(x);
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : null;
};

// Effective quota settings (admin-overridable from the dashboard).
const getEmailQuotaConfig = async () => {
  const doc = await PlatformSetting.findOne({ key: "emailQuotaConfig" }).lean();
  const v = doc?.value || {};
  const envDaily = asQuotaInt(process.env.EMAIL_DAILY_QUOTA) ?? 300;
  const envReserve = asQuotaInt(process.env.EMAIL_OTP_RESERVE);
  const envImportant = asQuotaInt(process.env.EMAIL_IMPORTANT_THRESHOLD);
  const envHard = asQuotaInt(process.env.EMAIL_HARD_CAP) ?? 300;

  const dailyQuota = asQuotaInt(v.dailyQuota) ?? envDaily;
  const otpReserve = asQuotaInt(v.otpReserveThreshold) ?? (envReserve !== null ? envReserve : 250);
  const important = asQuotaInt(v.importantThreshold) ?? (envImportant !== null ? envImportant : dailyQuota);

  const safeDaily = Math.max(1, dailyQuota);
  // hardCeiling = the ABSOLUTE wall for the day (defaults to the provider's
  // real limit, e.g. Brevo 300/day). Once reached, EVERY email — even OTP —
  // is refused and callers surface the "try again tomorrow" message.
  const hardCeiling = Math.max(envHard, safeDaily);
  return {
    dailyQuota: safeDaily,
    otpReserveThreshold: Math.min(Math.max(1, otpReserve), safeDaily),
    importantThreshold: Math.min(Math.max(1, important), safeDaily),
    hardCeiling,
  };
};

// Quota settings derived purely from env vars, used when the database read
// fails so a transient DB problem can never stop us from sending email.
const getEnvQuotaConfig = () => {
  const dailyQuota = Math.max(1, asQuotaInt(process.env.EMAIL_DAILY_QUOTA) ?? 300);
  const otpReserve = asQuotaInt(process.env.EMAIL_OTP_RESERVE) ?? 250;
  const important = asQuotaInt(process.env.EMAIL_IMPORTANT_THRESHOLD) ?? dailyQuota;
  const hardCeiling = Math.max(asQuotaInt(process.env.EMAIL_HARD_CAP) ?? 300, dailyQuota);
  return {
    dailyQuota,
    otpReserveThreshold: Math.min(Math.max(1, otpReserve), dailyQuota),
    importantThreshold: Math.min(Math.max(1, important), dailyQuota),
    hardCeiling,
  };
};

// Persist admin changes to the quota settings and return the fresh status.
const updateEmailQuotaConfig = async (fields = {}) => {
  const daily = asQuotaInt(fields.dailyQuota);
  const reserve = asQuotaInt(fields.otpReserveThreshold);
  const important = asQuotaInt(fields.importantThreshold);

  const cleaned = {};
  if (daily !== null) cleaned.dailyQuota = daily;
  if (reserve !== null) cleaned.otpReserveThreshold = reserve;
  if (important !== null) cleaned.importantThreshold = important;
  if (Object.keys(cleaned).length === 0) {
    throw new Error("Provide at least one valid quota setting (numbers only).");
  }

  const existing = await PlatformSetting.findOne({ key: "emailQuotaConfig" }).lean();
  await PlatformSetting.updateOne(
    { key: "emailQuotaConfig" },
    { $set: { value: { ...(existing?.value || {}), ...cleaned } } },
    { upsert: true }
  );
  return getEmailQuotaStatus();
};

// Admin shortcut: zero the daily counter immediately (useful if quota was
// consumed by notifications and OTP capacity is needed before 05:11).
const resetEmailQuotaCounter = async () => {
  const now = Date.now();
  await PlatformSetting.updateOne(
    { key: "emailQuota" },
    { $set: { value: { sent: 0, startedAt: now, resetAt: getNextResetAt(now) } } },
    { upsert: true }
  );
  return getEmailQuotaStatus();
};

const RESET_TIME = (process.env.EMAIL_QUOTA_RESET_TIME || "05:11").trim();
const RESET_TIMEZONE = process.env.EMAIL_QUOTA_RESET_TIMEZONE || "Asia/Karachi";
const [RESET_HOUR, RESET_MINUTE] = RESET_TIME.split(":").map(Number);

// Zoned wall-clock fields for a given instant in RESET_TIMEZONE.
const zonedPartsOf = (date) => {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: RESET_TIMEZONE,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).formatToParts(date);
  const map = {};
  for (const p of parts) map[p.type] = parseInt(p.value, 10);
  return {
    year: map.year,
    month: map.month,
    day: map.day,
    hour: map.hour % 24,
    minute: map.minute % 60,
    second: map.second % 60,
  };
};

// Resolve a zoned wall-clock time into a real UTC epoch ms via refinement.
const wallClockToUtc = (year, month, day, hour, minute) => {
  let candidate = Date.UTC(year, month - 1, day, hour, minute, 0, 0);
  for (let i = 0; i < 3; i++) {
    const p = zonedPartsOf(new Date(candidate));
    const wallMinutes = p.hour * 60 + p.minute;
    const targetMinutes = hour * 60 + minute;
    candidate += (targetMinutes - wallMinutes) * 60000;
  }
  return candidate;
};

// Epoch ms of the next RR reset (RESET_TIME in RESET_TIMEZONE) at/after `now`.
const getNextResetAt = (now) => {
  const p = zonedPartsOf(new Date(now));
  let reset = wallClockToUtc(p.year, p.month, p.day, RESET_HOUR, RESET_MINUTE);
  if (reset <= now) {
    reset = wallClockToUtc(p.year, p.month, p.day + 1, RESET_HOUR, RESET_MINUTE);
  }
  return reset;
};

const getEmailQuotaState = async () => {
  const now = Date.now();
  const doc = await PlatformSetting.findOne({ key: "emailQuota" }).lean();

  if (!doc) {
    const resetAt = getNextResetAt(now);
    await PlatformSetting.create({
      key: "emailQuota",
      value: { sent: 0, startedAt: now, resetAt },
    });
    return { sent: 0, startedAt: now, resetAt };
  }

  const startedAt = doc.value?.startedAt || now;
  const storedResetAt = doc.value?.resetAt ? new Date(doc.value.resetAt).getTime() : getNextResetAt(startedAt);

  if (now >= storedResetAt) {
    const nextResetAt = getNextResetAt(now);
    await PlatformSetting.updateOne(
      { key: "emailQuota" },
      { $set: { value: { sent: 0, startedAt: now, resetAt: nextResetAt } } }
    );
    return { sent: 0, startedAt: now, resetAt: nextResetAt };
  }

  return { sent: doc.value?.sent || 0, startedAt, resetAt: storedResetAt };
};

const recordEmailSent = async () => {
  await PlatformSetting.updateOne({ key: "emailQuota" }, { $inc: { "value.sent": 1 } });
};

// Bookkeeping must never turn a delivered email into a reported failure. If the
// counter write fails (e.g. a brief primary failover), the mail was still sent,
// so we log the problem and continue instead of retrying other providers (which
// would deliver duplicates).
const safeRecordEmailSent = async () => {
  try {
    await recordEmailSent();
  } catch (err) {
    console.error("[emailService] Email delivered but quota counter update failed:", err.message);
  }
};

// Read the quota snapshot. If the database is unavailable we fall back to
// env-based defaults with sent=0 so that email delivery is never blocked by a
// quota read failure.
const getQuotaSnapshot = async () => {
  try {
    const [state, config] = await Promise.all([getEmailQuotaState(), getEmailQuotaConfig()]);
    return { sent: state.sent || 0, config };
  } catch (err) {
    console.error("[emailService] Quota check failed; sending without throttling:", err.message);
    return { sent: 0, config: getEnvQuotaConfig() };
  }
};

const getEmailQuotaStatus = async () => {
  const [state, config] = await Promise.all([getEmailQuotaState(), getEmailQuotaConfig()]);
  return {
    sent: state.sent,
    dailyQuota: config.dailyQuota,
    importantThreshold: config.importantThreshold,
    otpReserveThreshold: config.otpReserveThreshold,
    hardCeiling: config.hardCeiling,
    remaining: Math.max(config.hardCeiling - state.sent, 0),
    importantOnly: state.sent >= config.importantThreshold,
    otpOnly: state.sent >= config.otpReserveThreshold,
    hardLocked: state.sent >= config.hardCeiling,
    resetAt: new Date(state.resetAt).toISOString(),
  };
};

// ---------------------------------------------------------------------------
// Multi-provider styled email utility.
//
// Delivery order (first success wins):
//   1. Brevo Transactional API (api.brevo.com)  — used when a Brevo API key is
//      configured. `family: 4` forces IPv4, fixing Render's ENETUNREACH issue.
//   2. Brevo SMTP relay on port 2525             — Render Free blocks 25/465/587
//      but allows 2525. Uses BREVO_SMTP_USER + BREVO_SMTP_PASS.
//   3. Gmail SMTP via nodemailer                 — uses EMAIL_USER + EMAIL_PASS
//      (A Gmail App Password). Blocked on Render Free (465/587), so this is
//      mainly a local / paid-plan fallback.
//
// Never throws. Returns true if ANY provider delivered the email, otherwise
// logs every failure loudly and returns false so callers can surface the issue.
// ---------------------------------------------------------------------------

const EMAIL_ICONS = {
  notice: "https://img.icons8.com/material-rounded/48/f4f4f5/chat.png",
  announcement: "https://img.icons8.com/material-rounded/48/f4f4f5/chat.png",
  marks: "https://img.icons8.com/material-rounded/48/f4f4f5/bar-chart.png",
  grade: "https://img.icons8.com/material-rounded/48/f4f4f5/bar-chart.png",
  result: "https://img.icons8.com/material-rounded/48/f4f4f5/bar-chart.png",
  recheck: "https://img.icons8.com/material-rounded/48/f4f4f5/edit-property.png",
  assignment: "https://img.icons8.com/material-rounded/48/f4f4f5/task.png",
  security: "https://img.icons8.com/material-rounded/48/f4f4f5/lock.png",
  account: "https://img.icons8.com/material-rounded/48/f4f4f5/user.png",
  quota: "https://img.icons8.com/material-rounded/48/f4f4f5/settings.png",
  default: "https://img.icons8.com/material-rounded/48/f4f4f5/bell.png",
};

const resolveEmailIcon = (kind, subject) => {
  const explicit = String(kind || "").toLowerCase().trim();
  if (EMAIL_ICONS[explicit]) return EMAIL_ICONS[explicit];

  const text = String(subject || "").toLowerCase();
  if (text.includes("notice") || text.includes("announcement")) return EMAIL_ICONS.notice;
  if (text.includes("recheck")) return EMAIL_ICONS.recheck;
  if (text.includes("mark") || text.includes("grade") || text.includes("score") || text.includes("result")) return EMAIL_ICONS.marks;
  if (text.includes("assignment") || text.includes("task")) return EMAIL_ICONS.assignment;
  if (text.includes("otp") || text.includes("password") || text.includes("verify") || text.includes("activation") || text.includes("security")) return EMAIL_ICONS.security;
  return EMAIL_ICONS.default;
};

const escapeHtmlAttr = (value) => String(value || "")
  .replace(/&/g, "&amp;")
  .replace(/"/g, "&quot;")
  .replace(/</g, "&lt;")
  .replace(/>/g, "&gt;");

const buildHtml = ({ subject, title, bodyText, details = [], otpCode = null, kind = "", actionUrl = "", actionLabel = "View details" }) => {
  const timestamp = new Date().toLocaleString("en-US", {
    dateStyle: "medium",
    timeStyle: "short",
  });
  const icon = resolveEmailIcon(kind, subject);
  const clientBase = envVal("CLIENT_URL").split(",")[0]?.trim().replace(/\/+$/, "") || "";
  const logoUrl = clientBase ? `${clientBase}/logo.jpeg` : "";

  let otpBoxesHtml = "";
  if (otpCode) {
    const digits = otpCode.toString().padStart(6, "0").split("");
    otpBoxesHtml = `
      <table role="presentation" border="0" cellpadding="0" cellspacing="0" style="margin: 24px auto;">
        <tr>
          ${digits
            .map(
              (digit) => `
            <td align="center" style="width: 44px; height: 52px; background-color: #27272a; border: 1px solid #3f3f46; border-radius: 8px; font-size: 22px; font-weight: 700; color: #ffffff; font-family: monospace; text-align: center; vertical-align: middle; padding: 0 4px;">
              ${digit}
            </td>
          `,
            )
            .join('<td style="width: 8px;"></td>')}
        </tr>
      </table>
    `;
  }

  const detailsHtml =
    details.length > 0
      ? `
    <table role="presentation" border="0" cellpadding="0" cellspacing="0" width="100%" style="background-color: #18181b; border: 1px solid #27272a; border-radius: 12px; margin: 24px 0;">
      <tr>
        <td style="padding: 16px 20px;">
          ${details
            .map(
              (d) => `
            <div style="font-size: 13px; color: #a1a1aa; padding: 6px 0; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif;">
              <strong style="color: #f4f4f5; font-weight: 600;">${escapeHtmlAttr(d.label)}:</strong> <span style="color: #e4e4e7; font-weight: 500;">${escapeHtmlAttr(d.value)}</span>
            </div>
          `,
            )
            .join("")}
        </td>
      </tr>
    </table>
  `
      : "";

  const htmlContent = `
    <!DOCTYPE html>
    <html>
    <head>
      <meta charset="utf-8">
      <meta name="viewport" content="width=device-width, initial-scale=1.0">
      <title>${escapeHtmlAttr(subject)}</title>
    </head>
    <body style="background-color: #09090b; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; margin: 0; padding: 40px 0; color: #f4f4f5;">
      <table role="presentation" border="0" cellpadding="0" cellspacing="0" width="100%" style="table-layout: fixed; background-color: #09090b;">
        <tr>
          <td align="center">
            <table role="presentation" border="0" cellpadding="0" cellspacing="0" width="100%" style="max-width: 520px; background-color: #121215; border: 1px solid #27272a; border-radius: 16px; overflow: hidden; box-shadow: 0 20px 25px -5px rgba(0, 0, 0, 0.5);">

              <!-- Header Bar -->
              <tr>
                <td style="padding: 28px 32px 20px 32px; border-bottom: 1px solid #27272a;">
                  <table role="presentation" border="0" cellpadding="0" cellspacing="0" width="100%">
                    <tr>
                      <td>
                        ${logoUrl ? `<img src="${escapeHtmlAttr(logoUrl)}" alt="PUCIT Classroom Portal" width="40" height="40" style="display: block; border: 0; outline: none; text-decoration: none; border-radius: 10px; margin-bottom: 10px;" />` : ""}
                        <span style="font-size: 12px; font-weight: 700; letter-spacing: 0.05em; text-transform: uppercase; color: #f4f4f5; background: #27272a; padding: 6px 12px; border-radius: 6px; display: inline-block;">
                          PUCIT Classroom Portal
                        </span>
                      </td>
                    </tr>
                    <tr>
                      <td style="padding-top: 8px; font-size: 11px; color: #a1a1aa; font-weight: 500;">
                        Secure Academic Ecosystem
                      </td>
                    </tr>
                  </table>
                </td>
              </tr>

              <!-- Main Content Area -->
              <tr>
                <td style="padding: 32px;">
                  <table role="presentation" border="0" cellpadding="0" cellspacing="0" width="100%">
                    <tr>
                      <td style="width: 44px; height: 44px; background-color: #27272a; border: 1px solid #3f3f46; border-radius: 12px; text-align: center; vertical-align: middle;">
                        <img src="${icon}" alt="" width="24" height="24" style="display: block; margin: 0 auto; border: 0; outline: none; text-decoration: none;" />
                      </td>
                      <td style="padding-left: 14px; vertical-align: middle;">
                        <h2 style="margin: 0; font-size: 20px; font-weight: 700; color: #f4f4f5; letter-spacing: -0.025em;">
                          ${escapeHtmlAttr(title)}
                        </h2>
                      </td>
                    </tr>
                  </table>
                  <p style="margin: 16px 0 20px 0; font-size: 14px; line-height: 1.6; color: #a1a1aa;">
                    ${bodyText}
                  </p>

                  ${otpBoxesHtml}
                  ${detailsHtml}

                  ${actionUrl ? `
                  <table role="presentation" border="0" cellpadding="0" cellspacing="0" style="margin-top: 24px;">
                    <tr>
                      <td style="border-radius: 10px; background-color: #f97316;">
                        <a href="${escapeHtmlAttr(actionUrl)}" style="display: inline-block; padding: 12px 22px; font-size: 14px; font-weight: 700; color: #0b0b0d; text-decoration: none; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif;">
                          ${escapeHtmlAttr(actionLabel)}
                        </a>
                      </td>
                    </tr>
                  </table>
                  ` : ""}

                  <div style="margin-top: 32px; padding-top: 20px; border-top: 1px solid #27272a; font-size: 12px; color: #71717a; line-height: 1.5;">
                    Automated secure notification.<br>
                    <span>Timestamp: ${timestamp}</span>
                  </div>
                </td>
              </tr>

              <!-- Footer -->
              <tr>
                <td style="padding: 16px 32px; background-color: #09090b; border-top: 1px solid #27272a; text-align: center;">
                  <p style="margin: 0; font-size: 11px; color: #71717a;">
                    Independent Academic Tool • Administered by <strong style="color: #a1a1aa;">Shehzada Ather</strong>
                  </p>
                </td>
              </tr>

            </table>
          </td>
        </tr>
      </table>
    </body>
    </html>
  `;

  return htmlContent;
};

// Single Brevo Transactional API request (api.brevo.com/v3/smtp/email)
const brevoRequest = (apiKey, payload) => {
  const options = {
    hostname: "api.brevo.com",
    path: "/v3/smtp/email",
    method: "POST",
    family: 4, // Force IPv4: fixes Render ENETUNREACH / IPv6 resolution issues
    headers: {
      "accept": "application/json",
      "api-key": apiKey,
      "content-type": "application/json",
      "content-length": Buffer.byteLength(payload),
    },
    timeout: 12000,
  };

  return new Promise((resolve) => {
    const req = https.request(options, (res) => {
      let data = "";
      res.on("data", (chunk) => {
        data += chunk;
      });
      res.on("end", () => {
        if (res.statusCode >= 200 && res.statusCode < 300) {
          resolve({ ok: true, statusCode: res.statusCode });
        } else {
          resolve({ ok: false, statusCode: res.statusCode, responseBody: data });
        }
      });
    });

    req.on("error", (err) => {
      resolve({ ok: false, statusCode: 0, errorMessage: err.message });
    });

    req.on("timeout", () => {
      req.destroy();
      resolve({ ok: false, statusCode: 0, errorMessage: "connection timed out" });
    });

    req.write(payload);
    req.end();
  });
};

// Brevo Transactional Email API (api.brevo.com/v3/smtp/email)
const sendViaBrevo = async (to, subject, htmlContent) => {
  // Accept either env var name for backward compatibility. We attempt each
  // candidate that is present; invalid keys fail fast with 401 and we fall back.
  const apiKeyCandidates = getBrevoApiKeys();
  // Prefer the branded PUCIT inbox, then the SMTP login as a last resort.
  const senderEmail =
    envVal("BREVO_FROM_EMAIL") || envVal("EMAIL_USER") || envVal("BREVO_SMTP_USER");

  if (apiKeyCandidates.length === 0) {
    return { ok: false, reason: "No Brevo API key configured (BREVO_API_KEY)" };
  }
  if (!senderEmail) {
    return { ok: false, reason: "No sender configured (BREVO_FROM_EMAIL/EMAIL_USER)" };
  }

  const payload = JSON.stringify({
    sender: {
      name: "PUCIT Portal System",
      email: senderEmail,
    },
    to: [{ email: to }],
    subject: `[PUCIT Portal] ${subject}`,
    htmlContent: htmlContent,
  });

  let lastDetail = null;
  for (const apiKey of apiKeyCandidates) {
    const result = await brevoRequest(apiKey, payload);
    if (result.ok) {
      return { ok: true, via: "Brevo API" };
    }
    lastDetail = result.responseBody || result.errorMessage || `HTTP ${result.statusCode}`;
  }

  return {
    ok: false,
    reason: "Brevo API request failed for all configured keys",
    responseBody: lastDetail,
  };
};

let gmailTransporter;

let brevoSmtpTransporter;

const getBrevoSmtpTransporter = (user, pass, port) => {
  if (!brevoSmtpTransporter) {
    brevoSmtpTransporter = nodemailer.createTransport({
      host: process.env.BREVO_SMTP_HOST || "smtp-relay.brevo.com",
      port,
      secure: port === 465,
      family: 4,
      auth: { user, pass },
      connectionTimeout: 10000,
      greetingTimeout: 10000,
      socketTimeout: 12000,
    });
  }
  return brevoSmtpTransporter;
};

// Brevo SMTP relay. Port 2525 is allowed on Render Free, where 25/465/587 are
// blocked. Uses the SMTP credentials (not the API key).
const sendViaBrevoSmtp = async (to, subject, htmlContent) => {
  const { user, pass } = getBrevoSmtpCredentials();

  if (!user || !pass) {
    return { ok: false, reason: "No BREVO_SMTP_USER/EMAIL_USER or BREVO_SMTP_PASS configured" };
  }
  if (isBrevoApiKey(pass)) {
    return { ok: false, reason: "The configured Brevo SMTP password is an API key, not an SMTP key" };
  }

  const port = Number(process.env.BREVO_SMTP_PORT) || 2525;
  const fromEmail =
    envVal("BREVO_FROM_EMAIL") || envVal("EMAIL_USER") || user;
  const transporter = getBrevoSmtpTransporter(user, pass, port);

  await transporter.sendMail({
    from: `"PUCIT Portal System" <${fromEmail}>`,
    to,
    subject: `[PUCIT Portal] ${subject}`,
    html: htmlContent,
  });

  return { ok: true, via: `Brevo SMTP:${port}` };
};

const getGmailTransporter = (user, pass) => {
  if (!gmailTransporter) {
    gmailTransporter = nodemailer.createTransport({
      service: "Gmail",
      family: 4,
      auth: { user, pass },
      connectionTimeout: 10000,
      socketTimeout: 12000,
    });
  }
  return gmailTransporter;
};

// Gmail SMTP via nodemailer (works with a Gmail App Password)
const sendViaGmail = async (to, subject, htmlContent) => {
  const { user, pass } = getGmailCredentials();

  if (!user || !pass) {
    return { ok: false, reason: "No EMAIL_USER/EMAIL_PASS configured" };
  }

  const transporter = getGmailTransporter(user, pass);

  await transporter.sendMail({
    from: `"PUCIT Portal System" <${user}>`,
    to,
    subject: `[PUCIT Portal] ${subject}`,
    html: htmlContent,
  });

  return { ok: true, via: "Gmail SMTP" };
};

const sendStyledEmail = async ({ to, subject, title, bodyText, details, otpCode, importance = "normal", critical = false, kind = "", actionUrl = "", actionLabel = "View details", notify = true }) => {
  if (!to) return false;

  if (!critical && !otpCode && wasSentRecently(to, subject)) {
    console.warn(`[emailService] Skipped duplicate "${subject}" -> ${to} (already sent within ${DUPLICATE_WINDOW_MS / 1000}s).`);
    return true;
  }

  // Dual delivery: save an in-app notification and fire the matching Web Push
  // alongside the email. Fire-and-forget so notification failures/configuration
  // can never affect email delivery. OTP codes are never stored in the inbox.
  const pushBody = String(bodyText || subject || "")
    .replace(/<[^>]*>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
  const notificationTitle = title || subject || "The Classroom";
  const notificationUrl = actionUrl || "/";
  const notificationKind = kind || "general";

  const dispatchNotification = async () => {
    let inAppNotification = null;
    if (!otpCode) {
      inAppNotification = await createInAppNotification({
        to,
        title: notificationTitle,
        body: pushBody || subject || "",
        url: notificationUrl,
        kind: notificationKind,
      });
    }

    const pushResult = await sendWebPushToEmail(to, {
      title: notificationTitle,
      body: otpCode
        ? "Your verification code is ready. Open the email to view it."
        : pushBody || subject,
      url: notificationUrl,
      kind: notificationKind,
      notificationId: inAppNotification?._id ? String(inAppNotification._id) : "",
    });

    const total = pushResult.total ?? pushResult.sent + pushResult.failed;
    if (total === 0) {
      console.log(`[webPush] No subscribed devices for "${subject}" -> ${to}.`);
    } else {
      console.log(
        `[webPush] "${subject}" -> ${to}: ${pushResult.sent}/${total} delivered${pushResult.failed ? `, ${pushResult.failed} failed` : ""}.`
      );
    }
  };

  if (notify) {
    dispatchNotification().catch((err) => {
      console.warn(`[emailService] Notification trigger failed for "${subject}" -> ${to}: ${err?.message || err}`);
    });
  }

  const isImportant = importance === "important";
  const { sent, config } = await getQuotaSnapshot();

  // HARD CEILING: the absolute wall for the day (provider limit, default 300).
  // At this point even OTP/critical mail is refused — the provider cannot
  // deliver a single more message — so callers surface "try again tomorrow".
  if (sent >= config.hardCeiling) {
    console.error(`[emailService] HARD DAILY CEILING REACHED (${sent}/${config.hardCeiling}). All mail blocked today, incl OTP "${subject}" -> ${to}.`);
    return false;
  }

  // Daily soft cap: only throttles NON-OTP mail. OTP / critical mail (registration,
  // password recovery, inbox activation) ALWAYS goes through — the cap exists purely
  // to reserve delivery capacity for exactly those verification emails once the
  // routine budget is spent.
  if (sent >= config.dailyQuota && !critical) {
    console.error(`[emailService] DAILY EMAIL QUOTA EXHAUSTED (${sent}/${config.dailyQuota}). Blocked non-OTP "${subject}" -> ${to}.`);
    return false;
  }

  // OTP reserve layer: past the threshold only critical OTP mail is sent, so
  // registrations / password recovery keep working near the daily ceiling. A
  // dropped email NEVER returns true: callers must not report success for an
  // email that was never sent.
  if (!critical && config.otpReserveThreshold < config.dailyQuota && sent >= config.otpReserveThreshold) {
    console.error(`[emailService] Quota ${sent}/${config.dailyQuota} past OTP reserve (${config.otpReserveThreshold}); DROPPED non-OTP email "${subject}" -> ${to}.`);
    return false;
  }

  if (!isImportant && config.importantThreshold < config.dailyQuota && sent >= config.importantThreshold) {
    console.error(`[emailService] Quota ${sent}/${config.dailyQuota} hit important-reserve (${config.importantThreshold}); DROPPED routine notification "${subject}" -> ${to}.`);
    return false;
  }

  const htmlContent = buildHtml({ subject, title, bodyText, details, otpCode, kind, actionUrl, actionLabel });
  const failures = [];

  // Attempt 1: Brevo API
  try {
    const brevoResult = await sendViaBrevo(to, subject, htmlContent);
    if (brevoResult.ok) {
      markSent(to, subject);
      await safeRecordEmailSent();
      console.log(`[emailService] Delivered "${subject}" to ${to} via ${brevoResult.via}.`);
      return true;
    }
    if (brevoResult.responseBody) {
      console.error(`[emailService] Brevo error for "${subject}" -> ${to}:`, brevoResult.responseBody);
    } else {
      console.error(`[emailService] Brevo attempt failed for "${subject}" -> ${to}: ${brevoResult.reason}`);
    }
    failures.push(`Brevo: ${brevoResult.reason}`);
  } catch (err) {
    console.error(`[emailService] Brevo attempt threw for "${subject}" -> ${to}:`, err.message);
    failures.push(`Brevo: ${err.message}`);
  }

  // Attempt 2: Brevo SMTP relay (port 2525 works on Render Free)
  try {
    const brevoSmtpResult = await sendViaBrevoSmtp(to, subject, htmlContent);
    if (brevoSmtpResult.ok) {
      markSent(to, subject);
      await safeRecordEmailSent();
      console.log(`[emailService] Delivered "${subject}" to ${to} via ${brevoSmtpResult.via}.`);
      return true;
    }
    console.error(`[emailService] Brevo SMTP attempt failed for "${subject}" -> ${to}: ${brevoSmtpResult.reason}`);
    failures.push(`Brevo SMTP: ${brevoSmtpResult.reason}`);
  } catch (err) {
    console.error(`[emailService] Brevo SMTP attempt threw for "${subject}" -> ${to}:`, err.message);
    failures.push(`Brevo SMTP: ${err.message}`);
  }

  // Attempt 3: Gmail SMTP fallback
  try {
    const gmailResult = await sendViaGmail(to, subject, htmlContent);
    if (gmailResult.ok) {
      markSent(to, subject);
      await safeRecordEmailSent();
      console.log(`[emailService] Delivered "${subject}" to ${to} via ${gmailResult.via}.`);
      return true;
    }
    console.error(`[emailService] Gmail SMTP attempt failed for "${subject}" -> ${to}: ${gmailResult.reason}`);
    failures.push(`Gmail SMTP: ${gmailResult.reason}`);
  } catch (err) {
    console.error(`[emailService] Gmail SMTP attempt threw for "${subject}" -> ${to}:`, err.message);
    failures.push(`Gmail SMTP: ${err.message}`);
  }

  console.error(`[emailService] ALL senders FAILED for "${subject}" -> ${to}. ${failures.join(" | ")}`);
  return false;
};

module.exports = sendStyledEmail;
module.exports.getEmailQuotaStatus = getEmailQuotaStatus;
module.exports.updateEmailQuotaConfig = updateEmailQuotaConfig;
module.exports.resetEmailQuotaCounter = resetEmailQuotaCounter;
module.exports.getEmailProviderStatus = getEmailProviderStatus;
