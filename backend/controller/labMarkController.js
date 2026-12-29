const LabMark = require('../models/labMarkSchema');
const Labroom = require('../models/labSchema');
const Classroom = require('../models/classRoomSchema');
const User = require('../models/userSchema');
const catchAsync = require('../utils/catchAsyncError');
const AppError = require('../utils/appError');
const { publicIdsFromAttachment, publicIdsFromMarkDoc, publicIdsFromMarkRows, safeDestroyPublicIds } = require('../utils/cloudinaryCleanup');
const sendStyledEmail = require('../utils/emailService');
const { formatActor } = require('../utils/actorRole');
const { createBypassRules, BYPASS_SENTINEL, parseMarkInput, applyBypassLimitToItems } = require('../utils/bypassRules');
const { computeLabWeightedPercentage, computeLabSolidMarks, resolveCategoryKey } = require('../utils/labWeights');
const { getGradeAndGpa } = require('../utils/gradeScale');
const { deleteAssignmentById } = require('./assignmentController');
const { syncAutoAttendanceForRoom } = require('./attendanceController');
const { hasExistingGradedActivity } = require('../utils/activityPresence');
const { computeReferencedMarks, recalcDependentRefs, normalizeBypassedRefMode, DEFAULT_BYPASSED_REF_MODE } = require('../utils/refGrading');
const { syncMarksToLinked, clearSyncedFromLinked, renamePairTitle, removePairedActivity } = require('../utils/linking');
const { partitionRoster } = require('../utils/exportCsv');
const { buildXlsxWorkbook, computeXlsxWidths, estimateTextRowHeight } = require('../utils/xlsxExport');
const { applyVivaMultiplier, normalizeVivaScore, withVivaAdjusted, effectiveMarks, VIVA_MAX } = require('../utils/viva');

const VALID_STANDARD_CATEGORIES = [
  'labTasks', 'vivas', 'labTests', 'projects', 'quizzes', 'assignments',
  'presentations', 'finalProject', 'labMids', 'labFinals',
  'labActivities', 'labBehavior', 'labParticipation', 'problemSolving',
  'labWorksheets', 'troubleshooting', 'homework', 'specialMarks'
];

// Helper: Normalizes input categories to match schema arrays safely
const RESOLVE_LAB_CATEGORY = (raw = '') => {
  const clean = raw.trim().toLowerCase();
  if (clean.includes('task')) return 'labTasks';
  if (clean.includes('viva')) return 'vivas';
  if (clean.includes('test')) return 'labTests';
  if (clean.includes('final project') || clean.includes('finalproject')) return 'finalProject';
  if (clean.includes('project')) return 'projects';
  if (clean.includes('quiz')) return 'quizzes';
  if (clean.includes('assign')) return 'assignments';
  if (clean.includes('present')) return 'presentations';
  // Legacy "Class Participation" labrooms stored their items under labTasks.
  if (clean.includes('class participation') || clean.includes('classparticipation')) return 'labTasks';
  if (clean.includes('particip')) return 'labParticipation';
  if (clean.includes('problem')) return 'problemSolving';
  if (clean.includes('homework') || clean.includes('home work')) return 'homework';
  if (clean.includes('special')) return 'specialMarks';
  if (clean === 'mids' || clean === 'midterm' || clean.includes('lab mid') || clean.includes('labmid')) return 'labMids';
  if (clean === 'finals' || clean === 'final' || clean.includes('lab final') || clean.includes('labfinal')) return 'labFinals';
  if (clean.includes('activ')) return 'labActivities';
  if (clean.includes('behavior') || clean.includes('behaviour')) return 'labBehavior';
  if (clean.includes('worksheet')) return 'labWorksheets';
  if (clean.includes('troubleshoot')) return 'troubleshooting';
  
  const sanitizedCamel = clean
    .replace(/[^a-zA-Z0-9]+(.)/g, (m, chr) => chr.toUpperCase())
    .replace(/[^a-zA-Z0-9]/g, '');
  const potentialKey = sanitizedCamel.endsWith('s') ? sanitizedCamel : sanitizedCamel + 's';
  
  if (VALID_STANDARD_CATEGORIES.includes(potentialKey)) return potentialKey;

  return 'labTasks';
};

// Helper: Extract numbers safely for sorting roll numbers (e.g., BITF25A012 -> 12)
const getRollDigits = (rollNo = '') => {
  const digits = rollNo.replace(/\D/g, '');
  if (!digits) return 99999;
  return parseInt(digits.slice(-3), 10);
};

// ---------------------------------------------------------------------------
// Bypass ("B") support - shared with the Classroom mark controller so both
// room types enforce identical limits and cannot drift apart.
// Every Lab category (including labMids / labFinals / finalProject) is stored
// as an array of items, so no single-object special case is needed here.
// ---------------------------------------------------------------------------
// How many graded activities a labroom category holds. Used to clamp bypass
// limits so a student can never bypass every activity in a category.
const countLabSlots = (labroom, categoryKey) => {
  if (!labroom) return 0;
  // Every Labroom evaluation category is an array in labSchema.js, including
  // finalProject / labMids / labFinals. Treating those as single objects made the
  // count 0, which made getBypassLimit skip its clamp entirely and allowed a TA
  // to bypass every remaining activity in those categories.
  return Array.isArray(labroom[categoryKey]) ? labroom[categoryKey].length : 0;
};

const { canBypass, getBypassLimit } = createBypassRules({
  resolveKey: (catName = '') => RESOLVE_LAB_CATEGORY(String(catName || '')),
  getItems: (markDoc, categoryKey) => {
    const items = markDoc[categoryKey];
    return Array.isArray(items) ? items : (items ? [items] : []);
  },
  getSlotCount: countLabSlots
});

// LabMark has no grade pre-save hook. Any write that changes which activities
// count (including bypass flags) refreshes the cached weighted grade here so the
// transcript agrees with the leaderboard.
const refreshLabDocGrade = (labroom, doc) => {
  const { percentage } = computeLabWeightedPercentage(labroom, doc);
  const graded = getGradeAndGpa(percentage);
  doc.studentLabPercentage = percentage;
  doc.letterGrade = graded.grade;
  doc.gradePoint = graded.gradePoint;
  doc.isFailing = graded.isFailing;
};

/**
 * How many activities this labroom actually holds in each category.
 *
 * The panel used to render a box for every category the schema supports, so the
 * handful a teacher really uses were buried under empty inputs. Reporting live
 * counts lets the UI show exactly this labroom's categories, recomputed on every
 * fetch so it follows the lab's activities as they are added or removed.
 *
 * Standard categories only. Labroom has no custom-activity bucket in its mark
 * schema and RESOLVE_LAB_CATEGORY folds unrecognised names into labTasks, so
 * deriving extra keys here would both double-count lab tasks and surface that
 * collision in the UI.
 */
const buildLabActivityCounts = (labroom) => {
  const counts = {};
  for (const key of VALID_STANDARD_CATEGORIES) {
    counts[key] = countLabSlots(labroom, key);
  }
  return counts;
};

// =============================================================================
// 1. GET BULK LAB MARK SHEET (Sorted 001->040 + Add/Drop)
// =============================================================================
exports.getBulkLabMarkSheet = catchAsync(async (req, res, next) => {
  const { labroomId } = req.params;

  const labroom = await Labroom.findById(labroomId)
    .populate('students', 'name rollNo registrationNo email personalNotificationEmail')
    .lean();

  if (!labroom) {
    return next(new AppError('Labroom not found!', 404));
  }

  const prefix = labroom.sectionPrefix ? labroom.sectionPrefix.toUpperCase() : '';
  const regular = [];
  const addDrop = [];

  (labroom.students || []).forEach((student) => {
    const roll = student.rollNo ? student.rollNo.toUpperCase() : '';
    const reg = student.registrationNo ? student.registrationNo.toUpperCase() : '';
    if ((prefix && roll.startsWith(prefix)) || (prefix && reg.startsWith(prefix))) {
      regular.push(student);
    } else {
      addDrop.push(student);
    }
  });

  regular.sort((a, b) => getRollDigits(a.rollNo || a.registrationNo) - getRollDigits(b.rollNo || b.registrationNo));
  addDrop.sort((a, b) => (a.rollNo || a.registrationNo || '').localeCompare(b.rollNo || b.registrationNo || ''));

  const sortedStudents = [...regular, ...addDrop];
  const studentIds = sortedStudents.map((s) => s._id);

  const existingMarks = await LabMark.find({
    labroom: labroomId,
    student: { $in: studentIds },
  }).lean();

  res.status(200).json({
    status: 'success',
    data: {
      labroom: {
        _id: labroom._id,
        labName: labroom.labName,
        sectionPrefix: labroom.sectionPrefix,
        labTasks: labroom.labTasks || [],
        vivas: labroom.vivas || [],
        labTests: labroom.labTests || [],
        projects: labroom.projects || [],
        quizzes: (labroom.quizzes || []).sort((a, b) => {
          const na = Number((a.title || '').match(/(\d+)/)?.[1] || 0);
          const nb = Number((b.title || '').match(/(\d+)/)?.[1] || 0);
          return na - nb;
        }),
        assignments: labroom.assignments || [],
        presentations: labroom.presentations || [],
        labParticipation: labroom.labParticipation || [],
        problemSolving: labroom.problemSolving || [],
        homework: labroom.homework || [],
        specialMarks: labroom.specialMarks || [],
        finalProject: labroom.finalProject || [],
        labMids: labroom.labMids || [],
        labFinals: labroom.labFinals || [],
        labActivities: labroom.labActivities || [],
        labBehavior: labroom.labBehavior || [],
        labWorksheets: labroom.labWorksheets || [],
        troubleshooting: labroom.troubleshooting || [],
        sessionalActivities: labroom.sessionalActivities || [],
      },
      students: sortedStudents,
      existingMarks,
    },
  });
});

