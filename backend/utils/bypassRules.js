/**
 * Shared rules for the "B" (bypass) grading sentinel.
 *
 * A bypassed activity is dropped from BOTH the earned and the possible total so
 * it can neither inflate nor deflate a student's percentage. If every activity
 * a student has is bypassed the earned total collapses to 0, which fails them -
 * that is intentional, and teachers are expected to also cap bypasses so a
 * student always keeps at least one real grade per category.
 *
 * Limits live on the room document (classroom.bypassLimits / labroom.bypassLimits)
 * and are enforced here, server side, so a Teaching Assistant cannot exceed a
 * cap by calling the API directly rather than going through the UI.
 */

const { effectiveMarks } = require('./viva');

const BYPASS_SENTINEL = 'B';
const UNGRADED_SENTINEL = '-99';

/**
 * Parse a marksheet cell.
 *
 * A bypassed activity keeps its actual score: the teacher can enter "4.5 B",
 * "4.5B", "B 4.5" or "B4.5" (or send a numeric value alongside an explicit
 * isBypassed flag). A standalone "B" marks the row bypassed without overwriting
 * the score already stored for it - the caller falls back to the existing mark.
 *
 * Returns { ungraded, absent, bypass, value, hasValue, valid }.
 */
const parseMarkInput = (raw) => {
  const base = {
    ungraded: false,
    absent: false,
    bypass: false,
    value: null,
    hasValue: false,
    valid: false,
  };

  if (raw === undefined || raw === null) {
    return { ...base, ungraded: true, valid: true };
  }

  const str = String(raw).trim();
  if (str === '' || str === UNGRADED_SENTINEL) {
    return { ...base, ungraded: true, valid: true };
  }

  const upper = str.toUpperCase();
  if (upper === 'A') return { ...base, absent: true, valid: true };
  if (upper === BYPASS_SENTINEL) return { ...base, bypass: true, valid: true };

  // "4.5 B" / "4.5B" / "B 4.5" / "B4.5"
  const bypassMatch = upper.match(/^B\s*(-?\d+(?:\.\d+)?)$/) || upper.match(/^(-?\d+(?:\.\d+)?)\s*B$/);
  if (bypassMatch) {
    const num = Number(bypassMatch[1]);
    if (!Number.isFinite(num) || num < 0) {
      return { ...base, bypass: true, valid: false };
    }
    return { ...base, bypass: true, value: num, hasValue: true, valid: true };
  }

  if (/^-?\d+(?:\.\d+)?$/.test(upper)) {
    const num = Number(upper);
    if (!Number.isFinite(num) || num < 0) return { ...base, valid: false };
    return { ...base, value: num, hasValue: true, valid: true };
  }

  return base;
};

/** Percentage used to rank which activities are weakest for bypassing. */
const bypassPriorityPercent = (item) => {
  if (!item) return 0;
  const total = Number(item.totalMarks) || 0;
  if (total <= 0) return 0;
  const marks = item.isAbsent ? 0 : effectiveMarks(item);
  return Math.max(0, Math.min(100, (marks / total) * 100));
};

/**
 * Sort entries for bypass priority: absent first, then weakest percentage,
 * then the original sheet order. Accepts [{ item, index }] or raw items.
 */
const sortByBypassPriority = (entries) => {
  const list = (Array.isArray(entries) ? entries : []).map((entry, i) => {
    if (entry && typeof entry === 'object' && 'item' in entry) return entry;
    return { item: entry, index: i };
  });
  return list.slice().sort((a, b) => {
    const aAbsent = a.item && a.item.isAbsent ? 0 : 1;
    const bAbsent = b.item && b.item.isAbsent ? 0 : 1;
    if (aAbsent !== bAbsent) return aAbsent - bAbsent;
    const diff = bypassPriorityPercent(a.item) - bypassPriorityPercent(b.item);
    if (diff !== 0) return diff;
    return (a.index || 0) - (b.index || 0);
  });
};

/**
 * Make the bypassed flags on a list of items match a category limit.
 *
 * Turning bypass off (limit 0) clears every flag. Lowering a limit keeps the
 * worst/priority N entries that were ALREADY bypassed and un-bypasses the rest;
 * it never adds new bypasses. Marks themselves are never touched.
 */
