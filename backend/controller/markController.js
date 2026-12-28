const Mark = require('../models/markSchema');
const Classroom = require('../models/classRoomSchema');
const Labroom = require('../models/labSchema');
const User = require('../models/userSchema');
const catchAsync = require('../utils/catchAsyncError');
const AppError = require('../utils/appError');
const { publicIdsFromAttachment, publicIdsFromMarkDoc, publicIdsFromMarkRows, safeDestroyPublicIds } = require('../utils/cloudinaryCleanup');
const sendStyledEmail = require('../utils/emailService'); // Centralized email utility with IPv4 Render fix & dark theme layout
const { actorRoleLabel } = require('../utils/actorRole');
const { createBypassRules, BYPASS_SENTINEL, UNGRADED_SENTINEL, parseMarkInput, applyBypassLimitToItems } = require('../utils/bypassRules');
const { computeClassroomSolidMarks } = require('../utils/classroomSolidMarks');
const { getGradeAndGpa } = require('../utils/gradeScale');
const { deleteAssignmentById } = require('./assignmentController');
const { syncAutoAttendanceForRoom } = require('./attendanceController');
const { hasExistingGradedActivity } = require('../utils/activityPresence');
const { computeReferencedMarks, recalcDependentRefs, normalizeBypassedRefMode, DEFAULT_BYPASSED_REF_MODE } = require('../utils/refGrading');
const { syncMarksToLinked, clearSyncedFromLinked, renamePairTitle, removePairedActivity } = require('../utils/linking');
const {
  applyVivaMultiplier,
  effectiveMarks,
  normalizeVivaScore,
  VIVA_MAX
} = require('../utils/viva');

const STANDARD_CATEGORIES = [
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
  'finalProject'
];

// Helper: Normalize Schema Target Keys Safely (Mapped to Fixed University Categories)
const getNormalizedTargetKey = (rawType = '') => {
  const raw = String(rawType || '').trim();

  // Already a canonical schema key (e.g. "classActivities", "mids"). Return it
  // untouched so this resolver is idempotent. Bypass limits are WRITTEN with
  // this function and READ back with it, so a lossy round trip would silently
  // drop the teacher's setting and leave bypassing permanently disabled.
  if (STANDARD_CATEGORIES.includes(raw)) return raw;

  const clean = raw.toLowerCase();
  if (STANDARD_CATEGORIES.includes(clean)) return clean;

  // Idempotency guard for already-normalised keys that are NOT in
  // STANDARD_CATEGORIES. Without this, "labReports" falls through to the
  // dynamic fallback below and becomes "labreports", so a cap the UI saved was
  // read back under a different key and silently appeared unset. The UI always
  // sends the key it received, so every resolver output must survive a second
  // pass unchanged.
  const dynamicFallback = (input) => {
    const camel = input
      .replace(/[^a-zA-Z0-9]+(.)/g, (m, chr) => chr.toUpperCase())
      .replace(/[^a-zA-Z0-9]/g, '');
    return camel.endsWith('s') ? camel : camel + 's';
  };
  // Checked against the ORIGINAL string, not the lowercased one: lowercasing
  // first would flatten "labReports" to "labreports", which no longer compares
  // equal and would re-enter the fallback below as a different key.
  if (dynamicFallback(raw) === raw) return raw;

  if (clean.includes('quiz')) return 'quizzes';
  if (clean.includes('assign')) return 'assignments';
  if (clean.includes('present')) return 'presentations';
  if (clean.includes('final project')) return 'finalProject';
  if (clean.includes('project')) return 'projects';
  if (clean.includes('homework')) return 'homework';
  if (clean.includes('class activ')) return 'classActivities';
  if (clean.includes('particip')) return 'classParticipation';
  if (clean.includes('viva')) return 'vivas';
  if (clean.includes('special')) return 'specialMarks';
  if (clean === 'mids' || clean === 'midterm') return 'mids';
  if (clean === 'finals' || clean === 'final') return 'finals';
  
  // Dynamic normalization fallback for safety
  return dynamicFallback(clean);
};

// Helper: Normalizes singular/plural category inputs from frontend UI variants
const CATEGORY_MAP = {
  quiz: 'quizzes',
  quizzes: 'quizzes',
  assignment: 'assignments',
  assignments: 'assignments',
  presentation: 'presentations',
  presentations: 'presentations',
  project: 'projects',
  projects: 'projects',
  'final project': 'finalProject',
  finalproject: 'finalProject',
  homework: 'homework',
  'class activity': 'classActivities',
  classactivity: 'classActivities',
  classactivities: 'classActivities',
  'class participation': 'classParticipation',
  classparticipation: 'classParticipation',
  viva: 'vivas',
  vivas: 'vivas',
  'special marks': 'specialMarks',
  specialmarks: 'specialMarks',
  mids: 'mids',
  midterm: 'mids',
  finals: 'finals',
  final: 'finals',
};

// Helper: Extract numbers safely for sorting (e.g., BITF25A012 -> 12)
const getRollDigits = (rollNo = '') => {
  const digits = rollNo.replace(/\D/g, '');
  if (!digits) return 99999;
  return parseInt(digits.slice(-3), 10);
};

// Helper: Safely normalize Cloudinary file payload
const parseCloudinaryFile = (item = {}) => {
  const fileSource = item.file || item;
  if (fileSource && typeof fileSource === 'object' && (fileSource.url || fileSource.secure_url || fileSource.fileUrl)) {
    return {
      url: fileSource.url || fileSource.secure_url || fileSource.fileUrl || '',
      public_id: fileSource.public_id || '',
      fileType: fileSource.fileType || fileSource.format || '',
      fileName: fileSource.fileName || fileSource.original_filename || '',
    };
  }
  if (typeof item.fileUrl === 'string' && item.fileUrl.trim() !== '') {
    return { url: item.fileUrl, public_id: '', fileType: '', fileName: '' };
  }
  return null;
};

// ---------------------------------------------------------------------------
// Bypass ("B") support
// ---------------------------------------------------------------------------
// Limits are enforced server side (see utils/bypassRules) so a TA cannot exceed
// a cap by calling the API directly.
const SINGLE_ENTRY_KEYS = ['mids', 'finals', 'finalProject'];

// getItems knows where each category actually lives on a Mark doc. Custom
// (teacher-defined) activities are nested under customActivities[].items rather
// than being a top-level array, so they need matching on categoryName - without
// this their bypasses were never counted and the limit never applied.
const getClassroomCategoryItems = (markDoc, targetCategory) => {
  if (SINGLE_ENTRY_KEYS.includes(targetCategory)) {
    return markDoc[targetCategory] ? [markDoc[targetCategory]] : [];
  }
  if (Array.isArray(markDoc[targetCategory])) return markDoc[targetCategory];

  const wanted = String(targetCategory || '').trim().toLowerCase();
  const customCat = (markDoc.customActivities || []).find((c) => {
    const name = String(c && c.categoryName ? c.categoryName : '').trim().toLowerCase();
    return name === wanted || getNormalizedTargetKey(name) === targetCategory;
  });
  return customCat && Array.isArray(customCat.items) ? customCat.items : [];
};

// The room-side definitions for a category (titles, totals, viva flags). Used by
// auto-bypass to know how many evaluations the class actually has, including
// teacher-defined custom categories that live under classroom.customActivities.
const getRoomCategoryItems = (room, targetCategory, rawCategory = '') => {
  if (!room) return [];
  if (SINGLE_ENTRY_KEYS.includes(targetCategory)) {
    return room[targetCategory] && room[targetCategory].title ? [room[targetCategory]] : [];
  }
  if (Array.isArray(room[targetCategory])) return room[targetCategory];

  const wanted = String(targetCategory || '').trim().toLowerCase();
  const raw = String(rawCategory || '').trim().toLowerCase();
  const customCat = (room.customActivities || []).find((c) => {
    const name = String(c && c.categoryName ? c.categoryName : '').trim().toLowerCase();
    return name === wanted || name === raw || getNormalizedTargetKey(name) === targetCategory;
  });
  return customCat && Array.isArray(customCat.items) ? customCat.items : [];
};

// How many graded activities a category holds. mids/finals/finalProject are single
// objects; everything else is an array. Used to clamp bypass limits so a student
// can never bypass every activity in a category.
const countCategorySlots = (room, categoryKey) => {
  if (!room) return 0;
  const SINGLE = ['mids', 'finals', 'finalProject'];
  if (SINGLE.includes(categoryKey)) {
    return room[categoryKey] && room[categoryKey].title ? 1 : 0;
  }
  return Array.isArray(room[categoryKey]) ? room[categoryKey].length : 0;
};

const { canBypass, getBypassLimit } = createBypassRules({
  resolveKey: (catName = '') => getNormalizedTargetKey(String(catName || '')),
  getItems: getClassroomCategoryItems,
  getSlotCount: countCategorySlots
});

/**
 * How many activities this classroom actually holds in each category.
 *
 * The bypass panel used to render a box for every category the schema supports,
 * which buried the real ones under a wall of empty inputs for categories the
 * teacher never uses. Reporting the live counts lets the UI show exactly the
 * categories present in THIS room, and it is recomputed on every fetch so the list
 * follows the room's activities as they are added or removed.
 *
 * Standard keys are counted from the room document. Classroom is also the room
 * type that can hold teacher-defined categories (stored under customActivities
 * in the mark docs), so a sessional entry that resolves to a non-standard key is
 * counted too. Labroom is deliberately excluded: its mark schema has no custom
 * bucket, and its resolver folds unknown names into labTasks, so counting them
 * here would double-count lab tasks and expose that collision in the UI.
 */
const buildClassroomActivityCounts = (classroom) => {
  const counts = {};
  for (const key of STANDARD_CATEGORIES) {
    counts[key] = countCategorySlots(classroom, key);
  }

  for (const act of classroom?.sessionalActivities || []) {
    const label = typeof act === 'string' ? act : act?.category || act?.categoryName || '';
    if (!label) continue;
    // A sessional entry is a weight allocation, so it only counts when marks are
    // actually allocated to it.
    const allocated = Number(typeof act === 'object' ? act.allocatedMarks : 0) || 0;
    if (allocated <= 0) continue;

    const key = getNormalizedTargetKey(String(label));
    if (STANDARD_CATEGORIES.includes(key)) continue; // already counted above
    counts[key] = (counts[key] || 0) + 1;
  }

  return counts;
};

// =============================================================================
// 1. GET BULK SHEET FOR ADDING MARKS (FIXED TO INCLUDE CUSTOM ACTIVITIES)
// =============================================================================
exports.getBulkMarkSheet = catchAsync(async (req, res, next) => {
  const { classroomId } = req.params;

  const classroom = await Classroom.findOne({ _id: classroomId, isActive: true })
    .populate('students', 'name rollNo email personalNotificationEmail')
    .populate('tas', 'name')
    .lean();

  if (!classroom) {
    return next(new AppError('Active classroom not found!', 404));
  }

  const prefix = classroom.sectionPrefix.toUpperCase();
  const regular = [];
  const addDrop = [];

  (classroom.students || []).forEach((student) => {
    const roll = student.rollNo ? student.rollNo.toUpperCase() : '';
    if (roll.startsWith(prefix)) {
      regular.push(student);
    } else {
      addDrop.push(student);
    }
  });

  regular.sort((a, b) => getRollDigits(a.rollNo) - getRollDigits(b.rollNo));
  addDrop.sort((a, b) => (a.rollNo || '').localeCompare(b.rollNo || ''));

  const sortedStudents = [...regular, ...addDrop];
  const studentIds = sortedStudents.map((s) => s._id);

  const existingMarks = await Mark.find({
    classroom: classroomId,
    student: { $in: studentIds },
  }).lean();

  res.status(200).json({
    status: 'success',
    data: {
      classroom: {
        _id: classroom._id,
        className: classroom.className,
        sectionPrefix: classroom.sectionPrefix,
        quizzes: (classroom.quizzes || []).sort((a, b) => {
          const na = Number((a.title || '').match(/(\d+)/)?.[1] || 0);
          const nb = Number((b.title || '').match(/(\d+)/)?.[1] || 0);
          return na - nb;
        }),
        assignments: classroom.assignments,
        presentations: classroom.presentations,
        projects: classroom.projects,
        homework: classroom.homework,
        classActivities: classroom.classActivities,
        classParticipation: classroom.classParticipation,
        vivas: classroom.vivas,
        specialMarks: classroom.specialMarks,
        mids: classroom.mids,
        finals: classroom.finals,
        finalProject: classroom.finalProject,
        sessionalActivities: classroom.sessionalActivities,
        customActivities: classroom.customActivities || [], // <--- CRITICAL FIX INCLUDED
        tas: (classroom.tas || []).map((ta) => ({ _id: ta?._id || ta, name: ta?.name || '' }))
      },
      students: sortedStudents,
      existingMarks,
    },
  });
});

// =============================================================================
// 1.1 GET UNASSIGNED STUDENTS FOR A SPECIFIC EVALUATION ITEM
// =============================================================================
exports.getUnassignedStudents = catchAsync(async (req, res, next) => {
  const { classroomId } = req.params;
  const { category, title } = req.query;

  if (!category || !title) {
    return next(new AppError('Valid category and item title are required!', 400));
  }

  const cleanCategory = category.trim().toLowerCase();
  const resolvedCategory = CATEGORY_MAP[cleanCategory] || getNormalizedTargetKey(cleanCategory);
  const isStandard = STANDARD_CATEGORIES.includes(resolvedCategory);

  const classroom = await Classroom.findOne({ _id: classroomId, isActive: true })
    .populate('students', 'name rollNo email personalNotificationEmail')
    .lean();

  if (!classroom) return next(new AppError('Classroom not found!', 404));

  const allStudents = classroom.students || [];
  const studentIds = allStudents.map(s => s._id);

  const markDocs = await Mark.find({
    classroom: classroomId,
    student: { $in: studentIds }
  }).lean();

  const gradedStudentIds = new Set();
  const cleanTitle = title.trim().toLowerCase();

  markDocs.forEach(doc => {
    if (['mids', 'finals', 'finalProject'].includes(resolvedCategory)) {
      if (doc[resolvedCategory] && doc[resolvedCategory].totalMarks > 0) {
        gradedStudentIds.add(doc.student.toString());
      }
    } else if (isStandard) {
      const itemsList = doc[resolvedCategory] || [];
      const found = itemsList.find(item => item.title && item.title.trim().toLowerCase() === cleanTitle);
      if (found) {
        gradedStudentIds.add(doc.student.toString());
      }
    } else if (Array.isArray(doc.customActivities)) {
      doc.customActivities.forEach(cat => {
        if (cat.categoryName?.trim().toLowerCase() === resolvedCategory.toLowerCase() ||
            cat.categoryName?.trim().toLowerCase() === cleanCategory.toLowerCase()) {
          const found = (cat.items || []).find(i => i.title?.trim().toLowerCase() === cleanTitle);
          if (found) gradedStudentIds.add(doc.student.toString());
        }
      });
    }
  });

  const unassignedStudents = allStudents.filter(s => !gradedStudentIds.has(s._id.toString()));

  res.status(200).json({
    status: 'success',
    results: unassignedStudents.length,
    data: { unassignedStudents }
  });
});

