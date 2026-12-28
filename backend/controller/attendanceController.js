const Attendance = require('../models/attendanceSchema');
const Classroom = require('../models/classRoomSchema');
const Labroom = require('../models/labSchema');
const LabMark = require('../models/labMarkSchema');
const Mark = require('../models/markSchema');
const catchAsync = require('../utils/catchAsyncError');
const AppError = require('../utils/appError');

const ROOM = {
  CLASSROOM: { model: Classroom, markModel: Mark, roomField: 'classroom', label: 'Classroom' },
  LABROOM: { model: Labroom, markModel: LabMark, roomField: 'labroom', label: 'Labroom' },
};

const getCtx = (roomType) => {
  const ctx = ROOM[roomType];
  if (!ctx) throw new AppError('Invalid room type.', 400);
  return ctx;
};

const defaultConfig = () => ({
  autoEnabled: false,
  dayOfWeek: 1,
  categoryKey: '',
  categoryLabel: '',
  defaultStatus: 'A',
});

// Only a saved, explicit 'P' changes the starting status of a fresh sheet.
// Unknown/legacy configs keep the historical 'A' behaviour.
const defaultStatusFor = (room) => (room?.attendanceConfig?.defaultStatus === 'P' ? 'P' : 'A');

const pad = (n) => String(n).padStart(2, '0');
const toDateKey = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const parseDateKey = (key) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(key || ''));
  if (!m) return null;
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  if (d.getFullYear() !== Number(m[1]) || d.getMonth() !== Number(m[2]) - 1 || d.getDate() !== Number(m[3])) return null;
  return d;
};

// Most recent date (on or before refDate) that falls on dayOfWeek (0=Sun..6=Sat)
const dateForWeekday = (dayOfWeek, refDate = new Date()) => {
  const d = new Date(refDate.getFullYear(), refDate.getMonth(), refDate.getDate());
  const diff = (d.getDay() - dayOfWeek + 7) % 7;
  d.setDate(d.getDate() - diff);
  return toDateKey(d);
};

const isStaffForRoom = (room, user) => {
  if (!user) return false;
  if (user.role === 'ADMIN' || user.role === 'TEACHER') {
    // TEACHER must be assigned; ADMIN always ok
    if (user.role === 'ADMIN') return true;
    const tid = room.teacher?._id || room.teacher;
    if (tid && String(tid) === String(user._id)) return true;
    // also allow global teachers? keep consistent with classroom: teachers allowed broadly in some places,
    // but for attendance editing restrict to room staff/admin.
  }
  const tid = room.teacher?._id || room.teacher;
  if (tid && String(tid) === String(user._id)) return true;
  const tas = room.tas || [];
  return tas.some((t) => String(t?._id || t) === String(user._id));
};

const isTeacherOrAdminForRoom = (room, user) => {
  if (!user) return false;
  if (user.role === 'ADMIN') return true;
  const tid = room.teacher?._id || room.teacher;
  return tid && String(tid) === String(user._id);
};

const isRoomMemberStudent = (room, user) => {
  if (!user) return false;
  return (room.students || []).some((s) => String(s?._id || s) === String(user._id));
};

async function getRoomOrThrow(roomType, roomId) {
  const { model } = getCtx(roomType);
  const room = await model.findById(roomId).populate('students', 'name rollNo registrationNo').lean();
  if (!room) throw new AppError('Room not found.', 404);
  return room;
}

function sortedStudents(room) {
  const prefix = String(room.sectionPrefix || '').trim().toUpperCase();
  const list = (room.students || []).slice();
  const key = (s) => String(s.rollNo || s.registrationNo || '').toUpperCase();
  return list.sort((a, b) => {
    const ak = key(a); const bk = key(b);
    const aP = prefix && ak.startsWith(prefix) ? 0 : 1;
    const bP = prefix && bk.startsWith(prefix) ? 0 : 1;
    if (aP !== bP) return aP - bP;
    return ak.localeCompare(bk, undefined, { numeric: true });
  });
}

exports.getConfig = catchAsync(async (req, res, next) => {
  const { roomType, roomId } = req.params;
  const room = await getRoomOrThrow(roomType, roomId);
  if (!isStaffForRoom(room, req.user)) return next(new AppError('Not authorized.', 403));
  res.status(200).json({ status: 'success', data: { config: { ...defaultConfig(), ...(room.attendanceConfig || {}) } } });
});

