const User = require('../models/userSchema');
const { createInAppNotification } = require('./notificationService');
const { sendWebPushToUser } = require('./webPushService');

const normalizeRoll = (value) => String(value || '').trim().toUpperCase();

// Resolve every staff member who helps run a classroom/lab: the instructor,
// the creator, TAs assigned by user id, and TAs listed only by roll number.
const resolveRoomStaff = async (room, { excludeUserId = null } = {}) => {
  if (!room) return [];

  const ids = new Set();
  const rolls = new Set();

  const addId = (value) => {
    const id = value?._id || value;
    if (id) ids.add(String(id));
  };

  addId(room.teacher);
  addId(room.createdBy);
  (room.tas || []).forEach(addId);
  (room.taRollNumbers || []).forEach((roll) => {
    const normalized = normalizeRoll(roll);
    if (normalized) rolls.add(normalized);
  });

  const clauses = [];
  if (ids.size) clauses.push({ _id: { $in: [...ids] } });
  if (rolls.size) clauses.push({ rollNo: { $in: [...rolls] } });
  if (!clauses.length) return [];

  const users = await User.find({ $or: clauses })
    .select('_id name email rollNo personalNotificationEmail notificationsEnabled')
    .lean();

  const exclude = excludeUserId ? String(excludeUserId) : '';
  const seen = new Set();
  return users.filter((user) => {
    const id = String(user._id);
    if (!id || id === exclude || seen.has(id)) return false;
    seen.add(id);
    return true;
  });
};

// Notify room staff (teacher + TAs) with an in-app notification and a browser
// Web Push. Deliberately does not send email. Failures are logged, never thrown.
const notifyRoomStaff = async (
  room,
  { title, body, url = '/', kind = 'feedback', excludeUserId = null } = {}
) => {
  try {
    const staff = await resolveRoomStaff(room, { excludeUserId });
    if (!staff.length) return 0;

    await Promise.all(
      staff.map(async (member) => {
        if (member.notificationsEnabled === false) return;
        try {
          const notification = await createInAppNotification({
            user: member,
            title,
            body,
            url,
            kind,
          });
          await sendWebPushToUser(member, {
            title,
            body,
            url,
            kind,
            notificationId: notification?._id ? String(notification._id) : '',
          });
        } catch (err) {
          console.warn(
            `[roomStaffNotifications] Could not notify ${member.email || member._id}:`,
            err?.message || err
          );
        }
      })
    );

    return staff.length;
  } catch (err) {
    console.warn('[roomStaffNotifications] Could not resolve room staff:', err?.message || err);
    return 0;
  }
};

module.exports = {
  resolveRoomStaff,
  notifyRoomStaff,
};
