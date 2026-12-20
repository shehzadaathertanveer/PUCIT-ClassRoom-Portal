/**
 * Single source of truth for a labroom's overall percentage and final marks.
 *
 * Unlike a classroom (which has a fixed Sessionals/Mids/Finals split), a labroom
 * lets the teacher configure ANY set of activities they actually conduct - lab
 * tasks, quizzes, vivas, presentations, lab mids, lab finals - and split the
 * total across them however they like. There is no fixed three-way split here.
 *
 * What the teacher allocates is NOT marks, it is each activity's PERCENTAGE of
 * the room's total solid marks, and the percentages are meant to add up to 100:
 *
 *   lab task 45% + lab quiz 7% + ... = 100%
 *
 *   overall%    = SUM(categoryPct * weight) / SUM(weight)
 *   final marks = overall% / 100 * labroom.totalMarks
 *
 * totalMarks defaults to 100 but is editable, because a lab can be worth 100,
 * 50 or 40 solid marks. The percentage is unaffected by that choice - only the
 * marks the student is awarded scale with it.
 *
 * A CONFIGURED activity always joins the blend, scoring 0% until its marks are
 * entered, exactly like a classroom's sessional activities. Weights are fixed
 * when the room is created, so this keeps a student's score climbing as marks
 * arrive instead of dropping when the next activity is filled in.
 *
 * Each EVALUATION inside a category contributes an equal share of that
 * category's weight, regardless of its raw total marks. The category percentage
 * is therefore the MEAN of the per-evaluation percentages, not a pooled
 * sum(obtained)/sum(possible) ratio: ten quizzes worth 15% gives every quiz
 * 1.5%, fifteen quizzes gives every quiz 1%.
 *
 * The weighting matters most when raw mark counts and allocated percentages
 * point in different directions. A lab with Lab Tasks allocated 45% but worth
 * 100 raw marks, and Lab Quizzes allocated 7% but worth 10 raw marks, is NOT a
 * ~91/9 split by marks. Pooling the raw marks instead of blending by weight is
 * what made the downloaded result sheet disagree with the on-screen leaderboard.
 */

// Must stay in sync with VALID_STANDARD_CATEGORIES in labMarkController.
const VALID_STANDARD_CATEGORIES = [
  'labTasks', 'vivas', 'labTests', 'projects', 'quizzes', 'assignments',
  'presentations', 'finalProject', 'labMids', 'labFinals',
  'labActivities', 'labBehavior', 'labParticipation', 'problemSolving',
  'labWorksheets', 'troubleshooting', 'homework', 'specialMarks'
];

const { effectiveMarks } = require('./viva');

// Labels like "Lab Behaviour" must resolve to the canonical `labBehavior` key
// just like the American spelling does. Legacy labrooms created with the
// dashboard's "Class Participation" option stored their items under labTasks,
// so that label keeps pointing at labTasks; "Lab Participation" is its own key.
const normalizeLabel = (s) => String(s || '')
  .replace(/behaviour/gi, 'behavior')
  .replace(/class\s*participation/gi, 'lab tasks');

const normKey = (s) =>
  normalizeLabel(s).toLowerCase().replace(/[^a-z0-9]/g, '')
    .replace(/ies$/, 'y').replace(/sses$/, 'ss').replace(/([^s])s$/, '$1');

/**
 * Exact match wins. Otherwise accept a substring match only when it is
 * unambiguous - guessing between "projects" and "finalProject" would silently
 * apply the wrong weight, which is worse than applying none.
 */
const resolveCategoryKey = (category) => {
  const a = normKey(category);
  if (!a) return null;
  const exact = VALID_STANDARD_CATEGORIES.find((k) => normKey(k) === a);
  if (exact) return exact;
  const partial = VALID_STANDARD_CATEGORIES.filter((k) => {
    const b = normKey(k);
    return b.includes(a) || a.includes(b);
  });
  return partial.length === 1 ? partial[0] : null;
};