const applyBypassLimitToItems = (items, limit) => {
  const list = Array.isArray(items) ? items : [];
  const n = Number.isFinite(Number(limit)) && Number(limit) > 0 ? Math.floor(Number(limit)) : 0;

  const currentlyBypassed = list
    .map((item, index) => ({ item, index }))
    .filter(({ item }) => item && item.isBypassed);
  const keep = n > 0
    ? new Set(sortByBypassPriority(currentlyBypassed).slice(0, n).map(({ item }) => item))
    : new Set();

  let changed = false;
  list.forEach((item) => {
    if (!item) return;
    const shouldBypass = keep.has(item);
    if (Boolean(item.isBypassed) !== shouldBypass) {
      item.isBypassed = shouldBypass;
      changed = true;
    }
  });

  return { changed, bypassed: keep.size };
};

/**
 * @param {Object} opts
 * @param {(category: string) => string} opts.resolveKey
 *   Maps a teacher-facing category label onto the key marks are stored under, so
 *   limits are keyed identically no matter which spelling the UI sends.
 * @param {(doc: Object, category: string) => any[]} opts.getItems
 *   Returns the student's existing entries for a category. Handles standard
 *   arrays, single-object categories, and custom (teacher-defined) categories.
 */
const createBypassRules = ({ resolveKey, getItems, getSlotCount }) => {
  const readLimitValue = (room, category) => {
    const limits = room && room.bypassLimits;
    if (!limits) return 0;
    const key = resolveKey(category);

    // Mongoose Maps expose .get(); plain objects (from .lean(), or once the doc
    // has been serialised) need plain property access.
    let raw = null;
    if (typeof limits.get === 'function') raw = limits.get(key);
    if (raw === undefined || raw === null) raw = limits[key];

    const n = Number(raw);
    return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
  };

  /**
   * A missing key or 0 means that category cannot be bypassed at all.
   *
   * The stored limit is also clamped against the number of activities that
   * category actually has. Limits are validated when they are saved, but
   * activities can be added afterwards; without this clamp a limit that was
   * legal when the room had one quiz would let a student bypass every quiz once
   * three more were created, leaving them with no real grade at all.
   */
  const getBypassLimit = (room, category) => {
    const stored = readLimitValue(room, category);
    if (stored <= 0) return 0;

    if (typeof getSlotCount !== 'function') return stored;
    const slots = getSlotCount(room, resolveKey(category));
    // A room with no activities in this category cannot meaningfully allow a
    // bypass, so nothing is capped and the stored value stands.
    if (!Number.isFinite(slots) || slots <= 0) return stored;

    return Math.min(stored, slots - 1);
  };

  /**
   * How many entries the student already has bypassed in this category.
   * `excludeTitle` omits the entry currently being edited so re-saving an
   * already-bypassed activity as "B" stays idempotent instead of tripping the cap.
   */
  const countBypassed = (markDoc, category, excludeTitle) => {
    if (!markDoc) return 0;
    const items = getItems(markDoc, category);
    if (!Array.isArray(items)) return 0;
    const skip = typeof excludeTitle === 'string' ? excludeTitle.trim().toLowerCase() : null;
    return items.filter((i) => {
      if (!i || !i.isBypassed) return false;
      if (skip && String(i.title || '').trim().toLowerCase() === skip) return false;
      return true;
    }).length;
  };

  /** Decide whether a bypass is allowed, and explain why not when it isn't. */
  const canBypass = (room, markDoc, category, excludeTitle) => {
    const label = resolveKey(category);
    const limit = getBypassLimit(room, category);
    const used = countBypassed(markDoc, category, excludeTitle);

    if (limit <= 0) {
      return {
        allowed: false,
        limit,
        used,
        message: `Bypassing is disabled for "${label}". A teacher or admin must enable it in Bypass Limit settings first.`
      };
    }
    if (used >= limit) {
      return {
        allowed: false,
        limit,
        used,
        message: `Bypass limit reached for "${label}" (${used}/${limit}). Raise the limit in Bypass Limit settings if more are needed.`
      };
    }
    return { allowed: true, limit, used };
  };

  return { getBypassLimit, readLimitValue, countBypassed, canBypass };
};

module.exports = {
  createBypassRules,
  BYPASS_SENTINEL,
  UNGRADED_SENTINEL,
  parseMarkInput,
  sortByBypassPriority,
  applyBypassLimitToItems
};
