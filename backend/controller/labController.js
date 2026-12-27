const Labroom = require('../models/labSchema');
const User = require('../models/userSchema');
const LabMark = require('../models/labMarkSchema');
const catchAsync = require('../utils/catchAsyncError');
const AppError = require('../utils/appError');
const { publicIdsFromAttachment, publicIdsFromNotice, publicIdsFromMarkDoc, publicIdsFromMarkRows, safeDestroyPublicIds } = require('../utils/cloudinaryCleanup');
const sendStyledEmail = require('../utils/emailService');
const { notifyRoomStaff } = require('../utils/roomStaffNotifications');
const { normaliseRoomColor } = require('../utils/roomColors');
const { formatActor } = require('../utils/actorRole');
const { recalculateLabGrades, activitiesChanged } = require('../utils/recalculateGrades');
const { planActivityMigrations } = require('../utils/activityRemap');
const { normaliseNoticeAttachment, normaliseNoticeAttachments } = require('../utils/noticeAttachment');
const { normalizeVivaScore } = require('../utils/viva');
const { deleteAssignmentsForRoom } = require('./assignmentController');
const { isRoomMember, redactRoomForViewer } = require('../middleware/securityMiddleware');
const { computeLabSolidMarks } = require('../utils/labWeights');

const escapeEmailHtml = (value) => String(value || '')
  .replace(/&/g, '&amp;')
  .replace(/</g, '&lt;')
  .replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;')
  .replace(/'/g, '&#39;');

const emailPlainText = (value) => escapeEmailHtml(value).replace(/\r?\n/g, '<br>');

const clientBaseUrl = () => String(process.env.CLIENT_URL || '').split(',')[0].trim().replace(/\/$/, '');

// Helper: Sort roll numbers numerically on the last digits (BITF26A002 -> 2)
const getRollDigits = (rollNo = '') => {
  const digits = String(rollNo || '').replace(/\D/g, '');
  if (!digits) return 99999;
  return parseInt(digits.slice(-3), 10);
};

// =============================================================================
// HELPER: Normalize Lab Target Keys Safely (Mapped to Expanded Lab Schema)
// =============================================================================
const LAB_CATEGORY_KEYS = ['labTasks','vivas','labTests','projects','quizzes','assignments','presentations','labParticipation','problemSolving','homework','specialMarks','finalProject','labMids','labFinals','labActivities','labBehavior','labWorksheets','troubleshooting'];
const getNormalizedLabTargetKey = (rawType = '') => {
  // Pass canonical schema keys straight through so the resolver is idempotent.
  const raw = String(rawType || '').trim();
  if (LAB_CATEGORY_KEYS.includes(raw)) return raw;
  const clean = raw.toLowerCase();
  if (LAB_CATEGORY_KEYS.includes(clean)) return clean;
  if (clean.includes('task')) return 'labTasks';
  if (clean.includes('viva')) return 'vivas';
  if (clean.includes('test')) return 'labTests';
  if (clean.includes('final project') || clean.includes('finalproject')) return 'finalProject';
  if (clean.includes('project')) return 'projects';
  if (clean.includes('quiz')) return 'quizzes';
  if (clean.includes('assign')) return 'assignments';
  if (clean.includes('present')) return 'presentations';
  // Older labs created with the dashboard's "Class Participation" option stored
  // their items under labTasks; keep resolving that legacy label there so those
  // marks stay visible. The new "Lab Participation" option uses its own bucket.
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
  
  const standardKeys = [
    'labTasks', 'vivas', 'labTests', 'projects', 'quizzes', 'assignments',
    'presentations', 'labParticipation', 'problemSolving', 'homework', 'specialMarks',
    'finalProject', 'labMids', 'labFinals',
    'labActivities', 'labBehavior', 'labWorksheets', 'troubleshooting'
  ];
  
  const sanitizedCamel = clean
    .replace(/[^a-zA-Z0-9]+(.)/g, (m, chr) => chr.toUpperCase())
    .replace(/[^a-zA-Z0-9]/g, '');
  const potentialKey = sanitizedCamel.endsWith('s') ? sanitizedCamel : sanitizedCamel + 's';
  
  if (standardKeys.includes(potentialKey)) return potentialKey;
  
  // Default fallback
  return 'labTasks';
};

// Helper: When a lab activity's category is renamed in settings, MOVE its
// recorded scores to the new schema key instead of wiping the old activity.
const LAB_ARRAY_KEYS = [
  'labTasks', 'vivas', 'labTests', 'projects', 'quizzes', 'assignments',
  'presentations', 'labParticipation', 'problemSolving', 'homework', 'specialMarks',
  'finalProject', 'labMids', 'labFinals',
  'labActivities', 'labBehavior', 'labWorksheets', 'troubleshooting'
];

const migrateLabActivityMarks = async (labroomId, fromKey, toKey) => {
  if (!LAB_ARRAY_KEYS.includes(fromKey) || !LAB_ARRAY_KEYS.includes(toKey)) return;

  const markDocs = await LabMark.find({ labroom: labroomId, [fromKey]: { $ne: [] } }).select(`_id ${fromKey} ${toKey}`);

  await Promise.all(markDocs.map(async (doc) => {
    const items = doc[fromKey] || [];
    if (!items.length) return;

    const existing = doc[toKey] || [];
    const existingTitles = new Set(existing.map(i => String(i.title || '').trim().toLowerCase()));

    const toMove = items.filter(i => !existingTitles.has(String(i.title || '').trim().toLowerCase()));
    if (!toMove.length) {
      doc[fromKey] = [];
      return await doc.save();
    }

    doc[toKey] = [...existing, ...toMove];
    doc[fromKey] = [];
    await doc.save();
  }));
};

// =============================================================================
// HELPER: Contextual Lab Staff Authorization
// =============================================================================
const verifyLabStaff = async (userId, userRole, labroomId) => {
  if (userRole === 'ADMIN') return true;
  
  const labroom = await Labroom.findById(labroomId);
  if (!labroom) return false;

  if (labroom.teacher && labroom.teacher.toString() === userId.toString()) return true;
  if (labroom.tas && labroom.tas.some(id => id.toString() === userId.toString())) return true;
  if (userRole === 'TEACHER') return true;

  return false;
};

// =============================================================================
// 1. CREATE LABROOM
// =============================================================================
exports.createLabroom = catchAsync(async (req, res, next) => {
  const { 
    labName, 
    creditHours, 
    sectionPrefix, 
    sessionalActivities, 
    teacherId, 
    placeholderTeacherName, 
    taRollNumbers, 
    maxCapacity,
    totalMarks
  } = req.body;

  if (!labName || !sectionPrefix) {
    return next(new AppError('Lab name and Section Prefix (e.g., BITF26A) are required!', 400));
  }

  // Total solid marks this lab is worth. Activity percentages are percentages OF
  // this number. Defaults to 100 when not supplied.
  let labTotalMarks = 100;
  if (totalMarks !== undefined && totalMarks !== null && totalMarks !== '') {
    const parsed = Number(totalMarks);
    if (!Number.isFinite(parsed) || parsed < 1) {
      return next(new AppError('Total lab marks must be a number of at least 1!', 400));
    }
    labTotalMarks = parsed;
  }

  const cleanPrefix = sectionPrefix.trim().toUpperCase();
  const credits = creditHours ? Number(creditHours) : 1;

  const duplicateLab = await Labroom.findOne({ labName: labName.trim(), sectionPrefix: cleanPrefix, isActive: true }).select('_id');
  if (duplicateLab) {
    return next(new AppError(`A lab room named "${labName.trim()}" already exists for section ${cleanPrefix}. Re-name it or deactivate the old one first.`, 400));
  }

  let finalSessionalActivities = [
    { category: 'Lab Tasks', allocatedMarks: 50 },
    { category: 'Vivas', allocatedMarks: 30 },
    { category: 'Lab Tests', allocatedMarks: 20 }
  ];

  if (Array.isArray(sessionalActivities) && sessionalActivities.length > 0) {
    finalSessionalActivities = sessionalActivities.map(act => ({
      category: act.category.trim(),
      allocatedMarks: Number(act.allocatedMarks) || 0
    }));
  }

  const formattedTaRolls = Array.isArray(taRollNumbers)
    ? Array.from(new Set(taRollNumbers.map((r) => r.trim().toUpperCase())))
    : [];

  const existingTas = await User.find({
    role: { $in: ['TA', 'STUDENT'] },
    $or: [{ rollNo: { $in: formattedTaRolls } }, { registrationNo: { $in: formattedTaRolls } }]
  });
  const existingTaIds = existingTas.map((ta) => ta._id);

  let teacherUser = null;
  let assignedTeacherId = null;
  let finalPlaceholder = placeholderTeacherName || 'Faculty / TBD';

  if (teacherId) {
    teacherUser = await User.findById(teacherId);
    if (!teacherUser || !['TEACHER', 'ADMIN'].includes(teacherUser.role)) {
      return next(new AppError('Invalid Lab Instructor ID provided!', 400));
    }
    assignedTeacherId = teacherId;
  } else if (req.user.role === 'TEACHER') {
    assignedTeacherId = req.user._id;
    teacherUser = req.user;
  }

  const labroomData = {
    labName: labName.trim(),
    creditHours: credits,
    sectionPrefix: cleanPrefix,
    sessionalActivities: finalSessionalActivities,
    taRollNumbers: formattedTaRolls,
    tas: existingTaIds,
    maxCapacity: maxCapacity ? Number(maxCapacity) : 40,
    totalMarks: labTotalMarks,
    teacher: assignedTeacherId,
    placeholderTeacherName: finalPlaceholder,
    colorKey: normaliseRoomColor(req.body.colorKey),
  };

  const newLabroom = await Labroom.create(labroomData);
  if (assignedTeacherId) {
    await newLabroom.populate('teacher', 'name email');
  }

  await Promise.all(
    existingTas.map(async (ta) => {
      const taEmail = ta.personalNotificationEmail || ta.email;
      if (taEmail && !taEmail.includes('@temp.pucit.edu.pk')) {
        await sendStyledEmail({
          to: taEmail,
          subject: `Assigned as Lab TA for ${newLabroom.labName}`,
          title: `Lab TA Assignment: ${newLabroom.labName}`,
          bodyText: `You have been officially assigned as a Teaching Assistant for Lab <strong>${newLabroom.labName} (${cleanPrefix})</strong>.`,
          details: [
            { label: 'Credit Hours', value: credits },
            { label: 'Instructor', value: newLabroom.teacher?.name || finalPlaceholder },
            { label: 'Assigned By', value: formatActor(req.user) }
          ]
        });
      }
    })
  );

  res.status(201).json({
    status: 'success',
    message: `Labroom created successfully! ${existingTaIds.length} TA(s) linked.`,
    data: { labroom: newLabroom },
  });
});

// =============================================================================
// 2. SET/UPDATE LAB ROSTER & CAPACITY
// =============================================================================
exports.setLabroomRoster = catchAsync(async (req, res, next) => {
  const { labroomId, maxCapacity, regularDigits, addDropRollNos } = req.body;
  const targetLabId = labroomId || req.params.labroomId;

  const labroom = await Labroom.findById(targetLabId).populate('teacher', 'name email');
  if (!labroom) {
    return next(new AppError('Labroom not found!', 404));
  }

  if (maxCapacity !== undefined) {
    const parsedCapacity = Number(maxCapacity);
    if (parsedCapacity < labroom.students.length) {
      return next(
        new AppError(
          `Cannot reduce max capacity to ${parsedCapacity} because ${labroom.students.length} students are already enrolled!`,
          400
        )
      );
    }
    labroom.maxCapacity = parsedCapacity;
  }

  let formattedRegular = [];
  if (Array.isArray(regularDigits) && regularDigits.length > 0) {
    formattedRegular = regularDigits.map((item) => {
      const str = item.toString().trim().toUpperCase();
      if (str.startsWith(labroom.sectionPrefix)) {
        return str;
      }
      const cleanNum = str.replace(/\D/g, '').padStart(3, '0');
      return `${labroom.sectionPrefix}${cleanNum}`;
    });
  }

  let formattedAddDrop = [];
  if (Array.isArray(addDropRollNos) && addDropRollNos.length > 0) {
    formattedAddDrop = addDropRollNos.map((roll) => roll.trim().toUpperCase());
  }

  const combinedApproved = Array.from(new Set([...formattedRegular, ...formattedAddDrop]));

  labroom.regularRollNumbers = formattedRegular;
  labroom.addDropRollNumbers = formattedAddDrop;
  labroom.approvedRollNumbers = combinedApproved;

  const matchingStudents = await User.find({
    role: 'STUDENT',
    $or: [{ rollNo: { $in: combinedApproved } }, { registrationNo: { $in: combinedApproved } }]
  });

  const enrolledStudentSet = new Set(labroom.students.map((id) => id.toString()));
  const newStudents = [];

  for (const student of matchingStudents) {
    const studentIdStr = student._id.toString();
    if (labroom.students.length >= labroom.maxCapacity) break;

    if (!enrolledStudentSet.has(studentIdStr)) {
      labroom.students.push(student._id);
      enrolledStudentSet.add(studentIdStr);
      newStudents.push(student);
    }
  }

  await labroom.save();

  if (newStudents.length > 0) {
    const enrollPromises = newStudents.map(async (student) => {
      await LabMark.findOneAndUpdate(
        { labroom: labroom._id, student: student._id },
        {
          $setOnInsert: {
            labroom: labroom._id,
            student: student._id,
            labTasks: [],
            quizzes: [],
            assignments: [],
            presentations: [],
            labTests: [],
            labParticipation: [],
            problemSolving: [],
            homework: [],
            specialMarks: [],
            vivas: [],
            projects: [],
            finalProject: [],
            labMids: [],
            labFinals: [],
            labActivities: [],
            labBehavior: [],
            labWorksheets: [],
            troubleshooting: []
          },
        },
        { upsert: true, returnDocument: 'after' }
      );

      const studentEmail = student.personalNotificationEmail || student.email;
      if (studentEmail && !studentEmail.includes('@temp.pucit.edu.pk')) {
        await sendStyledEmail({
          to: studentEmail,
          subject: `Enrolled in ${labroom.labName}`,
          title: `Lab Enrollment: ${labroom.labName}`,
          bodyText: `You have been officially enrolled in lab <strong>${labroom.labName} (${labroom.sectionPrefix})</strong>.`,
          details: [
            { label: 'Credit Hours', value: labroom.creditHours },
            { label: 'Instructor', value: labroom.teacher?.name || labroom.placeholderTeacherName },
            { label: 'Enrolled By', value: formatActor(req.user) }
          ]
        });
      }
    });
    await Promise.all(enrollPromises);
  }

  res.status(200).json({
    status: 'success',
    message: `Lab roster updated! Approved total: ${combinedApproved.length} students (Capacity: ${labroom.maxCapacity}).`,
    data: { labroom },
  });
});

// =============================================================================
// 3. GET ALL ACTIVE LABROOMS
// =============================================================================
exports.getAllLabrooms = catchAsync(async (req, res, next) => {
  let filter = {};

  if (req.user.role === 'STUDENT') {
    filter = { $or: [{ students: req.user._id }, { tas: req.user._id }] };
  } else if (req.user.role === 'TA') {
    filter = { $or: [{ tas: req.user._id }, { students: req.user._id }] };
  } else if (req.user.role === 'TEACHER') {
    filter = { $or: [{ teacher: req.user._id }, { tas: req.user._id }] };
  }

  const labrooms = await Labroom.find(filter)
    .populate('teacher', 'name email personalNotificationEmail')
    .populate('tas', 'name rollNo email personalNotificationEmail')
    .populate('students', 'name rollNo registrationNo email personalNotificationEmail');

  // Students get their current solid marks out of the lab's total marks on the
  // dashboard card, computed by the same helper the lab analytics use.
  let payload = labrooms;
  if (req.user.role === 'STUDENT') {
    const userId = String(req.user._id);
    const enrolledLabs = labrooms.filter((l) =>
      (l.students || []).some((s) => String(s?._id || s) === userId)
    );
    const markDocs = enrolledLabs.length > 0
      ? await LabMark.find({
          labroom: { $in: enrolledLabs.map((l) => l._id) },
          student: req.user._id,
        }).lean()
      : [];
    const markMap = new Map(markDocs.map((m) => [String(m.labroom), m]));

    payload = labrooms.map((l) => {
      const obj = redactRoomForViewer(l, req.user);
      const isEnrolled = (l.students || []).some((s) => String(s?._id || s) === userId);
      if (isEnrolled) {
        const solid = computeLabSolidMarks(l, markMap.get(String(l._id)) || {});
        obj.currentMarks = {
          obtained: solid.obtained,
          total: solid.total,
          percentage: solid.percentage,
          letterGrade: solid.letterGrade,
          gradePoint: solid.gradePoint,
          gradedObtained: solid.gradedObtained,
          gradedTotal: solid.gradedTotal,
          gradedPercentage: solid.gradedPercentage,
          components: solid.components,
        };
      }
      return obj;
    });
  } else {
    payload = labrooms.map((l) => redactRoomForViewer(l, req.user));
  }

  res.status(200).json({
    status: 'success',
    results: labrooms.length,
    data: { labrooms: payload },
  });
});

// =============================================================================
// 4. GET SINGLE LABROOM DETAILS
// =============================================================================
exports.getLabroomById = catchAsync(async (req, res, next) => {
  const labroom = await Labroom.findOne({ _id: req.params.labroomId })
    .populate('teacher', 'name email personalNotificationEmail')
    .populate('tas', 'name rollNo email personalNotificationEmail')
    .populate('students', 'name rollNo registrationNo email personalNotificationEmail');

  if (!labroom) {
    return next(new AppError('Labroom not found!', 404));
  }

  if (!isRoomMember(req.user, labroom)) {
    return next(new AppError('You do not have access to this labroom!', 403));
  }

  res.status(200).json({
    status: 'success',
    data: { labroom: redactRoomForViewer(labroom, req.user) },
  });
});

// =============================================================================
// 5. ASSIGN TEACHER TO LABROOM
// =============================================================================
exports.assignTeacherToLabroom = catchAsync(async (req, res, next) => {
  const { labroomId, teacherId, instructorId, userId } = req.body;
  const targetLabId = labroomId || req.params.labroomId;
  const targetTeacherId = teacherId || instructorId || userId;

  if (!targetLabId || !targetTeacherId) {
    return next(new AppError('Labroom ID and Teacher ID are required!', 400));
  }

  const teacher = await User.findOne({ _id: targetTeacherId, role: { $in: ['TEACHER', 'ADMIN'] } });
  if (!teacher) {
    return next(new AppError('Selected user is not an approved Teacher or Admin!', 400));
  }

  const labroom = await Labroom.findByIdAndUpdate(
    targetLabId,
    { teacher: targetTeacherId, $unset: { placeholderTeacherName: "" } },
    { returnDocument: 'after' }
  ).populate('teacher', 'name email personalNotificationEmail');

  if (!labroom) {
    return next(new AppError('Labroom not found!', 404));
  }

  const teacherEmail = teacher.personalNotificationEmail || teacher.email;
  if (teacherEmail && !teacherEmail.includes('@temp.pucit.edu.pk')) {
    await sendStyledEmail({
      to: teacherEmail,
      subject: `Assigned as Instructor for ${labroom.labName}`,
      title: `Lab Instructor Assignment: ${labroom.labName}`,
      bodyText: `You have been assigned as the primary instructor for lab <strong>${escapeEmailHtml(labroom.labName)} (${escapeEmailHtml(labroom.sectionPrefix)})</strong>.`,
      details: [
        { label: 'Credit Hours', value: labroom.creditHours },
        { label: 'Assigned By', value: formatActor(req.user) }
      ]
    });
  }

  res.status(200).json({
    status: 'success',
    message: `Instructor ${teacher.name} assigned successfully!`,
    data: { labroom },
  });
});

// =============================================================================
// 6. MANUALLY ADD SINGLE STUDENT TO LAB
// =============================================================================
exports.addStudentToLabroom = catchAsync(async (req, res, next) => {
  const { labroomId, studentId } = req.body;
  const targetLabId = labroomId || req.params.labroomId;

  if (!targetLabId || !studentId) {
    return next(new AppError('Labroom ID and Student ID are required!', 400));
  }

  const [student, labroom] = await Promise.all([
    User.findOne({ _id: studentId, role: 'STUDENT' }),
    Labroom.findById(targetLabId).populate('teacher', 'name email personalNotificationEmail'),
  ]);

  if (!student) return next(new AppError('Target user is not a valid student!', 400));
  if (!labroom) return next(new AppError('Labroom not found!', 404));

  if (labroom.students.length >= labroom.maxCapacity) {
    return next(new AppError(`Labroom has reached maximum capacity of ${labroom.maxCapacity}!`, 400));
  }

  if (labroom.students.some((id) => id.toString() === studentId.toString())) {
    return next(new AppError('Student is already enrolled in this labroom!', 400));
  }

  labroom.students.push(studentId);
  await labroom.save();

  const studentMark = await LabMark.findOneAndUpdate(
    { labroom: targetLabId, student: studentId },
    { 
      $setOnInsert: { 
        labroom: targetLabId, 
        student: studentId, 
        labTasks: [], quizzes: [], assignments: [], presentations: [], labParticipation: [], problemSolving: [], homework: [], specialMarks: [], labTests: [],
        vivas: [], projects: [], finalProject: [], labMids: [], labFinals: [],
        labActivities: [], labBehavior: [], labWorksheets: [], troubleshooting: [] 
      } 
    },
    { upsert: true, returnDocument: 'after' }
  );

  const studentEmail = student.personalNotificationEmail || student.email;
  if (studentEmail && !studentEmail.includes('@temp.pucit.edu.pk')) {
    await sendStyledEmail({
      to: studentEmail,
      subject: `Enrolled in ${labroom.labName}`,
      title: `Lab Enrollment: ${labroom.labName}`,
      bodyText: `You have been enrolled in lab <strong>${labroom.labName} (${labroom.sectionPrefix})</strong>.`,
      details: [
        { label: 'Credit Hours', value: labroom.creditHours },
        { label: 'Instructor', value: labroom.teacher?.name || labroom.placeholderTeacherName }
      ]
    });
  }

  res.status(200).json({
    status: 'success',
    message: `Student ${student.name} enrolled successfully!`,
    data: { labroom, studentMark },
  });
});

// =============================================================================
// 7. REMOVE STUDENT FROM LABROOM
// =============================================================================
exports.removeStudentFromLabroom = catchAsync(async (req, res, next) => {
  const { labroomId, studentId } = req.params;

  const labroom = await Labroom.findByIdAndUpdate(
    labroomId,
    { $pull: { students: studentId } },
    { returnDocument: 'after' }
  ).populate('teacher', 'name email personalNotificationEmail');

  if (!labroom) return next(new AppError('Labroom not found!', 404));

  const targetStudent = await User.findById(studentId).select('name email personalNotificationEmail rollNo registrationNo');

  if (targetStudent) {
    const studentEmail = targetStudent.personalNotificationEmail || (targetStudent.email && !targetStudent.email.includes('@temp.pucit.edu.pk') ? targetStudent.email : null);

    if (studentEmail) {
      try {
        await sendStyledEmail({
          to: studentEmail,
          subject: `Lab Enrollment Update: Removed from ${labroom.labName}`,
          title: `Lab Dropout / Removal Notice`,
          bodyText: `Hello <strong>${targetStudent.name}</strong>,<br><br>We are writing to inform you that you have been removed / dropped from the lab room <strong>${labroom.labName} (${labroom.sectionPrefix})</strong> by <strong>${formatActor(req.user)}</strong>.`,
          details: [
            { label: 'Lab Name', value: labroom.labName },
            { label: 'Section Prefix', value: labroom.sectionPrefix },
            { label: 'Instructor', value: labroom.teacher?.name || labroom.placeholderTeacherName },
            { label: 'Action By', value: formatActor(req.user) }
          ],
        });
      } catch (mailErr) {
        console.warn('Failed to dispatch student lab dropout notification email:', mailErr.message);
      }
    }
  }

  const studentMark = await LabMark.findOneAndDelete({ labroom: labroomId, student: studentId });
  if (studentMark) await safeDestroyPublicIds(publicIdsFromMarkDoc(studentMark));

  res.status(200).json({
    status: 'success',
    message: 'Student removed from labroom successfully and notification email dispatched.',
    data: { labroom },
  });
});

// =============================================================================
// 8. UPDATE LAB TAS
// =============================================================================
exports.updateLabroomTAs = catchAsync(async (req, res, next) => {
  const { labroomId, taIds, taId, userId } = req.body;
  const targetLabId = labroomId || req.params.labroomId;
  
  let resolvedTaIds = taIds;
  if (!resolvedTaIds && (taId || userId)) {
    resolvedTaIds = [taId || userId];
  }

  if (!targetLabId || !Array.isArray(resolvedTaIds)) {
    return next(new AppError('Labroom ID and taIds array are required!', 400));
  }

  const cleanTaIds = Array.from(new Set(resolvedTaIds.map((id) => id.toString())));

  const labroom = await Labroom.findById(targetLabId);
  if (!labroom) return next(new AppError('Labroom not found!', 404));

  const existingTaSet = new Set((labroom.tas || []).map((id) => id.toString()));
  const newlyAddedIds = cleanTaIds.filter((id) => !existingTaSet.has(id));

  const mergedTaIds = Array.from(new Set([...existingTaSet, ...cleanTaIds]));
  labroom.tas = mergedTaIds;
  await labroom.save();

  await labroom.populate('tas', 'name rollNo email personalNotificationEmail');

  if (newlyAddedIds.length > 0) {
    const newTas = await User.find({ _id: { $in: newlyAddedIds } }).select('name email personalNotificationEmail');
    await Promise.all(
      newTas.map(async (ta) => {
        const taEmail = ta.personalNotificationEmail || ta.email;
        if (taEmail && !taEmail.includes('@temp.pucit.edu.pk')) {
          await sendStyledEmail({
            to: taEmail,
            subject: `Assigned as Lab TA for ${labroom.labName}`,
            title: `Lab TA Assignment: ${labroom.labName}`,
            bodyText: `You have been officially assigned as a Teaching Assistant for Lab <strong>${labroom.labName} (${labroom.sectionPrefix})</strong>.`,
            details: [
              { label: 'Credit Hours', value: labroom.creditHours },
              { label: 'Instructor', value: labroom.teacher?.name || labroom.placeholderTeacherName },
              { label: 'Assigned By', value: formatActor(req.user) }
            ]
          });
        }
      })
    );
  }

  res.status(200).json({
    status: 'success',
    message: 'Lab TAs updated successfully!',
    data: { labroom },
  });
});

// =============================================================================
// 9. HARD DELETE LABROOM
// =============================================================================
exports.hardDeleteLabroom = catchAsync(async (req, res, next) => {
  const { labroomId } = req.params;
  const filter = { _id: labroomId };

  if (req.user.role === 'TEACHER') {
    filter.$or = [{ teacher: req.user._id }];
  } else if (req.user.role !== 'ADMIN') {
    return next(new AppError('You do not have permission to delete this labroom.', 403));
  }

  const labroom = await Labroom.findOne(filter);
  if (!labroom) return next(new AppError('Labroom not found or unauthorized!', 404));

  await deleteAssignmentsForRoom('LABROOM', labroomId);
  const markDocs = await LabMark.find({ labroom: labroomId }).lean();
  const ids = new Set([
    ...labroom.notices.flatMap(publicIdsFromNotice),
    ...markDocs.flatMap(publicIdsFromMarkDoc),
  ]);
  await safeDestroyPublicIds([...ids]);

  await Labroom.findByIdAndDelete(labroomId);
  await LabMark.deleteMany({ labroom: labroomId });

  res.status(200).json({
    status: 'success',
    message: 'Labroom and all associated mark records permanently purged.',
  });
});

// =============================================================================
// 10. LOOKUP STUDENT DETAILS FOR FRONTEND DOUBLE-CONFIRMATION & ADD-DROP
// =============================================================================
exports.lookupLabStudentForAddDrop = catchAsync(async (req, res, next) => {
  const { labroomId } = req.params;
  const { rollInput } = req.body;

  if (!rollInput) {
    return next(new AppError('Roll number or registration identifier is required!', 400));
  }

  const labroom = await Labroom.findById(labroomId);
  if (!labroom) return next(new AppError('Labroom not found!', 404));

  const cleanInput = rollInput.trim().toUpperCase();
  let targetRollNo = cleanInput;

  if (!cleanInput.startsWith(labroom.sectionPrefix) && !cleanInput.includes('FRESHER_')) {
    const digitsOnly = cleanInput.replace(/\D/g, '');
    if (digitsOnly) {
      targetRollNo = `${labroom.sectionPrefix}${digitsOnly.padStart(3, '0')}`;
    }
  }

  let student = await User.findOne({
    role: 'STUDENT',
    $or: [
      { rollNo: targetRollNo },
      { rollNo: cleanInput },
      { registrationNo: rollInput.trim() }
    ]
  }).select('name rollNo registrationNo email personalNotificationEmail');

  // Tolerant fallback: rolls come in many prefix variants (BSEF23M030, BSFS23M030,
  // BSSEF23S020, BCSF26M030...). If the exact match fails, try prefix / suffix /
  // contains matches on the roll number or registration so staff can always find
  // and add a student.
  if (!student) {
    const escapedInput = cleanInput.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    student = await User.findOne({
      role: 'STUDENT',
      $or: [
        { rollNo: { $regex: `^${escapedInput}` } },
        { rollNo: { $regex: `${escapedInput}$` } },
        { rollNo: { $regex: escapedInput } },
        { registrationNo: { $regex: `^${escapedInput}` } }
      ]
    }).select('name rollNo registrationNo email personalNotificationEmail');
  }

  if (!student) {
    return res.status(404).json({
      status: 'fail',
      message: `No student record found matching identifier: ${rollInput}`
    });
  }

  const isPrefixMatch = student.rollNo && student.rollNo.toUpperCase().startsWith(labroom.sectionPrefix.toUpperCase());
  const isAlreadyEnrolled = labroom.students.some(id => id.toString() === student._id.toString());

  res.status(200).json({
    status: 'success',
    data: {
      student: {
        _id: student._id,
        name: student.name,
        rollNo: student.rollNo,
        registrationNo: student.registrationNo || 'N/A',
        email: student.email,
        personalNotificationEmail: student.personalNotificationEmail,
        isPrefixMatch,
        isAddDrop: !isPrefixMatch,
        isAlreadyEnrolled
      }
    }
  });
});

// =============================================================================
// 10 (Extended). ADD STUDENT BY FULL ROLL OR SUFFIX
// =============================================================================
exports.addStudentByRollNo = catchAsync(async (req, res, next) => {
  const { labroomId, rollInput } = req.body;
  const targetLabId = labroomId || req.params.labroomId;

  if (!targetLabId || !rollInput) {
    return next(new AppError('Labroom ID and Roll Number/Registration No are required!', 400));
  }

  const labroom = await Labroom.findById(targetLabId).populate('teacher', 'name email personalNotificationEmail');
  if (!labroom) return next(new AppError('Labroom not found!', 404));

  const cleanInput = rollInput.trim().toUpperCase();
  let targetRollNo = cleanInput;

  if (!cleanInput.startsWith(labroom.sectionPrefix) && !cleanInput.match(/^\d{6,7}$/)) {
    const digitsOnly = cleanInput.replace(/\D/g, '');
    const paddedDigits = digitsOnly.padStart(3, '0');
    targetRollNo = `${labroom.sectionPrefix}${paddedDigits}`;
  }

  const student = await User.findOne({ 
    role: 'STUDENT', 
    $or: [{ rollNo: targetRollNo }, { rollNo: cleanInput }, { registrationNo: rollInput.trim() }] 
  });

  if (!student) {
    return next(new AppError(`No registered student found with identifier: ${rollInput}`, 404));
  }

  if (labroom.students.length >= labroom.maxCapacity) {
    return next(new AppError(`Labroom has reached maximum capacity of ${labroom.maxCapacity}!`, 400));
  }

  if (labroom.students.some((id) => id.toString() === student._id.toString())) {
    return next(new AppError('Student is already enrolled in this labroom!', 400));
  }

  labroom.students.push(student._id);
  await labroom.save();
  await labroom.populate('students', 'name rollNo registrationNo email personalNotificationEmail');

  await LabMark.findOneAndUpdate(
    { labroom: targetLabId, student: student._id },
    { 
      $setOnInsert: { 
        labroom: targetLabId, 
        student: student._id, 
        labTasks: [], quizzes: [], assignments: [], presentations: [], labParticipation: [], problemSolving: [], homework: [], specialMarks: [], labTests: [],
        vivas: [], projects: [], finalProject: [], labMids: [], labFinals: [],
        labActivities: [], labBehavior: [], labWorksheets: [], troubleshooting: [] 
      } 
    },
    { upsert: true, returnDocument: 'after' }
  );

  const studentEmail = student.personalNotificationEmail || student.email;
  if (studentEmail && !studentEmail.includes('@temp.pucit.edu.pk')) {
    await sendStyledEmail({
      to: studentEmail,
      subject: `Enrolled in ${labroom.labName}`,
      title: `Lab Enrollment: ${labroom.labName}`,
      bodyText: `You have been enrolled in lab <strong>${labroom.labName} (${labroom.sectionPrefix})</strong>.`,
      details: [
        { label: 'Credit Hours', value: labroom.creditHours },
        { label: 'Instructor', value: labroom.teacher?.name || labroom.placeholderTeacherName }
      ]
    });
  }

  res.status(200).json({
    status: 'success',
    message: `Student ${student.name} added successfully!`,
    data: { labroom },
  });
});

// =============================================================================
// 11. AUTO-DETECTABLE AVAILABLE STUDENTS
// =============================================================================
exports.getAvailableLabStudentsByPrefix = catchAsync(async (req, res, next) => {
  const { labroomId } = req.params;

  const labroom = await Labroom.findById(labroomId);
  if (!labroom) return next(new AppError('Labroom not found!', 404));

  const prefix = (labroom.sectionPrefix || '').trim();

  const matchingStudents = await User.find({
    role: 'STUDENT',
    $or: [
      { rollNo: { $regex: new RegExp(`^${prefix}`, 'i') } },
      { registrationNo: { $regex: new RegExp(`^${prefix}`, 'i') } },
      { rollNo: { $regex: /^FRESHER_/i } }
    ]
  }).select('name rollNo registrationNo email personalNotificationEmail');

  const enrolledStudentIds = new Set(labroom.students.map(id => id.toString()));
  const rejectedRolls = new Set((labroom.smartSearchRejectedRolls || []).map(r => r.toUpperCase()));

  const availableStudents = matchingStudents
    .filter(student => !rejectedRolls.has((student.rollNo || '').toUpperCase()))
    .map(student => ({
      _id: student._id,
      name: student.name,
      rollNo: student.rollNo,
      registrationNo: student.registrationNo || 'N/A',
      email: student.email,
      personalNotificationEmail: student.personalNotificationEmail,
      isAlreadyEnrolled: enrolledStudentIds.has(student._id.toString()),
      isRejected: false
    }));

  res.status(200).json({
    status: 'success',
    results: availableStudents.length,
    data: {
      sectionPrefix: prefix,
      rejectedRolls: labroom.smartSearchRejectedRolls || [],
      students: availableStudents
    }
  });
});

// =============================================================================
// 11b. TOGGLE SMART SEARCH REJECTION FOR A STUDENT
// =============================================================================
exports.toggleSmartSearchRejection = catchAsync(async (req, res, next) => {
  const { labroomId } = req.params;
  const { rollNo } = req.body;

  if (!rollNo || typeof rollNo !== 'string') {
    return next(new AppError('A roll number is required!', 400));
  }

  const labroom = await Labroom.findById(labroomId);
  if (!labroom) return next(new AppError('Labroom not found!', 404));

  const cleanRoll = rollNo.trim().toUpperCase();
  const rejected = labroom.smartSearchRejectedRolls || [];
  const alreadyRejected = rejected.includes(cleanRoll);

  if (alreadyRejected) {
    labroom.smartSearchRejectedRolls = rejected.filter(r => r !== cleanRoll);
  } else {
    labroom.smartSearchRejectedRolls = [...rejected, cleanRoll];
  }

  await labroom.save();

  res.status(200).json({
    status: 'success',
    message: alreadyRejected
      ? `${cleanRoll} restored into Smart Detect search (not rejected anymore).`
      : `${cleanRoll} won't appear in Smart Detect anymore. Manual enrollment is still available.`,
    data: {
      rejectedRolls: labroom.smartSearchRejectedRolls,
      isRejected: !alreadyRejected
    }
  });
});

// =============================================================================
// 12. BULK APPROVE / ADD AUTO-DETECTED LAB STUDENTS
// =============================================================================
exports.bulkApproveAvailableLabStudents = catchAsync(async (req, res, next) => {
  const { labroomId } = req.params;
  const { studentIds } = req.body;

  if (!Array.isArray(studentIds) || studentIds.length === 0) {
    return next(new AppError('An array of studentIds is required!', 400));
  }

  const labroom = await Labroom.findById(labroomId).populate('teacher', 'name email personalNotificationEmail');
  if (!labroom) return next(new AppError('Labroom not found!', 404));

  const studentsToAdd = await User.find({
    _id: { $in: studentIds },
    role: 'STUDENT'
  });

  const enrolledSet = new Set(labroom.students.map(id => id.toString()));
  const successfullyAdded = [];

  for (const student of studentsToAdd) {
    const studentIdStr = student._id.toString();
    if (labroom.students.length >= labroom.maxCapacity) break;

    if (!enrolledSet.has(studentIdStr)) {
      labroom.students.push(student._id);
      enrolledSet.add(studentIdStr);
      successfullyAdded.push(student);
    }
  }

  await labroom.save();
  await labroom.populate('students', 'name rollNo registrationNo email personalNotificationEmail');

  if (successfullyAdded.length > 0) {
    const markPromises = successfullyAdded.map((student) => {
      return LabMark.findOneAndUpdate(
        { labroom: labroomId, student: student._id },
        { 
          $setOnInsert: { 
            labroom: labroomId, 
            student: student._id, 
            labTasks: [], quizzes: [], assignments: [], presentations: [], labParticipation: [], problemSolving: [], homework: [], specialMarks: [], labTests: [],
            vivas: [], projects: [], finalProject: [], labMids: [], labFinals: [],
            labActivities: [], labBehavior: [], labWorksheets: [], troubleshooting: [] 
          } 
        },
        { upsert: true, returnDocument: 'after' }
      );
    });
    await Promise.all(markPromises);

    await Promise.all(
      successfullyAdded.map(async (student) => {
        const studentEmail = student.personalNotificationEmail || student.email;
        if (studentEmail && !studentEmail.includes('@temp.pucit.edu.pk')) {
          await sendStyledEmail({
            to: studentEmail,
            subject: `Enrolled in ${labroom.labName}`,
            title: `Lab Enrollment: ${labroom.labName}`,
            bodyText: `You have been officially approved and enrolled in lab <strong>${labroom.labName} (${labroom.sectionPrefix})</strong>.`,
            details: [
              { label: 'Credit Hours', value: labroom.creditHours },
              { label: 'Instructor', value: labroom.teacher?.name || labroom.placeholderTeacherName }
            ]
          });
        }
      })
    );
  }

  res.status(200).json({
    status: 'success',
    message: `Successfully approved and added ${successfullyAdded.length} students to lab!`,
    data: { labroom, addedCount: successfullyAdded.length }
  });
});

// =============================================================================
// 13. QUICK SUFFIX ROLL NUMBERS ENTRY
// =============================================================================
exports.addStudentsBySuffixRolls = catchAsync(async (req, res, next) => {
  const { labroomId, rollSuffixes } = req.body;
  const targetLabId = labroomId || req.params.labroomId;

  if (!targetLabId || !Array.isArray(rollSuffixes) || rollSuffixes.length === 0) {
    return next(new AppError('Labroom ID and rollSuffixes array are required!', 400));
  }

  const labroom = await Labroom.findById(targetLabId).populate('teacher', 'name email personalNotificationEmail');
  if (!labroom) return next(new AppError('Labroom not found!', 404));

  const targetRollNos = rollSuffixes.map(item => {
    const cleanStr = item.toString().trim().toUpperCase();
    if (cleanStr.startsWith(labroom.sectionPrefix)) return cleanStr;
    const digits = cleanStr.replace(/\D/g, '').padStart(3, '0');
    return `${labroom.sectionPrefix}${digits}`;
  });

  const matchingStudents = await User.find({ role: 'STUDENT', rollNo: { $in: targetRollNos } });
  const enrolledSet = new Set(labroom.students.map((id) => id.toString()));
  const newStudents = [];

  for (const student of matchingStudents) {
    if (labroom.students.length >= labroom.maxCapacity) break;
    const studentIdStr = student._id.toString();
    if (!enrolledSet.has(studentIdStr)) {
      labroom.students.push(student._id);
      enrolledSet.add(studentIdStr);
      newStudents.push(student);
    }
  }

  await labroom.save();
  await labroom.populate('students', 'name rollNo registrationNo email personalNotificationEmail');

  if (newStudents.length > 0) {
    const markPromises = newStudents.map((student) => {
      return LabMark.findOneAndUpdate(
        { labroom: targetLabId, student: student._id },
        { 
          $setOnInsert: { 
            labroom: targetLabId, 
            student: student._id, 
            labTasks: [], quizzes: [], assignments: [], presentations: [], labParticipation: [], problemSolving: [], homework: [], specialMarks: [], labTests: [],
            vivas: [], projects: [], finalProject: [], labMids: [], labFinals: [],
            labActivities: [], labBehavior: [], labWorksheets: [], troubleshooting: [] 
          } 
        },
        { upsert: true, returnDocument: 'after' }
      );
    });
    await Promise.all(markPromises);

    await Promise.all(
      newStudents.map(async (student) => {
        const studentEmail = student.personalNotificationEmail || student.email;
        if (studentEmail && !studentEmail.includes('@temp.pucit.edu.pk')) {
          await sendStyledEmail({
            to: studentEmail,
            subject: `Enrolled in ${labroom.labName}`,
            title: `Lab Enrollment: ${labroom.labName}`,
            bodyText: `You have been officially enrolled in lab <strong>${labroom.labName} (${labroom.sectionPrefix})</strong>.`,
            details: [
              { label: 'Credit Hours', value: labroom.creditHours },
              { label: 'Instructor', value: labroom.teacher?.name || labroom.placeholderTeacherName }
            ]
          });
        }
      })
    );
  }

  res.status(200).json({
    status: 'success',
    message: `Successfully added ${newStudents.length} students via suffix list!`,
    data: { labroom, addedCount: newStudents.length },
  });
});

// =============================================================================
// 13 (Extended). BULK RANGE ENROLLMENT
// =============================================================================
exports.addBulkLabStudentsByRange = catchAsync(async (req, res, next) => {
  const { labroomId, startRoll, endRoll } = req.body;
  const targetLabId = labroomId || req.params.labroomId;

  if (!targetLabId || startRoll === undefined || endRoll === undefined) {
    return next(new AppError('Labroom ID, startRoll, and endRoll are required!', 400));
  }

  const labroom = await Labroom.findById(targetLabId).populate('teacher', 'name email personalNotificationEmail');
  if (!labroom) return next(new AppError('Labroom not found!', 404));

  const start = parseInt(startRoll, 10);
  const end = parseInt(endRoll, 10);

  if (isNaN(start) || isNaN(end) || start > end) {
    return next(new AppError('Invalid range provided. Start must be less than or equal to End.', 400));
  }

  const targetRollNos = [];
  for (let i = start; i <= end; i++) {
    const paddedNum = i.toString().padStart(3, '0');
    targetRollNos.push(`${labroom.sectionPrefix}${paddedNum}`);
  }

  const matchingStudents = await User.find({ role: 'STUDENT', rollNo: { $in: targetRollNos } });
  const enrolledSet = new Set(labroom.students.map((id) => id.toString()));
  const newStudents = [];

  for (const student of matchingStudents) {
    if (labroom.students.length >= labroom.maxCapacity) break;
    const studentIdStr = student._id.toString();
    if (!enrolledSet.has(studentIdStr)) {
      labroom.students.push(student._id);
      enrolledSet.add(studentIdStr);
      newStudents.push(student);
    }
  }

  await labroom.save();
  await labroom.populate('students', 'name rollNo registrationNo email personalNotificationEmail');

  if (newStudents.length > 0) {
    const markPromises = newStudents.map((student) => {
      return LabMark.findOneAndUpdate(
        { labroom: targetLabId, student: student._id },
        { 
          $setOnInsert: { 
            labroom: targetLabId, 
            student: student._id, 
            labTasks: [], quizzes: [], assignments: [], presentations: [], labParticipation: [], problemSolving: [], homework: [], specialMarks: [], labTests: [],
            vivas: [], projects: [], finalProject: [], labMids: [], labFinals: [],
            labActivities: [], labBehavior: [], labWorksheets: [], troubleshooting: [] 
          } 
        },
        { upsert: true, returnDocument: 'after' }
      );
    });
    await Promise.all(markPromises);

    await Promise.all(
      newStudents.map(async (student) => {
        const studentEmail = student.personalNotificationEmail || student.email;
        if (studentEmail && !studentEmail.includes('@temp.pucit.edu.pk')) {
          await sendStyledEmail({
            to: studentEmail,
            subject: `Enrolled in ${labroom.labName}`,
            title: `Lab Enrollment: ${labroom.labName}`,
            bodyText: `You have been officially enrolled in lab <strong>${labroom.labName} (${labroom.sectionPrefix})</strong>.`,
            details: [
              { label: 'Credit Hours', value: labroom.creditHours },
              { label: 'Instructor', value: labroom.teacher?.name || labroom.placeholderTeacherName }
            ]
          });
        }
      })
    );
  }

  res.status(200).json({
    status: 'success',
    message: `Successfully enrolled ${newStudents.length} students in bulk range!`,
    data: { labroom, addedCount: newStudents.length },
  });
});

// =============================================================================
// 14. ADD DROP / SENIORS LIST ENROLLMENT
// =============================================================================
exports.addDropLabSeniorsList = catchAsync(async (req, res, next) => {
  const { labroomId, rollNumbers } = req.body;
  const targetLabId = labroomId || req.params.labroomId;

  if (!targetLabId || !Array.isArray(rollNumbers) || rollNumbers.length === 0) {
    return next(new AppError('Labroom ID and rollNumbers array are required!', 400));
  }

  const labroom = await Labroom.findById(targetLabId).populate('teacher', 'name email personalNotificationEmail');
  if (!labroom) return next(new AppError('Labroom not found!', 404));

  const cleanRolls = rollNumbers.map((r) => r.trim().toUpperCase());
  const matchingStudents = await User.find({ 
    role: 'STUDENT', 
    $or: [{ rollNo: { $in: cleanRolls } }, { registrationNo: { $in: cleanRolls } }] 
  });

  const enrolledSet = new Set(labroom.students.map((id) => id.toString()));
  const newStudents = [];

  for (const student of matchingStudents) {
    if (labroom.students.length >= labroom.maxCapacity) break;
    const studentIdStr = student._id.toString();
    if (!enrolledSet.has(studentIdStr)) {
      labroom.students.push(student._id);
      enrolledSet.add(studentIdStr);
      newStudents.push(student);
    }
  }

  await labroom.save();
  await labroom.populate('students', 'name rollNo registrationNo email personalNotificationEmail');

  if (newStudents.length > 0) {
    const markPromises = newStudents.map((student) => {
      return LabMark.findOneAndUpdate(
        { labroom: targetLabId, student: student._id },
        { 
          $setOnInsert: { 
            labroom: targetLabId, 
            student: student._id, 
            labTasks: [], quizzes: [], assignments: [], presentations: [], labParticipation: [], problemSolving: [], homework: [], specialMarks: [], labTests: [],
            vivas: [], projects: [], finalProject: [], labMids: [], labFinals: [],
            labActivities: [], labBehavior: [], labWorksheets: [], troubleshooting: [] 
          } 
        },
        { upsert: true, returnDocument: 'after' }
      );
    });
    await Promise.all(markPromises);

    await Promise.all(
      newStudents.map(async (student) => {
        const studentEmail = student.personalNotificationEmail || student.email;
        if (studentEmail && !studentEmail.includes('@temp.pucit.edu.pk')) {
          await sendStyledEmail({
            to: studentEmail,
            subject: `Enrolled in ${labroom.labName}`,
            title: `Lab Enrollment: ${labroom.labName}`,
            bodyText: `You have been officially added as an add/drop or senior student in lab <strong>${labroom.labName} (${labroom.sectionPrefix})</strong>.`,
            details: [
              { label: 'Credit Hours', value: labroom.creditHours },
              { label: 'Instructor', value: labroom.teacher?.name || labroom.placeholderTeacherName }
            ]
          });
        }
      })
    );
  }

  res.status(200).json({
    status: 'success',
    message: `Successfully added ${newStudents.length} add/drop senior students to lab!`,
    data: { labroom, addedCount: newStudents.length },
  });
});

// =============================================================================
// 15. GET LAB MARKSHEET
// =============================================================================
exports.getLabroomMarks = catchAsync(async (req, res, next) => {
  const { labroomId } = req.params;

  const labroom = await Labroom.findById(labroomId);
  if (!labroom) return next(new AppError('Labroom not found!', 404));

  let filter = { labroom: labroomId };

  if (req.user.role === 'STUDENT') {
    filter.student = req.user._id;
  } else {
    const isStaff = await verifyLabStaff(req.user._id, req.user.role, labroomId);
    if (!isStaff) {
      return next(new AppError('Unauthorized to view lab marksheet.', 403));
    }
  }

  const marks = await LabMark.find(filter)
    .populate('student', 'name rollNo registrationNo email personalNotificationEmail');

  res.status(200).json({
    status: 'success',
    results: marks.length,
    data: { marks },
  });
});

// =============================================================================
// 16. WHOLE-CLASS & RANGE LAB BATCH RESULTS UPLOAD
// =============================================================================
exports.updateWholeClassLabMarks = catchAsync(async (req, res, next) => {
  const { labroomId } = req.params;
  const { category, title, totalMarks, studentScores } = req.body; 

  const isStaff = await verifyLabStaff(req.user._id, req.user.role, labroomId);
  if (!isStaff) return next(new AppError('Unauthorized to upload lab marks.', 403));

  const labroom = await Labroom.findById(labroomId).populate('students', 'name email personalNotificationEmail rollNo');
  if (!labroom) return next(new AppError('Labroom not found!', 404));

  if (!Array.isArray(studentScores) || studentScores.length === 0) {
    return next(new AppError('studentScores array is required for lab updates!', 400));
  }

  const cleanCategory = (category || '').trim();
  const targetKey = getNormalizedLabTargetKey(cleanCategory);
  const parsedTotal = Number(totalMarks);
  const cleanTitle = title.trim();

  const notificationPromises = [];

  for (const scoreEntry of studentScores) {
    let markRec = await LabMark.findOne({ labroom: labroomId, student: scoreEntry.studentId });
    if (!markRec) {
      markRec = await LabMark.create({ 
        labroom: labroomId, 
        student: scoreEntry.studentId, 
        labTasks: [], quizzes: [], assignments: [], presentations: [], labParticipation: [], problemSolving: [], homework: [], specialMarks: [], labTests: [],
        vivas: [], projects: [], finalProject: [], labMids: [], labFinals: [],
        labActivities: [], labBehavior: [], labWorksheets: [], troubleshooting: [] 
      });
    }

    const isAbsent = Boolean(scoreEntry.isAbsent);
    const obtained = isAbsent ? 0 : Number(scoreEntry.obtainedMarks || 0);
    const itemPayload = { title: cleanTitle, totalMarks: parsedTotal, obtainedMarks: obtained, isAbsent };

    if (!markRec[targetKey]) markRec[targetKey] = [];
    const idx = markRec[targetKey].findIndex(item => item.title.trim().toLowerCase() === cleanTitle.toLowerCase());
    if (idx > -1) {
      markRec[targetKey][idx] = { ...markRec[targetKey][idx], ...itemPayload };
    } else {
      markRec[targetKey].push(itemPayload);
    }
    await markRec.save();

    const studentObj = labroom.students.find(s => s._id.toString() === scoreEntry.studentId.toString());
    if (studentObj) {
      const studentEmail = studentObj.personalNotificationEmail || studentObj.email;
      if (studentEmail && !studentEmail.includes('@temp.pucit.edu.pk')) {
        notificationPromises.push(
          sendStyledEmail({
            to: studentEmail,
            subject: `Lab Marks Updated: ${labroom.labName} - ${cleanTitle}`,
            title: `Lab Evaluation: ${cleanTitle}`,
            bodyText: `Your marks for <strong>${cleanTitle}</strong> in lab <strong>${labroom.labName}</strong> have been updated.`,
            details: [
              { label: 'Lab Course', value: labroom.labName },
              { label: 'Activity', value: cleanTitle },
              { label: 'Obtained / Total', value: `${isAbsent ? 'Absent (0)' : obtained} / ${parsedTotal}` }
            ]
          }).catch(err => console.warn('Email send warning:', err.message))
        );
      }
    }
  }

  await Promise.all(notificationPromises);

  res.status(200).json({
    status: 'success',
    message: `Lab marks successfully uploaded/updated for ${studentScores.length} students with targeted notifications!`,
  });
});

// =============================================================================
// 17. ANONYMOUS LAB COMPLAINT SYSTEM
// =============================================================================
exports.submitLabComplaint = catchAsync(async (req, res, next) => {
  const { labroomId } = req.params;
  const { message } = req.body;

  if (!message || !String(message).trim()) {
    return next(new AppError('Feedback message cannot be empty!', 400));
  }
  if (String(message).trim().length > 2000) {
    return next(new AppError('Feedback message must be 2000 characters or fewer.', 400));
  }

  const labroom = await Labroom.findById(labroomId);
  if (!labroom) return next(new AppError('Labroom not found!', 404));

  const isEnrolled = (labroom.students || []).some((id) => id.toString() === req.user._id.toString());
  if (!isEnrolled) {
    return next(new AppError('Only students enrolled in this labroom can submit feedback.', 403));
  }

  labroom.complaints.push({ message: message.trim() });
  await labroom.save();

  // Anonymous lab feedback goes straight to the instructor and TAs as an
  // in-app notification + Web Push (no email, no student identity).
  await notifyRoomStaff(labroom, {
    title: 'New anonymous lab feedback',
    body: `A student submitted anonymous feedback in ${labroom.labName || 'your lab'}. Tap to review it.`,
    url: `/labrooms/${labroom._id}`,
    kind: 'feedback',
    excludeUserId: req.user._id,
  });

  res.status(201).json({
    status: 'success',
    message: 'Anonymous lab feedback submitted successfully.',
  });
});

exports.getLabComplaints = catchAsync(async (req, res, next) => {
  const { labroomId } = req.params;
  const labroom = await Labroom.findById(labroomId);
  
  if (!labroom) return next(new AppError('Labroom not found!', 404));

  const isStaff = await verifyLabStaff(req.user._id, req.user.role, labroomId);
  if (!isStaff) return next(new AppError('Unauthorized to view lab feedback.', 403));

  // Soft-deleted entries stay out of the default view but are recoverable by an
  // admin asking for `includeDeleted`, which matters because these are anonymous:
  // a mistaken delete destroys the only copy of who said what.
  const includeDeleted = req.query.includeDeleted === 'true' && req.user.role === 'ADMIN';
  const all = labroom.complaints || [];
  const visible = includeDeleted ? all : all.filter((c) => !c.deletedAt);

  const viewerId = String(req.user._id);
  const peek = req.query.peek === '1';
  const unreadCount = all.filter(
    (c) => !c.deletedAt && !(c.readBy || []).some((id) => String(id) === viewerId)
  ).length;

  let changed = false;
  const complaints = visible.map((c) => {
    const read = (c.readBy || []).some((id) => String(id) === viewerId);
    if (!read) {
      c.readBy.push(req.user._id);
      changed = true;
    }
    return {
      _id: c._id,
      message: c.message,
      createdAt: c.createdAt,
      // Captured before the auto-mark below so the first view can still label
      // freshly-arrived items as NEW. A `peek` call must not clear the badge.
      read,
      deletedAt: c.deletedAt || null
    };
  });

  // Opening the list marks everything visible as read for this viewer only, so
  // each staff member keeps an independent unread count. The count is computed
  // above, before that marking, so the badge reflects the pre-open state.
  if (changed && !peek) await labroom.save();

  res.status(200).json({
    status: 'success',
    data: { complaints, unreadCount },
  });
});

// PATCH /labrooms/:labroomId/complaints/read
exports.markLabComplaintsRead = catchAsync(async (req, res, next) => {
  const { labroomId } = req.params;
  const { complaintIds } = req.body;

  const isStaff = await verifyLabStaff(req.user._id, req.user.role, labroomId);
  if (!isStaff) return next(new AppError('Unauthorized to view lab feedback.', 403));

  const labroom = await Labroom.findById(labroomId);
  if (!labroom) return next(new AppError('Labroom not found!', 404));

  const viewerId = String(req.user._id);
  const wanted = Array.isArray(complaintIds) && complaintIds.length
    ? new Set(complaintIds.map(String))
    : null;

  for (const c of labroom.complaints || []) {
    if (c.deletedAt) continue;
    if (wanted && !wanted.has(String(c._id))) continue;
    if ((c.readBy || []).some((id) => String(id) === viewerId)) continue;
    c.readBy.push(req.user._id);
  }

  await labroom.save();

  res.status(200).json({
    status: 'success',
    message: 'Feedback marked as read.',
  });
});

// DELETE /labrooms/:labroomId/complaints/:complaintId  (admin only)
exports.deleteLabComplaint = catchAsync(async (req, res, next) => {
  const { labroomId, complaintId } = req.params;

  // Removal is destructive and the entry is anonymous, so it is deliberately
  // narrower than viewing: admins only.
  if (req.user.role !== 'ADMIN') {
    return next(new AppError('Only admins can delete anonymous feedback.', 403));
  }

  const labroom = await Labroom.findById(labroomId);
  if (!labroom) return next(new AppError('Labroom not found!', 404));

  const complaint = (labroom.complaints || []).id(complaintId);
  if (!complaint) return next(new AppError('Feedback not found!', 404));

  // Soft delete so the audit trail survives and the badge logic can filter it.
  complaint.deletedAt = new Date();
  complaint.deletedBy = req.user._id;
  await labroom.save();

  res.status(200).json({
    status: 'success',
    message: 'Feedback deleted.',
  });
});

// =============================================================================
// 18. CREATE & DELETE GRADED LAB ITEM
// =============================================================================
exports.createLabGradedItem = catchAsync(async (req, res, next) => {
  const { labroomId } = req.params;
  const { category, title, totalMarks, rangeStart, rangeEnd, hasViva } = req.body;

  const isStaff = await verifyLabStaff(req.user._id, req.user.role, labroomId);
  if (!isStaff) return next(new AppError('Unauthorized to create lab items.', 403));

  const labroom = await Labroom.findById(labroomId).populate('students', 'name rollNo');
  if (!labroom) return next(new AppError('Labroom not found!', 404));

  const cleanCategory = category ? category.trim() : '';
  const trimmedTitle = title ? title.trim() : '';
  const tMarks = Number(totalMarks) || 10;
  const targetKey = getNormalizedLabTargetKey(cleanCategory);

  // Enforce single-entry constraint for unique lab exams if applicable
  if (['labMids', 'labFinals', 'finalProject'].includes(targetKey)) {
    if (labroom[targetKey] && labroom[targetKey].length > 0) {
      return next(new AppError(`Only one ${targetKey} entry is allowed per labroom.`, 400));
    }
  }

  let targetStudents = labroom.students;
  const hasRange = rangeStart !== undefined && rangeStart !== null && rangeEnd !== undefined && rangeEnd !== null && rangeStart !== '' && rangeEnd !== '';

  if (hasRange && !['labMids', 'labFinals', 'finalProject'].includes(targetKey)) {
    const startIdx = parseInt(rangeStart, 10) - 1;
    const endIdx = parseInt(rangeEnd, 10);
    
    if (isNaN(startIdx) || isNaN(endIdx) || startIdx < 0 || startIdx >= endIdx) {
      return next(new AppError('Invalid student range specified for lab marksheet creation.', 400));
    }

    const sortedStudents = [...labroom.students].sort((a, b) => {
      const rollA = (a.rollNo || '').toLowerCase();
      const rollB = (b.rollNo || '').toLowerCase();
      return rollA.localeCompare(rollB, undefined, { numeric: true, sensitivity: 'base' });
    });

    targetStudents = sortedStudents.slice(startIdx, endIdx);
    if (targetStudents.length === 0) {
      return next(new AppError('No students found within the specified range.', 400));
    }
  }

  if (!labroom[targetKey]) labroom[targetKey] = [];

  // Omitted hasViva means OFF, matching every other viva write path. The creation
  // dialog always sends the toggle's live value, so an absent flag is an older
  // client and must not flip an existing activity's viva gate.
  const vivaEnabled = hasViva === true || hasViva === 'true';

  if (['labMids', 'labFinals', 'finalProject'].includes(targetKey)) {
    labroom[targetKey] = [{ title: trimmedTitle, totalMarks: tMarks, hasViva: vivaEnabled }];
  } else {
    const exists = labroom[targetKey].some(i => i.title.toLowerCase() === trimmedTitle.toLowerCase());
    if (!exists) {
      labroom[targetKey].push({ title: trimmedTitle, totalMarks: tMarks, hasViva: vivaEnabled });
    }
  }
  await labroom.save();

  // Seeded rows start ungraded. hasViva is carried onto them so the sheet shows
  // the viva column, but vivaMarks stays null until a viva is actually recorded.
  const itemPayload = { title: trimmedTitle, totalMarks: tMarks, obtainedMarks: 0, isAbsent: false, hasViva: vivaEnabled, vivaMarks: null };
  const studentIdsToInit = targetStudents.map(st => st._id);

  for (const studId of studentIdsToInit) {
    let markDoc = await LabMark.findOne({ labroom: labroomId, student: studId });
    if (!markDoc) {
      markDoc = await LabMark.create({
        labroom: labroomId,
        student: studId,
        labTasks: [], quizzes: [], assignments: [], presentations: [], labParticipation: [], problemSolving: [], homework: [], specialMarks: [], labTests: [],
        vivas: [], projects: [], finalProject: [], labMids: [], labFinals: [],
        labActivities: [], labBehavior: [], labWorksheets: [], troubleshooting: []
      });
    }

    if (!markDoc[targetKey]) markDoc[targetKey] = [];
    
    if (['labMids', 'labFinals', 'finalProject'].includes(targetKey)) {
      markDoc[targetKey] = [itemPayload];
    } else {
      const itemIdx = markDoc[targetKey].findIndex(i => i.title.trim().toLowerCase() === trimmedTitle.toLowerCase());
      if (itemIdx === -1) {
        markDoc[targetKey].push(itemPayload);
      }
    }
    await markDoc.save();
  }

  res.status(201).json({
    status: 'success',
    message: hasRange ? `Lab marksheet created successfully for students range (${rangeStart} to ${rangeEnd})!` : 'Lab evaluation item created successfully for whole class!',
    data: { labroom, targetedCount: targetStudents.length },
  });
});

exports.deleteLabGradedItem = catchAsync(async (req, res, next) => {
  const { labroomId } = req.params;
  const { category, title } = req.body;

  const isStaff = await verifyLabStaff(req.user._id, req.user.role, labroomId);
  if (!isStaff) return next(new AppError('Unauthorized to delete lab items.', 403));

  const labroom = await Labroom.findById(labroomId);
  if (!labroom) return next(new AppError('Labroom not found!', 404));

  const cleanTitle = (title || '').trim();
  const cleanCategory = (category || '').trim();
  const targetKey = getNormalizedLabTargetKey(cleanCategory);

  const markDocs = await LabMark.find({ labroom: labroomId }).lean();
  const escapedTitle = cleanTitle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

  if (['labMids', 'labFinals', 'finalProject'].includes(targetKey)) {
    const removedIds = publicIdsFromMarkRows(markDocs.map((mark) => mark[targetKey]).filter(Boolean));
    labroom[targetKey] = [];
    await labroom.save();
    await LabMark.updateMany(
      { labroom: labroomId },
      { $set: { [targetKey]: [] } }
    );
    await safeDestroyPublicIds(removedIds);
  } else {
    if (!labroom[targetKey]) {
      return next(new AppError('Invalid lab category type.', 400));
    }
    const beforeCount = labroom[targetKey].length;
    labroom[targetKey] = labroom[targetKey].filter(i => i.title.toLowerCase() !== cleanTitle.toLowerCase());
    if (labroom[targetKey].length === beforeCount) {
      return next(new AppError(`Lab item "${cleanTitle}" not found.`, 404));
    }
    const removedIds = publicIdsFromMarkRows(markDocs.flatMap((mark) =>
      (mark[targetKey] || []).filter((row) => row.title.trim().toLowerCase() === cleanTitle.toLowerCase())
    ));
    await labroom.save();

    await LabMark.updateMany(
      { labroom: labroomId },
      { $pull: { [targetKey]: { title: { $regex: new RegExp(`^${escapedTitle}$`, 'i') } } } }
    );
    await safeDestroyPublicIds(removedIds);
  }

  res.status(200).json({
    status: 'success',
    message: `Lab item successfully deleted!`,
    data: { labroom },
  });
});

// =============================================================================
// 19. POST LAB NOTICE
// =============================================================================
exports.postLabNotice = catchAsync(async (req, res, next) => {
  const { labroomId } = req.params;
  const { title, content, attachment, attachments } = req.body;

  if (!title || !content) {
    return next(new AppError('Notice title and content are required!', 400));
  }

  const isStaff = await verifyLabStaff(req.user._id, req.user.role, labroomId);
  if (!isStaff) return next(new AppError('Unauthorized to post lab notices.', 403));

  const labroom = await Labroom.findById(labroomId).populate('students', 'email personalNotificationEmail');
  if (!labroom) return next(new AppError('Labroom not found!', 404));

  // The browser uploads attachments directly to Cloudinary, so the URLs arrive
  // client-controlled. Validate each one here rather than trusting them. Newer
  // clients send an `attachments` array; older ones still send a single
  // `attachment`, which is folded into the same list for one code path.
  const incomingAttachments = Array.isArray(attachments) && attachments.length > 0
    ? attachments
    : (attachment ? [attachment] : []);
  const attachmentsCheck = normaliseNoticeAttachments(incomingAttachments);
  if (!attachmentsCheck.ok) return next(new AppError(attachmentsCheck.message, 400));
  const normalisedAttachments = attachmentsCheck.attachments;
  const normalisedAttachment = normalisedAttachments[0] || normaliseNoticeAttachment(null).attachment;

  const newNotice = {
    title: title.trim(),
    content: content.trim(),
    author: req.user._id,
    authorName: req.user.name,
    attachment: normalisedAttachment,
    attachments: normalisedAttachments,
    createdAt: new Date(),
  };

  labroom.notices.push(newNotice);
  await labroom.save();

  // Re-read the persisted subdocument. Mongoose assigns _id during save, so the
  // plain object we pushed has no _id - returning it would hand the client a
  // notice it cannot later edit or delete.
  const savedNotice = labroom.notices[labroom.notices.length - 1];

  if (labroom.students && labroom.students.length > 0) {
    const baseUrl = clientBaseUrl();
    const noticeLink = baseUrl ? `${baseUrl}/labrooms/${labroom._id}?notice=${savedNotice._id}` : '';
    const noticePromises = labroom.students.map(async (student) => {
      const studentEmail = student.personalNotificationEmail || student.email;
      if (studentEmail && !studentEmail.includes('@temp.pucit.edu.pk')) {
        await sendStyledEmail({
          to: studentEmail,
          subject: `Lab Notice: ${labroom.labName} - ${newNotice.title}`,
          title: `Lab Announcement: ${newNotice.title}`,
          bodyText: `<strong>${escapeEmailHtml(req.user.name)}</strong> posted a new notice in lab <strong>${escapeEmailHtml(labroom.labName)}</strong>.<br><br><span style="color:#e4e4e7;">${emailPlainText(newNotice.content)}</span>`,
          details: [
            { label: 'Lab Course', value: labroom.labName },
            { label: 'Notice Title', value: newNotice.title },
            { label: 'Posted By', value: formatActor(req.user) }
          ],
          kind: 'notice',
          actionUrl: noticeLink,
          actionLabel: 'View Details in Portal'
        });
      }
    });
    await Promise.all(noticePromises).catch(err => console.warn('Failed to dispatch lab notice emails:', err));
  }

  res.status(201).json({
    status: 'success',
    message: 'Lab notice published successfully!',
    data: { notice: savedNotice },
  });
});

// Helper: Who may edit or delete a notice. Posting only needs "is staff", but
// rewriting or removing somebody else's announcement is a stronger right, so it
// is limited to the author, the labroom's assigned teacher, or an admin.
const canManageLabNotice = (labroom, user) => {
  if (user.role === 'ADMIN') return true;
  if (labroom.teacher && labroom.teacher.toString() === user._id.toString()) return true;
  return false;
};

// PATCH /labrooms/:labroomId/notices/:noticeId
exports.updateLabNotice = catchAsync(async (req, res, next) => {
  const { labroomId, noticeId } = req.params;
  const { title, content, attachment, attachments } = req.body;

  if (!title || !content) {
    return next(new AppError('Notice title and content are required!', 400));
  }

  const labroom = await Labroom.findById(labroomId);
  if (!labroom) return next(new AppError('Labroom not found!', 404));

  const notice = labroom.notices.id(noticeId);
  if (!notice) return next(new AppError('Notice not found!', 404));

  const isAuthor = notice.author && notice.author.toString() === req.user._id.toString();
  if (!isAuthor && !canManageLabNotice(labroom, req.user)) {
    return next(new AppError('You can only edit your own notices.', 403));
  }

  notice.title = title.trim();
  notice.content = content.trim();

  // Attachments are only touched when the client actually supplies them, so
  // editing just the text keeps every existing file. A full array replaces the
  // set and refreshes the legacy single field; a lone legacy attachment keeps
  // its original single-file behaviour without wiping any stored array.
  const removedIds = [];
  if (Array.isArray(attachments) && attachments.length > 0) {
    const attachmentsCheck = normaliseNoticeAttachments(attachments);
    if (!attachmentsCheck.ok) return next(new AppError(attachmentsCheck.message, 400));
    const nextIds = new Set(attachmentsCheck.attachments.flatMap((a) => publicIdsFromAttachment(a)));
    removedIds.push(...publicIdsFromNotice(notice).filter((id) => !nextIds.has(id)));
    notice.attachments = attachmentsCheck.attachments;
    notice.attachment = attachmentsCheck.attachments[0] || normaliseNoticeAttachment(null).attachment;
  } else if (attachment && typeof attachment === 'object' && attachment.url) {
    const attachmentCheck = normaliseNoticeAttachment(attachment);
    if (!attachmentCheck.ok) return next(new AppError(attachmentCheck.message, 400));
    notice.attachment = attachmentCheck.attachment;
  }

  notice.updatedAt = new Date();
  await labroom.save();
  if (removedIds.length) await safeDestroyPublicIds(removedIds);

  res.status(200).json({
    status: 'success',
    message: 'Lab notice updated successfully!',
    data: { notice },
  });
});

// DELETE /labrooms/:labroomId/notices/:noticeId
exports.deleteLabNotice = catchAsync(async (req, res, next) => {
  const { labroomId, noticeId } = req.params;

  const labroom = await Labroom.findById(labroomId);
  if (!labroom) return next(new AppError('Labroom not found!', 404));

  const notice = labroom.notices.id(noticeId);
  if (!notice) return next(new AppError('Notice not found!', 404));

  const isAuthor = notice.author && notice.author.toString() === req.user._id.toString();
  if (!isAuthor && !canManageLabNotice(labroom, req.user)) {
    return next(new AppError('You can only delete your own notices.', 403));
  }

  const ids = publicIdsFromNotice(notice);
  notice.deleteOne();
  await labroom.save();
  await safeDestroyPublicIds(ids);

  res.status(200).json({
    status: 'success',
    message: 'Lab notice deleted successfully!',
  });
});

// =============================================================================
// 20. UPDATE LABROOM SETTINGS
// =============================================================================
exports.updateLabroomSettings = catchAsync(async (req, res, next) => {
  const { labroomId } = req.params;
  const { labName, sectionPrefix, maxCapacity, placeholderTeacherName, sessionalActivities, colorKey, totalMarks } = req.body;

  // totalMarks is selected too so changing it can be detected and trigger a refresh
  // of every cached grade.
  const currentLabroom = await Labroom.findOne({ _id: labroomId, isActive: true })
    .select('sessionalActivities totalMarks')
    .lean();
  if (!currentLabroom) return next(new AppError('Active labroom not found!', 404));

  const updateData = {};
  if (labName) updateData.labName = labName.trim();
  if (sectionPrefix) updateData.sectionPrefix = sectionPrefix.trim().toUpperCase();
  if (maxCapacity) updateData.maxCapacity = Number(maxCapacity);
  if (placeholderTeacherName !== undefined) updateData.placeholderTeacherName = placeholderTeacherName.trim();
  if (colorKey !== undefined) updateData.colorKey = normaliseRoomColor(colorKey);
  // The lab's total solid marks. Activity percentages are percentages OF this
  // number, so editing it rescales the marks students are awarded without
  // touching any percentage.
  if (totalMarks !== undefined && totalMarks !== null && totalMarks !== '') {
    const parsed = Number(totalMarks);
    if (!Number.isFinite(parsed) || parsed < 1) {
      return next(new AppError('Total lab marks must be a number of at least 1!', 400));
    }
    updateData.totalMarks = parsed;
  }
  if (Array.isArray(sessionalActivities)) {
    updateData.sessionalActivities = sessionalActivities.map(a => ({
      category: a.category.trim(),
      allocatedMarks: Number(a.allocatedMarks) || 0
    }));

    // Carry scores over only for a genuine rename. Pairing by index (the previous
    // behaviour) moved scores into the wrong activity whenever a row was added,
    // removed or reordered.
    const migrations = planActivityMigrations(
      currentLabroom.sessionalActivities,
      updateData.sessionalActivities,
      getNormalizedLabTargetKey
    );

    for (const { fromKey, toKey } of migrations) {
      await migrateLabActivityMarks(labroomId, fromKey, toKey);
    }
  }

  // A change to the lab's total marks leaves every percentage untouched (activity
  // weights are percentages of it, not absolute marks), but it DOES change the
  // grade-bearing numbers a reader derives, so the cached marks are refreshed too.
  const totalMarksWasEdited =
    updateData.totalMarks !== undefined &&
    Number(updateData.totalMarks) !== Number(currentLabroom.totalMarks);

  // Set when the activities or their percentages actually changed. Recalculation
  // has to wait until the new weights are persisted, otherwise it re-derives the
  // results from the old weighting and changes nothing.
  const activitiesWereEdited =
    Array.isArray(updateData.sessionalActivities) &&
    activitiesChanged(currentLabroom.sessionalActivities, updateData.sessionalActivities);
  const shouldRecalculateGrades = activitiesWereEdited || totalMarksWasEdited;

  const labroom = await Labroom.findByIdAndUpdate(
    labroomId,
    updateData,
    { returnDocument: 'after' }
  )
    .populate('teacher', 'name email personalNotificationEmail')
    .populate('tas', 'name rollNo email personalNotificationEmail')
    .populate('students', 'name rollNo registrationNo email personalNotificationEmail');

  if (!labroom) return next(new AppError('Labroom not found!', 404));

  // The new activity percentages are persisted now, so re-derive every stored
  // student percentage from them.
  if (shouldRecalculateGrades) {
    const { updated, failed } = await recalculateLabGrades(labroomId);
    if (failed > 0) {
      console.warn(
        `updateLabroomSettings: ${failed} of ${updated + failed} lab marks could not be recalculated for labroom ${labroomId}`
      );
    }
  }

  res.status(200).json({
    status: 'success',
    message: 'Labroom settings updated successfully!',
    data: { labroom },
  });
});

// =============================================================================
// 21. LOOKUP HELPERS
// =============================================================================
exports.lookupLabTA = catchAsync(async (req, res, next) => {
  const { rollNo } = req.body;
  if (!rollNo) return next(new AppError('Roll number or registration number is required!', 400));

  const cleanInput = rollNo.trim();
  const user = await User.findOne({ 
    $or: [{ rollNo: cleanInput.toUpperCase() }, { registrationNo: cleanInput }] 
  });

  if (!user) return res.status(404).json({ status: 'fail', data: { status: 'not_found', message: 'User account not found.' } });

  res.status(200).json({ status: 'success', data: { status: 'found', user } });
});

exports.lookupLabTeacher = catchAsync(async (req, res, next) => {
  const { rollNo } = req.body;
  if (!rollNo) return next(new AppError('Teacher email, roll number, or ID is required!', 400));

  const cleanInput = rollNo.trim();
  const query = cleanInput.includes('@') 
    ? { email: cleanInput.toLowerCase(), role: { $in: ['TEACHER', 'ADMIN'] } }
    : { $or: [{ rollNo: cleanInput.toUpperCase() }, { registrationNo: cleanInput }], role: { $in: ['TEACHER', 'ADMIN'] } };

  const user = await User.findOne(query);
  if (!user) return res.status(404).json({ status: 'fail', data: { status: 'not_found', message: 'Teacher account not found.' } });

  res.status(200).json({ status: 'success', data: { status: 'found', user } });
});

// =============================================================================
// 22. GET BULK LAB MARK SHEET
// =============================================================================
exports.getBulkLabMarkSheet = catchAsync(async (req, res, next) => {
  const { labroomId } = req.params;

const labroom = await Labroom.findById(labroomId)
    .populate('students', 'name rollNo email personalNotificationEmail')
    .populate('tas', 'name')
    .lean();

  if (!labroom) {
    return next(new AppError('Labroom not found!', 404));
  }

  const existingMarks = await LabMark.find({ labroom: labroomId }).lean();

  // Order students by roll number: section-prefix regulars by trailing digits,
  // then add/drop students alphabetically.
  const prefix = (labroom.sectionPrefix || '').toUpperCase();
  const regular = [];
  const addDrop = [];

  (labroom.students || []).forEach((student) => {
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

  res.status(200).json({
    status: "success",
    data: {
      labroom: {
        _id: labroom._id,
        labName: labroom.labName,
        sectionPrefix: labroom.sectionPrefix,
        labTasks: labroom.labTasks || [],
        labTests: labroom.labTests || [],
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
        vivas: labroom.vivas || [],
        projects: labroom.projects || [],
        finalProject: labroom.finalProject || [],
        labMids: labroom.labMids || [],
        labFinals: labroom.labFinals || [],
        labActivities: labroom.labActivities || [],
        labBehavior: labroom.labBehavior || [],
        labWorksheets: labroom.labWorksheets || [],
        troubleshooting: labroom.troubleshooting || [],
        sessionalActivities: labroom.sessionalActivities || [],
        tas: (labroom.tas || []).map((ta) => ({ _id: ta?._id || ta, name: ta?.name || '' }))
      },
      students: sortedStudents,
      existingMarks,
    },
  });
});

// =============================================================================
// 23. GET UNASSIGNED STUDENTS FOR A LAB EVALUATION ITEM
// =============================================================================
exports.getUnassignedLabStudents = catchAsync(async (req, res, next) => {
  const { labroomId } = req.params;
  const { category, title } = req.query;

  if (!category || !title) {
    return next(new AppError('Category and item title are required!', 400));
  }

  const labroom = await Labroom.findById(labroomId).populate('students', 'name rollNo').lean();
  if (!labroom) return next(new AppError('Labroom not found!', 404));

  const markDocs = await LabMark.find({ labroom: labroomId }).lean();
  const targetKey = getNormalizedLabTargetKey(category);
  const cleanTitle = title.trim().toLowerCase();

  const gradedStudentIds = new Set();
  markDocs.forEach(doc => {
    const itemsList = doc[targetKey] || [];
    if (Array.isArray(itemsList)) {
      if (itemsList.some(item => item.title?.trim().toLowerCase() === cleanTitle)) {
        gradedStudentIds.add(doc.student.toString());
      }
    } else if (itemsList && itemsList.title?.trim().toLowerCase() === cleanTitle) {
      gradedStudentIds.add(doc.student.toString());
    }
  });

  const unassignedStudents = (labroom.students || []).filter(s => !gradedStudentIds.has(s._id.toString()));

  res.status(200).json({
    status: 'success',
    data: { unassignedStudents }
  });
});

// =============================================================================
// 24. CSV / EXCEL LAB MARKS BATCH SYNC ENDPOINT
// =============================================================================
exports.syncExcelLabMarks = catchAsync(async (req, res, next) => {
  const { labroomId } = req.params;
  const { category, title, totalMarks } = req.body;

  const isStaff = await verifyLabStaff(req.user._id, req.user.role, labroomId);
  if (!isStaff) return next(new AppError('Unauthorized to sync lab marks.', 403));

  const labroom = await Labroom.findById(labroomId).populate('students', 'name rollNo registrationNo');
  if (!labroom) return next(new AppError('Labroom not found!', 404));

  if (!req.file || !req.file.buffer) {
    return next(new AppError('Please provide a valid CSV or Excel file to sync.', 400));
  }

  const standardKey = getNormalizedLabTargetKey(category || '');
  const cleanTitle = (title || 'Lab Evaluation').trim();
  const parsedTotal = Number(totalMarks) || 10;

  if (['labMids', 'labFinals', 'finalProject'].includes(standardKey)) {
    // Re-uploading a sheet must not silently switch off a viva the teacher
    // already turned on for this single-entry exam, so the existing gate is kept.
    const prevItem = Array.isArray(labroom[standardKey]) ? labroom[standardKey][0] : null;
    labroom[standardKey] = [{ title: cleanTitle, totalMarks: parsedTotal, hasViva: Boolean(prevItem && prevItem.hasViva) }];
  } else {
    if (!Array.isArray(labroom[standardKey])) labroom[standardKey] = [];
    const exists = labroom[standardKey].find(i => i.title.toLowerCase() === cleanTitle.toLowerCase());
    if (exists) {
      exists.totalMarks = parsedTotal;
    } else {
      labroom[standardKey].push({ title: cleanTitle, totalMarks: parsedTotal });
    }
  }
  await labroom.save();

  const content = req.file.buffer.toString('utf-8');
  const lines = content.split(/\r?\n/).map(l => l.trim()).filter(Boolean);

  let totalProcessed = 0;
  let updatedCount = 0;
  const errors = [];

  const studentMap = new Map();
  (labroom.students || []).forEach(st => {
    if (st.rollNo) studentMap.set(st.rollNo.toUpperCase(), st._id);
    if (st.registrationNo) studentMap.set(st.registrationNo.toUpperCase(), st._id);
  });

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (i === 0 && /(roll|student|name|marks|score|reg)/i.test(line)) {
      continue;
    }

    const delimiter = line.includes('\t') ? '\t' : (line.includes(';') ? ';' : ',');
    const cols = line.split(delimiter).map(c => c.replace(/^["']|["']$/g, '').trim());
    if (cols.length < 2) continue;

    totalProcessed++;

    let rollCandidate = '';
    let marksCandidate = null;

    for (const col of cols) {
      if (!rollCandidate && (/^[A-Za-z]{2,5}[FSfs]\d{2}/.test(col) || /^\d{6,7}$/.test(col) || studentMap.has(col.toUpperCase()))) {
        rollCandidate = col.toUpperCase();
      } else if (marksCandidate === null && (/^\d+(\.\d+)?$/.test(col) || col.toUpperCase() === 'A')) {
        marksCandidate = col;
      }
    }

    if (!rollCandidate) {
      rollCandidate = cols[0].toUpperCase();
      marksCandidate = cols[cols.length - 1];
    }

    let studentId = studentMap.get(rollCandidate);
    if (!studentId) {
      const digits = rollCandidate.replace(/\D/g, '').padStart(3, '0');
      const targetPrefixed = `${labroom.sectionPrefix}${digits}`;
      studentId = studentMap.get(targetPrefixed);
    }

    if (!studentId) {
      errors.push(`Row ${i + 1}: Student "${rollCandidate}" not found in this labroom.`);
      continue;
    }

    const isAbsent = marksCandidate ? marksCandidate.toUpperCase() === 'A' : false;
    const obtained = isAbsent ? 0 : Math.max(0, Math.min(parsedTotal, Number(marksCandidate) || 0));

    let markDoc = await LabMark.findOne({ labroom: labroomId, student: studentId });
    if (!markDoc) {
      markDoc = new LabMark({
        labroom: labroomId,
        student: studentId,
        labTasks: [], quizzes: [], assignments: [], presentations: [], labParticipation: [], problemSolving: [], homework: [], specialMarks: [], labTests: [],
        vivas: [], projects: [], finalProject: [], labMids: [], labFinals: [],
        labActivities: [], labBehavior: [], labWorksheets: [], troubleshooting: []
      });
    }

    // The spreadsheet carries marks only, so an already-recorded viva on the
    // row is PRESERVED. Wiping it here would silently change every
    // viva-gated student's grade the next time a sheet is re-uploaded.
    if (['labMids', 'labFinals', 'finalProject'].includes(standardKey)) {
      const prevExam = Array.isArray(markDoc[standardKey]) ? markDoc[standardKey][0] : null;
      markDoc[standardKey] = [{
        title: cleanTitle,
        totalMarks: parsedTotal,
        obtainedMarks: obtained,
        isAbsent,
        file: {},
        hasViva: Boolean(prevExam && prevExam.hasViva),
        vivaMarks: prevExam ? normalizeVivaScore(prevExam.vivaMarks) : null
      }];
    } else {
      if (!Array.isArray(markDoc[standardKey])) markDoc[standardKey] = [];
      const idx = markDoc[standardKey].findIndex(e => e.title.toLowerCase() === cleanTitle.toLowerCase());
      const prevItem = idx > -1 ? markDoc[standardKey][idx] : null;
      const itemPayload = {
        title: cleanTitle,
        totalMarks: parsedTotal,
        obtainedMarks: obtained,
        isAbsent,
        file: {},
        hasViva: Boolean(prevItem && prevItem.hasViva),
        vivaMarks: prevItem ? normalizeVivaScore(prevItem.vivaMarks) : null
      };
      if (idx > -1) {
        markDoc[standardKey][idx] = { ...markDoc[standardKey][idx], ...itemPayload };
      } else {
        markDoc[standardKey].push(itemPayload);
      }
    }

    await markDoc.save();
    updatedCount++;
  }

  res.status(200).json({
    status: 'success',
    message: `Processed ${totalProcessed} records, successfully updated ${updatedCount}.`,
    data: {
      totalProcessed,
      updatedCount,
      errors
    }
  });
});