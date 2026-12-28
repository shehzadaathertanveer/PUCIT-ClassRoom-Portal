/**
 * Client-side mirror of backend/utils/refGrading.js.
 *
 * Referenced grading lets a teacher build one activity's marks out of pieces of
 * OTHER activities. Example: "Lab 6" is 70% of "Quiz 7" plus 30% of its own
 * marks. The server recomputes and stores the final figure on every save, so
 * this file is only used to PREVIEW the consequence while the teacher types -
 * it must stay byte-for-byte equivalent to the server formula or the preview
 * will disagree with the saved grade.
 *
 * Rules, matching the server:
 *  - each reference earns (source percentage) × (its weightage) of the total;
 *  - the activity's own marks earn (own percentage) × (100 - sum of weights);
 *  - a missing / absent reference contributes 0 for its slice, while the own
 *    slice and every other reference still count;
 *  - a bypassed reference is configurable per parent row/student:
 *      'original' -> use the bypassed source's actual percentage
 *      'full'     -> give the bypassed source 100% credit for its slice
 *  - the summed result is rounded UP and capped at the activity total.
 */
import { applyVivaMultiplier } from './viva';

const norm = (s) => String(s || '').trim().toLowerCase();
export const normRefKey = (s) => norm(s).replace(/[^a-z0-9]/g, '');

export const BYPASSED_REF_MODES = Object.freeze({
  ORIGINAL: 'original',
  FULL: 'full',
});
export const DEFAULT_BYPASSED_REF_MODE = BYPASSED_REF_MODES.ORIGINAL;

export const normalizeBypassedRefMode = (value, fallback = DEFAULT_BYPASSED_REF_MODE) => {
  const clean = String(value ?? '').trim().toLowerCase();
  if (clean === BYPASSED_REF_MODES.ORIGINAL || clean === BYPASSED_REF_MODES.FULL) return clean;
  const fb = String(fallback ?? '').trim().toLowerCase();
  if (fb === BYPASSED_REF_MODES.ORIGINAL || fb === BYPASSED_REF_MODES.FULL) return fb;
  return DEFAULT_BYPASSED_REF_MODE;
};

/** The items held by one category on a stored mark document. */
export const refItemsFromDoc = (doc, categoryKey) => {
  if (!doc) return [];
  const key = String(categoryKey || '').trim();
  const real = key === 'finalproject' ? 'finalProject' : key;
  const v = doc[real] ?? doc[key];
  if (Array.isArray(v)) return v;
  if (v && typeof v === 'object' && (v.title !== undefined || v.totalMarks !== undefined || v.obtainedMarks !== undefined)) return [v];
  for (const cat of (doc.customActivities || [])) {
    if (normRefKey(cat?.categoryName) === normRefKey(key)) {
      return Array.isArray(cat.items) ? cat.items : [];
    }
  }
  return [];
};

export const findRefItem = (doc, categoryKey, itemTitle) => {
  const title = norm(itemTitle);
  if (!title) return null;
  return refItemsFromDoc(doc, categoryKey).find((it) => norm(it?.title) === title) || null;
};

/** One stored mark row reduced to what the reference maths needs. */
export const refItemMeta = (item) => {
  if (!item) return { pct: 0, obtained: 0, total: 0, missing: true, absent: false, bypassed: false };
  const total = Number(item.totalMarks) || 0;
  const absent = !!item.isAbsent;
  const bypassed = !!item.isBypassed;
  if (total <= 0) return { pct: 0, obtained: 0, total, missing: false, absent, bypassed };
  if (absent) return { pct: 0, obtained: 0, total, missing: false, absent, bypassed };
  // Bypassed sources still report their actual percentage for display; whether
  // their slice uses that percentage or gets 100% credit is decided per parent
  // row via `bypassedRefMode`.
  const obtained = Number(item.vivaAdjustedMarks ?? item.obtainedMarks ?? 0);
  const pct = Math.max(0, Math.min(100, (obtained / total) * 100));
  return { pct, obtained, total, missing: false, absent, bypassed };
};

/**
 * Preview the final marks for one row.
 * Returns { finalObtained, breakdown, ownContribution, ownWeightage, bypassedRefMode }.
 */
export const computeRefPreview = ({
  ownMarks = 0,
  ownTotal = 0,
  isAbsent = false,
  refs = [],
  refDoc = null,
  vivaEnabled = false,
  vivaMarks = null,
  ownWeightage,
  bypassedRefMode,
} = {}) => {
  const total = Number(ownTotal) || 0;
  const mode = normalizeBypassedRefMode(bypassedRefMode);
  let sum = 0;
  const breakdown = [];

  for (const ref of refs) {
    const w = Math.max(0, Math.min(100, Number(ref.weightage) || 0));
    const refItem = refDoc ? findRefItem(refDoc, ref.category || ref.categoryKey, ref.itemTitle) : null;
    const meta = refItemMeta(refItem);
    const bypassed = !meta.missing && meta.bypassed && !meta.absent;
    const appliedPct = bypassed
      ? (mode === BYPASSED_REF_MODES.ORIGINAL ? meta.pct : 100)
      : meta.pct;
    const contribution = (!meta.missing && !meta.absent && meta.total > 0)
      ? (appliedPct / 100) * (w / 100) * total
      : 0;
    sum += contribution;
    breakdown.push({
      categoryKey: ref.category || ref.categoryKey || '',
      categoryLabel: ref.categoryLabel || ref.category || ref.categoryKey || '',
      itemTitle: ref.itemTitle || '',
      weightage: w,
      sourceObtained: meta.obtained,
      sourceTotal: meta.total,
      appliedPct: Number(appliedPct.toFixed(4)),
      contribution: Number(contribution.toFixed(4)),
      isFuture: !!ref.isFuture,
      missing: meta.missing,
      absent: meta.absent,
      bypassed,
      bypassedMode: bypassed ? mode : '',
    });
  }

  const ownW = Math.max(0, Math.min(100, Number.isFinite(Number(ownWeightage))
    ? Number(ownWeightage)
    : 100 - refs.reduce((s, r) => s + (Number(r.weightage) || 0), 0)));

  let ownContribution = 0;
  // A bypassed row keeps its actual computed marks (own marks plus eligible
  // references) just like the backend stores them; exclusion happens in the
  // weighted totals, never by zeroing the marks.
  if (!isAbsent && total > 0) {
    const rawOwn = Math.max(0, Number(ownMarks) || 0);
    const ownEffective = vivaEnabled ? applyVivaMultiplier(rawOwn, vivaMarks) : rawOwn;
    const ownPct = Math.max(0, Math.min(100, (ownEffective / total) * 100));
    ownContribution = (ownPct / 100) * (ownW / 100) * total;
  }
  sum += ownContribution;

  return {
    finalObtained: Math.min(total, Math.ceil(sum - 1e-9)),
    breakdown,
    ownContribution: Number(ownContribution.toFixed(4)),
    ownWeightage: ownW,
    bypassedRefMode: mode,
  };
};

/** Human-readable one-liner: "Quiz 7 70% · own 30%". */
export const describeRefs = (refs = [], ownWeightage = 100) => {
  const parts = refs
    .filter((r) => String(r.itemTitle || '').trim())
    .map((r) => `${r.itemTitle} ${Number(r.weightage) || 0}%`);
  parts.push(`own ${Number(ownWeightage) || 0}%`);
  return parts.join(' · ');
};
