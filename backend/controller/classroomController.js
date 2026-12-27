const Classroom = require('../models/classRoomSchema');
const User = require('../models/userSchema');
const Mark = require('../models/markSchema');
const catchAsync = require('../utils/catchAsyncError');
const AppError = require('../utils/appError');
const { publicIdsFromAttachment, publicIdsFromNotice, publicIdsFromMarkDoc, publicIdsFromMarkRows, safeDestroyPublicIds } = require('../utils/cloudinaryCleanup');
const sendStyledEmail = require('../utils/emailService');
const { notifyRoomStaff } = require('../utils/roomStaffNotifications');
const { normaliseRoomColor } = require('../utils/roomColors');
const { actorRoleLabel, formatActor } = require('../utils/actorRole');
const { recalculateClassroomGrades, activitiesChanged } = require('../utils/recalculateGrades');
const { planActivityMigrations } = require('../utils/activityRemap');
const { normaliseNoticeAttachment, normaliseNoticeAttachments } = require('../utils/noticeAttachment');
const { normalizeVivaScore, withVivaAdjusted, VIVA_MAX } = require('../utils/viva');
const { deleteAssignmentsForRoom } = require('./assignmentController');
const { isRoomMember, redactRoomForViewer } = require('../middleware/securityMiddleware');
const { computeClassroomSolidMarks } = require('../utils/classroomSolidMarks');

