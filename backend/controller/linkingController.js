const Classroom = require('../models/classRoomSchema');
const Labroom = require('../models/labSchema');
const catchAsync = require('../utils/catchAsyncError');
const AppError = require('../utils/appError');
const linking = require('../utils/linking');
const { isRoomMember } = require('../middleware/securityMiddleware');

const { ROOM, roomMeta, categoryOptions, suggestCategoryMap, ensureSessionalCoverage, norm, normKey } = linking;

const getContext = (roomType, roomId) => {
  const ctx = ROOM[roomType];
  if (!ctx) throw new AppError('Invalid room type.', 400);
  return { ctx, model: ctx.model };
};

const loadRoom = async (roomType, roomId) => {
  const { model } = getContext(roomType, roomId);
  const room = await model.findById(roomId);
  if (!room) throw new AppError('Room not found.', 404);
  return room;
};

/** Linking changes room settings, so only the instructor, a teacher, or an admin. */
const assertCanConfigure = (user, room) => {
  if (!user) throw new AppError('You must be signed in.', 401);
  if (user.role === 'ADMIN' || user.role === 'TEACHER') return;
  const teacherId = room.teacher?._id || room.teacher;
  if (teacherId && teacherId.toString() === user._id.toString()) return;
  throw new AppError('Only the class instructor or an admin can change linking settings.', 403);
};

const prefixOf = (room) => String(room.sectionPrefix || '').trim().toUpperCase();

/**
 * Bring an existing link up to date with the sessional-coverage rules.
 *
 * The labroom gets a sessional slot for every classroom sessional activity
 * (added with 0 marks, so weights and existing grades never move), and - until
 * the teacher has saved a mapping by hand - any classroom sessional category
 * without a mapping gets the obvious counterpart filled in. Both operations are
 * additive and idempotent, so nothing the teacher set is ever removed and it is
 * safe to run on every read.
 */
const healLink = async (roomType, room, peerInfo) => {
  const [classroom, labroom] = roomType === 'CLASSROOM' ? [room, peerInfo.room] : [peerInfo.room, room];
  const added = linking.ensureSessionalCoverage(classroom, labroom);

  let filled = 0;
  if (!room.linkedRoom?.mapEdited) {
    const existing = Array.isArray(room.linkedRoom?.categoryMap) ? room.linkedRoom.categoryMap : [];
    const have = new Set(existing.map((m) => normKey(m.classKey)));
    const missing = linking.suggestCategoryMap(
      linking.categoryOptions('CLASSROOM', classroom),
      linking.categoryOptions('LABROOM', labroom),
    ).filter((s) => !have.has(normKey(s.classKey)));
    if (missing.length) {
      const merged = existing.concat(missing.map((s) => ({
        classKey: s.classKey, classLabel: s.classLabel, labKey: s.labKey, labLabel: s.labLabel,
      })));
      room.linkedRoom.categoryMap = merged;
      peerInfo.room.linkedRoom.categoryMap = merged;
      filled = missing.length;
    }
  }

  if (added.length || filled) {
    await room.save();
    await peerInfo.room.save();
  }
  return { added, filled };
};

/** Full link status for one room, from that room's perspective.
 *
 *  `canHeal` gates the write-back: healing a link mutates room settings, so a
 *  read by someone who is not allowed to configure linking (a student opening
 *  the status endpoint) must leave the stored documents untouched. */
const buildStatus = async (roomType, room, canHeal = true) => {
  const peerInfo = await linking.getLinkedPeer(roomType, room);
  if (peerInfo && canHeal) await healLink(roomType, room, peerInfo);
  const selfOptions = categoryOptions(roomType, room);
  const peerOptions = peerInfo ? categoryOptions(peerInfo.roomType, peerInfo.room) : [];
  const categoryMap = (room.linkedRoom?.categoryMap || []).map((m) => ({
    classKey: m.classKey, classLabel: m.classLabel, labKey: m.labKey, labLabel: m.labLabel,
  }));
  return {
    linked: Boolean(peerInfo),
    self: roomMeta(roomType, room),
    me: {
      roomType,
      _id: String(room._id),
      name: roomType === 'CLASSROOM' ? room.className : room.labName,
      sectionPrefix: prefixOf(room),
      colorKey: room.colorKey || '',
    },
    peer: peerInfo ? roomMeta(peerInfo.roomType, peerInfo.room) : null,
    categoryOptions: { self: selfOptions, peer: peerOptions },
    suggestedMap: peerInfo ? suggestCategoryMap(
      roomType === 'CLASSROOM' ? selfOptions : peerOptions,
      roomType === 'CLASSROOM' ? peerOptions : selfOptions,
    ) : [],
    categoryMap,
    itemPairs: (room.linkedRoom?.itemPairs || []).map((p) => ({
      selfKey: p.selfKey, selfTitle: p.selfTitle, peerKey: p.peerKey, peerTitle: p.peerTitle, totalMarks: p.totalMarks,
    })),
  };
};