// =============================================================================
// 1.1 GET UNASSIGNED STUDENTS FOR A SPECIFIC LAB ITEM
// =============================================================================
exports.getUnassignedLabStudents = catchAsync(async (req, res, next) => {
  const { labroomId } = req.params;
  const { category, title } = req.query;

  if (!category || !title) {
    return next(new AppError('Category and item title are required!', 400));
  }

  const labroom = await Labroom.findById(labroomId)
    .populate('students', 'name rollNo registrationNo email personalNotificationEmail')
    .lean();

  if (!labroom) return next(new AppError('Labroom not found!', 404));

  const allStudents = labroom.students || [];
  const studentIds = allStudents.map(s => s._id);
  const markDocs = await LabMark.find({ labroom: labroomId, student: { $in: studentIds } }).lean();

  const gradedStudentIds = new Set();
  const cleanTitle = title.trim().toLowerCase();
  const standardKey = RESOLVE_LAB_CATEGORY(category);

  markDocs.forEach(doc => {
    const items = doc[standardKey] || [];
    if (Array.isArray(items)) {
      if (items.some(i => i.title && i.title.trim().toLowerCase() === cleanTitle)) {
        gradedStudentIds.add(doc.student.toString());
      }
    } else if (items && items.title && items.title.trim().toLowerCase() === cleanTitle) {
      gradedStudentIds.add(doc.student.toString());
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
// 1.2 GET PENDING GRADING ACTIVITIES & UNGRADED COUNTS
// =============================================================================
exports.getPendingLabActivities = catchAsync(async (req, res, next) => {
  const { labroomId } = req.params;

  const labroom = await Labroom.findById(labroomId).populate('students', '_id').lean();
  if (!labroom) return next(new AppError('Labroom not found!', 404));

  const totalStudentsCount = (labroom.students || []).length;
  if (totalStudentsCount === 0) {
    return res.status(200).json({ status: 'success', data: { pendingActivities: [] } });
  }

  const markDocs = await LabMark.find({ labroom: labroomId }).lean();
  const gradedCountMap = {};

  markDocs.forEach(doc => {
    const studentId = doc.student.toString();
    
    VALID_STANDARD_CATEGORIES.forEach(cat => {
      const itemsList = doc[cat];
      if (Array.isArray(itemsList)) {
        itemsList.forEach(item => {
          if (item.title) {
            const key = `${cat}:${item.title.trim().toLowerCase()}`;
            if (!gradedCountMap[key]) gradedCountMap[key] = new Set();
            if ((item.obtainedMarks !== undefined && item.obtainedMarks !== null) || item.isAbsent === true) {
              gradedCountMap[key].add(studentId);
            }
          }
        });
      } else if (itemsList && itemsList.title) {
        const key = `${cat}:${itemsList.title.trim().toLowerCase()}`;
        if (!gradedCountMap[key]) gradedCountMap[key] = new Set();
        if ((itemsList.obtainedMarks !== undefined && itemsList.obtainedMarks !== null) || itemsList.isAbsent === true) {
          gradedCountMap[key].add(studentId);
        }
      }
    });
  });

  const pendingActivities = [];

  VALID_STANDARD_CATEGORIES.forEach(catKey => {
    const items = labroom[catKey];
    if (Array.isArray(items)) {
      items.forEach(item => {
        const key = `${catKey}:${item.title.trim().toLowerCase()}`;
        const gradedSet = gradedCountMap[key] || new Set();
        const remainingCount = totalStudentsCount - gradedSet.size;

        if (remainingCount > 0) {
          pendingActivities.push({
            category: catKey,
            title: item.title,
            totalStudents: totalStudentsCount,
            gradedCount: gradedSet.size,
            remainingCount
          });
        }
      });
    } else if (items && items.title) {
      const key = `${catKey}:${items.title.trim().toLowerCase()}`;
      const gradedSet = gradedCountMap[key] || new Set();
      const remainingCount = totalStudentsCount - gradedSet.size;

      if (remainingCount > 0) {
        pendingActivities.push({
          category: catKey,
          title: items.title,
          totalStudents: totalStudentsCount,
          gradedCount: gradedSet.size,
          remainingCount
        });
      }
    }
  });

  res.status(200).json({
    status: 'success',
    data: { pendingActivities }
  });
});

// =============================================================================
// 1.3 GET LABROOM ANALYTICS, CLASS AVERAGES & SECURE RANKINGS
// =============================================================================
exports.getLabroomAnalytics = catchAsync(async (req, res, next) => {
  const { labroomId } = req.params;
  const userId = req.user._id;
  const userRole = req.user.role;

  const labroom = await Labroom.findById(labroomId)
    .populate('students', '_id rollNo registrationNo name')
    .populate('teacher', '_id')
    .populate('tas', '_id')
    .lean();

  if (!labroom) return next(new AppError('Labroom not found!', 404));

  const isInstructor = labroom.teacher && labroom.teacher._id.toString() === userId.toString();
  const isTa = labroom.tas && labroom.tas.some(ta => ta._id.toString() === userId.toString());
  const isStaffOrAdmin = userRole === 'ADMIN' || userRole === 'TEACHER' || isInstructor || isTa;

  let studentMark = null;
  if (!isStaffOrAdmin) {
    studentMark = await LabMark.findOne({ labroom: labroomId, student: userId })
      .populate('student', 'name rollNo registrationNo email personalNotificationEmail')
      .lean();

    if (!studentMark) {
      studentMark = {
        labroom: labroomId,
        student: userId,
        labTasks: [], vivas: [], labTests: [], projects: [], quizzes: [], assignments: [],
        presentations: [], labParticipation: [], problemSolving: [], homework: [], specialMarks: [],
        finalProject: [], labMids: [], labFinals: [],
        labActivities: [], labBehavior: [], labWorksheets: [], troubleshooting: []
      };
    }
  }

  const markDocs = await LabMark.find({ labroom: labroomId }).populate('student', 'name rollNo registrationNo').lean();
  const activeStudentIds = new Set((labroom.students || []).map(s => s._id.toString()));
  const validDocs = markDocs.filter(doc => doc.student && activeStudentIds.has(doc.student._id.toString()));

  if (validDocs.length === 0) {
    if (!isStaffOrAdmin) {
      return res.status(200).json({
        status: 'success',
        data: { isStaff: false, studentMark, rankings: [], classAverages: { overallLabPercentage: 0 } }
      });
    }
    return res.status(200).json({
      status: 'success',
      data: {
        isStaff: true,
        classAverages: { overallLabPercentage: 0 },
        rankings: []
      }
    });
  }

  let sumOverall = 0;
  let sumGradePoints = 0;

  const rankings = validDocs.map(doc => {
    // Weighted overall comes from the shared helper, which is the same code the
    // CSV export uses. Keeping one implementation is what guarantees a student's
    // exported "Overall %" matches their leaderboard percentage.
    const weighted = computeLabWeightedPercentage(labroom, doc);
    const { percentage, marksObtained, marksPossible, totalMarks, finalMarks, hasWeights, categoryPercentages } = weighted;

    // Flat per-category percentages for the leaderboard filters. Keys stay as
    // `<targetKey>Percentage` because the frontend reads exactly that shape.
    const catStats = {};
    VALID_STANDARD_CATEGORIES.forEach(k => {
      catStats[k + 'Percentage'] = categoryPercentages[k] !== undefined ? categoryPercentages[k] : 0;
    });

    sumOverall += percentage;

    // A lab is graded on the same scale as a classroom, so students see the same
    // letter and grade point they would get in the theory half.
    const graded = getGradeAndGpa(percentage);
    sumGradePoints += graded.gradePoint;

    // Current solid marks out of the lab's total, with a per-activity
    // breakdown. Uses the same weighted helper above so the headline marks and
    // the activity contributions always add up.
    const solid = computeLabSolidMarks(labroom, doc);

    return {
      student: doc.student,
      marksDoc: doc,
      percentage,
      overallPercentage: percentage,
      // Marks out of the room's allocated total, so the UI can show "35.00/50"
      // as well as the 70% that produced it.
      finalMarks,
      totalMarks,
      letterGrade: graded.grade,
      gradePoint: graded.gradePoint,
      isFailing: graded.isFailing,
      isWeighted: hasWeights,
      totalObtained: marksObtained,
      totalPossible: marksPossible,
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
      ...catStats
    };
  });

  rankings.sort((a, b) => b.percentage - a.percentage);

  const labTotal = Number(labroom?.totalMarks) > 0 ? Number(labroom.totalMarks) : 100;
  const classAverages = {
    overallLabPercentage: Number((sumOverall / validDocs.length).toFixed(2)),
    // Marks out of the lab's allocated total, e.g. "36.13/50". This used to repeat
    // the average percentage unchanged, so a 50-mark lab displayed "72.25/50" - a
    // score above the maximum. The percentage is now resolved against the total.
    overallMarks: Number(((sumOverall / validDocs.length) / 100 * labTotal).toFixed(2)),
    averageGradePoint: validDocs.length > 0 ? Number((sumGradePoints / validDocs.length).toFixed(2)) : 0,
    gradePointScale: '4.00',
    totalMarks: labTotal
  };

  // Persist the cached overall percentage. LabMark.studentLabPercentage existed
  // in the schema but was never assigned, so it always read back as 0 - which
  // made any consumer of the cached field disagree with the analytics endpoint.
  const percentageUpdates = rankings
    .filter((r) => {
      if (!r.marksDoc || !r.marksDoc._id) return false;
      // Analytics is a GET, and the leaderboard is re-fetched on every tab switch
      // and every poll. Writing a row whose value already matches turns a read
      // into N pointless writes, so only genuinely stale caches are refreshed.
      const cached = Number(r.marksDoc.studentLabPercentage);
      const cachedGp = Number(r.marksDoc.gradePoint);
      const cachedGrade = String(r.marksDoc.letterGrade || '');
      return !Number.isFinite(cached) || cached !== r.percentage
        || !Number.isFinite(cachedGp) || cachedGp !== r.gradePoint
        || cachedGrade !== r.letterGrade;
    })
    .map((r) => ({
      updateOne: {
        filter: { _id: r.marksDoc._id },
        // Grade and grade point ride along with the percentage so a consumer
        // reading only the cached fields still sees a consistent record.
        update: {
          $set: {
            studentLabPercentage: r.percentage,
            letterGrade: r.letterGrade,
            gradePoint: r.gradePoint,
            isFailing: r.isFailing
          }
        }
      }
    }));

  if (percentageUpdates.length > 0) {
    try {
      await LabMark.bulkWrite(percentageUpdates, { ordered: false });
    } catch (err) {
      // Never fail the analytics request over a cache refresh.
      console.warn('studentLabPercentage cache refresh failed:', err.message);
    }
  }

  // Per-category class averages (e.g. classAverages['labTasksPercentage'])
  VALID_STANDARD_CATEGORIES.forEach(targetKey => {
    let catSum = 0;
    rankings.forEach(r => {
      catSum += Number(r[targetKey + 'Percentage'] || 0);
    });
    classAverages[targetKey + 'Percentage'] = Number((catSum / rankings.length).toFixed(2));
  });

  const analyticsPayload = {
    status: 'success',
    data: {
      isStaff: isStaffOrAdmin,
      classAverages,
      rankings
    }
  };
  if (!isStaffOrAdmin) analyticsPayload.data.studentMark = studentMark;

  res.status(200).json(analyticsPayload);
});

// =============================================================================
// 1.4 EXPORT COMPLETE LAB RESULT SHEET AS XLSX WORKBOOK DOWNLOAD
// =============================================================================
exports.downloadLabExcelExport = catchAsync(async (req, res, next) => {
  const { labroomId } = req.params;

  const labroom = await Labroom.findById(labroomId)
    .populate('students', '_id rollNo registrationNo name')
    .lean();

  if (!labroom) return next(new AppError('Labroom not found!', 404));

  const markDocs = await LabMark.find({ labroom: labroomId }).populate('student', '_id rollNo registrationNo name').lean();
  const markDocMap = new Map(markDocs.map(m => [m.student?._id?.toString(), m]));

  const labTotal = Number(labroom.totalMarks) > 0 ? Number(labroom.totalMarks) : 100;

  // mode: "roster" = names/roll numbers only, "current" = only activities that
  // have marks entered, "final" = the full deep breakdown.
  const mode = String(req.query.mode || 'final').toLowerCase();
  const safeName = String(labroom.labName || 'Labroom').replace(/[^A-Za-z0-9 _-]/g, '').trim();

  const compareActivityTitles = (a, b) => String(a?.title ?? a ?? '').trim()
    .localeCompare(String(b?.title ?? b ?? '').trim(), undefined, { numeric: true, sensitivity: 'base' });

  // Only the activities the teacher actually configured get columns. Iterating
  // VALID_STANDARD_CATEGORIES instead meant every schema slot appeared in the sheet
  // whether or not the room used it, so a lab with two activities exported fourteen.
  const allActivities = ((labroom.sessionalActivities) || [])
    .map(act => {
      const targetKey = resolveCategoryKey(act.category);
      const weight = Number(act.allocatedMarks || 0);
      if (!targetKey || weight <= 0) return null;
      const raw = labroom[targetKey];
      const items = (Array.isArray(raw) ? raw : (raw && raw.title ? [raw] : []))
        .slice()
        .sort(compareActivityTitles);
      return { category: act.category, targetKey, weight, items };
    })
    .filter(Boolean);

  const students = labroom.students || [];
  const getStudentId = (s) => s.rollNo || s.registrationNo || '';

  // Roster mode needs nothing but the two identity columns.
  if (mode === 'roster') {
    const { regular, addDrop } = partitionRoster(students, labroom.sectionPrefix, getStudentId);
    const { roll: rollWidth, nameHalf, nameTotal } = computeXlsxWidths(
      [...regular, ...addDrop],
      getStudentId
    );
    const rows = [[
      { value: 'Roll / Reg No', style: 'header' },
      { value: 'Student Name', style: 'header', colSpan: 2 },
    ]];
    const emit = (list) => {
      list.forEach((st) => {
        rows.push({
          cells: [
            { value: st.rollNo || st.registrationNo || 'N/A', style: 'text' },
            { value: st.name || 'Unknown', style: 'name', colSpan: 2 },
          ],
          height: estimateTextRowHeight(st.name || 'Unknown', nameTotal),
        });
      });
    };
    emit(regular);
    if (addDrop.length > 0) {
      rows.push(null);
      emit(addDrop);
    }
    const workbook = buildXlsxWorkbook({
      sheetName: `${labroom.labName || 'Lab'} Roster`,
      columns: [
        { width: rollWidth },
        { width: nameHalf },
        { width: nameHalf },
      ],
      rows,
    });
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="${safeName}_Roster.xlsx"`);
    return res.status(200).send(workbook);
  }

  // "current" mode keeps only activities with marks actually entered, so a
  // part-finished term does not export a wall of empty zeros.
  const entriesFor = (doc, targetKey) => {
    const scores = doc[targetKey];
    return Array.isArray(scores) ? scores : (scores && scores.title ? [scores] : []);
  };
  const hasEntered = (targetKey) =>
    students.some((st) => entriesFor(markDocMap.get(st._id.toString()) || {}, targetKey).length > 0);
  const configuredActivities =
    mode === 'current' ? allActivities.filter((a) => hasEntered(a.targetKey)) : allActivities;

  const xlsxRows = [];
  const headerCells = [
    { value: 'Roll / Reg No', style: 'header' },
    { value: 'Student Name', style: 'header', colSpan: 2 },
  ];

  // Group 1: the raw marks behind every activity item.
  configuredActivities.forEach(({ category, items }) => {
    items.forEach(item => {
      headerCells.push({
        value: `${category}: ${item.title} (${item.totalMarks || 10})`,
        style: 'header',
      });
    });
  });
  headerCells.push({ value: '', style: 'header' });
  // Group 2: each activity resolved against its share of the lab total. A lab
  // activity's weight is a PERCENTAGE of the total, not marks, so its marks are
  // pct/100 * weight% * total.
  configuredActivities.forEach(({ category, weight }) => {
    headerCells.push(
      { value: `${category} %`, style: 'header' },
      { value: `${category} Marks (wt ${weight}% of ${labTotal})`, style: 'header' },
      { value: `${category} Wt`, style: 'header' }
    );
  });
  headerCells.push({ value: '', style: 'header' });
  // Group 3: the result.
  headerCells.push(
    { value: 'Total %', style: 'header' },
    { value: `Total Obtained (of ${labTotal})`, style: 'header' },
    { value: 'Grade', style: 'header' },
    { value: 'Grade Point', style: 'header' }
  );
  const totalColumns = headerCells.reduce((sum, cell) => sum + (cell.colSpan || 1), 0);
  xlsxRows.push(headerCells);

  // Resolves a percentage inside a weighted block into the marks it contributes,
  // mirroring marksFromPct on the classroom export. For a lab the weight is a
  // percentage of the room's total, so a 60% activity in a 50-mark lab is worth 30
  // marks and contributes 18 of them at 60%.
  const marksFromPct = (pct, weightPct) =>
    Number(((Number(pct || 0) / 100) * ((Number(weightPct) || 0) / 100) * labTotal).toFixed(2));

  // Regular students first in ascending identifier order, add/drop students last
  // behind a blank separator so the two groups are never read as one roster.
  const { regular, addDrop } = partitionRoster(students, labroom.sectionPrefix, getStudentId);
  const { roll: rollWidth, nameHalf, nameTotal } = computeXlsxWidths([...regular, ...addDrop], getStudentId);
  let hasBypassedRows = false;
  let hasAbsentRows = false;

  const emitRows = (list) => {
    list.forEach((st) => {
      const doc = markDocMap.get(st._id.toString()) || {};
      const identifier = st.rollNo || st.registrationNo || 'N/A';
      const rowData = [
        { value: identifier, style: 'text' },
        { value: st.name || 'Unknown', style: 'name', colSpan: 2 },
      ];

      configuredActivities.forEach(({ targetKey, items }) => {
        const entries = entriesFor(doc, targetKey);

        items.forEach(item => {
          const match = entries.find(
            s => s?.title?.trim().toLowerCase() === item.title?.trim().toLowerCase()
          );
          // Absent, bypassed and not-yet-graded are three different states and used
          // to all export as 0, so a sheet could not tell a real zero from an activity
          // that never happened or was never entered.
          if (!match) { rowData.push({ value: '', style: 'center' }); return; }
          const hasMark = match.obtainedMarks !== undefined
            && match.obtainedMarks !== null
            && String(match.obtainedMarks).trim() !== '';
          // VIVA-ADJUSTED/effective marks, not the raw score. The overall % further
          // down these rows is computed from the same figure, so exporting raw
          // marks here would print components that do not add up to the total.
          const actualMark = hasMark ? effectiveMarks(match) : '';
          if (match.isBypassed) {
            hasBypassedRows = true;
            // Whole-cell yellow fill marks the bypass; actual mark stays visible.
            rowData.push({ value: actualMark, style: 'bypass' });
            return;
          }
          if (match.isAbsent) {
            hasAbsentRows = true;
            // Absent marks show as 0 in a light red cell rather than text.
            rowData.push({ value: 0, style: 'absent' });
            return;
          }
          rowData.push({ value: actualMark, style: 'center' });
        });
      });

      rowData.push({ value: '', style: 'center' });

      // The exported "Overall %" must be the SAME weighted percentage the leaderboard
      // shows. This used to pool raw marks across every activity
      // (totalObtAll / totalPossAll), which ignores the teacher's allocated weights
      // entirely - so the sheet reported something closer to the sessional mark
      // distribution and disagreed with the app's own overall.
      const weighted = computeLabWeightedPercentage(labroom, doc);

      // Group 2 values: each configured activity's own percentage and the marks it
      // contributes. categoryPercentages comes from the same helper that produced the
      // overall figure, so the columns always reconcile with the total below them.
      configuredActivities.forEach(({ targetKey, weight }) => {
        const catPct = Number(weighted.categoryPercentages[targetKey] || 0);
        rowData.push(
          { value: `${catPct.toFixed(2)}%`, style: 'center' },
          { value: marksFromPct(catPct, weight).toFixed(2), style: 'center' },
          { value: `${weight}%`, style: 'center' }
        );
      });

      rowData.push({ value: '', style: 'center' });

      // Group 3: the result. Grade and grade point come from the shared scale, so the
      // sheet matches the app's leaderboard and the stored transcript. The old
      // hand-written thresholds here used A+/A/B+ and had no grade points.
      const graded = getGradeAndGpa(weighted.percentage);
      rowData.push(
        { value: `${weighted.percentage.toFixed(2)}%`, style: 'center' },
        { value: weighted.finalMarks.toFixed(2), style: 'center' },
        { value: graded.grade, style: 'center' },
        { value: graded.gradePoint.toFixed(2), style: 'center' }
      );
      xlsxRows.push({
        cells: rowData,
        height: estimateTextRowHeight(st.name || 'Unknown', nameTotal),
      });
    });
  };

  emitRows(regular);
  if (addDrop.length > 0) {
    xlsxRows.push(null);
    emitRows(addDrop);
  }
  if (hasBypassedRows || hasAbsentRows) {
    const legendParts = [];
    if (hasBypassedRows) {
      legendParts.push('Yellow cells are bypassed for that student (excluded from totals; actual marks retained).');
    }
    if (hasAbsentRows) {
      legendParts.push('Light red cells are absent (shown as 0).');
    }
    xlsxRows.push(null);
    xlsxRows.push([{
      value: `Legend: ${legendParts.join(' ')}`,
      style: 'legend',
      colSpan: totalColumns,
    }]);
  }

  const columns = [
    { width: rollWidth },
    { width: nameHalf },
    { width: nameHalf },
    ...configuredActivities.flatMap(({ items }) => items.map(() => ({ width: 18 }))),
    { width: 3 },
    ...configuredActivities.flatMap(() => [
      { width: 14 },
      { width: 20 },
      { width: 11 },
    ]),
    { width: 3 },
    { width: 12 },
    { width: 16 },
    { width: 9 },
    { width: 11 },
  ];
  const suffix = mode === 'current' ? 'Current_Results' : 'Results';
  const workbook = buildXlsxWorkbook({
    sheetName: `${safeName}_${suffix}`,
    columns,
    rows: xlsxRows,
  });
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', `attachment; filename="${safeName}_${suffix}.xlsx"`);
  return res.status(200).send(workbook);
});

// =============================================================================
// 2. BATCH SUBMIT LAB MARKS (Targeted Notifications & File Attachments)
// =============================================================================
exports.batchSubmitLabMarks = catchAsync(async (req, res, next) => {
  const { labroomId, category, title, totalMarks, marksData, hasViva } = req.body;

  if (!labroomId || totalMarks === undefined || !Array.isArray(marksData) || marksData.length === 0) {
    return next(new AppError('Labroom ID, Total Marks (>0), and Marks Data array are required!', 400));
  }

  const parsedTotal = Number(totalMarks);
  if (isNaN(parsedTotal) || parsedTotal <= 0) {
    return next(new AppError('Total marks must be valid and greater than 0!', 400));
  }

  // Omitted `hasViva` means OFF, not "keep whatever was there". The sheet always
  // sends the toggle's current value, so an absent flag can only be an older
  // client - and the safe reading for those is the pre-viva behaviour, which is
  // also what every already-graded lab activity keeps.
  const vivaEnabled = hasViva === true || hasViva === 'true';

  // Referenced grading (optional, lab)
  const refGradingInput = req.body.refGrading && typeof req.body.refGrading === 'object' ? req.body.refGrading : null;
  const refGradingEnabled = Boolean(refGradingInput && refGradingInput.enabled);
  const normalizeRefs = (refs) => (Array.isArray(refs) ? refs : []).map((r) => {
    const catRaw = String(r.category || r.categoryKey || '').trim();
    const catKey = RESOLVE_LAB_CATEGORY(catRaw) || catRaw.toLowerCase().replace(/[^a-z0-9]/g, '');
    return { categoryKey: catKey, categoryLabel: String(r.categoryLabel || catRaw || catKey).trim(), itemTitle: String(r.title || r.itemTitle || '').trim(), weightage: Math.max(0, Math.min(100, Number(r.weightage) || 0)), isFuture: Boolean(r.isFuture) };
  }).filter((r) => r.itemTitle && r.categoryKey);
  const gradingRefs = refGradingEnabled ? normalizeRefs(refGradingInput.refs) : [];
  const refSum = gradingRefs.reduce((s,r)=>s + (Number(r.weightage)||0), 0);
  if (refGradingEnabled) {
    if (gradingRefs.length === 0) return next(new AppError('Add at least one reference, or turn off referencing grading.', 400));
    if (refSum > 100) return next(new AppError('Reference weightage cannot exceed 100%.', 400));
  }
  const ownWeightage = refGradingEnabled ? Math.max(0, 100 - refSum) : 100;


  const standardKey = RESOLVE_LAB_CATEGORY(category || '');
  let cleanTitle = (title || '').trim();

  if (!cleanTitle) {
    cleanTitle = `Lab Item Entry`;
  }

  // The title the client loaded the sheet under. When the teacher renames an
  // activity this lets us move the existing definition and rows to the new title
  // instead of leaving them behind as orphans that look like ungraded students.
  const rawOriginalTitle = typeof req.body.originalTitle === 'string' ? req.body.originalTitle.trim() : '';
  const originalTitle = rawOriginalTitle && !/^[0-9a-fA-F]{24}$/.test(rawOriginalTitle) ? rawOriginalTitle : '';

  const labroom = await Labroom.findById(labroomId);
  if (!labroom) return next(new AppError('Labroom not found!', 404));

  // The room-side definition carries hasViva so the marksheet can render the
  // viva column from the moment the activity is opened, before any marks exist.
  if (['labMids', 'labFinals', 'finalProject'].includes(standardKey)) {
    labroom[standardKey] = [{ title: cleanTitle, totalMarks: parsedTotal, hasViva: vivaEnabled, refGradingEnabled, ownWeightage, gradingRefs }];
  } else {
    if (!Array.isArray(labroom[standardKey])) labroom[standardKey] = [];
    let exists = labroom[standardKey].find(i => i.title.toLowerCase() === cleanTitle.toLowerCase());
    // Rename support: adopt and rename the definition still under its old title
    // instead of appending a duplicate.
    if (!exists && originalTitle && originalTitle.toLowerCase() !== cleanTitle.toLowerCase()) {
      exists = labroom[standardKey].find(i => i.title.toLowerCase() === originalTitle.toLowerCase());
      if (exists) exists.title = cleanTitle;
    }
    if (exists) {
      exists.totalMarks = parsedTotal;
      exists.hasViva = vivaEnabled;
      exists.refGradingEnabled = refGradingEnabled;
      exists.ownWeightage = ownWeightage;
      exists.gradingRefs = gradingRefs;
    } else {
      labroom[standardKey].push({ title: cleanTitle, totalMarks: parsedTotal, hasViva: vivaEnabled, refGradingEnabled, ownWeightage, gradingRefs });
    }
  }
  await labroom.save();

  // Labroom activities are seeded with ungraded placeholder rows when they are
  // created. Only a save that turns an activity with no graded rows into graded
  // marks is a new activity event; updates (CompleteMarksSheet, re-saves, viva
  // edits, renames) must never re-trigger auto attendance.
  const isNewActivity = !(await hasExistingGradedActivity({
    roomType: 'LABROOM',
    roomId: labroomId,
    categoryKey: standardKey,
    titles: [cleanTitle, originalTitle].filter(Boolean),
  }));

  const replacedFileIds = [];

  const pickOwnSource = (entry) => (
    refGradingEnabled && entry.ownObtainedMarks !== undefined && entry.ownObtainedMarks !== null && String(entry.ownObtainedMarks).trim() !== ''
      ? entry.ownObtainedMarks
      : entry.obtainedMarks
  );

  const validEntries = marksData.map(item => ({
    studentId: item.studentId || item.student || item._id,
    obtainedMarks: item.obtainedMarks !== undefined ? item.obtainedMarks : (item.marks !== undefined ? item.marks : item.score),
    ownObtainedMarks: item.ownObtainedMarks,
    bypassedRefMode: item.bypassedRefMode,
    isAbsent: Boolean(item.isAbsent),
    isBypassed: Boolean(item.isBypassed),
    vivaMarks: item.vivaMarks,
    file: item.file || {}
  })).filter(item => {
    if (!item.studentId) return false;
    const rawVal = pickOwnSource(item);
    const parsed = parseMarkInput(rawVal);
    if (item.isAbsent || parsed.absent) return true;
    if (item.isBypassed) return true;
    // -99 / blank is the UI sentinel for "ungraded" - never persist it as a real mark.
    if (parsed.ungraded) return false;
    if (!parsed.valid) return false;
    return parsed.hasValue || parsed.bypass;
  });

  if (validEntries.length === 0) {
    return next(new AppError('No valid student marks were provided for submission.', 400));
  }

  // A viva-gated activity needs a viva score on every graded row. Rejecting the
  // whole batch is deliberate: silently defaulting a missing viva would either
  // silently zero a student or silently grant full marks, and both are worse than
  // asking the teacher to fill in the highlighted boxes. Absent and bypassed rows
  // are exempt - there is nothing to multiply.
  if (vivaEnabled) {
    const missingViva = validEntries.filter((e) => {
      if (e.isAbsent) return false;
      const parsed = parseMarkInput(pickOwnSource(e));
      if (parsed.absent || e.isBypassed || parsed.bypass) return false;
      return normalizeVivaScore(e.vivaMarks) === null;
    });
    if (missingViva.length > 0) {
      return res.status(400).json({
        status: 'fail',
        message: `Viva is ON for this activity, so every graded student needs a viva score out of ${VIVA_MAX}. ${missingViva.length} row(s) are missing one.`,
        data: { missingCount: missingViva.length, studentIds: missingViva.map(e => e.studentId) }
      });
    }
  }

  const studentIds = validEntries.map(e => e.studentId);
  const students = await User.find({ _id: { $in: studentIds } }).lean();
  const studentMap = new Map(students.map(s => [s._id.toString(), s]));

  const existingDocs = await LabMark.find({ labroom: labroomId, student: { $in: studentIds } });
  const docMap = new Map(existingDocs.map(d => [d.student.toString(), d]));
  const docsToSave = [];
  const emailList = [];
  const successfullyGradedStudentIds = [];
  // Mirrored grades for the linked classroom/labroom, when the teacher confirmed
  // "add marks in the linked room" while creating this activity.
  const syncLinkedRequested = req.body.syncLinked === true || req.body.syncLinked === 'true';
  const linkedMarks = [];

  let refDocsByStudent = new Map();
  if (refGradingEnabled && gradingRefs.length > 0) {
    const refDocs = await LabMark.find({ labroom: labroomId }).lean();
    refDocs.forEach((d) => refDocsByStudent.set(String(d.student), d));
  }

  for (const entry of validEntries) {
    const studentIdStr = entry.studentId.toString();
    const ownSource = pickOwnSource(entry);
    const rawVal = String(ownSource ?? '').trim();
    const parsedInput = parseMarkInput(rawVal);
    const isAbsent = Boolean(entry.isAbsent) || parsedInput.absent;
    const isBypass = !isAbsent && (parsedInput.bypass || Boolean(entry.isBypassed));
    if (!isAbsent && !isBypass && !parsedInput.valid) {
      continue;
    }

    let markDoc = docMap.get(studentIdStr);
    let marksChanged = !markDoc;

    // Viva scores are sticky. Switching the multiplier off (or an absent/bypass
    // row sending a blank) must never erase a score that was already recorded:
    // a blank incoming value falls back to what this row already stores, so
    // flipping the gate back on restores every previous viva instead of blank
    // boxes. The score is stored either way - it only APPLIES while hasViva is on.
    let storedViva = null;
    let storedItem = null;
    if (markDoc) {
      const storedItems = markDoc[standardKey];
      const storedList = Array.isArray(storedItems) ? storedItems : (storedItems ? [storedItems] : []);
      storedItem = storedList.find(i => i.title && i.title.toLowerCase() === cleanTitle.toLowerCase()) ||
        (originalTitle && originalTitle.toLowerCase() !== cleanTitle.toLowerCase()
          ? storedList.find(i => i.title && i.title.toLowerCase() === originalTitle.toLowerCase())
          : null);
      if (storedItem) storedViva = normalizeVivaScore(storedItem.vivaMarks);
    }
    const incomingViva = normalizeVivaScore(entry.vivaMarks);
    const parsedViva = incomingViva !== null ? incomingViva : storedViva;
    // Per-student choice for bypassed source references; an omitted value from
    // an older client keeps whatever this row already had.
    const bypassedRefMode = normalizeBypassedRefMode(entry.bypassedRefMode, storedItem?.bypassedRefMode);

    // A bypassed row keeps its actual marks: "4.5 B" carries 4.5, a bare "B"
    // falls back to whatever score is already stored for this student.
    const existingOwn = storedItem
      ? (refGradingEnabled && storedItem.ownObtainedMarks !== undefined && storedItem.ownObtainedMarks !== null
          ? Math.max(0, Number(storedItem.ownObtainedMarks) || 0)
          : Math.max(0, Number(storedItem.obtainedMarks) || 0))
      : 0;
    const ownParsedObtained = isAbsent
      ? 0
      : (parsedInput.hasValue
          ? Math.max(0, parsedInput.value)
          : (isBypass ? existingOwn : 0));
    const fileData = entry.file && typeof entry.file === 'object' && (entry.file.url || entry.file.public_id) ? entry.file : null;

    // Bypass is capped per student per category, enforced here so the cap holds
    // regardless of what the client sends (a TA cannot bypass the UI to exceed it).
    if (isBypass) {
      const verdict = canBypass(labroom, markDoc, standardKey, cleanTitle);
      if (!verdict.allowed) {
        return res.status(400).json({
          status: 'fail',
          message: verdict.message,
          data: {
            limit: verdict.limit,
            used: verdict.used,
            category: standardKey,
            studentId: entry.studentId,
            studentName: studentMap.get(studentIdStr)?.name || 'Unknown'
          }
        });
      }
    }

    let refFinalObtained = null;
    let refBreakdownComputed = [];
    if (refGradingEnabled) {
      const refMarkDoc = refDocsByStudent.get(studentIdStr);
      const computed = computeReferencedMarks({ ownMarks: ownParsedObtained, ownTotal: parsedTotal, isAbsent, isBypassed: isBypass, refs: gradingRefs, refMarkDoc, vivaMarks: parsedViva, hasViva: vivaEnabled, ownWeightage, bypassedRefMode });
      refFinalObtained = Math.min(computed.finalObtained, parsedTotal);
      refBreakdownComputed = computed.breakdown || [];
    }
    const parsedObtained = (refGradingEnabled && refFinalObtained !== null) ? refFinalObtained : ownParsedObtained;

    if (markDoc) {
      const existingItems = markDoc[standardKey];
      const mcList = Array.isArray(existingItems) ? existingItems : (existingItems ? [existingItems] : []);
      let existingItem = mcList.find(i => i.title && i.title.toLowerCase() === cleanTitle.toLowerCase());
      if (!existingItem && originalTitle && originalTitle.toLowerCase() !== cleanTitle.toLowerCase()) {
        existingItem = mcList.find(i => i.title && i.title.toLowerCase() === originalTitle.toLowerCase()) || null;
      }

      if (!existingItem) {
        marksChanged = true;
      } else {
        const oldObtained = Number(existingItem.obtainedMarks) || 0;
        const oldAbsent = existingItem.isAbsent === true;
        const oldBypassed = existingItem.isBypassed === true;
        const oldTotal = Number(existingItem.totalMarks) || 0;
        const oldVivaEnabled = existingItem.hasViva === true;
        const oldViva = normalizeVivaScore(existingItem.vivaMarks);
        marksChanged = oldObtained !== parsedObtained || oldAbsent !== isAbsent ||
                       oldBypassed !== isBypass || oldTotal !== parsedTotal ||
                       oldVivaEnabled !== vivaEnabled || oldViva !== parsedViva ||
                       (refGradingEnabled && normalizeBypassedRefMode(existingItem.bypassedRefMode) !== bypassedRefMode);
      }
    }

    if (!markDoc) {
      markDoc = new LabMark({
        labroom: labroomId,
        student: entry.studentId,
        labTasks: [], vivas: [], labTests: [], projects: [], quizzes: [], assignments: [],
        presentations: [], labParticipation: [], problemSolving: [], homework: [], specialMarks: [],
        finalProject: [], labMids: [], labFinals: [],
        labActivities: [], labBehavior: [], labWorksheets: [], troubleshooting: [],
        createdBy: req.user._id,
        createdByName: req.user.name || '',
      });
    }
    markDoc.lastUpdatedBy = req.user._id;
    markDoc.lastUpdatedByName = req.user.name || '';

    // Reaching here means a real value was submitted: a number (including 0), "A",
    // or "B". The -99/empty ungraded sentinel was already filtered out above, so
    // mark the row graded - this is what keeps a legitimate 0 score from being
    // re-read as "ungraded" later.
    // vivaAdjustedMarks is computed HERE rather than trusted from the client, and
    // it is stored alongside the raw score so the sheet can show both "scored 80"
    // and "viva 0 means that counts as 0".
    const existingRowForFile = ['labMids', 'labFinals', 'finalProject'].includes(standardKey)
      ? markDoc?.[standardKey]?.[0]
      : (markDoc?.[standardKey] || []).find(i => i.title.toLowerCase() === cleanTitle.toLowerCase()) ||
        (originalTitle ? (markDoc?.[standardKey] || []).find(i => i.title.toLowerCase() === originalTitle.toLowerCase()) : null);

    const itemPayload = withVivaAdjusted({
      title: cleanTitle,
      totalMarks: parsedTotal,
      obtainedMarks: parsedObtained,
      ownObtainedMarks: refGradingEnabled ? ownParsedObtained : undefined,
      refGradingEnabled,
      bypassedRefMode: refGradingEnabled ? bypassedRefMode : DEFAULT_BYPASSED_REF_MODE,
      gradingRefs: refGradingEnabled ? gradingRefs : [],
      ownWeightage: refGradingEnabled ? ownWeightage : 100,
      refBreakdown: refGradingEnabled ? refBreakdownComputed : [],
      hasViva: vivaEnabled,
      vivaMarks: parsedViva,
      isGraded: true,
      isAbsent,
      isBypassed: isBypass,
      file: fileData || existingRowForFile?.file || { url: '', public_id: '', fileType: '', fileName: '' },
      createdBy: existingRowForFile?.createdBy || req.user._id,
      createdByName: existingRowForFile?.createdByName || req.user.name || '',
      lastUpdatedBy: req.user._id,
      lastUpdatedByName: req.user.name || '',
    });

    if (fileData) {
      replacedFileIds.push(...publicIdsFromAttachment(existingRowForFile?.file));
    }

    if (['labMids', 'labFinals', 'finalProject'].includes(standardKey)) {
      markDoc[standardKey] = [itemPayload];
    } else {
      if (!Array.isArray(markDoc[standardKey])) markDoc[standardKey] = [];
      let idx = markDoc[standardKey].findIndex(i => i.title.toLowerCase() === cleanTitle.toLowerCase());
      if (idx === -1 && originalTitle && originalTitle.toLowerCase() !== cleanTitle.toLowerCase()) {
        idx = markDoc[standardKey].findIndex(i => i.title.toLowerCase() === originalTitle.toLowerCase());
        if (idx > -1) markDoc[standardKey][idx].title = cleanTitle;
      }
      if (idx > -1) {
        markDoc[standardKey][idx] = { ...markDoc[standardKey][idx], ...itemPayload };
      } else {
        markDoc[standardKey].push(itemPayload);
      }
    }

    docsToSave.push(markDoc);

    if (syncLinkedRequested) {
      linkedMarks.push({
        studentId: entry.studentId,
        obtainedMarks: parsedObtained,
        isAbsent,
        isBypassed: isBypass,
      });
    }

    // Only notify students whose grade actually changed (avoids duplicate emails
    // when the same marksheet is re-submitted or ungraded entries are added).
    if (!marksChanged) continue;

    successfullyGradedStudentIds.push(studentIdStr);

    const studentUser = studentMap.get(studentIdStr);
    if (studentUser) {
      const email = studentUser.personalNotificationEmail || studentUser.email;
      if (email && !email.includes('@temp.pucit.edu.pk')) {
        emailList.push({
          email,
          evaluationTitle: cleanTitle,
          absentFlag: isAbsent,
          bypassFlag: isBypass,
          parsedObtained,
          parsedTotal,
          parsedViva,
          vivaApplied: vivaEnabled,
        });
      }
    }
  }

  docsToSave.forEach((doc) => refreshLabDocGrade(labroom, doc));
  await Promise.all(docsToSave.map(d => d.save()));
  if (replacedFileIds.length) {
    const stillReferenced = docsToSave.flatMap((doc) => publicIdsFromMarkDoc(doc));
    await safeDestroyPublicIds(replacedFileIds, stillReferenced);
  }

  let linkedSummary = null;
  let linkedError = null;
  if (originalTitle && originalTitle.toLowerCase() !== cleanTitle.toLowerCase()) {
    try {
      await renamePairTitle({
        roomType: 'LABROOM',
        room: labroom,
        categoryKey: standardKey,
        oldTitle: originalTitle,
        newTitle: cleanTitle,
      });
    } catch (err) {
      console.warn('Linked-room pair rename (lab) failed:', err.message);
    }
  }
  if (syncLinkedRequested && linkedMarks.length) {
    try {
      linkedSummary = await syncMarksToLinked({
        roomType: 'LABROOM',
        room: labroom,
        categoryKey: standardKey,
        title: cleanTitle,
        marksData: linkedMarks,
        actor: req.user,
        totalMarks: parsedTotal,
      });
    } catch (err) {
      linkedError = err.message;
      console.warn('Linked-room mark sync (lab) failed:', err.message);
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
    const clearedDocs = await LabMark.find({
      labroom: labroomId,
      student: { $in: excludedIds },
    }).lean();
    const clearedIds = publicIdsFromMarkRows(clearedDocs.flatMap((doc) =>
      (doc[standardKey] || []).filter((row) => row.title?.trim().toLowerCase() === cleanTitle.toLowerCase())
    ));
    const escapedClearedTitle = cleanTitle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    await LabMark.updateMany(
      { labroom: labroomId, student: { $in: excludedIds }, [standardKey]: { $elemMatch: { title: { $regex: `^${escapedClearedTitle}$`, $options: 'i' } } } },
      { $pull: { [standardKey]: { title: { $regex: `^${escapedClearedTitle}$`, $options: 'i' } } } }
    );
    if (clearedIds.length) await safeDestroyPublicIds(clearedIds);

    if (syncLinkedRequested) {
      try {
        await clearSyncedFromLinked({
          roomType: 'LABROOM',
          room: labroom,
          categoryKey: standardKey,
          title: cleanTitle,
          studentIds: excludedIds,
        });
      } catch (err) {
        console.warn('Linked-room clear (lab) failed:', err.message);
      }
    }
  }

  const roomLabel = linkedSummary
    ? `${labroom.labName}–${linkedSummary.peerName}`
    : labroom.labName;

  await Promise.all(
    emailList.map(async (m) => {
      try {
        const title = m.evaluationTitle;
        const bodyText = m.absentFlag
          ? `You were marked <strong>ABSENT ('A')</strong> for <strong>${title}</strong> in <strong>${roomLabel}</strong>.`
          : m.bypassFlag
            ? `<strong>${title}</strong> in <strong>${roomLabel}</strong> was marked as bypassed ('B') and is excluded from your grade.`
            : `Your grade for <strong>${title}</strong> in <strong>${roomLabel}</strong> has been uploaded.`;
        const details = [
          { label: 'Evaluation', value: title },
          { label: 'Score', value: m.absentFlag
              ? `Absent (0 / ${m.parsedTotal})`
              : m.bypassFlag
                ? 'Bypassed (excluded from grade)'
                : `${m.parsedObtained} / ${m.parsedTotal}` },
          // The viva and its effect are both surfaced so a student can see WHY
          // their marks changed rather than finding a lower number with no reason.
          // Absent/bypassed rows never show one even with a stored score.
          ...(m.vivaApplied && !m.absentFlag && !m.bypassFlag && m.parsedViva !== null
            ? [
                { label: 'Viva (out of 10)', value: `${m.parsedViva}` },
                { label: 'Marks after viva', value: `${applyVivaMultiplier(m.parsedObtained, m.parsedViva)} / ${m.parsedTotal}` }
              ]
            : []),
          { label: 'Graded By', value: formatActor(req.user) }
        ];
        await sendStyledEmail({
          to: m.email,
          subject: linkedSummary
            ? `Marks Uploaded: ${title} (Classroom–Labroom)`
            : `Lab Marks Uploaded: ${title}`,
          title,
          bodyText,
          details
        });
      } catch (err) {
        console.warn('Email dispatch failed:', err.message);
      }
    })
  );

  if (isNewActivity) {
    try {
      await syncAutoAttendanceForRoom({ roomType: 'LABROOM', room: labroom, categoryKey: standardKey, itemTitle: cleanTitle, actor: req.user, referenceDate: new Date(), isNewActivity: true });
    } catch (e) { console.warn('Auto attendance sync failed:', e.message); }
  }

  // Mirrored marks land in the peer classroom, so a first upload of a new peer
  // activity may need its own auto-attendance sync; updates never do.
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
    await recalcDependentRefs({ model: LabMark, roomField: 'labroom', roomId: labroomId, sourceCategoryKey: standardKey, sourceTitle: cleanTitle, beforeSave: (doc) => refreshLabDocGrade(labroom, doc) });
  } catch (e) { console.warn('Ref recalc (labroom) failed:', e.message); }

  res.status(200).json({
    status: 'success',
    message: `Successfully recorded grades for ${successfullyGradedStudentIds.length} student(s)!`,
    linked: linkedSummary ? { peerName: linkedSummary.peerName, count: linkedSummary.count, skippedNonMembers: linkedSummary.skippedNonMembers || 0 } : null,
    // Surfaced instead of silently swallowed so the UI can warn about drift.
    linkedError,
  });
});

// =============================================================================
// 3. UPDATE SINGLE STUDENT ITEM MARK (With File Attachment Support)
// =============================================================================
exports.updateSingleStudentLabMark = catchAsync(async (req, res, next) => {
  const { labroomId, studentId, category, itemTitle, obtainedMarks, totalMarks, file, vivaMarks, hasViva } = req.body;

  if (!labroomId || !studentId || !category || !itemTitle) {
    return next(new AppError('Labroom ID, Student ID, category, and item title are required!', 400));
  }

  const [labroom, student] = await Promise.all([
    Labroom.findById(labroomId),
    User.findById(studentId).select('name email personalNotificationEmail')
  ]);

  if (!labroom) return next(new AppError('Labroom not found!', 404));
  if (!student) return next(new AppError('Student not found!', 404));

  let markDoc = await LabMark.findOne({ labroom: labroomId, student: studentId });
  if (!markDoc) {
    markDoc = new LabMark({
      labroom: labroomId,
      student: studentId,
      labTasks: [], vivas: [], labTests: [], projects: [], quizzes: [], assignments: [],
      presentations: [], labParticipation: [], problemSolving: [], homework: [], specialMarks: [],
      finalProject: [], labMids: [], labFinals: [],
      labActivities: [], labBehavior: [], labWorksheets: [], troubleshooting: [],
      createdBy: req.user._id,
      createdByName: req.user.name || '',
    });
  }
  markDoc.lastUpdatedBy = req.user._id;
  markDoc.lastUpdatedByName = req.user.name || '';

  const standardKey = RESOLVE_LAB_CATEGORY(category);
  const cleanTitle = itemTitle.trim();

  const currentTotal = totalMarks !== undefined ? Number(totalMarks) : 10;

  // Only notify the student when their grade actually changes.
  const existingItems = markDoc[standardKey];
  const existingItem = Array.isArray(existingItems)
    ? existingItems.find(i => i.title && i.title.toLowerCase() === cleanTitle.toLowerCase())
    : (existingItems && existingItems.title && existingItems.title.toLowerCase() === cleanTitle.toLowerCase() ? existingItems : null);

  const rawVal = obtainedMarks !== undefined
    ? String(obtainedMarks).trim()
    : (existingItem ? String(existingItem.obtainedMarks ?? 0).trim() : '');
  const parsedInput = parseMarkInput(rawVal);
  const isAbsent = Boolean(req.body.isAbsent) || parsedInput.absent;
  const isBypass = !isAbsent && (parsedInput.bypass || Boolean(req.body.isBypassed));
  if (!isAbsent && !parsedInput.valid) {
    return next(new AppError('Obtained marks must be a number, "A", or a bypass such as "4.5 B".', 400));
  }
  const existingOwn = existingItem ? Math.max(0, Number(existingItem.obtainedMarks) || 0) : 0;
  const currentObtained = isAbsent
    ? 0
    : (parsedInput.hasValue
        ? Math.max(0, parsedInput.value)
        : (isBypass ? existingOwn : (obtainedMarks !== undefined ? 0 : existingOwn)));
  const fileData = file && typeof file === 'object' && (file.url || file.public_id) ? file : null;

  // Single-row edit falls back to whatever the row already had, so nudging one
  // student's score does not blank their viva - and a blank (or a gate that is
  // switched off) never erases a stored score either, so re-enabling the
  // multiplier restores the previous values.
  const singleVivaEnabled = hasViva === undefined
    ? Boolean(existingItem && existingItem.hasViva)
    : (hasViva === true || hasViva === 'true');
  const incomingVivaBlank = vivaMarks === undefined || vivaMarks === null ||
    String(vivaMarks).trim() === '';
  const singleViva = normalizeVivaScore(
    incomingVivaBlank ? (existingItem ? existingItem.vivaMarks : null) : vivaMarks
  );
  if (singleVivaEnabled && !isAbsent && !isBypass && singleViva === null) {
    return next(new AppError(`Viva is ON for this activity, so a viva score out of ${VIVA_MAX} is required.`, 400));
  }

  if (isBypass) {
    const verdict = canBypass(labroom, markDoc, standardKey, cleanTitle);
    if (!verdict.allowed) return next(new AppError(verdict.message, 400));
  }

  let marksChanged = !existingItem;
  if (existingItem) {
    const oldObtained = Number(existingItem.obtainedMarks) || 0;
    const oldAbsent = existingItem.isAbsent === true;
    const oldBypassed = existingItem.isBypassed === true;
    const oldTotal = Number(existingItem.totalMarks) || 0;
    const oldVivaEnabled = existingItem.hasViva === true;
    const oldViva = normalizeVivaScore(existingItem.vivaMarks);
    marksChanged = oldObtained !== currentObtained || oldAbsent !== isAbsent ||
                   oldBypassed !== isBypass || oldTotal !== currentTotal ||
                   oldVivaEnabled !== singleVivaEnabled || oldViva !== singleViva;
  }

  // Same reasoning as the bulk path: a submitted value means graded, so a real 0
  // is preserved as a 0 on reload instead of being normalised to ungraded.
  const itemPayload = withVivaAdjusted({
    title: cleanTitle,
    totalMarks: currentTotal,
    obtainedMarks: currentObtained,
    hasViva: singleVivaEnabled,
    vivaMarks: singleViva,
    isGraded: true,
    isAbsent,
    isBypassed: isBypass,
    file: fileData || existingItem?.file || { url: '', public_id: '', fileType: '', fileName: '' },
    createdBy: existingItem?.createdBy || req.user._id,
    createdByName: existingItem?.createdByName || req.user.name || '',
    lastUpdatedBy: req.user._id,
    lastUpdatedByName: req.user.name || '',
  });

  const oldIds = fileData ? publicIdsFromAttachment(
    ['labMids', 'labFinals', 'finalProject'].includes(standardKey)
      ? markDoc[standardKey]?.[0]?.file
      : (markDoc[standardKey] || []).find(i => i.title.toLowerCase() === cleanTitle.toLowerCase())?.file
  ) : [];

  if (['labMids', 'labFinals', 'finalProject'].includes(standardKey)) {
    markDoc[standardKey] = [itemPayload];
  } else {
    if (!Array.isArray(markDoc[standardKey])) markDoc[standardKey] = [];
    const idx = markDoc[standardKey].findIndex(i => i.title.toLowerCase() === cleanTitle.toLowerCase());
    if (idx > -1) {
      markDoc[standardKey][idx] = { ...markDoc[standardKey][idx], ...itemPayload };
    } else {
      markDoc[standardKey].push(itemPayload);
    }
  }

  refreshLabDocGrade(labroom, markDoc);
  await markDoc.save();
  if (oldIds.length) await safeDestroyPublicIds(oldIds, publicIdsFromMarkDoc(markDoc));

  try {
    await recalcDependentRefs({
      model: LabMark,
      roomField: 'labroom',
      roomId: labroomId,
      sourceCategoryKey: standardKey,
      sourceTitle: cleanTitle,
      beforeSave: (doc) => refreshLabDocGrade(labroom, doc)
    });
  } catch (e) { console.warn('Ref recalc (labroom single) failed:', e.message); }

  const studentEmail = student.personalNotificationEmail || student.email;
  if (marksChanged && studentEmail && !studentEmail.includes('@temp.pucit.edu.pk')) {
    try {
      await sendStyledEmail({
        to: studentEmail,
        subject: `Lab Mark Updated: ${cleanTitle}`,
        title: `Grade Update: ${cleanTitle}`,
        bodyText: isAbsent
          ? `You were marked absent for <strong>${cleanTitle}</strong> in lab <strong>${labroom.labName}</strong>.`
          : isBypass
            ? `<strong>${cleanTitle}</strong> in lab <strong>${labroom.labName}</strong> is now bypassed and excluded from your grade.`
            : `Your lab grade for <strong>${cleanTitle}</strong> has been updated.`,
        details: [
          { label: 'Lab Course', value: labroom.labName },
          { label: 'Updated Score', value: isAbsent
              ? `Absent (0 / ${currentTotal})`
              : isBypass
                ? 'Bypassed (excluded from grade)'
                : `${currentObtained} / ${currentTotal}` },
          ...(singleVivaEnabled && singleViva !== null
            ? [
                { label: 'Viva (out of 10)', value: `${singleViva}` },
                { label: 'Marks after viva', value: `${applyVivaMultiplier(currentObtained, singleViva)} / ${currentTotal}` }
              ]
            : []),
          { label: 'Updated By', value: formatActor(req.user) }
        ]
      });
    } catch (err) {
      console.warn('Single student email dispatch failed:', err.message);
    }
  }

  res.status(200).json({
    status: 'success',
    message: 'Lab mark updated successfully!',
    data: { markDoc },
  });
});

// =============================================================================
// 4. GET SINGLE STUDENT LAB MARKS
// =============================================================================
exports.getStudentLabMarks = catchAsync(async (req, res, next) => {
  const { labroomId, studentId } = req.params;

  let markDoc = await LabMark.findOne({ labroom: labroomId, student: studentId })
    .populate('student', 'name rollNo registrationNo email personalNotificationEmail')
    .populate('labroom', 'labName sectionPrefix');

  if (!markDoc) {
    markDoc = await LabMark.create({
      labroom: labroomId,
      student: studentId,
      labTasks: [], vivas: [], labTests: [], projects: [], quizzes: [], assignments: [],
      presentations: [], labParticipation: [], problemSolving: [], homework: [], specialMarks: [],
      finalProject: [], labMids: [], labFinals: [],
      labActivities: [], labBehavior: [], labWorksheets: [], troubleshooting: []
    });
    markDoc = await LabMark.findById(markDoc._id)
      .populate('student', 'name rollNo registrationNo email personalNotificationEmail')
      .populate('labroom', 'labName sectionPrefix');
  }

  res.status(200).json({
    status: 'success',
    data: { markDoc },
  });
});

// =============================================================================
// 5. DELETE / CANCEL LAB EVALUATION ENTRY ACROSS ALL STUDENTS
// =============================================================================
exports.deleteEvaluationEntry = catchAsync(async (req, res, next) => {
  const { labroomId, category, itemTitle } = req.body;

  if (!labroomId || !category) {
    return next(new AppError('Labroom ID and category are required!', 400));
  }

  const cleanTitle = (itemTitle || '').trim();
  const standardKey = RESOLVE_LAB_CATEGORY(category);

  const labroom = await Labroom.findById(labroomId);
  if (!labroom) return next(new AppError('Labroom not found!', 404));

  const linkedAssignmentIds = (labroom[standardKey] || [])
    .filter((item) => item.assignmentId && String(item.title || '').trim().toLowerCase() === cleanTitle.toLowerCase())
    .map((item) => item.assignmentId);

  const markDocs = await LabMark.find({ labroom: labroomId }).lean();
  const escapedTitle = cleanTitle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const removedIds = [];

  if (['labMids', 'labFinals', 'finalProject'].includes(standardKey)) {
    removedIds.push(...publicIdsFromMarkRows(markDocs.map((mark) => mark[standardKey]).filter(Boolean)));
    labroom[standardKey] = [];
    await labroom.save();

    await LabMark.updateMany(
      { labroom: labroomId },
      { $set: { [standardKey]: [] } }
    );
  } else {
    if (!cleanTitle) {
      return next(new AppError('Item title is required for deletion!', 400));
    }
    removedIds.push(...publicIdsFromMarkRows(markDocs.flatMap((mark) =>
      (mark[standardKey] || []).filter((row) => row.title?.trim().toLowerCase() === cleanTitle.toLowerCase())
    )));
    labroom[standardKey] = (labroom[standardKey] || []).filter(
      i => i.title.toLowerCase() !== cleanTitle.toLowerCase()
    );
    await labroom.save();

    await LabMark.updateMany(
      { labroom: labroomId },
      { $pull: { [standardKey]: { title: { $regex: new RegExp(`^${escapedTitle}$`, 'i') } } } }
    );
  }

  if (removedIds.length) await safeDestroyPublicIds(removedIds);
  for (const assignmentId of linkedAssignmentIds) await deleteAssignmentById(assignmentId);

  // Recompute activities that reference the deleted one, so their final marks
  // no longer count a source that has gone away.
  try {
    await recalcDependentRefs({ model: LabMark, roomField: 'labroom', roomId: labroomId, sourceCategoryKey: standardKey, sourceTitle: cleanTitle, beforeSave: (doc) => refreshLabDocGrade(labroom, doc) });
  } catch (e) { console.warn('Ref recalc after delete (labroom) failed:', e.message); }

  // And remove its counterpart from the linked classroom as well.
  try {
    await removePairedActivity({ roomType: 'LABROOM', room: labroom, categoryKey: standardKey, title: cleanTitle });
  } catch (e) { console.warn('Linked-room delete (labroom) failed:', e.message); }

  res.status(200).json({
    status: 'success',
    message: `Lab evaluation successfully removed.`,
  });
});
// =============================================================================
// BYPASS LIMIT SETTINGS (Labroom)
// Mirrors the classroom implementation so both room types behave identically.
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

// Every lab category is stored as an array, including labMids / labFinals /
// finalProject, so counting activities is a single array-length check.
const countLabCategorySlots = (labroom, categoryKey) =>
  (Array.isArray(labroom[categoryKey]) ? labroom[categoryKey] : []).filter(a => a && a.title).length;

/**
 * AUTO-BYPASS ONE LAB CATEGORY
 *
 * Same rules as the classroom version: `count` is the total number of bypassed
 * evaluations each student should end up with, existing bypasses are preserved,
 * absent rows are chosen first, then the lowest-scoring rows, and at least one
 * real evaluation always remains. Only `isBypassed` changes - no marks are
 * deleted, so a bypass can be undone without re-entering anything.
 */
exports.autoBypassLabCategory = catchAsync(async (req, res, next) => {
  const { labroomId } = req.params;
  const rawCategory = String(req.body.category || '').trim();
  if (!rawCategory) return next(new AppError('A category is required.', 400));

  const standardKey = RESOLVE_LAB_CATEGORY(rawCategory);

  const requested = Math.floor(Number(req.body.count));
  if (!Number.isFinite(requested) || requested < 1) {
    return next(new AppError('Choose how many evaluations to bypass (a whole number of 1 or more).', 400));
  }

  const labroom = await Labroom.findById(labroomId);
  if (!labroom) return next(new AppError('Labroom not found!', 404));

  const roomItems = Array.isArray(labroom[standardKey])
    ? labroom[standardKey].filter((item) => item && item.title)
    : [];
  if (roomItems.length < 2) {
    return next(new AppError('This category needs at least two evaluations before one can be bypassed.', 400));
  }

  const limit = getBypassLimit(labroom, standardKey);
  if (limit <= 0) {
    return next(new AppError(`Bypassing is disabled for "${standardKey}". Enable it in Bypass Limit settings first.`, 400));
  }

  // Never bypass the last real evaluation or exceed the configured bypass cap.
  const target = Math.min(requested, limit, roomItems.length - 1);
  const docs = await LabMark.find({ labroom: labroomId });
  let studentsTouched = 0;
  let rowsTouched = 0;
  const changedSources = new Set();

  for (const doc of docs) {
    const items = Array.isArray(doc[standardKey]) ? doc[standardKey].filter((item) => item && item.title) : [];
    if (items.length < 2) continue;

    const perStudentTarget = Math.min(target, limit, items.length - 1);
    let bypassed = items.filter((item) => item.isBypassed).length;
    if (bypassed >= perStudentTarget) continue;

    const candidates = items
      .map((item, index) => ({ item, index }))
      .filter(({ item }) => !item.isBypassed)
      .sort((a, b) => {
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
    // LabMark has no pre-save hook, so bypassing an activity must refresh the
    // cached weighted grade here as well; otherwise the transcript keeps
    // counting an evaluation the leaderboard has already excluded.
    refreshLabDocGrade(labroom, doc);
    await doc.save();
    studentsTouched += 1;
    rowsTouched += added;
  }

  // Flipping a source's bypass flag changes any activity that references it.
  for (const sourceTitle of changedSources) {
    try {
      await recalcDependentRefs({
        model: LabMark,
        roomField: 'labroom',
        roomId: labroomId,
        sourceCategoryKey: standardKey,
        sourceTitle,
        beforeSave: (doc) => refreshLabDocGrade(labroom, doc)
      });
    } catch (e) { console.warn('Ref recalc after auto-bypass (labroom) failed:', e.message); }
  }

  res.status(200).json({
    status: 'success',
    message: studentsTouched > 0
      ? `Auto-bypassed up to ${target} ${standardKey} evaluation(s) for ${studentsTouched} student(s).`
      : `No changes were needed - every student already had ${target} bypassed evaluation(s) in ${standardKey}.`,
    data: {
      category: standardKey,
      label: standardKey,
      requested,
      target,
      totalEvaluations: roomItems.length,
      studentsTouched,
      rowsTouched,
    }
  });
});

exports.getLabBypassLimits = catchAsync(async (req, res, next) => {
  const { labroomId } = req.params;
  const labroom = await Labroom.findById(labroomId)
    .select('labName bypassLimits labTasks quizzes assignments presentations labParticipation problemSolving vivas labTests projects troubleshooting labWorksheets labBehavior labActivities labMids labFinals finalProject homework specialMarks sessionalActivities')
    .lean();
  if (!labroom) return next(new AppError('Labroom not found!', 404));

  res.status(200).json({
    status: 'success',
    data: {
      labName: labroom.labName,
      limits: toPlainBypassLimits(labroom.bypassLimits),
      // Same purpose as the classroom endpoint: only offer a cap box for the
      // categories this labroom actually has, and re-read on every fetch so the
      // list tracks the lab's activities as they change.
      activityCounts: buildLabActivityCounts(labroom)
    }
  });
});

exports.updateLabBypassLimits = catchAsync(async (req, res, next) => {
  const { labroomId } = req.params;
  const incoming = req.body && req.body.limits;

  if (!incoming || typeof incoming !== 'object' || Array.isArray(incoming)) {
    return next(new AppError('A "limits" object keyed by category is required.', 400));
  }

  const labroom = await Labroom.findById(labroomId);
  if (!labroom) return next(new AppError('Labroom not found!', 404));

  const limits = {};
  for (const [rawKey, rawValue] of Object.entries(incoming)) {
    const key = RESOLVE_LAB_CATEGORY(String(rawKey));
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

    // A student must always keep at least one real grade per category.
    const slots = countLabCategorySlots(labroom, key);
    const maxAllowed = slots > 0 ? slots - 1 : 0;
    if (slots > 0 && n > maxAllowed) {
      return next(new AppError(
        `"${rawKey}" only has ${slots} activit${slots === 1 ? 'y' : 'ies'}, so at most ${maxAllowed} can be bypassed - every student must keep one real grade.`,
        400
      ));
    }

    limits[key] = n;
  }

  const oldLimitKeys = Object.keys(toPlainBypassLimits(labroom.bypassLimits));
  labroom.bypassLimits = limits;
  await labroom.save();

  // Turning a category off clears every bypass flag in it; lowering a limit
  // keeps the worst/priority N currently-bypassed activities and un-bypasses
  // the excess. Marks themselves are untouched so changing the threshold is
  // fully reversible without re-entering scores.
  const categoryKeys = new Set([
    ...VALID_STANDARD_CATEGORIES,
    ...oldLimitKeys,
    ...Object.keys(limits)
  ]);

  const docs = await LabMark.find({ labroom: labroomId });
  let reconciledDocs = 0;
  const changedSources = new Set();
  for (const doc of docs) {
    let changed = false;
    for (const key of categoryKeys) {
      const items = Array.isArray(doc[key]) ? doc[key].filter((item) => item && item.title) : [];
      if (items.length === 0) continue;
      const limit = getBypassLimit(labroom, key);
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
      }
    }
    if (!changed) continue;
    doc.lastUpdatedBy = req.user._id;
    doc.lastUpdatedByName = req.user.name || '';
    refreshLabDocGrade(labroom, doc);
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
      await recalcDependentRefs({
        model: LabMark,
        roomField: 'labroom',
        roomId: labroomId,
        sourceCategoryKey,
        sourceTitle,
        beforeSave: (doc) => refreshLabDocGrade(labroom, doc)
      });
    } catch (e) { console.warn('Ref recalc after bypass limit update (labroom) failed:', e.message); }
  }

  res.status(200).json({
    status: 'success',
    message: 'Bypass limits updated.',
    data: { limits: toPlainBypassLimits(labroom.bypassLimits), reconciledDocuments: reconciledDocs }
  });
});


exports.checkLabActivity = catchAsync(async (req, res, next) => {
  const { labroomId } = req.params;
  const categoryRaw = String(req.query.category || '').trim();
  const title = String(req.query.title || '').trim();
  if (!categoryRaw || !title) return next(new AppError('category and title are required', 400));
  const labroom = await Labroom.findById(labroomId).lean();
  if (!labroom) return next(new AppError('Labroom not found', 404));

  const key = RESOLVE_LAB_CATEGORY(categoryRaw) || categoryRaw.toLowerCase().replace(/[^a-z0-9]/g, '');
  const titleLower = title.toLowerCase();
  let exists = false;
  let totalMarks = null;
  let hasViva = false;

  // Lab activities live in the per-category arrays on the room document (there
  // is no `evaluationCategories` field); every category - including labMids,
  // labFinals and finalProject - is an array here.
  const list = Array.isArray(labroom[key]) ? labroom[key] : [];
  const found = list.find((i) => String(i?.title || '').trim().toLowerCase() === titleLower);
  if (found) { exists = true; totalMarks = found.totalMarks; hasViva = !!found.hasViva; }

  res.status(200).json({ status: 'success', data: { exists, categoryKey: key, title, totalMarks, hasViva } });
});