// =============================================================================
// 1.2 GET PENDING GRADING ACTIVITIES
// =============================================================================
exports.getPendingGradingActivities = catchAsync(async (req, res, next) => {
  const { classroomId } = req.params;

  const classroom = await Classroom.findOne({ _id: classroomId, isActive: true })
    .populate('students', '_id')
    .lean();

  if (!classroom) return next(new AppError('Classroom not found!', 404));

  const totalStudentsCount = (classroom.students || []).length;
  if (totalStudentsCount === 0) {
    return res.status(200).json({ status: 'success', data: { pendingActivities: [] } });
  }

  const markDocs = await Mark.find({ classroom: classroomId }).lean();
  const gradedCountMap = {};

  const trackingCategories = [
    'quizzes', 'assignments', 'presentations', 'projects', 
    'homework', 'classActivities', 'classParticipation', 'vivas', 'specialMarks'
  ];

  markDocs.forEach(doc => {
    const studentId = doc.student.toString();
    trackingCategories.forEach(cat => {
      if (Array.isArray(doc[cat])) {
        doc[cat].forEach(item => {
          if (item.title && item.totalMarks > 0) {
            const key = `${cat}:${item.title.trim().toLowerCase()}`;
            if (!gradedCountMap[key]) gradedCountMap[key] = new Set();
            gradedCountMap[key].add(studentId);
          }
        });
      }
    });

    if (Array.isArray(doc.customActivities)) {
      doc.customActivities.forEach(cat => {
        if (Array.isArray(cat.items)) {
          cat.items.forEach(item => {
            if (item.title && item.totalMarks > 0) {
              const key = `${cat.categoryName.trim().toLowerCase()}:${item.title.trim().toLowerCase()}`;
              if (!gradedCountMap[key]) gradedCountMap[key] = new Set();
              gradedCountMap[key].add(studentId);
            }
          });
        }
      });
    }
  });

  const pendingActivities = [];
  const checkListCategories = [
    { key: 'quizzes', items: (classroom.quizzes || []).sort((a, b) => {
          const na = Number((a.title || '').match(/(\d+)/)?.[1] || 0);
          const nb = Number((b.title || '').match(/(\d+)/)?.[1] || 0);
          return na - nb;
        }) },
    { key: 'assignments', items: classroom.assignments || [] },
    { key: 'presentations', items: classroom.presentations || [] },
    { key: 'projects', items: classroom.projects || [] },
    { key: 'homework', items: classroom.homework || [] },
    { key: 'classActivities', items: classroom.classActivities || [] },
    { key: 'classParticipation', items: classroom.classParticipation || [] },
    { key: 'vivas', items: classroom.vivas || [] },
    { key: 'specialMarks', items: classroom.specialMarks || [] }
  ];

  checkListCategories.forEach(catGroup => {
    catGroup.items.forEach(item => {
      const title = item.title;
      const key = `${catGroup.key}:${title.trim().toLowerCase()}`;
      const gradedSet = gradedCountMap[key] || new Set();
      const remainingCount = totalStudentsCount - gradedSet.size;

      if (remainingCount > 0) {
        pendingActivities.push({
          category: catGroup.key,
          title,
          totalStudents: totalStudentsCount,
          gradedCount: gradedSet.size,
          remainingCount
        });
      }
    });
  });

  if (Array.isArray(classroom.customActivities)) {
    classroom.customActivities.forEach(customCat => {
      const catName = customCat.categoryName;
      if (Array.isArray(customCat.items)) {
        customCat.items.forEach(item => {
          const title = item.title;
          const key = `${catName.trim().toLowerCase()}:${title.trim().toLowerCase()}`;
          const gradedSet = gradedCountMap[key] || new Set();
          const remainingCount = totalStudentsCount - gradedSet.size;

          if (remainingCount > 0) {
            pendingActivities.push({
              category: catName,
              title,
              totalStudents: totalStudentsCount,
              gradedCount: gradedSet.size,
              remainingCount
            });
          }
        });
      }
    });
  }

  res.status(200).json({
    status: 'success',
    data: { pendingActivities }
  });
});

exports.getPendingActivities = exports.getPendingGradingActivities;

// =============================================================================
// 1.3 GET CLASSROOM ANALYTICS, CLASS AVERAGES & PERFORMANCE TIERS
// =============================================================================
exports.getClassAnalytics = catchAsync(async (req, res, next) => {
  const { classroomId } = req.params;

  const classroom = await Classroom.findOne({ _id: classroomId, isActive: true })
    .populate('students', '_id rollNo name')
    .lean();

  if (!classroom) return next(new AppError('Classroom not found!', 404));

  const markDocs = await Mark.find({ classroom: classroomId }).lean();
  const activeStudents = classroom.students || [];
  const activeStudentIds = new Set(activeStudents.map(s => s._id.toString()));

  const markMap = new Map();
  markDocs.forEach(doc => {
    if (doc.student && activeStudentIds.has(doc.student.toString())) {
      markMap.set(doc.student.toString(), doc);
    }
  });

  let sumSessional = 0, sumMids = 0, sumFinals = 0, sumOverall = 0;
  let sessionalCount = 0, midsCount = 0, finalsCount = 0, overallCount = 0;
let sumGradePoints = 0, gradePointCount = 0;

  const tiers = { excellent: 0, good: 0, average: 0, needsImprovement: 0 };

  const rankings = activeStudents.map(st => {
    const studentIdStr = st._id.toString();
    const doc = markMap.get(studentIdStr) || { 
      quizzes: [], 
      assignments: [], 
      presentations: [],
      projects: [],
      homework: [],
      classActivities: [],
      classParticipation: [],
      vivas: [],
      specialMarks: [],
      customActivities: [],
      mids: { totalMarks: 0, obtainedMarks: 0 }, 
      finals: { totalMarks: 0, obtainedMarks: 0 },
      finalProject: { totalMarks: 0, obtainedMarks: 0 } 
    };

    // One shared helper produces the sessional weightage, the overall standing
    // out of 100 solid marks, the grade and the per-component solid-mark
    // breakdown. The stored grade, leaderboard and dashboard all read this same
    // calculation, so a student can never see two different totals.
    const solid = computeClassroomSolidMarks(doc, classroom);
    const sessionalPercentage = solid.sessionalPercentage;
    const midsPercentage = solid.midsPercentage;
    const finalsPercentage = solid.finalsPercentage;
    const overallPercentage = solid.overallPercentage;
    const overallMarks = solid.overallMarks;

    if (solid.sessionalHasSessionals) {
      sumSessional += sessionalPercentage;
      sessionalCount++;
    }
    if (!doc.mids?.isBypassed) { sumMids += midsPercentage; midsCount++; }
    if (!doc.finals?.isBypassed) { sumFinals += finalsPercentage; finalsCount++; }
    sumOverall += overallPercentage; overallCount++;

    sumGradePoints += solid.gradePoint;
    gradePointCount++;

    // Tier boundaries aligned with the grade scale so a student's tier always
    // agrees with the grade shown to them.
    if (overallPercentage >= 80) tiers.excellent++;
    else if (overallPercentage >= 65) tiers.good++;
    else if (overallPercentage >= 50) tiers.average++;
    else tiers.needsImprovement++;

    return {
      student: { _id: st._id, name: st.name, rollNo: st.rollNo },
      sessionalPercentage,
      midsPercentage,
      finalsPercentage,
      overallPercentage,
      overallMarks,
      letterGrade: solid.letterGrade,
      gradePoint: solid.gradePoint,
      isFailing: solid.isFailing,
      currentMarks: {
        obtained: solid.obtained,
        total: solid.total,
        percentage: solid.percentage,
        letterGrade: solid.letterGrade,
        gradePoint: solid.gradePoint,
        gradedObtained: solid.gradedObtained,
        gradedTotal: solid.gradedTotal,
        gradedPercentage: solid.gradedPercentage,
        components: solid.components
      },
      marksDoc: doc
    };
  });

  rankings.sort((a, b) => b.overallPercentage - a.overallPercentage);

  const classAverages = {
    sessionalPercentage: sessionalCount > 0 ? Number((sumSessional / sessionalCount).toFixed(2)) : 0,
    midsPercentage: midsCount > 0 ? Number((sumMids / midsCount).toFixed(2)) : 0,
    finalsPercentage: finalsCount > 0 ? Number((sumFinals / finalsCount).toFixed(2)) : 0,
    overallPercentage: overallCount > 0 ? Number((sumOverall / overallCount).toFixed(2)) : 0,
    // Class average expressed as marks out of the 100 solid marks the course is
    // worth, so staff can read "72.25/100" rather than only a percentage.
    overallMarks: overallCount > 0 ? Number((sumOverall / overallCount).toFixed(2)) : 0,
    // Class average grade point, so staff see the cohort's GPA alongside the
    // average percentage rather than having to average letters by hand.
    averageGradePoint: gradePointCount > 0 ? Number((sumGradePoints / gradePointCount).toFixed(2)) : 0,
    gradePointScale: '4.00',
    totalCourseMarks: 100,
  };

  // ===========================================================================
  // DEEP CLASS METRICS: per-category class averages & grading progress so staff
  // can see how the whole class is performing on every sessional activity and
  // exam (Quizzes, Assignments, Mids, Finals, etc.) at a glance.
  // ===========================================================================
  const CATEGORY_LABELS = {
    quizzes: 'Quizzes',
    assignments: 'Assignments',
    presentations: 'Presentations',
    projects: 'Projects',
    homework: 'Homework',
    classActivities: 'Class Activities',
    classParticipation: 'Class Participation',
    vivas: 'Vivas',
    specialMarks: 'Special Marks',
    mids: 'Mids',
    finals: 'Finals',
    finalProject: 'Final Project',
  };

  const SESSIONAL_CATEGORY_KEYS = [
    'quizzes', 'assignments', 'presentations', 'projects',
    'homework', 'classActivities', 'classParticipation', 'vivas', 'specialMarks',
  ];
  const EXAM_CATEGORY_KEYS = ['mids', 'finals', 'finalProject'];

  const buildCategoryMetric = (catKey, labelOverride) => {
    const isExam = EXAM_CATEGORY_KEYS.includes(catKey);
    const classroomItems = isExam
      ? (classroom[catKey] && classroom[catKey].totalMarks > 0 ? [classroom[catKey]] : [])
      : (Array.isArray(classroom[catKey]) ? classroom[catKey] : []);

    let sumObtained = 0;
    let sumTotal = 0;
    let gradedStudents = 0;
    let sumCategoryPct = 0;
    const gradedStudentIds = new Set();

    activeStudents.forEach(st => {
      const doc = markMap.get(st._id.toString());
      if (!doc) return;

      let catObtained = 0;
      let catTotal = 0;
      let catGraded = false;
      let catPctSum = 0;
      let catEvalCount = 0;

      if (isExam) {
        const exam = doc[catKey];
        if (exam && exam.totalMarks > 0 && !exam.isBypassed) {
          catObtained = exam.isAbsent ? 0 : effectiveMarks(exam);
          catTotal = Number(exam.totalMarks) || 0;
          catGraded = true;
          catEvalCount = 1;
          catPctSum = (catObtained / catTotal) * 100;
        }
      } else if (Array.isArray(doc[catKey])) {
        doc[catKey].forEach(item => {
          if (!item || !item.title) return;
          // Bypassed entries are excluded from both sides here, matching
          // getArrayTotals in markSchema. Counting their possible marks without
          // their earned marks made the class average for a category look lower
          // the more students a teacher bypassed.
          if (item.isBypassed) return;
          const itemTotal = Number(item.totalMarks) || 0;
          const itemObtained = item.isAbsent ? 0 : effectiveMarks(item);
          catTotal += itemTotal;
          catPctSum += itemTotal > 0 ? (itemObtained / itemTotal) * 100 : 0;
          catEvalCount += 1;
          if (!item.isAbsent && item.obtainedMarks !== undefined && item.obtainedMarks !== null && !isNaN(item.obtainedMarks)) {
            // effectiveMarks so a viva-gated category's class average reflects
            // the multiplied scores the grades were actually built from.
            catObtained += itemObtained;
            catGraded = true;
          } else if (item.isAbsent) {
            catGraded = true;
          }
        });
      }

      if (catGraded) {
        gradedStudents++;
        gradedStudentIds.add(st._id.toString());
        sumObtained += catObtained;
        sumTotal += catTotal;
        // Equal weight per evaluation, matching the grade maths.
        sumCategoryPct += catEvalCount > 0 ? catPctSum / catEvalCount : 0;
      }
    });

    return {
      category: catKey,
      label: labelOverride || CATEGORY_LABELS[catKey] || (catKey.charAt(0).toUpperCase() + catKey.slice(1)),
      averagePercentage: gradedStudents > 0 ? Number((sumCategoryPct / gradedStudents).toFixed(2)) : 0,
      totalObtained: Number(sumObtained.toFixed(2)),
      totalPossible: Number(sumTotal.toFixed(2)),
      gradedCount: gradedStudents,
      totalCount: activeStudents.length,
      progressPercentage: activeStudents.length > 0 ? Number(((gradedStudents / activeStudents.length) * 100).toFixed(2)) : 0,
      totalItems: classroomItems.length,
    };
  };

  const categoryMetrics = [];

  SESSIONAL_CATEGORY_KEYS.forEach(catKey => {
    const totalItems = Array.isArray(classroom[catKey]) ? classroom[catKey].length : 0;
    const hasScores = markDocs.some(doc => Array.isArray(doc[catKey]) && doc[catKey].length > 0);
    if (totalItems > 0 || hasScores) {
      categoryMetrics.push(buildCategoryMetric(catKey));
    }
  });

  EXAM_CATEGORY_KEYS.forEach(catKey => {
    const examDefined = classroom[catKey] && classroom[catKey].totalMarks > 0;
    const hasScores = markDocs.some(doc => doc[catKey] && doc[catKey].totalMarks > 0);
    if (examDefined || hasScores) {
      categoryMetrics.push(buildCategoryMetric(catKey));
    }
  });

  // Custom / teacher-defined activity categories
  const customCategoryKeys = [];
  markDocs.forEach(doc => {
    (doc.customActivities || []).forEach(ca => {
      if (ca && ca.categoryName) {
        const key = ca.categoryName.trim().toLowerCase();
        if (!customCategoryKeys.includes(key)) customCategoryKeys.push(key);
      }
    });
  });
  (classroom.customActivities || []).forEach(ca => {
    if (ca && ca.categoryName) {
      const key = ca.categoryName.trim().toLowerCase();
      if (!customCategoryKeys.includes(key)) customCategoryKeys.push(key);
    }
  });

  customCategoryKeys.forEach(key => {
    let sumObtained = 0;
    let sumTotal = 0;
    let gradedStudents = 0;
    let sumCategoryPct = 0;

    activeStudents.forEach(st => {
      const doc = markMap.get(st._id.toString());
      if (!doc) return;

      let catObtained = 0;
      let catTotal = 0;
      let catGraded = false;
      let catPctSum = 0;
      let catEvalCount = 0;

      (doc.customActivities || []).forEach(ca => {
        if (!ca || !ca.categoryName || ca.categoryName.trim().toLowerCase() !== key) return;
        (ca.items || []).forEach(item => {
          if (!item || !item.title) return;
          if (item.isBypassed) return;
          const itemTotal = Number(item.totalMarks) || 0;
          const itemObtained = item.isAbsent ? 0 : effectiveMarks(item);
          catTotal += itemTotal;
          catPctSum += itemTotal > 0 ? (itemObtained / itemTotal) * 100 : 0;
          catEvalCount += 1;
          if (!item.isAbsent && item.obtainedMarks !== undefined && item.obtainedMarks !== null && !isNaN(item.obtainedMarks)) {
            catObtained += itemObtained;
            catGraded = true;
          } else if (item.isAbsent) {
            catGraded = true;
          }
        });
      });

      if (catGraded) {
        gradedStudents++;
        sumObtained += catObtained;
        sumTotal += catTotal;
        // Equal weight per evaluation, matching the grade maths.
        sumCategoryPct += catEvalCount > 0 ? catPctSum / catEvalCount : 0;
      }
    });

    const definedCat = (classroom.customActivities || []).find(ca => ca && ca.categoryName && ca.categoryName.trim().toLowerCase() === key);

    categoryMetrics.push({
      category: key,
      label: definedCat ? definedCat.categoryName : (key.charAt(0).toUpperCase() + key.slice(1)),
      averagePercentage: gradedStudents > 0 ? Number((sumCategoryPct / gradedStudents).toFixed(2)) : 0,
      totalObtained: Number(sumObtained.toFixed(2)),
      totalPossible: Number(sumTotal.toFixed(2)),
      gradedCount: gradedStudents,
      totalCount: activeStudents.length,
      progressPercentage: activeStudents.length > 0 ? Number(((gradedStudents / activeStudents.length) * 100).toFixed(2)) : 0,
      totalItems: definedCat && Array.isArray(definedCat.items) ? definedCat.items.length : 0,
    });
  });

  res.status(200).json({
    status: 'success',
    data: { classAverages, rankings, performanceTiers: tiers, categoryMetrics }
  });
});