exports.setConfig = catchAsync(async (req, res, next) => {
  const { roomType, roomId } = req.params;
  const { model } = getCtx(roomType);
  const room = await model.findById(roomId);
  if (!room) return next(new AppError('Room not found.', 404));
  if (!isTeacherOrAdminForRoom(room, req.user)) return next(new AppError('Only the class instructor or admin can change auto-attendance settings.', 403));

  const { autoEnabled, dayOfWeek, categoryKey, categoryLabel, defaultStatus } = req.body || {};
  const dow = Number(dayOfWeek);
  room.attendanceConfig = {
    autoEnabled: Boolean(autoEnabled),
    dayOfWeek: Number.isFinite(dow) && dow >= 0 && dow <= 6 ? dow : 1,
    categoryKey: String(categoryKey || '').trim(),
    categoryLabel: String(categoryLabel || '').trim(),
    defaultStatus: defaultStatus === 'P' ? 'P' : 'A',
  };
  await room.save();
  res.status(200).json({ status: 'success', data: { config: room.attendanceConfig }, message: 'Attendance settings saved.' });
});

exports.listDates = catchAsync(async (req, res, next) => {
  const { roomType, roomId } = req.params;
  const room = await getRoomOrThrow(roomType, roomId);
  if (!isStaffForRoom(room, req.user)) return next(new AppError('Not authorized.', 403));
  const docs = await Attendance.find({ roomType, room: roomId }).select('date source updatedAt lastUpdatedByName createdByName').sort({ date: -1 }).lean();
  const list = docs.map((d) => ({ date: d.date, source: d.source, updatedAt: d.updatedAt, by: d.lastUpdatedByName || d.createdByName || '' }));
  res.status(200).json({ status: 'success', data: { dates: list } });
});

exports.getSheet = catchAsync(async (req, res, next) => {
  const { roomType, roomId } = req.params;
  const date = String(req.query.date || '').trim();
  if (!parseDateKey(date)) return next(new AppError('Valid date (YYYY-MM-DD) is required.', 400));
  const room = await getRoomOrThrow(roomType, roomId);
  const isStaff = isStaffForRoom(room, req.user);
  const isOwnerStudent = isRoomMemberStudent(room, req.user);
  if (!isStaff && !isOwnerStudent) return next(new AppError('Not authorized.', 403));

  const doc = await Attendance.findOne({ roomType, room: roomId, date }).populate('records.student', 'name rollNo registrationNo').lean();
  // build full roster sheet
  const students = sortedStudents(room);
  const recMap = new Map();
  if (doc) (doc.records || []).forEach((r) => { const id = String(r.student?._id || r.student); recMap.set(id, r); });
  const defaultStatus = defaultStatusFor(room);
  const records = students.map((s) => {
    const r = recMap.get(String(s._id));
    return {
      student: { _id: s._id, name: s.name, rollNo: s.rollNo, registrationNo: s.registrationNo },
      status: r ? (r.status === 'P' ? 'P' : 'A') : defaultStatus,
      source: r?.source || 'MANUAL',
      autoRef: r?.autoRef || { categoryKey: '', itemTitle: '' },
      markedByName: r?.markedByName || '',
      updatedByName: r?.updatedByName || '',
    };
  });
  const canEdit = isTeacherOrAdminForRoom(room, req.user) || (isStaff && !(doc && doc.source === 'AUTO')); 
  // Manual sheets: any staff can mark initially; editing after save restricted to teacher/admin (per spec "once attendance is marked only teacher or admin can edit it")
  const canEditSaved = isTeacherOrAdminForRoom(room, req.user);
  res.status(200).json({
    status: 'success',
    data: {
      date,
      source: doc?.source || 'MANUAL',
      exists: !!doc,
      defaultStatus,
      canEdit: doc ? canEditSaved : isStaff, // new sheet: staff can mark; existing: only teacher/admin
      canDelete: !!doc && isTeacherOrAdminForRoom(room, req.user),
      isAutoLocked: !!(doc && doc.source === 'AUTO') && !isTeacherOrAdminForRoom(room, req.user),
      records,
      room: { _id: room._id, name: room.className || room.labName, sectionPrefix: room.sectionPrefix, roomType },
    }
  });
});

