/**
 * Generic class-wide score statistics for any graded entity - one activity item,
 * one exam, a whole category or a derived component percentage.
 *
 * The room pages already compute a class average by walking `rankings[].marksDoc`.
 * This module does the same walk once and returns the min, max and average in the
 * same pass, so every readout (sessional activities, mids, finals, lab tasks,
 * lab mids/finals, overall components) describes the same set of marks. All
 * figures use effectiveMarks, so a viva-gated score is reported after its viva
 * multiplier exactly like the stored grade and the existing class average.
 *
 * Besides the numbers, each result carries the student who scored the minimum and
 * the maximum (`minStudent` / `maxStudent`) so the UI can name the topper and the
 * lowest scorer next to the marks instead of only showing anonymous figures.
 *
 * Absent students are NOT zero scores here: they have no mark for that entity, so
 * they are left out of the min, the max and the average entirely. Counting them
 * as 0 turned a quiz everyone else aced into a class minimum of 0 and dragged
 * the average down, which hid the actual spread of the students who sat it.
 * (Absence still counts as 0 in a student's own grade and in grading progress -
 * this module only describes the class statistics of scored work.)
 */

import { effectiveMarks } from './viva';

// batch-submit writes -99 for a row the teacher left blank. Such a row is not a
// real score and must not become the class minimum.
const UNGRADED = -99;

const round = (value) => Number((Number(value) || 0).toFixed(2));

const isGraded = (entry) => {
  if (!entry || entry.isBypassed || entry.isAbsent === true) return false;
  if (entry.obtainedMarks === undefined || entry.obtainedMarks === null || entry.obtainedMarks === '') return false;
  const raw = Number(entry.obtainedMarks);
  return Number.isFinite(raw) && raw !== UNGRADED;
};

const scoreOf = (entry) => effectiveMarks(entry);

const entriesOf = (doc, key) => {
  if (!doc || !key) return [];
  const value = doc[key];
  if (Array.isArray(value)) return value;
  if (value && value.title) return [value];
  // Custom / teacher-defined categories are not top-level keys on the marks
  // document; they live in customActivities[].items under the lowercased name.
  const wanted = String(key).trim().toLowerCase();
  const custom = (doc.customActivities || []).find(
    (c) => String(c?.categoryName || '').trim().toLowerCase() === wanted
  );
  return custom && Array.isArray(custom.items) ? custom.items : [];
};

const docsOf = (rankings, fallbackDocs) =>
  rankings && rankings.length > 0 ? rankings : (fallbackDocs || []);

const pickStudent = (student) => {
  if (!student || typeof student !== 'object') return null;
  const name = student.name || '';
  const rollNo = student.rollNo || '';
  if (!name && !rollNo) return null;
  return { name, rollNo };
};

/** Min / max / average of any list of numbers. */
export const summarizeScores = (scores) => {
  const values = (scores || [])
    .map((v) => Number(v))
    .filter((v) => Number.isFinite(v));
  if (values.length === 0) return { min: 0, max: 0, average: 0, count: 0, minStudent: null, maxStudent: null };
  const sum = values.reduce((acc, v) => acc + v, 0);
  return {
    min: round(Math.min(...values)),
    max: round(Math.max(...values)),
    average: round(sum / values.length),
    count: values.length,
    minStudent: null,
    maxStudent: null
  };
};

/**
 * Min / max / average of a list of `{ value, student }` items, keeping track of
 * which student holds the lowest and highest score. Ties resolve to the first
 * student encountered, which matches the order the roster is displayed in.
 */
export const summarizeLabeledScores = (items) => {
  const valid = (items || []).filter((item) => Number.isFinite(Number(item && item.value)));
  if (valid.length === 0) {
    return { min: 0, max: 0, average: 0, count: 0, minStudent: null, maxStudent: null };
  }
  let minItem = valid[0];
  let maxItem = valid[0];
  let sum = 0;
  valid.forEach((item) => {
    const value = Number(item.value);
    sum += value;
    if (value < Number(minItem.value)) minItem = item;
    if (value > Number(maxItem.value)) maxItem = item;
  });
  return {
    min: round(minItem.value),
    max: round(maxItem.value),
    average: round(sum / valid.length),
    count: valid.length,
    minStudent: pickStudent(minItem.student),
    maxStudent: pickStudent(maxItem.student)
  };
};