exports.getClassroomAnalytics = exports.getClassAnalytics;

// =============================================================================
// GET SINGLE EVALUATION SHEET FOR POPUP EDITOR
// =============================================================================
exports.getSingleEvaluationSheet = catchAsync(async (req, res, next) => {
  const { classroomId, category, title } = req.params;

  const classroom = await Classroom.findById(classroomId).populate('students', 'name rollNo');
  if (!classroom) {
    return next(new AppError('Classroom not found.', 404));
  }

  const cleanCategory = category.trim().toLowerCase();
  const targetCategory = CATEGORY_MAP[cleanCategory] || getNormalizedTargetKey(cleanCategory);
  const isStandard = STANDARD_CATEGORIES.includes(targetCategory);

  const studentMarksDocs = await Mark.find({ classroom: classroomId });
  const markMap = {};
  studentMarksDocs.forEach(doc => {
    markMap[doc.student.toString()] = doc;
  });

  const decodedTitle = decodeURIComponent(title).trim().toLowerCase();

  // The room-side definition decides whether the viva column applies at all, so
  // the popup shows it even for students who have no saved row yet.
  const roomItem = ['mids', 'finals', 'finalProject'].includes(targetCategory)
    ? classroom[targetCategory]
    : (isStandard
        ? (Array.isArray(classroom[targetCategory])
            ? classroom[targetCategory].find(i => i.title?.toLowerCase() === decodedTitle)
            : null)
        : ((classroom.customActivities || [])
            .find(c => c.categoryName?.trim().toLowerCase() === targetCategory.toLowerCase() ||
                       c.categoryName?.trim().toLowerCase() === cleanCategory.toLowerCase())?.items || [])
            .find(i => i.title?.toLowerCase() === decodedTitle));
  const hasViva = Boolean(roomItem && roomItem.hasViva);

  const studentSheet = (classroom.students || []).map(st => {
    const studentId = st._id.toString();
    const markDoc = markMap[studentId];
    let obtainedMarks = undefined;
    let isAbsent = false;
    let isBypassed = false;
    let file = null;
    let vivaMarks = null;

    if (markDoc) {
      let entry = null;
      if (['mids', 'finals', 'finalProject'].includes(targetCategory)) {
        entry = markDoc[targetCategory];
      } else if (isStandard) {
        if (Array.isArray(markDoc[targetCategory])) {
          entry = markDoc[targetCategory].find(e => e.title?.toLowerCase() === decodedTitle);
        }
      } else if (Array.isArray(markDoc.customActivities)) {
        const customCat = markDoc.customActivities.find(
          c => c.categoryName?.trim().toLowerCase() === targetCategory.toLowerCase() ||
               c.categoryName?.trim().toLowerCase() === cleanCategory.toLowerCase()
        );
        if (customCat && Array.isArray(customCat.items)) {
          entry = customCat.items.find(e => e.title?.toLowerCase() === decodedTitle);
        }
      }
      if (entry) {
        obtainedMarks = entry.obtainedMarks;
        isAbsent = Boolean(entry.isAbsent);
        isBypassed = Boolean(entry.isBypassed);
        file = entry.file || null;
        vivaMarks = normalizeVivaScore(entry.vivaMarks);
      }
    }

    return {
      studentId: st._id,
      name: st.name,
      rollNo: st.rollNo || '',
      obtainedMarks,
      isAbsent,
      isBypassed,
      hasViva,
      vivaMarks,
      // Derived server-side so the popup and the stored grade can never show
      // different totals for the same student.
      vivaAdjustedMarks: hasViva && obtainedMarks !== undefined
        ? applyVivaMultiplier(obtainedMarks, vivaMarks)
        : (Number(obtainedMarks) || 0),
      file
    };
  });

  res.status(200).json({
    status: 'success',
    data: { students: studentSheet }
  });
});

// =============================================================================
// SAVE SINGLE EVALUATION SHEET FROM POPUP EDITOR
// =============================================================================
exports.saveSingleEvaluationSheet = catchAsync(async (req, res, next) => {
  const { classroomId } = req.params;
  const { category, title, totalMarks, marks, hasViva } = req.body; 

  const classroom = await Classroom.findById(classroomId);
  if (!classroom) {
    return next(new AppError('Classroom not found.', 404));
  }

  const cleanCategory = (category || '').trim().toLowerCase();
  const targetCategory = CATEGORY_MAP[cleanCategory] || getNormalizedTargetKey(cleanCategory);
  const isStandard = STANDARD_CATEGORIES.includes(targetCategory);

  const parsedTotal = Number(totalMarks) || 10;
  let cleanTitle = (title || '').trim();

  // An omitted `hasViva` means OFF: the popup always sends the toggle's live
  // value, so an absent flag is an older client and must not silently switch a
  // graded evaluation into a viva-gated one.
  const vivaEnabled = hasViva === true || hasViva === 'true';

  if (!['mids', 'finals', 'finalProject'].includes(targetCategory)) {
    if (isStandard) {
      if (!Array.isArray(classroom[targetCategory])) classroom[targetCategory] = [];
      const existingIndex = classroom[targetCategory].findIndex(i => i.title?.toLowerCase() === cleanTitle.toLowerCase());
      if (existingIndex > -1) {
        classroom[targetCategory][existingIndex].totalMarks = parsedTotal;
        classroom[targetCategory][existingIndex].hasViva = vivaEnabled;
      } else {
        classroom[targetCategory].push({ title: cleanTitle, totalMarks: parsedTotal, hasViva: vivaEnabled });
      }
    } else {
      if (!Array.isArray(classroom.customActivities)) classroom.customActivities = [];
      let customCat = classroom.customActivities.find(
        c => c.categoryName?.trim().toLowerCase() === targetCategory.toLowerCase() ||
             c.categoryName?.trim().toLowerCase() === cleanCategory.toLowerCase()
      );
      if (!customCat) {
        classroom.customActivities.push({
          categoryName: cleanCategory,
          // Referenced grading is driven by the batch-submit marksheet; this
          // legacy single-sheet path stores plain activities only.
          items: [{ title: cleanTitle, totalMarks: parsedTotal, hasViva: vivaEnabled }]
        });
      } else {
        if (!Array.isArray(customCat.items)) customCat.items = [];
        const existingIndex = customCat.items.findIndex(i => i.title?.toLowerCase() === cleanTitle.toLowerCase());
        if (existingIndex > -1) {
          customCat.items[existingIndex].totalMarks = parsedTotal;
          customCat.items[existingIndex].hasViva = vivaEnabled;
        } else {
          customCat.items.push({ title: cleanTitle, totalMarks: parsedTotal, hasViva: vivaEnabled });
        }
      }
    }
    await classroom.save();
  } else {
    classroom[targetCategory] = { title: cleanTitle || 'Exam', totalMarks: parsedTotal, hasViva: vivaEnabled };
    await classroom.save();
  }

  const updatedStudentIds = [];

  if (Array.isArray(marks)) {
    for (const m of marks) {
      const studentId = m.studentId || m._id;
      if (!studentId) continue;

      const rawVal = m.obtainedMarks !== undefined ? String(m.obtainedMarks).trim() : '';
      const parsed = parseMarkInput(rawVal);
      const isAbsent = Boolean(m.isAbsent) || parsed.absent;
      const isBypass = !isAbsent && (parsed.bypass || Boolean(m.isBypassed));

      // "-99" / blank means ungraded. Skip it rather than letting Number() turn
      // it into a real number; invalid text is skipped the same way.
      if (!isAbsent && parsed.ungraded) continue;
      if (!isAbsent && !parsed.valid) continue;

      let markDoc = await Mark.findOne({ classroom: classroomId, student: studentId });
      if (!markDoc) {
        markDoc = new Mark({
          classroom: classroomId,
          student: studentId,
          quizzes: [],
          assignments: [],
          presentations: [],
          projects: [],
          homework: [],
          classActivities: [],
          classParticipation: [],
          vivas: [],
          specialMarks: [],
          customActivities: []
        });
      }

      // Locate the existing row before writing: a standalone "B" keeps the mark
      // (and viva) already stored for this student instead of zeroing it.
      let existingRow = null;
      if (['mids', 'finals', 'finalProject'].includes(targetCategory)) {
        existingRow = markDoc[targetCategory] || null;
      } else if (isStandard) {
        existingRow = (Array.isArray(markDoc[targetCategory]) ? markDoc[targetCategory] : [])
          .find(e => e.title && e.title.toLowerCase() === cleanTitle.toLowerCase()) || null;
      } else {
        const existingCat = (Array.isArray(markDoc.customActivities) ? markDoc.customActivities : [])
          .find(c => c.categoryName?.trim().toLowerCase() === targetCategory.toLowerCase() ||
                     c.categoryName?.trim().toLowerCase() === cleanCategory.toLowerCase());
        existingRow = existingCat && Array.isArray(existingCat.items)
          ? existingCat.items.find(i => i.title?.toLowerCase() === cleanTitle.toLowerCase()) || null
          : null;
      }

      // Bypass is capped per student per category, and the cap is enforced
      // here so it holds regardless of what the client sends.
      if (isBypass) {
        const verdict = canBypass(classroom, markDoc, targetCategory, cleanTitle);
        if (!verdict.allowed) {
          return res.status(400).json({
            status: 'fail',
            message: verdict.message,
            data: { limit: verdict.limit, used: verdict.used, category: targetCategory }
          });
        }
      }

      const existingOwn = existingRow ? Math.max(0, Number(existingRow.obtainedMarks) || 0) : 0;
      const obtained = isAbsent
        ? 0
        : (parsed.hasValue ? Math.max(0, parsed.value) : (isBypass ? existingOwn : 0));
      const fileData = parseCloudinaryFile(m);

      let rowViva = null;
      if (vivaEnabled && !isAbsent) {
        const incomingViva = normalizeVivaScore(m.vivaMarks);
        if (isBypass) {
          // Bypassing preserves the stored viva so the row's effective mark is
          // unchanged if the bypass is later reversed.
          rowViva = incomingViva !== null ? incomingViva : normalizeVivaScore(existingRow?.vivaMarks);
        } else {
          rowViva = incomingViva;
          if (rowViva === null) {
            return res.status(400).json({
              status: 'fail',
              message: `Viva is ON for this evaluation, so every graded student needs a viva out of ${VIVA_MAX}.`,
              data: { studentId }
            });
          }
        }
      }

      // Only notify students whose grade actually changed (avoids duplicate emails
      // when the same sheet is re-saved or ungraded entries are added).
      let marksChanged = !existingRow;
      const vivaDiffers = (existing) =>
        (existing.hasViva === true) !== vivaEnabled ||
        normalizeVivaScore(existing.vivaMarks) !== rowViva;
      if (existingRow) {
        marksChanged = (Number(existingRow.obtainedMarks) || 0) !== obtained ||
          (existingRow.isAbsent === true) !== isAbsent ||
          (existingRow.isBypassed === true) !== isBypass ||
          (Number(existingRow.totalMarks) || 0) !== parsedTotal ||
          vivaDiffers(existingRow);
      }

      const oldFileIds = [];
      if (fileData) {
        if (['mids', 'finals', 'finalProject'].includes(targetCategory)) {
          oldFileIds.push(...publicIdsFromAttachment(markDoc?.[targetCategory]?.file));
        } else if (isStandard) {
          const oldEntry = (markDoc?.[targetCategory] || []).find(e => e.title?.toLowerCase() === cleanTitle.toLowerCase());
          oldFileIds.push(...publicIdsFromAttachment(oldEntry?.file));
        } else {
          const oldCat = (markDoc?.customActivities || []).find(c =>
            c.categoryName?.trim().toLowerCase() === targetCategory.toLowerCase() ||
            c.categoryName?.trim().toLowerCase() === cleanCategory.toLowerCase()
          );
          const oldItem = (oldCat?.items || []).find(i => i.title?.toLowerCase() === cleanTitle.toLowerCase());
          oldFileIds.push(...publicIdsFromAttachment(oldItem?.file));
        }
      }

      if (['mids', 'finals', 'finalProject'].includes(targetCategory)) {
        markDoc[targetCategory] = {
          title: cleanTitle || 'Exam',
          totalMarks: parsedTotal,
          obtainedMarks: obtained,
          isAbsent,
          isBypassed: isBypass,
          hasViva: vivaEnabled,
          vivaMarks: rowViva,
          file: fileData || markDoc[targetCategory]?.file || { url: '', public_id: '', fileType: '', fileName: '' }
        };
      } else if (isStandard) {
        if (!Array.isArray(markDoc[targetCategory])) markDoc[targetCategory] = [];
        const entryIndex = markDoc[targetCategory].findIndex(e => e.title?.toLowerCase() === cleanTitle.toLowerCase());
        const scoreObj = {
          title: cleanTitle,
          totalMarks: parsedTotal,
          obtainedMarks: obtained,
          isAbsent,
          isBypassed: isBypass,
          hasViva: vivaEnabled,
          vivaMarks: rowViva,
          file: fileData || (entryIndex > -1 ? markDoc[targetCategory][entryIndex].file : { url: '', public_id: '', fileType: '', fileName: '' })
        };

        if (entryIndex > -1) {
          markDoc[targetCategory][entryIndex] = scoreObj;
        } else {
          markDoc[targetCategory].push(scoreObj);
        }
      } else {
        if (!Array.isArray(markDoc.customActivities)) markDoc.customActivities = [];
        let customCat = markDoc.customActivities.find(
          c => c.categoryName?.trim().toLowerCase() === targetCategory.toLowerCase() ||
               c.categoryName?.trim().toLowerCase() === cleanCategory.toLowerCase()
        );
        if (!customCat) {
          markDoc.customActivities.push({
            categoryName: cleanCategory,
            items: [{ title: cleanTitle, totalMarks: parsedTotal, obtainedMarks: obtained, isAbsent, isBypassed: isBypass, hasViva: vivaEnabled, vivaMarks: rowViva, file: fileData || { url: '' } }]
          });
        } else {
          if (!Array.isArray(customCat.items)) customCat.items = [];
          const entryIndex = customCat.items.findIndex(e => e.title?.toLowerCase() === cleanTitle.toLowerCase());
          const scoreObj = {
            title: cleanTitle,
            totalMarks: parsedTotal,
            obtainedMarks: obtained,
            isAbsent,
            isBypassed: isBypass,
            hasViva: vivaEnabled,
            vivaMarks: rowViva,
            file: fileData || (entryIndex > -1 ? customCat.items[entryIndex].file : { url: '' })
          };

          if (entryIndex > -1) {
            customCat.items[entryIndex] = scoreObj;
          } else {
            customCat.items.push(scoreObj);
          }
        }
      }

      await markDoc.save();
      if (oldFileIds.length) await safeDestroyPublicIds(oldFileIds, publicIdsFromMarkDoc(markDoc));
      if (marksChanged) updatedStudentIds.push(studentId);
    }
  }

  if (updatedStudentIds.length > 0) {
    const newlyGradedStudents = await User.find({ _id: { $in: updatedStudentIds } }).select('name email personalNotificationEmail').lean();
    
    await Promise.all(
      newlyGradedStudents.map(async (student) => {
        const studentEmail = student.personalNotificationEmail || student.email;
        if (studentEmail && !studentEmail.includes('@temp.pucit.edu.pk')) {
          try {
            const displayRole = actorRoleLabel(req.user);
            await sendStyledEmail({
              to: studentEmail,
              subject: `Marks Uploaded: ${cleanTitle} (${targetCategory.toUpperCase()})`,
              title: `${cleanTitle} (${targetCategory.toUpperCase()})`,
              bodyText: `Your grade for <strong>${cleanTitle}</strong> in <strong>${classroom?.className || 'Course'}</strong> has been recorded/updated.`,
              details: [
                { label: 'Evaluation', value: cleanTitle },
                { label: 'Graded By', value: `${req.user.name} (${displayRole})` }
              ]
            });
          } catch (err) {
            console.warn('Failed to send evaluation popup email:', err.message);
          }
        }
      })
    );
  }

  res.status(200).json({
    status: 'success',
    message: `Marksheet updated and saved successfully! Notified ${updatedStudentIds.length} student(s).`
  });
});

