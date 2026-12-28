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
const { hasExistingGradedActivity } = require('./activityPresence');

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
  labParticipation: 'Lab Participation',
  problemSolving: 'Problem Solving',
  homework: 'Homework',
  specialMarks: 'Special Marks',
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

// What a room shows when it has never configured sessional activities. These
// mirror the fallbacks the room pages render, so linking never offers a
// category the room itself would not display.
const DEFAULT_SESSIONAL = {
  CLASSROOM: ['Quizzes', 'Assignments'],
  LABROOM: ['Lab Tasks', 'Vivas', 'Lab Tests'],
};

/**
 * The lab category that plays the same role as a classroom category.
 *
 * A classroom's "Homework" has no lab twin under the same name, but the lab
 * schema has a Worksheets slot for exactly this kind of submitted work. Pairing
 * them here is what lets every classroom sessional activity find a home in the
 * lab instead of being mirrored into a category the lab page never renders.
 */
const CLASS_TO_LAB_COUNTERPART = {
  quizzes: 'quizzes',
  assignments: 'assignments',
  presentations: 'presentations',
  projects: 'projects',
  vivas: 'vivas',
  finalProject: 'finalProject',
  mids: 'labMids',
  finals: 'labFinals',
  classActivities: 'labActivities',
  homework: 'labWorksheets',
  classParticipation: 'labParticipation',
  specialMarks: 'specialMarks',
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
 *  only appear once they hold an activity.
 *
 *  Only categories the room actually grades (its sessional activities) are
 *  offered. The room pages render activities by walking sessionalActivities, so
 *  a category outside that list can hold marks and still be invisible - listing
 *  them here would promise a link that shows nothing. Rooms with no sessional
 *  activities configured fall back to the same defaults the room pages use. */
function categoryOptions(type, room) {
  if (!room) return [];
  const allowed = sessionalCategoryKeys(type, room);
  const keep = (key) => allowed.has(normKey(key));
  if (type === 'CLASSROOM') {
    const out = [];
    Object.entries(CLASS_CATEGORY_LABELS).forEach(([key, label]) => {
      if (!keep(key)) return;
      const v = room[key];
      const count = Array.isArray(v) ? v.filter((i) => i && i.title).length : (v && v.title ? 1 : 0);
      out.push({ key, label, count });
    });
    (room.customActivities || []).forEach((cat) => {
      const count = (cat.items || []).filter((i) => i && i.title).length;
      const key = String(cat.categoryName || '');
      if (count > 0 && keep(key)) out.push({ key, label: key, count, custom: true });
    });
    return out;
  }
  const out = [];
  Object.entries(LAB_CATEGORY_LABELS).forEach(([key, label]) => {
    if (!keep(key)) return;
    const v = room[key];
    const count = Array.isArray(v) ? v.filter((i) => i && i.title).length : 0;
    out.push({ key, label, count });
  });
  return out;
}

/** The schema key a sessional-activity name refers to for this room type, or ''. */
function categoryKeyFromLabel(type, rawLabel) {
  const clean = norm(rawLabel);
  if (!clean) return '';
  const labels = type === 'CLASSROOM' ? CLASS_CATEGORY_LABELS : LAB_CATEGORY_LABELS;
  if (labels[clean]) return clean;
  const exact = Object.entries(labels).find(([, label]) => norm(label) === clean);
  if (exact) return exact[0];

  if (type === 'CLASSROOM') {
    // "Final Project" must be tested before the generic "final"/"project"
    // rules, otherwise it resolves to the Finals slot and the marks land in the
    // wrong column.
    if (clean.includes('final project') || clean.includes('finalproject')) return 'finalProject';
    if (clean.includes('quiz')) return 'quizzes';
    if (clean.includes('assign')) return 'assignments';
    if (clean.includes('present')) return 'presentations';
    if (clean.includes('project')) return 'projects';
    if (clean.includes('homework') || clean.includes('home work')) return 'homework';
    if (clean.includes('class activ') || clean.includes('classactiv')) return 'classActivities';
    if (clean.includes('particip')) return 'classParticipation';
    if (clean.includes('viva')) return 'vivas';
    if (clean.includes('special')) return 'specialMarks';
    if (clean.includes('mid')) return 'mids';
    if (clean.includes('final')) return 'finals';
    return '';
  }
  if (clean.includes('final project') || clean.includes('finalproject')) return 'finalProject';
  if (clean.includes('task')) return 'labTasks';
  if (clean.includes('test')) return 'labTests';
  if (clean.includes('quiz')) return 'quizzes';
  if (clean.includes('assign')) return 'assignments';
  if (clean.includes('present')) return 'presentations';
  if (clean.includes('class participation') || clean.includes('classparticipation')) return 'labTasks';
  if (clean.includes('particip')) return 'labParticipation';
  if (clean.includes('problem')) return 'problemSolving';
  if (clean.includes('viva')) return 'vivas';
  if (clean.includes('project')) return 'projects';
  if (clean.includes('homework') || clean.includes('home work')) return 'homework';
  if (clean.includes('special')) return 'specialMarks';
  if (clean.includes('worksheet')) return 'labWorksheets';
  if (clean.includes('behavior') || clean.includes('behaviour')) return 'labBehavior';
  if (clean.includes('troubleshoot')) return 'troubleshooting';
  if (clean.includes('activ')) return 'labActivities';
  if (clean.includes('mid')) return 'labMids';
  if (clean.includes('final')) return 'labFinals';
  return '';
}

/** Keys the room grades, i.e. what its page renders. */
function sessionalCategoryKeys(type, room) {
  const list = Array.isArray(room?.sessionalActivities) ? room.sessionalActivities : [];
  const source = list.length ? list : DEFAULT_SESSIONAL[type].map((category) => ({ category }));
  const keys = new Set();
  source.forEach((a) => {
    const key = categoryKeyFromLabel(type, a?.category);
    if (key) keys.add(normKey(key));
  });
  return keys;
}

/**
 * Make sure the labroom has a sessional slot for every classroom sessional
 * activity, so a mirrored activity is actually rendered by the lab page.
 *
 * Additive and inert: a missing slot is appended with 0 allocated marks, which
 * leaves the lab's weight distribution (and every existing grade) untouched.
 * Existing entries are never edited or removed, and the lab's own defaults are
 * seeded first when it has never been configured.
 *
 * Returns the labels that were added.
 */
function ensureSessionalCoverage(classroom, labroom) {
  if (!classroom || !labroom) return [];
  const current = Array.isArray(labroom.sessionalActivities) ? labroom.sessionalActivities : [];
  const list = current.slice();
  if (!list.length) {
    DEFAULT_SESSIONAL.LABROOM.forEach((category) => list.push({ category, allocatedMarks: 0 }));
  }
  const have = new Set(list.map((a) => categoryKeyFromLabel('LABROOM', a?.category)).filter(Boolean));

  const added = [];
  sessionalCategoryKeys('CLASSROOM', classroom).forEach((rawKey) => {
    const classKey = Object.keys(CLASS_TO_LAB_COUNTERPART).find((k) => normKey(k) === rawKey);
    const labKey = classKey ? CLASS_TO_LAB_COUNTERPART[classKey] : '';
    if (!labKey || have.has(labKey)) return;
    const label = LAB_CATEGORY_LABELS[labKey] || labKey;
    list.push({ category: label, allocatedMarks: 0 });
    have.add(labKey);
    added.push(label);
  });

  if (added.length) labroom.sessionalActivities = list;
  return added;
}

/**
 * Safety net used right before an activity is paired: whatever category the
 * peer activity lands in must be a sessional slot on the peer, otherwise the
 * mirrored result exists in the database but the peer's page never shows it.
 * Returns true when a slot had to be added.
 */
function ensureCategorySessional(room, roomType, categoryKey) {
  if (!room || !categoryKey) return false;
  const key = categoryKeyFromLabel(roomType, categoryKey) || normKey(categoryKey);
  if (!key) return false;
  const current = Array.isArray(room.sessionalActivities) ? room.sessionalActivities : [];
  const list = current.slice();
  if (!list.length) {
    DEFAULT_SESSIONAL[roomType].forEach((category) => list.push({ category, allocatedMarks: 0 }));
  }
  const have = new Set(list.map((a) => categoryKeyFromLabel(roomType, a?.category)).filter(Boolean));
  if (have.has(normKey(key))) return false;

  const labels = roomType === 'CLASSROOM' ? CLASS_CATEGORY_LABELS : LAB_CATEGORY_LABELS;
  list.push({ category: labels[key] || String(categoryKey), allocatedMarks: 0 });
  room.sessionalActivities = list;
  return true;
}

/** The lab slot a classroom category pairs with, or '' when there is none. */
function labCounterpartKey(classKey) {
  const match = Object.keys(CLASS_TO_LAB_COUNTERPART).find((k) => normKey(k) === normKey(classKey));
  return match ? CLASS_TO_LAB_COUNTERPART[match] : '';
}

/** Category suggestions: same schema key on both sides, then the known twins. */
function suggestCategoryMap(classOptions, labOptions) {
  const labByKey = new Map(labOptions.map((o) => [normKey(o.key), o]));
  const out = [];
  const taken = new Set();

  // Exact key first: "quizzes" -> "quizzes" beats any synonym.
  classOptions.forEach((c) => {
    const lab = labByKey.get(normKey(c.key));
    if (!lab) return;
    taken.add(normKey(c.key));
    out.push({ classKey: c.key, classLabel: c.label, labKey: lab.key, labLabel: lab.label });
  });
  classOptions.forEach((c) => {
    const selfKey = normKey(c.key);
    if (taken.has(selfKey)) return;
    const lab = labByKey.get(normKey(labCounterpartKey(c.key)));
    if (!lab) return;
    taken.add(selfKey);
    out.push({ classKey: c.key, classLabel: c.label, labKey: lab.key, labLabel: lab.label });
  });
  return out;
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

/** Enrolled student IDs of a room (works for hydrated and lean documents). */
function rosterIds(room) {
  return new Set((room?.students || []).map((s) => String(s?._id || s)).filter(Boolean));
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

/**
 * Only students enrolled in BOTH rooms may receive a mirrored result. A student
 * who exists only in the peer room stays ungraded; a student who exists only in
 * the source room is discarded instead of becoming a ghost document.
 */
function eligibleLinkedCandidates(room, peer, marksData) {
  const sourceRoster = rosterIds(room);
  const peerRoster = rosterIds(peer);
  const submitted = (Array.isArray(marksData) ? marksData : []).filter((m) => m && m.studentId);
  const valid = submitted.filter((m) => {
    const sid = String(m.studentId);
    return (!sourceRoster.size || sourceRoster.has(sid)) && (!peerRoster.size || peerRoster.has(sid));
  });
  return { valid, skippedNonMembers: submitted.length - valid.length };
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

  const { valid, skippedNonMembers } = eligibleLinkedCandidates(room, peer, marksData);
  if (!valid.length) {
    return skippedNonMembers
      ? { peerType, peerRoomId: String(peer._id), peerName: roomMeta(peerType, peer).name, peerTitle, peerCategory, count: 0, skippedNonMembers, skipped: true }
      : null;
  }

  const totalMarks = Number(explicitTotal) || Number(target?.pair?.totalMarks) || 0;
  // Capture this before writing mirrored rows: only the peer's first upload of
  // a new activity may trigger its own auto-attendance sync.
  const peerIsNewActivity = !(await hasExistingGradedActivity({
    roomType: peerType,
    roomId: peer._id,
    categoryKey: peerCategory,
    titles: [peerTitle],
  }));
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
    // Keep the actual score on a bypassed mirrored row; weighting excludes it
    // via isBypassed, so the mirror stays reversible too.
    const value = absent ? 0 : Math.max(0, Number(raw) || 0);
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
    skippedNonMembers,
    isNewActivity: peerIsNewActivity,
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

  // The peer page renders activities by walking sessionalActivities, so a
  // category outside that list would receive the mirrored result and never
  // show it. Add the slot (0 marks) when it is missing - existing entries are
  // left exactly as they are.
  ensureCategorySessional(peer, peerType, peerCategory);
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
  categoryKeyFromLabel,
  sessionalCategoryKeys,
  ensureSessionalCoverage,
  ensureCategorySessional,
  suggestCategoryMap,
  getLinkedPeer,
  resolvePairTarget,
  eligibleLinkedCandidates,
  syncMarksToLinked,
  clearSyncedFromLinked,
  renamePairTitle,
  removePairedActivity,
  pairActivity,
  norm,
  normKey,
};