exports.saveManual = catchAsync(async (req, res, next) => {
  const { roomType, roomId } = req.params;
  const { date, records } = req.body || {};
  if (!parseDateKey(String(date || ''))) return next(new AppError('Valid date (YYYY-MM-DD) is required.', 400));
  const { model } = getCtx(roomType);
  const room = await model.findById(roomId).populate('students', 'name rollNo registrationNo');
  if (!room) return next(new AppError('Room not found.', 404));
  const staff = isStaffForRoom(room, req.user);
  if (!staff) return next(new AppError('Not authorized.', 403));

  const existing = await Attendance.findOne({ roomType, room: roomId, date: String(date) });
  // Once marked, only teacher/admin can edit
  if (existing && !isTeacherOrAdminForRoom(room, req.user)) {
    return next(new AppError('Only the class instructor or admin can edit an existing attendance sheet.', 403));
  }
  // Auto-only sheet: only teacher/admin can edit (and we mark as MIXED if manual touched)
  if (existing && existing.source === 'AUTO' && !isTeacherOrAdminForRoom(room, req.user)) {
    return next(new AppError('Auto attendance can only be edited by the class instructor or admin.', 403));
  }

  const allowed = new Set((room.students || []).map((s) => String(s._id)));
  const incoming = Array.isArray(records) ? records : [];
  const byId = new Map();
  for (const r of incoming) {
    const sid = String(r.studentId || r.student || '');
    if (!sid || !allowed.has(sid)) continue;
    byId.set(sid, r.status === 'P' ? 'P' : 'A');
  }
  // Anyone not mentioned keeps their previous status, or the configured
  // default ('A' unless the teacher switched the sheet to 'P' by default).
  const defaultStatus = defaultStatusFor(room);
  const finalRecords = (room.students || []).map((s) => {
    const sid = String(s._id);
    const prev = (existing?.records || []).find((x) => String(x.student) === sid);
    const status = byId.has(sid) ? byId.get(sid) : (prev ? prev.status : defaultStatus);
    return {
      student: s._id,
      status,
      source: byId.has(sid) ? 'MANUAL' : (prev?.source || 'MANUAL'),
      autoRef: prev?.autoRef || { categoryKey: '', itemTitle: '' },
      markedBy: prev?.markedBy || req.user._id,
      markedByName: prev?.markedByName || req.user.name,
      updatedBy: req.user._id,
      updatedByName: req.user.name,
    };
  });

  let source = 'MANUAL';
  if (existing) {
    const hasAuto = finalRecords.some((r) => r.source === 'AUTO') || existing.source === 'AUTO';
    const hasManual = finalRecords.some((r) => r.source === 'MANUAL') || true;
    source = hasAuto && hasManual && existing.source === 'AUTO' ? 'MIXED' : (existing.source === 'AUTO' ? 'MIXED' : 'MANUAL');
    if (existing.source === 'MIXED') source = 'MIXED';
  }

  const doc = await Attendance.findOneAndUpdate(
    { roomType, room: roomId, date: String(date) },
    {
      $set: {
        roomModel: roomType === 'LABROOM' ? 'Labroom' : 'Classroom',
        records: finalRecords,
        source,
        lastUpdatedBy: req.user._id,
        lastUpdatedByName: req.user.name,
      },
      $setOnInsert: { createdBy: req.user._id, createdByName: req.user.name }
    },
    { upsert: true, returnDocument: 'after', setDefaultsOnInsert: true }
  );

  res.status(200).json({ status: 'success', message: 'Attendance saved.', data: { date: doc.date, source: doc.source, count: doc.records.length } });
});

// Delete a whole saved attendance sheet for one date. Only the room teacher
// or an admin may remove attendance; TAs and students cannot.
exports.deleteSheet = catchAsync(async (req, res, next) => {
  const { roomType, roomId } = req.params;
  const date = String(req.query.date || req.body?.date || '').trim();
  if (!parseDateKey(date)) return next(new AppError('Valid date (YYYY-MM-DD) is required.', 400));

  const { model } = getCtx(roomType);
  const room = await model.findById(roomId).lean();
  if (!room) return next(new AppError('Room not found.', 404));
  if (!isTeacherOrAdminForRoom(room, req.user)) {
    return next(new AppError('Only the class instructor or admin can delete attendance.', 403));
  }

  const deleted = await Attendance.findOneAndDelete({ roomType, room: roomId, date });
  if (!deleted) return next(new AppError('No attendance sheet exists on that date.', 404));

  res.status(200).json({
    status: 'success',
    message: `Attendance for ${date} deleted.`,
    data: { date },
  });
});