// =============================================================================
// BATCH SUBMIT MARKS
// =============================================================================
exports.batchSubmitMarks = catchAsync(async (req, res, next) => {
  const { classroomId, category, title, totalMarks, marksData, hasViva } = req.body;

  const cleanCategory = category ? category.trim().toLowerCase() : '';
  const resolvedCategory = CATEGORY_MAP[cleanCategory] || getNormalizedTargetKey(cleanCategory);
  const isStandard = STANDARD_CATEGORIES.includes(resolvedCategory);

  if (!classroomId || totalMarks === undefined || !Array.isArray(marksData) || marksData.length === 0) {
    return next(new AppError('Classroom ID, Total Marks (>0), and Marks Data array are required!', 400));
  }

  const parsedTotal = Number(totalMarks);
  if (isNaN(parsedTotal) || parsedTotal <= 0) {
    return next(new AppError('Total marks must be a valid number greater than 0!', 400));
  }

  // An omitted `hasViva` means OFF. The sheet always sends the toggle's live
  // value, so an absent flag can only be an older client - and the pre-viva
  // behaviour is exactly what every already-graded activity must keep.
  const vivaEnabled = hasViva === true || hasViva === 'true';

  // Referenced grading (optional)
  const refGradingInput = req.body.refGrading && typeof req.body.refGrading === 'object' ? req.body.refGrading : null;
  const refGradingEnabled = Boolean(refGradingInput && refGradingInput.enabled);
  const normalizeRefs = (refs) => (Array.isArray(refs) ? refs : []).map((r) => {
    const catRaw = String(r.category || r.categoryKey || '').trim();
    const catKey = getNormalizedTargetKey(catRaw.toLowerCase()) || catRaw.toLowerCase().replace(/[^a-z0-9]/g, '');
    return { categoryKey: catKey, categoryLabel: String(r.categoryLabel || catRaw || catKey).trim(), itemTitle: String(r.title || r.itemTitle || '').trim(), weightage: Math.max(0, Math.min(100, Number(r.weightage) || 0)), isFuture: Boolean(r.isFuture) };
  }).filter((r) => r.itemTitle && r.categoryKey);
  const gradingRefs = refGradingEnabled ? normalizeRefs(refGradingInput.refs) : [];
  const refSum = gradingRefs.reduce((s,r)=>s + (Number(r.weightage)||0), 0);
  if (refGradingEnabled) {
    if (gradingRefs.length === 0) return next(new AppError('Add at least one reference, or turn off referencing grading.', 400));
    if (refSum > 100) return next(new AppError('Reference weightage cannot exceed 100%.', 400));
  }
  const ownWeightage = refGradingEnabled ? Math.max(0, 100 - refSum) : 100;

  const pickOwnSource = (entry) => (
    refGradingEnabled && entry.ownObtainedMarks !== undefined && entry.ownObtainedMarks !== null && String(entry.ownObtainedMarks).trim() !== ''
      ? entry.ownObtainedMarks
      : entry.obtainedMarks
  );

  const validEntries = marksData
    .map(item => ({
      studentId: item.studentId || item.student || item._id,
      obtainedMarks: item.obtainedMarks !== undefined ? item.obtainedMarks : (item.marks !== undefined ? item.marks : item.score),
      ownObtainedMarks: item.ownObtainedMarks,
      bypassedRefMode: item.bypassedRefMode,
      isAbsent: Boolean(item.isAbsent),
      isBypassed: Boolean(item.isBypassed),
      vivaMarks: item.vivaMarks,
      file: parseCloudinaryFile(item)
    }))
    .filter(item => {
      if (!item.studentId) return false;
      const parsed = parseMarkInput(pickOwnSource(item));
      if (item.isAbsent || parsed.absent) return true;
      if (item.isBypassed) return true;
      // -99 / blank is the UI sentinel for "ungraded" - never persist it as a
      // real mark.
      if (parsed.ungraded) return false;
      if (!parsed.valid) return false;
      return parsed.hasValue || parsed.bypass;
    });

  if (validEntries.length === 0) {
    return next(new AppError('No valid student marks were provided for submission.', 400));
  }

  // A viva-gated activity needs a viva on every graded row. Rejecting the batch
  // beats defaulting: a missing viva silently treated as 0 would wipe a student's
  // marks, and silently treated as 10 would hand out marks nobody awarded. The
  // sheet highlights the offending boxes and the teacher fills them in.
  // Absent/bypassed rows are exempt - there is nothing to multiply.
  if (vivaEnabled) {
    const missingViva = validEntries.filter((e) => {
      // Absent students have nothing to defend, so they are exempt. The sheet
      // sends absent rows as obtainedMarks 0 + isAbsent true, so the flag is
      // authoritative here - checking the raw value alone would wrongly demand
      // a viva from every absent student.
      if (e.isAbsent) return false;
      const parsed = parseMarkInput(pickOwnSource(e));
      if (parsed.absent || e.isBypassed || parsed.bypass) return false;
      return normalizeVivaScore(e.vivaMarks) === null;
    });
    if (missingViva.length > 0) {
      return res.status(400).json({
        status: 'fail',
        message: `Viva is ON for this evaluation, so every graded student needs a viva out of ${VIVA_MAX}. ${missingViva.length} row(s) are missing one.`,
        data: { missingCount: missingViva.length, studentIds: missingViva.map((e) => e.studentId) }
      });
    }
  }

  let cleanTitle = (title || '').trim();
  const isMongoId = /^[0-9a-fA-F]{24}$/.test(cleanTitle);
  if (!cleanTitle || isMongoId) {
    cleanTitle = `${resolvedCategory.slice(0, -1).toUpperCase()} Entry`;
  }

  // The title the client loaded the sheet under. When the teacher renames an
  // activity this lets us move the existing definition and rows to the new title
  // instead of leaving them behind as orphans that look like ungraded students.
  const rawOriginalTitle = typeof req.body.originalTitle === 'string' ? req.body.originalTitle.trim() : '';
  const originalTitle = rawOriginalTitle && !/^[0-9a-fA-F]{24}$/.test(rawOriginalTitle) ? rawOriginalTitle : '';

  const classroom = await Classroom.findById(classroomId);
  if (!classroom) return next(new AppError('Classroom not found!', 404));

  // The room-side definition carries hasViva so the marksheet can show the viva
  // input from the moment the evaluation is opened, before any marks exist.
  if (['mids', 'finals', 'finalProject'].includes(resolvedCategory)) {
    classroom[resolvedCategory] = { title: cleanTitle, totalMarks: parsedTotal, hasViva: vivaEnabled, refGradingEnabled, ownWeightage, gradingRefs };
    await classroom.save();
  } else {
    if (isStandard) {
      if (!Array.isArray(classroom[resolvedCategory])) classroom[resolvedCategory] = [];
      let existingClassItem = classroom[resolvedCategory].find(
        (item) => item.title && item.title.toLowerCase() === cleanTitle.toLowerCase()
      );
      // Rename support: if the definition is still under its old title, adopt it
      // and rename it in place rather than appending a duplicate.
      if (!existingClassItem && originalTitle && originalTitle.toLowerCase() !== cleanTitle.toLowerCase()) {
        existingClassItem = classroom[resolvedCategory].find(
          (item) => item.title && item.title.toLowerCase() === originalTitle.toLowerCase()
        );
        if (existingClassItem) existingClassItem.title = cleanTitle;
      }
      if (existingClassItem) {
        existingClassItem.totalMarks = parsedTotal;
        existingClassItem.hasViva = vivaEnabled;
        existingClassItem.refGradingEnabled = refGradingEnabled;
        existingClassItem.ownWeightage = ownWeightage;
        existingClassItem.gradingRefs = gradingRefs;
      } else {
        classroom[resolvedCategory].push({ title: cleanTitle, totalMarks: parsedTotal, hasViva: vivaEnabled, refGradingEnabled, ownWeightage, gradingRefs });
      }
    } else {
      if (!Array.isArray(classroom.customActivities)) classroom.customActivities = [];
      let customCat = classroom.customActivities.find(
        c => c.categoryName?.trim().toLowerCase() === resolvedCategory.toLowerCase() ||
             c.categoryName?.trim().toLowerCase() === cleanCategory.toLowerCase()
      );
      if (!customCat) {
        classroom.customActivities.push({
          categoryName: cleanCategory,
          items: [{ title: cleanTitle, totalMarks: parsedTotal, hasViva: vivaEnabled, refGradingEnabled, ownWeightage, gradingRefs }]
        });
      } else {
        if (!Array.isArray(customCat.items)) customCat.items = [];
        let existingCustomItem = customCat.items.find(i => i.title?.toLowerCase() === cleanTitle.toLowerCase());
        if (!existingCustomItem && originalTitle && originalTitle.toLowerCase() !== cleanTitle.toLowerCase()) {
          existingCustomItem = customCat.items.find(i => i.title?.toLowerCase() === originalTitle.toLowerCase());
          if (existingCustomItem) existingCustomItem.title = cleanTitle;
        }
        if (existingCustomItem) {
          existingCustomItem.totalMarks = parsedTotal;
          existingCustomItem.hasViva = vivaEnabled;
        } else {
          customCat.items.push({ title: cleanTitle, totalMarks: parsedTotal, hasViva: vivaEnabled, refGradingEnabled, ownWeightage, gradingRefs });
        }
      }
    }
    await classroom.save();
  }

  // Auto attendance belongs to the first marks upload of a newly added
  // activity. Editing marks for an activity that already has graded rows
  // (including every save from CompleteMarksSheet) must not rewrite attendance.
  const isNewActivity = !(await hasExistingGradedActivity({
    roomType: 'CLASSROOM',
    roomId: classroomId,
    categoryKey: resolvedCategory,
    categoryAliases: isStandard ? [] : [cleanCategory],
    titles: [cleanTitle, originalTitle].filter(Boolean),
  }));

  const studentIds = validEntries.map((m) => m.studentId);
  const students = await User.find({ _id: { $in: studentIds } }).lean();
  const studentMap = new Map(students.map(s => [s._id.toString(), s]));

  const existingDocs = await Mark.find({
    classroom: classroomId,
    student: { $in: studentIds },
  });

  const docMap = new Map(existingDocs.map((doc) => [doc.student.toString(), doc]));
  // Preload ref docs for referenced grading (single query)
  let refDocsByStudent = new Map();
  if (refGradingEnabled && gradingRefs.length > 0) {
    const refDocs = await Mark.find({ classroom: classroomId }).lean();
    refDocs.forEach((d) => refDocsByStudent.set(String(d.student), d));
  }

  const docsToSave = [];
  const emailDispatchList = [];
  // Mirrored grades for the linked classroom/labroom, when the teacher confirmed
  // "add marks in the linked room" while creating this activity.
  const syncLinkedRequested = req.body.syncLinked === true || req.body.syncLinked === 'true';
  const linkedMarks = [];

  for (const item of validEntries) {
    const { studentId, obtainedMarks, isAbsent, file } = item;
    const studentIdStr = studentId.toString();
    const ownSource = pickOwnSource(item);
    const rawVal = String(ownSource ?? '').trim();
    const parsedInput = parseMarkInput(rawVal);
    const absentFlag = isAbsent || parsedInput.absent;
    const bypassFlag = !absentFlag && (parsedInput.bypass || Boolean(item.isBypassed));
    if (!absentFlag && !bypassFlag && !parsedInput.valid) {
      continue;
    }

    let markDoc = docMap.get(studentIdStr);

    // Viva scores are sticky. Switching the multiplier off (or an absent/bypass
    // row sending a blank) must never erase a score that was already recorded:
    // a blank incoming value falls back to what this row already stores, so
    // flipping the gate back on restores every previous viva instead of blank
    // boxes. The score is stored either way - it only APPLIES while hasViva is on.
    let storedViva = null;
    let storedItem = null;
    if (markDoc) {
      if (['mids', 'finals', 'finalProject'].includes(resolvedCategory)) {
        storedItem = markDoc[resolvedCategory];
      } else if (isStandard) {
        const storedList = Array.isArray(markDoc[resolvedCategory]) ? markDoc[resolvedCategory] : [];
        storedItem = storedList.find(e => e.title && e.title.toLowerCase() === cleanTitle.toLowerCase()) ||
          (originalTitle && originalTitle.toLowerCase() !== cleanTitle.toLowerCase()
            ? storedList.find(e => e.title && e.title.toLowerCase() === originalTitle.toLowerCase())
            : null);
      } else {
        const storedCat = (Array.isArray(markDoc.customActivities) ? markDoc.customActivities : [])
          .find(c => c.categoryName?.trim().toLowerCase() === resolvedCategory.toLowerCase() ||
                     c.categoryName?.trim().toLowerCase() === cleanCategory.toLowerCase());
        const storedItems = storedCat && Array.isArray(storedCat.items) ? storedCat.items : [];
        storedItem = storedItems.find(i => i.title?.toLowerCase() === cleanTitle.toLowerCase()) ||
          (originalTitle && originalTitle.toLowerCase() !== cleanTitle.toLowerCase()
            ? storedItems.find(i => i.title?.toLowerCase() === originalTitle.toLowerCase())
            : null);
      }
      if (storedItem) storedViva = normalizeVivaScore(storedItem.vivaMarks);
    }
    const incomingViva = normalizeVivaScore(item.vivaMarks);
    const parsedViva = incomingViva !== null ? incomingViva : storedViva;
    // Per-student choice for bypassed source references; an omitted value from
    // an older client keeps whatever this row already had.
    const bypassedRefMode = normalizeBypassedRefMode(item.bypassedRefMode, storedItem?.bypassedRefMode);

    // A standalone "B" preserves the score already stored for this student; a
    // "4.5 B" carries its own numeric value. Marks are never zeroed on bypass.
    const existingOwn = storedItem
      ? (refGradingEnabled && storedItem.ownObtainedMarks !== undefined && storedItem.ownObtainedMarks !== null
          ? Math.max(0, Number(storedItem.ownObtainedMarks) || 0)
          : Math.max(0, Number(storedItem.obtainedMarks) || 0))
      : 0;
    const ownParsedObtainedVal = absentFlag
      ? 0
      : (parsedInput.hasValue
          ? Math.max(0, parsedInput.value)
          : (bypassFlag ? existingOwn : 0));

    // Cap bypasses per student per category. Checked before any write so a
    // rejected request leaves the sheet untouched, and enforced here rather
    // than in the UI so a TA cannot bypass the cap by calling the API.
    if (bypassFlag) {
      const verdict = canBypass(classroom, markDoc, resolvedCategory, cleanTitle);
      if (!verdict.allowed) {
        return res.status(400).json({
          status: 'fail',
          message: verdict.message,
          data: {
            limit: verdict.limit,
            used: verdict.used,
            category: resolvedCategory,
            studentId,
            studentName: studentMap.get(studentIdStr)?.name || 'Unknown'
          }
        });
      }
    }

    // Referenced grading compute (classroom batch). A bypassed row still gets
    // its normal computed marks so they stay visible; weighting excludes it.
    let refFinalObtained = null;
    let refBreakdownComputed = [];
    if (refGradingEnabled) {
      const refMarkDoc = refDocsByStudent.get(studentIdStr);
      const computed = computeReferencedMarks({ ownMarks: ownParsedObtainedVal, ownTotal: parsedTotal, isAbsent: absentFlag, isBypassed: bypassFlag, refs: gradingRefs, refMarkDoc, vivaMarks: parsedViva, hasViva: vivaEnabled, ownWeightage, bypassedRefMode });
      refFinalObtained = Math.min(computed.finalObtained, parsedTotal);
      refBreakdownComputed = computed.breakdown || [];
    }

    let marksChanged = !markDoc;
    const parsedObtained = (refGradingEnabled && refFinalObtained !== null) ? refFinalObtained : ownParsedObtainedVal;

    // A viva change on its own is a grade change: it can move the student's
    // marks even when the raw score is untouched, so it must count towards
    // marksChanged or the student is never notified of the new mark.
    const vivaDiffers = (existing) =>
      (existing.hasViva === true) !== vivaEnabled ||
      normalizeVivaScore(existing.vivaMarks) !== parsedViva;

    if (markDoc) {
      if (['mids', 'finals', 'finalProject'].includes(resolvedCategory)) {
        const exam = markDoc[resolvedCategory];
        if (!exam) marksChanged = true;
        else marksChanged = (Number(exam.obtainedMarks) || 0) !== parsedObtained ||
                            (exam.isAbsent === true) !== absentFlag ||
                            (exam.isBypassed === true) !== bypassFlag ||
                            (Number(exam.totalMarks) || 0) !== parsedTotal ||
                            vivaDiffers(exam) ||
                            (refGradingEnabled && normalizeBypassedRefMode(exam.bypassedRefMode) !== bypassedRefMode);
      } else if (isStandard) {
        const mcList = Array.isArray(markDoc[resolvedCategory]) ? markDoc[resolvedCategory] : [];
        let existingItem = mcList.find(e => e.title && e.title.toLowerCase() === cleanTitle.toLowerCase());
        if (!existingItem && originalTitle && originalTitle.toLowerCase() !== cleanTitle.toLowerCase()) {
          existingItem = mcList.find(e => e.title && e.title.toLowerCase() === originalTitle.toLowerCase()) || null;
        }
        if (!existingItem) marksChanged = true;
        else marksChanged = (Number(existingItem.obtainedMarks) || 0) !== parsedObtained ||
                            (existingItem.isAbsent === true) !== absentFlag ||
                            (existingItem.isBypassed === true) !== bypassFlag ||
                            (Number(existingItem.totalMarks) || 0) !== parsedTotal ||
                            vivaDiffers(existingItem) ||
                            (refGradingEnabled && normalizeBypassedRefMode(existingItem.bypassedRefMode) !== bypassedRefMode);
      } else {
        const customCat = (Array.isArray(markDoc.customActivities) ? markDoc.customActivities : [])
          .find(c => c.categoryName?.trim().toLowerCase() === resolvedCategory.toLowerCase() ||
                     c.categoryName?.trim().toLowerCase() === cleanCategory.toLowerCase());
        const mcItems = customCat && Array.isArray(customCat.items) ? customCat.items : [];
        let existingItem = mcItems.find(i => i.title?.toLowerCase() === cleanTitle.toLowerCase());
        if (!existingItem && originalTitle && originalTitle.toLowerCase() !== cleanTitle.toLowerCase()) {
          existingItem = mcItems.find(i => i.title?.toLowerCase() === originalTitle.toLowerCase()) || null;
        }
        if (!existingItem) marksChanged = true;
        else marksChanged = (Number(existingItem.obtainedMarks) || 0) !== parsedObtained ||
                            (existingItem.isAbsent === true) !== absentFlag ||
                            (existingItem.isBypassed === true) !== bypassFlag ||
                            (Number(existingItem.totalMarks) || 0) !== parsedTotal ||
                            vivaDiffers(existingItem) ||
                            (refGradingEnabled && normalizeBypassedRefMode(existingItem.bypassedRefMode) !== bypassedRefMode);
      }
    }

    if (!markDoc) {
      markDoc = new Mark({
        classroom: classroomId,
        student: studentId,
        quizzes: [],
        assignments: [],
        presentations: [],
        projects: [],
        homework: [],
        classActivities: [],
        classParticipation: [],
        vivas: [],
        specialMarks: [],
        customActivities: [],
        createdBy: req.user._id,
        createdByName: req.user.name || '',
      });
    }
    // Every write path stamps the sheet, and the per-result fields below record
    // which member of staff touched that specific result.
    markDoc.lastUpdatedBy = req.user._id;
    markDoc.lastUpdatedByName = req.user.name || '';

    // `vivaAdjustedMarks` is left to the schema's pre-save hook rather than set
    // here, so there is exactly one place that turns (score, viva) into marks.
    if (['mids', 'finals', 'finalProject'].includes(resolvedCategory)) {
      const prevExam = markDoc[resolvedCategory];
      markDoc[resolvedCategory] = {
        title: cleanTitle,
        totalMarks: parsedTotal,
        obtainedMarks: parsedObtained,
        ownObtainedMarks: refGradingEnabled ? ownParsedObtainedVal : undefined,
        refGradingEnabled,
        bypassedRefMode: refGradingEnabled ? bypassedRefMode : DEFAULT_BYPASSED_REF_MODE,
        gradingRefs: refGradingEnabled ? gradingRefs : [],
        ownWeightage: refGradingEnabled ? ownWeightage : 100,
        refBreakdown: refGradingEnabled ? refBreakdownComputed : [],
        isAbsent: absentFlag,
        isBypassed: bypassFlag,
        hasViva: vivaEnabled,
        vivaMarks: parsedViva,
        file: file || prevExam?.file || { url: '', public_id: '', fileType: '', fileName: '' },
        createdBy: prevExam?.createdBy || req.user._id,
        createdByName: prevExam?.createdByName || req.user.name || '',
        lastUpdatedBy: req.user._id,
        lastUpdatedByName: req.user.name || '',
      };
    } else if (isStandard) {
      if (!Array.isArray(markDoc[resolvedCategory])) markDoc[resolvedCategory] = [];
      let existingIdx = markDoc[resolvedCategory].findIndex(
        (e) => e.title && e.title.toLowerCase() === cleanTitle.toLowerCase()
      );
      if (existingIdx === -1 && originalTitle && originalTitle.toLowerCase() !== cleanTitle.toLowerCase()) {
        existingIdx = markDoc[resolvedCategory].findIndex(
          (e) => e.title && e.title.toLowerCase() === originalTitle.toLowerCase()
        );
        if (existingIdx > -1) markDoc[resolvedCategory][existingIdx].title = cleanTitle;
      }
      if (existingIdx > -1) {
        const existingItem = markDoc[resolvedCategory][existingIdx];
        existingItem.totalMarks = parsedTotal;
        existingItem.obtainedMarks = parsedObtained;
        existingItem.ownObtainedMarks = refGradingEnabled ? ownParsedObtainedVal : undefined;
        existingItem.refGradingEnabled = refGradingEnabled;
        existingItem.bypassedRefMode = refGradingEnabled ? bypassedRefMode : DEFAULT_BYPASSED_REF_MODE;
        existingItem.gradingRefs = refGradingEnabled ? gradingRefs : [];
        existingItem.ownWeightage = refGradingEnabled ? ownWeightage : 100;
        existingItem.refBreakdown = refGradingEnabled ? refBreakdownComputed : [];
        existingItem.isAbsent = absentFlag;
        existingItem.isBypassed = bypassFlag;
        existingItem.hasViva = vivaEnabled;
        existingItem.vivaMarks = parsedViva;
        if (file) existingItem.file = file;
        if (!existingItem.createdBy) {
          existingItem.createdBy = req.user._id;
          existingItem.createdByName = req.user.name || '';
        }
        existingItem.lastUpdatedBy = req.user._id;
        existingItem.lastUpdatedByName = req.user.name || '';
      } else {
        const newItem = {
          title: cleanTitle, totalMarks: parsedTotal, obtainedMarks: parsedObtained,
          ownObtainedMarks: refGradingEnabled ? ownParsedObtainedVal : undefined,
          refGradingEnabled,
          bypassedRefMode: refGradingEnabled ? bypassedRefMode : DEFAULT_BYPASSED_REF_MODE,
          gradingRefs: refGradingEnabled ? gradingRefs : [],
          ownWeightage: refGradingEnabled ? ownWeightage : 100,
          refBreakdown: refGradingEnabled ? refBreakdownComputed : [],
          isAbsent: absentFlag, isBypassed: bypassFlag, hasViva: vivaEnabled, vivaMarks: parsedViva,
          createdBy: req.user._id, createdByName: req.user.name || '',
          lastUpdatedBy: req.user._id, lastUpdatedByName: req.user.name || '',
        };
        if (file) newItem.file = file;
        markDoc[resolvedCategory].push(newItem);
      }
    } else {
      if (!Array.isArray(markDoc.customActivities)) markDoc.customActivities = [];
      let customCat = markDoc.customActivities.find(
        c => c.categoryName?.trim().toLowerCase() === resolvedCategory.toLowerCase() ||
             c.categoryName?.trim().toLowerCase() === cleanCategory.toLowerCase()
      );
      if (!customCat) {
        markDoc.customActivities.push({
          categoryName: cleanCategory,
          items: [{
            title: cleanTitle, totalMarks: parsedTotal, obtainedMarks: parsedObtained,
            ownObtainedMarks: refGradingEnabled ? ownParsedObtainedVal : undefined,
            refGradingEnabled,
            bypassedRefMode: refGradingEnabled ? bypassedRefMode : DEFAULT_BYPASSED_REF_MODE,
            gradingRefs: refGradingEnabled ? gradingRefs : [],
            ownWeightage: refGradingEnabled ? ownWeightage : 100,
            refBreakdown: refGradingEnabled ? refBreakdownComputed : [],
            isAbsent: absentFlag, isBypassed: bypassFlag, hasViva: vivaEnabled, vivaMarks: parsedViva,
            file: file || { url: '' },
            createdBy: req.user._id, createdByName: req.user.name || '',
            lastUpdatedBy: req.user._id, lastUpdatedByName: req.user.name || '',
          }]
        });
      } else {
        if (!Array.isArray(customCat.items)) customCat.items = [];
        let existingItemIdx = customCat.items.findIndex(i => i.title?.toLowerCase() === cleanTitle.toLowerCase());
        if (existingItemIdx === -1 && originalTitle && originalTitle.toLowerCase() !== cleanTitle.toLowerCase()) {
          existingItemIdx = customCat.items.findIndex(i => i.title?.toLowerCase() === originalTitle.toLowerCase());
          if (existingItemIdx > -1) customCat.items[existingItemIdx].title = cleanTitle;
        }
        if (existingItemIdx > -1) {
          const existingItem = customCat.items[existingItemIdx];
          existingItem.totalMarks = parsedTotal;
          existingItem.obtainedMarks = parsedObtained;
          existingItem.ownObtainedMarks = refGradingEnabled ? ownParsedObtainedVal : undefined;
          existingItem.refGradingEnabled = refGradingEnabled;
          existingItem.bypassedRefMode = refGradingEnabled ? bypassedRefMode : DEFAULT_BYPASSED_REF_MODE;
          existingItem.gradingRefs = refGradingEnabled ? gradingRefs : [];
          existingItem.ownWeightage = refGradingEnabled ? ownWeightage : 100;
          existingItem.refBreakdown = refGradingEnabled ? refBreakdownComputed : [];
          existingItem.isAbsent = absentFlag;
          existingItem.isBypassed = bypassFlag;
          existingItem.hasViva = vivaEnabled;
          existingItem.vivaMarks = parsedViva;
          if (file) existingItem.file = file;
          if (!existingItem.createdBy) {
            existingItem.createdBy = req.user._id;
            existingItem.createdByName = req.user.name || '';
          }
          existingItem.lastUpdatedBy = req.user._id;
          existingItem.lastUpdatedByName = req.user.name || '';
        } else {
          customCat.items.push({
            title: cleanTitle, totalMarks: parsedTotal, obtainedMarks: parsedObtained,
            ownObtainedMarks: refGradingEnabled ? ownParsedObtainedVal : undefined,
            refGradingEnabled,
            bypassedRefMode: refGradingEnabled ? bypassedRefMode : DEFAULT_BYPASSED_REF_MODE,
            gradingRefs: refGradingEnabled ? gradingRefs : [],
            ownWeightage: refGradingEnabled ? ownWeightage : 100,
            refBreakdown: refGradingEnabled ? refBreakdownComputed : [],
            isAbsent: absentFlag, isBypassed: bypassFlag, hasViva: vivaEnabled, vivaMarks: parsedViva,
            file: file || { url: '' },
            createdBy: req.user._id, createdByName: req.user.name || '',
            lastUpdatedBy: req.user._id, lastUpdatedByName: req.user.name || '',
          });
        }
      }
    }

    docsToSave.push(markDoc);

    if (syncLinkedRequested) {
      linkedMarks.push({
        studentId,
        obtainedMarks: parsedObtained,
        isAbsent: absentFlag,
        isBypassed: bypassFlag,
      });
    }

    // Only notify students whose grade actually changed (avoids duplicate emails
    // when the same marksheet is re-submitted or ungraded entries are added).
    if (!marksChanged) continue;

    const studentUser = studentMap.get(studentIdStr);
    if (studentUser) {
      const targetStudentEmail = studentUser.personalNotificationEmail || studentUser.email;
      if (targetStudentEmail && !targetStudentEmail.includes('@temp.pucit.edu.pk')) {
        // Percentage quoted in the notification is the one the grade is built
        // from, i.e. after the viva multiplier. Quoting the raw score here would
        // have the email and the transcript disagreeing about the same mark.
        const effectiveObtained = vivaEnabled && parsedViva !== null
          ? applyVivaMultiplier(parsedObtained, parsedViva)
          : parsedObtained;
        const percentage = parsedTotal > 0 ? ((effectiveObtained / parsedTotal) * 100).toFixed(2) : '0.00';
        const displayRole = actorRoleLabel(req.user);
        emailDispatchList.push({
          email: targetStudentEmail,
          evaluationTitle: cleanTitle,
          category: resolvedCategory,
          absentFlag,
          bypassFlag,
          effectiveObtained,
          parsedTotal,
          percentage,
          parsedViva,
          vivaApplied: vivaEnabled,
          displayRole,
        });
      }
    }
  }

  await Promise.all(docsToSave.map((doc) => doc.save()));

  let linkedSummary = null;
  let linkedError = null;
  if (originalTitle && originalTitle.toLowerCase() !== cleanTitle.toLowerCase()) {
    try {
      await renamePairTitle({
        roomType: 'CLASSROOM',
        room: classroom,
        categoryKey: resolvedCategory,
        oldTitle: originalTitle,
        newTitle: cleanTitle,
      });
    } catch (err) {
      console.warn('Linked-room pair rename (classroom) failed:', err.message);
    }
  }
  if (syncLinkedRequested && linkedMarks.length) {
    try {
      linkedSummary = await syncMarksToLinked({
        roomType: 'CLASSROOM',
        room: classroom,
        categoryKey: resolvedCategory,
        title: cleanTitle,
        marksData: linkedMarks,
        actor: req.user,
        totalMarks: parsedTotal,
      });
    } catch (err) {
      linkedError = err.message;
      console.warn('Linked-room mark sync (classroom) failed:', err.message);
    }
  }

  // Neutralize ONLY the rows the teacher deliberately cleared. The client reports
  // which students had a stored row at load and are now blank; the old behaviour
  // deleted every enrolled student missing from the batch, so a row that failed
  // to hydrate was silently wiped on the next save.
  const submittedIds = new Set(validEntries.map(e => e.studentId.toString()));
  const requestedCleared = Array.isArray(req.body.clearedStudentIds) ? req.body.clearedStudentIds : [];
  const excludedIds = requestedCleared
    .map(id => String(id))
    .filter(id => id && !submittedIds.has(id));
  if (excludedIds.length > 0) {
    const clearedDocs = await Mark.find({
      classroom: classroomId,
      student: { $in: excludedIds },
    }).lean();
    const clearedIds = [];
    if (['mids', 'finals', 'finalProject'].includes(resolvedCategory)) {
      await Mark.updateMany(
        { classroom: classroomId, student: { $in: excludedIds } },
        { $set: { [`${resolvedCategory}.totalMarks`]: 0, [`${resolvedCategory}.obtainedMarks`]: null, [`${resolvedCategory}.isAbsent`]: false } }
      );
    } else if (isStandard) {
      clearedIds.push(...publicIdsFromMarkRows(clearedDocs.flatMap((doc) =>
        (doc[resolvedCategory] || []).filter((row) => row.title?.trim().toLowerCase() === cleanTitle.toLowerCase())
      )));
      const escapedClearedTitle = cleanTitle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      await Mark.updateMany(
        { classroom: classroomId, student: { $in: excludedIds }, [resolvedCategory]: { $elemMatch: { title: { $regex: `^${escapedClearedTitle}$`, $options: 'i' } } } },
        { $pull: { [resolvedCategory]: { title: { $regex: `^${escapedClearedTitle}$`, $options: 'i' } } } }
      );
    } else {
      const neutralDocs = await Mark.find({
        classroom: classroomId,
        student: { $in: excludedIds },
        customActivities: { $elemMatch: { items: { $elemMatch: { title: cleanTitle } } } }
      });
      let changed = false;
      for (const doc of neutralDocs) {
        const cat = (doc.customActivities || []).find(c =>
          c.categoryName?.trim().toLowerCase() === resolvedCategory.toLowerCase() ||
          c.categoryName?.trim().toLowerCase() === cleanCategory.toLowerCase()
        );
        if (cat && Array.isArray(cat.items)) {
          const before = cat.items.length;
          clearedIds.push(...publicIdsFromMarkRows(cat.items.filter(i => i.title?.trim().toLowerCase() === cleanTitle.toLowerCase())));
          cat.items = cat.items.filter(i => i.title?.trim().toLowerCase() !== cleanTitle.toLowerCase());
          if (cat.items.length !== before) changed = true;
        }
      }
      if (changed) await Promise.all(neutralDocs.map(d => d.save()));
    }
    if (clearedIds.length) await safeDestroyPublicIds(clearedIds);

    if (syncLinkedRequested) {
      try {
        await clearSyncedFromLinked({
          roomType: 'CLASSROOM',
          room: classroom,
          categoryKey: resolvedCategory,
          title: cleanTitle,
          studentIds: excludedIds,
        });
      } catch (err) {
        console.warn('Linked-room clear (classroom) failed:', err.message);
      }
    }
  }

  const roomLabel = linkedSummary
    ? `${classroom?.className || 'Course'}–${linkedSummary.peerName}`
    : (classroom?.className || 'Course');

  await Promise.all(
    emailDispatchList.map(async (mail) => {
      try {
        const title = `${mail.evaluationTitle} (${mail.category.toUpperCase()})`;
        const bodyText = mail.absentFlag
          ? `You were marked <strong>ABSENT ('A')</strong> for <strong>${mail.evaluationTitle}</strong> in <strong>${roomLabel}</strong>.`
          : mail.bypassFlag
            ? `<strong>${mail.evaluationTitle}</strong> in <strong>${roomLabel}</strong> was marked as bypassed ('B') and is excluded from your grade.`
            : `Your grade for <strong>${mail.evaluationTitle}</strong> in <strong>${roomLabel}</strong> has been uploaded.`;
        const details = [
          { label: 'Evaluation', value: mail.evaluationTitle },
          { label: 'Score', value: mail.absentFlag
              ? `Absent (0 / ${mail.parsedTotal})`
              : mail.bypassFlag
                ? 'Bypassed (excluded from grade)'
                : `${mail.effectiveObtained} / ${mail.parsedTotal} (${mail.percentage}%)` },
          // Shown only when a viva actually applied, and always showing BOTH
          // numbers so the student can see why their mark is what it is.
          // Absent/bypassed rows never show one even with a stored score.
          ...(mail.vivaApplied && !mail.absentFlag && !mail.bypassFlag && mail.parsedViva !== null
            ? [
                { label: 'Viva (out of 10)', value: `${mail.parsedViva}` },
                { label: 'Marks after viva', value: `${mail.effectiveObtained} / ${mail.parsedTotal}` }
              ]
            : []),
          { label: 'Graded By', value: `${req.user.name} (${mail.displayRole})` }
        ];
        await sendStyledEmail({
          to: mail.email,
          subject: `Marks Uploaded: ${title}${linkedSummary ? ' (Classroom–Labroom)' : ''}`,
          title,
          bodyText,
          details
        });
      } catch (err) {
        console.warn('Failed to send mark email:', err.message);
      }
    })
  );

  if (isNewActivity) {
    try {
      await syncAutoAttendanceForRoom({ roomType: 'CLASSROOM', room: classroom, categoryKey: resolvedCategory, itemTitle: cleanTitle, actor: req.user, referenceDate: new Date(), isNewActivity: true });
    } catch (e) { console.warn('Auto attendance sync (class) failed:', e.message); }
  }

  // The mirrored marks live in the peer room too, so a first upload in the peer
  // may need its own auto-attendance sync - but only when that peer activity is
  // also new, never because an existing activity's marks were updated.
  if (linkedSummary?.isNewActivity) {
    try {
      const PeerModel = linkedSummary.peerType === 'CLASSROOM' ? Classroom : Labroom;
      const peerRoom = await PeerModel.findById(linkedSummary.peerRoomId);
      if (peerRoom) {
        await syncAutoAttendanceForRoom({
          roomType: linkedSummary.peerType,
          room: peerRoom,
          categoryKey: linkedSummary.peerCategory,
          itemTitle: linkedSummary.peerTitle,
          actor: req.user,
          referenceDate: new Date(),
          isNewActivity: true,
        });
      }
    } catch (e) { console.warn('Auto attendance sync (linked room) failed:', e.message); }
  }

  try {
    await recalcDependentRefs({ model: Mark, roomField: 'classroom', roomId: classroomId, sourceCategoryKey: resolvedCategory, sourceTitle: cleanTitle });
  } catch (e) { console.warn('Ref recalc (classroom) failed:', e.message); }
  res.status(200).json({
    status: 'success',
    message: `Successfully recorded grades for ${docsToSave.length} student(s)!`,
    linked: linkedSummary ? { peerName: linkedSummary.peerName, count: linkedSummary.count, skippedNonMembers: linkedSummary.skippedNonMembers || 0 } : null,
    // Surfaced instead of silently swallowed so the UI can warn about drift.
    linkedError,
  });
});