/**
 * Sums one category's entries.
 *  - Bypassed ("B") entries are excluded from BOTH sides: the activity does not
 *    exist for this student, so it must neither help nor hurt them.
 *  - Absent entries stay in the count as a real 0%, because the activity was
 *    still held even though nothing was earned.
 *
 * Each remaining entry's own percentage is tracked so the category percentage
 * can be their mean (equal weight per evaluation). Earned marks are the
 * VIVA-ADJUSTED ones (see utils/viva), so the marks scaled out of
 * labroom.totalMarks reflect the viva gate rather than the raw score.
 */
const sumCategory = (entries) => {
  const acc = { obtained: 0, possible: 0, count: 0, percentSum: 0 };
  const items = Array.isArray(entries)
    ? entries
    : (entries && entries.title ? [entries] : []);

  items.forEach((item) => {
    if (!item || item.isBypassed) return;
    if (item.isGraded === false && !item.isAbsent) return;
    const itemPossible = Number(item.totalMarks) || 0;
    const itemObtained = item.isAbsent ? 0 : effectiveMarks(item);
    acc.obtained += itemObtained;
    acc.possible += itemPossible;
    acc.count += 1;
    acc.percentSum += itemPossible > 0 ? (itemObtained / itemPossible) * 100 : 0;
  });
  return acc;
};

/**
 * @param {Object} labroom  The labroom document (needs sessionalActivities, optional totalMarks).
 * @param {Object} doc  A LabMark document for one student.
 * @returns {{ percentage:number, marksObtained:number, marksPossible:number, totalMarks:number,
 *             finalMarks:number, hasWeights:boolean, categoryPercentages:Object<string,number> }}
 */
const computeLabWeightedPercentage = (labroom, doc) => {
  const weightByKey = {};
  ((labroom && labroom.sessionalActivities) || []).forEach((act) => {
    if (!act || !act.category) return;
    const key = resolveCategoryKey(act.category);
    const marks = Number(act.allocatedMarks || 0);
    if (key && marks > 0) weightByKey[key] = marks;
  });

  const configuredWeights = Object.values(weightByKey);
  const hasWeights = configuredWeights.length > 0;

  // The room's total solid marks. Defaults to 100 so a lab that has never had
  // its total edited keeps behaving as a 100-mark lab.
  const totalMarks = Number(labroom && labroom.totalMarks) > 0
    ? Number(labroom.totalMarks)
    : 100;

  // Categories the teacher never gave a percentage to used to fall back to 0,
  // which silently dropped them from the denominator - a student graded only in
  // those categories scored 0% and appeared to fail. Give them the mean
  // configured percentage instead so they still count.
  const meanConfiguredWeight = hasWeights
    ? configuredWeights.reduce((a, b) => a + b, 0) / configuredWeights.length
    : 0;

  let marksObtained = 0;
  let marksPossible = 0;
  let weightedScore = 0;
  let weightTotal = 0;
  const categoryPercentages = {};

  VALID_STANDARD_CATEGORIES.forEach((targetKey) => {
    const totals = sumCategory(doc ? doc[targetKey] : null);
    const { obtained, possible, count, percentSum } = totals;
    marksObtained += obtained;
    marksPossible += possible;

    const hasEntries = possible > 0;
    const isConfigured = weightByKey[targetKey] > 0;

    // Configured activities always count, so an activity whose marks have not
    // been entered yet scores 0% while still holding its share of the total.
    // An activity the teacher never configured and never assessed is ignored.
    if (!hasEntries && !isConfigured) return;

    // Equal weight per evaluation: mean of each evaluation's percentage.
    const catPct = count > 0 ? Number((percentSum / count).toFixed(2)) : 0;
    categoryPercentages[targetKey] = catPct;

    if (hasWeights) {
      const w = isConfigured ? weightByKey[targetKey] : meanConfiguredWeight;
      if (w > 0) {
        weightedScore += catPct * w;
        weightTotal += w;
      }
    }
  });

  const percentage = hasWeights
    ? (weightTotal > 0 ? Number((weightedScore / weightTotal).toFixed(2)) : 0)
    : (marksPossible > 0 ? Number(((marksObtained / marksPossible) * 100).toFixed(2)) : 0);

  // Percentage -> marks out of the room's (editable) total. A student at 70%
  // in a 50-mark lab is awarded 35 of 50.
  const finalMarks = Number(((percentage / 100) * totalMarks).toFixed(2));

  return {
    percentage,
    marksObtained,
    marksPossible,
    totalMarks,
    finalMarks,
    hasWeights,
    weightTotal,
    categoryPercentages
  };
};

