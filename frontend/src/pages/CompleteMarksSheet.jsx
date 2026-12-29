import { Fragment, useState, useEffect, useMemo, useCallback, useRef } from 'react';
import { useParams, useLocation } from 'react-router-dom';
import {
  ArrowLeftIcon,
  ChartBarIcon,
  CheckIcon,
  ExclamationTriangleIcon,
  LockClosedIcon,
  LockOpenIcon,
  PencilSquareIcon,
  UserGroupIcon,
} from '@heroicons/react/24/outline';
import API from '../api/axios';
import { useUI } from '../context/UIContext';
import {
  applyVivaMultiplier,
  effectiveMarks,
  normalizeVivaScore,
  VIVA_MAX,
} from '../utils/viva';
import { computeRefPreview, normalizeBypassedRefMode } from '../utils/refGrading';
import { CompleteSheetSkeleton } from '../components/LoadingScreen';
import { withActorRole } from '../utils/actorRole';
import { sortActivitiesAscending } from '../utils/activitySort';
import { useSmartBack } from '../utils/navigation';
import {
  parseBypassInput,
  formatBypassHydrated,
  UNGRADED_MARK,
} from '../utils/bypassInput';
import {
  buildXlsxWorkbook,
  computeXlsxWidths,
  estimateTextRowHeight,
  downloadXlsx,
} from '../utils/xlsxExport';

const normKey = (value = '') => String(value || '').trim().toLowerCase();

const isLabRowGraded = (item = {}) => {
  if (item.isGraded === true) return true;
  if (item.isGraded === false) return false;
  if (item.isAbsent === true || item.isBypassed === true) return true;
  return Number(item.obtainedMarks) > 0;
};

const getCategoryItems = (source, categoryKey, isLab) => {
  if (!source) return [];
  const direct = source[categoryKey];
  if (Array.isArray(direct)) return direct;
  if (direct && typeof direct === 'object' && direct.title) return [direct];

  const wanted = normKey(categoryKey);
  if (Array.isArray(source.customActivities)) {
    const custom = source.customActivities.find(
      (c) => normKey(c?.categoryName) === wanted
    );
    if (custom && Array.isArray(custom.items)) return custom.items;
  }
  return isLab ? [] : [];
};

const hasStoredNumber = (value) => (
  value !== undefined
  && value !== null
  && String(value).trim() !== ''
  && Number.isFinite(Number(value))
);

const storedNumericMark = (row, item) => {
  if (!row) return null;
  const refEnabled = Boolean(item?.refGradingEnabled || row.refGradingEnabled);
  const raw = refEnabled && hasStoredNumber(row.ownObtainedMarks)
    ? row.ownObtainedMarks
    : row.obtainedMarks;
  return hasStoredNumber(raw) ? Number(raw) : null;
};

/**
 * Resolve what one cell contributes to totals, mirroring effectiveMarks and
 * the referenced-grading preview so viva and reference edits update live.
 */
const previewRowFinal = ({ item, storedRow, marksDoc, rawActual, vivaRaw, unchanged }) => {
  const parsed = parseBypassInput(rawActual);
  const isAbsent = parsed.absent;
  const isBypass = !isAbsent && parsed.bypass;
  const isUngraded = parsed.ungraded
    || (!parsed.valid && !isBypass)
    || (!isAbsent && !isBypass && !parsed.hasValue);
  const vivaScore = normalizeVivaScore(vivaRaw);
  const actualValue = parsed.hasValue
    ? parsed.value
    : ((isBypass || parsed.ungraded) ? storedNumericMark(storedRow, item) : null);
  const vivaMissing = Boolean(item.hasViva)
    && !isAbsent
    && !isBypass
    && !isUngraded
    && parsed.hasValue
    && vivaScore === null;

  if (isAbsent) {
    return { final: 0, isAbsent: true, isBypass: false, isUngraded: false, vivaMissing: false };
  }
  if (isUngraded) {
    return { final: null, isAbsent: false, isBypass, isUngraded: true, vivaMissing: false };
  }

  const refEnabled = Boolean(item.refGradingEnabled || storedRow?.refGradingEnabled);
  if (refEnabled) {
    if (unchanged && storedRow) {
      const final = effectiveMarks(storedRow);
      return { final, isAbsent: false, isBypass, isUngraded: false, vivaMissing };
    }
    const refs = (Array.isArray(item.gradingRefs) && item.gradingRefs.length > 0
      ? item.gradingRefs
      : (Array.isArray(storedRow?.gradingRefs) ? storedRow.gradingRefs : []))
      .map((r) => ({
        category: r.categoryKey || r.category || '',
        categoryKey: r.categoryKey || r.category || '',
        categoryLabel: r.categoryLabel || r.categoryKey || r.category || '',
        itemTitle: r.itemTitle || r.title || '',
        weightage: Number(r.weightage) || 0,
        isFuture: Boolean(r.isFuture),
      }));
    const preview = computeRefPreview({
      ownMarks: actualValue ?? 0,
      ownTotal: item.totalMarks,
      isAbsent: false,
      isBypassed: isBypass,
      refs,
      refDoc: marksDoc,
      vivaEnabled: Boolean(item.hasViva),
      vivaMarks: vivaScore,
      ownWeightage: Number.isFinite(Number(item.ownWeightage)) ? Number(item.ownWeightage) : 100,
      bypassedRefMode: normalizeBypassedRefMode(storedRow?.bypassedRefMode),
    });
    return { final: preview.finalObtained, isAbsent: false, isBypass, isUngraded: false, vivaMissing };
  }

  if (actualValue === null) {
    return { final: null, isAbsent: false, isBypass, isUngraded: false, vivaMissing };
  }
  const final = item.hasViva ? applyVivaMultiplier(actualValue, vivaScore) : actualValue;
  return { final, isAbsent: false, isBypass, isUngraded: false, vivaMissing };
};