// =============================================================================
// UPDATE SINGLE ITEM MARK FOR A STUDENT
// =============================================================================
exports.updateSingleStudentMark = catchAsync(async (req, res, next) => {
  const { classroomId, studentId, category } = req.body;
  let { itemTitle } = req.body;

  if (itemTitle && /^[0-9a-fA-F]{24}$/.test(itemTitle)) {
    itemTitle = '';
  }

  // Tracked title used for exclusion when re-saving an activity that is already
  // bypassed. Without this binding every canBypass() call below threw
  // "cleanTitle is not defined" at runtime, so the single-student grade endpoint
  // failed on every request that involved a bypass check.
  const cleanTitle = String(itemTitle || '').trim();

  const incomingObtained = req.body.newObtainedMarks !== undefined ? req.body.newObtainedMarks : (req.body.obtainedMarks !== undefined ? req.body.obtainedMarks : req.body.score);
  const incomingTotal = req.body.newTotalMarks !== undefined ? req.body.newTotalMarks : req.body.totalMarks;
  const isAbsentFlag = Boolean(req.body.isAbsent);
  // Single-row edits keep whatever viva the row already had unless the caller
  // sends a new one, so nudging a score does not silently clear a recorded viva.
  const incomingHasViva = req.body.hasViva;
  const incomingViva = req.body.vivaMarks;

  const cleanCategory = category ? category.trim().toLowerCase() : '';
  const resolvedCategory = CATEGORY_MAP[cleanCategory] || getNormalizedTargetKey(cleanCategory);
  const isStandard = STANDARD_CATEGORIES.includes(resolvedCategory);

  const [classroom, student] = await Promise.all([
    Classroom.findById(classroomId).lean(),
    User.findById(studentId).select('name email personalNotificationEmail').lean()
  ]);

  if (!classroom) return next(new AppError('Classroom not found!', 404));
  if (!student) return next(new AppError('Student not found!', 404));

  let markDoc = await Mark.findOne({ classroom: classroomId, student: studentId });
  if (!markDoc) {
    markDoc = new Mark({
      classroom: classroomId,
      student: studentId,
      quizzes: [],
      assignments: [],
      presentations: [],
      projects: [],
      homework: [],
      classActivities: [],
      classParticipation: [],
      vivas: [],
      specialMarks: [],
      customActivities: [],
      createdBy: req.user._id,
      createdByName: req.user.name || '',
    });
  }
  markDoc.lastUpdatedBy = req.user._id;
  markDoc.lastUpdatedByName = req.user.name || '';

  const fileData = parseCloudinaryFile(req.body);

  // Only notify the student when their grade actually changes.
  let marksChanged = true;

  /**
   * Resolves the viva for one row, given the row as it currently stands.
   *
   * Absent and bypassed rows carry no viva - there is no score to multiply.
   * A viva-gated row must have one, otherwise the write is refused rather than
   * defaulted: defaulting to 0 silently wipes a student's marks, and defaulting
   * to 10 hands out marks nobody awarded.
   */
  const resolveRowViva = (existing) => {
    const enabled = incomingHasViva === undefined
      ? Boolean(existing && existing.hasViva)
      : (incomingHasViva === true || incomingHasViva === 'true');
    // A blank incoming viva never erases a stored one - including when the gate
    // is off - so re-enabling the multiplier restores the previous scores.
    const blank = incomingViva === undefined || incomingViva === null ||
      String(incomingViva).trim() === '';
    const viva = normalizeVivaScore(
      blank ? (existing ? existing.vivaMarks : null) : incomingViva
    );
    return { hasViva: enabled, vivaMarks: viva };
  };

  const requireVivaFor = (rowViva, absentFlag, bypassFlag) => {
    if (rowViva.hasViva && !absentFlag && !bypassFlag && rowViva.vivaMarks === null) {
      return new AppError(`Viva is ON for this evaluation, so a viva out of ${VIVA_MAX} is required.`, 400);
    }
    return null;
  };

  // Parse the single-row edit. Bypassed rows keep their actual mark: "4.5 B"
  // carries 4.5, while a bare "B" (or isBypassed flag) preserves the stored one.
  const resolveSingleInput = (existing, incomingValue) => {
    const provided = incomingValue !== undefined && incomingValue !== null;
    const parsed = provided
      ? parseMarkInput(incomingValue)
      : parseMarkInput(existing ? existing.obtainedMarks : 0);
    const absentFlag = isAbsentFlag || parsed.absent;
    const bypassFlag = !absentFlag && (parsed.bypass || Boolean(req.body.isBypassed));
    if (!absentFlag && !parsed.valid) return null;
    const existingOwn = existing ? Math.max(0, Number(existing.obtainedMarks) || 0) : 0;
    const value = absentFlag
      ? 0
      : (parsed.hasValue
          ? Math.max(0, parsed.value)
          : (bypassFlag ? existingOwn : (provided ? 0 : existingOwn)));
    return { absentFlag, bypassFlag, value };
  };

  let replacedFileIds = [];
  if (['mids', 'finals', 'finalProject'].includes(resolvedCategory)) {
    if (fileData) replacedFileIds = publicIdsFromAttachment(markDoc[resolvedCategory]?.file);
    const prevExam = markDoc[resolvedCategory];
    const currentTotal = incomingTotal !== undefined ? Number(incomingTotal) : (markDoc[resolvedCategory]?.totalMarks || 100);
    const resolved = resolveSingleInput(prevExam, incomingObtained);
    if (!resolved) return next(new AppError('Obtained marks must be a number, "A", or a bypass such as "4.5 B".', 400));
    const { absentFlag, bypassFlag, value: currentObtained } = resolved;
    if (bypassFlag) {
      const verdict = canBypass(classroom, markDoc, resolvedCategory, cleanTitle);
      if (!verdict.allowed) return next(new AppError(verdict.message, 400));
    }

    if (currentTotal <= 0) return next(new AppError('Total marks must be greater than 0!', 400));
    if (!absentFlag && currentObtained > currentTotal) {
      return next(new AppError(`Obtained marks (${currentObtained}) cannot exceed Total marks (${currentTotal})!`, 400));
    }

    const examViva = resolveRowViva(prevExam);
    const vivaErr = requireVivaFor(examViva, absentFlag, bypassFlag);
    if (vivaErr) return next(vivaErr);

    marksChanged = !prevExam ||
      (Number(prevExam.obtainedMarks) || 0) !== currentObtained ||
      (Number(prevExam.totalMarks) || 0) !== currentTotal ||
      (Boolean(prevExam.isAbsent)) !== absentFlag ||
      (Boolean(prevExam.isBypassed)) !== bypassFlag ||
      (prevExam.hasViva === true) !== examViva.hasViva ||
      normalizeVivaScore(prevExam.vivaMarks) !== examViva.vivaMarks;

    markDoc[resolvedCategory] = {
      title: itemTitle || 'Exam',
      totalMarks: currentTotal,
      obtainedMarks: currentObtained,
      isAbsent: absentFlag,
      isBypassed: bypassFlag,
      hasViva: examViva.hasViva,
      vivaMarks: examViva.vivaMarks,
      file: fileData || markDoc[resolvedCategory]?.file || { url: '', public_id: '', fileType: '', fileName: '' },
      createdBy: prevExam?.createdBy || req.user._id,
      createdByName: prevExam?.createdByName || req.user.name || '',
      lastUpdatedBy: req.user._id,
      lastUpdatedByName: req.user.name || '',
    };
  } else if (isStandard) {
    if (!itemTitle) return next(new AppError('Item title is required!', 400));
    if (!Array.isArray(markDoc[resolvedCategory])) markDoc[resolvedCategory] = [];

    const itemIdx = markDoc[resolvedCategory].findIndex(
      (item) => item.title.toLowerCase() === itemTitle.trim().toLowerCase()
    );

    const prevItem = itemIdx > -1 ? markDoc[resolvedCategory][itemIdx] : null;
    const currentTotal = incomingTotal !== undefined ? Number(incomingTotal) : (itemIdx > -1 ? markDoc[resolvedCategory][itemIdx].totalMarks : 10);
    const resolved = resolveSingleInput(prevItem, incomingObtained);
    if (!resolved) return next(new AppError('Obtained marks must be a number, "A", or a bypass such as "4.5 B".', 400));
    const { absentFlag, bypassFlag, value: currentObtained } = resolved;
    if (bypassFlag) {
      const verdict = canBypass(classroom, markDoc, resolvedCategory, cleanTitle);
      if (!verdict.allowed) return next(new AppError(verdict.message, 400));
    }

    if (currentTotal <= 0) return next(new AppError('Total marks must be greater than 0!', 400));
    if (!absentFlag && currentObtained > currentTotal) {
      return next(new AppError(`Obtained marks (${currentObtained}) cannot exceed Total marks (${currentTotal})!`, 400));
    }

    const itemViva = resolveRowViva(prevItem);
    const itemVivaErr = requireVivaFor(itemViva, absentFlag, bypassFlag);
    if (itemVivaErr) return next(itemVivaErr);

    marksChanged = !prevItem ||
      (Number(prevItem.obtainedMarks) || 0) !== currentObtained ||
      (Number(prevItem.totalMarks) || 0) !== currentTotal ||
      (Boolean(prevItem.isAbsent)) !== absentFlag ||
      (Boolean(prevItem.isBypassed)) !== bypassFlag ||
      (prevItem.hasViva === true) !== itemViva.hasViva ||
      normalizeVivaScore(prevItem.vivaMarks) !== itemViva.vivaMarks;

    if (fileData) replacedFileIds = publicIdsFromAttachment(prevItem?.file);
    if (itemIdx > -1) {
      markDoc[resolvedCategory][itemIdx].totalMarks = currentTotal;
      markDoc[resolvedCategory][itemIdx].obtainedMarks = currentObtained;
      markDoc[resolvedCategory][itemIdx].isAbsent = absentFlag;
      markDoc[resolvedCategory][itemIdx].isBypassed = bypassFlag;
      markDoc[resolvedCategory][itemIdx].hasViva = itemViva.hasViva;
      markDoc[resolvedCategory][itemIdx].vivaMarks = itemViva.vivaMarks;
      if (fileData) markDoc[resolvedCategory][itemIdx].file = fileData;
      if (!markDoc[resolvedCategory][itemIdx].createdBy) {
        markDoc[resolvedCategory][itemIdx].createdBy = req.user._id;
        markDoc[resolvedCategory][itemIdx].createdByName = req.user.name || '';
      }
      markDoc[resolvedCategory][itemIdx].lastUpdatedBy = req.user._id;
      markDoc[resolvedCategory][itemIdx].lastUpdatedByName = req.user.name || '';
    } else {
      markDoc[resolvedCategory].push({
        title: itemTitle.trim(),
        totalMarks: currentTotal,
        obtainedMarks: currentObtained,
        isAbsent: absentFlag,
        isBypassed: bypassFlag,
        hasViva: itemViva.hasViva,
        vivaMarks: itemViva.vivaMarks,
        file: fileData || { url: '', public_id: '', fileType: '', fileName: '' },
        createdBy: req.user._id,
        createdByName: req.user.name || '',
        lastUpdatedBy: req.user._id,
        lastUpdatedByName: req.user.name || '',
      });
    }
  } else {
    if (!itemTitle) return next(new AppError('Item title is required!', 400));
    if (!Array.isArray(markDoc.customActivities)) markDoc.customActivities = [];

    let customCat = markDoc.customActivities.find(
      c => c.categoryName?.trim().toLowerCase() === resolvedCategory.toLowerCase() ||
           c.categoryName?.trim().toLowerCase() === cleanCategory.toLowerCase()
    );

    if (!customCat) {
      // Normalise the sentinels before creating the category, so a bypass
      // submitted against a brand-new custom activity is validated and stored
      // the same way as one added to an existing category.
      const resolved = resolveSingleInput(null, incomingObtained);
      if (!resolved) return next(new AppError('Obtained marks must be a number, "A", or a bypass such as "4.5 B".', 400));
      const { absentFlag: absentNew, bypassFlag: bypassNew, value: newValue } = resolved;
      if (bypassNew) {
        const verdict = canBypass(classroom, markDoc, resolvedCategory, cleanTitle);
        if (!verdict.allowed) return next(new AppError(verdict.message, 400));
      }
      const newCustomViva = resolveRowViva(null);
      const newCustomVivaErr = requireVivaFor(newCustomViva, absentNew, bypassNew);
      if (newCustomVivaErr) return next(newCustomVivaErr);

      markDoc.customActivities.push({
        categoryName: cleanCategory,
        items: [{
          title: itemTitle.trim(),
          totalMarks: Number(incomingTotal) || 10,
          obtainedMarks: newValue,
          isAbsent: absentNew,
          isBypassed: bypassNew,
          hasViva: newCustomViva.hasViva,
          vivaMarks: newCustomViva.vivaMarks,
          file: fileData || { url: '' },
          createdBy: req.user._id,
          createdByName: req.user.name || '',
          lastUpdatedBy: req.user._id,
          lastUpdatedByName: req.user.name || '',
        }]
      });
    } else {
      if (!Array.isArray(customCat.items)) customCat.items = [];
      const itemIdx = customCat.items.findIndex(i => i.title?.toLowerCase() === itemTitle.trim().toLowerCase());
      const prevItem = itemIdx > -1 ? customCat.items[itemIdx] : null;
      const currentTotal = incomingTotal !== undefined ? Number(incomingTotal) : (itemIdx > -1 ? customCat.items[itemIdx].totalMarks : 10);
      const resolved = resolveSingleInput(prevItem, incomingObtained);
      if (!resolved) return next(new AppError('Obtained marks must be a number, "A", or a bypass such as "4.5 B".', 400));
      const { absentFlag, bypassFlag, value: currentObtained } = resolved;
      if (bypassFlag) {
        const verdict = canBypass(classroom, markDoc, resolvedCategory, cleanTitle);
        if (!verdict.allowed) return next(new AppError(verdict.message, 400));
      }

      if (fileData) replacedFileIds = publicIdsFromAttachment(prevItem?.file);
      const customViva = resolveRowViva(prevItem);
      const customVivaErr = requireVivaFor(customViva, absentFlag, bypassFlag);
      if (customVivaErr) return next(customVivaErr);

      marksChanged = !prevItem ||
        (Number(prevItem.obtainedMarks) || 0) !== currentObtained ||
        (Number(prevItem.totalMarks) || 0) !== currentTotal ||
        (Boolean(prevItem.isAbsent)) !== absentFlag ||
        (Boolean(prevItem.isBypassed)) !== bypassFlag ||
        (prevItem.hasViva === true) !== customViva.hasViva ||
        normalizeVivaScore(prevItem.vivaMarks) !== customViva.vivaMarks;

      if (itemIdx > -1) {
        customCat.items[itemIdx].totalMarks = currentTotal;
        customCat.items[itemIdx].obtainedMarks = currentObtained;
        customCat.items[itemIdx].isAbsent = absentFlag;
        customCat.items[itemIdx].isBypassed = bypassFlag;
        customCat.items[itemIdx].hasViva = customViva.hasViva;
        customCat.items[itemIdx].vivaMarks = customViva.vivaMarks;
        if (fileData) customCat.items[itemIdx].file = fileData;
        if (!customCat.items[itemIdx].createdBy) {
          customCat.items[itemIdx].createdBy = req.user._id;
          customCat.items[itemIdx].createdByName = req.user.name || '';
        }
        customCat.items[itemIdx].lastUpdatedBy = req.user._id;
        customCat.items[itemIdx].lastUpdatedByName = req.user.name || '';
      } else {
        customCat.items.push({
          title: itemTitle.trim(),
          totalMarks: currentTotal,
          obtainedMarks: currentObtained,
          isAbsent: absentFlag,
          isBypassed: bypassFlag,
          hasViva: customViva.hasViva,
          vivaMarks: customViva.vivaMarks,
          file: fileData || { url: '' },
          createdBy: req.user._id,
          createdByName: req.user.name || '',
          lastUpdatedBy: req.user._id,
          lastUpdatedByName: req.user.name || '',
        });
      }
    }
  }

  await markDoc.save();

  try {
    const sourceTitle = String(
      itemTitle || markDoc[resolvedCategory]?.title || (classroom && classroom[resolvedCategory]?.title) || resolvedCategory
    ).trim();
    await recalcDependentRefs({ model: Mark, roomField: 'classroom', roomId: classroomId, sourceCategoryKey: resolvedCategory, sourceTitle });
  } catch (e) { console.warn('Ref recalc (classroom single) failed:', e.message); }

  if (replacedFileIds.length) await safeDestroyPublicIds(replacedFileIds, publicIdsFromMarkDoc(markDoc));

  const studentEmail = student.personalNotificationEmail || student.email;
  const displayTitle = itemTitle || resolvedCategory;
  if (marksChanged && studentEmail && !studentEmail.includes('@temp.pucit.edu.pk')) {
    try {
      const displayRole = actorRoleLabel(req.user);
      await sendStyledEmail({
        to: studentEmail,
        subject: `Grade Updated: ${displayTitle}`,
        title: `Grade Update: ${displayTitle}`,
        bodyText: `Your score for <strong>${displayTitle}</strong> in <strong>${classroom?.className || 'Course'}</strong> has been updated by <strong>${req.user.name}</strong>.`,
        details: [
          { label: 'Graded By', value: `${req.user.name} (${displayRole})` }
        ]
      });
    } catch (err) {
      console.warn('Failed to send update email:', err.message);
    }
  }

  res.status(200).json({
    status: 'success',
    message: 'Marks updated successfully for student!',
    data: { markDoc },
  });
});