// Move a saved sheet to a corrected date. The unique (roomType, room, date)
// index protects against races; an occupied target is rejected rather than
// overwritten so no attendance is silently lost.
exports.moveDate = catchAsync(async (req, res, next) => {
  const { roomType, roomId } = req.params;
  const from = String(req.body?.from || '').trim();
  const to = String(req.body?.to || '').trim();
  if (!parseDateKey(from) || !parseDateKey(to)) return next(new AppError('Valid source and target dates are required.', 400));
  if (from === to) return res.status(200).json({ status: 'success', message: 'Date unchanged.', data: { date: from, moved: false } });

  const { model } = getCtx(roomType);
  const room = await model.findById(roomId).lean();
  if (!room) return next(new AppError('Room not found.', 404));
  if (!isTeacherOrAdminForRoom(room, req.user)) return next(new AppError('Only the class instructor or admin can change an attendance date.', 403));

  const doc = await Attendance.findOne({ roomType, room: roomId, date: from });
  if (!doc) return next(new AppError('No attendance sheet exists on the original date.', 404));
  const occupied = await Attendance.exists({ roomType, room: roomId, date: to });
  if (occupied) return next(new AppError('Attendance already exists on the new date. Edit that sheet instead.', 409));

  doc.date = to;
  doc.lastUpdatedBy = req.user._id;
  doc.lastUpdatedByName = req.user.name;
  try {
    await doc.save();
  } catch (err) {
    if (err?.code === 11000) return next(new AppError('Attendance already exists on the new date. Edit that sheet instead.', 409));
    throw err;
  }
  res.status(200).json({ status: 'success', message: 'Attendance date updated.', data: { from, date: to, moved: true } });
});

exports.getFullSheet = catchAsync(async (req, res, next) => {
  const { roomType, roomId } = req.params;
  const room = await getRoomOrThrow(roomType, roomId);
  const isStaff = isStaffForRoom(room, req.user);
  const isOwnerStudent = isRoomMemberStudent(room, req.user);
  if (!isStaff && !isOwnerStudent) return next(new AppError('Not authorized.', 403));

  const docs = await Attendance.find({ roomType, room: roomId }).sort({ date: 1 }).lean();
  const students = sortedStudents(room);
  const fallbackStatus = defaultStatusFor(room);
  const dates = docs.map((d) => d.date);
  // map date -> studentId -> status
  const byDate = new Map();
  docs.forEach((d) => {
    const m = new Map();
    (d.records || []).forEach((r) => m.set(String(r.student), r.status === 'P' ? 'P' : 'A'));
    byDate.set(d.date, { map: m, source: d.source });
  });

  const rows = students.map((s) => {
    const statuses = {};
    let present = 0;
    dates.forEach((dt) => {
      const entry = byDate.get(dt);
      const st = entry?.map.get(String(s._id)) || fallbackStatus;
      statuses[dt] = st;
      if (st === 'P') present++;
    });
    const percentage = dates.length ? Number(((present / dates.length) * 100).toFixed(2)) : 0;
    return { student: { _id: s._id, name: s.name, rollNo: s.rollNo, registrationNo: s.registrationNo }, statuses, present, total: dates.length, percentage };
  });

  res.status(200).json({
    status: 'success',
    data: {
      room: { _id: room._id, name: room.className || room.labName, sectionPrefix: room.sectionPrefix },
      dates,
      dateMeta: docs.map((d) => ({ date: d.date, source: d.source })),
      defaultStatus: fallbackStatus,
      rows,
      canEditAuto: isTeacherOrAdminForRoom(room, req.user),
    }
  });
});

exports.getMyAttendance = catchAsync(async (req, res, next) => {
  const { roomType, roomId } = req.params;
  const room = await getRoomOrThrow(roomType, roomId);
  if (!isRoomMemberStudent(room, req.user) && !isStaffForRoom(room, req.user)) return next(new AppError('Not authorized.', 403));
  const studentId = String(req.user._id);
  const fallbackStatus = defaultStatusFor(room);
  const docs = await Attendance.find({ roomType, room: roomId }).sort({ date: 1 }).lean();
  let present = 0;
  const records = docs.map((d) => {
    const r = (d.records || []).find((x) => String(x.student) === studentId);
    const status = r ? (r.status === 'P' ? 'P' : 'A') : fallbackStatus;
    if (status === 'P') present++;
    return { date: d.date, status, source: d.source };
  });
  const total = docs.length;
  const percentage = total ? Number(((present / total) * 100).toFixed(2)) : 0;
  res.status(200).json({ status: 'success', data: { records, present, total, percentage } });
});

