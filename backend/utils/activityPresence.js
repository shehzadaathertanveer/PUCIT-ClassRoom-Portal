const Mark = require('../models/markSchema');
const LabMark = require('../models/labMarkSchema');

const CLASSROOM_STANDARD_KEYS = new Set([
  'quizzes',
  'assignments',
  'presentations',
  'projects',
  'homework',
  'classActivities',
  'classParticipation',
  'vivas',
  'specialMarks',
  'mids',
  'finals',
  'finalProject',
]);

const CLASSROOM_EXAM_KEYS = new Set(['mids', 'finals', 'finalProject']);

const norm = (value) => String(value || '').trim().toLowerCase();

const looksLikeGradedLabRow = (item) => {
  if (!item || typeof item !== 'object') return false;
  if (item.isGraded === true) return true;
  if (item.isGraded === false) return false;
  if (item.isAbsent === true || item.isBypassed === true) return true;
  return Number(item.obtainedMarks) > 0;
};

const looksLikeGradedClassroomExam = (exam) => {
  if (!exam || typeof exam !== 'object') return false;
  // Freshly created Mark documents carry the legacy placeholder exam:
  // { title: 'Exam', totalMarks: 0, obtainedMarks: 0 }. It is not a saved
  // result even if a teacher happens to name their exam "Exam".
  return Number(exam.totalMarks) > 0
    || exam.isAbsent === true
    || exam.isBypassed === true
    || Number(exam.obtainedMarks) > 0;
};

const listFrom = (value) => {
  if (Array.isArray(value)) return value;
  if (value && typeof value === 'object' && value.title) return [value];
  return [];
};

/**
 * True when any student already has a graded row for this activity. Callers
 * use this before a batch save to tell a brand-new activity's first marks
 * upload from an ordinary update to an existing activity (complete marksheet,
 * recalculation, rename, etc.). Labroom creation seeds ungraded placeholder
 * rows, so mere row presence is not enough there.
 */
async function hasExistingGradedActivity({
  roomType,
  roomId,
  categoryKey,
  categoryAliases = [],
  titles = [],
}) {
  const wantedTitles = new Set(titles.map(norm).filter(Boolean));
  if (!wantedTitles.size || !categoryKey) return false;
  const matchesTitle = (item) => item && wantedTitles.has(norm(item.title));

  if (roomType === 'CLASSROOM') {
    const isStandard = CLASSROOM_STANDARD_KEYS.has(categoryKey);
    const select = isStandard ? categoryKey : 'customActivities';
    const docs = await Mark.find({ classroom: roomId }).select(select).lean();

    if (CLASSROOM_EXAM_KEYS.has(categoryKey)) {
      return docs.some((doc) => {
        const exam = doc[categoryKey];
        return matchesTitle(exam) && looksLikeGradedClassroomExam(exam);
      });
    }

    if (isStandard) {
      return docs.some((doc) => listFrom(doc[categoryKey]).some(matchesTitle));
    }

    const allowedNames = new Set([categoryKey, ...categoryAliases].map(norm).filter(Boolean));
    return docs.some((doc) => (Array.isArray(doc.customActivities) ? doc.customActivities : []).some((cat) => (
      allowedNames.has(norm(cat?.categoryName))
      && listFrom(cat?.items).some(matchesTitle)
    )));
  }

  if (roomType === 'LABROOM') {
    const docs = await LabMark.find({ labroom: roomId }).select(categoryKey).lean();
    return docs.some((doc) => listFrom(doc[categoryKey]).some((item) => (
      matchesTitle(item) && looksLikeGradedLabRow(item)
    )));
  }

  return false;
}

module.exports = {
  hasExistingGradedActivity,
  looksLikeGradedLabRow,
  looksLikeGradedClassroomExam,
};