exports.updateSingleStudentItemMark = exports.updateSingleStudentMark;

// =============================================================================
// DELETE / CANCEL AN EVALUATION ENTRY ACROSS ENTIRE CLASSROOM
// =============================================================================
exports.deleteEvaluationEntry = catchAsync(async (req, res, next) => {
  const { classroomId, category, itemTitle } = req.body;

  const cleanCategory = category ? category.trim().toLowerCase() : '';
  const resolvedCategory = CATEGORY_MAP[cleanCategory] || getNormalizedTargetKey(cleanCategory);
  const isStandard = STANDARD_CATEGORIES.includes(resolvedCategory);

  if (!classroomId || !resolvedCategory || !itemTitle) {
    return next(new AppError('Classroom ID, Category, and Item Title are required!', 400));
  }

  if (['mids', 'finals', 'finalProject'].includes(resolvedCategory)) {
    return next(new AppError('Exam slots cannot be deleted.', 400));
  }

  const cleanTitle = itemTitle.trim().toLowerCase();
  const classroom = await Classroom.findById(classroomId);
  const linkedAssignmentIds = [];
  const collectAssignmentIds = (items) => {
    for (const item of items || []) {
      if (item.assignmentId && String(item.title || '').trim().toLowerCase() === cleanTitle) {
        linkedAssignmentIds.push(item.assignmentId);
      }
    }
  };
  if (isStandard) collectAssignmentIds(classroom?.[resolvedCategory]);
  else {
    for (const cat of classroom?.customActivities || []) {
      if (cat.categoryName?.trim().toLowerCase() === resolvedCategory.toLowerCase() ||
          cat.categoryName?.trim().toLowerCase() === cleanCategory.toLowerCase()) {
        collectAssignmentIds(cat.items);
      }
    }
  }

  const markDocs = await Mark.find({ classroom: classroomId });

  const savePromises = [];
  const removedFileIds = [];
  const collectRemoved = (items) => removedFileIds.push(
    ...items.filter((item) => item.title?.trim().toLowerCase() === cleanTitle).flatMap((item) => publicIdsFromAttachment(item.file))
  );

  for (const doc of markDocs) {
    if (isStandard) {
      const initialLength = (doc[resolvedCategory] || []).length;
      collectRemoved(doc[resolvedCategory] || []);
      doc[resolvedCategory] = (doc[resolvedCategory] || []).filter(
        (item) => item.title.trim().toLowerCase() !== cleanTitle
      );
      if (doc[resolvedCategory].length !== initialLength) {
        savePromises.push(doc.save());
      }
    } else if (Array.isArray(doc.customActivities)) {
      let modified = false;
      doc.customActivities.forEach(cat => {
        if (cat.categoryName?.trim().toLowerCase() === resolvedCategory.toLowerCase() ||
            cat.categoryName?.trim().toLowerCase() === cleanCategory.toLowerCase()) {
          const initialLen = (cat.items || []).length;
          collectRemoved(cat.items || []);
          cat.items = (cat.items || []).filter(i => i.title?.trim().toLowerCase() !== cleanTitle);
          if (cat.items.length !== initialLen) modified = true;
        }
      });
      if (modified) savePromises.push(doc.save());
    }
  }

  await Promise.all(savePromises);
  if (removedFileIds.length) await safeDestroyPublicIds(removedFileIds);
  for (const assignmentId of linkedAssignmentIds) await deleteAssignmentById(assignmentId);

  // Also remove the classroom-level item definition so the cancelled assessment disappears from the list/columns.
  if (classroom) {
    if (isStandard && Array.isArray(classroom[resolvedCategory])) {
      classroom[resolvedCategory] = classroom[resolvedCategory].filter(
        (item) => !item.title || item.title.trim().toLowerCase() !== cleanTitle
      );
      await classroom.save();
    } else if (!isStandard && Array.isArray(classroom.customActivities)) {
      classroom.customActivities.forEach((cat) => {
        if (cat.categoryName?.trim().toLowerCase() === resolvedCategory.toLowerCase() ||
            cat.categoryName?.trim().toLowerCase() === cleanCategory.toLowerCase()) {
          cat.items = (cat.items || []).filter(i => i.title?.trim().toLowerCase() !== cleanTitle);
        }
      });
      await classroom.save();
    }
  }

  // A deleted activity is still referenced by other activities: recompute those
  // dependents so their final marks stop counting a source that no longer exists.
  try {
    await recalcDependentRefs({ model: Mark, roomField: 'classroom', roomId: classroomId, sourceCategoryKey: resolvedCategory, sourceTitle: itemTitle });
  } catch (e) { console.warn('Ref recalc after delete (classroom) failed:', e.message); }

  // A paired activity disappears from the other room too, so the two rooms do
  // not end up with one side showing an activity the other has deleted.
  if (classroom) {
    try {
      await removePairedActivity({ roomType: 'CLASSROOM', room: classroom, categoryKey: resolvedCategory, title: itemTitle });
    } catch (e) { console.warn('Linked-room delete (classroom) failed:', e.message); }
  }

  res.status(200).json({
    status: 'success',
    message: `Removed "${itemTitle}" successfully.`,
  });
});