const escapeEmailHtml = (value) => String(value || '')
  .replace(/&/g, '&amp;')
  .replace(/</g, '&lt;')
  .replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;')
  .replace(/'/g, '&#39;');

const emailPlainText = (value) => escapeEmailHtml(value).replace(/\r?\n/g, '<br>');

const clientBaseUrl = () => String(process.env.CLIENT_URL || '').split(',')[0].trim().replace(/\/$/, '');

// Bulk enrollment paths (suffix list, numeric range, add/drop list, smart-approve)
// used to add students without emailing them, so students never learned they were
// enrolled. This sends one "course enrollment" email per newly added student,
// mirroring the single-add and roster paths.
const notifyEnrolledStudents = async (students, classroom, actor) => {
  if (!Array.isArray(students) || students.length === 0) return;

  const enrolledBy = actor && actor.name ? `${actor.name} (${actor.role})` : null;

  await Promise.all(
    students.map(async (student) => {
      const studentEmail = student.personalNotificationEmail || student.email;
      if (!studentEmail || studentEmail.includes('@temp.pucit.edu.pk')) return;

      const details = [
        { label: 'Credit Hours', value: classroom.creditHours },
        { label: 'Instructor', value: classroom.teacher?.name || classroom.placeholderTeacherName },
      ];
      if (enrolledBy) details.push({ label: 'Enrolled By', value: enrolledBy });

      await sendStyledEmail({
        to: studentEmail,
        subject: `Enrolled in ${classroom.className}`,
        title: `Course Enrollment: ${classroom.className}`,
        bodyText: `You have been officially enrolled in <strong>${escapeEmailHtml(classroom.className)} (${escapeEmailHtml(classroom.sectionPrefix)})</strong>.`,
        details,
      });
    })
  );
};

// Helper: Normalize Schema Target Keys Safely (Mapped to Fixed University Categories)
const STANDARD_CATEGORY_KEYS = ['quizzes','assignments','presentations','projects','homework','classActivities','classParticipation','vivas','specialMarks','mids','finals','finalProject'];
const getNormalizedTargetKey = (rawType = '') => {
  // Pass canonical schema keys straight through so the resolver is idempotent.
  // Without this, resolving an already-resolved key ("classActivities" ->
  // "classactivities") silently targets the wrong array.
  const raw = String(rawType || '').trim();
  if (STANDARD_CATEGORY_KEYS.includes(raw)) return raw;
  const clean = raw.toLowerCase();
  if (STANDARD_CATEGORY_KEYS.includes(clean)) return clean;
  if (clean.includes('quiz')) return 'quizzes';
  if (clean.includes('assign')) return 'assignments';
  if (clean.includes('present')) return 'presentations';
  if (clean.includes('final project') || clean.includes('finalproject')) return 'finalProject';
  if (clean.includes('project')) return 'projects';
  if (clean.includes('homework')) return 'homework';
  if (clean.includes('class activ')) return 'classActivities';
  if (clean.includes('particip')) return 'classParticipation';
  if (clean.includes('viva')) return 'vivas';
  if (clean.includes('special')) return 'specialMarks';
  if (clean === 'mids' || clean === 'midterm' || clean.includes('mid')) return 'mids';
  if (clean === 'finals' || clean === 'final' || clean.includes('final')) return 'finals';
  
  return 'quizzes';
};

// Helper: Contextual Staff Authorization
const verifyClassroomStaff = async (userId, userRole, classroomId) => {
  if (userRole === 'ADMIN') return true;
  
  const classroom = await Classroom.findById(classroomId);
  if (!classroom) return false;

  if (classroom.teacher && classroom.teacher.toString() === userId.toString()) return true;
  if (classroom.createdBy && classroom.createdBy.toString() === userId.toString()) return true;
  if (classroom.tas && classroom.tas.some(id => id.toString() === userId.toString())) return true;
  if (userRole === 'TEACHER') return true;

  return false;
};

// Helper: When an activity's category is renamed in settings, MOVE its already-
// recorded marks from the old schema key to the new one instead of deleting the
// old activity and making the teacher re-enter every grade. Only array-backed
// sessional categories take part (single-entry mids/finals/finalProject are not
// part of the sessional manager).
const SESSIONAL_ARRAY_KEYS = [
  'quizzes', 'assignments', 'presentations', 'projects', 'homework',
  'classActivities', 'classParticipation', 'vivas', 'specialMarks'
];

const migrateClassroomActivityMarks = async (classroomId, fromKey, toKey) => {
  if (!SESSIONAL_ARRAY_KEYS.includes(fromKey) || !SESSIONAL_ARRAY_KEYS.includes(toKey)) return;

  const markDocs = await Mark.find({ classroom: classroomId, [fromKey]: { $ne: [] } }).select(`_id ${fromKey} ${toKey}`);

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
// 1. CREATE CLASSROOM
// =============================================================================
exports.createClassroom = catchAsync(async (req, res, next) => {
  const { 
    className, 
    creditHours, 
    sectionPrefix, 
    gradingScheme, 
    sessionalActivities, 
    teacherId, 
    placeholderTeacherName, 
    taRollNumbers, 
    maxCapacity 
  } = req.body;

  if (!className || !sectionPrefix) {
    return next(new AppError('Classroom name and Section Prefix (e.g., BITF26A) are required!', 400));
  }

  const cleanPrefix = sectionPrefix.trim().toUpperCase();
  const credits = creditHours ? Number(creditHours) : 3;

  let finalGradingScheme = { sessionalWeight: 25, midsWeight: 35, finalsWeight: 40 };
  if (gradingScheme) {
    const { sessionalWeight = 25, midsWeight = 35, finalsWeight = 40 } = gradingScheme;
    const totalWeight = Number(sessionalWeight) + Number(midsWeight) + Number(finalsWeight);
    if (totalWeight !== 100) {
      return next(new AppError('Main grading weights (Sessional + Mids + Finals) must equal exactly 100%.', 400));
    }
    finalGradingScheme = { sessionalWeight, midsWeight, finalsWeight };
  }

  let finalSessionalActivities = [];
  if (Array.isArray(sessionalActivities)) {
    finalSessionalActivities = sessionalActivities.map(act => ({
      category: act.category.trim(),
      allocatedMarks: Number(act.allocatedMarks)
    }));
  }

  const formattedTaRolls = Array.isArray(taRollNumbers)
    ? Array.from(new Set(taRollNumbers.map((r) => r.trim().toUpperCase())))
    : [];

  const existingTas = await User.find({
    role: { $in: ['TA', 'STUDENT'] },
    rollNo: { $in: formattedTaRolls },
  });
  const existingTaIds = existingTas.map((ta) => ta._id);

  let assignedTeacherId = null;
  let finalPlaceholder = placeholderTeacherName || 'Faculty / TBD';

  if (teacherId) {
    const teacherUser = await User.findById(teacherId);
    if (!teacherUser || !['TEACHER', 'ADMIN'].includes(teacherUser.role)) {
      return next(new AppError('Invalid Teacher ID provided!', 400));
    }
    assignedTeacherId = teacherId;
  } else if (req.user.role === 'TEACHER') {
    assignedTeacherId = req.user._id;
  }

  const classroomData = {
    className: className.trim(),
    creditHours: credits,
    sectionPrefix: cleanPrefix,
    gradingScheme: finalGradingScheme,
    sessionalActivities: finalSessionalActivities,
    taRollNumbers: formattedTaRolls,
    tas: existingTaIds,
    maxCapacity: maxCapacity ? Number(maxCapacity) : 60,
    createdBy: req.user._id,
    teacher: assignedTeacherId,
    placeholderTeacherName: finalPlaceholder,
    colorKey: normaliseRoomColor(req.body.colorKey),
  };

  const newClassroom = await Classroom.create(classroomData);
  await newClassroom.populate('createdBy', 'name email role');
  if (assignedTeacherId) {
    await newClassroom.populate('teacher', 'name email');
  }

  await Promise.all(
    existingTas.map(async (ta) => {
      const taEmail = ta.personalNotificationEmail || ta.email;
      if (taEmail) {
        await sendStyledEmail({
          to: taEmail,
          subject: `Assigned as TA for ${newClassroom.className}`,
          title: `TA Assignment: ${newClassroom.className}`,
          bodyText: `You have been officially assigned as a Teaching Assistant for classroom <strong>${newClassroom.className} (${cleanPrefix})</strong>.`,
          details: [
            { label: 'Credit Hours', value: credits },
            { label: 'Instructor', value: newClassroom.teacher?.name || finalPlaceholder },
            { label: 'Assigned By', value: formatActor(req.user) }
          ]
        });
      }
    })
  );

  res.status(201).json({
    status: 'success',
    message: `Classroom created successfully! ${existingTaIds.length} TA(s) linked.`,
    data: { classroom: newClassroom },
  });
});

// =============================================================================
// 2. SET/UPDATE ROSTER & CAPACITY
// =============================================================================
exports.setClassroomRoster = catchAsync(async (req, res, next) => {
  const { classroomId, maxCapacity, regularDigits, addDropRollNos } = req.body;
  const targetClassId = classroomId || req.params.classroomId;

  const classroom = await Classroom.findOne({ _id: targetClassId, isActive: true }).populate('teacher', 'name email');
  if (!classroom) {
    return next(new AppError('Active classroom not found!', 404));
  }

  if (maxCapacity !== undefined) {
    const parsedCapacity = Number(maxCapacity);
    if (parsedCapacity < classroom.students.length) {
      return next(
        new AppError(
          `Cannot reduce max capacity to ${parsedCapacity} because ${classroom.students.length} students are already enrolled!`,
          400
        )
      );
    }
    classroom.maxCapacity = parsedCapacity;
  }

  let formattedRegular = [];
  if (Array.isArray(regularDigits) && regularDigits.length > 0) {
    formattedRegular = regularDigits.map((item) => {
      const str = item.toString().trim().toUpperCase();
      if (str.startsWith(classroom.sectionPrefix)) {
        return str;
      }
      const cleanNum = str.replace(/\D/g, '').padStart(3, '0');
      return `${classroom.sectionPrefix}${cleanNum}`;
    });
  }

  let formattedAddDrop = [];
  if (Array.isArray(addDropRollNos) && addDropRollNos.length > 0) {
    formattedAddDrop = addDropRollNos.map((roll) => roll.trim().toUpperCase());
  }

  const combinedApproved = Array.from(new Set([...formattedRegular, ...formattedAddDrop]));

  classroom.regularRollNumbers = formattedRegular;
  classroom.addDropRollNumbers = formattedAddDrop;
  classroom.approvedRollNumbers = combinedApproved;

  const matchingStudents = await User.find({
    role: 'STUDENT',
    rollNo: { $in: combinedApproved },
  });

  const enrolledStudentSet = new Set(classroom.students.map((id) => id.toString()));
  const newStudents = [];

  for (const student of matchingStudents) {
    const studentIdStr = student._id.toString();
    if (classroom.students.length >= classroom.maxCapacity) break;

    if (!enrolledStudentSet.has(studentIdStr)) {
      classroom.students.push(student._id);
      enrolledStudentSet.add(studentIdStr);
      newStudents.push(student);
    }
  }

  await classroom.save();

  if (newStudents.length > 0) {
    const enrollPromises = newStudents.map(async (student) => {
      await Mark.findOneAndUpdate(
        { classroom: classroom._id, student: student._id },
        {
          $setOnInsert: {
            classroom: classroom._id,
            student: student._id,
          },
        },
        { upsert: true, returnDocument: 'after' }
      );

      const studentEmail = student.personalNotificationEmail || student.email;
      if (studentEmail && !studentEmail.includes('@temp.pucit.edu.pk')) {
        await sendStyledEmail({
          to: studentEmail,
          subject: `Enrolled in ${classroom.className}`,
          title: `Course Enrollment: ${classroom.className}`,
          bodyText: `You have been officially enrolled in <strong>${escapeEmailHtml(classroom.className)} (${escapeEmailHtml(classroom.sectionPrefix)})</strong>.`,
          details: [
            { label: 'Credit Hours', value: classroom.creditHours },
            { label: 'Instructor', value: classroom.teacher?.name || classroom.placeholderTeacherName },
            { label: 'Enrolled By', value: formatActor(req.user) }
          ]
        });
      }
    });
    await Promise.all(enrollPromises);
  }

  res.status(200).json({
    status: 'success',
    message: `Roster updated! Approved total: ${combinedApproved.length} students (Capacity: ${classroom.maxCapacity}).`,
    data: { classroom },
  });
});

// =============================================================================
// 3. GET ALL ACTIVE CLASSROOMS
// =============================================================================
exports.getAllClassrooms = catchAsync(async (req, res, next) => {
  let filter = { isActive: true };

  if (req.user.role === 'STUDENT') {
    filter = {
      isActive: true,
      $or: [{ students: req.user._id }, { tas: req.user._id }]
    };
  } else if (req.user.role === 'TA') {
    filter = {
      isActive: true,
      $or: [{ tas: req.user._id }, { students: req.user._id }],
    };
  } else if (req.user.role === 'TEACHER') {
    filter = {
      isActive: true,
      $or: [{ teacher: req.user._id }, { createdBy: req.user._id }, { tas: req.user._id }],
    };
  } else if (req.user.role === 'ADMIN') {
    filter = { isActive: true };
  }

  const classrooms = await Classroom.find(filter)
    .populate('teacher', 'name email personalNotificationEmail')
    .populate('tas', 'name rollNo email personalNotificationEmail')
    .populate('students', 'name rollNo registrationNo email personalNotificationEmail')
    .populate('createdBy', 'name email role');

  // Students get a compact current-solid-marks summary on their dashboard
  // cards. Computed from the same helper as the room analytics so every view
  // reports the same marks out of 100.
  let payload = classrooms;
  if (req.user.role === 'STUDENT') {
    const userId = String(req.user._id);
    const enrolledClassrooms = classrooms.filter((c) =>
      (c.students || []).some((s) => String(s?._id || s) === userId)
    );
    const markDocs = enrolledClassrooms.length > 0
      ? await Mark.find({
          classroom: { $in: enrolledClassrooms.map((c) => c._id) },
          student: req.user._id,
        }).lean()
      : [];
    const markMap = new Map(markDocs.map((m) => [String(m.classroom), m]));

    payload = classrooms.map((c) => {
      const obj = redactRoomForViewer(c, req.user);
      const isEnrolled = (c.students || []).some((s) => String(s?._id || s) === userId);
      if (isEnrolled) {
        const solid = computeClassroomSolidMarks(markMap.get(String(c._id)) || {}, c);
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
    payload = classrooms.map((c) => redactRoomForViewer(c, req.user));
  }

  res.status(200).json({
    status: 'success',
    results: classrooms.length,
    data: { classrooms: payload },
  });
});

// =============================================================================
// 4. GET SINGLE CLASSROOM DETAILS
// =============================================================================
exports.getClassroomById = catchAsync(async (req, res, next) => {
  const classroom = await Classroom.findOne({ _id: req.params.classroomId, isActive: true })
    .populate('teacher', 'name email personalNotificationEmail')
    .populate('tas', 'name rollNo email personalNotificationEmail')
    .populate('students', 'name rollNo registrationNo email personalNotificationEmail')
    .populate('createdBy', 'name email role');

  if (!classroom) {
    return next(new AppError('Active classroom not found!', 404));
  }

  if (!isRoomMember(req.user, classroom)) {
    return next(new AppError('You do not have access to this classroom!', 403));
  }

  res.status(200).json({
    status: 'success',
    data: { classroom: redactRoomForViewer(classroom, req.user) },
  });
});

// =============================================================================
// 5. ASSIGN TEACHER TO CLASSROOM
// =============================================================================
exports.assignTeacherToClassroom = catchAsync(async (req, res, next) => {
  const { classroomId, teacherId, instructorId, userId } = req.body;
  const targetClassId = classroomId || req.params.classroomId;
  const targetTeacherId = teacherId || instructorId || userId;

  if (!targetClassId || !targetTeacherId) {
    return next(new AppError('Classroom ID and Teacher ID are required!', 400));
  }

  const teacher = await User.findOne({ _id: targetTeacherId, role: { $in: ['TEACHER', 'ADMIN'] } });
  if (!teacher) {
    return next(new AppError('Selected user is not an approved Teacher or Admin!', 400));
  }

  const classroom = await Classroom.findOneAndUpdate(
    { _id: targetClassId, isActive: true },
    { teacher: targetTeacherId, $unset: { placeholderTeacherName: "" } },
    { returnDocument: 'after' }
  ).populate('createdBy', 'name email role').populate('teacher', 'name email personalNotificationEmail');

  if (!classroom) {
    return next(new AppError('Active classroom not found!', 404));
  }

  const teacherEmail = teacher.personalNotificationEmail || teacher.email;
  if (teacherEmail && !teacherEmail.includes('@temp.pucit.edu.pk')) {
    await sendStyledEmail({
      to: teacherEmail,
      subject: `Assigned as Instructor for ${classroom.className}`,
      title: `Instructor Assignment: ${classroom.className}`,
      bodyText: `You have been assigned as the primary instructor for <strong>${escapeEmailHtml(classroom.className)} (${escapeEmailHtml(classroom.sectionPrefix)})</strong>.`,
      details: [
        { label: 'Credit Hours', value: classroom.creditHours },
        { label: 'Assigned By', value: formatActor(req.user) }
      ]
    });
  }

  res.status(200).json({
    status: 'success',
    message: `Teacher ${teacher.name} assigned successfully!`,
    data: { classroom },
  });
});

// =============================================================================
// 6. MANUALLY ADD SINGLE STUDENT
// =============================================================================
exports.addStudentToClassroom = catchAsync(async (req, res, next) => {
  const { classroomId, studentId } = req.body;
  const targetClassId = classroomId || req.params.classroomId;

  if (!targetClassId || !studentId) {
    return next(new AppError('Classroom ID and Student ID are required!', 400));
  }

  const [student, classroom] = await Promise.all([
    User.findOne({ _id: studentId, role: 'STUDENT' }),
    Classroom.findOne({ _id: targetClassId, isActive: true }).populate('teacher', 'name email personalNotificationEmail'),
  ]);

  if (!student) return next(new AppError('Target user is not a valid student!', 400));
  if (!classroom) return next(new AppError('Active classroom not found!', 404));

  if (classroom.students.length >= classroom.maxCapacity) {
    return next(new AppError(`Classroom has reached maximum capacity of ${classroom.maxCapacity}!`, 400));
  }

  if (classroom.students.some((id) => id.toString() === studentId.toString())) {
    return next(new AppError('Student is already enrolled in this classroom!', 400));
  }

  classroom.students.push(studentId);
  await classroom.save();

  const studentMark = await Mark.findOneAndUpdate(
    { classroom: targetClassId, student: studentId },
    { $setOnInsert: { classroom: targetClassId, student: studentId } },
    { upsert: true, returnDocument: 'after' }
  );

  const studentEmail = student.personalNotificationEmail || student.email;
  if (studentEmail && !studentEmail.includes('@temp.pucit.edu.pk')) {
    await sendStyledEmail({
      to: studentEmail,
      subject: `Enrolled in ${classroom.className}`,
      title: `Course Enrollment: ${classroom.className}`,
      bodyText: `You have been enrolled in <strong>${classroom.className} (${classroom.sectionPrefix})</strong>.`,
      details: [
        { label: 'Credit Hours', value: classroom.creditHours },
        { label: 'Instructor', value: classroom.teacher?.name || classroom.placeholderTeacherName }
      ]
    });
  }

  res.status(200).json({
    status: 'success',
    message: `Student ${student.name} (${student.rollNo || student.registrationNo}) enrolled successfully!`,
    data: { classroom, studentMark },
  });
});

// =============================================================================
// 7. REMOVE STUDENT FROM CLASSROOM
// =============================================================================
exports.removeStudentFromClassroom = catchAsync(async (req, res, next) => {
  const { classroomId, studentId } = req.params;

  const classroom = await Classroom.findOneAndUpdate(
    { _id: classroomId, isActive: true },
    { $pull: { students: studentId } },
    { returnDocument: 'after' }
  ).populate('teacher', 'name email personalNotificationEmail');

  if (!classroom) return next(new AppError('Active classroom not found!', 404));

  const targetStudent = await User.findById(studentId).select('name email personalNotificationEmail rollNo registrationNo');

  if (targetStudent) {
    const studentEmail = targetStudent.personalNotificationEmail || (targetStudent.email && !targetStudent.email.includes('@temp.pucit.edu.pk') ? targetStudent.email : null);

    if (studentEmail) {
      try {
        await sendStyledEmail({
          to: studentEmail,
          subject: `Enrollment Update: Removed from ${classroom.className}`,
          title: `Course Dropout / Removal Notice`,
          bodyText: `Hello <strong>${targetStudent.name}</strong>,<br><br>We are writing to inform you that you have been removed / dropped from the classroom <strong>${classroom.className} (${classroom.sectionPrefix})</strong> by <strong>${formatActor(req.user)}</strong>.`,
          details: [
            { label: 'Course Name', value: classroom.className },
            { label: 'Section Prefix', value: classroom.sectionPrefix },
            { label: 'Instructor', value: classroom.teacher?.name || classroom.placeholderTeacherName },
            { label: 'Action By', value: formatActor(req.user) }
          ],
        });
      } catch (mailErr) {
        console.warn('Failed to dispatch student dropout notification email:', mailErr.message);
      }
    }
  }

  const studentMark = await Mark.findOneAndDelete({ classroom: classroomId, student: studentId });
  if (studentMark) await safeDestroyPublicIds(publicIdsFromMarkDoc(studentMark));

  res.status(200).json({
    status: 'success',
    message: 'Student removed from classroom successfully and notification email dispatched.',
    data: { classroom },
  });
});

// =============================================================================
// 8. UPDATE CLASSROOM TAS
// =============================================================================
exports.updateClassroomTAs = catchAsync(async (req, res, next) => {
  const { classroomId, taIds, taId, userId } = req.body;
  const targetClassId = classroomId || req.params.classroomId;
  
  let resolvedTaIds = taIds;
  if (!resolvedTaIds && (taId || userId)) {
    resolvedTaIds = [taId || userId];
  }

  if (!targetClassId || !Array.isArray(resolvedTaIds)) {
    return next(new AppError('Classroom ID and taIds array are required!', 400));
  }

  const cleanTaIds = Array.from(new Set(resolvedTaIds.map((id) => id.toString())));

  const classroom = await Classroom.findOne({ _id: targetClassId, isActive: true });
  if (!classroom) return next(new AppError('Active classroom not found!', 404));

  const existingTaSet = new Set((classroom.tas || []).map((id) => id.toString()));
  const newlyAddedIds = cleanTaIds.filter((id) => !existingTaSet.has(id));

  const mergedTaIds = Array.from(new Set([...existingTaSet, ...cleanTaIds]));
  classroom.tas = mergedTaIds;
  await classroom.save();

  await classroom.populate('tas', 'name rollNo email personalNotificationEmail');

  if (newlyAddedIds.length > 0) {
    const newTas = await User.find({ _id: { $in: newlyAddedIds } }).select('name email personalNotificationEmail');
    await Promise.all(
      newTas.map(async (ta) => {
        const taEmail = ta.personalNotificationEmail || ta.email;
        if (taEmail && !taEmail.includes('@temp.pucit.edu.pk')) {
          await sendStyledEmail({
            to: taEmail,
            subject: `Assigned as TA for ${classroom.className}`,
            title: `TA Assignment: ${classroom.className}`,
            bodyText: `You have been officially assigned as a Teaching Assistant for classroom <strong>${classroom.className} (${classroom.sectionPrefix})</strong>.`,
            details: [
              { label: 'Assigned By', value: formatActor(req.user) }
            ]
          });
        }
      })
    );
  }

  res.status(200).json({
    status: 'success',
    message: 'Classroom TAs updated successfully!',
    data: { classroom },
  });
});

// =============================================================================
// 9. HARD DELETE CLASSROOM
// =============================================================================
exports.hardDeleteClassroom = catchAsync(async (req, res, next) => {
  const { classroomId } = req.params;
  const filter = { _id: classroomId };

  if (req.user.role === 'TEACHER') {
    filter.$or = [{ teacher: req.user._id }, { createdBy: req.user._id }];
  } else if (req.user.role !== 'ADMIN') {
    return next(new AppError('You do not have permission to delete this classroom.', 403));
  }

  const classroom = await Classroom.findOne(filter);
  if (!classroom) return next(new AppError('Classroom not found or unauthorized!', 404));

  await deleteAssignmentsForRoom('CLASSROOM', classroomId);
  const markDocs = await Mark.find({ classroom: classroomId }).lean();
  const ids = new Set([
    ...classroom.notices.flatMap(publicIdsFromNotice),
    ...markDocs.flatMap(publicIdsFromMarkDoc),
  ]);
  await safeDestroyPublicIds([...ids]);

  await Classroom.findByIdAndDelete(classroomId);
  await Mark.deleteMany({ classroom: classroomId });

  res.status(200).json({
    status: 'success',
    message: 'Classroom and all associated records permanently purged from database.',
  });
});

// =============================================================================
// 10. LOOKUP STUDENT DETAILS
// =============================================================================
exports.lookupStudentForAddDrop = catchAsync(async (req, res, next) => {
  const { classroomId } = req.params;
  const { rollInput } = req.body;

  if (!rollInput) {
    return next(new AppError('Roll number or registration identifier is required!', 400));
  }

  const classroom = await Classroom.findOne({ _id: classroomId, isActive: true });
  if (!classroom) return next(new AppError('Active classroom not found!', 404));

  const cleanInput = rollInput.trim().toUpperCase();
  let targetRollNo = cleanInput;

  if (!cleanInput.startsWith(classroom.sectionPrefix) && !cleanInput.includes('FRESHER_')) {
    const digitsOnly = cleanInput.replace(/\D/g, '');
    if (digitsOnly) {
      targetRollNo = `${classroom.sectionPrefix}${digitsOnly.padStart(3, '0')}`;
    }
  }

  let student = await User.findOne({
    role: 'STUDENT',
    $or: [
      { rollNo: targetRollNo },
      { rollNo: cleanInput },
      { registrationNo: rollInput.trim().toUpperCase() }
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

  const isPrefixMatch = student.rollNo && student.rollNo.toUpperCase().startsWith(classroom.sectionPrefix.toUpperCase());
  const isAlreadyEnrolled = classroom.students.some(id => id.toString() === student._id.toString());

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
  const { classroomId, rollInput } = req.body;
  const targetClassId = classroomId || req.params.classroomId;

  if (!targetClassId || !rollInput) {
    return next(new AppError('Classroom ID and Roll Number/Suffix are required!', 400));
  }

  const classroom = await Classroom.findOne({ _id: targetClassId, isActive: true }).populate('teacher', 'name email personalNotificationEmail');
  if (!classroom) return next(new AppError('Active classroom not found!', 404));

  const cleanInput = rollInput.trim().toUpperCase();
  let targetRollNo = cleanInput;

  if (!cleanInput.startsWith(classroom.sectionPrefix) && !cleanInput.includes('FRESHER_')) {
    const digitsOnly = cleanInput.replace(/\D/g, '');
    if (digitsOnly) {
      targetRollNo = `${classroom.sectionPrefix}${digitsOnly.padStart(3, '0')}`;
    }
  }

  const student = await User.findOne({ 
    role: 'STUDENT', 
    $or: [
      { rollNo: targetRollNo }, 
      { rollNo: cleanInput },
      { registrationNo: rollInput.trim() } 
    ] 
  });

  if (!student) {
    return next(new AppError(`No registered student found with identifier: ${rollInput}`, 404));
  }

  if (classroom.students.length >= classroom.maxCapacity) {
    return next(new AppError(`Classroom has reached maximum capacity of ${classroom.maxCapacity}!`, 400));
  }

  if (classroom.students.some((id) => id.toString() === student._id.toString())) {
    return next(new AppError('Student is already enrolled in this classroom!', 400));
  }

  classroom.students.push(student._id);
  await classroom.save();
  await classroom.populate('students', 'name rollNo registrationNo email personalNotificationEmail');

  await Mark.findOneAndUpdate(
    { classroom: targetClassId, student: student._id },
    { $setOnInsert: { classroom: targetClassId, student: student._id } },
    { upsert: true, returnDocument: 'after' }
  );

  const studentEmail = student.personalNotificationEmail || student.email;
  if (studentEmail && !studentEmail.includes('@temp.pucit.edu.pk')) {
    await sendStyledEmail({
      to: studentEmail,
      subject: `Enrolled in ${classroom.className}`,
      title: `Course Enrollment: ${classroom.className}`,
      bodyText: `You have been enrolled in <strong>${classroom.className} (${classroom.sectionPrefix})</strong>.`,
      details: [
        { label: 'Credit Hours', value: classroom.creditHours },
        { label: 'Instructor', value: classroom.teacher?.name || classroom.placeholderTeacherName }
      ]
    });
  }

  res.status(200).json({
    status: 'success',
    message: `Student ${student.name} added successfully!`,
    data: { classroom },
  });
});

// =============================================================================
// 11. ANONYMOUS COMPLAINT SYSTEM
// =============================================================================
exports.submitComplaint = catchAsync(async (req, res, next) => {
  const { classroomId } = req.params;
  const { message } = req.body;

  if (!message || !String(message).trim()) {
    return next(new AppError('Complaint message cannot be empty!', 400));
  }
  if (String(message).trim().length > 2000) {
    return next(new AppError('Complaint message must be 2000 characters or fewer.', 400));
  }

  const classroom = await Classroom.findOne({ _id: classroomId, isActive: true });
  if (!classroom) return next(new AppError('Active classroom not found!', 404));

  const isEnrolled = (classroom.students || []).some((id) => id.toString() === req.user._id.toString());
  if (!isEnrolled) {
    return next(new AppError('Only students enrolled in this classroom can submit complaints.', 403));
  }

  classroom.complaints.push({ message: message.trim() });
  await classroom.save();

  // Anonymous feedback should reach the instructor and TAs right away, even
  // when they are away from the portal. Push + in-app only; no email is sent
  // and the student's identity is never included.
  await notifyRoomStaff(classroom, {
    title: 'New anonymous feedback',
    body: `A student submitted anonymous feedback in ${classroom.className || 'your classroom'}. Tap to review it.`,
    url: `/classroom/${classroom._id}`,
    kind: 'feedback',
    excludeUserId: req.user._id,
  });

  res.status(201).json({
    status: 'success',
    message: 'Anonymous complaint submitted successfully.',
  });
});

exports.getClassroomComplaints = catchAsync(async (req, res, next) => {
  const { classroomId } = req.params;
  const classroom = await Classroom.findById(classroomId);
  
  if (!classroom) return next(new AppError('Classroom not found!', 404));

  const isStaff = await verifyClassroomStaff(req.user._id, req.user.role, classroomId);
  if (!isStaff) return next(new AppError('Unauthorized to view complaints for this classroom.', 403));

  // Soft-deleted entries stay out of the default view but are recoverable by an
  // admin asking for `includeDeleted`, which matters because these are anonymous:
  // a mistaken delete destroys the only copy of who said what.
  const includeDeleted = req.query.includeDeleted === 'true' && req.user.role === 'ADMIN';
  const all = classroom.complaints || [];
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
      // Captured before the auto-mark below, so the first view can still label
      // freshly-arrived items as NEW. A `peek` call must not clear the badge.
      read,
      deletedAt: c.deletedAt || null
    };
  });

  // Opening the list marks everything visible as read for this viewer only, so
  // each staff member keeps an independent unread count. The count is computed
  // above, before that marking, so the badge reflects the pre-open state.
  if (changed && !peek) await classroom.save();

  res.status(200).json({
    status: 'success',
    data: { complaints, unreadCount },
  });
});

// PATCH /classrooms/:classroomId/complaints/read
// Marks specific items read without opening the whole list, so a badge can be
// cleared while the teacher keeps browsing other tabs.
exports.markComplaintsRead = catchAsync(async (req, res, next) => {
  const { classroomId } = req.params;
  const { complaintIds } = req.body;

  const isStaff = await verifyClassroomStaff(req.user._id, req.user.role, classroomId);
  if (!isStaff) return next(new AppError('Unauthorized to view complaints for this classroom.', 403));

  const classroom = await Classroom.findOne({ _id: classroomId, isActive: true });
  if (!classroom) return next(new AppError('Active classroom not found!', 404));

  const viewerId = String(req.user._id);
  const wanted = Array.isArray(complaintIds) && complaintIds.length
    ? new Set(complaintIds.map(String))
    : null;

  for (const c of classroom.complaints || []) {
    if (c.deletedAt) continue;
    if (wanted && !wanted.has(String(c._id))) continue;
    if ((c.readBy || []).some((id) => String(id) === viewerId)) continue;
    c.readBy.push(req.user._id);
  }

  await classroom.save();

  res.status(200).json({
    status: 'success',
    message: 'Feedback marked as read.',
  });
});

// DELETE /classrooms/:classroomId/complaints/:complaintId  (admin only)
exports.deleteComplaint = catchAsync(async (req, res, next) => {
  const { classroomId, complaintId } = req.params;

  // Removal is destructive and the entry is anonymous, so it is deliberately
  // narrower than viewing: admins only.
  if (req.user.role !== 'ADMIN') {
    return next(new AppError('Only admins can delete anonymous feedback.', 403));
  }

  const classroom = await Classroom.findOne({ _id: classroomId, isActive: true });
  if (!classroom) return next(new AppError('Active classroom not found!', 404));

  const complaint = (classroom.complaints || []).id(complaintId);
  if (!complaint) return next(new AppError('Feedback not found!', 404));

  // Soft delete so the audit trail survives and the badge logic can filter it.
  complaint.deletedAt = new Date();
  complaint.deletedBy = req.user._id;
  await classroom.save();

  res.status(200).json({
    status: 'success',
    message: 'Feedback deleted.',
  });
});

// =============================================================================
// 12. CREATE & DELETE GRADED ITEM (FIXED SYNCHRONIZATION)
// =============================================================================
exports.createGradedItem = catchAsync(async (req, res, next) => {
  const { classroomId } = req.params;
  const { category, type, title, totalMarks, rangeStart, rangeEnd, hasViva } = req.body;

  const isStaff = await verifyClassroomStaff(req.user._id, req.user.role, classroomId);
  if (!isStaff) return next(new AppError('Unauthorized to create grading items in this classroom.', 403));

  const classroom = await Classroom.findOne({ _id: classroomId, isActive: true })
    .populate('students', 'name rollNo');
  if (!classroom) return next(new AppError('Classroom not found!', 404));

  const rawCat = category || type || '';
  const targetKey = getNormalizedTargetKey(rawCat);
  const cleanTitle = (title || '').trim();
  const parsedTotal = Number(totalMarks) || 10;

  if (!cleanTitle) {
    return next(new AppError('A valid item title is required.', 400));
  }

  // Omitted hasViva means OFF. The creation dialog always sends the toggle's
  // live value, so an absent flag is an older client and must not silently turn a
  // viva-gated activity into a plain one (or the reverse) when re-saving.
  const vivaEnabled = hasViva === true || hasViva === 'true';

  if (['mids', 'finals', 'finalProject'].includes(targetKey)) {
    classroom[targetKey] = { title: cleanTitle, totalMarks: parsedTotal, hasViva: vivaEnabled };
  } else {
    if (!Array.isArray(classroom[targetKey])) classroom[targetKey] = [];
    const existsIndex = classroom[targetKey].findIndex(
      (item) => item.title && item.title.trim().toLowerCase() === cleanTitle.toLowerCase()
    );
    if (existsIndex > -1) {
      classroom[targetKey][existsIndex].totalMarks = parsedTotal;
      classroom[targetKey][existsIndex].hasViva = vivaEnabled;
    } else {
      classroom[targetKey].push({ title: cleanTitle, totalMarks: parsedTotal, hasViva: vivaEnabled });
    }
  }
  await classroom.save();

  res.status(201).json({
    status: 'success',
    message: 'Graded category item created successfully!',
    data: { targetedCount: classroom.students?.length || 0 },
  });
});

exports.deleteGradedItem = catchAsync(async (req, res, next) => {
  const { classroomId } = req.params;
  const { category, type, title } = req.body; 

  const isStaff = await verifyClassroomStaff(req.user._id, req.user.role, classroomId);
  if (!isStaff) return next(new AppError('Unauthorized to delete grading items in this classroom.', 403));

  const classroom = await Classroom.findOne({ _id: classroomId, isActive: true });
  if (!classroom) return next(new AppError('Classroom not found!', 404));

  const targetKey = getNormalizedTargetKey(category || type || req.params.categoryKey);
  const cleanTitle = (title || '').trim();
  if (!cleanTitle) return next(new AppError('Item title is required for deletion.', 400));
  const escapedTitle = cleanTitle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

  const marksToClean = await Mark.find({ classroom: classroomId }).lean();
  const collectDeletedIds = (rows) => publicIdsFromMarkRows(rows);

  if (['mids', 'finals', 'finalProject'].includes(targetKey)) {
    const removedIds = publicIdsFromMarkRows(marksToClean.map((mark) => mark[targetKey]).filter(Boolean));
    classroom[targetKey] = { title: 'Exam', totalMarks: 0, obtainedMarks: 0, isAbsent: false };
    await classroom.save();
    await Mark.updateMany(
      { classroom: classroomId },
      { $set: { [targetKey]: { title: 'Exam', totalMarks: 0, obtainedMarks: 0, isAbsent: false } } }
    );
    await safeDestroyPublicIds(removedIds);
  } else {
    if (!classroom[targetKey]) {
      return next(new AppError('Invalid grading category type.', 400));
    }
    const removedIds = marksToClean.flatMap((mark) =>
      collectDeletedIds((mark[targetKey] || []).filter((row) => row.title.trim().toLowerCase() === cleanTitle.toLowerCase()))
    );
    classroom[targetKey] = classroom[targetKey].filter(
      (item) => item.title.trim().toLowerCase() !== cleanTitle.toLowerCase()
    );
    await classroom.save();
    await Mark.updateMany(
      { classroom: classroomId },
      { $pull: { [targetKey]: { title: { $regex: new RegExp(`^${escapedTitle}$`, 'i') } } } }
    );
    await safeDestroyPublicIds(removedIds);
  }

  res.status(200).json({
    status: 'success',
    message: 'Grading item successfully deleted!',
    data: { classroom },
  });
});

// =============================================================================
// 13. TA & TEACHER LOOKUP HELPERS
// =============================================================================
exports.lookupTA = catchAsync(async (req, res, next) => {
  const { rollNo } = req.body;
  if (!rollNo) return next(new AppError('Roll number is required!', 400));

  const user = await User.findOne({ $or: [{ rollNo: rollNo.trim().toUpperCase() }, { registrationNo: rollNo.trim() }] });
  if (!user) {
    return res.status(404).json({ status: 'fail', data: { status: 'not_found', message: 'User account not found.' } });
  }

  res.status(200).json({ status: 'success', data: { status: 'found', user } });
});

exports.addTA = catchAsync(async (req, res, next) => {
  const { classroomId } = req.params;
  const { userId, taIds, taId } = req.body;
  const targetTaId = userId || taId || (Array.isArray(taIds) ? taIds[0] : null);

  const [classroom, taUser] = await Promise.all([
    Classroom.findById(classroomId),
    User.findById(targetTaId)
  ]);

  if (!classroom) return next(new AppError('Classroom not found!', 404));
  if (!taUser) return next(new AppError('User not found!', 404));

  if (!classroom.tas.includes(targetTaId)) {
    classroom.tas.push(targetTaId);
    await classroom.save();

    const taEmail = taUser.personalNotificationEmail || taUser.email;
    if (taEmail && !taEmail.includes('@temp.pucit.edu.pk')) {
      await sendStyledEmail({
        to: taEmail,
        subject: `Assigned as TA for ${classroom.className}`,
        title: `TA Assignment: ${classroom.className}`,
        bodyText: `You have been assigned as a Teaching Assistant for <strong>${classroom.className} (${classroom.sectionPrefix})</strong>.`,
        details: [
          { label: 'Assigned By', value: formatActor(req.user) }
        ]
      });
    }
  }

  res.status(200).json({ status: 'success', message: 'TA assigned successfully with contextual powers!' });
});

exports.lookupTeacher = catchAsync(async (req, res, next) => {
  const { rollNo } = req.body;
  if (!rollNo) return next(new AppError('Teacher email or ID is required!', 400));

  const cleanInput = rollNo.trim();
  const query = cleanInput.includes('@') 
    ? { email: cleanInput.toLowerCase(), role: { $in: ['TEACHER', 'ADMIN'] } }
    : { $or: [{ rollNo: cleanInput.toUpperCase() }, { registrationNo: cleanInput }], role: { $in: ['TEACHER', 'ADMIN'] } };

  const user = await User.findOne(query);
  if (!user) {
    return res.status(404).json({ status: 'fail', data: { status: 'not_found', message: 'Teacher account not found.' } });
  }

  res.status(200).json({ status: 'success', data: { status: 'found', user } });
});

// =============================================================================
// 14. POST NOTICE TO NOTICE BOARD
// =============================================================================
exports.postNotice = catchAsync(async (req, res, next) => {
  const { classroomId } = req.params;
  const { title, content, attachment, attachments } = req.body;

  if (!title || !content) {
    return next(new AppError('Notice title and content are required!', 400));
  }

  const isStaff = await verifyClassroomStaff(req.user._id, req.user.role, classroomId);
  if (!isStaff) return next(new AppError('Unauthorized to post notices in this classroom.', 403));

  const classroom = await Classroom.findOne({ _id: classroomId, isActive: true }).populate('students', 'email personalNotificationEmail');
  if (!classroom) return next(new AppError('Active classroom not found!', 404));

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
    authorRole: req.user.role,
    attachment: normalisedAttachment,
    attachments: normalisedAttachments,
    createdAt: new Date(),
  };

  classroom.notices.push(newNotice);
  await classroom.save();

  // Re-read the persisted subdocument. Mongoose assigns _id during save, so the
  // plain object we pushed has no _id - returning it would hand the client a
  // notice it cannot later edit or delete.
  const savedNotice = classroom.notices[classroom.notices.length - 1];

  if (classroom.students && classroom.students.length > 0) {
    const baseUrl = clientBaseUrl();
    const noticeLink = baseUrl ? `${baseUrl}/classroom/${classroom._id}?notice=${savedNotice._id}` : '';
    const noticePromises = classroom.students.map(async (student) => {
      const studentEmail = student.personalNotificationEmail || student.email;
      if (studentEmail && !studentEmail.includes('@temp.pucit.edu.pk')) {
        await sendStyledEmail({
          to: studentEmail,
          subject: `New Notice: ${classroom.className} - ${newNotice.title}`,
          title: `Announcement: ${newNotice.title}`,
          bodyText: `<strong>${escapeEmailHtml(req.user.name)}</strong> (${escapeEmailHtml(actorRoleLabel(req.user))}) posted a new announcement in <strong>${escapeEmailHtml(classroom.className)}</strong>.<br><br><span style="color:#e4e4e7;">${emailPlainText(newNotice.content)}</span>`,
          details: [
            { label: 'Course', value: classroom.className },
            { label: 'Notice Title', value: newNotice.title },
            { label: 'Posted By', value: formatActor(req.user) }
          ],
          kind: 'notice',
          actionUrl: noticeLink,
          actionLabel: 'View Details in Portal'
        });
      }
    });
    await Promise.all(noticePromises).catch(err => console.warn('Failed to dispatch notice emails:', err));
  }

  res.status(201).json({
    status: 'success',
    message: 'Notice published successfully!',
    data: { notice: savedNotice },
  });
});

// Helper: Who may edit or delete a notice. Posting only needs "is staff", but
// rewriting or removing somebody else's announcement is a stronger right, so it
// is limited to the author, the classroom's assigned teacher, or an admin.
const canManageNotice = (classroom, user) => {
  if (user.role === 'ADMIN') return true;
  if (classroom.teacher && classroom.teacher.toString() === user._id.toString()) return true;
  return false;
};

// PATCH /classrooms/:classroomId/notices/:noticeId
exports.updateNotice = catchAsync(async (req, res, next) => {
  const { classroomId, noticeId } = req.params;
  const { title, content, attachment, attachments } = req.body;

  if (!title || !content) {
    return next(new AppError('Notice title and content are required!', 400));
  }

  const classroom = await Classroom.findOne({ _id: classroomId, isActive: true });
  if (!classroom) return next(new AppError('Active classroom not found!', 404));

  const notice = classroom.notices.id(noticeId);
  if (!notice) return next(new AppError('Notice not found!', 404));

  const isAuthor = notice.author && notice.author.toString() === req.user._id.toString();
  if (!isAuthor && !canManageNotice(classroom, req.user)) {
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
  await classroom.save();
  if (removedIds.length) await safeDestroyPublicIds(removedIds);

  res.status(200).json({
    status: 'success',
    message: 'Notice updated successfully!',
    data: { notice },
  });
});

// DELETE /classrooms/:classroomId/notices/:noticeId
exports.deleteNotice = catchAsync(async (req, res, next) => {
  const { classroomId, noticeId } = req.params;

  const classroom = await Classroom.findOne({ _id: classroomId, isActive: true });
  if (!classroom) return next(new AppError('Active classroom not found!', 404));

  const notice = classroom.notices.id(noticeId);
  if (!notice) return next(new AppError('Notice not found!', 404));

  const isAuthor = notice.author && notice.author.toString() === req.user._id.toString();
  if (!isAuthor && !canManageNotice(classroom, req.user)) {
    return next(new AppError('You can only delete your own notices.', 403));
  }

  const ids = publicIdsFromNotice(notice);
  notice.deleteOne();
  await classroom.save();
  await safeDestroyPublicIds(ids);

  res.status(200).json({
    status: 'success',
    message: 'Notice deleted successfully!',
  });
});

// =============================================================================
// 15. SETTINGS & ENROLLMENT HELPERS
// =============================================================================
exports.updateClassroomSettings = catchAsync(async (req, res, next) => {
  const { classroomId } = req.params;
  const { className, sectionPrefix, maxCapacity, placeholderTeacherName, gradingScheme, sessionalActivities, colorKey } = req.body;

  // gradingScheme is selected as well so a weight change can be detected and trigger
  // recalculation of every stored grade.
  const currentClassroom = await Classroom.findOne({ _id: classroomId, isActive: true })
    .select('sessionalActivities gradingScheme')
    .lean();
  if (!currentClassroom) return next(new AppError('Active classroom not found!', 404));

  const updateData = {};
  if (className) updateData.className = className.trim();
  if (sectionPrefix) updateData.sectionPrefix = sectionPrefix.trim().toUpperCase();
  if (maxCapacity) updateData.maxCapacity = Number(maxCapacity);
  if (placeholderTeacherName !== undefined) updateData.placeholderTeacherName = placeholderTeacherName.trim();
  if (gradingScheme) {
    // Normalised to the same shape the rest of the code reads, so comparing it
    // against the stored scheme detects a real weight change rather than a
    // difference in field order or string-vs-number typing.
    const { sessionalWeight = 25, midsWeight = 35, finalsWeight = 40 } = gradingScheme;
    updateData.gradingScheme = {
      sessionalWeight: Number(sessionalWeight),
      midsWeight: Number(midsWeight),
      finalsWeight: Number(finalsWeight)
    };
  }
  if (colorKey !== undefined) updateData.colorKey = normaliseRoomColor(colorKey);
  if (Array.isArray(sessionalActivities)) {
    updateData.sessionalActivities = sessionalActivities.map(a => ({
      category: a.category.trim(),
      allocatedMarks: Number(a.allocatedMarks) || 0
    }));

    // Carry marks over only for a genuine rename. Pairing by index (the previous
    // behaviour) moved marks into the wrong activity whenever a row was added,
    // removed or reordered.
    const migrations = planActivityMigrations(
      currentClassroom.sessionalActivities,
      updateData.sessionalActivities,
      getNormalizedTargetKey
    );

    for (const { fromKey, toKey } of migrations) {
      await migrateClassroomActivityMarks(classroomId, fromKey, toKey);
    }
  }

  // Set when anything that feeds the grade maths changed - the activity list, an
  // activity's weightage, or the sessional/mids/finals split - so every stored
  // percentage, grade and grade point can be re-derived from the new weighting.
  // This must run AFTER the update below; recalculating first would read the old
  // weights and change nothing.
  const activitiesWereEdited =
    Array.isArray(updateData.sessionalActivities) &&
    activitiesChanged(currentClassroom.sessionalActivities, updateData.sessionalActivities);
  const schemeWasEdited =
    !!updateData.gradingScheme &&
    JSON.stringify(updateData.gradingScheme) !== JSON.stringify(currentClassroom.gradingScheme);
  const shouldRecalculateGrades = activitiesWereEdited || schemeWasEdited;

  const classroom = await Classroom.findOneAndUpdate(
    { _id: classroomId, isActive: true },
    updateData,
    { returnDocument: 'after' }
  )
    .populate('teacher', 'name email personalNotificationEmail')
    .populate('tas', 'name rollNo email personalNotificationEmail')
    .populate('students', 'name rollNo registrationNo email personalNotificationEmail')
    .populate('createdBy', 'name email role');

  if (!classroom) return next(new AppError('Active classroom not found!', 404));

  // Weights are now persisted, so every stored percentage and letter grade can be
  // re-derived from the new weighting.
  if (shouldRecalculateGrades) {
    const { updated, failed } = await recalculateClassroomGrades(classroomId);
    if (failed > 0) {
      console.warn(
        `updateClassroomSettings: ${failed} of ${updated + failed} marks could not be recalculated for classroom ${classroomId}`
      );
    }
  }

  res.status(200).json({
    status: 'success',
    message: 'Classroom settings updated successfully!',
    data: { classroom },
  });
});

exports.addStudentsBySuffixRolls = catchAsync(async (req, res, next) => {
  const { classroomId, rollSuffixes } = req.body;
  const targetClassId = classroomId || req.params.classroomId;

  if (!targetClassId || !Array.isArray(rollSuffixes) || rollSuffixes.length === 0) {
    return next(new AppError('Classroom ID and rollSuffixes array are required!', 400));
  }

  const classroom = await Classroom.findOne({ _id: targetClassId, isActive: true }).populate('teacher', 'name email personalNotificationEmail');
  if (!classroom) return next(new AppError('Active classroom not found!', 404));

  const targetRollNos = rollSuffixes.map(item => {
    const cleanStr = item.toString().trim().toUpperCase();
    if (cleanStr.startsWith(classroom.sectionPrefix)) return cleanStr;
    const digits = cleanStr.replace(/\D/g, '').padStart(3, '0');
    return `${classroom.sectionPrefix}${digits}`;
  });

  const matchingStudents = await User.find({ role: 'STUDENT', rollNo: { $in: targetRollNos } });
  const enrolledSet = new Set(classroom.students.map((id) => id.toString()));
  const newStudents = [];

  for (const student of matchingStudents) {
    if (classroom.students.length >= classroom.maxCapacity) break;
    const studentIdStr = student._id.toString();
    if (!enrolledSet.has(studentIdStr)) {
      classroom.students.push(student._id);
      enrolledSet.add(studentIdStr);
      newStudents.push(student);
    }
  }

  await classroom.save();
  await classroom.populate('students', 'name rollNo registrationNo email personalNotificationEmail');

  if (newStudents.length > 0) {
    const markPromises = newStudents.map((student) => {
      return Mark.findOneAndUpdate(
        { classroom: targetClassId, student: student._id },
        { $setOnInsert: { classroom: targetClassId, student: student._id } },
        { upsert: true, returnDocument: 'after' }
      );
    });
    await Promise.all(markPromises);
    await notifyEnrolledStudents(newStudents, classroom, req.user);
  }

  res.status(200).json({
    status: 'success',
    message: `Successfully added ${newStudents.length} students via suffix list!`,
    data: { classroom, addedCount: newStudents.length },
  });
});

exports.addBulkStudentsByRange = catchAsync(async (req, res, next) => {
  const { classroomId, startRoll, endRoll } = req.body;
  const targetClassId = classroomId || req.params.classroomId;

  if (!targetClassId || startRoll === undefined || endRoll === undefined) {
    return next(new AppError('Classroom ID, startRoll, and endRoll are required!', 400));
  }

  const classroom = await Classroom.findOne({ _id: targetClassId, isActive: true }).populate('teacher', 'name email personalNotificationEmail');
  if (!classroom) return next(new AppError('Active classroom not found!', 404));

  const start = parseInt(startRoll, 10);
  const end = parseInt(endRoll, 10);

  if (isNaN(start) || isNaN(end) || start > end) {
    return next(new AppError('Invalid range provided. Start must be less than or equal to End.', 400));
  }

  const targetRollNos = [];
  for (let i = start; i <= end; i++) {
    const paddedNum = i.toString().padStart(3, '0');
    targetRollNos.push(`${classroom.sectionPrefix}${paddedNum}`);
  }

  const matchingStudents = await User.find({ role: 'STUDENT', rollNo: { $in: targetRollNos } });
  const enrolledSet = new Set(classroom.students.map((id) => id.toString()));
  const newStudents = [];

  for (const student of matchingStudents) {
    if (classroom.students.length >= classroom.maxCapacity) break;
    const studentIdStr = student._id.toString();
    if (!enrolledSet.has(studentIdStr)) {
      classroom.students.push(student._id);
      enrolledSet.add(studentIdStr);
      newStudents.push(student);
    }
  }

  await classroom.save();
  await classroom.populate('students', 'name rollNo registrationNo email personalNotificationEmail');

  if (newStudents.length > 0) {
    const markPromises = newStudents.map((student) => {
      return Mark.findOneAndUpdate(
        { classroom: targetClassId, student: student._id },
        { $setOnInsert: { classroom: targetClassId, student: student._id } },
        { upsert: true, returnDocument: 'after' }
      );
    });
    await Promise.all(markPromises);
    await notifyEnrolledStudents(newStudents, classroom, req.user);
  }

  res.status(200).json({
    status: 'success',
    message: `Successfully enrolled ${newStudents.length} students in bulk range!`,
    data: { classroom, addedCount: newStudents.length },
  });
});

exports.addDropSeniorsList = catchAsync(async (req, res, next) => {
  const { classroomId, rollNumbers } = req.body;
  const targetClassId = classroomId || req.params.classroomId;

  if (!targetClassId || !Array.isArray(rollNumbers) || rollNumbers.length === 0) {
    return next(new AppError('Classroom ID and rollNumbers array are required!', 400));
  }

  const classroom = await Classroom.findOne({ _id: targetClassId, isActive: true }).populate('teacher', 'name email personalNotificationEmail');
  if (!classroom) return next(new AppError('Active classroom not found!', 404));

  const cleanRolls = rollNumbers.map((r) => r.trim().toUpperCase());
  const matchingStudents = await User.find({ role: 'STUDENT', $or: [{ rollNo: { $in: cleanRolls } }, { registrationNo: { $in: cleanRolls } }] });

  const enrolledSet = new Set(classroom.students.map((id) => id.toString()));
  const newStudents = [];

  for (const student of matchingStudents) {
    if (classroom.students.length >= classroom.maxCapacity) break;
    const studentIdStr = student._id.toString();
    if (!enrolledSet.has(studentIdStr)) {
      classroom.students.push(student._id);
      enrolledSet.add(studentIdStr);
      newStudents.push(student);
    }
  }

  await classroom.save();
  await classroom.populate('students', 'name rollNo registrationNo email personalNotificationEmail');

  if (newStudents.length > 0) {
    const markPromises = newStudents.map((student) => {
      return Mark.findOneAndUpdate(
        { classroom: targetClassId, student: student._id },
        { $setOnInsert: { classroom: targetClassId, student: student._id } },
        { upsert: true, returnDocument: 'after' }
      );
    });
    await Promise.all(markPromises);
    await notifyEnrolledStudents(newStudents, classroom, req.user);
  }

  res.status(200).json({
    status: 'success',
    message: `Successfully added ${newStudents.length} add/drop senior students!`,
    data: { classroom, addedCount: newStudents.length },
  });
});

// =============================================================================
// 16. GET MARKS FOR A SPECIFIC CLASSROOM
// =============================================================================
exports.getClassroomMarks = catchAsync(async (req, res, next) => {
  const { classroomId } = req.params;

  const classroom = await Classroom.findById(classroomId);
  if (!classroom) return next(new AppError('Classroom not found!', 404));

  let filter = { classroom: classroomId };

  if (req.user.role === 'STUDENT') {
    filter.student = req.user._id;
  } else {
    const isStaff = await verifyClassroomStaff(req.user._id, req.user.role, classroomId);
    if (!isStaff) {
      return next(new AppError('Unauthorized to view marks for this classroom.', 403));
    }
  }

  const marks = await Mark.find(filter)
    .populate('student', 'name rollNo registrationNo email personalNotificationEmail');

  res.status(200).json({
    status: 'success',
    results: marks.length,
    data: { marks },
  });
});

// =============================================================================
// 17. UPDATE / UPSERT INDIVIDUAL STUDENT MARKS
// =============================================================================
exports.updateStudentMarks = catchAsync(async (req, res, next) => {
  const { classroomId, studentId } = req.params;
  const { category, type, title, obtainedMarks, totalMarks, isAbsent, vivaMarks: incomingViva, hasViva } = req.body;

  const isStaff = await verifyClassroomStaff(req.user._id, req.user.role, classroomId);
  if (!isStaff) return next(new AppError('Unauthorized to update student marks.', 403));

  const classroom = await Classroom.findById(classroomId);
  if (!classroom) return next(new AppError('Classroom not found!', 404));

  const student = await User.findOne({ _id: studentId, role: 'STUDENT' });
  if (!student) return next(new AppError('Student record not found!', 404));

  const targetKey = getNormalizedTargetKey(category || type);

  let markRecord = await Mark.findOne({ classroom: classroomId, student: studentId });
  if (!markRecord) {
    markRecord = await Mark.create({ classroom: classroomId, student: studentId });
  }

  // VIVA: this endpoint historically rebuilt the whole subdocument, which silently
  // dropped hasViva/vivaMarks on every call. Resolve the gate against the incoming
  // value, falling back to whatever is already stored so an old client that omits
  // hasViva does not switch a viva-gated activity off.
  const previousEntry = ['mids', 'finals', 'finalProject'].includes(targetKey)
    ? markRecord[targetKey]
    : (markRecord[targetKey] || []).find(
      (item) => item.title.trim().toLowerCase() === (title || '').trim().toLowerCase()
    );
  const vivaEnabled = hasViva !== undefined ? Boolean(hasViva) : Boolean(previousEntry?.hasViva);
  // A blank incoming viva never erases a stored one - including while the gate
  // is off - so re-enabling the multiplier restores the previous scores instead
  // of an empty box the teacher has to refill.
  const incomingVivaBlank = incomingViva === undefined || incomingViva === null ||
    String(incomingViva).trim() === '';
  const vivaMarks = normalizeVivaScore(incomingVivaBlank ? previousEntry?.vivaMarks : incomingViva);

  if (vivaEnabled && !isAbsent && vivaMarks === null) {
    return next(new AppError(`Viva is ON for this evaluation, so a viva out of ${VIVA_MAX} is required.`, 400));
  }

  if (['mids', 'finals', 'finalProject'].includes(targetKey)) {
    markRecord[targetKey] = withVivaAdjusted({
      ...(previousEntry || {}),
      title: title || 'Exam',
      totalMarks: Number(totalMarks) || markRecord[targetKey]?.totalMarks || 0,
      obtainedMarks: isAbsent ? 0 : Number(obtainedMarks) || 0,
      isAbsent: Boolean(isAbsent),
      hasViva: vivaEnabled,
      vivaMarks,
    });
  } else {
    if (!title) return next(new AppError('Item title is required for evaluations.', 400));

    const cleanTitle = title.trim();
    if (!markRecord[targetKey]) markRecord[targetKey] = [];
    const itemIndex = markRecord[targetKey].findIndex(
      (item) => item.title.trim().toLowerCase() === cleanTitle.toLowerCase()
    );

    const itemData = withVivaAdjusted({
      ...(previousEntry || {}),
      title: cleanTitle,
      totalMarks: Number(totalMarks),
      obtainedMarks: isAbsent ? 0 : Number(obtainedMarks),
      isAbsent: Boolean(isAbsent),
      hasViva: vivaEnabled,
      vivaMarks,
    });

    if (itemIndex > -1) {
      markRecord[targetKey][itemIndex] = itemData;
    } else {
      markRecord[targetKey].push(itemData);
    }
  }

  await markRecord.save();

  res.status(200).json({
    status: 'success',
    message: `Marks updated successfully for ${student.name}!`,
    data: { markRecord },
  });
});

// =============================================================================
// 18. WHOLE-CLASS BATCH RESULTS UPLOAD
// =============================================================================
exports.updateWholeClassMarks = catchAsync(async (req, res, next) => {
  const { classroomId } = req.params;
  const { category, type, title, totalMarks, studentScores } = req.body; 

  const isStaff = await verifyClassroomStaff(req.user._id, req.user.role, classroomId);
  if (!isStaff) return next(new AppError('Unauthorized to upload whole-class marks.', 403));

  const classroom = await Classroom.findById(classroomId);
  if (!classroom) return next(new AppError('Classroom not found!', 404));

  if (!Array.isArray(studentScores) || studentScores.length === 0) {
    return next(new AppError('studentScores array is required for whole-class updates!', 400));
  }

  const targetKey = getNormalizedTargetKey(category || type);
  const parsedTotal = Number(totalMarks);

  if (['mids', 'finals', 'finalProject'].includes(targetKey)) {
    for (const scoreEntry of studentScores) {
      const isAbsent = Boolean(scoreEntry.isAbsent);
      const obtained = isAbsent ? 0 : Number(scoreEntry.obtainedMarks || 0);

      await Mark.findOneAndUpdate(
        { classroom: classroomId, student: scoreEntry.studentId },
        {
          $set: {
            [targetKey]: {
              title: title || 'Exam',
              totalMarks: parsedTotal,
              obtainedMarks: obtained,
              isAbsent: isAbsent,
            }
          }
        },
        { upsert: true, returnDocument: 'after' }
      );
    }
  } else {
    if (!title) return next(new AppError('Title is required for evaluation mark entries.', 400));
    
    for (const scoreEntry of studentScores) {
      let markRec = await Mark.findOne({ classroom: classroomId, student: scoreEntry.studentId });
      if (!markRec) {
        markRec = await Mark.create({ classroom: classroomId, student: scoreEntry.studentId });
      }

      const isAbsent = Boolean(scoreEntry.isAbsent);
      const obtained = isAbsent ? 0 : Number(scoreEntry.obtainedMarks || 0);
      const cleanTitle = title.trim();

      if (!markRec[targetKey]) markRec[targetKey] = [];
      const idx = markRec[targetKey].findIndex(item => item.title.trim().toLowerCase() === cleanTitle.toLowerCase());
      const itemPayload = { title: cleanTitle, totalMarks: parsedTotal, obtainedMarks: obtained, isAbsent };

      if (idx > -1) {
        markRec[targetKey][idx] = { ...markRec[targetKey][idx], ...itemPayload };
      } else {
        markRec[targetKey].push(itemPayload);
      }
      await markRec.save();
    }
  }

  res.status(200).json({
    status: 'success',
    message: `Whole-class marks successfully uploaded for ${studentScores.length} students!`,
  });
});

// =============================================================================
// 19. GET AUTO-DETECTABLE AVAILABLE STUDENTS
// =============================================================================
exports.getAvailableStudentsByPrefix = catchAsync(async (req, res, next) => {
  const { classroomId } = req.params;

  const classroom = await Classroom.findOne({ _id: classroomId, isActive: true });
  if (!classroom) return next(new AppError('Active classroom not found!', 404));

  const prefix = classroom.sectionPrefix.toUpperCase();

  const matchingStudents = await User.find({
    role: 'STUDENT',
    $or: [
      { rollNo: { $regex: `^${prefix}`, $options: 'i' } },
      { rollNo: { $regex: `^FRESHER_`, $options: 'i' } }
    ]
  }).select('name rollNo registrationNo email personalNotificationEmail');

  const enrolledStudentIds = new Set(classroom.students.map(id => id.toString()));
  const rejectedRolls = new Set((classroom.smartSearchRejectedRolls || []).map(r => r.toUpperCase()));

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
      rejectedRolls: classroom.smartSearchRejectedRolls || [],
      students: availableStudents
    }
  });
});

// =============================================================================
// 19b. TOGGLE SMART SEARCH REJECTION FOR A STUDENT
// =============================================================================
exports.toggleSmartSearchRejection = catchAsync(async (req, res, next) => {
  const { classroomId } = req.params;
  const { rollNo } = req.body;

  if (!rollNo || typeof rollNo !== 'string') {
    return next(new AppError('A roll number is required!', 400));
  }

  const classroom = await Classroom.findOne({ _id: classroomId, isActive: true });
  if (!classroom) return next(new AppError('Active classroom not found!', 404));

  const cleanRoll = rollNo.trim().toUpperCase();
  const rejected = classroom.smartSearchRejectedRolls || [];
  const alreadyRejected = rejected.includes(cleanRoll);

  if (alreadyRejected) {
    classroom.smartSearchRejectedRolls = rejected.filter(r => r !== cleanRoll);
  } else {
    classroom.smartSearchRejectedRolls = [...rejected, cleanRoll];
  }

  await classroom.save();

  res.status(200).json({
    status: 'success',
    message: alreadyRejected
      ? `${cleanRoll} restored into Smart Detect search (not rejected anymore).`
      : `${cleanRoll} won't appear in Smart Detect anymore. Manual enrollment is still available.`,
    data: {
      rejectedRolls: classroom.smartSearchRejectedRolls,
      isRejected: !alreadyRejected
    }
  });
});

// =============================================================================
// 20. BULK APPROVE AVAILABLE STUDENTS
// =============================================================================
exports.bulkApproveAvailableStudents = catchAsync(async (req, res, next) => {
  const { classroomId } = req.params;
  const { studentIds } = req.body;

  if (!Array.isArray(studentIds) || studentIds.length === 0) {
    return next(new AppError('An array of studentIds is required!', 400));
  }

  const classroom = await Classroom.findOne({ _id: classroomId, isActive: true })
    .populate('teacher', 'name email personalNotificationEmail');
  if (!classroom) return next(new AppError('Active classroom not found!', 404));

  const studentsToAdd = await User.find({
    _id: { $in: studentIds },
    role: 'STUDENT'
  });

  const enrolledSet = new Set(classroom.students.map(id => id.toString()));
  const successfullyAdded = [];

  for (const student of studentsToAdd) {
    const studentIdStr = student._id.toString();
    if (classroom.students.length >= classroom.maxCapacity) break;

    if (!enrolledSet.has(studentIdStr)) {
      classroom.students.push(student._id);
      enrolledSet.add(studentIdStr);
      successfullyAdded.push(student);
    }
  }

  await classroom.save();
  await classroom.populate('students', 'name rollNo registrationNo email personalNotificationEmail');

  if (successfullyAdded.length > 0) {
    const markPromises = successfullyAdded.map((student) => {
      return Mark.findOneAndUpdate(
        { classroom: classroomId, student: student._id },
        { $setOnInsert: { classroom: classroomId, student: student._id } },
        { upsert: true, returnDocument: 'after' }
      );
    });
    await Promise.all(markPromises);
    await notifyEnrolledStudents(successfullyAdded, classroom, req.user);
  }

  res.status(200).json({
    status: 'success',
    message: `Successfully approved and added ${successfullyAdded.length} students!`,
    data: { classroom, addedCount: successfullyAdded.length }
  });
});

// =============================================================================
// 21. ADMIN USER DELETION CONTROL
// =============================================================================
exports.adminDeleteUser = require('./authController').adminDeleteUser;

// =============================================================================
// 22. MARKSHEET BULK SHEET & UNASSIGNED ENDPOINTS (SYNCHRONIZED)
// =============================================================================
exports.getBulkMarksSheet = catchAsync(async (req, res, next) => {
  const { classroomId } = req.params;
  const classroom = await Classroom.findOne({ _id: classroomId, isActive: true })
    .populate('students', 'name rollNo registrationNo email');
  
  if (!classroom) return next(new AppError('Classroom not found!', 404));

  const existingMarks = await Mark.find({ classroom: classroomId });

  res.status(200).json({
    status: 'success',
    data: {
      classroom,
      students: classroom.students || [],
      existingMarks
    }
  });
});

exports.getUnassignedStudentsForActivity = catchAsync(async (req, res, next) => {
  const { classroomId } = req.params;
  const { category, title } = req.query;

  const classroom = await Classroom.findOne({ _id: classroomId, isActive: true })
    .populate('students', 'name rollNo registrationNo email');
  if (!classroom) return next(new AppError('Active classroom not found!', 404));

  const existingMarks = await Mark.find({ classroom: classroomId });
  const targetKey = getNormalizedTargetKey(category);
  const cleanTitle = (title || '').trim().toLowerCase();

  const unassignedStudents = (classroom.students || []).filter(student => {
    const studentId = student._id.toString();
    const markDoc = existingMarks.find(m => m.student.toString() === studentId);
    if (!markDoc) return true;

    if (['mids', 'finals', 'finalProject'].includes(targetKey)) {
      const examObj = markDoc[targetKey];
      return !examObj || (examObj.obtainedMarks === undefined && !examObj.isAbsent);
    }

    let list = markDoc[targetKey] && Array.isArray(markDoc[targetKey]) ? markDoc[targetKey] : [];
    const foundItem = list.find(e => e.title?.trim().toLowerCase() === cleanTitle);
    return !foundItem || (foundItem.obtainedMarks === undefined && !foundItem.isAbsent);
  });

  res.status(200).json({
    status: 'success',
    data: { unassignedStudents }
  });
});

exports.batchSubmitMarks = catchAsync(async (req, res, next) => {
  const { classroomId, category, title, totalMarks, marksData } = req.body;

  const isStaff = await verifyClassroomStaff(req.user._id, req.user.role, classroomId);
  if (!isStaff) return next(new AppError('Unauthorized to batch submit marks.', 403));

  const classroom = await Classroom.findById(classroomId);
  if (!classroom) return next(new AppError('Classroom not found!', 404));

  const targetKey = getNormalizedTargetKey(category);
  const cleanTitle = (title || 'Exam').trim();
  const parsedTotal = Number(totalMarks) || 10;

  // 1. Ensure the item is permanently registered in the Classroom schema
  if (['mids', 'finals', 'finalProject'].includes(targetKey)) {
    classroom[targetKey] = { title: cleanTitle, totalMarks: parsedTotal };
    await classroom.save();
  } else {
    if (!Array.isArray(classroom[targetKey])) classroom[targetKey] = [];
    const existingItem = classroom[targetKey].find(i => i.title && i.title.trim().toLowerCase() === cleanTitle.toLowerCase());
    if (existingItem) {
      existingItem.totalMarks = parsedTotal;
    } else {
      classroom[targetKey].push({ title: cleanTitle, totalMarks: parsedTotal });
    }
    await classroom.save();
  }

  // 2. Persist marks across student Mark documents
  if (Array.isArray(marksData)) {
    for (const entry of marksData) {
      const studentId = entry.studentId || entry.student || entry._id;
      if (!studentId) continue;

      let markRec = await Mark.findOne({ classroom: classroomId, student: studentId });
      if (!markRec) {
        markRec = new Mark({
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

      const rawVal = entry.obtainedMarks !== undefined ? String(entry.obtainedMarks).trim() : '';
      const isAbsent = Boolean(entry.isAbsent) || rawVal.toUpperCase() === 'A';
      const obtained = isAbsent ? 0 : Math.max(0, Number(rawVal) || 0);

      if (['mids', 'finals', 'finalProject'].includes(targetKey)) {
        markRec[targetKey] = {
          title: cleanTitle,
          totalMarks: parsedTotal,
          obtainedMarks: obtained,
          isAbsent,
          file: entry.file || markRec[targetKey]?.file || null
        };
      } else {
        if (!Array.isArray(markRec[targetKey])) markRec[targetKey] = [];
        const idx = markRec[targetKey].findIndex(i => i.title && i.title.trim().toLowerCase() === cleanTitle.toLowerCase());
        
        const payload = {
          title: cleanTitle,
          totalMarks: parsedTotal,
          obtainedMarks: obtained,
          isAbsent,
          file: entry.file || (idx > -1 ? markRec[targetKey][idx].file : null)
        };

        if (idx > -1) {
          markRec[targetKey][idx] = payload;
        } else {
          markRec[targetKey].push(payload);
        }
      }
      await markRec.save();
    }
  }

  res.status(200).json({
    status: 'success',
    message: 'Batch marks submitted successfully!'
  });
});

exports.deleteEvaluationItemRoute = catchAsync(async (req, res, next) => {
  const { classroomId, category, itemTitle } = req.body;

  const isStaff = await verifyClassroomStaff(req.user._id, req.user.role, classroomId);
  if (!isStaff) return next(new AppError('Unauthorized to delete evaluation.', 403));

  const classroom = await Classroom.findById(classroomId);
  if (!classroom) return next(new AppError('Classroom not found!', 404));

  const targetKey = getNormalizedTargetKey(category);
  const cleanTitle = (itemTitle || '').trim();

  if (['mids', 'finals', 'finalProject'].includes(targetKey)) {
    classroom[targetKey] = { title: 'Exam', totalMarks: 0, obtainedMarks: 0, isAbsent: false };
    await classroom.save();
    await Mark.updateMany(
      { classroom: classroomId },
      { $set: { [targetKey]: { title: 'Exam', totalMarks: 0, obtainedMarks: 0, isAbsent: false } } }
    );
  } else {
    if (classroom[targetKey]) {
      classroom[targetKey] = classroom[targetKey].filter(
        item => item.title.trim().toLowerCase() !== cleanTitle.toLowerCase()
      );
      await classroom.save();
    }
    await Mark.updateMany(
      { classroom: classroomId },
      { $pull: { [targetKey]: { title: { $regex: new RegExp(`^${cleanTitle}$`, 'i') } } } }
    );
  }

  res.status(200).json({
    status: 'success',
    message: 'Evaluation removed successfully!'
  });
});

// =============================================================================
// 23. CSV / EXCEL BATCH SYNC ENDPOINT
// =============================================================================
exports.syncExcelClassroomMarks = catchAsync(async (req, res, next) => {
  const { classroomId } = req.params;
  const { category, type, title, totalMarks } = req.body;

  const isStaff = await verifyClassroomStaff(req.user._id, req.user.role, classroomId);
  if (!isStaff) return next(new AppError('Unauthorized to sync marks.', 403));

  const classroom = await Classroom.findById(classroomId).populate('students', 'name rollNo registrationNo');
  if (!classroom) return next(new AppError('Classroom not found!', 404));

  if (!req.file || !req.file.buffer) {
    return next(new AppError('Please provide a valid CSV or Excel file to sync.', 400));
  }

  const targetKey = getNormalizedTargetKey(category || type);
  const cleanTitle = (title || 'Evaluation').trim();
  const parsedTotal = Number(totalMarks) || 10;

  if (['mids', 'finals', 'finalProject'].includes(targetKey)) {
    classroom[targetKey] = { title: cleanTitle, totalMarks: parsedTotal };
  } else {
    if (!Array.isArray(classroom[targetKey])) classroom[targetKey] = [];
    const exists = classroom[targetKey].find(i => i.title?.toLowerCase() === cleanTitle.toLowerCase());
    if (exists) {
      exists.totalMarks = parsedTotal;
    } else {
      classroom[targetKey].push({ title: cleanTitle, totalMarks: parsedTotal });
    }
  }
  await classroom.save();

  const content = req.file.buffer.toString('utf-8');
  const lines = content.split(/\r?\n/).map(l => l.trim()).filter(Boolean);

  let totalProcessed = 0;
  let updatedCount = 0;
  const errors = [];

  const studentMap = new Map();
  (classroom.students || []).forEach(st => {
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
      const targetPrefixed = `${classroom.sectionPrefix}${digits}`;
      studentId = studentMap.get(targetPrefixed);
    }

    if (!studentId) {
      errors.push(`Row ${i + 1}: Student "${rollCandidate}" not found in this classroom.`);
      continue;
    }

    const isAbsent = marksCandidate ? marksCandidate.toUpperCase() === 'A' : false;
    const obtained = isAbsent ? 0 : Math.max(0, Math.min(parsedTotal, Number(marksCandidate) || 0));

    let markDoc = await Mark.findOne({ classroom: classroomId, student: studentId });
    if (!markDoc) {
      markDoc = new Mark({
        classroom: classroomId,
        student: studentId,
        quizzes: [], assignments: [], presentations: [], projects: [], homework: [],
        classActivities: [], classParticipation: [], vivas: [], specialMarks: [], customActivities: []
      });
    }

    // The spreadsheet carries marks only. Any viva already recorded on the row
    // is PRESERVED rather than dropped - a spreadsheet re-upload must not quietly
    // wipe the viva multipliers a teacher keyed in by hand, which would change
    // every viva-gated student's grade.
    if (['mids', 'finals', 'finalProject'].includes(targetKey)) {
      const prevExam = markDoc[targetKey];
      markDoc[targetKey] = {
        title: cleanTitle,
        totalMarks: parsedTotal,
        obtainedMarks: obtained,
        isAbsent,
        hasViva: Boolean(prevExam && prevExam.hasViva),
        vivaMarks: prevExam ? normalizeVivaScore(prevExam.vivaMarks) : null
      };
    } else {
      if (!Array.isArray(markDoc[targetKey])) markDoc[targetKey] = [];
      const itemIdx = markDoc[targetKey].findIndex(e => e.title?.toLowerCase() === cleanTitle.toLowerCase());
      const prevItem = itemIdx > -1 ? markDoc[targetKey][itemIdx] : null;
      const payload = {
        title: cleanTitle,
        totalMarks: parsedTotal,
        obtainedMarks: obtained,
        isAbsent,
        hasViva: Boolean(prevItem && prevItem.hasViva),
        vivaMarks: prevItem ? normalizeVivaScore(prevItem.vivaMarks) : null
      };
      if (itemIdx > -1) {
        markDoc[targetKey][itemIdx] = { ...markDoc[targetKey][itemIdx], ...payload };
      } else {
        markDoc[targetKey].push(payload);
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