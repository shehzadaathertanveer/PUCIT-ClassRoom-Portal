const { applyVivaMultiplier } = require('./viva');

function norm(s) { return String(s || '').trim().toLowerCase(); }
function normKey(s) { return norm(s).replace(/[^a-z0-9]/g, ''); }

const BYPASSED_REF_MODES = Object.freeze({
  ORIGINAL: 'original',
  FULL: 'full',
});
const DEFAULT_BYPASSED_REF_MODE = BYPASSED_REF_MODES.ORIGINAL;

/**
 * Normalize how a referencing activity treats bypassed source references:
 *   'original' -> use the bypassed source's actual percentage
 *   'full'     -> give the bypassed source 100% credit for its reference slice
 * Invalid/missing values fall back to `fallback`, then to the portal default.
 */
function normalizeBypassedRefMode(value, fallback = DEFAULT_BYPASSED_REF_MODE) {
  const clean = String(value ?? '').trim().toLowerCase();
  if (clean === BYPASSED_REF_MODES.ORIGINAL || clean === BYPASSED_REF_MODES.FULL) return clean;
  const fb = String(fallback ?? '').trim().toLowerCase();
  if (fb === BYPASSED_REF_MODES.ORIGINAL || fb === BYPASSED_REF_MODES.FULL) return fb;
  return DEFAULT_BYPASSED_REF_MODE;
}

function getItemsFromDoc(doc, categoryKey) {
  if (!doc) return [];
  const key = String(categoryKey || '').trim();
  const real = key === 'finalproject' ? 'finalProject' : key;
  const v = doc[real] ?? doc[key];
  if (Array.isArray(v)) return v;
  if (v && typeof v === 'object' && (v.title !== undefined || v.totalMarks !== undefined || v.obtainedMarks !== undefined)) return [v];
  // custom
  for (const cat of (doc.customActivities || [])) {
    const catKey = normKey(cat?.categoryName);
    if (catKey === normKey(key) || norm(cat?.categoryName) === norm(key)) return Array.isArray(cat.items) ? cat.items : [];
  }
  return [];
}

function findItem(doc, categoryKey, itemTitle) {
  const items = getItemsFromDoc(doc, categoryKey);
  const t = norm(itemTitle);
  return items.find((it) => norm(it?.title) === t) || null;
}

function getItemFromDoc(doc, categoryKey, title) { return findItem(doc, categoryKey, title); }

function itemPercentage(item) {
  if (!item) return { pct: 0, obtained: 0, total: 0, missing: true, absent: false, bypassed: false };
  const total = Number(item.totalMarks) || 0;
  const absent = !!item.isAbsent;
  const bypassed = !!item.isBypassed;
  if (total <= 0) return { pct: 0, obtained: 0, total, missing: false, absent, bypassed };
  if (absent) return { pct: 0, obtained: 0, total, missing: false, absent, bypassed };
  // A bypassed source still reports its actual percentage; whether the parent
  // uses it or grants 100% is decided by bypassedRefMode in computeReferencedMarks.
  const obtained = Number(item.vivaAdjustedMarks ?? item.obtainedMarks ?? 0);
  const pct = Math.max(0, Math.min(100, (obtained / total) * 100));
  return { pct, obtained, total, missing: false, absent, bypassed };
}

/**
 * Compute referenced final marks.
 * Supports controller signature:
 *   { ownMarks, ownTotal, isAbsent, refs, refMarkDoc, vivaMarks, hasViva }
 * Also supports older/alternate signature used by some code paths.
 */