// =============================================================================
// GET SINGLE STUDENT MARKS
// =============================================================================
exports.getStudentMarks = catchAsync(async (req, res, next) => {
  const { classroomId, studentId } = req.params;

  let markDoc = await Mark.findOne({ classroom: classroomId, student: studentId })
    .populate('student', 'name rollNo email personalNotificationEmail')
    .populate('classroom', 'className sectionPrefix');

  if (!markDoc) {
    const classroom = await Classroom.findById(classroomId).select('students').lean();
    if (!classroom) return next(new AppError('Classroom not found!', 404));
    const isEnrolled = (classroom.students || []).some((id) => id.toString() === studentId.toString());
    if (!isEnrolled) {
      return next(new AppError('Student is not enrolled in this classroom.', 404));
    }

    markDoc = await Mark.create({
      classroom: classroomId,
      student: studentId,
      quizzes: [],
      assignments: [],
      presentations: [],
      projects: [],
      homework: [],
      classActivities: [],
      classParticipation: [],
      vivas: [],
      specialMarks: [],
      customActivities: []
    });
    
    markDoc = await Mark.findById(markDoc._id)
      .populate('student', 'name rollNo email personalNotificationEmail')
      .populate('classroom', 'className sectionPrefix');
  }

  res.status(200).json({
    status: 'success',
    data: { markDoc },
  });
});
// =============================================================================
// BYPASS LIMIT SETTINGS
// Teachers and admins cap how many activities per category a student may
// bypass. Limits are enforced at grading time in canBypass (see
// utils/bypassRules), so a TA cannot exceed them by bypassing the UI.
// =============================================================================

