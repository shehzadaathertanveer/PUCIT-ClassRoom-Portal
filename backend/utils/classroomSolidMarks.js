/**
 * Single source of truth for a classroom's current solid marks.
 *
 * A classroom is worth a fixed 100 solid marks, split by the grading scheme
 * into Sessional / Mids / Finals. This module turns one student's mark document
 * into:
 *
 *   - the marks they currently hold out of 100 (the same weighted standing the
 *     leaderboard, stored grade and exports use), and
 *   - a per-component breakdown expressed in SOLID marks (allocated marks for
 *     sessional activities, scheme weight for mids/finals) so the student UI
 *     can show where every mark came from and which components are still
 *     pending.
 *
 * Pending components still count as 0 in the overall standing, exactly like
 * the stored grade. The breakdown marks them `graded: false` so the student
 * can tell "not entered yet" apart from a real zero.
 */

const { computeSessionalBreakdown, resolveCategoryKey, STANDARD_SESSIONAL_KEYS } = require('./sessionalWeights');
const { getGradeAndGpa } = require('./gradeScale');
const { effectiveMarks } = require('./viva');

const DEFAULT_ACTIVITIES = [
  { category: 'Quizzes', allocatedMarks: 10 },
  { category: 'Assignments', allocatedMarks: 15 }
];

const entriesForSessional = (doc, key) => {
  if (STANDARD_SESSIONAL_KEYS.includes(key)) {
    const value = doc ? doc[key] : null;
    if (Array.isArray(value)) return value;
    return value && typeof value === 'object' && value.title ? [value] : [];
  }
  const custom = ((doc && doc.customActivities) || []).find((c) => {
    if (!c || !c.categoryName) return false;
    const clean = c.categoryName.trim().toLowerCase();
    return clean === key || resolveCategoryKey(c.categoryName) === key;
  });
  return custom && Array.isArray(custom.items) ? custom.items : [];
};

const hasGradedEntries = (doc, key) =>
  entriesForSessional(doc, key).some((item) => item && !item.isBypassed);

const computeClassroomSolidMarks = (markDoc, classroom) => {
  const doc = markDoc || {};
  const breakdown = computeSessionalBreakdown(doc, classroom);
  const sessionalPercentage = breakdown.sessionalPercentage;

  const gradingScheme = (classroom && classroom.gradingScheme) || {};
  // Mirrors the existing analytics fallbacks so the dashboard and room page can
  // never disagree with each other or with the stored grade.
  const sW = Number(gradingScheme.sessionalWeight) || 25;
  const mW = Number(gradingScheme.midsWeight) || 35;
  const fW = Number(gradingScheme.finalsWeight) || 40;

  const midsEntered = !!(doc.mids && Number(doc.mids.totalMarks) > 0);
  const hasMids = midsEntered && !doc.mids.isBypassed;
  const midsPercentage = hasMids
    ? (doc.mids.isAbsent ? 0 : (effectiveMarks(doc.mids) / Number(doc.mids.totalMarks)) * 100)
    : 0;

  const finalsEntered = !!(doc.finals && Number(doc.finals.totalMarks) > 0);
  const hasFinals = finalsEntered && !doc.finals.isBypassed;
  const finalsPercentage = hasFinals
    ? (doc.finals.isAbsent ? 0 : (effectiveMarks(doc.finals) / Number(doc.finals.totalMarks)) * 100)
    : 0;

  let weightedSum = 0;
  let activeWeightSum = 0;
  if (sW > 0) { weightedSum += sessionalPercentage * sW; activeWeightSum += sW; }
  if (mW > 0 && !doc.mids?.isBypassed) { weightedSum += midsPercentage * mW; activeWeightSum += mW; }
  if (fW > 0 && !doc.finals?.isBypassed) { weightedSum += finalsPercentage * fW; activeWeightSum += fW; }

  const overallPercentage = activeWeightSum > 0 ? weightedSum / activeWeightSum : 0;
  const overallMarks = Number(overallPercentage.toFixed(2));
  const hasFinalsOrMids = (Number(doc.finals?.totalMarks) > 0) || (Number(doc.mids?.totalMarks) > 0);
  const graded = getGradeAndGpa(overallPercentage, hasFinalsOrMids);

  const configuredActivities = (classroom && Array.isArray(classroom.sessionalActivities) && classroom.sessionalActivities.length > 0)
    ? classroom.sessionalActivities
    : DEFAULT_ACTIVITIES;

  const components = [];
  let gradedObtained = 0;
  let gradedTotal = 0;

  configuredActivities.forEach((act) => {
    if (!act || !act.category) return;
    const key = resolveCategoryKey(act.category);
    const maxMarks = Number(act.allocatedMarks) || 0;
    const pct = Number(breakdown.categoryPercentages[key]) || 0;
    const isGraded = hasGradedEntries(doc, key);
    const solidMarks = Number(((pct / 100) * maxMarks).toFixed(2));
    components.push({
      label: act.category,
      key,
      percentage: Number(pct.toFixed(2)),
      solidMarks: isGraded ? solidMarks : 0,
      maxMarks: Number(maxMarks.toFixed(2)),
      graded: isGraded
    });
    if (isGraded) {
      gradedObtained += solidMarks;
      gradedTotal += maxMarks;
    }
  });

  if (mW > 0 && !doc.mids?.isBypassed) {
    const solidMarks = Number(((midsPercentage / 100) * mW).toFixed(2));
    components.push({
      label: doc.mids?.title || 'Mids',
      key: 'mids',
      percentage: Number(midsPercentage.toFixed(2)),
      solidMarks: hasMids ? solidMarks : 0,
      maxMarks: Number(mW.toFixed(2)),
      graded: hasMids
    });
    if (hasMids) {
      gradedObtained += solidMarks;
      gradedTotal += mW;
    }
  }

  if (fW > 0 && !doc.finals?.isBypassed) {
    const solidMarks = Number(((finalsPercentage / 100) * fW).toFixed(2));
    components.push({
      label: doc.finals?.title || 'Finals',
      key: 'finals',
      percentage: Number(finalsPercentage.toFixed(2)),
      solidMarks: hasFinals ? solidMarks : 0,
      maxMarks: Number(fW.toFixed(2)),
      graded: hasFinals
    });
    if (hasFinals) {
      gradedObtained += solidMarks;
      gradedTotal += fW;
    }
  }

  const gradedPercentage = gradedTotal > 0
    ? Number(((gradedObtained / gradedTotal) * 100).toFixed(2))
    : 0;

  return {
    obtained: overallMarks,
    total: 100,
    percentage: Number(overallPercentage.toFixed(2)),
    overallPercentage: Number(overallPercentage.toFixed(2)),
    overallMarks,
    sessionalPercentage: Number(sessionalPercentage.toFixed(2)),
    sessionalHasSessionals: breakdown.hasSessionals,
    midsPercentage: Number(midsPercentage.toFixed(2)),
    finalsPercentage: Number(finalsPercentage.toFixed(2)),
    letterGrade: graded.grade,
    gradePoint: graded.gradePoint,
    isFailing: graded.isFailing,
    gradedObtained: Number(gradedObtained.toFixed(2)),
    gradedTotal: Number(gradedTotal.toFixed(2)),
    gradedPercentage,
    components
  };
};

module.exports = { computeClassroomSolidMarks };