// --- Auto attendance sync (called from mark controllers) ---
// Only a newly added activity item may create/update auto attendance. Editing
// marks on an existing activity (single sheet, complete marksheet, recalculation,
// etc.) must never be mistaken for a new marks entity and rewrite attendance.
async function syncAutoAttendanceForRoom({ roomType, room, categoryKey, itemTitle, actor, referenceDate, isNewActivity = false }) {
  try {
    if (!isNewActivity) return null;
    const cfg = room?.attendanceConfig;
    if (!cfg || !cfg.autoEnabled) return null;
    if (!cfg.categoryKey || String(cfg.categoryKey) !== String(categoryKey)) return null;

    const { markModel, roomField } = getCtx(roomType);
    const date = dateForWeekday(Number(cfg.dayOfWeek), referenceDate || new Date());

    // pull marks for this room and build presence map for this item
    const markDocs = await markModel.find({ [roomField]: room._id }).select('student ' + String(categoryKey)).lean();
    // map studentId -> status
    const statusByStudent = new Map();

    const getItems = (doc) => {
      const v = doc ? doc[categoryKey] : null;
      if (Array.isArray(v)) return v;
      if (v && typeof v === 'object') return [v];
      return [];
    };

    markDocs.forEach((doc) => {
      const sid = String(doc.student);
      const items = getItems(doc);
      // find matching item by title (case-insensitive)
      const match = items.find((it) => String(it.title || '').trim().toLowerCase() === String(itemTitle || '').trim().toLowerCase());
      if (!match) {
        // no record for this item => absent (per spec "absent on lab marks he was absent in lab")
        if (!statusByStudent.has(sid)) statusByStudent.set(sid, 'A');
        return;
      }
      if (match.isAbsent) statusByStudent.set(sid, 'A');
      else if (match.isBypassed) statusByStudent.set(sid, 'A'); // bypassed not present
      else statusByStudent.set(sid, 'P'); // has marks / present
    });

    // also ensure every enrolled student has a record (those with no mark doc at all => A)
    const students = room.students || [];
    const records = students.map((s) => {
      const sid = String(s._id || s);
      const status = statusByStudent.get(sid) || 'A';
      return {
        student: s._id || s,
        status,
        source: 'AUTO',
        autoRef: { categoryKey: String(categoryKey), itemTitle: String(itemTitle || '') },
        markedBy: actor?._id || null,
        markedByName: actor?.name || 'Auto',
        updatedBy: actor?._id || null,
        updatedByName: actor?.name || 'Auto',
      };
    });

    if (records.length === 0) return null;

    const existing = await Attendance.findOne({ roomType, room: room._id, date });
    // If existing is MANUAL, merge: keep manual but update auto-sourced entries only if not manually overridden?
    // Simpler & per spec: auto updates attendance automatically when marks change; so auto wins for auto-sourced fields.
    // We'll set/replace records but preserve any record whose source is MANUAL on a MIXED sheet by keeping its status.
    let finalRecords = records;
    let source = 'AUTO';
    if (existing) {
      const prevManual = new Map();
      (existing.records || []).forEach((r) => { if (r.source === 'MANUAL') prevManual.set(String(r.student), r); });
      if (prevManual.size > 0 || existing.source === 'MANUAL' || existing.source === 'MIXED') {
        source = 'MIXED';
        finalRecords = records.map((r) => {
          const pm = prevManual.get(String(r.student));
          if (pm) {
            return { ...r, status: pm.status, source: 'MANUAL', markedBy: pm.markedBy, markedByName: pm.markedByName, updatedBy: pm.updatedBy, updatedByName: pm.updatedByName };
          }
          return r;
        });
      }
    }

    await Attendance.findOneAndUpdate(
      { roomType, room: room._id, date },
      {
        $set: { roomModel: roomType === 'LABROOM' ? 'Labroom' : 'Classroom', records: finalRecords, source, lastUpdatedBy: actor?._id || null, lastUpdatedByName: actor?.name || 'Auto' },
        $setOnInsert: { createdBy: actor?._id || null, createdByName: actor?.name || 'Auto' }
      },
      { upsert: true, returnDocument: 'after', setDefaultsOnInsert: true }
    );
    return { date, count: finalRecords.length };
  } catch (err) {
    console.warn('Auto attendance sync failed:', err.message);
    return null;
  }
}

exports.syncAutoAttendanceForRoom = syncAutoAttendanceForRoom;
exports.dateForWeekday = dateForWeekday;