// Mongoose Maps do not serialise usefully, so always hand the client a plain
// object keyed by category.
const toPlainBypassLimits = (limits) => {
  const out = {};
  if (!limits) return out;
  if (typeof limits.entries === 'function') {
    for (const [key, value] of limits.entries()) out[key] = value;
    return out;
  }
  return { ...limits };
};

/**
 * AUTO-BYPASS ONE CATEGORY
 *
 * Bypasses N evaluations for every student in the category. N is the TOTAL
 * number of bypassed evaluations each student should end up with, not an
 * additional count, so re-running it is idempotent. Existing bypasses are kept;
 * only the shortfall is filled in.
 *
 * Priority per student: absent evaluations first (they are already a 0 and the
 * least informative to keep), then the lowest-scoring remaining evaluations.
 * At least one real evaluation is always left un-bypassed - removing every grade
 * from a category would make the student's percentage meaningless.
 *
 * Marks are never deleted. Only `isBypassed` is flipped, so the row and the
 * teacher's original number stay visible on the sheet.
 */
exports.autoBypassCategory = catchAsync(async (req, res, next) => {
  const { classroomId } = req.params;
  const rawCategory = String(req.body.category || '').trim();
  const cleanCategory = rawCategory.toLowerCase();
  const resolvedCategory = CATEGORY_MAP[cleanCategory] || getNormalizedTargetKey(cleanCategory);

  if (!rawCategory) return next(new AppError('A category is required.', 400));
  if (SINGLE_ENTRY_KEYS.includes(resolvedCategory)) {
    return next(new AppError('Auto-bypass only works on categories with multiple evaluations. A single exam cannot be bypassed this way.', 400));
  }

  const requested = Math.floor(Number(req.body.count));
  if (!Number.isFinite(requested) || requested < 1) {
    return next(new AppError('Choose how many evaluations to bypass (a whole number of 1 or more).', 400));
  }

  const classroom = await Classroom.findById(classroomId);
  if (!classroom) return next(new AppError('Classroom not found!', 404));

  const roomItems = getRoomCategoryItems(classroom, resolvedCategory, rawCategory);
  if (roomItems.length < 2) {
    return next(new AppError('This category needs at least two evaluations before one can be bypassed.', 400));
  }

  const displayLabel =
    (classroom.customActivities || []).find((c) => String(c.categoryName || '').trim().toLowerCase() === cleanCategory)?.categoryName ||
    resolvedCategory;

  const limit = getBypassLimit(classroom, resolvedCategory);
  if (limit <= 0) {
    return next(new AppError(`Bypassing is disabled for "${displayLabel}". Enable it in Bypass Limit settings first.`, 400));
  }

  // Never bypass the last real evaluation or exceed the configured bypass cap.
  const target = Math.min(requested, limit, roomItems.length - 1);

  const docs = await Mark.find({ classroom: classroomId });
  let studentsTouched = 0;
  let rowsTouched = 0;
  const changedSources = new Set();

  for (const doc of docs) {
    const items = getClassroomCategoryItems(doc, resolvedCategory);
    if (items.length < 2) continue;

    const perStudentTarget = Math.min(target, limit, items.length - 1);
    let bypassed = items.filter((item) => item && item.isBypassed).length;
    if (bypassed >= perStudentTarget) continue;

    const candidates = items
      .map((item, index) => ({ item, index }))
      .filter(({ item }) => item && !item.isBypassed)
      .sort((a, b) => {
        // Absent first, then lowest percentage, then sheet order for stability.
        const aAbsent = a.item.isAbsent ? 0 : 1;
        const bAbsent = b.item.isAbsent ? 0 : 1;
        if (aAbsent !== bAbsent) return aAbsent - bAbsent;

        const aTotal = Number(a.item.totalMarks) || 0;
        const bTotal = Number(b.item.totalMarks) || 0;
        const aPct = aTotal > 0 ? (a.item.isAbsent ? 0 : effectiveMarks(a.item)) / aTotal : 0;
        const bPct = bTotal > 0 ? (b.item.isAbsent ? 0 : effectiveMarks(b.item)) / bTotal : 0;
        if (aPct !== bPct) return aPct - bPct;
        return a.index - b.index;
      });

    let added = 0;
    for (const candidate of candidates) {
      if (bypassed >= perStudentTarget) break;
      candidate.item.isBypassed = true;
      candidate.item.lastUpdatedBy = req.user._id;
      candidate.item.lastUpdatedByName = req.user.name || '';
      const sourceTitle = String(candidate.item.title || '').trim();
      if (sourceTitle) changedSources.add(sourceTitle);
      bypassed += 1;
      added += 1;
    }

    if (added === 0) continue;

    doc.lastUpdatedBy = req.user._id;
    doc.lastUpdatedByName = req.user.name || '';
    await doc.save();
    studentsTouched += 1;
    rowsTouched += added;
  }

  // Flipping a source's bypass flag changes any activity that references it.
  for (const sourceTitle of changedSources) {
    try {
      await recalcDependentRefs({ model: Mark, roomField: 'classroom', roomId: classroomId, sourceCategoryKey: resolvedCategory, sourceTitle });
    } catch (e) { console.warn('Ref recalc after auto-bypass (classroom) failed:', e.message); }
  }

  res.status(200).json({
    status: 'success',
    message: studentsTouched > 0
      ? `Auto-bypassed up to ${target} ${displayLabel} evaluation(s) for ${studentsTouched} student(s).`
      : `No changes were needed - every student already had ${target} bypassed evaluation(s) in ${displayLabel}.`,
    data: {
      category: resolvedCategory,
      label: displayLabel,
      requested,
      target,
      totalEvaluations: roomItems.length,
      studentsTouched,
      rowsTouched,
    }
  });
});

exports.getBypassLimits = catchAsync(async (req, res, next) => {
  const { classroomId } = req.params;
  const classroom = await Classroom.findById(classroomId)
    .select('className bypassLimits quizzes assignments presentations projects homework classActivities classParticipation vivas specialMarks mids finals finalProject sessionalActivities')
    .lean();
  if (!classroom) return next(new AppError('Classroom not found!', 404));

  res.status(200).json({
    status: 'success',
    data: {
      className: classroom.className,
      limits: toPlainBypassLimits(classroom.bypassLimits),
      // How many activities this room actually has per category. The UI uses
      // this to show a cap box only for categories that exist here, instead of
      // listing every category the schema happens to support.
      activityCounts: buildClassroomActivityCounts(classroom)
    }
  });
});

exports.updateBypassLimits = catchAsync(async (req, res, next) => {
  const { classroomId } = req.params;
  const incoming = req.body && req.body.limits;

  if (!incoming || typeof incoming !== 'object' || Array.isArray(incoming)) {
    return next(new AppError('A "limits" object keyed by category is required.', 400));
  }

  const classroom = await Classroom.findById(classroomId);
  if (!classroom) return next(new AppError('Classroom not found!', 404));

  const limits = {};
  for (const [rawKey, rawValue] of Object.entries(incoming)) {
    const key = getNormalizedTargetKey(String(rawKey));
    if (!key) return next(new AppError(`Invalid category "${rawKey}".`, 400));

    // Accept "off" as an explicit way to disable a category.
    if (rawValue === 'off' || rawValue === null || rawValue === '') {
      limits[key] = 0;
      continue;
    }

    const n = Number(rawValue);
    if (!Number.isFinite(n) || n < 0 || !Number.isInteger(n)) {
      return next(new AppError(`Bypass limit for "${rawKey}" must be a whole number of 0 or more.`, 400));
    }

    // A student must always keep at least one real grade per category, so the
    // cap can never reach the number of activities that category has.
    const slots = countCategorySlots(classroom, key);
    const maxAllowed = slots > 0 ? slots - 1 : 0;
    if (slots > 0 && n > maxAllowed) {
      return next(new AppError(
        `"${rawKey}" only has ${slots} activit${slots === 1 ? 'y' : 'ies'}, so at most ${maxAllowed} can be bypassed - every student must keep one real grade.`,
        400
      ));
    }

    limits[key] = n;
  }

  const oldLimitKeys = Object.keys(toPlainBypassLimits(classroom.bypassLimits));
  classroom.bypassLimits = limits;
  await classroom.save();

  // Turning a category off clears every bypass flag in it; lowering a limit
  // keeps the worst/priority N currently-bypassed activities and un-bypasses
  // the excess. Marks themselves are untouched, so raising the limit or
  // re-enabling bypassing restores normal counting without re-entering scores.
  const categoryKeys = new Set([
    ...STANDARD_CATEGORIES,
    ...oldLimitKeys,
    ...Object.keys(limits)
  ]);
  for (const cat of classroom.customActivities || []) {
    const name = String(cat?.categoryName || '').trim();
    if (name) categoryKeys.add(getNormalizedTargetKey(name));
  }

  const markDocs = await Mark.find({ classroom: classroomId });
  for (const doc of markDocs) {
    for (const cat of doc.customActivities || []) {
      const name = String(cat?.categoryName || '').trim();
      if (name) categoryKeys.add(getNormalizedTargetKey(name));
    }
  }

  let reconciledDocs = 0;
  const changedSources = new Set();
  for (const doc of markDocs) {
    let changed = false;
    for (const key of categoryKeys) {
      const items = getClassroomCategoryItems(doc, key);
      if (!Array.isArray(items) || items.length === 0) continue;
      const limit = getBypassLimit(classroom, key);
      const beforeFlags = items.map((item) => Boolean(item && item.isBypassed));
      const result = applyBypassLimitToItems(items, limit);
      if (result.changed) {
        changed = true;
        items.forEach((item, idx) => {
          if (item && Boolean(item.isBypassed) !== beforeFlags[idx]) {
            const title = String(item.title || '').trim();
            if (title) changedSources.add(`${key}\u0000${title}`);
          }
        });
        if (!STANDARD_CATEGORIES.includes(key)) doc.markModified('customActivities');
      }
    }
    if (!changed) continue;
    doc.lastUpdatedBy = req.user._id;
    doc.lastUpdatedByName = req.user.name || '';
    await doc.save();
    reconciledDocs += 1;
  }

  // Bypass flags on a source activity feed every referenced activity, so
  // recompute dependents after reconciliation to keep marks reversible too.
  for (const entry of changedSources) {
    const sep = entry.indexOf('\u0000');
    if (sep < 0) continue;
    const sourceCategoryKey = entry.slice(0, sep);
    const sourceTitle = entry.slice(sep + 1);
    try {
      await recalcDependentRefs({ model: Mark, roomField: 'classroom', roomId: classroomId, sourceCategoryKey, sourceTitle });
    } catch (e) { console.warn('Ref recalc after bypass limit update (classroom) failed:', e.message); }
  }

  res.status(200).json({
    status: 'success',
    message: 'Bypass limits updated.',
    data: { limits: toPlainBypassLimits(classroom.bypassLimits), reconciledDocuments: reconciledDocs }
  });
});



exports.checkClassActivity = catchAsync(async (req, res, next) => {
  const { classroomId } = req.params;
  const categoryRaw = String(req.query.category || '').trim();
  const title = String(req.query.title || '').trim();
  if (!categoryRaw || !title) return next(new AppError('category and title are required', 400));
  const classroom = await Classroom.findById(classroomId).lean();
  if (!classroom) return next(new AppError('Classroom not found', 404));

  const key = getNormalizedTargetKey(categoryRaw.toLowerCase()) || categoryRaw.toLowerCase().replace(/[^a-z0-9]/g, '');
  const titleLower = title.toLowerCase();
  let exists = false;
  let totalMarks = null;
  let hasViva = false;

  if (['mids', 'finals', 'finalproject'].includes(key)) {
    const v = classroom[key === 'finalproject' ? 'finalProject' : key];
    if (v && String(v.title || '').trim().toLowerCase() === titleLower) { exists = true; totalMarks = v.totalMarks; hasViva = !!v.hasViva; }
  } else {
    const list = Array.isArray(classroom[key]) ? classroom[key] : [];
    const found = list.find((i) => String(i?.title || '').trim().toLowerCase() === titleLower);
    if (found) { exists = true; totalMarks = found.totalMarks; hasViva = !!found.hasViva; }
    if (!exists) {
      const cat = (classroom.customActivities || []).find((c) => String(c?.categoryName || '').trim().toLowerCase() === categoryRaw.toLowerCase() || String(c?.categoryName || '').trim().toLowerCase().replace(/[^a-z0-9]/g,'') === key);
      const item = (cat?.items || []).find((i) => String(i?.title || '').trim().toLowerCase() === titleLower);
      if (item) { exists = true; totalMarks = item.totalMarks; hasViva = !!item.hasViva; }
    }
  }

  res.status(200).json({ status: 'success', data: { exists, categoryKey: key, title, totalMarks, hasViva } });
});
