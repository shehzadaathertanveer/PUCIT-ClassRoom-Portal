const mongoose = require('mongoose');
const Classroom = require('../models/classRoomSchema');
const Labroom = require('../models/labSchema');
const Mark = require('../models/markSchema');
const LabMark = require('../models/labMarkSchema');
const User = require('../models/userSchema');
const catchAsync = require('../utils/catchAsyncError');
const AppError = require('../utils/appError');
const sendStyledEmail = require('../utils/emailService');
const { createInAppNotification } = require('../utils/notificationService');
const { sendWebPushToUser } = require('../utils/webPushService');
const { formatActor } = require('../utils/actorRole');
const { applyVivaToDoc } = require('../utils/viva');
const {
  resolveCategoryKey: resolveLabCategoryKey,
  computeLabWeightedPercentage,
  VALID_STANDARD_CATEGORIES: LAB_STANDARD_CATEGORIES,
} = require('../utils/labWeights');
const { getGradeAndGpa } = require('../utils/gradeScale');

const escapeEmailHtml = (value) => String(value || '')
  .replace(/&/g, '&amp;')
  .replace(/</g, '&lt;')
  .replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;')
  .replace(/'/g, '&#39;');

const emailPlainText = (value) => escapeEmailHtml(value).replace(/\r?\n/g, '<br>');

const CLASSROOM_SINGLE_KEYS = ['mids', 'finals', 'finalProject'];

const CLASSROOM_CATEGORY_MAP = {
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

const normalizeClassroomCategory = (raw) => {
  const clean = String(raw || '').trim().toLowerCase();
  if (CLASSROOM_CATEGORY_MAP[clean]) return CLASSROOM_CATEGORY_MAP[clean];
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
  return clean;
};

// Finds the exact stored result a recheck points at. A classroom's custom
// categories are nested under customActivities[].items; everything else is a
// top-level array (or a single exam object).
const findClassroomItem = (markDoc, category, itemTitle, rawCategory = '') => {
  if (!markDoc) return null;
  const title = String(itemTitle || '').trim().toLowerCase();
  if (CLASSROOM_SINGLE_KEYS.includes(category)) {
    const exam = markDoc[category];
    if (!exam) return null;
    const examTitle = String(exam.title || '').trim().toLowerCase();
    if (!title || examTitle === title || category.toLowerCase() === title) return exam;
    return null;
  }
  if (Array.isArray(markDoc[category])) {
    return markDoc[category].find((item) => String(item.title || '').trim().toLowerCase() === title) || null;
  }
  const wanted = String(rawCategory || category || '').trim().toLowerCase();
  const cat = (markDoc.customActivities || []).find((c) => {
    const name = String(c && c.categoryName ? c.categoryName : '').trim().toLowerCase();
    return name === wanted || name === String(category || '').toLowerCase();
  });
  const items = cat && Array.isArray(cat.items) ? cat.items : [];
  return items.find((item) => String(item.title || '').trim().toLowerCase() === title) || null;
};

const findLabItem = (markDoc, category, itemTitle) => {
  if (!markDoc) return null;
  const items = Array.isArray(markDoc[category]) ? markDoc[category] : (markDoc[category] ? [markDoc[category]] : []);
  const title = String(itemTitle || '').trim().toLowerCase();
  return items.find((item) => String(item.title || '').trim().toLowerCase() === title) || null;
};

const buildConfigs = () => ({
  classroom: {
    key: 'classroom',
    roomModel: Classroom,
    markModel: Mark,
    roomIdField: 'classroom',
    routeParam: 'classroomId',
    roomField: 'className',
    roomLabel: 'course',
    singleKeys: CLASSROOM_SINGLE_KEYS,
    resolveCategory: normalizeClassroomCategory,
    findItem: findClassroomItem,
    isEnrolled: (room, studentId) => (room.students || []).some((id) => String(id) === String(studentId)),
    ownerId: (room) => room.teacher || room.createdBy,
  },
  lab: {
    key: 'lab',
    roomModel: Labroom,
    markModel: LabMark,
    roomIdField: 'labroom',
    routeParam: 'labroomId',
    roomField: 'labName',
    roomLabel: 'lab',
    singleKeys: [],
    resolveCategory: (raw) => {
      const resolved = resolveLabCategoryKey(raw);
      return resolved || String(raw || '').trim();
    },
    findItem: findLabItem,
    isEnrolled: (room, studentId) => (room.students || []).some((id) => String(id) === String(studentId)),
    ownerId: (room) => room.teacher || room.createdBy,
  }
});

const configs = buildConfigs();

// A request belongs to the person who actually graded it, not the course owner.
// `assignedTo` is stamped with the original marker at submit time, so the
// assigned staff member and admins are the only ones who may resolve it. The
// course teacher is only a fallback for legacy requests that predate assignment
// and therefore carry no `assignedTo`.
const staffCanEdit = (req, room, request) => {
  if (!req.user) return false;
  if (req.user.role === 'ADMIN') return true;
  if (request.assignedTo && String(request.assignedTo) === String(req.user._id)) return true;
  if (!request.assignedTo) {
    if (room.teacher && String(room.teacher) === String(req.user._id)) return true;
    if (room.createdBy && String(room.createdBy) === String(req.user._id)) return true;
  }
  return false;
};

// Resolves the staff member a recheck should be routed to. The person who added
// the marks is the one who owns the recheck, but a course owner who merely saved
// the sheet later must not steal it back from the actual grader. So a non-owner
// author (item creator, then last editor, then sheet creator/editor) is preferred
// and the course owner is only used when nobody else is recorded.
const findAssignedStaff = async (item, doc, room) => {
  const ownerId = room.teacher || room.createdBy;
  const candidates = [
    { id: item?.createdBy, name: item?.createdByName },
    { id: item?.lastUpdatedBy, name: item?.lastUpdatedByName },
    { id: doc?.createdBy, name: doc?.createdByName },
    { id: doc?.lastUpdatedBy, name: doc?.lastUpdatedByName },
  ].filter((candidate) => candidate.id);

  // Non-owner markers first: the whole point is that the course instructor who
  // did not add the marks should not receive the request just because they are
  // the room owner.
  const ordered = [
    ...candidates.filter((candidate) => String(candidate.id) !== String(ownerId)),
    ...candidates.filter((candidate) => String(candidate.id) === String(ownerId)),
  ];

  const seen = new Set();
  for (const candidate of ordered) {
    const id = candidate.id;
    if (!id || seen.has(String(id))) continue;
    seen.add(String(id));
    const user = await User.findById(id).select('name email personalNotificationEmail notificationsEnabled').lean();
    if (user) {
      return {
        _id: user._id,
        name: candidate.name || user.name || 'Staff',
        email: user.personalNotificationEmail || user.email || '',
        notificationsEnabled: user.notificationsEnabled !== false,
      };
    }
  }

  if (ownerId) {
    const owner = await User.findById(ownerId).select('name email personalNotificationEmail notificationsEnabled').lean();
    if (owner) {
      return {
        _id: owner._id,
        name: owner.name || 'Course Teacher',
        email: owner.personalNotificationEmail || owner.email || '',
        notificationsEnabled: owner.notificationsEnabled !== false,
      };
    }
  }
  return { _id: null, name: item?.lastUpdatedByName || doc?.lastUpdatedByName || 'Course Staff', email: '', notificationsEnabled: false };
};

const makeSubmit = (cfg) => catchAsync(async (req, res, next) => {
  const roomId = req.params[cfg.routeParam];
  const { itemTitle, title, description } = req.body;
  const rawCategory = String(req.body.category || '').trim();
  const category = cfg.resolveCategory(rawCategory);

  if (!rawCategory || !String(itemTitle || '').trim()) {
    return next(new AppError('The result you want rechecked is required.', 400));
  }
  if (!String(title || '').trim() || !String(description || '').trim()) {
    return next(new AppError('Add a short title and describe what looks wrong.', 400));
  }

  const room = await cfg.roomModel.findById(roomId);
  if (!room) return next(new AppError('Room not found!', 404));
  if (!cfg.isEnrolled(room, req.user._id)) {
    return next(new AppError('You are not enrolled in this room.', 403));
  }

  const doc = await cfg.markModel.findOne({ [cfg.roomIdField]: roomId, student: req.user._id });
  if (!doc) return next(new AppError('No marks have been recorded for you yet.', 404));

  const item = cfg.findItem(doc, category, itemTitle, rawCategory);
  if (!item) return next(new AppError('That result could not be found. It may have been renamed or removed.', 404));
  if (item.isAbsent || item.isBypassed) {
    return next(new AppError('This result is marked absent/bypassed, so it cannot be rechecked. Contact your teacher instead.', 409));
  }

  const normalizedTitle = String(item.title || itemTitle).trim();
  const duplicate = (room.recheckRequests || []).find((r) =>
    r.status === 'PENDING' &&
    String(r.student) === String(req.user._id) &&
    String(r.category) === String(category) &&
    String(r.itemTitle || '').trim().toLowerCase() === normalizedTitle.toLowerCase()
  );
  if (duplicate) {
    return next(new AppError('You already have a pending recheck request for this result.', 409));
  }

  const assigned = await findAssignedStaff(item, doc, room);

  const request = {
    student: req.user._id,
    studentName: req.user.name || '',
    studentRollNo: req.user.rollNo || '',
    category,
    categoryLabel: rawCategory || category,
    itemTitle: normalizedTitle,
    itemTotalMarks: Number(item.totalMarks) || 0,
    title: String(title).trim(),
    description: String(description).trim(),
    status: 'PENDING',
    assignedTo: assigned._id || null,
    assignedToName: assigned.name || '',
    readBy: [],
  };

  room.recheckRequests.push(request);
  await room.save();

  const studentLabel = `${req.user.name || 'A student'}${req.user.rollNo ? ` (${req.user.rollNo})` : ''}`;
  const currentMarks = Number.isFinite(Number(item.obtainedMarks))
    ? `${item.obtainedMarks} / ${item.totalMarks}`
    : `Total ${item.totalMarks}`;
  const roomPath = cfg.key === 'lab' ? 'labrooms' : 'classroom';
  const baseUrl = String(process.env.CLIENT_URL || '').split(',')[0].trim().replace(/\/$/, '');
  const roomLink = baseUrl ? `${baseUrl}/${roomPath}/${room._id}` : `/${roomPath}/${room._id}`;
  const roomName = room[cfg.roomField] || '';

  // Always notify the exact staff member who recorded this grade via an
  // in-app notification + browser/mobile Web Push. This is keyed on their user
  // id so it still reaches them when they have no mailable address yet (for
  // example a fresher account on a temporary university email).
  if (assigned._id) {
    const pushTitle = `New recheck request: ${normalizedTitle}`;
    const pushBody = `${req.user.name || 'A student'} asked to recheck ${normalizedTitle}${roomName ? ` in ${roomName}` : ''}.`;
    try {
      const notification = await createInAppNotification({
        user: assigned,
        title: pushTitle,
        body: pushBody,
        url: roomLink,
        kind: 'recheck',
      });
      await sendWebPushToUser(assigned._id, {
        title: pushTitle,
        body: pushBody,
        url: roomLink,
        kind: 'recheck',
        notificationId: notification?._id ? String(notification._id) : '',
        urgency: 'high',
      });
    } catch (err) {
      console.warn('Failed to send recheck push notification:', err?.message || err);
    }
  }

  if (assigned.email && !assigned.email.includes('@temp.pucit.edu.pk')) {
    try {
      await sendStyledEmail({
        to: assigned.email,
        subject: `Recheck Request: ${normalizedTitle}`,
        title: 'New Recheck Request',
        bodyText: `<strong>${escapeEmailHtml(req.user.name || 'A student')}</strong> asked to recheck <strong>${escapeEmailHtml(normalizedTitle)}</strong> in ${cfg.roomLabel} <strong>${escapeEmailHtml(roomName)}</strong>.<br><br><strong>What looks wrong:</strong><br><span style="color:#e4e4e7;">${emailPlainText(description)}</span>`,
        details: [
          { label: 'Student', value: escapeEmailHtml(studentLabel) },
          { label: cfg.key === 'lab' ? 'Lab Course' : 'Course', value: escapeEmailHtml(roomName) },
          { label: 'Category', value: escapeEmailHtml(rawCategory || category) },
          { label: 'Result', value: escapeEmailHtml(normalizedTitle) },
          { label: 'Current marks', value: escapeEmailHtml(currentMarks) },
          { label: 'Request title', value: escapeEmailHtml(String(title).trim()) },
          { label: 'Submitted', value: new Date().toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short' }) },
        ],
        kind: 'recheck',
        importance: 'important',
        critical: true,
        actionUrl: roomLink,
        actionLabel: 'Open Recheck Inbox',
        // Push + in-app were dispatched above by user id; avoid duplicates.
        notify: false,
      });
    } catch (err) {
      console.warn('Failed to send recheck email:', err.message);
    }
  }

  res.status(201).json({
    status: 'success',
    message: 'Recheck request sent to the staff member who graded this result.',
    data: { request: room.recheckRequests[room.recheckRequests.length - 1] },
  });
});

const makeList = (cfg) => catchAsync(async (req, res, next) => {
  const roomId = req.params[cfg.routeParam];
  const room = await cfg.roomModel.findById(roomId);
  if (!room) return next(new AppError('Room not found!', 404));

  const viewerId = String(req.user._id);
  const peek = String(req.query.peek || '') === '1';
  const all = [...(room.recheckRequests || [])].sort(
    (a, b) => new Date(b.createdAt || 0) - new Date(a.createdAt || 0)
  );

  let unreadCount = 0;
  const requests = all.map((r) => {
    const read = (r.readBy || []).some((id) => String(id) === viewerId);
    if (!read) unreadCount += 1;
    const base = typeof r.toObject === 'function' ? r.toObject() : r;
    return { ...base, read };
  });

  // Opening the list counts as seeing it, same as the feedback inbox. The
  // `read` flags above were captured BEFORE that so the UI can still mark the
  // freshly-arrived items with a NEW badge for this one view.
  // A `peek` request only reads the badge/count and must not clear it, otherwise
  // merely loading the room would silently mark everything seen. Opening the
  // actual list leaves `peek` off and clears it.
  let changed = false;
  all.forEach((r) => {
    if (!(r.readBy || []).some((id) => String(id) === viewerId)) {
      r.readBy.push(req.user._id);
      changed = true;
    }
  });
  if (changed && !peek) await room.save();

  res.status(200).json({
    status: 'success',
    data: {
      requests,
      unreadCount,
      penalty: Number(room.recheckPenaltyMarks ?? 3),
    }
  });
});

const makeMarkRead = (cfg) => catchAsync(async (req, res, next) => {
  const roomId = req.params[cfg.routeParam];
  const room = await cfg.roomModel.findById(roomId);
  if (!room) return next(new AppError('Room not found!', 404));

  const ids = Array.isArray(req.body.requestIds) ? req.body.requestIds.map(String) : null;
  (room.recheckRequests || []).forEach((r) => {
    if (ids && !ids.includes(String(r._id))) return;
    if (!(r.readBy || []).some((id) => String(id) === String(req.user._id))) {
      r.readBy.push(req.user._id);
    }
  });
  await room.save();
  res.status(200).json({ status: 'success', message: 'Marked as seen.' });
});

const makePenalty = (cfg) => catchAsync(async (req, res, next) => {
  const roomId = req.params[cfg.routeParam];
  const value = Number(req.body.penaltyMarks ?? req.body.penalty);
  if (!Number.isFinite(value) || value < 0) {
    return next(new AppError('Penalty must be a number of 0 or more.', 400));
  }
  const room = await cfg.roomModel.findById(roomId);
  if (!room) return next(new AppError('Room not found!', 404));
  room.recheckPenaltyMarks = value;
  await room.save();
  res.status(200).json({
    status: 'success',
    message: `Recheck penalty set to ${value} mark(s).`,
    data: { penalty: value },
  });
});

const makeUpdateStatus = (cfg) => catchAsync(async (req, res, next) => {
  const roomId = req.params[cfg.routeParam];
  const { requestId } = req.params;
  const status = String(req.body.status || '').toUpperCase();

  if (!['FALSE_ALARM', 'RESOLVED'].includes(status)) {
    return next(new AppError('Status must be FALSE_ALARM or RESOLVED.', 400));
  }

  const room = await cfg.roomModel.findById(roomId);
  if (!room) return next(new AppError('Room not found!', 404));

  const request = (room.recheckRequests || []).id(requestId);
  if (!request) return next(new AppError('Recheck request not found.', 404));
  if (!staffCanEdit(req, room, request)) {
    return next(new AppError('Only the assigned staff member, the course teacher or an admin can resolve this request.', 403));
  }
  if (request.status !== 'PENDING') {
    return next(new AppError('This request has already been resolved.', 400));
  }

  const doc = await cfg.markModel.findOne({
    [cfg.roomIdField]: roomId,
    student: request.student,
  });
  if (!doc) return next(new AppError('The student\'s marksheet no longer exists.', 404));

  const item = cfg.findItem(doc, request.category, request.itemTitle, request.categoryLabel);
  if (!item) return next(new AppError('The result being rechecked no longer exists on the marksheet.', 409));
  if (item.isAbsent || item.isBypassed) {
    return next(new AppError('This result is marked absent/bypassed. Edit the marksheet directly instead of resolving here.', 409));
  }

  const total = Number(item.totalMarks) || 0;
  const before = Number(item.obtainedMarks) || 0;
  let after = before;
  let penaltyApplied = 0;
  let marksIncreased = 0;
  let marksDecreased = 0;

  if (status === 'FALSE_ALARM') {
    penaltyApplied = Math.max(0, Number(room.recheckPenaltyMarks ?? 3));
    after = Math.max(0, before - penaltyApplied);
  } else {
    marksIncreased = Math.max(0, Number(req.body.marksIncreased) || 0);
    marksDecreased = Math.max(0, Number(req.body.marksDecreased) || 0);
    if (marksIncreased > 0 && marksDecreased > 0) {
      return next(new AppError('Enter either marks increased OR marks decreased, not both.', 400));
    }
    if (marksIncreased === 0 && marksDecreased === 0) {
      return next(new AppError('Enter how many marks to increase or decrease.', 400));
    }
    after = before + marksIncreased - marksDecreased;
  }

  if (total > 0) after = Math.min(after, total);
  after = Math.max(0, after);

  const actuallyChanged = after !== before;
  if (actuallyChanged) {
    item.obtainedMarks = after;
    item.lastUpdatedBy = req.user._id;
    item.lastUpdatedByName = req.user.name || '';
    doc.lastUpdatedBy = req.user._id;
    doc.lastUpdatedByName = req.user.name || '';
    if (cfg.key === 'lab') {
      // LabMark has no pre-save hook, so refresh the derived viva marks and the
      // cached weighted grade here or the leaderboard/transcript would keep the
      // pre-recheck percentage until some later unrelated save.
      applyVivaToDoc(doc, LAB_STANDARD_CATEGORIES);
      const { percentage } = computeLabWeightedPercentage(room, doc);
      const graded = getGradeAndGpa(percentage);
      doc.studentLabPercentage = percentage;
      doc.letterGrade = graded.grade;
      doc.gradePoint = graded.gradePoint;
      doc.isFailing = graded.isFailing;
    }
    await doc.save();
  }

  request.status = status;
  request.handledBy = req.user._id;
  request.handledByName = req.user.name || '';
  request.handledAt = new Date();
  request.marksIncreased = status === 'RESOLVED' ? marksIncreased : 0;
  request.marksDecreased = status === 'RESOLVED' ? marksDecreased : 0;
  request.penaltyApplied = status === 'FALSE_ALARM' ? (before - after) : 0;
  await room.save();

  // Tell the student the outcome, including the exact mark movement so there is
  // no ambiguity about what the penalty did.
  try {
    const student = await User.findById(request.student).select('name email personalNotificationEmail').lean();
    const email = student && (student.personalNotificationEmail || student.email);
    if (email && !email.includes('@temp.pucit.edu.pk')) {
      const deltaLine = status === 'FALSE_ALARM'
        ? `The recheck found no problem, so <strong>${before - after} mark(s)</strong> were deducted as a false-alarm penalty.`
        : `The recheck found a problem. Your score changed from <strong>${before}</strong> to <strong>${after}</strong>.`;
      await sendStyledEmail({
        to: email,
        subject: `Recheck ${status === 'FALSE_ALARM' ? 'Closed' : 'Resolved'}: ${request.itemTitle}`,
        title: `Recheck ${status === 'FALSE_ALARM' ? 'Closed' : 'Resolved'}`,
        bodyText: `${deltaLine}<br/><br/><strong>${request.itemTitle}</strong> in ${cfg.roomLabel} <strong>${room[cfg.roomField] || ''}</strong> is now <strong>${after} / ${total}</strong>.`,
        details: [
          { label: 'Result', value: request.itemTitle },
          { label: 'Your request', value: request.title },
          { label: 'Outcome', value: status === 'FALSE_ALARM' ? 'False alarm' : 'Genuine problem' },
          { label: 'Marks', value: `${after} / ${total}` },
          { label: 'Checked by', value: req.user?.name ? formatActor(req.user) : 'Course staff' },
        ],
      });
    }
  } catch (err) {
    console.warn('Failed to send recheck outcome email:', err.message);
  }

  res.status(200).json({
    status: 'success',
    message: status === 'FALSE_ALARM'
      ? `Recheck closed as a false alarm. ${before - after} mark(s) deducted.`
      : `Recheck resolved. Score updated to ${after} / ${total}.`,
    data: {
      request,
      before,
      after,
      penaltyApplied: request.penaltyApplied,
    }
  });
});

// Admin-only hard delete. Unlike resolving, this removes the request entirely so
// no record of it remains in the room for staff to see. Guarded at the route and
// re-checked here so the controller stays safe if ever mounted elsewhere.
const makeDelete = (cfg) => catchAsync(async (req, res, next) => {
  const roomId = req.params[cfg.routeParam];
  const { requestId } = req.params;

  if (req.user.role !== 'ADMIN') {
    return next(new AppError('Only an administrator can delete a recheck request.', 403));
  }

  const room = await cfg.roomModel.findById(roomId);
  if (!room) return next(new AppError('Room not found!', 404));

  const request = (room.recheckRequests || []).id(requestId);
  if (!request) return next(new AppError('Recheck request not found.', 404));

  room.recheckRequests.pull(requestId);
  await room.save();

  res.status(200).json({
    status: 'success',
    message: 'Recheck request deleted.',
    data: { requestId },
  });
});

exports.submitClassroomRecheck = makeSubmit(configs.classroom);
exports.getClassroomRechecks = makeList(configs.classroom);
exports.markClassroomRechecksRead = makeMarkRead(configs.classroom);
exports.updateClassroomRecheckPenalty = makePenalty(configs.classroom);
exports.updateClassroomRecheckStatus = makeUpdateStatus(configs.classroom);
exports.deleteClassroomRecheck = makeDelete(configs.classroom);

exports.submitLabRecheck = makeSubmit(configs.lab);
exports.getLabRechecks = makeList(configs.lab);
exports.markLabRechecksRead = makeMarkRead(configs.lab);
exports.updateLabRecheckPenalty = makePenalty(configs.lab);
exports.updateLabRecheckStatus = makeUpdateStatus(configs.lab);
exports.deleteLabRecheck = makeDelete(configs.lab);