/** Rooms of the opposite type that share this room's section prefix. */
exports.listCandidates = catchAsync(async (req, res, next) => {
  const { roomType, roomId } = req.params;
  const room = await loadRoom(roomType, roomId);
  assertCanConfigure(req.user, room);

  const peerType = roomType === 'CLASSROOM' ? 'LABROOM' : 'CLASSROOM';
  const prefix = prefixOf(room);
  if (!prefix) {
    return res.status(200).json({ status: 'success', data: { candidates: [], prefix: '' } });
  }

  const { model: PeerModel } = getContext(peerType, roomId);
  const peers = await PeerModel.find({}).select('className labName sectionPrefix linkedRoom').lean();
  const candidates = peers
    .filter((p) => String(p.sectionPrefix || '').trim().toUpperCase() === prefix)
    .map((p) => ({
      _id: String(p._id),
      name: (peerType === 'CLASSROOM' ? p.className : p.labName) || 'Room',
      sectionPrefix: String(p.sectionPrefix || '').toUpperCase(),
      linkedRoomId: p.linkedRoom?.room ? String(p.linkedRoom.room) : '',
      linkedToSelf: p.linkedRoom?.room ? String(p.linkedRoom.room) === String(roomId) : false,
    }))
    .sort((a, b) => a.name.localeCompare(b.name));

  res.status(200).json({ status: 'success', data: { candidates, prefix } });
});

exports.getStatus = catchAsync(async (req, res, next) => {
  const { roomType, roomId } = req.params;
  const room = await loadRoom(roomType, roomId);
  if (!isRoomMember(req.user, room)) {
    return next(new AppError('You do not have access to this room.', 403));
  }
  // Healing writes to room settings, so only do it for a viewer who could have
  // changed linking anyway; everyone else gets a read-only snapshot.
  let canHeal = false;
  try { assertCanConfigure(req.user, room); canHeal = true; } catch { canHeal = false; }
  const status = await buildStatus(roomType, room, canHeal);
  res.status(200).json({ status: 'success', data: status });
});

exports.connect = catchAsync(async (req, res, next) => {
  const { roomType, roomId } = req.params;
  const { peerId } = req.body;
  const room = await loadRoom(roomType, roomId);
  assertCanConfigure(req.user, room);

  if (!peerId) return next(new AppError('Select a room to connect.', 400));
  const peerType = roomType === 'CLASSROOM' ? 'LABROOM' : 'CLASSROOM';
  const { model: PeerModel } = getContext(peerType, roomId);
  const peer = await PeerModel.findById(peerId);
  if (!peer) return next(new AppError('The selected room no longer exists.', 404));

  const selfPrefix = prefixOf(room);
  const peerPrefix = prefixOf(peer);
  if (!selfPrefix || selfPrefix !== peerPrefix) {
    return next(new AppError('Rooms can only be linked when their section prefixes match.', 400));
  }
  if (String(peer.linkedRoom?.room || '') && String(peer.linkedRoom.room) !== String(room._id)) {
    return next(new AppError('That room is already connected to another room. Disconnect it first.', 409));
  }
  if (String(room.linkedRoom?.room || '') && String(room.linkedRoom.room) !== String(peer._id)) {
    return next(new AppError('This room is already connected. Disconnect it first.', 409));
  }

  const roomModel = roomType === 'CLASSROOM' ? 'Classroom' : 'Labroom';
  const peerModel = peerType === 'CLASSROOM' ? 'Classroom' : 'Labroom';

  const applyLink = (target, targetType, other, otherType) => {
    if (!target.linkedRoom) target.linkedRoom = {};
    target.linkedRoom.roomType = otherType;
    target.linkedRoom.room = other._id;
    target.linkedRoom.roomModel = otherType === 'CLASSROOM' ? 'Classroom' : 'Labroom';
    if (!Array.isArray(target.linkedRoom.itemPairs)) target.linkedRoom.itemPairs = [];
    if (!Array.isArray(target.linkedRoom.categoryMap)) target.linkedRoom.categoryMap = [];
    // A fresh link starts from the server's own suggestions, so the gap-filling
    // heal is allowed to keep up with sessional activities added later.
    target.linkedRoom.mapEdited = false;
  };
  applyLink(room, roomType, peer, peerType);
  applyLink(peer, peerType, room, roomType);

  // Give the labroom a sessional slot for every classroom sessional activity
  // BEFORE suggestions are computed, so the new slots take part in the mapping
  // and anything mirrored across later is rendered by the lab page.
  const [classroom, labroom] = roomType === 'CLASSROOM' ? [room, peer] : [peer, room];
  const addedSessionals = ensureSessionalCoverage(classroom, labroom);

  // Pre-fill the category map from same-named categories so the teacher only has
  // to review, not re-enter, the obvious pairings.
  const selfOptions = categoryOptions(roomType, room);
  const peerOptions = categoryOptions(peerType, peer);
  const suggested = roomType === 'CLASSROOM'
    ? suggestCategoryMap(selfOptions, peerOptions)
    : suggestCategoryMap(peerOptions, selfOptions);
  const map = suggested.map((c) => ({
    classKey: c.classKey, classLabel: c.classLabel, labKey: c.labKey, labLabel: c.labLabel,
  }));
  if (map.length) {
    room.linkedRoom.categoryMap = map;
    peer.linkedRoom.categoryMap = map;
  }

  await room.save();
  await peer.save();

  const status = await buildStatus(roomType, room);
  const coverageNote = addedSessionals.length
    ? ` Added to the labroom: ${addedSessionals.join(', ')} (0 marks - adjust in lab settings).`
    : '';
  res.status(200).json({
    status: 'success',
    message: `Connected to ${status.peer?.name || 'the linked room'}.${coverageNote}`,
    data: status,
  });
});