const DEFAULT_LAB_ACTIVITIES = [
  { category: 'Lab Tasks', allocatedMarks: 50 },
  { category: 'Vivas', allocatedMarks: 30 },
  { category: 'Lab Tests', allocatedMarks: 20 }
];

const hasLabEntries = (doc, targetKey) => {
  const value = doc ? doc[targetKey] : null;
  const items = Array.isArray(value) ? value : (value && value.title ? [value] : []);
  return items.some((item) => item && !item.isBypassed && (item.isGraded !== false || item.isAbsent === true));
};

/**
 * Current solid marks for a lab student, expressed out of the labroom's total
 * marks and split into its configured activities. Uses the same weighted helper
 * that produces the leaderboard percentage, so the headline marks and every
 * component always reconcile.
 */
const computeLabSolidMarks = (labroom, doc) => {
  const weighted = computeLabWeightedPercentage(labroom, doc);
  const { getGradeAndGpa } = require('./gradeScale');
  const graded = getGradeAndGpa(weighted.percentage);

  const configured = (labroom && Array.isArray(labroom.sessionalActivities) && labroom.sessionalActivities.length > 0)
    ? labroom.sessionalActivities
    : DEFAULT_LAB_ACTIVITIES;

  const allocatedSum = configured.reduce((acc, act) => acc + (Number(act.allocatedMarks) || 0), 0);
  const weightDenominator = weighted.hasWeights && weighted.weightTotal > 0
    ? weighted.weightTotal
    : (allocatedSum > 0 ? allocatedSum : 100);

  let gradedObtained = 0;
  let gradedTotal = 0;
  const components = configured
    .filter((act) => act && act.category)
    .map((act) => {
    const key = resolveCategoryKey(act.category);
    const weightPct = Number(act.allocatedMarks) || 0;
    const maxMarks = Number(((weightPct / weightDenominator) * weighted.totalMarks).toFixed(2));
    const pct = key ? Number(weighted.categoryPercentages[key] || 0) : 0;
    const isGraded = key ? hasLabEntries(doc, key) : false;
    const solidMarks = Number(((pct / 100) * maxMarks).toFixed(2));
    if (isGraded) {
      gradedObtained += solidMarks;
      gradedTotal += maxMarks;
    }
    return {
      label: act.category,
      key: key || String(act.category || '').toLowerCase(),
      weight: weightPct,
      percentage: Number(pct.toFixed(2)),
      solidMarks: isGraded ? solidMarks : 0,
      maxMarks,
      graded: isGraded
    };
  });

  const gradedPercentage = gradedTotal > 0
    ? Number(((gradedObtained / gradedTotal) * 100).toFixed(2))
    : 0;

  return {
    obtained: weighted.finalMarks,
    total: weighted.totalMarks,
    percentage: weighted.percentage,
    overallPercentage: weighted.percentage,
    finalMarks: weighted.finalMarks,
    totalMarks: weighted.totalMarks,
    letterGrade: graded.grade,
    gradePoint: graded.gradePoint,
    isFailing: graded.isFailing,
    gradedObtained: Number(gradedObtained.toFixed(2)),
    gradedTotal: Number(gradedTotal.toFixed(2)),
    gradedPercentage,
    components
  };
};

module.exports = {
  computeLabWeightedPercentage,
  computeLabSolidMarks,
  resolveCategoryKey,
  VALID_STANDARD_CATEGORIES
};