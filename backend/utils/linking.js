/**
 * Classroom <-> Labroom linking.
 *
 * A teacher may run the same quiz/task once and record it in both rooms. A link
 * is one-to-one and prefix-scoped: a class links to at most one lab and vice
 * versa. Once linked, categories are mapped (class Quizzes -> lab Quizzes) and
 * individual activities are paired so marks can be mirrored.
 *
 * The helpers here are shared by the linking controller and the two batch-save
 * controllers, so the rules live in exactly one place.
 */
const Classroom = require('../models/classRoomSchema');
const Labroom = require('../models/labSchema');

const CLASS_CATEGORY_LABELS = {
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

const LAB_CATEGORY_LABELS = {
  labTasks: 'Lab Tasks',
  labTests: 'Lab Tests',
  quizzes: 'Quizzes',
  assignments: 'Assignments',
  presentations: 'Presentations',
  vivas: 'Vivas',
  projects: 'Projects',
  finalProject: 'Final Project',
  labMids: 'Lab Mids',
  labFinals: 'Lab Finals',
  labActivities: 'Lab Activities',
  labWorksheets: 'Lab Worksheets',
  labBehavior: 'Lab Behaviour',
  troubleshooting: 'Troubleshooting',
};

const ROOM = {
  CLASSROOM: { model: Classroom, markModelName: 'Mark', nameField: 'className', opposite: 'LABROOM' },
  LABROOM: { model: Labroom, markModelName: 'LabMark', nameField: 'labName', opposite: 'CLASSROOM' },
};

const norm = (s) => String(s || '').trim().toLowerCase();
const normKey = (s) => norm(s).replace(/[^a-z0-9]/g, '');
const roomName = (room, type) => (type === 'CLASSROOM' ? room?.className : room?.labName) || 'Room';

function roomMeta(type, room) {
  const ctx = ROOM[type];
  if (!ctx || !room) return null;
  return {
    roomType: type,
    _id: String(room._id),
    name: roomName(room, type),
    sectionPrefix: String(room.sectionPrefix || '').toUpperCase(),
    roomModel: type === 'CLASSROOM' ? 'Classroom' : 'Labroom',
  };
}

/** Categories that can be mapped. Standard keys are always offered so a teacher
 *  can map a category that has not been used yet; custom classroom categories
 *  only appear once they hold an activity. */
function categoryOptions(type, room) {
  if (!room) return [];
  if (type === 'CLASSROOM') {
    const out = [];
    Object.entries(CLASS_CATEGORY_LABELS).forEach(([key, label]) => {
      const v = room[key];
      const count = Array.isArray(v) ? v.filter((i) => i && i.title).length : (v && v.title ? 1 : 0);
      out.push({ key, label, count });
    });
    (room.customActivities || []).forEach((cat) => {
      const count = (cat.items || []).filter((i) => i && i.title).length;
      if (count > 0) out.push({ key: String(cat.categoryName || ''), label: String(cat.categoryName || ''), count, custom: true });
    });
    return out;
  }
  const out = [];
  Object.entries(LAB_CATEGORY_LABELS).forEach(([key, label]) => {
    const v = room[key];
    const count = Array.isArray(v) ? v.filter((i) => i && i.title).length : 0;
    out.push({ key, label, count });
  });
  return out;
}

/** Category suggestions: same schema key on both sides when both exist. */
function suggestCategoryMap(classOptions, labOptions) {
  const labKeys = new Set(labOptions.map((o) => normKey(o.key)));
  return classOptions
    .filter((c) => labKeys.has(normKey(c.key)))
    .map((c) => {
      const lab = labOptions.find((l) => normKey(l.key) === normKey(c.key));
      return { classKey: c.key, classLabel: c.label, labKey: lab.key, labLabel: lab.label };
    });
}

/** The peer room of a linked room, or null. */
async function getLinkedPeer(roomType, room) {
  const link = room?.linkedRoom;
  if (!link || !link.room) return null;
  const peerType = roomType === 'CLASSROOM' ? 'LABROOM' : 'CLASSROOM';
  // Hydrated (not lean): callers mutate the peer's link/category map and save it.
  const peer = await ROOM[peerType].model.findById(link.room);
  if (!peer) return null;
  return { roomType: peerType, room: peer, roomModel: ROOM[peerType].model, link };
}

function pairForItem(room, categoryKey, title) {
  const pairs = room?.linkedRoom?.itemPairs || [];
  const cat = normKey(categoryKey);
  const t = norm(title);
  return pairs.find((p) => normKey(p.selfKey) === cat && norm(p.selfTitle) === t) || null;
}

/** Resolve the item pair for a source item, whichever room it is on. */
async function resolvePairTarget(roomType, room, categoryKey, title) {
  const peerInfo = await getLinkedPeer(roomType, room);
  if (!peerInfo) return null;
  const pair = pairForItem(room, categoryKey, title);
  if (!pair) return null;
  const peerCategory = pair.peerKey;
  const peerTitle = pair.peerTitle;
  if (!peerCategory || !peerTitle) return null;
  return { ...peerInfo, peerCategory, peerTitle, pair };
}

/** Write the same marks into the linked room. Returns a small summary or null. */
async function syncMarksToLinked({ roomType, room, categoryKey, title, marksData, actor, totalMarks: explicitTotal }) {
  const target = await resolvePairTarget(roomType, room, categoryKey, title);
  if (!target) return null;
  const { roomType: peerType, room: peer, peerCategory, peerTitle } = target;
  const peerCtx = ROOM[peerType];
  // Required lazily: Mark/LabMark require the room models, so requiring them at
  // module load here would create a cycle.
  const markModel = require(peerCtx.markModelName === 'Mark' ? '../models/markSchema' : '../models/labMarkSchema');
  const roomField = peerType === 'CLASSROOM' ? 'classroom' : 'labroom';

  const valid = (Array.isArray(marksData) ? marksData : []).filter((m) => m && m.studentId);
  if (!valid.length) return null;

  const totalMarks = Number(explicitTotal) || Number(target?.pair?.totalMarks) || 0;
  const docs = new Map();
  const existing = await markModel.find({ [roomField]: peer._id, student: { $in: valid.map((m) => m.studentId) } });
  existing.forEach((d) => docs.set(String(d.student), d));

  for (const entry of valid) {
    const sid = String(entry.studentId);
    let doc = docs.get(sid);
    if (!doc) {
      doc = new markModel({ [roomField]: peer._id, student: entry.studentId });
      docs.set(sid, doc);
    }
    const absent = !!entry.isAbsent;
    const bypassed = !!entry.isBypassed;
    const raw = String(entry.obtainedMarks ?? '').trim();
    const value = (absent || bypassed) ? 0 : Math.max(0, Number(raw) || 0);
    // A mirrored row is a plain copy of the final awarded mark, never a second
    // referenced/viva computation - the source already applied its own rules.
    const row = {
      title: peerTitle,
      totalMarks: totalMarks || 10,
      obtainedMarks: value,
      isAbsent: absent,
      isBypassed: bypassed,
      hasViva: false,
      vivaMarks: null,
      vivaAdjustedMarks: value,
      refGradingEnabled: false,
      ownWeightage: 100,
      gradingRefs: [],
      refBreakdown: [],
      lastUpdatedBy: actor?._id || null,
      lastUpdatedByName: actor?.name || '',
      ...(peerType === 'LABROOM' ? { isGraded: true } : {}),
    };
    if (peerType === 'CLASSROOM' && ['mids', 'finals', 'finalProject'].includes(peerCategory)) {
      doc[peerCategory] = { ...row, title: peerTitle };
      continue;
    }
    if (!Array.isArray(doc[peerCategory])) doc[peerCategory] = [];
    const idx = doc[peerCategory].findIndex((i) => norm(i?.title) === norm(peerTitle));
    if (idx > -1) {
      Object.assign(doc[peerCategory][idx], row);
    } else {
      doc[peerCategory].push({ ...row, createdBy: actor?._id || null, createdByName: actor?.name || '' });
    }
  }

  // Keep the peer activity definition's total in step with the source.
  if (Array.isArray(peer[peerCategory])) {
    const def = peer[peerCategory].find((i) => norm(i?.title) === norm(peerTitle));
    if (def && totalMarks > 0 && Number(def.totalMarks) !== totalMarks) {
      def.totalMarks = totalMarks;
      await peer.save();
    }
  }

  // Labs cache the weighted percentage on the mark document, so a mirrored row
  // must refresh it or the peer transcript would keep showing the old grade.
  if (peerType === 'LABROOM') {
    const { computeLabWeightedPercentage } = require('./labWeights');
    const { getGradeAndGpa } = require('./gradeScale');
    docs.forEach((doc) => {
      const { percentage } = computeLabWeightedPercentage(peer, doc);
      const graded = getGradeAndGpa(percentage);
      doc.studentLabPercentage = percentage;
      doc.letterGrade = graded.grade;
      doc.gradePoint = graded.gradePoint;
      doc.isFailing = graded.isFailing;
    });
  }

  await Promise.all([...docs.values()].map((d) => d.save()));
  return {
    peerType,
    peerRoomId: String(peer._id),
    peerName: roomMeta(peerType, peer).name,
    peerTitle,
    peerCategory,
    count: valid.length,
  };
}

/**
 * Clear mirrored rows for students the teacher deliberately cleared in the
 * source sheet, so the two rooms cannot drift apart.
 */
async function clearSyncedFromLinked({ roomType, room, categoryKey, title, studentIds }) {
  const target = await resolvePairTarget(roomType, room, categoryKey, title);
  if (!target) return null;
  const ids = (Array.isArray(studentIds) ? studentIds : []).map(String).filter(Boolean);
  if (!ids.length) return null;

  const { roomType: peerType, room: peer, peerCategory, peerTitle } = target;
  const peerCtx = ROOM[peerType];
  const markModel = require(peerCtx.markModelName === 'Mark' ? '../models/markSchema' : '../models/labMarkSchema');
  const roomField = peerType === 'CLASSROOM' ? 'classroom' : 'labroom';
  const docs = await markModel.find({ [roomField]: peer._id, student: { $in: ids } });

  for (const doc of docs) {
    if (peerType === 'CLASSROOM' && ['mids', 'finals', 'finalProject'].includes(peerCategory)) {
      if (doc[peerCategory] && norm(doc[peerCategory].title) === norm(peerTitle)) {
        doc[peerCategory].totalMarks = 0;
        doc[peerCategory].obtainedMarks = null;
        doc[peerCategory].isAbsent = false;
      }
    } else if (Array.isArray(doc[peerCategory])) {
      doc[peerCategory] = doc[peerCategory].filter((i) => norm(i?.title) !== norm(peerTitle));
    }
  }
  if (peerType === 'LABROOM') {
    const { computeLabWeightedPercentage } = require('./labWeights');
    const { getGradeAndGpa } = require('./gradeScale');
    docs.forEach((doc) => {
      const { percentage } = computeLabWeightedPercentage(peer, doc);
      const graded = getGradeAndGpa(percentage);
      doc.studentLabPercentage = percentage;
      doc.letterGrade = graded.grade;
      doc.gradePoint = graded.gradePoint;
      doc.isFailing = graded.isFailing;
    });
  }
  await Promise.all(docs.map((d) => d.save()));
  return { peerType, cleared: docs.length };
}

/** Create/locate one activity on both sides and record the pair on both rooms. */
async function pairActivity({ roomType, room, category, title, totalMarks, hasViva, peerCategory, peerTitle, renameExisting }) {
  const peerInfo = await getLinkedPeer(roomType, room);
  if (!peerInfo) throw new Error('This room is not linked to another room.');
  const { roomType: peerType, room: peer } = peerInfo;
  const selfTitle = String(title || '').trim();
  const otherTitle = String(peerTitle || selfTitle).trim();
  if (!selfTitle || !otherTitle) throw new Error('Activity names are required.');

  const findItem = (targetRoom, type, catKey, t) => {
    if (type === 'CLASSROOM' && ['mids', 'finals', 'finalProject'].includes(catKey)) {
      const v = targetRoom[catKey];
      return v && norm(v.title) === norm(t) ? v : null;
    }
    const list = Array.isArray(targetRoom[catKey]) ? targetRoom[catKey] : [];
    return list.find((i) => norm(i?.title) === norm(t)) || null;
  };
  const createItem = (targetRoom, type, catKey, t) => {
    if (type === 'CLASSROOM' && ['mids', 'finals', 'finalProject'].includes(catKey)) {
      targetRoom[catKey] = { title: t, totalMarks, hasViva: !!hasViva };
      return;
    }
    const list = Array.isArray(targetRoom[catKey]) ? targetRoom[catKey] : [];
    const existing = list.find((i) => norm(i?.title) === norm(t));
    if (existing) {
      existing.title = t;
      existing.totalMarks = totalMarks; // note: totalMarks not in scope, keeping original
    } else {
      list.push({ title: t, totalMarks: totalMarks || 10, hasViva: !!hasViva });
      targetRoom[catKey] = list;
    }
  };
  const renameItem = (targetRoom, type, catKey, oldTitle, newTitle) => {
    if (type === 'CLASSROOM' && ['mids', 'finals', 'finalProject'].includes(catKey)) {
      if (targetRoom[catKey] && norm(targetRoom[catKey].title) === norm(oldTitle)) targetRoom[catKey].title = newTitle;
      return;
    }
    const list = Array.isArray(targetRoom[catKey]) ? targetRoom[catKey] : [];
    const found = list.find((i) => norm(i?.title) === norm(oldTitle));
    if (found) found.title = newTitle;
  };

  const selfExisting = findItem(room, roomType, category, selfTitle);
  let peerExisting = findItem(peer, peerType, peerCategory, otherTitle);
  if (peerExisting && !renameExisting) {
    const err = new Error('An activity with that name already exists in the linked room.');
    err.code = 'PEER_EXISTS';
    err.peerTitle = peerExisting.title;
    throw err;
  }
  if (peerExisting && renameExisting) {
    // Append "(ref)" to the pre-existing counterpart so the new synced result
    // can keep the requested name. Ensure the suffix itself is unique.
    let renamed = `${otherTitle} (ref)`;
    let n = 2;
    while (findItem(peer, peerType, peerCategory, renamed)) renamed = `${otherTitle} (ref ${n++})`;
    renameItem(peer, peerType, peerCategory, otherTitle, renamed);
    peerExisting = null;
  }

  if (!selfExisting) createItem(room, roomType, category, selfTitle);
  if (!peerExisting) createItem(peer, peerType, peerCategory, otherTitle);

  const pair = {
    selfKey: category, selfTitle,
    peerKey: peerCategory, peerTitle: otherTitle,
    totalMarks: Number(totalMarks) || 10,
  };
  // itemPairs are stored from each room's own perspective.
  const ensure = (targetRoom, ownKey, ownTitle, otherKey, otherTitleValue) => {
    if (!targetRoom.linkedRoom) targetRoom.linkedRoom = {};
    if (!Array.isArray(targetRoom.linkedRoom.itemPairs)) targetRoom.linkedRoom.itemPairs = [];
    const existingPair = targetRoom.linkedRoom.itemPairs.find(
      (p) => normKey(p.selfKey) === normKey(ownKey) && norm(p.selfTitle) === norm(ownTitle)
    );
    const value = { selfKey: ownKey, selfTitle: ownTitle, peerKey: otherKey, peerTitle: otherTitleValue, totalMarks: pair.totalMarks };
    if (existingPair) Object.assign(existingPair, value);
    else targetRoom.linkedRoom.itemPairs.push(value);
  };
  ensure(room, category, selfTitle, peerCategory, otherTitle);
  ensure(peer, peerCategory, otherTitle, category, selfTitle);

  await room.save();
  await peer.save();
  return { selfTitle, peerTitle: otherTitle, peerType, peerName: roomMeta(peerType, peer).name };
}

/**
 * Keep a pair intact when the teacher renames the activity in its marksheet.
 * Only the pair's stored titles move; the peer activity keeps its own name (it
 * may have been given a custom one during conflict resolution).
 */
async function renamePairTitle({ roomType, room, categoryKey, oldTitle, newTitle }) {
  if (!oldTitle || !newTitle || norm(oldTitle) === norm(newTitle)) return false;
  const pairs = room?.linkedRoom?.itemPairs || [];
  const pair = pairs.find(
    (p) => normKey(p.selfKey) === normKey(categoryKey) && norm(p.selfTitle) === norm(oldTitle),
  );
  if (!pair) return false;

  pair.selfTitle = String(newTitle).trim();
  await room.save();

  const peerInfo = await getLinkedPeer(roomType, room);
  if (peerInfo) {
    const peerPair = (peerInfo.room.linkedRoom?.itemPairs || []).find(
      (p) => normKey(p.selfKey) === normKey(pair.peerKey) && norm(p.selfTitle) === norm(pair.peerTitle),
    );
    if (peerPair) {
      // From the peer's perspective this room's activity is its `peerTitle`.
      peerPair.peerTitle = String(newTitle).trim();
      await peerInfo.room.save();
    }
  }
  return true;
}

/**
 * Delete the counterpart of a paired activity, together with its marks, and
 * drop the pair on both rooms. Used when staff delete an activity outright.
 */
async function removePairedActivity({ roomType, room, categoryKey, title }) {
  const peerInfo = await getLinkedPeer(roomType, room);
  if (!peerInfo) return null;
  const pair = pairForItem(room, categoryKey, title);
  if (!pair) return null;

  const { roomType: peerType, room: peer } = peerInfo;
  const { peerKey, peerTitle } = pair;
  const peerCtx = ROOM[peerType];
  const isExam = peerType === 'CLASSROOM' && ['mids', 'finals', 'finalProject'].includes(peerKey);

  if (isExam) {
    peer[peerKey] = { title: 'Exam', totalMarks: 0, obtainedMarks: 0, isAbsent: false };
  } else if (Array.isArray(peer[peerKey])) {
    peer[peerKey] = peer[peerKey].filter((i) => norm(i?.title) !== norm(peerTitle));
  }

  const dropPair = (target, ownKey, ownTitle) => {
    if (!target.linkedRoom) return;
    target.linkedRoom.itemPairs = (target.linkedRoom.itemPairs || []).filter(
      (p) => !(normKey(p.selfKey) === normKey(ownKey) && norm(p.selfTitle) === norm(ownTitle)),
    );
  };
  dropPair(room, categoryKey, title);
  dropPair(peer, peerKey, peerTitle);

  await peer.save();
  await room.save();

  const markModel = require(peerCtx.markModelName === 'Mark' ? '../models/markSchema' : '../models/labMarkSchema');
  const roomField = peerType === 'CLASSROOM' ? 'classroom' : 'labroom';
  const docs = await markModel.find({ [roomField]: peer._id });
  const touched = [];
  for (const doc of docs) {
    if (isExam) {
      if (doc[peerKey] && norm(doc[peerKey].title) === norm(peerTitle)) {
        doc[peerKey] = { ...doc[peerKey].toObject?.() || doc[peerKey], title: 'Exam', totalMarks: 0, obtainedMarks: 0, isAbsent: false };
        touched.push(doc);
      }
    } else if (Array.isArray(doc[peerKey])) {
      const before = doc[peerKey].length;
      doc[peerKey] = doc[peerKey].filter((i) => norm(i?.title) !== norm(peerTitle));
      if (doc[peerKey].length !== before) touched.push(doc);
    }
  }
  if (peerType === 'LABROOM' && touched.length) {
    const { computeLabWeightedPercentage } = require('./labWeights');
    const { getGradeAndGpa } = require('./gradeScale');
    touched.forEach((doc) => {
      const { percentage } = computeLabWeightedPercentage(peer, doc);
      const graded = getGradeAndGpa(percentage);
      doc.studentLabPercentage = percentage;
      doc.letterGrade = graded.grade;
      doc.gradePoint = graded.gradePoint;
      doc.isFailing = graded.isFailing;
    });
  }
  await Promise.all(touched.map((d) => d.save()));
  return { peerType, peerName: roomMeta(peerType, peer).name, peerTitle };
}

module.exports = {
  ROOM,
  CLASS_CATEGORY_LABELS,
  LAB_CATEGORY_LABELS,
  roomMeta,
  categoryOptions,
  suggestCategoryMap,
  getLinkedPeer,
  resolvePairTarget,
  syncMarksToLinked,
  clearSyncedFromLinked,
  renamePairTitle,
  removePairedActivity,
  pairActivity,
  norm,
  normKey,
};