/** Marks and percentage views of one labeled score list against a shared total. */
export const buildRangeStats = (items, total) => {
  const totalMarks = Number(total) > 0 ? Number(total) : 0;
  const marks = summarizeLabeledScores(items);
  const pctItems = (items || [])
    .filter((item) => Number.isFinite(Number(item && item.value)))
    .map((item) => ({
      value: totalMarks > 0 ? (Number(item.value) / totalMarks) * 100 : 0,
      student: item.student
    }));
  const percentages = summarizeLabeledScores(pctItems);
  return {
    count: marks.count,
    total: round(totalMarks),
    min: { marks: marks.min, pct: percentages.min },
    max: { marks: marks.max, pct: percentages.max },
    average: { marks: marks.average, pct: percentages.average },
    minStudent: marks.minStudent,
    maxStudent: marks.maxStudent
  };
};

/** One titled item inside an array category (Quiz 1, Assignment 2, ...). */
export const getItemMarkStats = (rankings, key, title, fallbackDocs) => {
  const wanted = String(title || '').trim().toLowerCase();
  const items = [];
  let total = 0;
  docsOf(rankings, fallbackDocs).forEach((row) => {
    const doc = (row && row.marksDoc) || row || {};
    const match = entriesOf(doc, key)
      .find((entry) => String(entry && entry.title || '').trim().toLowerCase() === wanted);
    if (!isGraded(match)) return;
    items.push({ value: scoreOf(match), student: row && row.student });
    if (Number(match.totalMarks) > 0) total = Number(match.totalMarks);
  });
  return buildRangeStats(items, total);
};

/** A single object category: classroom mids / finals / finalProject. */
export const getExamMarkStats = (rankings, key) => {
  const items = [];
  let total = 0;
  docsOf(rankings).forEach((row) => {
    const doc = (row && row.marksDoc) || row || {};
    const exam = doc[key] || (row && row[key]);
    if (!isGraded(exam) || !(Number(exam.totalMarks) > 0)) return;
    items.push({ value: scoreOf(exam), student: row && row.student });
    total = Number(exam.totalMarks);
  });
  return buildRangeStats(items, total);
};

/** A whole category (array of items, or a single exam object). */
export const getCategoryMarkStats = (rankings, key) => {
  const items = [];
  let total = 0;
  docsOf(rankings).forEach((row) => {
    const doc = (row && row.marksDoc) || row || {};
    const entries = entriesOf(doc, key);
    const graded = entries.filter(isGraded);
    if (graded.length === 0) return;
    items.push({
      value: graded.reduce((sum, entry) => sum + scoreOf(entry), 0),
      student: row && row.student
    });
    const studentTotal = graded.reduce(
      (sum, entry) => sum + (Number(entry.totalMarks) || 0), 0
    );
    total = Math.max(total, studentTotal);
  });
  return buildRangeStats(items, total);
};

/**
 * Min / max / average of a derived component column on the ranking rows.
 *
 * The component fields are already final scores (percentages for
 * `overallPercentage` / `percentage`, marks for `finalMarks`), so the marks and
 * percentage views both carry the raw value. This keeps `min.marks` usable in a
 * marks readout and `min.pct` usable in a percentage one without guessing a
 * total that differs between callers.
 */
export const getComponentStats = (rankings, field) => {
  const items = (rankings || []).map((row) => ({
    value: Number(row && row[field] || 0),
    student: row && row.student
  }));
  const summary = summarizeLabeledScores(items);
  return {
    count: summary.count,
    total: 0,
    min: { marks: summary.min, pct: summary.min },
    max: { marks: summary.max, pct: summary.max },
    average: { marks: summary.average, pct: summary.average },
    minStudent: summary.minStudent,
    maxStudent: summary.maxStudent
  };
};