exports.disconnect = catchAsync(async (req, res, next) => {
  const { roomType, roomId } = req.params;
  const room = await loadRoom(roomType, roomId);
  assertCanConfigure(req.user, room);
  const peerInfo = await linking.getLinkedPeer(roomType, room);
  if (!peerInfo) {
    return res.status(200).json({ status: 'success', message: 'This room is not linked.', data: await buildStatus(roomType, room) });
  }

  const clear = (target) => {
    if (!target.linkedRoom) target.linkedRoom = {};
    target.linkedRoom.roomType = '';
    target.linkedRoom.room = null;
    target.linkedRoom.roomModel = '';
    target.linkedRoom.categoryMap = [];
    target.linkedRoom.mapEdited = false;
    target.linkedRoom.itemPairs = [];
  };
  clear(room);
  clear(peerInfo.room);

  await room.save();
  await peerInfo.room.save();

  res.status(200).json({
    status: 'success',
    message: 'Disconnected. Existing marks in both rooms are untouched.',
    data: await buildStatus(roomType, room),
  });
});

exports.saveCategoryMap = catchAsync(async (req, res, next) => {
  const { roomType, roomId } = req.params;
  const room = await loadRoom(roomType, roomId);
  assertCanConfigure(req.user, room);

  const peerInfo = await linking.getLinkedPeer(roomType, room);
  if (!peerInfo) return next(new AppError('Connect a room before mapping categories.', 400));

  const incoming = Array.isArray(req.body.map) ? req.body.map : [];
  const classOpts = categoryOptions('CLASSROOM', roomType === 'CLASSROOM' ? room : peerInfo.room);
  const labOpts = categoryOptions('LABROOM', roomType === 'LABROOM' ? room : peerInfo.room);
  const classByKey = new Map(classOpts.map((o) => [normKey(o.key), o]));
  const labByKey = new Map(labOpts.map((o) => [normKey(o.key), o]));

  const seenClass = new Set();
  const map = [];
  for (const entry of incoming) {
    if (!entry || !entry.classKey || !entry.labKey) continue;
    const c = classByKey.get(normKey(entry.classKey));
    const l = labByKey.get(normKey(entry.labKey));
    if (!c || !l) continue; // ignore entries that no longer have activities
    if (seenClass.has(normKey(c.key))) continue; // one class category maps to one lab category
    seenClass.add(normKey(c.key));
    map.push({ classKey: c.key, classLabel: c.label, labKey: l.key, labLabel: l.label });
  }

  room.linkedRoom.categoryMap = map;
  peerInfo.room.linkedRoom.categoryMap = map;
  // The teacher owns the mapping from now on: the server stops filling gaps.
  room.linkedRoom.mapEdited = true;
  peerInfo.room.linkedRoom.mapEdited = true;
  await room.save();
  await peerInfo.room.save();

  res.status(200).json({
    status: 'success',
    message: 'Category mapping saved.',
    data: await buildStatus(roomType, room),
  });
});

/**
 * Pair an activity at creation time.
 *
 * Body: category, title (source title after any rename), totalMarks, hasViva,
 *       peerCategory, peerTitle, renameExisting, originalTitle.
 *
 * Returns 409 PEER_EXISTS when the counterpart name is already taken in the
 * linked room unless `renameExisting` is set (then it gets a "(ref)" suffix),
 * so the client can offer the three-way conflict choice.
 */
