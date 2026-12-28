import { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import { useParams, useNavigate, useLocation } from 'react-router-dom';
import {
  ArrowLeftIcon,
  ArrowUpTrayIcon,
  BeakerIcon,
  ChartBarIcon,
  CheckIcon,
  ExclamationTriangleIcon,
  EyeIcon,
  LockClosedIcon,
  LockOpenIcon,
  PencilSquareIcon,
  UserGroupIcon,
  XMarkIcon,
} from '@heroicons/react/24/outline';
import API from '../api/axios';
import { useUI } from '../context/UIContext';
import { uploadToCloudinary } from '../utils/cloudinary';
import { normalizeVivaScore, VIVA_MAX, rowFinalMarks } from '../utils/viva';
import { computeRefPreview, normalizeBypassedRefMode, DEFAULT_BYPASSED_REF_MODE } from '../utils/refGrading';
import LoadingScreen from '../components/LoadingScreen';
import RefGradingPanel from '../components/RefGradingPanel';
import BypassedRefModeControl from '../components/BypassedRefModeControl';
import StatRangeBubbles from '../components/StatRangeBubbles';
import { withActorRole } from '../utils/actorRole';
import { useSmartBack } from '../utils/navigation';
import {
  parseBypassInput,
  formatBypassHydrated,
  UNGRADED_MARK,
  BYPASS_MARK,
} from '../utils/bypassInput';
import {
  buildXlsxWorkbook,
  computeXlsxWidths,
  estimateTextRowHeight,
  downloadXlsx,
} from '../utils/xlsxExport';

// Lab categories a reference may point at. Only categories that already hold
// activities are offered, so the reference builder never shows an empty target.
const LAB_REF_CATEGORIES = [
  { key: 'labTasks', label: 'Lab Tasks' },
  { key: 'labTests', label: 'Lab Tests' },
  { key: 'quizzes', label: 'Quizzes' },
  { key: 'assignments', label: 'Assignments' },
  { key: 'presentations', label: 'Presentations' },
  { key: 'labParticipation', label: 'Lab Participation' },
  { key: 'problemSolving', label: 'Problem Solving' },
  { key: 'homework', label: 'Homework' },
  { key: 'specialMarks', label: 'Special Marks' },
  { key: 'projects', label: 'Projects' },
  { key: 'vivas', label: 'Vivas' },
  { key: 'labActivities', label: 'Lab Activities' },
  { key: 'labWorksheets', label: 'Lab Worksheets' },
  { key: 'labBehavior', label: 'Lab Behaviour' },
  { key: 'troubleshooting', label: 'Troubleshooting' },
  { key: 'labMids', label: 'Lab Mids' },
  { key: 'labFinals', label: 'Lab Finals' },
  { key: 'finalProject', label: 'Final Project' },
];

/**
 * Decide whether a stored lab mark row represents real grading.
 *
 * `isGraded` was added to the schema after the fact, so rows written by older
 * builds have no such field. A naive `item.isGraded === true` check would make
 * every pre-existing grade look ungraded and blank out real scores, so legacy
 * rows fall back to evidence:
 *
 *   isGraded === true   -> graded (explicit)
 *   isGraded === false  -> ungraded (explicit)
 *   isGraded undefined  -> legacy row: graded if it holds any real evidence
 *
 * A legacy row sitting at 0 stays ungraded on purpose. The single-student save
 * path clamps -99 through Math.max(0, ...), so an old "ungraded" row and an old
 * "genuine zero" are indistinguishable. Counting an ungraded row as a real 0
 * would silently fail the student, whereas excluding it only omits a value -
 * so ungraded is the safer default for the ambiguous case.
 */
const isRowGraded = (item = {}) => {
  if (item.isGraded === true) return true;
  if (item.isGraded === false) return false;
  if (item.isAbsent === true || item.isBypassed === true) return true;
  return Number(item.obtainedMarks) > 0;
};

const LabMarksSheet = () => {
  const { labroomId, category, itemId } = useParams();
  const navigate = useNavigate();
  const location = useLocation();
  const goBack = useSmartBack(`/labrooms/${labroomId}`);
  
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [labroom, setLabroom] = useState(null);
  const [students, setStudents] = useState([]);
  // Raw stored mark documents, used to preview reference contributions per student.
  const [existingMarks, setExistingMarks] = useState([]);
  
  // Spreadsheet input state
  const [markInputs, setMarkInputs] = useState({});
  const [errorStudentIds, setErrorStudentIds] = useState(new Set());
  const inputRefs = useRef({});
  
  // Safely extract totalMarks from router state if available, otherwise default to 10 for labs
  const passedTotalMarks = location.state?.totalMarks;
  const [totalMarks, setTotalMarks] = useState(passedTotalMarks || 10);
  
  // Cleanly decode the item title from URL parameters
  const initialDecodedTitle = itemId && itemId !== 'new' ? decodeURIComponent(itemId) : '';
  const [itemTitle, setItemTitle] = useState(initialDecodedTitle);
  // The title used to look up stored rows/definitions is read from a ref rather
  // than the itemTitle state, so typing in the title box can no longer retrigger
  // a load (which used to blank the form mid-edit on every keystroke).
  const activeTitleRef = useRef(initialDecodedTitle);
  // True once the teacher edits the title, so a background reload never clobbers
  // what they are typing with the stored title.
  const titleEditedRef = useRef(false);
  // Students who had a stored row when the sheet loaded. Only these may be
  // "cleared" on save - a row is never deleted just because it failed to hydrate.
  const hydratedRowIdsRef = useRef(new Set());
  
  // Unassigned filter toggle (defaults to true if passed via location state from "Grade Remaining")
  const [showUnassignedOnly, setShowUnassignedOnly] = useState(
    !!location.state?.filterUngraded || !!location.state?.filterUnassigned
  );
  const [unassignedStudentIds, setUnassignedStudentIds] = useState(new Set());

  // Viva gate for THIS evaluation. Seeded from the creation modal's router state
  // so the column shows on first paint, then reconciled against the stored
  // labroom activity definition, which is the real source of truth.
  const [hasViva, setHasViva] = useState(!!location.state?.hasViva);
  const [vivaInputs, setVivaInputs] = useState({});

  // Referenced grading
  const [refGradingEnabled, setRefGradingEnabled] = useState(!!location.state?.refGradingEnabled);
  const [refRows, setRefRows] = useState(Array.isArray(location.state?.gradingRefs) && location.state.gradingRefs.length ? location.state.gradingRefs : [{ category: '', itemTitle: '', weightage: 0, isFuture: false, exists: null }]);
  const [ownWeightage, setOwnWeightage] = useState(Number.isFinite(Number(location.state?.ownWeightage)) ? Number(location.state.ownWeightage) : 100);
  const [refChecking, setRefChecking] = useState({});

  // Saving & Deleting states
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [toastMessage, setToastMessage] = useState('');

  // Read-only guard: the lab sheet opens locked, staff explicitly unlock it, and
  // it locks again as soon as it is saved. Front-end only, never persisted.
  const [isEditing, setIsEditing] = useState(false);
  const { confirm: confirmDialog } = useUI();

  const showToast = useCallback((msg) => {
    setToastMessage(msg);
    setTimeout(() => setToastMessage(''), 2500);
  }, []);

  // Strict backend-matching category key helper
  const getCategoryTargetKey = useCallback((catName = '') => {
    const clean = catName.trim().toLowerCase();
    if (clean.includes('task')) return 'labTasks';
    if (clean.includes('viva')) return 'vivas';
    if (clean.includes('test')) return 'labTests';
    if (clean.includes('final project') || clean.includes('finalproject')) return 'finalProject';
    if (clean.includes('project')) return 'projects';
    if (clean.includes('quiz')) return 'quizzes';
    if (clean.includes('assign')) return 'assignments';
    if (clean.includes('present')) return 'presentations';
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
    return 'labTasks';
  }, []);

  // When this activity is paired with a classroom activity, saves mirror across
  // so the student sees one result and receives one email.
  const [linkPair, setLinkPair] = useState(null);
  useEffect(() => {
    let alive = true;
    const title = itemId && itemId !== 'new' ? decodeURIComponent(itemId) : '';
    if (!labroomId || !title) { setLinkPair(null); return undefined; }
    API.get(`/linking/LABROOM/${labroomId}/pair/resolve`, {
      params: { category: getCategoryTargetKey(category), title },
    })
      .then((res) => { if (alive) setLinkPair(res.data.data?.pair || null); })
      .catch(() => { if (alive) setLinkPair(null); });
    return () => { alive = false; };
  }, [labroomId, category, itemId, getCategoryTargetKey]);

  const fetchSheetData = useCallback(async () => {
    try {
      setLoading(true);
      setError('');

      const targetCategoryKey = getCategoryTargetKey(category);

      // 1. Fetch bulk roster sheet from endpoint
      const res = await API.get(`/labmarks/bulk-sheet/${labroomId}`);
      const data = res.data.data;
      const activeLabroom = data.labroom || data.classroom;
      setLabroom(activeLabroom);
      setStudents(data.students || []);
      setExistingMarks(data.existingMarks || []);

      // 2. Resolve active title
      const activeTitle = (activeTitleRef.current || '').trim();
      
      // 3. Look up evaluation totalMarks if it already exists in labroom definitions
      if (activeLabroom) {
        const activitiesList = activeLabroom[targetCategoryKey] || activeLabroom[category] || [];
        const foundActivity = activitiesList.find(
          act => act.title?.toLowerCase() === activeTitle?.toLowerCase()
        );
        if (foundActivity && foundActivity.totalMarks) {
          setTotalMarks(foundActivity.totalMarks);
        }
        if (foundActivity && foundActivity.hasViva !== undefined) {
          setHasViva(!!foundActivity.hasViva);
        }
        if (foundActivity && foundActivity.refGradingEnabled !== undefined) {
          setRefGradingEnabled(!!foundActivity.refGradingEnabled);
          setOwnWeightage(Number.isFinite(Number(foundActivity.ownWeightage)) ? Number(foundActivity.ownWeightage) : 100);
          if (Array.isArray(foundActivity.gradingRefs) && foundActivity.gradingRefs.length) {
            setRefRows(foundActivity.gradingRefs.map(r => ({
              category: r.categoryKey || r.category || category,
              itemTitle: r.itemTitle || r.title || '',
              weightage: Number(r.weightage) || 0,
              isFuture: !!r.isFuture,
              exists: r.isFuture ? false : true,
            })));
          }
        }
      }

      if (activeTitle && activeTitle !== 'general') {
        const unassignedRes = await API.get(`/labmarks/unassigned/${labroomId}?category=${targetCategoryKey}&title=${encodeURIComponent(activeTitle)}`);
        const unassignedList = unassignedRes.data?.data?.unassignedStudents || unassignedRes.data?.unassignedStudents || [];
        setUnassignedStudentIds(new Set(unassignedList.map(s => s._id.toString())));
      } else {
        const unassigned = (data.students || []).filter(student => {
          const studentId = student._id.toString();
          const markDoc = (data.existingMarks || []).find(m => m.student.toString() === studentId);
          if (!markDoc) return true;
          const list = markDoc[targetCategoryKey] || markDoc[category] || [];
          return list.length === 0;
        });
        setUnassignedStudentIds(new Set(unassigned.map(s => s._id.toString())));
      }

      // 4. Populate spreadsheet inputs
      const initialMap = {};
      const vivaMap = {};
      const marksMap = new Map((data.existingMarks || []).map(m => [m.student.toString(), m]));
      hydratedRowIdsRef.current = new Set();

      (data.students || []).forEach(student => {
        const studentId = student._id.toString();
        const markDoc = marksMap.get(studentId);
        
        let obtained = UNGRADED_MARK;
        let isAbsent = false;
        let isBypassed = false;
        let bypassedRefMode = DEFAULT_BYPASSED_REF_MODE;
        let vivaMarks = '';
        let fileObj = { url: '', public_id: '', fileType: '', fileName: '' };
        let createdByName = '';
        let lastUpdatedByName = '';

        if (markDoc) {
          const list = markDoc[targetCategoryKey] || markDoc[category] || [];
          const item = list.find(e => 
            e._id?.toString() === itemId || 
            e.title?.toLowerCase() === activeTitle?.toLowerCase()
          );
          if (item) {
            hydratedRowIdsRef.current.add(studentId);
            // A referenced-graded row stores its FINAL figure in obtainedMarks;
            // the editable "own" marks live in ownObtainedMarks. Reading the
            // final figure back in would compound the references on each save.
            const rawStored = (item.refGradingEnabled && item.ownObtainedMarks !== null && item.ownObtainedMarks !== undefined)
              ? item.ownObtainedMarks
              : item.obtainedMarks;
            // Use the explicit graded flag, with an evidence-based fallback for
            // rows written before that flag existed. Guessing from the value
            // alone (treating 0 as "ungraded") erased legitimate zero scores.
            const hasScore = isRowGraded({ ...item, obtainedMarks: rawStored });
            const hasStored = rawStored !== undefined && rawStored !== null &&
              String(rawStored).trim() !== '' && String(rawStored).trim() !== UNGRADED_MARK;
            isBypassed = !!item.isBypassed;
            bypassedRefMode = normalizeBypassedRefMode(item.bypassedRefMode);
            // A bypassed lab row keeps its actual score: show "4.5 B" so staff
            // still see the mark while it is visibly flagged as excluded.
            obtained = isBypassed
              ? formatBypassHydrated(hasStored ? rawStored : null)
              : (item.isAbsent ? 'A' : (hasScore ? rawStored : UNGRADED_MARK));
            isAbsent = !!item.isAbsent;
            // Blank (not 0) for a never-viva-scored row, so an outstanding viva is
            // visibly outstanding rather than looking like a deliberate zero.
            if (item.vivaMarks !== null && item.vivaMarks !== undefined) {
              vivaMarks = String(item.vivaMarks);
            }
            if (item.file) fileObj = item.file;
            createdByName = item.createdByName || '';
            lastUpdatedByName = item.lastUpdatedByName || '';
            if (item.title && !titleEditedRef.current) setItemTitle(item.title);
            if (item.totalMarks && !passedTotalMarks) setTotalMarks(item.totalMarks);
          }
        }

        initialMap[studentId] = {
          obtainedMarks: obtained,
          isAbsent,
          isBypassed,
          bypassedRefMode,
          file: fileObj,
          createdByName,
          lastUpdatedByName
        };
        vivaMap[studentId] = vivaMarks;
      });

      setMarkInputs(initialMap);
      setVivaInputs(vivaMap);
    } catch (err) {
      console.error('Failed to load lab marksheet:', err);
      setError(err.response?.data?.message || 'Failed to load lab grading spreadsheet.');
    } finally {
      setLoading(false);
    }
  }, [labroomId, category, itemId, passedTotalMarks, getCategoryTargetKey]);

  useEffect(() => {
    if (labroomId && category) {
      activeTitleRef.current = itemId && itemId !== 'new' ? decodeURIComponent(itemId) : '';
      titleEditedRef.current = false;
      fetchSheetData();
    }
  }, [labroomId, category, itemId, fetchSheetData]);

  const handleInputChange = (studentId, value) => {
    const parsed = parseBypassInput(value);

    setErrorStudentIds(prev => {
      if (!prev.size || !prev.has(studentId)) return prev;
      const next = new Set(prev);
      next.delete(studentId);
      return next;
    });

    setMarkInputs(prev => ({
      ...prev,
      [studentId]: {
        ...prev[studentId],
        obtainedMarks: value,
        // A and B are mutually exclusive states.
        isAbsent: parsed.absent,
        isBypassed: parsed.bypass
      }
    }));
  };

  // Clicking the marks field clears the ungraded sentinel so a score can be typed.
  // -99 is the canonical "ungraded" value, but older sheets stored a bare 0 for
  // ungraded work - clearing only on -99 left a 0 sitting in the box that had to
  // be deleted by hand before typing anything. 'B' is cleared too so a bypassed
  // box can be overwritten with a real score.
  const handleMarkFocus = (studentId) => {
    setMarkInputs(prev => {
      const current = prev[studentId] || {};
      const val = String(current.obtainedMarks ?? '').trim();
      // '0' is deliberately NOT cleared: it is a legitimate score, and wiping
      // it on focus silently turned real zeros back into ungraded on save.
      // A standalone 'B' is cleared so a bare bypassed box can be overwritten;
      // "4.5 B" stays intact because it carries the actual mark.
      if (val === UNGRADED_MARK || val.toUpperCase() === BYPASS_MARK) {
        return {
          ...prev,
          [studentId]: { ...current, obtainedMarks: '', isAbsent: false, isBypassed: false }
        };
      }
      return prev;
    });
  };

  // Leaving the field empty restores -99 so ungraded stays visually distinct from a real 0.
  const handleMarkBlur = (studentId) => {
    setMarkInputs(prev => {
      const current = prev[studentId] || {};
      const val = String(current.obtainedMarks ?? '').trim();
      if (val === '' || val === UNGRADED_MARK) {
        return {
          ...prev,
          [studentId]: { ...current, obtainedMarks: UNGRADED_MARK, isAbsent: false, isBypassed: false }
        };
      }
      return prev;
    });
  };

  const handleVivaChange = (studentId, value) => {
    setErrorStudentIds(prev => {
      if (!prev.size || !prev.has(studentId)) return prev;
      const next = new Set(prev);
      next.delete(studentId);
      return next;
    });
    setVivaInputs(prev => ({ ...prev, [studentId]: value }));
  };

  const handleBypassedRefModeChange = (studentId, mode) => {
    setMarkInputs(prev => ({
      ...prev,
      [studentId]: {
        ...(prev[studentId] || {}),
        bypassedRefMode: normalizeBypassedRefMode(mode)
      }
    }));
  };

  // Unlock the sheet. Confirmed first so nobody edits lab marks by accident.
  const handleEnableEdit = async () => {
    const confirmed = await confirmDialog({
      title: 'Enable editing?',
      message:
        'This lab marksheet is read-only right now. Unlocking lets you change marks, the title, total marks, the viva multiplier and attachments.\n\nOnly continue if you intend to make changes.',
      confirmLabel: 'Unlock sheet',
      cancelLabel: 'Keep read-only',
    });
    if (confirmed) setIsEditing(true);
  };

  // Disabling the viva scales every saved lab total back to the raw marks. The
  // entered viva scores are kept and reappear if the switch is turned back on.
  const handleVivaToggle = async () => {
    if (!isEditing) return;
    if (hasViva) {
      const confirmed = await confirmDialog({
        title: 'Disable the viva multiplier?',
        message:
          'Once saved, every student\'s lab total will drop back to the raw marks with no × viva ÷ 10 scaling.\n\nAlready-entered viva scores are kept and reappear if you switch it back on.',
        confirmLabel: 'Disable viva',
        cancelLabel: 'Keep enabled',
        tone: 'danger',
      });
      if (!confirmed) return;
    }
    setHasViva(prev => !prev);
  };

  const checkRefRow = async (idx) => {
    const row = refRows[idx];
    if (!row?.itemTitle?.trim()) return;
    setRefChecking(prev => ({ ...prev, [idx]: true }));
    try {
      const res = await API.get(`/labmarks/check-activity/${labroomId}?category=${encodeURIComponent(row.category || getCategoryTargetKey(category))}&title=${encodeURIComponent(row.itemTitle.trim())}`);
      const exists = !!res.data?.data?.exists;
      setRefRows(prev => prev.map((r, i) => i === idx ? { ...r, exists, isFuture: exists ? false : !!r.isFuture } : r));
    } catch {
      setRefRows(prev => prev.map((r, i) => i === idx ? { ...r, exists: false } : r));
    } finally {
      setRefChecking(prev => ({ ...prev, [idx]: false }));
    }
  };
  const updateRefRow = (idx, patch) => setRefRows(prev => prev.map((r, i) => i === idx ? { ...r, ...patch, ...(patch.itemTitle !== undefined || patch.category !== undefined ? { exists: null } : {}) } : r));
  const addRefRow = () => setRefRows(prev => [...prev, { category: getCategoryTargetKey(category), itemTitle: '', weightage: 0, isFuture: false, exists: null }]);
  const removeRefRow = (idx) => setRefRows(prev => prev.length <= 1 ? prev : prev.filter((_, i) => i !== idx));
  useEffect(() => {
    if (!refGradingEnabled) { setOwnWeightage(100); return; }
    const sum = refRows.reduce((s, r) => s + (Number(r.weightage) || 0), 0);
    setOwnWeightage(Math.max(0, 100 - sum));
  }, [refRows, refGradingEnabled]);

  // Only categories this labroom actually uses are offered as references.
  const refCategoryOptions = useMemo(() => LAB_REF_CATEGORIES.filter((c) => {
    const v = labroom?.[c.key];
    return Array.isArray(v) && v.some((it) => it && it.title);
  }), [labroom]);

  // Per-student mark documents, for live reference previews.
  const refDocsByStudent = useMemo(() => {
    const map = {};
    (existingMarks || []).forEach((doc) => {
      const id = doc?.student?.toString?.() || doc?.student?._id?.toString?.() || '';
      if (id) map[id] = doc;
    });
    return map;
  }, [existingMarks]);

  const handleFileUpload = async (studentId, e) => {
    const file = e.target.files[0];
    if (!file) return;

    showToast('Uploading script attachment...');
    try {
      const uploadedData = await uploadToCloudinary(file);
      setMarkInputs(prev => ({
        ...prev,
        [studentId]: {
          ...prev[studentId],
          file: uploadedData
        }
      }));
      showToast('Lab script attached successfully!');
    } catch (err) {
      console.error(err);
      showToast('Failed to upload file.');
    }
  };

  const handleSubmitBatch = async (e) => {
    e.preventDefault();
    setSaving(true);

    try {
      const resolvedTitle = (itemTitle || (itemId !== 'new' ? itemId : '')).trim();
      if (!resolvedTitle || resolvedTitle === 'general') {
        showToast('Please provide a valid lab activity title.');
        setSaving(false);
        return;
      }

      const parsedTotalMarks = Number(totalMarks);
      if (isNaN(parsedTotalMarks) || parsedTotalMarks <= 0) {
        showToast('Please specify valid total marks greater than 0.');
        setSaving(false);
        return;
      }

      // Per-box validation: highlight any invalid marks before saving so they can be fixed.
      // "Graded" means a real score that is neither absent nor bypassed - only
      // those rows need a viva once the gate is on.
      const isGradedRow = (data) => {
        const parsed = parseBypassInput(data.obtainedMarks);
        if (parsed.ungraded || parsed.absent || parsed.bypass) return false;
        return parsed.valid && parsed.hasValue;
      };

      const invalidIds = new Set();
      Object.entries(markInputs).forEach(([studentId, data]) => {
        const parsed = parseBypassInput(data.obtainedMarks);
        if (parsed.ungraded || parsed.absent) return; // ungraded / absent is allowed
        if (parsed.bypass && !parsed.hasValue) return; // bare B preserves the stored mark
        if (!parsed.valid || !parsed.hasValue) {
          invalidIds.add(studentId);
          return;
        }
        const num = parsed.value;
        if (!Number.isFinite(num) || num < 0 || num > parsedTotalMarks) {
          invalidIds.add(studentId);
        }
      });

      // A graded row with the gate on but no viva entered falls back to the raw
      // marks server-side, so the teacher would never learn their viva was
      // ignored. Reject here instead, where it can still be fixed.
      if (hasViva) {
        Object.entries(markInputs).forEach(([studentId, data]) => {
          if (!isGradedRow(data)) return;
          if (normalizeVivaScore(vivaInputs[studentId]) === null) {
            invalidIds.add(studentId);
          }
        });
      }
      if (invalidIds.size > 0) {
        setErrorStudentIds(invalidIds);
        showToast(`Invalid marks in ${invalidIds.size} highlighted box(es) — fix them and save again.`);
        const firstRef = inputRefs.current[[...invalidIds][0]];
        if (firstRef) firstRef.focus();
        setSaving(false);
        return;
      }

      const marksData = Object.entries(markInputs)
        .filter(([_key, data]) => {
          const v = String(data.obtainedMarks ?? '').trim();
          return v !== '' && v !== UNGRADED_MARK;
        })
        .map(([studentId, data]) => {
          const rawVal = String(data.obtainedMarks).trim();
          const parsed = parseBypassInput(rawVal);
          const isAbs = data.isAbsent || parsed.absent;
          const isByp = !isAbs && (parsed.bypass || data.isBypassed);
          const viva = normalizeVivaScore(vivaInputs[studentId]);
          // "4.5 B" submits its numeric value plus isBypassed; a bare "B" sends
          // the literal sentinel so the server keeps the score already stored.
          const numeric = parsed.hasValue ? parsed.value : null;
          return {
            studentId,
            obtainedMarks: isAbs ? 'A' : (numeric !== null ? numeric : BYPASS_MARK),
            isAbsent: isAbs,
            isBypassed: isByp,
            bypassedRefMode: normalizeBypassedRefMode(data.bypassedRefMode),
            // Viva scores travel even while the multiplier is OFF, so the server
            // keeps them stored: switching the gate off hides the column but must
            // never erase the scores - flipping it back on restores them.
            // null for absent/bypassed rows: their viva is never consulted.
            vivaMarks: isAbs || isByp ? null : viva,
            file: data.file?.url ? data.file : null
          };
        });

      if (marksData.length === 0) {
        showToast('No marks entered to submit.');
        setSaving(false);
        return;
      }

      const targetCategoryKey = getCategoryTargetKey(category);
      const originalTitle = itemId && itemId !== 'new' ? decodeURIComponent(itemId) : '';
      const submittedIds = new Set(marksData.map(m => m.studentId));
      // Only rows that actually existed at load can be cleared - a row is never
      // deleted merely because it failed to hydrate into the form.
      const clearedStudentIds = [...hydratedRowIdsRef.current].filter(id => !submittedIds.has(id));

      const refPayload = {
        enabled: !!refGradingEnabled,
        refs: (refRows || []).map(r => ({
          category: r.category || targetCategoryKey,
          categoryLabel: r.categoryLabel || r.category || targetCategoryKey,
          title: String(r.itemTitle || '').trim(),
          weightage: Number(r.weightage) || 0,
          isFuture: !!r.isFuture,
        })),
      };
      if (refPayload.enabled) {
        if (refPayload.refs.some(r => !r.title)) {
          showToast('Enter a reference activity name for each reference.');
          setSaving(false);
          return;
        }
        const sum = refPayload.refs.reduce((s, r) => s + (Number(r.weightage) || 0), 0);
        if (sum > 100) {
          showToast('Reference weightage cannot exceed 100%.');
          setSaving(false);
          return;
        }
        const unresolved = refRows.find(r => String(r.itemTitle || '').trim() && r.exists !== true && !r.isFuture);
        if (unresolved) {
          showToast(`"${unresolved.itemTitle}" is not confirmed — check it, or mark it as a future reference.`);
          setSaving(false);
          return;
        }
      }

      await API.post('/labmarks/batch-submit', {
        labroomId,
        category: targetCategoryKey,
        title: resolvedTitle,
        originalTitle,
        totalMarks: parsedTotalMarks,
        hasViva,
        refGrading: refPayload,
        syncLinked: Boolean(linkPair),
        marksData,
        clearedStudentIds
      });

      activeTitleRef.current = resolvedTitle;
      // Saving always drops the sheet back to its default read-only state.
      setIsEditing(false);
      showToast('Lab marks submitted successfully!');
      if (resolvedTitle && resolvedTitle !== originalTitle) {
        // Renaming edits the URL too, otherwise a reload would look for the old
        // title and show every row as ungraded.
        const basePath = location.pathname.substring(0, location.pathname.lastIndexOf('/'));
        navigate(`${basePath}/${encodeURIComponent(resolvedTitle)}`, {
          replace: true,
          state: { totalMarks: parsedTotalMarks, category, hasViva, refGradingEnabled, gradingRefs: refRows, ownWeightage }
        });
      } else {
        fetchSheetData();
      }
    } catch (err) {
      showToast(err.response?.data?.message || 'Failed to submit lab marks.');
    } finally {
      setSaving(false);
    }
  };

  const handleCancelEvaluation = async () => {
    if (!isEditing) return;
    const targetTitle = itemTitle || itemId;
    const confirmed = await confirmDialog({
      title: 'Delete this lab evaluation?',
      message: `"${targetTitle}" will be removed for every student in this lab. This cannot be undone.`,
      confirmLabel: 'Delete evaluation',
      cancelLabel: 'Keep it',
      tone: 'danger',
    });
    if (!confirmed) return;

    setDeleting(true);
    try {
      const targetCategoryKey = getCategoryTargetKey(category);
      await API.delete('/labmarks/delete-evaluation', {
        data: {
          labroomId,
          category: targetCategoryKey,
          itemTitle: targetTitle
        }
      });

      showToast('Lab evaluation cancelled and removed successfully!');
      setTimeout(() => {
        navigate(`/labrooms/${labroomId}`, { replace: true });
      }, 1000);
    } catch (err) {
      showToast(err.response?.data?.message || 'Failed to cancel lab evaluation.');
      setDeleting(false);
    }
  };

  const handleExportToExcel = () => {
    try {
      const showViva = hasViva;
      const showFinal = hasViva || refGradingEnabled;
      const { roll: rollWidth, nameHalf, nameTotal } = computeXlsxWidths(
        students,
        (s) => s.rollNo || ''
      );

      const headerCells = [
        { value: 'Roll Number', style: 'header' },
        { value: 'Student Name', style: 'header', colSpan: 2 },
      ];
      if (showViva) headerCells.push({ value: 'Viva (0-10 / A)', style: 'header' });
      if (showFinal) {
        headerCells.push({
          value: `Final Marks (after ${refGradingEnabled ? 'refs' : 'viva'})`,
          style: 'header',
        });
      }
      headerCells.push(
        { value: 'Marks Obtained', style: 'header' },
        { value: 'Total Marks', style: 'header' },
        { value: 'Status', style: 'header' }
      );
      const totalColumns = headerCells.reduce((sum, c) => sum + (c.colSpan || 1), 0);
      const rows = [headerCells];
      let hasBypassedRows = false;
      let hasAbsentRows = false;

      students.forEach(student => {
        const studentId = student._id.toString();
        const inputData = markInputs[studentId] || { obtainedMarks: UNGRADED_MARK, isAbsent: false };
        const roll = student.rollNo || 'N/A';
        const rawMark = String(inputData.obtainedMarks ?? '').trim();
        const parsedMark = parseBypassInput(rawMark);
        const isUngraded = parsedMark.ungraded;
        const isAbsentRow = !!inputData.isAbsent || parsedMark.absent;
        const isBypassed = !isUngraded && !isAbsentRow && (parsedMark.bypass || !!inputData.isBypassed);
        const numericMark = parsedMark.hasValue ? parsedMark.value : null;
        const displayMark = numericMark !== null ? numericMark : rawMark;
        if (isBypassed) hasBypassedRows = true;
        if (isAbsentRow) hasAbsentRows = true;
        const status = isAbsentRow
          ? 'Absent'
          : (isBypassed ? 'Bypassed (excluded from totals)' : (isUngraded ? 'Ungraded' : 'Graded'));

        // Carry the viva and the adjusted figure so the exported sheet explains
        // the grade rather than just restating it.
        const vivaValue = normalizeVivaScore(vivaInputs[studentId]);
        const rowBypassedRefMode = normalizeBypassedRefMode(inputData.bypassedRefMode);
        const refPreview = refGradingEnabled
          ? computeRefPreview({
              ownMarks: numericMark !== null ? numericMark : rawMark,
              ownTotal: totalMarks,
              isAbsent: isAbsentRow,
              isBypassed,
              refs: refRows,
              refDoc: refDocsByStudent[studentId] || null,
              vivaEnabled: hasViva,
              vivaMarks: vivaValue,
              ownWeightage,
              bypassedRefMode: rowBypassedRefMode,
            })
          : null;
        const finalValue = refGradingEnabled
          ? (isAbsentRow || isBypassed || isUngraded ? null : refPreview.finalObtained)
          : rowFinalMarks({
              obtainedMarks: numericMark !== null ? numericMark : rawMark,
              isAbsent: isAbsentRow,
              isBypassed,
              isUngraded,
              vivaEnabled: hasViva,
              vivaMarks: vivaValue
            });

        const cells = [
          { value: roll, style: 'text' },
          { value: student.name || '', style: 'name', colSpan: 2 },
        ];
        if (showViva) cells.push({ value: vivaValue === null ? '' : vivaValue, style: 'center' });
        if (showFinal) cells.push({ value: finalValue === null ? '' : finalValue, style: 'center' });
        if (isAbsentRow) {
          // Absent marks are shown as 0 in a light red cell so the spreadsheet
          // totals stay numeric and the absence is still obvious at a glance.
          cells.push({ value: 0, style: 'absent' });
        } else if (isBypassed) {
          // Whole-cell yellow fill replaces the old emoji marker; the actual mark
          // is retained, matching the on-screen marksheet.
          cells.push({ value: displayMark, style: 'bypass' });
        } else {
          cells.push({ value: isUngraded ? 'Ungraded' : rawMark, style: 'center' });
        }
        cells.push(
          { value: totalMarks, style: 'center' },
          { value: status, style: 'text' }
        );
        rows.push({
          cells,
          height: estimateTextRowHeight(student.name || '', nameTotal),
        });
      });

      if (hasBypassedRows || hasAbsentRows) {
        const legendParts = [];
        if (hasBypassedRows) {
          legendParts.push('Yellow cells are bypassed for that student (actual marks retained, excluded from totals).');
        }
        if (hasAbsentRows) {
          legendParts.push('Light red cells are absent (shown as 0).');
        }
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
        ...(showViva ? [{ width: 14 }] : []),
        ...(showFinal ? [{ width: 18 }] : []),
        { width: 16 },
        { width: 12 },
        { width: 30 },
      ];

      const workbook = buildXlsxWorkbook({
        sheetName: itemTitle || itemId || 'Lab Marksheet',
        columns,
        rows,
      });
      downloadXlsx(`${labroom?.labName || 'Lab'}_${itemTitle || itemId}_Marks.xlsx`, workbook);
      showToast('Excel sheet downloaded successfully!');
    } catch {
      showToast('Failed to export spreadsheet.');
    }
  };

  const displayedStudents = useMemo(() => {
    return students.filter(s => {
      if (!showUnassignedOnly) return true;
      return unassignedStudentIds.has(s._id.toString());
    });
  }, [students, showUnassignedOnly, unassignedStudentIds]);

  const sheetSummary = useMemo(() => {
    const entries = students.map((student) => {
      const id = student._id.toString();
      const input = markInputs[id] || {};
      const raw = String(input.obtainedMarks ?? '').trim();
      const parsed = parseBypassInput(raw);
      const isUngraded = parsed.ungraded;
      const isAbsent = !!input.isAbsent || parsed.absent;
      const isBypassed = !isAbsent && !isUngraded && (parsed.bypass || !!input.isBypassed);
      const numeric = parsed.hasValue ? parsed.value : null;
      const marks = refGradingEnabled
        ? (isAbsent || isBypassed || isUngraded || numeric === null
            ? null
            : computeRefPreview({
                ownMarks: numeric,
                ownTotal: totalMarks,
                isAbsent,
                isBypassed,
                refs: refRows,
                refDoc: refDocsByStudent[id] || null,
                vivaEnabled: hasViva,
                vivaMarks: normalizeVivaScore(vivaInputs[id]),
                ownWeightage,
                bypassedRefMode: normalizeBypassedRefMode(input.bypassedRefMode),
              }).finalObtained)
        : rowFinalMarks({
            obtainedMarks: numeric !== null ? numeric : raw,
            isAbsent,
            isBypassed,
            isUngraded,
            vivaEnabled: hasViva,
            vivaMarks: normalizeVivaScore(vivaInputs[id]),
          });
      if (marks === null || !Number.isFinite(marks)) return null;
      return { name: student.name || '', rollNo: student.rollNo || '', marks: Number(marks) };
    }).filter(Boolean);

    if (!entries.length) return null;
    const total = entries.reduce((sum, entry) => sum + entry.marks, 0);
    const outOf = Number(totalMarks) || 0;
    const pct = (marks) => (outOf > 0 ? (marks / outOf) * 100 : 0);
    const min = entries.reduce((lowest, entry) => (entry.marks < lowest.marks ? entry : lowest));
    const max = entries.reduce((highest, entry) => (entry.marks > highest.marks ? entry : highest));
    const average = total / entries.length;

    return {
      count: entries.length,
      total: outOf,
      min: { marks: min.marks, pct: pct(min.marks) },
      max: { marks: max.marks, pct: pct(max.marks) },
      average: { marks: average, pct: pct(average) },
      minStudent: { name: min.name, rollNo: min.rollNo },
      maxStudent: { name: max.name, rollNo: max.rollNo },
    };
  }, [students, markInputs, vivaInputs, hasViva, totalMarks, refGradingEnabled, refRows, refDocsByStudent, ownWeightage]);

  const sheetCreatedBy = useMemo(() => {
    const names = [...new Set(Object.values(markInputs).map((entry) => entry?.createdByName).filter(Boolean))];
    return withActorRole(names.join(', '), labroom?.tas);
  }, [markInputs, labroom?.tas]);

  if (loading) {
    return <LoadingScreen tone="lab" status="Loading lab grading spreadsheet…" compact />;
  }

  if (error) {
    return (
      <div className="lm-canvas min-h-dvh overflow-x-hidden flex flex-col items-center justify-center p-4">
        <div className="lm-ambient" />
        <div className="lm-topline" />
        <div
          role="alert"
          className="bg-red-950/60 border border-red-500/40 rounded-3xl p-5 sm:p-6 text-center max-w-sm w-full min-w-0 space-y-4 shadow-lift"
        >
          <ExclamationTriangleIcon className="w-8 h-8 mx-auto text-red-300" />
          <p className="text-red-300 font-bold text-sm">Error Loading Lab Sheet</p>
          <p className="text-xs text-slate-300 break-words min-w-0">{error}</p>
          <button type="button" onClick={() => goBack()} className="lm-btn w-full" aria-label="Back to Lab Room" title="Back to Lab Room">
            <ArrowLeftIcon className="w-4 h-4" />
            Back to Lab Room
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="lm-canvas relative min-h-dvh flex flex-col justify-between px-4 sm:px-6 lg:px-8 py-4 sm:py-6 overflow-x-clip text-slate-100 selection:bg-orange-300 selection:text-slate-950">

      <div className="lm-ambient" />

      {toastMessage && (
        <div className="fixed top-4 sm:top-5 left-1/2 -translate-x-1/2 z-[100] px-4 w-full max-w-sm" aria-live="polite" role="status">
          <div className="lm-toast flex items-center gap-3 px-4 py-3 border-white/10">
            <CheckIcon className="w-5 h-5 shrink-0 text-orange-300" />
            <span className="text-xs font-extrabold uppercase tracking-wide text-slate-100 break-words min-w-0">{toastMessage}</span>
          </div>
        </div>
      )}

      {/* Header */}
      <header className="sm:sticky sm:top-0 z-30 -mx-4 sm:-mx-6 lg:-mx-8 px-4 sm:px-6 lg:px-8 pt-3 sm:pt-4 pb-2.5">
        <div className="lm-topline" />
        <div className="lm-card w-full max-w-6xl mx-auto px-4 sm:px-5 py-4 bg-[#0b111a]/95 min-w-0">
          <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-3 min-w-0">
            <div className="flex flex-col items-stretch sm:flex-row sm:items-center gap-2.5 sm:gap-3 min-w-0">
              <button type="button" onClick={() => goBack()} className="lm-btn-ghost shrink-0 self-start" aria-label="Back" title="Back">
                <ArrowLeftIcon className="w-4 h-4" />
                Back
              </button>
              <div className="min-w-0">
                <h1 className="lm-title text-sm sm:text-lg font-black uppercase break-words leading-tight">{labroom?.labName || labroom?.name}</h1>
                <p className="lm-eyebrow font-mono text-blue-300 break-words mt-1 flex items-center gap-1.5">
                  <BeakerIcon className="w-3.5 h-3.5 shrink-0" />
                  <span className="min-w-0">Lab Component • {category} • {itemTitle || itemId}</span>
                </p>
              </div>
            </div>

            <div className="w-full sm:w-auto shrink-0">
              <div className="flex flex-wrap items-center gap-2 pt-2 sm:pt-0 border-t sm:border-0 border-white/[0.06]">
                <button
                  type="button"
                  onClick={handleExportToExcel}
                  className="lm-btn-ghost shrink-0 text-cyan-300 hover:text-cyan-200"
                >
                  <ChartBarIcon className="w-4 h-4" />
                  Export Excel
                </button>
                <button
                  type="button"
                  onClick={() => setShowUnassignedOnly(!showUnassignedOnly)}
                  className={`lm-chip shrink-0 ${showUnassignedOnly ? 'lm-chip-active' : ''}`}
                >
                  {showUnassignedOnly ? 'Showing Unassigned Only' : `Filter Unassigned (${unassignedStudentIds.size})`}
                </button>
              </div>
            </div>
          </div>
          <hr className="lm-divider -mx-4 sm:-mx-5 mt-4" />
        </div>
      </header>

      {/* Spreadsheet Main Area */}
      <main className="relative z-10 w-full max-w-6xl mx-auto my-5 sm:my-6 flex-grow min-w-0">
        <section className="lm-card p-4 sm:p-6 space-y-5 min-w-0">

            <div className="flex flex-col gap-3 rounded-2xl border border-white/[0.06] bg-white/[0.02] p-3 sm:p-3.5">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="min-w-0">
                  <p className="lm-eyebrow text-blue-300">Created By</p>
                  <p className="truncate text-xs font-semibold text-slate-200" title={sheetCreatedBy || ''}>
                    {sheetCreatedBy || '—'}
                  </p>
                </div>
                {sheetSummary && (
                  <div className="w-full min-w-0 sm:w-72">
                    <StatRangeBubbles stats={sheetSummary} mode="marks" total={totalMarks} showStudents accent="blue" />
                  </div>
                )}
              </div>
            </div>

            {/* Lab activity meta + top actions */}
            <div className="flex flex-col gap-4 min-w-0">
              <div className="flex flex-col sm:flex-row sm:flex-wrap items-stretch sm:items-end gap-4 min-w-0">
                <div className="w-full sm:flex-1 sm:min-w-[12rem] min-w-0">
                  <label className="block lm-eyebrow text-blue-300 mb-1.5">Lab Activity Title</label>
                <input
                  type="text"
                  value={itemTitle}
                  onChange={(e) => { titleEditedRef.current = true; setItemTitle(e.target.value); }}
                  placeholder="e.g. Lab Task 1"
                  disabled={!isEditing}
                  className="lm-field w-full min-w-0 text-xs sm:text-sm"
                />
              </div>
              <div className="w-full sm:w-36 min-w-0">
                <label className="block lm-eyebrow text-blue-300 mb-1.5">Total Marks</label>
                <input
                  type="number"
                  min="1"
                  required
                  value={totalMarks}
                  onChange={(e) => setTotalMarks(e.target.value)}
                  disabled={!isEditing}
                  className="lm-field lm-num w-full min-w-0 text-center text-xs sm:text-sm"
                />
              </div>
              {/* Also toggleable here so an evaluation created before this feature
                  can be viva gated without being deleted and recreated. */}
              <div className="w-full sm:w-44 min-w-0">
                <label className="block lm-eyebrow text-blue-300 mb-1.5">Viva Multiplier</label>
                <button
                  type="button"
                  role="switch"
                  aria-checked={hasViva}
                  onClick={handleVivaToggle}
                  disabled={!isEditing}
                  className={`w-full flex items-center justify-between gap-2 lm-field cursor-pointer ${hasViva ? 'lm-chip-active' : ''}`}
                >
                  <span className="text-[10px] sm:text-xs font-bold uppercase">{hasViva ? 'On' : 'Off'}</span>
                  <span className="text-[10px] text-slate-400 hidden sm:inline">
                    {hasViva ? '× viva ÷ 10' : 'marks as entered'}
                  </span>
                </button>
              </div>
              <div className="w-full sm:w-48 min-w-0">
                <label className="block lm-eyebrow text-blue-300 mb-1.5">Referenced Grading</label>
                <button
                  type="button"
                  role="switch"
                  aria-checked={refGradingEnabled}
                  onClick={() => { if (!isEditing) return; setRefGradingEnabled(v => !v); }}
                  disabled={!isEditing}
                  className={`w-full flex items-center justify-between gap-2 lm-field cursor-pointer ${refGradingEnabled ? 'lm-chip-active' : ''}`}
                >
                  <span className="text-[10px] sm:text-xs font-bold uppercase">{refGradingEnabled ? 'On' : 'Off'}</span>
                  <span className="text-[10px] text-slate-400 hidden sm:inline">{refGradingEnabled ? `${ownWeightage}% own + refs` : 'normal grading'}</span>
                </button>
              </div>
              </div>
              <div className="flex flex-col sm:flex-row flex-wrap items-stretch sm:items-center gap-2 min-w-0">
                {!isEditing ? (
                  <button
                    type="button"
                    onClick={handleEnableEdit}
                    className="lm-btn w-full sm:w-auto shrink-0 bg-emerald-600 hover:bg-emerald-500"
                  >
                    <PencilSquareIcon className="w-4 h-4" />
                    Enable Editing
                  </button>
                ) : (
                  <>
                    <button
                      type="button"
                      onClick={handleCancelEvaluation}
                      disabled={deleting}
                      className="lm-btn-ghost w-full sm:w-auto shrink-0 border-red-500/40 bg-red-950/60 text-red-200 hover:bg-red-900/70 hover:border-red-400/60 hover:text-red-100"
                    >
                      <XMarkIcon className="w-4 h-4" />
                      {deleting ? 'Cancelling...' : 'Cancel Task'}
                    </button>
                    <button
                      type="button"
                      onClick={handleSubmitBatch}
                      disabled={saving}
                      className="lm-btn w-full sm:w-auto shrink-0 bg-emerald-600 hover:bg-emerald-500"
                    >
                      <CheckIcon className="w-4 h-4" />
                      {saving ? 'Saving...' : 'Save All Marks'}
                    </button>
                  </>
                )}
              </div>
            </div>

            {refGradingEnabled && (
              <RefGradingPanel
                rows={refRows}
                onUpdateRow={updateRefRow}
                onAddRow={addRefRow}
                onRemoveRow={removeRefRow}
                onCheckRow={checkRefRow}
                checking={refChecking}
                categoryOptions={refCategoryOptions}
                ownWeightage={ownWeightage}
                readOnly={!isEditing}
                accent="blue"
              />
            )}

            <div className={`flex items-start gap-2.5 rounded-xl border px-3.5 py-3 text-xs ${isEditing ? 'border-emerald-400/25 bg-emerald-950/25 text-emerald-200' : 'border-white/[0.07] bg-white/[0.02] text-slate-400'}`}>
              {isEditing ? (
                <LockOpenIcon className="h-4 w-4 shrink-0 text-emerald-300" />
              ) : (
                <LockClosedIcon className="h-4 w-4 shrink-0 text-slate-500" />
              )}
              <p className="min-w-0 leading-relaxed">
                {isEditing ? (
                  <>Editing is enabled. Changes are only saved when you press <span className="font-semibold text-slate-100">Save All Marks</span>, and saving locks the sheet again.</>
                ) : (
                  <>This lab marksheet is read-only by default. Enable editing to change marks, the title, total marks, the viva multiplier or attachments.</>
                )}
              </p>
            </div>

            <hr className="lm-divider -mx-4 sm:-mx-6" />

            {/* Legend + validation hints */}
            <div className="lm-inset flex flex-wrap items-center gap-2 p-3 sm:p-3.5 text-[10px] font-mono text-slate-400">
              <span className="lm-badge max-w-full whitespace-normal break-words border-dashed border-amber-500/40 text-amber-300">-99 = Ungraded</span>
              <span className="lm-badge max-w-full whitespace-normal break-words border-red-500/40 text-red-300">A = Absent</span>
              <span className="lm-badge max-w-full whitespace-normal break-words border-amber-400/60 bg-amber-500/10 text-yellow-200">4.5 B = Bypassed (actual mark kept, excluded from totals)</span>
              <span className="lm-badge max-w-full whitespace-normal break-words text-slate-500">0 = Scored zero</span>
              {hasViva && (
                <span className="lm-badge max-w-full whitespace-normal break-words border-emerald-500/40 text-emerald-300">Final = marks × viva ÷ 10, rounded up</span>
              )}
              {refGradingEnabled && (
                <span className="lm-badge max-w-full whitespace-normal break-words border-blue-500/40 text-blue-300">Final = rounded-up total of own marks + references</span>
              )}
              {linkPair && (
                <span className="lm-badge max-w-full whitespace-normal break-words border-emerald-500/40 text-emerald-300">Mirrored to linked room as “{linkPair.peerTitle}”</span>
              )}
              <span className="lm-badge max-w-full whitespace-normal break-words border-red-500/60 text-red-300">Red glow = Fix this box</span>
            </div>

            {/* Student Roster Table */}
            <div className="lm-scroll-x rounded-2xl border border-white/[0.06] shadow-chrome">
                <table className="lm-table keep-col">
                <thead>
                  <tr>
                    <th className="w-10">#</th>
                    <th>Roll Number</th>
                    <th>Student Name</th>
                    <th>Marks (or 'A') / Out of {totalMarks}</th>
                    {hasViva && (
                      <th>Viva (0-10 / A)</th>
                    )}
                    {(hasViva || refGradingEnabled) && (
                      <th>{refGradingEnabled ? 'Final (after refs)' : 'Final (after viva)'}</th>
                    )}
                    <th>Lab Script Attachment</th>
                  </tr>
                </thead>
                <tbody>
                  {displayedStudents.length === 0 ? (
                    <tr>
                      <td colSpan={5 + (hasViva ? 1 : 0) + ((hasViva || refGradingEnabled) ? 1 : 0)} className="p-0">
                        <div className="m-2.5 sm:m-3 rounded-2xl border border-dashed border-white/[0.09] bg-slate-950/50 flex flex-col items-center justify-center gap-2.5 px-4 py-12 text-center">
                          <UserGroupIcon className="w-7 h-7 text-slate-500" />
                          <span className="text-slate-500 text-xs sm:text-sm italic">No students found matching filter.</span>
                        </div>
                      </td>
                    </tr>
                  ) : (
                    displayedStudents.map((student, idx) => {
                      const studentId = student._id.toString();
                      const inputData = markInputs[studentId] || { obtainedMarks: UNGRADED_MARK, isAbsent: false, isBypassed: false, file: {} };

                      const rawMarkValue = String(inputData.obtainedMarks ?? '').trim();
                      const parsedMark = parseBypassInput(rawMarkValue);
                      const isUngradedDisplay = parsedMark.ungraded;
                      const isBypassDisplay = !inputData.isAbsent && !isUngradedDisplay &&
                        (parsedMark.bypass || !!inputData.isBypassed);
                      const numericMarkValue = parsedMark.hasValue ? parsedMark.value : null;

                      // Bypassed boxes glow yellow/amber so they read as "excluded
                      // from the grade, actual mark retained", and stay distinct from
                      // absent (red) and ungraded (amber outline).
                      const markCellClass = isBypassDisplay
                        ? 'lm-mark-bypass border-amber-300/80 text-yellow-50 bg-amber-900/40 font-semibold'
                        : inputData.isAbsent
                          ? 'border-red-500/70 text-red-300 bg-red-950/40'
                          : isUngradedDisplay
                            ? 'border-amber-500/50 text-amber-300 bg-amber-950/20 italic'
                            : errorStudentIds.has(studentId)
                              ? 'border-red-500 text-red-300 bg-red-950/40 ring-2 ring-red-500/50 animate-pulse'
                              : 'border-white/10 text-slate-100';

                      // Live preview of what the row is actually worth. The lab
                      // total is computed from these adjusted percentages, so showing
                      // them here means the teacher sees the consequence of a viva
                      // before saving, not after.
                      const vivaValue = normalizeVivaScore(vivaInputs[studentId]);
                      const rowHasError = errorStudentIds.has(studentId);
                      const refRowInactive = isUngradedDisplay || inputData.isAbsent || isBypassDisplay;
                      const rowBypassedRefMode = normalizeBypassedRefMode(inputData.bypassedRefMode);
                      const refPreview = refGradingEnabled
                        ? computeRefPreview({
                            ownMarks: numericMarkValue !== null ? numericMarkValue : rawMarkValue,
                            ownTotal: totalMarks,
                            isAbsent: inputData.isAbsent,
                            isBypassed: isBypassDisplay,
                            refs: refRows,
                            refDoc: refDocsByStudent[studentId] || null,
                            vivaEnabled: hasViva,
                            vivaMarks: vivaValue,
                            ownWeightage,
                            bypassedRefMode: rowBypassedRefMode,
                          })
                        : null;
                      const hasBypassedRef = !!refPreview?.breakdown?.some((b) => b.bypassed);
                      const finalValue = refGradingEnabled
                        ? (refRowInactive ? null : refPreview.finalObtained)
                        : rowFinalMarks({
                            obtainedMarks: numericMarkValue !== null ? numericMarkValue : rawMarkValue,
                            isAbsent: inputData.isAbsent,
                            isBypassed: isBypassDisplay,
                            isUngraded: isUngradedDisplay,
                            vivaEnabled: hasViva,
                            vivaMarks: vivaValue
                          });
                      const vivaMissingButRequired =
                        hasViva && !isBypassDisplay && !inputData.isAbsent && !isUngradedDisplay && vivaValue === null;

                      return (
                        <tr key={studentId}>
                          <td className="font-mono text-slate-500">{idx + 1}</td>
                          <td className="font-mono text-blue-300 font-bold whitespace-nowrap">{student.rollNo || 'N/A'}</td>
                          <td className="text-slate-100 font-medium whitespace-nowrap">
                            {student.name}
                            {inputData.lastUpdatedByName && (
                              <span className="block text-[9px] sm:text-[10px] font-normal text-slate-500">
                                Updated by {withActorRole(inputData.lastUpdatedByName, labroom?.tas)}
                              </span>
                            )}
                          </td>
                          <td>
                            <input
                              type="text"
                              inputMode="text"
                              value={inputData.obtainedMarks}
                              onFocus={() => handleMarkFocus(studentId)}
                              onBlur={() => handleMarkBlur(studentId)}
                              onChange={(e) => handleInputChange(studentId, e.target.value)}
                              placeholder={UNGRADED_MARK}
                              disabled={!isEditing}
                              ref={(el) => { inputRefs.current[studentId] = el; }}
                              className={`lm-field lm-num w-full min-w-[4.5rem] text-center px-2 py-2 text-xs sm:text-sm ${markCellClass}`}
                            />
                          </td>
                          {hasViva && (
                            <td>
                              <input
                                type="text"
                                inputMode="decimal"
                                value={inputData.isAbsent ? '0' : (vivaInputs[studentId] ?? '')}
                                onChange={(e) => handleVivaChange(studentId, e.target.value)}
                                placeholder={isBypassDisplay || inputData.isAbsent || isUngradedDisplay ? '—' : `0-${VIVA_MAX} or A`}
                                disabled={!isEditing || isBypassDisplay || inputData.isAbsent || isUngradedDisplay}
                                className={`lm-field lm-num w-full min-w-[3.5rem] text-center px-2 py-2 text-xs sm:text-sm ${
                                  vivaMissingButRequired || (rowHasError && vivaValue === null)
                                    ? 'border-red-500 text-red-300 bg-red-950/40 ring-2 ring-red-500/50 animate-pulse'
                                    : 'border-white/10 text-slate-100'
                                }`}
                              />
                            </td>
                          )}
                          {(hasViva || refGradingEnabled) && (
                            <td className="text-center font-mono align-top">
                              {finalValue === null ? (
                                <span className="text-slate-600">—</span>
                              ) : (
                                <span className="text-emerald-300 font-bold whitespace-nowrap">{finalValue}</span>
                              )}
                              {refGradingEnabled && refPreview && !refRowInactive && (
                                <span className="block text-[9px] sm:text-[10px] text-slate-400 font-normal leading-snug whitespace-normal max-w-[16rem] mx-auto">
                                  own {refPreview.ownWeightage}%
                                  {refPreview.breakdown.filter((b) => b.itemTitle).map((b, bi) => (
                                    <span key={bi} className="block">
                                      {b.itemTitle}: {b.missing ? 'not uploaded' : b.bypassed
                                        ? `B → ${rowBypassedRefMode === 'full' ? '100%' : `${b.sourceObtained}/${b.sourceTotal}`}`
                                        : b.absent ? 'absent' : `${b.sourceObtained}/${b.sourceTotal}`} ({b.weightage}%)
                                    </span>
                                  ))}
                                </span>
                              )}
                              {refGradingEnabled && hasBypassedRef && (
                                <BypassedRefModeControl
                                  value={rowBypassedRefMode}
                                  onChange={(mode) => handleBypassedRefModeChange(studentId, mode)}
                                  disabled={!isEditing}
                                  accent="blue"
                                />
                              )}
                            </td>
                          )}
                          <td>
                            <div className="flex items-center gap-2">
                              {inputData.file?.url ? (
                                <a href={inputData.file.url} target="_blank" rel="noreferrer" className="lm-btn-ghost shrink-0 text-emerald-300 hover:text-emerald-200 whitespace-nowrap"><EyeIcon className="w-4 h-4" />View File</a>
                              ) : isEditing ? (
                                <label className="lm-btn-ghost cursor-pointer shrink-0 whitespace-nowrap">
                                  <ArrowUpTrayIcon className="w-4 h-4" />
                                  Upload
                                  <input type="file" onChange={(e) => handleFileUpload(studentId, e)} className="hidden" />
                                </label>
                              ) : (
                                <span className="lm-badge shrink-0 border-white/10 text-slate-500">
                                  <LockClosedIcon className="w-3.5 h-3.5" />
                                  Locked
                                </span>
                              )}
                            </div>
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>

            {/* Sticky action bar */}
            <div className="sticky bottom-0 z-20 -mx-4 sm:-mx-6 px-4 sm:px-6 pt-3 pb-[calc(0.75rem+env(safe-area-inset-bottom,0px))]">
              <div className="lm-card-flat bg-[#0a1018]/95 px-3 sm:px-4 py-3 flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-2.5">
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
                    <button
                      type="button"
                      onClick={handleEnableEdit}
                      className="lm-btn w-full sm:w-auto shrink-0 bg-emerald-600 hover:bg-emerald-500"
                    >
                      <PencilSquareIcon className="w-4 h-4" />
                      Enable Editing
                    </button>
                  ) : (
                    <>
                      <button
                        type="button"
                        onClick={handleCancelEvaluation}
                        disabled={deleting}
                        className="lm-btn-ghost w-full sm:w-auto shrink-0 border-red-500/40 bg-red-950/60 text-red-200 hover:bg-red-900/70 hover:border-red-400/60 hover:text-red-100"
                      >
                        <XMarkIcon className="w-4 h-4" />
                        {deleting ? 'Cancelling...' : 'Cancel Task'}
                      </button>
                      <button
                        type="button"
                        onClick={handleSubmitBatch}
                        disabled={saving}
                        className="lm-btn w-full sm:w-auto shrink-0 bg-emerald-600 hover:bg-emerald-500"
                      >
                        <CheckIcon className="w-4 h-4" />
                        {saving ? 'Saving...' : 'Save All Marks'}
                      </button>
                    </>
                  )}
                </div>
              </div>
            </div>

        </section>
      </main>

      <footer className="relative z-10 mt-8 mb-1 text-center text-xs text-slate-500 space-y-1">
        <p>© 2026 PUCIT Lab Portal • All Rights Reserved</p>
      </footer>

    </div>
  );
};

export default LabMarksSheet;