function computeReferencedMarks(args = {}) {
  const refs = Array.isArray(args.refs) ? args.refs : [];
  const total = Number(args.ownTotal ?? args.totalMarks ?? 0);
  const ownIsAbsent = !!(args.isAbsent ?? args.ownIsAbsent);
  const hasViva = !!args.hasViva;
  const vivaMarks = args.vivaMarks;
  const bypassedRefMode = normalizeBypassedRefMode(args.bypassedRefMode);
  const refMarkDoc = args.refMarkDoc || (args.refDocsByStudent && args.studentId ? args.refDocsByStudent.get(String(args.studentId)) : null);

  let sum = 0;
  const breakdown = [];

  for (const ref of refs) {
    const w = Math.max(0, Math.min(100, Number(ref.weightage) || 0));
    const refItem = refMarkDoc ? findItem(refMarkDoc, ref.categoryKey, ref.itemTitle) : null;
    const meta = itemPercentage(refItem);
    const missing = !refItem;
    const bypassed = !missing && meta.bypassed && !meta.absent;
    // Bypassed source references get a per-parent/per-student policy instead of
    // silently contributing 0. "original" keeps the source's actual percentage;
    // "full" grants 100% for that reference slice so a bypass cannot penalise
    // the student a second time through the referencing activity.
    const appliedPct = bypassed
      ? (bypassedRefMode === BYPASSED_REF_MODES.ORIGINAL ? meta.pct : 100)
      : meta.pct;
    const contribution = (!missing && !meta.absent && meta.total > 0)
      ? (appliedPct / 100) * (w / 100) * total
      : 0; // absent/missing/future-not-uploaded => 0 for that portion
    sum += contribution;
    breakdown.push({
      categoryKey: ref.categoryKey || '',
      categoryLabel: ref.categoryLabel || ref.categoryKey || '',
      itemTitle: ref.itemTitle || '',
      weightage: w,
      sourceObtained: meta.obtained,
      sourceTotal: meta.total,
      appliedPct: Number(appliedPct.toFixed(4)),
      contribution: Number(contribution.toFixed(4)),
      isFuture: !!ref.isFuture,
      missing,
      absent: meta.absent,
      bypassed,
      bypassedMode: bypassed ? bypassedRefMode : '',
    });
  }

  // own portion
  let ownContribution = 0;
  let ownObtained = 0;
  const ownWeightage = Math.max(0, Math.min(100, Number(args.ownWeightage ?? (100 - refs.reduce((s,r)=>s+(Number(r.weightage)||0),0))) || 0));
  // A bypassed row still computes its own slice normally; only the final
  // weighting excludes the activity.
  if (!ownIsAbsent) {
    const rawOwn = Number(args.ownMarks ?? args.ownRaw ?? args.ownObtained ?? 0);
    ownObtained = Math.max(0, rawOwn);
    const ownEffective = hasViva ? applyVivaMultiplier(ownObtained, vivaMarks) : ownObtained;
    if (total > 0) {
      const ownPct = Math.max(0, Math.min(100, (ownEffective / total) * 100));
      ownContribution = (ownPct / 100) * (ownWeightage / 100) * total;
    }
  }
  sum += ownContribution;
  const finalObtained = Math.min(total, Math.ceil(sum - 1e-9));
  return {
    finalObtained,
    breakdown,
    ownContribution: Number(ownContribution.toFixed(4)),
    ownObtained,
    ownWeightage,
    bypassedRefMode,
  };
}

async function recalcDependentRefs({ model, roomField, roomId, sourceCategoryKey, sourceTitle, beforeSave }) {
  const srcKey = normKey(sourceCategoryKey);
  const srcTitle = norm(sourceTitle);
  if (!srcKey || !srcTitle || !roomId) return 0;
  const docs = await model.find({ [roomField]: roomId });
  if (!docs.length) return 0;
  let changedCount = 0;

  for (const doc of docs) {
    let dirty = false;
    const visit = (item) => {
      if (!item || !item.refGradingEnabled || !Array.isArray(item.gradingRefs) || item.gradingRefs.length === 0) return;
      const depends = item.gradingRefs.some((r) => normKey(r.categoryKey) === srcKey && norm(r.itemTitle) === srcTitle);
      if (!depends) return;
      const rawOwn = item.ownObtainedMarks;
      const hasOwn = rawOwn !== null && rawOwn !== undefined && String(rawOwn).trim() !== '' && Number.isFinite(Number(rawOwn));
      if (!hasOwn && !item.isAbsent) return; // legacy row without split; avoid guessing
      const ownMarks = hasOwn ? Number(rawOwn) : 0;
      const ownTotal = Math.max(0, Number(item.totalMarks) || 0);
      const result = computeReferencedMarks({
        ownMarks,
        ownTotal,
        isAbsent: !!item.isAbsent,
        refs: item.gradingRefs,
        refMarkDoc: doc,
        vivaMarks: item.vivaMarks,
        hasViva: !!item.hasViva,
        ownWeightage: item.ownWeightage,
        bypassedRefMode: item.bypassedRefMode,
      });
      const next = Math.min(result.finalObtained, ownTotal || result.finalObtained);
      const prevBreak = JSON.stringify(item.refBreakdown || []);
      const nextBreak = JSON.stringify(result.breakdown || []);
      if (Number(item.obtainedMarks) !== next || prevBreak !== nextBreak) {
        item.obtainedMarks = next;
        item.refBreakdown = result.breakdown || [];
        dirty = true;
      }
    };

    const obj = doc.toObject();
    for (const key of Object.keys(obj)) {
      const v = doc[key];
      if (Array.isArray(v)) v.forEach(visit);
      else if (v && typeof v === 'object' && v !== null && ('obtainedMarks' in v || 'totalMarks' in v)) visit(v);
    }
    for (const cat of (doc.customActivities || [])) {
      for (const item of (cat.items || [])) visit(item);
    }
    if (dirty) {
      // Models without a grade pre-save hook (LabMark) refresh their cached
      // weighted grade here, before the recalculated marks are persisted.
      if (typeof beforeSave === 'function') beforeSave(doc);
      doc.markModified('customActivities');
      await doc.save();
      changedCount++;
    }
  }
  return changedCount;
}

module.exports = {
  computeReferencedMarks,
  recalcDependentRefs,
  getItemFromDoc,
  findItem,
  getItemsFromDoc,
  normalizeBypassedRefMode,
  BYPASSED_REF_MODES,
  DEFAULT_BYPASSED_REF_MODE,
};