const rowToInput = (row, isLab) => {
  if (!row) return '';
  const rawStored = row.refGradingEnabled && row.ownObtainedMarks !== null && row.ownObtainedMarks !== undefined && String(row.ownObtainedMarks).trim() !== ''
    ? row.ownObtainedMarks
    : row.obtainedMarks;

  // A bypassed row keeps its actual score and is shown as "4.5 B" so staff can
  // read the mark while seeing it is excluded from totals.
  if (row.isBypassed) return formatBypassHydrated(rawStored);
  if (row.isAbsent) return 'A';

  if (isLab && !isLabRowGraded(row)) return '';

  if (rawStored === undefined || rawStored === null || String(rawStored).trim() === '') return '';
  if (Number(rawStored) === -99) return '';
  return String(rawStored);
};

const CompleteMarksSheet = () => {
  const { classroomId, labroomId, category: rawCategory } = useParams();
  const isLab = Boolean(labroomId);
  const roomId = labroomId || classroomId;
  const categoryKey = decodeURIComponent(rawCategory || '').trim();

  const location = useLocation();
  const { confirm: confirmDialog } = useUI();

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [room, setRoom] = useState(null);
  const [students, setStudents] = useState([]);
  const [existingMarks, setExistingMarks] = useState([]);
  const [edits, setEdits] = useState({});
  const [vivaEdits, setVivaEdits] = useState({});
  const [isEditing, setIsEditing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [toastMessage, setToastMessage] = useState('');
  const initialCellsRef = useRef({});
  const initialVivaRef = useRef({});
  const toastTimerRef = useRef(null);

  const showToast = useCallback((message) => {
    setToastMessage(message);
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    toastTimerRef.current = setTimeout(() => setToastMessage(''), 3200);
  }, []);

  const backPath = isLab ? `/labrooms/${roomId}` : `/classroom/${roomId}`;
  const goBack = useSmartBack(backPath);
  const displayCategory = location.state?.categoryLabel || categoryKey;

  const fetchSheetData = useCallback(async () => {
    try {
      setLoading(true);
      setError('');
      const res = await API.get(
        isLab
          ? `/labmarks/bulk-sheet/${roomId}`
          : `/classroommarks/bulk-sheet/${roomId}`
      );
      const data = res.data?.data || {};
      const currentRoom = isLab ? data.labroom : data.classroom;
      const roster = data.students || [];
      const marks = data.existingMarks || [];

      setRoom(currentRoom || null);
      setStudents(roster);
      setExistingMarks(marks);

      const cells = {};
      const vivaCells = {};
      roster.forEach((student) => {
        const sid = String(student._id);
        cells[sid] = {};
        vivaCells[sid] = {};
      });
      marks.forEach((doc) => {
        const studentId = String(doc.student?._id || doc.student);
        if (!cells[studentId]) cells[studentId] = {};
        if (!vivaCells[studentId]) vivaCells[studentId] = {};
        getCategoryItems(doc, categoryKey, isLab).forEach((row) => {
          if (!row?.title) return;
          const key = normKey(row.title);
          cells[studentId][key] = rowToInput(row, isLab);
          // Blank (never viva-scored) stays blank, not "0", so the sheet
          // can flag a missing viva instead of looking deliberately zeroed.
          vivaCells[studentId][key] = row.vivaMarks !== null && row.vivaMarks !== undefined
            ? String(row.vivaMarks)
            : '';
        });
      });

      initialCellsRef.current = JSON.parse(JSON.stringify(cells));
      initialVivaRef.current = JSON.parse(JSON.stringify(vivaCells));
      setEdits(cells);
      setVivaEdits(vivaCells);
    } catch (err) {
      setError(err.response?.data?.message || 'Failed to load the complete marksheet.');
    } finally {
      setLoading(false);
    }
  }, [isLab, roomId, categoryKey]);

  useEffect(() => {
    if (roomId && categoryKey) fetchSheetData();
  }, [roomId, categoryKey, fetchSheetData]);

  const items = useMemo(() => {
    const map = new Map();
    getCategoryItems(room, categoryKey, isLab).forEach((def) => {
      if (!def?.title) return;
      const key = normKey(def.title);
      map.set(key, {
        key,
        title: String(def.title).trim(),
        totalMarks: Number(def.totalMarks) || 10,
        hasViva: Boolean(def.hasViva),
        refGradingEnabled: Boolean(def.refGradingEnabled),
        ownWeightage: Number.isFinite(Number(def.ownWeightage)) ? Number(def.ownWeightage) : 100,
        gradingRefs: Array.isArray(def.gradingRefs) ? def.gradingRefs : [],
      });
    });

    existingMarks.forEach((doc) => {
      getCategoryItems(doc, categoryKey, isLab).forEach((row) => {
        if (!row?.title) return;
        const key = normKey(row.title);
        if (map.has(key)) return;
        map.set(key, {
          key,
          title: String(row.title).trim(),
          totalMarks: Number(row.totalMarks) || 10,
          hasViva: Boolean(row.hasViva),
          refGradingEnabled: Boolean(row.refGradingEnabled),
          ownWeightage: Number.isFinite(Number(row.ownWeightage)) ? Number(row.ownWeightage) : 100,
          gradingRefs: Array.isArray(row.gradingRefs) ? row.gradingRefs : [],
        });
      });
    });

    return sortActivitiesAscending(map.values());
  }, [room, existingMarks, categoryKey, isLab]);

  const rowsByStudent = useMemo(() => {
    const map = {};
    existingMarks.forEach((doc) => {
      const studentId = String(doc.student?._id || doc.student);
      const rowMap = {};
      getCategoryItems(doc, categoryKey, isLab).forEach((row) => {
        if (row?.title) rowMap[normKey(row.title)] = row;
      });
      map[studentId] = rowMap;
    });
    return map;
  }, [existingMarks, categoryKey, isLab]);

  const marksDocByStudent = useMemo(() => {
    const map = {};
    existingMarks.forEach((doc) => {
      const studentId = String(doc.student?._id || doc.student);
      map[studentId] = doc;
    });
    return map;
  }, [existingMarks]);

  const hasVivaItems = useMemo(() => items.some((item) => item.hasViva), [items]);

  const allocatedMarks = useMemo(() => {
    const fromState = Number(location.state?.allocatedMarks);
    if (Number.isFinite(fromState) && fromState > 0) return fromState;

    const normalize = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');
    const target = normalize(categoryKey);
    const acts = room?.sessionalActivities || [];
    const match = acts.find((act) => {
      const n = normalize(act?.category);
      if (!n) return false;
      if (n === target || n.replace(/s$/, '') === target.replace(/s$/, '')) return true;
      const groups = ['quiz', 'assign', 'viva', 'present', 'project', 'homework', 'particip', 'special', 'task', 'test', 'behavior', 'worksheet', 'troubleshoot', 'activ'];
      return groups.some((token) => n.includes(token) && target.includes(token));
    });
    return Number(match?.allocatedMarks) || 0;
  }, [location.state, room, categoryKey]);

  const tas = room?.tas || [];

  const handleEnableEdit = () => {
    setIsEditing(true);
  };

  const handleCellChange = (studentId, itemKey, value) => {
    setEdits((prev) => ({
      ...prev,
      [studentId]: {
        ...(prev[studentId] || {}),
        [itemKey]: value,
      },
    }));
  };

  const handleVivaChange = (studentId, itemKey, value) => {
    setVivaEdits((prev) => ({
      ...prev,
      [studentId]: {
        ...(prev[studentId] || {}),
        [itemKey]: value,
      },
    }));
  };

  const hasChanges = useMemo(() => {
    return items.some((item) =>
      students.some((student) => {
        const sid = String(student._id);
        const current = String(edits[sid]?.[item.key] ?? '').trim();
        const initial = String(initialCellsRef.current[sid]?.[item.key] ?? '').trim();
        if (current !== initial) return true;
        if (!item.hasViva) return false;
        const currentViva = String(vivaEdits[sid]?.[item.key] ?? '').trim();
        const initialViva = String(initialVivaRef.current[sid]?.[item.key] ?? '').trim();
        return currentViva !== initialViva;
      })
    );
  }, [items, students, edits, vivaEdits]);

  const handleCancelEdit = async () => {
    if (hasChanges) {
      const ok = await confirmDialog({
        title: 'Discard unsaved changes?',
        message: 'Your edits on this complete marksheet will be lost.',
        confirmLabel: 'Discard changes',
        cancelLabel: 'Keep editing',
        tone: 'danger',
      });
      if (!ok) return;
    }
    setEdits(JSON.parse(JSON.stringify(initialCellsRef.current)));
    setVivaEdits(JSON.parse(JSON.stringify(initialVivaRef.current)));
    setIsEditing(false);
  };

  const rowSummary = useCallback((studentId) => {
    let obtained = 0;
    let max = 0;
    let graded = 0;
    const cells = edits[studentId] || {};
    const vivaCells = vivaEdits[studentId] || {};
    const storedRows = rowsByStudent[studentId] || {};
    const marksDoc = marksDocByStudent[studentId] || null;

    items.forEach((item) => {
      const raw = String(cells[item.key] ?? '').trim();
      const parsed = parseBypassInput(raw);
      // Bypassed activities are excluded from both totals and never counted.
      if (parsed.bypass) return;
      max += item.totalMarks;
      if (parsed.ungraded) return;
      if (parsed.absent) {
        graded += 1;
        return;
      }
      if (!parsed.valid || !parsed.hasValue) return;
      graded += 1;

      const row = storedRows[item.key] || null;
      const vivaRaw = String(vivaCells[item.key] ?? '').trim();
      const initialRaw = String(initialCellsRef.current[studentId]?.[item.key] ?? '').trim();
      const initialViva = String(initialVivaRef.current[studentId]?.[item.key] ?? '').trim();
      const unchanged = raw === initialRaw && vivaRaw === initialViva;

      if (item.hasViva || item.refGradingEnabled || row?.refGradingEnabled) {
        const preview = previewRowFinal({
          item,
          storedRow: row,
          marksDoc,
          rawActual: raw,
          vivaRaw,
          unchanged,
        });
        obtained += preview.final ?? 0;
      } else {
        obtained += parsed.value;
      }
    });

    const percentage = max > 0 ? (obtained / max) * 100 : 0;
    const solidObtained = allocatedMarks > 0 ? (percentage / 100) * allocatedMarks : 0;
    return { obtained, max, percentage, graded, solidObtained };
  }, [items, edits, vivaEdits, rowsByStudent, marksDocByStudent, allocatedMarks]);

  const updaterLine = useCallback((studentId) => {
    const storedRows = rowsByStudent[studentId] || {};
    const names = [];
    items.forEach((item) => {
      const row = storedRows[item.key];
      const name = row?.lastUpdatedByName || row?.createdByName;
      if (name && !names.includes(name)) names.push(name);
    });
    return withActorRole(names.join(', '), tas);
  }, [rowsByStudent, items, tas]);

  const handleSave = async () => {
    if (saving) return;

    const changedItems = items.filter((item) =>
      students.some((student) => {
        const sid = String(student._id);
        const current = String(edits[sid]?.[item.key] ?? '').trim();
        const initial = String(initialCellsRef.current[sid]?.[item.key] ?? '').trim();
        if (current !== initial) return true;
        if (!item.hasViva) return false;
        const currentViva = String(vivaEdits[sid]?.[item.key] ?? '').trim();
        const initialViva = String(initialVivaRef.current[sid]?.[item.key] ?? '').trim();
        return currentViva !== initialViva;
      })
    );

    if (changedItems.length === 0) {
      setIsEditing(false);
      showToast('No mark changes to save.');
      return;
    }

    setSaving(true);
    try {
      for (const item of changedItems) {
        const marksData = [];
        const clearedStudentIds = [];

        students.forEach((student) => {
          const sid = String(student._id);
          const current = String(edits[sid]?.[item.key] ?? '').trim();
          const initial = String(initialCellsRef.current[sid]?.[item.key] ?? '').trim();
          const vivaRaw = String(vivaEdits[sid]?.[item.key] ?? '').trim();
          const row = rowsByStudent[sid]?.[item.key] || null;

          if (current === '' || current === UNGRADED_MARK) {
            if (row && initial !== '' && initial !== UNGRADED_MARK) clearedStudentIds.push(sid);
            return;
          }

          const parsedCell = parseBypassInput(current);
          const isAbsentCell = parsedCell.absent;
          const isBypassCell = !isAbsentCell && parsedCell.bypass;
          let parsed = current;
          if (!isAbsentCell && !(isBypassCell && !parsedCell.hasValue)) {
            if (!parsedCell.valid || !parsedCell.hasValue) {
              throw new Error(`Invalid mark "${current}" for ${student.name || 'student'} in ${item.title}.`);
            }
            const num = parsedCell.value;
            if (!Number.isFinite(num) || num < 0) {
              throw new Error(`Invalid mark "${current}" for ${student.name || 'student'} in ${item.title}.`);
            }
            if (num > item.totalMarks) {
              throw new Error(`${student.name || 'Student'} cannot score ${num} out of ${item.totalMarks} in ${item.title}.`);
            }
            parsed = num;
          }

          const entry = {
            studentId: sid,
            obtainedMarks: parsed,
            isAbsent: isAbsentCell,
            isBypassed: isBypassCell,
            file: null,
          };
          if (item.hasViva) {
            const vivaValue = normalizeVivaScore(vivaRaw);
            const needsViva = !isAbsentCell
              && !isBypassCell
              && parsedCell.valid
              && parsedCell.hasValue;
            if (needsViva && vivaValue === null) {
              throw new Error(`Enter a viva score (0-${VIVA_MAX} or A) for ${student.name || 'student'} in ${item.title}.`);
            }
            entry.vivaMarks = isAbsentCell || isBypassCell ? null : vivaValue;
          }
          if (item.refGradingEnabled) {
            if (!isAbsentCell && !isBypassCell) entry.ownObtainedMarks = parsed;
            // Preserve the per-student bypassed-reference choice configured on
            // the marksheet; saving from this bulk sheet must not reset it.
            entry.bypassedRefMode = normalizeBypassedRefMode(row?.bypassedRefMode);
          }
          marksData.push(entry);
        });

        if (marksData.length === 0) {
          throw new Error(`Cannot clear every mark in "${item.title}" from this complete marksheet. Open its single marksheet to remove all rows.`);
        }

        const refPayload = item.refGradingEnabled
          ? {
              enabled: true,
              refs: (item.gradingRefs || []).map((r) => ({
                category: r.categoryKey || r.category || categoryKey,
                categoryLabel: r.categoryLabel || r.categoryKey || categoryKey,
                title: r.itemTitle || r.title || '',
                weightage: Number(r.weightage) || 0,
                isFuture: Boolean(r.isFuture),
              })),
            }
          : { enabled: false, refs: [] };

        await API.post(isLab ? '/labmarks/batch-submit' : '/classroommarks/batch-submit', {
          [isLab ? 'labroomId' : 'classroomId']: roomId,
          category: categoryKey,
          title: item.title,
          originalTitle: item.title,
          totalMarks: item.totalMarks,
          hasViva: item.hasViva,
          refGrading: refPayload,
          syncLinked: false,
          marksData,
          clearedStudentIds,
        });
      }

      await fetchSheetData();
      setIsEditing(false);
      showToast('Marks saved. Students with changed marks were emailed.');
    } catch (err) {
      showToast(err.response?.data?.message || err.message || 'Failed to save marks.');
    } finally {
      setSaving(false);
    }
  };

  const handleExportCsv = () => {
    try {
      const { roll: rollWidth, nameHalf, nameTotal } = computeXlsxWidths(
        students,
        (s) => s.rollNo || ''
      );

      const headerCells = [
        { value: 'Roll Number', style: 'header' },
        { value: 'Student Name', style: 'header', colSpan: 2 },
        ...items.flatMap((i) => (i.hasViva
          ? [
              { value: `${i.title} Actual (/${i.totalMarks})`, style: 'header' },
              { value: `${i.title} Viva (0-${VIVA_MAX})`, style: 'header' },
              { value: `${i.title} Final`, style: 'header' },
            ]
          : [{ value: `${i.title} (/${i.totalMarks})`, style: 'header' }])),
        { value: 'Total Obtained', style: 'header' },
        { value: 'Total Marks', style: 'header' },
        { value: 'Percentage', style: 'header' },
      ];
      if (allocatedMarks > 0) {
        headerCells.push({ value: `Solid Marks (/${allocatedMarks})`, style: 'header' });
      }
      const totalColumns = headerCells.reduce((sum, c) => sum + (c.colSpan || 1), 0);
      const rows = [headerCells];
      let hasBypassed = false;
      let hasAbsent = false;

      students.forEach((student) => {
        const sid = String(student._id);
        const cells = edits[sid] || {};
        const vivaCells = vivaEdits[sid] || {};
        const marksDoc = marksDocByStudent[sid] || null;
        const summary = rowSummary(sid);
        const rowCells = [
          { value: student.rollNo || '', style: 'text' },
          { value: student.name || '', style: 'name', colSpan: 2 },
          ...items.flatMap((item) => {
            const raw = String(cells[item.key] ?? '').trim();
            const parsed = parseBypassInput(raw);
            const storedRow = rowsByStudent[sid]?.[item.key] || null;
            const initialRaw = String(initialCellsRef.current[sid]?.[item.key] ?? '').trim();
            const vivaRaw = String(vivaCells[item.key] ?? '').trim();
            const initialViva = String(initialVivaRef.current[sid]?.[item.key] ?? '').trim();
            const unchanged = raw === initialRaw && vivaRaw === initialViva;

            if (item.hasViva) {
              const preview = previewRowFinal({
                item,
                storedRow,
                marksDoc,
                rawActual: raw,
                vivaRaw,
                unchanged,
              });
              if (preview.isAbsent) hasAbsent = true;
              if (preview.isBypass) hasBypassed = true;
              const actualCell = preview.isAbsent
                ? { value: 'A', style: 'absent' }
                : preview.isBypass
                  ? {
                      value: parsed.hasValue ? parsed.value : (storedNumericMark(storedRow, item) ?? ''),
                      style: 'bypass',
                    }
                  : preview.isUngraded
                    ? { value: '', style: 'center' }
                    : { value: parsed.hasValue ? parsed.value : '', style: 'center' };
              const vivaCell = { value: vivaRaw, style: preview.isBypass ? 'bypass' : 'center' };
              const finalCell = preview.isAbsent
                ? { value: 0, style: 'absent' }
                : preview.isBypass
                  ? { value: preview.final ?? '', style: 'bypass' }
                  : preview.isUngraded
                    ? { value: '', style: 'center' }
                    : { value: preview.final ?? '', style: 'center' };
              return [actualCell, vivaCell, finalCell];
            }

            if (parsed.absent) {
              hasAbsent = true;
              // Absent marks show as 0 with a light red cell fill.
              return { value: 0, style: 'absent' };
            }
            if (parsed.bypass) {
              hasBypassed = true;
              // Whole-cell yellow fill replaces the old emoji marker, with the
              // actual numeric mark retained (never the trailing "B").
              let actual = '';
              if (item.refGradingEnabled || storedRow?.refGradingEnabled) {
                const preview = previewRowFinal({
                  item,
                  storedRow,
                  marksDoc,
                  rawActual: raw,
                  vivaRaw: '',
                  unchanged: raw === initialRaw,
                });
                actual = preview.final ?? '';
              } else if (parsed.hasValue) {
                actual = parsed.value;
              } else if (storedRow) {
                actual = effectiveMarks(storedRow);
              }
              return { value: actual, style: 'bypass' };
            }
            if (parsed.ungraded || !parsed.valid || !parsed.hasValue) {
              return { value: '', style: 'center' };
            }
            // Mirror rowSummary exactly so the item cells reconcile with the
            // exported totals beside them.
            let value = parsed.value;
            if (item.refGradingEnabled || storedRow?.refGradingEnabled) {
              const preview = previewRowFinal({
                item,
                storedRow,
                marksDoc,
                rawActual: raw,
                vivaRaw: '',
                unchanged: raw === initialRaw,
              });
              value = preview.final ?? '';
            }
            return { value, style: 'center' };
          }),
          { value: summary.obtained, style: 'center' },
          { value: summary.max, style: 'center' },
          { value: `${summary.percentage.toFixed(2)}%`, style: 'center' },
        ];
        if (allocatedMarks > 0) {
          rowCells.push({ value: summary.solidObtained.toFixed(2), style: 'center' });
        }
        rows.push({
          cells: rowCells,
          height: estimateTextRowHeight(student.name || '', nameTotal),
        });
      });

      const legendParts = [];
      if (hasBypassed) {
        legendParts.push('Yellow cells are bypassed for that student (actual marks retained, excluded from totals).');
      }
      if (hasAbsent) {
        legendParts.push('Light red cells are absent (0 in totals).');
      }
      if (hasVivaItems) {
        legendParts.push('Viva activities show Actual, Viva and Final columns (Final = Actual × Viva ÷ 10, rounded up; references applied when configured).');
      }
      if (legendParts.length > 0) {
        rows.push(null);
        rows.push([{
          value: `Legend: ${legendParts.join(' ')}`,
          style: 'legend',
          colSpan: totalColumns,
        }]);
      }

      const columns = [
        { width: rollWidth },
        { width: nameHalf },
        { width: nameHalf },
        ...items.flatMap((item) => (item.hasViva
          ? [{ width: 16 }, { width: 12 }, { width: 14 }]
          : [{ width: 18 }])),
        { width: 14 },
        { width: 12 },
        { width: 12 },
        ...(allocatedMarks > 0 ? [{ width: 16 }] : []),
      ];

      const workbook = buildXlsxWorkbook({
        sheetName: displayCategory || 'Complete Marksheet',
        columns,
        rows,
      });
      downloadXlsx(`${room?.className || room?.labName || 'Room'}_${displayCategory}_Complete_Marks.xlsx`, workbook);
      showToast('Complete marksheet exported as Excel.');
    } catch {
      showToast('Failed to export spreadsheet.');
    }
  };

  if (loading) {
    return <CompleteSheetSkeleton tone={isLab ? 'lab' : 'classroom'} status="Loading complete marksheet…" />;
  }

  if (error) {
    return (
      <div className="lm-canvas min-h-dvh overflow-x-hidden flex flex-col items-center justify-center p-4">
        <div className="lm-ambient" />
        <div className="bg-red-950/60 border border-red-500/40 rounded-3xl p-5 sm:p-6 text-center max-w-sm w-full space-y-4 shadow-lift">
          <ExclamationTriangleIcon className="w-8 h-8 mx-auto text-red-300" />
          <p className="text-red-300 font-bold text-sm">Error Loading Sheet</p>
          <p className="text-xs text-slate-300 break-words">{error}</p>
          <button type="button" onClick={() => goBack()} className="lm-btn w-full">
            <ArrowLeftIcon className="w-4 h-4" />
            Back to Room
          </button>
        </div>
      </div>
    );
  }

  const roomName = room?.className || room?.labName || (isLab ? 'Labroom' : 'Classroom');

  return (
    <div className="lm-canvas relative min-h-dvh flex flex-col justify-between px-4 sm:px-6 lg:px-8 py-4 sm:py-6 overflow-x-clip text-slate-100 selection:bg-orange-300 selection:text-slate-950">
      <div className="lm-ambient" />

      {toastMessage && (
        <div className="fixed top-4 sm:top-5 left-1/2 -translate-x-1/2 z-[100] px-4 w-full max-w-md" aria-live="polite" role="status">
          <div className="lm-toast flex items-center gap-3 px-4 py-3 border-white/10">
            <CheckIcon className="w-5 h-5 shrink-0 text-orange-300" />
            <span className="text-xs font-extrabold uppercase tracking-wide text-slate-100 break-words min-w-0">{toastMessage}</span>
          </div>
        </div>
      )}

      <header className="sticky top-0 z-30 -mx-4 sm:-mx-6 lg:-mx-8 px-4 sm:px-6 lg:px-8 pt-3 sm:pt-4 pb-2.5">
        <div className="lm-topline" />
        <div className="lm-card w-full max-w-[1400px] mx-auto px-4 sm:px-5 py-4 bg-[#0b111a]/95 min-w-0">
          <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-3 min-w-0">
            <div className="flex flex-col items-stretch sm:flex-row sm:items-center gap-2.5 sm:gap-3 min-w-0">
              <button type="button" onClick={() => goBack()} className="lm-btn-ghost shrink-0 self-start" aria-label="Back" title="Back">
                <ArrowLeftIcon className="w-4 h-4" />
                Back
              </button>
              <div className="min-w-0">
                <h1 className="lm-title text-sm sm:text-lg font-black uppercase break-words leading-tight">
                  {displayCategory} Complete Marksheet
                </h1>
                <p className="lm-eyebrow font-mono text-orange-300 break-words mt-1">
                  {roomName} • {items.length} activit{items.length === 1 ? 'y' : 'ies'} • {students.length} student{students.length === 1 ? '' : 's'}
                </p>
              </div>
            </div>

            <div className="flex items-center gap-2 shrink-0">
              <button type="button" onClick={handleExportCsv} className="lm-btn-ghost shrink-0 text-cyan-300 hover:text-cyan-200">
                <ChartBarIcon className="w-4 h-4" />
                Export Excel
              </button>
            </div>
          </div>
          <hr className="lm-divider -mx-4 sm:-mx-5 mt-4" />
        </div>
      </header>

      <main className="relative z-10 w-full max-w-[1400px] mx-auto my-5 sm:my-6 flex-grow min-w-0">
        <section className="lm-card p-4 sm:p-6 space-y-5 min-w-0">
          <div className="flex flex-col lg:flex-row lg:flex-wrap lg:items-center justify-between gap-3 rounded-2xl border border-white/[0.06] bg-white/[0.02] p-3.5 min-w-0">
            <div className="flex-1 min-w-0 text-xs text-slate-400 leading-relaxed">
              {isEditing ? (
                <span className="flex items-start gap-2 text-emerald-200">
                  <LockOpenIcon className="h-4 w-4 shrink-0 text-emerald-300" />
                  Editing is enabled. Change any cell (including viva scores), then press <span className="font-semibold text-slate-100">Save All Changes</span>. Changed students get an email with who updated their marks.
                </span>
              ) : (
                <span className="flex items-start gap-2">
                  <LockClosedIcon className="h-4 w-4 shrink-0 text-slate-500" />
                  This complete marksheet is read-only by default. Enable editing to change actual marks and viva scores. Hover a mark or read the name line to see who last updated it.
                </span>
              )}
            </div>

            <div className="flex flex-col sm:flex-row flex-wrap items-stretch sm:items-center gap-2 w-full lg:w-auto lg:shrink-0 min-w-0">
              {!isEditing ? (
                <button type="button" onClick={handleEnableEdit} className="lm-btn w-full sm:w-auto bg-emerald-600 hover:bg-emerald-500">
                  <PencilSquareIcon className="w-4 h-4" />
                  Enable Editing
                </button>
              ) : (
                <>
                  <button type="button" onClick={handleCancelEdit} disabled={saving} className="lm-btn-ghost w-full sm:w-auto border-red-500/40 bg-red-950/60 text-red-200 hover:bg-red-900/70">
                    Lock
                  </button>
                  <button type="button" onClick={handleSave} disabled={saving} className="lm-btn w-full sm:w-auto bg-emerald-600 hover:bg-emerald-500">
                    <CheckIcon className="w-4 h-4" />
                    {saving ? 'Saving...' : 'Save All Changes'}
                  </button>
                </>
              )}
            </div>
          </div>

          <div className="lm-inset flex flex-wrap items-center gap-2 p-3 text-[10px] font-mono text-slate-400">
            <span className="lm-badge max-w-full whitespace-normal break-words border-red-500/40 text-red-300">A = Absent</span>
            <span className="lm-badge max-w-full whitespace-normal break-words border-amber-400/60 bg-amber-500/10 text-yellow-200">4.5 B = Bypassed (actual mark kept, excluded from totals)</span>
            <span className="lm-badge max-w-full whitespace-normal break-words text-slate-500">blank = Ungraded</span>
            <span className="lm-badge max-w-full whitespace-normal break-words text-slate-500">0 = Scored zero</span>
            {hasVivaItems && (
              <span className="lm-badge max-w-full whitespace-normal break-words border-emerald-500/40 text-emerald-300">Viva activities show Actual, Viva and Final (Actual × Viva ÷ 10, rounded up)</span>
            )}
            {allocatedMarks > 0 && (
              <span className="lm-badge max-w-full whitespace-normal break-words border-orange-500/40 text-orange-300">Solid marks are scaled to the category's allocated weight</span>
            )}
          </div>

          <div className="lm-scroll-x rounded-2xl border border-white/[0.06] shadow-chrome">
            <table className="lm-table keep-col">
              <thead>
                <tr>
                  <th className="w-10">#</th>
                  <th>Roll Number</th>
                  <th>Student Name</th>
                  {items.map((item) => (
                    <th
                      key={item.key}
                      colSpan={item.hasViva ? 3 : 1}
                      className={`text-center align-bottom ${item.hasViva ? 'min-w-[258px] border-x border-white/[0.08]' : 'min-w-[110px]'}`}
                    >
                      <span className="block break-words">{item.title}</span>
                      <span className="block text-[10px] font-mono text-slate-500">
                        / {item.totalMarks}{item.hasViva ? ' · viva' : ''}
                      </span>
                      {item.hasViva ? (
                        <span className="mt-1.5 grid grid-cols-3 gap-1 text-[9px] font-mono font-semibold tracking-normal">
                          <span className="rounded-md bg-white/[0.04] px-1 py-0.5 text-slate-300">Actual</span>
                          <span className="rounded-md bg-sky-500/10 px-1 py-0.5 text-sky-200">Viva</span>
                          <span className="rounded-md bg-emerald-500/10 px-1 py-0.5 text-emerald-300">Final</span>
                        </span>
                      ) : item.refGradingEnabled ? (
                        <span className="block text-[9px] font-mono text-emerald-300">refs</span>
                      ) : null}
                      {item.hasViva && item.refGradingEnabled && (
                        <span className="block text-[9px] font-mono text-emerald-300">refs</span>
                      )}
                    </th>
                  ))}
                  <th className="text-right">Total Obtained</th>
                  <th className="text-right">Total Marks</th>
                  <th className="text-right">Percentage</th>
                  {allocatedMarks > 0 && (
                    <th className="text-right">Solid Marks (/{allocatedMarks})</th>
                  )}
                </tr>
              </thead>
              <tbody>
                {students.length === 0 ? (
                  <tr>
                    <td colSpan={6 + items.reduce((sum, item) => sum + (item.hasViva ? 3 : 1), 0) + (allocatedMarks > 0 ? 1 : 0)} className="p-0">
                      <div className="m-3 rounded-2xl border border-dashed border-white/[0.09] bg-slate-950/50 flex flex-col items-center justify-center gap-2.5 px-4 py-12 text-center">
                        <UserGroupIcon className="w-7 h-7 text-slate-500" />
                        <span className="text-slate-500 text-xs sm:text-sm italic">No students enrolled in this room.</span>
                      </div>
                    </td>
                  </tr>
                ) : (
                  students.map((student, idx) => {
                    const sid = String(student._id);
                    const cells = edits[sid] || {};
                    const vivaCells = vivaEdits[sid] || {};
                    const summary = rowSummary(sid);
                    const updaters = updaterLine(sid);

                    return (
                      <tr key={sid}>
                        <td className="font-mono text-slate-500">{idx + 1}</td>
                        <td className="font-mono text-orange-200 font-bold whitespace-nowrap">{student.rollNo || 'N/A'}</td>
                        <td className="text-slate-100 font-medium min-w-[160px]">
                          <span className="block break-words">{student.name}</span>
                          {updaters && (
                            <span className="block text-[9px] sm:text-[10px] font-normal text-slate-500 break-words">
                              Updated by {updaters}
                            </span>
                          )}
                        </td>

                        {items.map((item) => {
                          const raw = String(cells[item.key] ?? '');
                          const parsedCell = parseBypassInput(raw);
                          const row = rowsByStudent[sid]?.[item.key] || null;
                          const initialRaw = String(initialCellsRef.current[sid]?.[item.key] ?? '');
                          const tooltip = row
                            ? `${row.lastUpdatedByName ? 'Updated' : 'Added'} by ${withActorRole(row.lastUpdatedByName || row.createdByName, tas) || 'staff'}`
                            : 'Not graded';

                          if (item.hasViva) {
                            const vivaRaw = String(vivaCells[item.key] ?? '');
                            const initialViva = String(initialVivaRef.current[sid]?.[item.key] ?? '');
                            const changed = raw.trim() !== initialRaw.trim() || vivaRaw.trim() !== initialViva.trim();
                            const isAbsentCell = parsedCell.absent;
                            const isBypassCell = !isAbsentCell && parsedCell.bypass;
                            const canEditViva = isEditing
                              && !isAbsentCell
                              && !isBypassCell
                              && !parsedCell.ungraded
                              && parsedCell.valid
                              && parsedCell.hasValue;
                            const vivaScore = normalizeVivaScore(vivaRaw);
                            const preview = previewRowFinal({
                              item,
                              storedRow: row,
                              marksDoc: marksDocByStudent[sid] || null,
                              rawActual: raw,
                              vivaRaw,
                              unchanged: raw.trim() === initialRaw.trim() && vivaRaw.trim() === initialViva.trim(),
                            });
                            const vivaMissing = isEditing && canEditViva && vivaScore === null;
                            const changedTone = 'border-amber-400/60 bg-amber-950/20 text-amber-100';
                            const bypassTone = 'lm-mark-bypass border-amber-300/80 bg-amber-900/40 text-yellow-50';
                            const absentTone = 'border-red-500/50 bg-red-950/40 text-red-200';
                            const actualTone = isBypassCell
                              ? bypassTone
                              : isAbsentCell
                                ? absentTone
                                : changed
                                  ? changedTone
                                  : '';
                            const vivaTone = isBypassCell
                              ? bypassTone
                              : isAbsentCell
                                ? 'border-red-500/30 bg-red-950/20 text-red-200/80'
                                : vivaMissing
                                  ? 'border-red-500/60 bg-red-950/40 text-red-200'
                                  : changed
                                    ? changedTone
                                    : '';
                            const finalTone = isBypassCell
                              ? bypassTone
                              : preview.isAbsent
                                ? absentTone
                                : changed
                                  ? changedTone
                                  : '';
                            const actualDisplay = raw.trim() === '' || raw.trim() === UNGRADED_MARK ? '—' : raw;
                            const vivaDisplay = vivaRaw.trim() === '' ? '—' : vivaRaw;
                            const finalDisplay = preview.final === null || preview.final === undefined
                              ? '—'
                              : String(preview.final);

                            return (
                              <Fragment key={item.key}>
                                <td className="text-center border-l border-white/[0.06]" title={tooltip}>
                                  {isEditing ? (
                                    <input
                                      type="text"
                                      value={raw}
                                      onChange={(e) => handleCellChange(sid, item.key, e.target.value)}
                                      aria-label={`${student.name} ${item.title} actual marks`}
                                      className={`lm-field w-20 min-w-[70px] text-center text-xs font-mono ${actualTone}`}
                                    />
                                  ) : (
                                    <span className={`inline-flex min-w-[48px] justify-center rounded-lg px-2 py-1 text-xs font-mono font-semibold ${actualTone || (raw.trim() === '' || raw.trim() === UNGRADED_MARK ? 'text-slate-500' : 'text-slate-100')}`}>
                                      {actualDisplay}
                                    </span>
                                  )}
                                </td>
                                <td className="text-center" title={vivaMissing ? 'Viva score is missing for this graded row' : tooltip}>
                                  {isEditing ? (
                                    <input
                                      type="text"
                                      inputMode="decimal"
                                      value={vivaRaw}
                                      onChange={(e) => handleVivaChange(sid, item.key, e.target.value)}
                                      disabled={!canEditViva}
                                      placeholder={canEditViva ? `0-${VIVA_MAX} or A` : '—'}
                                      aria-label={`${student.name} ${item.title} viva marks`}
                                      className={`lm-field w-16 min-w-[62px] text-center text-xs font-mono ${vivaTone} ${!canEditViva ? 'opacity-60' : ''}`}
                                    />
                                  ) : (
                                    <span className={`inline-flex min-w-[44px] justify-center rounded-lg px-2 py-1 text-xs font-mono font-semibold ${vivaTone || (vivaRaw.trim() === '' ? (preview.vivaMissing ? 'text-amber-300' : 'text-slate-500') : 'text-sky-200')}`}>
                                      {vivaDisplay}
                                    </span>
                                  )}
                                </td>
                                <td className="text-center border-r border-white/[0.06]" title="Final marks after viva / references">
                                  <span className={`inline-flex min-w-[48px] justify-center rounded-lg px-2 py-1 text-xs font-mono font-bold ${finalTone || (preview.final === null || preview.final === undefined ? 'text-slate-500' : 'text-emerald-300')}`}>
                                    {finalDisplay}
                                  </span>
                                </td>
                              </Fragment>
                            );
                          }

                          const changed = raw.trim() !== initialRaw.trim();
                          const isBypassCell = !parsedCell.absent && parsedCell.bypass;
                          const cellTone = isBypassCell
                            ? 'lm-mark-bypass border-amber-300/80 bg-amber-900/40 text-yellow-50'
                            : parsedCell.absent
                              ? 'border-red-500/50 bg-red-950/40 text-red-200'
                              : changed
                                ? 'border-amber-400/60 bg-amber-950/20 text-amber-100'
                                : '';

                          return (
                            <td key={item.key} className="text-center" title={tooltip}>
                              {isEditing ? (
                                <input
                                  type="text"
                                  value={raw}
                                  onChange={(e) => handleCellChange(sid, item.key, e.target.value)}
                                  aria-label={`${student.name} ${item.title}`}
                                  className={`lm-field w-24 min-w-[84px] text-center text-xs font-mono ${cellTone}`}
                                />
                              ) : (
                                <span className={`inline-flex min-w-[48px] justify-center rounded-lg px-2 py-1 text-xs font-mono font-semibold ${cellTone || (raw.trim() === '' ? 'text-slate-500' : 'text-slate-100')}`}>
                                  {raw.trim() === '' || raw.trim() === UNGRADED_MARK ? '—' : raw}
                                </span>
                              )}
                            </td>
                          );
                        })}

                        <td className="text-right font-mono font-bold text-emerald-300 whitespace-nowrap">
                          {summary.obtained.toFixed(2)}
                        </td>
                        <td className="text-right font-mono text-slate-300 whitespace-nowrap">
                          {summary.max.toFixed(2)}
                        </td>
                        <td className="text-right font-mono font-bold text-orange-200 whitespace-nowrap">
                          {summary.percentage.toFixed(2)}%
                        </td>
                        {allocatedMarks > 0 && (
                          <td className="text-right font-mono font-bold text-amber-200 whitespace-nowrap">
                            {summary.solidObtained.toFixed(2)} / {allocatedMarks}
                          </td>
                        )}
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>

          <div className="sticky bottom-0 z-20 pt-2 pb-[calc(0.25rem+env(safe-area-inset-bottom,0px))]">
            <div className="lm-card-flat bg-slate-950/85 px-3 sm:px-4 py-3 flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-2.5 backdrop-blur-xl">
              <div className="flex items-center gap-2 px-1 text-[11px] font-medium text-slate-400">
                {isEditing ? (
                  <>
                    <LockOpenIcon className="h-4 w-4 text-emerald-300" />
                    Editing enabled
                  </>
                ) : (
                  <>
                    <LockClosedIcon className="h-4 w-4 text-slate-500" />
                    Read-only
                  </>
                )}
              </div>
              <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5">
                {!isEditing ? (
                  <button type="button" onClick={handleEnableEdit} className="lm-btn w-full sm:w-auto bg-emerald-600 hover:bg-emerald-500">
                    <PencilSquareIcon className="w-4 h-4" />
                    Enable Editing
                  </button>
                ) : (
                  <>
                    <button type="button" onClick={handleCancelEdit} disabled={saving} className="lm-btn-ghost w-full sm:w-auto border-red-500/40 bg-red-950/60 text-red-200 hover:bg-red-900/70">
                      Lock
                    </button>
                    <button type="button" onClick={handleSave} disabled={saving} className="lm-btn w-full sm:w-auto bg-emerald-600 hover:bg-emerald-500">
                      <CheckIcon className="w-4 h-4" />
                      {saving ? 'Saving...' : 'Save All Changes'}
                    </button>
                  </>
                )}
              </div>
            </div>
          </div>
        </section>
      </main>

      <footer className="relative z-10 mt-8 mb-1 text-center text-xs text-slate-500 space-y-1">
        <p>© 2026 PUCIT Classroom Portal • All Rights Reserved</p>
      </footer>
    </div>
  );
};

export default CompleteMarksSheet;