exports.pairActivity = catchAsync(async (req, res, next) => {
  const { roomType, roomId } = req.params;
  const room = await loadRoom(roomType, roomId);
  assertCanConfigure(req.user, room);

  const {
    category, title, totalMarks, hasViva,
    peerCategory, peerTitle, renameExisting, originalTitle,
  } = req.body;

  if (!category || !title) return next(new AppError('An activity category and title are required.', 400));
  if (!peerCategory || !peerTitle) return next(new AppError('Choose the activity category in the linked room.', 400));

  // The pair endpoint performs the rename of the source too when the conflict
  // dialog asked for custom names on both sides.
  if (originalTitle && norm(originalTitle) !== norm(title)) {
    const selfItems = room[category];
    if (Array.isArray(selfItems)) {
      const found = selfItems.find((i) => norm(i?.title) === norm(originalTitle));
      if (found) found.title = String(title).trim();
    } else if (room[category] && norm(room[category].title) === norm(originalTitle)) {
      room[category].title = String(title).trim();
    }
  }

  try {
    const result = await linking.pairActivity({
      roomType, room, category, title, totalMarks, hasViva,
      peerCategory, peerTitle, renameExisting: Boolean(renameExisting),
    });
    const status = await buildStatus(roomType, room);
    res.status(200).json({ status: 'success', message: `Paired with ${result.peerName}.`, data: status });
  } catch (err) {
    if (err.code === 'PEER_EXISTS') {
      return res.status(409).json({
        status: 'fail',
        message: err.message,
        code: 'PEER_EXISTS',
        data: { peerTitle: err.peerTitle },
      });
    }
    throw err;
  }
});

exports.unpair = catchAsync(async (req, res, next) => {
  const { roomType, roomId } = req.params;
  const { category, title } = req.body;
  const room = await loadRoom(roomType, roomId);
  assertCanConfigure(req.user, room);
  const peerInfo = await linking.getLinkedPeer(roomType, room);
  if (!peerInfo) return next(new AppError('This room is not linked.', 400));

  const pair = (room.linkedRoom?.itemPairs || []).find(
    (p) => normKey(p.selfKey) === normKey(category) && norm(p.selfTitle) === norm(title),
  );
  if (!pair) return next(new AppError('That activity is not paired.', 404));

  const removePair = (target, selfKey, selfTitle) => {
    target.linkedRoom.itemPairs = (target.linkedRoom.itemPairs || []).filter(
      (p) => !(normKey(p.selfKey) === normKey(selfKey) && norm(p.selfTitle) === norm(selfTitle)),
    );
  };
  removePair(room, category, title);
  removePair(peerInfo.room, pair.peerKey, pair.peerTitle);
  await room.save();
  await peerInfo.room.save();

  res.status(200).json({
    status: 'success',
    message: 'Unpaired. Marks already recorded in both rooms are untouched.',
    data: await buildStatus(roomType, room),
  });
});

/**
 * Helper used by the marksheet bootstrap: tells the sheet whether the activity
 * being opened can mirror into the linked room, and under what name.
 */
exports.resolvePair = catchAsync(async (req, res, next) => {
  const { roomType, roomId } = req.params;
  const { category, title } = req.query;
  const room = await loadRoom(roomType, roomId);
  if (!isRoomMember(req.user, room)) {
    return next(new AppError('You do not have access to this room.', 403));
  }
  const peerInfo = await linking.getLinkedPeer(roomType, room);
  if (!peerInfo) {
    return res.status(200).json({ status: 'success', data: { linked: false, pair: null } });
  }
  // The create dialog and the marksheet both resolve through here, so this is
  // where an older link picks up a lab slot it was missing. Only staff may
  // write: a student opening their marksheet must not trigger a save.
  try {
    assertCanConfigure(req.user, room);
    await healLink(roomType, room, peerInfo);
  } catch { /* read-only viewer: leave the stored link untouched */ }
  const pair = (room.linkedRoom?.itemPairs || []).find(
    (p) => normKey(p.selfKey) === normKey(category) && norm(p.selfTitle) === norm(title),
  ) || null;
  // Also report whether this category has a mapping, which is what enables the
  // "also add to the linked room" toggle while creating an activity.
  const mapEntry = (room.linkedRoom?.categoryMap || []).find(
    (m) => normKey(roomType === 'CLASSROOM' ? m.classKey : m.labKey) === normKey(category),
  ) || null;
  res.status(200).json({
    status: 'success',
    data: {
      linked: true,
      peer: roomMeta(peerInfo.roomType, peerInfo.room),
      pair,
      categoryMapping: roomType === 'CLASSROOM'
        ? (mapEntry ? { key: mapEntry.labKey, label: mapEntry.labLabel } : null)
        : (mapEntry ? { key: mapEntry.classKey, label: mapEntry.classLabel } : null),
    },
  });
});
