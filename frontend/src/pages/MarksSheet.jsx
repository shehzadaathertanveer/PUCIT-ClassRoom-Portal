import { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import { useParams, useNavigate, useLocation } from 'react-router-dom';
import {
  ArrowLeftIcon,
  ArrowUpTrayIcon,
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
import { computeRefPreview, normalizeBypassedRefMode, DEFAULT_BYPASSED_REF_MODE, refItemsFromDoc } from '../utils/refGrading';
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

// Categories a classroom reference can point at. Only ones that already hold
// activities are offered, so the reference builder never presents a dead end.
const CLASSROOM_REF_CATEGORIES = [
  { key: 'quizzes', label: 'Quizzes' },
  { key: 'assignments', label: 'Assignments' },
  { key: 'presentations', label: 'Presentations' },
  { key: 'projects', label: 'Projects' },
  { key: 'homework', label: 'Homework' },
  { key: 'classActivities', label: 'Class Activities' },
  { key: 'classParticipation', label: 'Class Participation' },
  { key: 'vivas', label: 'Vivas' },
  { key: 'specialMarks', label: 'Special Marks' },
  { key: 'mids', label: 'Mids' },
  { key: 'finals', label: 'Finals' },
  { key: 'finalProject', label: 'Final Project' },
];

const CATEGORY_MAP = {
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

const getNormalizedCategory = (rawType = '') => {
  const clean = rawType.trim().toLowerCase();
  if (CATEGORY_MAP[clean]) return CATEGORY_MAP[clean];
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
  return clean.endsWith('s') ? clean : clean + 's';
};

const MarksSheet = () => {
  const { classroomId, category: rawCategory, itemId } = useParams();
  const category = getNormalizedCategory(rawCategory);

  const navigate = useNavigate();
  const location = useLocation();
  const goBack = useSmartBack(`/classroom/${classroomId}`);
  
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [classroom, setClassroom] = useState(null);
  const [students, setStudents] = useState([]);
  const [existingMarks, setExistingMarks] = useState([]);
  
  // Spreadsheet input state
  const [markInputs, setMarkInputs] = useState({});
  const [errorStudentIds, setErrorStudentIds] = useState(new Set());
  const inputRefs = useRef({});
  
  // Safely extract totalMarks from router state if available, otherwise default to 10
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
  
  // Unassigned filter toggle initialized directly from router state flag
  const initialFilterState = location.state?.filterUngraded || location.state?.filterUnassigned || false;
  const [showUnassignedOnly, setShowUnassignedOnly] = useState(initialFilterState);
  const [unassignedStudentIds, setUnassignedStudentIds] = useState(new Set());

  // Viva gate for THIS activity. Seeded from the creation modal's router state so
  // the column appears on first paint, then reconciled with the stored activity
  // once the sheet loads - the stored definition is the real source of truth.
  const [hasViva, setHasViva] = useState(!!location.state?.hasViva);
  const [vivaInputs, setVivaInputs] = useState({});

  // Referenced grading
  const [refGradingEnabled, setRefGradingEnabled] = useState(!!location.state?.refGradingEnabled);
  const [refRows, setRefRows] = useState(Array.isArray(location.state?.gradingRefs) && location.state.gradingRefs.length ? location.state.gradingRefs : [{ category: category || '', itemTitle: '', weightage: 0, isFuture: false, exists: null }]);
  const [ownWeightage, setOwnWeightage] = useState(Number.isFinite(Number(location.state?.ownWeightage)) ? Number(location.state.ownWeightage) : 100);
  const [refChecking, setRefChecking] = useState({});

  // When this activity is paired with the same activity in the linked room, every
  // save mirrors the marks across, so the student gets one result and one email.
  const [linkPair, setLinkPair] = useState(null);
  useEffect(() => {
    let alive = true;
    const title = itemId && itemId !== 'new' ? decodeURIComponent(itemId) : '';
    if (!classroomId || !title) { setLinkPair(null); return undefined; }
    API.get(`/linking/CLASSROOM/${classroomId}/pair/resolve`, { params: { category, title } })
      .then((res) => { if (alive) setLinkPair(res.data.data?.pair || null); })
      .catch(() => { if (alive) setLinkPair(null); });
    return () => { alive = false; };
  }, [classroomId, category, itemId]);


  // Saving & Deleting states
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [toastMessage, setToastMessage] = useState('');

  // Read-only guard. Every marksheet opens locked so a stray click can never
  // silently change marks or settings; staff explicitly unlock it, and it locks
  // again the moment the sheet is saved. Purely a front-end state, never stored.
  const [isEditing, setIsEditing] = useState(false);
  const { confirm: confirmDialog } = useUI();

  const showToast = useCallback((msg) => {
    setToastMessage(msg);
    setTimeout(() => setToastMessage(''), 2500);
  }, []);

  const computeUnassignedLocally = useCallback((studs, marksList, activeTitle) => {
    const unassigned = studs.filter(student => {
      const studentId = student._id.toString();
      const markDoc = marksList.find(m => (m.student?.toString() || m.student?._id?.toString()) === studentId);
      if (!markDoc) return true;
      
      const list = refItemsFromDoc(markDoc, category);
      const foundMatch = list.find(e => e.title?.toLowerCase() === activeTitle?.toLowerCase());
      return !foundMatch || (foundMatch.obtainedMarks === undefined && !foundMatch.isAbsent);
    });
    setUnassignedStudentIds(new Set(unassigned.map(s => s._id.toString())));
  }, [category]);

  const fetchSheetData = useCallback(async () => {
    try {
      setLoading(true);
      setError('');

      const res = await API.get(`/classroommarks/bulk-sheet/${classroomId}`);
      const data = res.data.data;
      const currentClass = data.classroom || data.labroom;
      
      setClassroom(currentClass);
      setStudents(data.students || []);
      setExistingMarks(data.existingMarks || []);

      const activeTitle = (activeTitleRef.current || '').trim();
      
      // Look up evaluation totalMarks if it already exists in classroom definition schemas
      if (currentClass) {
        let foundActivity = null;
        if (currentClass[category] && Array.isArray(currentClass[category])) {
          foundActivity = currentClass[category].find(
            act => act.title?.toLowerCase() === activeTitle?.toLowerCase()
          );
        } else if (currentClass[category] && typeof currentClass[category] === 'object' && currentClass[category] !== null) {
          // Exam slots (mids / finals / final project) are single objects, not
          // lists. There is only one per category, so it is the activity.
          foundActivity = currentClass[category];
        } else if (currentClass.customActivities && Array.isArray(currentClass.customActivities)) {
          const customCat = currentClass.customActivities.find(
            c => c.categoryName?.trim().toLowerCase() === category?.trim().toLowerCase()
          );
          if (customCat && customCat.items) {
            foundActivity = customCat.items.find(
              act => act.title?.toLowerCase() === activeTitle?.toLowerCase()
            );
          }
        }

        if (foundActivity?.totalMarks) {
          setTotalMarks(foundActivity.totalMarks);
        }
        if (foundActivity && foundActivity.hasViva !== undefined) {
          setHasViva(!!foundActivity.hasViva);
        }
        if (foundActivity && foundActivity.refGradingEnabled !== undefined) {
          setRefGradingEnabled(!!foundActivity.refGradingEnabled);
          setOwnWeightage(Number.isFinite(Number(foundActivity.ownWeightage)) ? Number(foundActivity.ownWeightage) : 100);
          if (Array.isArray(foundActivity.gradingRefs) && foundActivity.gradingRefs.length) {
            setRefRows(foundActivity.gradingRefs.map(r => ({ category: r.categoryKey || r.category || category, itemTitle: r.itemTitle || r.title || '', weightage: Number(r.weightage)||0, isFuture: !!r.isFuture, exists: r.isFuture ? false : true })));
          }
        }
      }

      if (activeTitle && activeTitle !== 'general') {
        try {
          const unassignedRes = await API.get(`/classroommarks/unassigned/${classroomId}?category=${category}&title=${encodeURIComponent(activeTitle)}`);
          const unassignedList = unassignedRes.data?.data?.unassignedStudents || unassignedRes.data?.unassignedStudents || [];
          setUnassignedStudentIds(new Set(unassignedList.map(s => s._id.toString())));
        } catch (err) {
          console.warn('Could not fetch specific unassigned endpoint, falling back to local computation:', err);
          computeUnassignedLocally(data.students || [], data.existingMarks || [], activeTitle);
        }
      } else {
        computeUnassignedLocally(data.students || [], data.existingMarks || [], activeTitle);
      }

      // Populate spreadsheet inputs
      const initialMap = {};
      const vivaMap = {};
      const marksMap = new Map((data.existingMarks || []).map(m => [m.student?.toString() || m.student?._id?.toString(), m]));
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
          // Handles list categories, single-object exam slots (mids / finals /
          // finalProject) and custom activity categories alike.
          const list = refItemsFromDoc(markDoc, category);
          const item = list.find(e => 
            e._id?.toString() === itemId || 
            e.title?.toLowerCase() === activeTitle?.toLowerCase()
          );
          if (item) {
            hydratedRowIdsRef.current.add(studentId);
            // For a referenced-graded activity `obtainedMarks` holds the FINAL
            // computed figure; the teacher must keep editing the activity's own
            // marks, which live in ownObtainedMarks. Reading the final figure
            // back into the input would compound the references on every save.
            const rawStored = (item.refGradingEnabled && item.ownObtainedMarks !== null && item.ownObtainedMarks !== undefined)
              ? item.ownObtainedMarks
              : item.obtainedMarks;
            const hasStored = rawStored !== undefined && rawStored !== null && String(rawStored).trim() !== '';
            isBypassed = !!item.isBypassed;
            bypassedRefMode = normalizeBypassedRefMode(item.bypassedRefMode);
            // A bypassed row keeps its actual score: show it as "4.5 B" so staff
            // still see the mark while it is visibly flagged as excluded. A
            // standalone "B" only occurs when no score was ever stored.
            obtained = isBypassed
              ? formatBypassHydrated(hasStored ? rawStored : null)
              : (item.isAbsent ? 'A' : (hasStored ? rawStored : UNGRADED_MARK));
            isAbsent = !!item.isAbsent;
            // Blank (rather than 0) when null/undefined, so a viva-gated row that
            // has never been viva-scored is visibly outstanding instead of
            // looking like the teacher deliberately scored zero.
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
      console.error('Failed to load marksheet:', err);
      setError(err.response?.data?.message || 'Failed to load grading spreadsheet.');
    } finally {
      setLoading(false);
    }
  }, [classroomId, category, itemId, passedTotalMarks, computeUnassignedLocally]);

  useEffect(() => {
    if (classroomId && category) {
      activeTitleRef.current = itemId && itemId !== 'new' ? decodeURIComponent(itemId) : '';
      titleEditedRef.current = false;
      fetchSheetData();
    }
  }, [classroomId, category, itemId, fetchSheetData]);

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

  // Clicking the marks field clears the -99 ungraded placeholder so a score can be typed.
  // A standalone 'B' is cleared too, so a bare bypassed box lets you type a score;
  // "4.5 B" is kept intact because it carries the actual mark.
  const handleMarkFocus = (studentId) => {
    setMarkInputs(prev => {
      const current = prev[studentId] || {};
      const val = String(current.obtainedMarks ?? '').trim();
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

  // Unlock the sheet. Confirmed first so nobody edits marks by accident.
  const handleEnableEdit = async () => {
    const confirmed = await confirmDialog({
      title: 'Enable editing?',
      message:
        'This marksheet is read-only right now. Unlocking lets you change marks, the title, total marks, the viva multiplier and attachments.\n\nOnly continue if you intend to make changes.',
      confirmLabel: 'Unlock sheet',
      cancelLabel: 'Keep read-only',
    });
    if (confirmed) setIsEditing(true);
  };

  // Disabling the viva from this sheet is irreversible in effect once saved:
  // final marks drop back to the raw score. The entered viva scores are never
  // cleared, only hidden, so flipping the switch back on restores them.
  const checkRefRow = async (idx) => {
    const row = refRows[idx];
    if (!row?.itemTitle?.trim()) return;
    setRefChecking(prev => ({ ...prev, [idx]: true }));
    try {
      const res = await API.get(`/classroommarks/check-activity/${classroomId}?category=${encodeURIComponent(row.category || category)}&title=${encodeURIComponent(row.itemTitle.trim())}`);
      const exists = !!res.data?.data?.exists;
      setRefRows(prev => prev.map((r,i)=> i===idx ? { ...r, exists, isFuture: exists ? false : !!r.isFuture } : r));
    } catch {
      setRefRows(prev => prev.map((r,i)=> i===idx ? { ...r, exists: false } : r));
    } finally {
      setRefChecking(prev => ({ ...prev, [idx]: false }));
    }
  };
  const updateRefRow = (idx, patch) => setRefRows(prev => prev.map((r,i)=> i===idx ? { ...r, ...patch, ...(patch.itemTitle !== undefined || patch.category !== undefined ? { exists: null } : {}) } : r));
  const addRefRow = () => setRefRows(prev => [...prev, { category: category || '', itemTitle: '', weightage: 0, isFuture: false, exists: null }]);
  const removeRefRow = (idx) => setRefRows(prev => prev.length <= 1 ? prev : prev.filter((_,i)=>i!==idx));
  useEffect(() => {
    if (!refGradingEnabled) { setOwnWeightage(100); return; }
    const sum = refRows.reduce((s,r)=>s + (Number(r.weightage)||0), 0);
    setOwnWeightage(Math.max(0, 100 - sum));
  }, [refRows, refGradingEnabled]);

  // Reference options: only categories this classroom actually uses, so the
  // dropdown can never point at an empty category.
  const refCategoryOptions = useMemo(() => CLASSROOM_REF_CATEGORIES.filter((c) => {
    const v = classroom?.[c.key];
    if (c.key === 'mids' || c.key === 'finals' || c.key === 'finalProject') {
      return !!(v && (v.title || v.totalMarks));
    }
    return Array.isArray(v) && v.some((it) => it && it.title);
  }), [classroom]);

  // Per-student mark documents, used to preview what each reference currently
  // earns for that student without another round-trip.
  const refDocsByStudent = useMemo(() => {
    const map = {};
    (existingMarks || []).forEach((doc) => {
      const id = doc?.student?.toString?.() || doc?.student?._id?.toString?.() || '';
      if (id) map[id] = doc;
    });
    return map;
  }, [existingMarks]);

  const handleVivaToggle = async () => {
    if (!isEditing) return;
    if (hasViva) {
      const confirmed = await confirmDialog({
        title: 'Disable the viva multiplier?',
        message:
          'Once saved, every student\'s final marks will drop back to the raw marks with no × viva ÷ 10 scaling.\n\nAlready-entered viva scores are kept and reappear if you switch it back on.',
        confirmLabel: 'Disable viva',
        cancelLabel: 'Keep enabled',
        tone: 'danger',
      });
      if (!confirmed) return;
    }
    setHasViva(prev => !prev);
  };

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
      showToast('Script attached successfully!');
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
        showToast('Please provide a valid evaluation title (e.g. Quiz 1).');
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
      // A row counts as "graded" when it has a real score and is neither absent nor
      // bypassed - only those rows need a viva when the activity is viva gated.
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

      // A graded row with the viva gate on but no viva entered would silently fall
      // back to the raw marks server-side, so the teacher would never find out.
      // Catch it here instead, where it can still be fixed.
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
            obtainedMarks: isAbs ? 0 : (numeric !== null ? numeric : BYPASS_MARK),
            isAbsent: isAbs,
            isBypassed: isByp,
            bypassedRefMode: normalizeBypassedRefMode(data.bypassedRefMode),
            // Viva scores travel even while the multiplier is OFF, so the server
            // keeps them stored: switching the gate off hides the column but must
            // never erase the scores - flipping it back on restores them.
            // Absent/bypassed rows carry null: their viva is never consulted.
            vivaMarks: isAbs || isByp ? null : viva,
            file: data.file?.url ? data.file : null
          };
        });

      if (marksData.length === 0) {
        showToast('No marks entered to submit.');
        setSaving(false);
        return;
      }

      const originalTitle = itemId && itemId !== 'new' ? decodeURIComponent(itemId) : '';
      const submittedIds = new Set(marksData.map(m => m.studentId));
      // Only rows that actually existed at load can be cleared - a row is never
      // deleted merely because it failed to hydrate into the form.
      const clearedStudentIds = [...hydratedRowIdsRef.current].filter(id => !submittedIds.has(id));

      const refPayload = {
        enabled: !!refGradingEnabled,
        refs: (refRows || []).map(r => ({ category: r.category || category, categoryLabel: r.categoryLabel || r.category || category, title: (r.itemTitle||'').trim(), weightage: Number(r.weightage)||0, isFuture: !!r.isFuture })),
      };
      if (refPayload.enabled) {
        const bad = refPayload.refs.find(r => !r.title);
        if (bad) { showToast('Enter a reference activity name for each reference.'); setSaving(false); return; }
        const sum = refPayload.refs.reduce((s,r)=>s+(Number(r.weightage)||0),0);
        if (sum > 100) { showToast('Reference weightage cannot exceed 100%.'); setSaving(false); return; }
        // A reference that was never resolved would silently contribute 0 and
        // make the saved grade look wrong with no explanation.
        const unresolved = refRows.find(r => String(r.itemTitle||'').trim() && r.exists !== true && !r.isFuture);
        if (unresolved) {
          showToast(`"${unresolved.itemTitle}" is not confirmed — check it, or mark it as a future reference.`);
          setSaving(false);
          return;
        }
      }
      await API.post('/classroommarks/batch-submit', {
        classroomId,
        category,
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
      showToast('Marks submitted successfully!');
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
      showToast(err.response?.data?.message || 'Failed to submit marks.');
    } finally {
      setSaving(false);
    }
  };

  const handleCancelEvaluation = async () => {
    if (!isEditing) return;
    const targetTitle = itemTitle || itemId;
    const confirmed = await confirmDialog({
      title: 'Delete this evaluation?',
      message: `"${targetTitle}" will be removed for every student in this classroom. This cannot be undone.`,
      confirmLabel: 'Delete evaluation',
      cancelLabel: 'Keep it',
      tone: 'danger',
    });
    if (!confirmed) return;

    setDeleting(true);
    try {
      await API.delete('/classroommarks/delete-evaluation', {
        data: {
          classroomId,
          category,
          itemTitle: targetTitle
        }
      });

      showToast('Evaluation cancelled and removed successfully!');
      setTimeout(() => {
        navigate(`/classroom/${classroomId}`, { replace: true });
      }, 1000);
    } catch (err) {
      showToast(err.response?.data?.message || 'Failed to cancel evaluation.');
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
        const inputData = markInputs[studentId] || { obtainedMarks: '', isAbsent: false };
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

        // Export the raw marks AND the viva-adjusted figure, so the spreadsheet
        // explains the grade instead of just restating it.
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
        sheetName: itemTitle || itemId || 'Marksheet',
        columns,
        rows,
      });
      downloadXlsx(`${classroom?.className || 'Class'}_${itemTitle || itemId}_Marks.xlsx`, workbook);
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
    return withActorRole(names.join(', '), classroom?.tas);
  }, [markInputs, classroom?.tas]);

  if (loading) {
    return <LoadingScreen tone="classroom" status="Loading spreadsheet roster…" compact />;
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
          <p className="text-red-300 font-bold text-sm">Error Loading Sheet</p>
          <p className="text-xs text-slate-300 break-words min-w-0">{error}</p>
          <button type="button" onClick={() => goBack()} className="lm-btn w-full" aria-label="Back to Classroom" title="Back to Classroom">
            <ArrowLeftIcon className="w-4 h-4" />
            Back to Classroom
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
                <h1 className="lm-title text-sm sm:text-lg font-black uppercase break-words leading-tight">{classroom?.className}</h1>
                <p className="lm-eyebrow font-mono text-orange-300 break-words mt-1">{category} • {itemTitle || itemId}</p>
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
                  <p className="lm-eyebrow text-orange-300">Created By</p>
                  <p className="truncate text-xs font-semibold text-slate-200" title={sheetCreatedBy || ''}>
                    {sheetCreatedBy || '—'}
                  </p>
                </div>
                {sheetSummary && (
                  <div className="w-full min-w-0 sm:w-72">
                    <StatRangeBubbles stats={sheetSummary} mode="marks" total={totalMarks} showStudents accent="orange" />
                  </div>
                )}
              </div>
            </div>

            {/* Evaluation meta + top actions */}
            <div className="flex flex-col gap-4 min-w-0">
              <div className="flex flex-col sm:flex-row sm:flex-wrap items-stretch sm:items-end gap-4 min-w-0">
                <div className="w-full sm:flex-1 sm:min-w-[12rem] min-w-0">
                  <label className="block lm-eyebrow text-orange-300 mb-1.5">Evaluation Title</label>
                <input
                  type="text"
                  value={itemTitle}
                  onChange={(e) => { titleEditedRef.current = true; setItemTitle(e.target.value); }}
                  placeholder="e.g. Quiz 1"
                  disabled={!isEditing}
                  className="lm-field w-full min-w-0 text-xs sm:text-sm"
                />
              </div>
              <div className="w-full sm:w-36 min-w-0">
                <label className="block lm-eyebrow text-orange-300 mb-1.5">Total Marks</label>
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
              {/* Toggle lives on the sheet too, so a teacher can turn the viva on
                  for an activity created before this feature existed without
                  having to delete and recreate it. */}
              <div className="w-full sm:w-44 min-w-0">
                <label className="block lm-eyebrow text-orange-300 mb-1.5">Viva Multiplier</label>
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
                <label className="block lm-eyebrow text-orange-300 mb-1.5">Referenced Grading</label>
                <button type="button" role="switch" aria-checked={refGradingEnabled} disabled={!isEditing}
                  onClick={() => { if(!isEditing) return; setRefGradingEnabled(v=>!v); }}
                  className={`w-full flex items-center justify-between gap-2 lm-field cursor-pointer ${refGradingEnabled ? 'lm-chip-active' : ''}`}>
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
                accent="orange"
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
                  <>This marksheet is read-only by default. Enable editing to change marks, the title, total marks, the viva multiplier or attachments.</>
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
                <span className="lm-badge max-w-full whitespace-normal break-words border-orange-500/40 text-orange-300">Final = rounded-up total of own marks + references</span>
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
                    <th>Attachment Script</th>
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

                      // Live preview of what this row will actually be worth, so the
                      // teacher never has to save first to discover what the viva or
                      // the references did.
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
                          <td className="font-mono text-orange-300 font-bold whitespace-nowrap">{student.rollNo || 'N/A'}</td>
                          <td className="text-slate-100 font-medium whitespace-nowrap">
                            {student.name}
                            {inputData.lastUpdatedByName && (
                              <span className="block text-[9px] sm:text-[10px] font-normal text-slate-500">
                                Updated by {withActorRole(inputData.lastUpdatedByName, classroom?.tas)}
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
                                  accent="orange"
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
        <p>© 2026 PUCIT Classroom Portal • All Rights Reserved</p>
      </footer>

    </div>
  );
};

export default MarksSheet;