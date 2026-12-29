import { useState, useEffect, useMemo, useRef } from 'react';
import { useParams, useNavigate, useSearchParams } from 'react-router-dom';
import {
  ArrowDownTrayIcon,
  ArrowLeftIcon,
  ArrowPathIcon,
  ArrowRightIcon,
  BookOpenIcon,
  BuildingOffice2Icon,
  CameraIcon,
  ChartBarIcon,
  ChatBubbleLeftRightIcon,
  CheckCircleIcon,
  CheckIcon,
  ClipboardDocumentCheckIcon,
  ClipboardDocumentListIcon,
  ClockIcon,
  Cog6ToothIcon,
  ShieldCheckIcon,
  ExclamationTriangleIcon,
  EyeIcon,
  FolderIcon,
  KeyIcon,
  MagnifyingGlassIcon,
  MegaphoneIcon,
  PaperClipIcon,
  PencilSquareIcon,
  PlusIcon,
  RectangleStackIcon,
  SparklesIcon,
  TrophyIcon,
  TrashIcon,
  UserGroupIcon,
  XMarkIcon,
} from '@heroicons/react/24/outline';
import { useAuth } from '../context/AuthContext';
import { useUI } from '../context/UIContext';
import API from '../api/axios';
import { uploadToCloudinary } from '../utils/cloudinary';
import NoticeCard from '../components/NoticeCard';
import AssignmentCreateModal from '../components/AssignmentCreateModal';
import AssignmentNoticeBar, { useMyAssignments } from '../components/AssignmentNoticeBar';
import BypassLimitsPanel from '../components/BypassLimitsPanel';
import LinkingPanel from '../components/LinkingPanel';
import RoomColorPicker from '../components/RoomColorPicker';
import GradeBadge from '../components/GradeBadge';
import CurrentMarksCard from '../components/CurrentMarksCard';
import RefGradingPanel from '../components/RefGradingPanel';
import { getGradeAndGpa } from '../utils/gradeScale';
import { withActorRole } from '../utils/actorRole';
import { sortActivitiesAscending, sortActivitiesDescending } from '../utils/activitySort';
import { partitionRoster } from '../utils/exportCsv';
import {
  buildXlsxWorkbook,
  computeXlsxWidths,
  estimateTextRowHeight,
  downloadXlsx,
} from '../utils/xlsxExport';
import { effectiveMarks } from '../utils/viva';
import {
  getItemMarkStats,
  getExamMarkStats,
  getCategoryMarkStats,
  getComponentStats,
} from '../utils/markStats';
import ExportMenu from '../components/ExportMenu';
import ScrollStrip from '../components/ScrollStrip';
import LoadingScreen, { ListModalSkeleton } from '../components/LoadingScreen';
import StatRangeBubbles from '../components/StatRangeBubbles';
import { DEFAULT_ROOM_COLOR } from '../utils/roomColors';
import { useUrlTab, useRoomBack } from '../utils/navigation';
import { clearCacheByPrefix } from '../utils/dataCache';

const MAX_NOTICE_ATTACHMENTS = 10;

// Same catalogue as the marksheet. The create dialog only offers categories
// that already contain activities, so a reference can never point at nothing.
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

const ClassroomDetail = () => {
  const { classroomId } = useParams();
  const { user } = useAuth();
  const { confirm: confirmDialog, alert: alertDialog } = useUI();
  const { assignments: myAssignments } = useMyAssignments(user?.role === 'STUDENT', user?._id);
  const [classroom, setClassroom] = useState(null);
  const [studentMark, setStudentMark] = useState(null);
  const [classAnalytics, setClassAnalytics] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const [activeTab, setActiveTab] = useUrlTab('overview');
  const goBack = useRoomBack(`class:${classroomId}`);
  
  // Leaderboard Category Filter State for Staff
  const [leaderboardFilter, setLeaderboardFilter] = useState('overall');

  // Popup / Activity detail state for Tablets / Mobile & Student file inspection
  const [selectedActivityItem, setSelectedActivityItem] = useState(null);

  // Sleek Auto-closing Notification Toast State
  const [toastMessage, setToastMessage] = useState('');
  const [toastType, setToastType] = useState('success');
  const toastTimerRef = useRef(null);

  const showToast = (msg, type = 'success') => {
    setToastMessage(msg);
    setToastType(type);
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    // Errors linger far longer: for a blocked save they are the only feedback
    // the user gets, and they can appear while a modal is still open.
    toastTimerRef.current = setTimeout(() => {
      setToastMessage('');
      toastTimerRef.current = null;
    }, type === 'error' ? 8000 : 2500);
  };

  // Notice board state with optional attachment support
  const [noticeTitle, setNoticeTitle] = useState('');
  const [noticeContent, setNoticeContent] = useState('');
  const [noticeFiles, setNoticeFiles] = useState([]);
  const [postingNotice, setPostingNotice] = useState(false);
  const [busyNoticeId, setBusyNoticeId] = useState('');
  const [searchParams] = useSearchParams();
  const targetNoticeId = searchParams.get('notice');
  const [showAllNotices, setShowAllNotices] = useState(() => Boolean(targetNoticeId));

  useEffect(() => {
    if (!targetNoticeId) return;
    const timer = setTimeout(() => {
      const el = document.getElementById(`notice-${targetNoticeId}`);
      if (!el) return;
      el.scrollIntoView({ behavior: 'smooth', block: 'center' });
      el.classList.add('ring-2', 'ring-orange-400/60');
      setTimeout(() => el.classList.remove('ring-2', 'ring-orange-400/60'), 2500);
    }, 80);
    return () => clearTimeout(timer);
  }, [targetNoticeId, classroom]);

  const noticeFilePreviews = useMemo(
    () => noticeFiles.map((file) => (file.type?.startsWith('image/') ? URL.createObjectURL(file) : '')),
    [noticeFiles]
  );

  useEffect(() => {
    return () => {
      noticeFilePreviews.forEach((url) => { if (url) URL.revokeObjectURL(url); });
    };
  }, [noticeFilePreviews]);

  // Anonymous Complaint states
  const [isComplaintModalOpen, setIsComplaintModalOpen] = useState(false);
  const [complaintText, setComplaintText] = useState('');
  const [sendingComplaint, setSendingComplaint] = useState(false);
  const [isViewComplaintsModalOpen, setIsViewComplaintsModalOpen] = useState(false);
  const [complaintsList, setComplaintsList] = useState([]);
  const [loadingComplaints, setLoadingComplaints] = useState(false);
  const [complaintUnreadCount, setComplaintUnreadCount] = useState(0);
  const [deletingComplaintId, setDeletingComplaintId] = useState('');

  // Clickable pending-grades panel
  const [isPendingModalOpen, setIsPendingModalOpen] = useState(false);
  const [pendingActivitiesList, setPendingActivitiesList] = useState([]);
  const [loadingPendingActivities, setLoadingPendingActivities] = useState(false);

  // Student recheck request + staff recheck inbox
  const [isRecheckModalOpen, setIsRecheckModalOpen] = useState(false);
  const [recheckTarget, setRecheckTarget] = useState(null);
  const [recheckTitle, setRecheckTitle] = useState('');
  const [recheckDescription, setRecheckDescription] = useState('');
  const [recheckAgreed, setRecheckAgreed] = useState(false);
  const [submittingRecheck, setSubmittingRecheck] = useState(false);
  const [isRecheckListOpen, setIsRecheckListOpen] = useState(false);
  const [recheckList, setRecheckList] = useState([]);
  const [recheckUnreadCount, setRecheckUnreadCount] = useState(0);
  const [recheckPenalty, setRecheckPenalty] = useState(3);
  const [recheckPenaltyDraft, setRecheckPenaltyDraft] = useState(3);
  const [loadingRechecks, setLoadingRechecks] = useState(false);
  const [recheckDrafts, setRecheckDrafts] = useState({});
  const [resolvingRecheckId, setResolvingRecheckId] = useState('');
  const [deletingRecheckId, setDeletingRecheckId] = useState('');
  const [savingPenalty, setSavingPenalty] = useState(false);

  // Auto-bypass helper
  const [isAutoBypassModalOpen, setIsAutoBypassModalOpen] = useState(false);
  const [autoBypassCategory, setAutoBypassCategory] = useState('');
  const [autoBypassCount, setAutoBypassCount] = useState(1);
  const [runningAutoBypass, setRunningAutoBypass] = useState(false);

  // Create student result / graded item sheet modal state
  const [isItemModalOpen, setIsItemModalOpen] = useState(false);
  const [isAssignmentModalOpen, setIsAssignmentModalOpen] = useState(false);
  const [itemCreationMode, setItemCreationMode] = useState('all'); // 'all' or 'range'
  const [itemCategory, setItemCategory] = useState('Quizzes');
  const [itemTitle, setItemTitle] = useState('');
  const [itemTotalMarks, setItemTotalMarks] = useState(10);
  // Off by default so a new activity grades exactly as it did before the viva
  // feature existed. The teacher opts in per activity.
  const [itemHasViva, setItemHasViva] = useState(false);
  // Referenced grading can be preconfigured here; the marksheet keeps all of
  // its own controls and remains the place where the final config is saved.
  const [itemRefGradingEnabled, setItemRefGradingEnabled] = useState(false);
  const [itemRefRows, setItemRefRows] = useState([]);
  const [itemRefChecking, setItemRefChecking] = useState({});
  const [itemOwnWeightage, setItemOwnWeightage] = useState(100);
  const [itemStartRoll, setItemStartRoll] = useState('');
  const [itemEndRoll, setItemEndRoll] = useState('');
  const [creatingItem, setCreatingItem] = useState(false);
  // Linking: when the selected category is mapped to the linked labroom, the
  // dialog offers to record the same activity (and its marks) in both rooms.
  const [itemLinkInfo, setItemLinkInfo] = useState(null);
  const [itemMirrorLinked, setItemMirrorLinked] = useState(false);
  const [linkConflict, setLinkConflict] = useState(null);
  const [conflictClassTitle, setConflictClassTitle] = useState('');
  const [conflictLabTitle, setConflictLabTitle] = useState('');

  // Excel / CSV Sync states for Staff
  const [isExcelModalOpen, setIsExcelModalOpen] = useState(false);
  const [excelCategory, setExcelCategory] = useState('Quizzes');
  const [excelTitle, setExcelTitle] = useState('');
  const [excelTotalMarks, setExcelTotalMarks] = useState(10);
  const [excelFile, setExcelFile] = useState(null);
  const [syncingExcel, setSyncingExcel] = useState(false);
  const [syncReport, setSyncReport] = useState(null);

  // Add TA modal state
  const [isTaModalOpen, setIsTaModalOpen] = useState(false);
  const [taRollNo, setTaRollNo] = useState('');
  const [taLookupResult, setTaLookupResult] = useState(null);
  const [taSearching, setTaSearching] = useState(false);

  // Assign Teacher modal state (Admin only)
  const [isAssignTeacherModalOpen, setIsAssignTeacherModalOpen] = useState(false);
  const [teacherRollNo, setTeacherRollNo] = useState('');
  const [teacherLookupResult, setTeacherLookupResult] = useState(null);
  const [teacherSearching, setTeacherSearching] = useState(false);

  // Advanced Add Student Modal (4 Enrollment Pathways)
  const [isAddStudentModalOpen, setIsAddStudentModalOpen] = useState(false);
  const [addModeType, setAddModeType] = useState('suffix'); // 'suffix', 'range', 'addDrop', 'autoDetect'
  
  // Pathway 1: Quick Suffix Roll Numbers
  const [suffixInput, setSuffixInput] = useState('');
  
  // Pathway 2: Range-based Auto Enrollment
  const [bulkStart, setBulkStart] = useState('');
  const [bulkEnd, setBulkEnd] = useState('');
  
  // Pathway 3: Add/Drop Seniors List with Double-Confirmation Lookup
  const [addDropInput, setAddDropInput] = useState('');
  const [lookupTargetStudent, setLookupTargetStudent] = useState(null);
  const [lookingUpStudent, setLookingUpStudent] = useState(false);

  // Pathway 4: Smart Auto-Detect Available Students (Prefix Match)
  const [availableAutoStudents, setAvailableAutoStudents] = useState([]);
  const [loadingAutoStudents, setLoadingAutoStudents] = useState(false);
  const [selectedAutoStudentIds, setSelectedAutoStudentIds] = useState([]);
  const [rejectedRolls, setRejectedRolls] = useState([]);
  const [rejectingRoll, setRejectingRoll] = useState('');

  const [addingStudent, setAddingStudent] = useState(false);
  const [addStudentError, setAddStudentError] = useState('');

  // Class Roster / Members Overview Modal
  const [isMembersModalOpen, setIsMembersModalOpen] = useState(false);

  // Student Profile Popup State
  const [profileStudent, setProfileStudent] = useState(null);
  const [isStudentProfileModalOpen, setIsStudentProfileModalOpen] = useState(false);

  // Class Settings & Weights modal state
  const [isSettingsModalOpen, setIsSettingsModalOpen] = useState(false);
  // Which settings tab is showing: 'general' (details, colour, weights, danger
  // zone), 'bypass' (per-category bypass caps), or 'linking'. Attendance lives
  // behind its own header button and full page instead.
  const [settingsTab, setSettingsTab] = useState('general');
  // Persisted inline error for the settings form. The toast auto-hides and can
  // render behind the modal scrim, so a failed save must also be reported
  // inside the dialog itself.
  const [settingsError, setSettingsError] = useState('');
  // TAs cannot open Classroom Settings, but they still need to see the bypass
  // caps that constrain what they can mark. Read-only, teacher/admin only to edit.
  const [isBypassModalOpen, setIsBypassModalOpen] = useState(false);
  const [editClassName, setEditClassName] = useState('');
  const [editSectionPrefix, setEditSectionPrefix] = useState('');
  const [editMaxCapacity, setEditMaxCapacity] = useState(50);
  const [editPlaceholderTeacher, setEditPlaceholderTeacher] = useState('');
  const [editColorKey, setEditColorKey] = useState(DEFAULT_ROOM_COLOR);

  // Grading Weights editing state
  const [editSessionalWeight, setEditSessionalWeight] = useState(25);
  const [editMidsWeight, setEditMidsWeight] = useState(35);
  const [editFinalsWeight, setEditFinalsWeight] = useState(40);
  const [editSessionalActivities, setEditSessionalActivities] = useState([]);
  const [updatingSettings, setUpdatingSettings] = useState(false);

  // Delete Classroom confirmation state
  const [deleteInputName, setDeleteInputName] = useState('');
  const [deletingClass, setDeletingClass] = useState(false);
  const [deleteError, setDeleteError] = useState('');

  const navigate = useNavigate();

  const getCategoryTargetKey = (catName = '') => {
    const clean = catName.trim().toLowerCase();
    // "Final Project" has to be tested before the generic final/project rules,
    // otherwise it resolves to the Finals slot and the marks land in the wrong
    // column of the marksheet.
    if (clean.includes('final project') || clean.includes('finalproject')) return 'finalProject';
    if (clean.includes('quiz')) return 'quizzes';
    if (clean.includes('assign')) return 'assignments';
    if (clean.includes('mid')) return 'mids';
    if (clean.includes('final')) return 'finals';
    if (clean.includes('viva')) return 'vivas';
    if (clean.includes('project')) return 'projects';
    if (clean.includes('present')) return 'presentations';
    if (clean.includes('homework') || clean.includes('home')) return 'homework';
    if (clean.includes('class activ')) return 'classActivities';
    if (clean.includes('participation')) return 'classParticipation';
    if (clean.includes('special') || clean.includes('specialmarks')) return 'specialMarks';

    // Classroom schema keys: only these arrays exist on a classroom document.
    // Never fall back to lab keys (labTasks/labTests/labs) or unrecognized ones,
    // otherwise items get silently dropped or lumped under "quizzes".
    const standardKeys = ['quizzes', 'assignments', 'mids', 'finals', 'vivas', 'projects', 'presentations', 'homework', 'classactivities', 'classparticipation', 'specialmarks'];
    const potentialKey = clean.endsWith('s') ? clean : clean + 's';
    if (standardKeys.includes(potentialKey)) return potentialKey;

    return 'quizzes';
  };

  // --- Referenced grading in the create dialog ------------------------------
  // Same shape as the marksheet uses. The dialog only prepares the config; the
  // marksheet still owns validation/persistence when marks are actually saved.
  const newItemRefRow = () => ({
    category: getCategoryTargetKey(itemCategory),
    itemTitle: '', weightage: 0, isFuture: false, exists: null,
  });

  const itemRefCategoryOptions = useMemo(() => CLASSROOM_REF_CATEGORIES.filter((c) => {
    const v = classroom?.[c.key];
    if (['mids', 'finals', 'finalProject'].includes(c.key)) return !!(v && (v.title || v.totalMarks));
    return Array.isArray(v) && v.some((it) => it && it.title);
  }), [classroom]);

  useEffect(() => {
    if (!isItemModalOpen) return;
    setItemRefRows((rows) => {
      const nextCategory = getCategoryTargetKey(itemCategory);
      if (!rows.length) return [{ ...newItemRefRow(), category: nextCategory }];
      // Changing the activity category only retargets rows that have not been
      // filled in yet; a configured reference is never wiped out by accident.
      return rows.map((r) => (String(r.itemTitle || '').trim()
        ? r
        : { ...r, category: nextCategory, exists: null }));
    });
    setItemRefChecking({});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isItemModalOpen, itemCategory]);

  useEffect(() => {
    if (!itemRefGradingEnabled) { setItemOwnWeightage(100); return; }
    const used = itemRefRows.reduce((sum, r) => sum + (Number(r.weightage) || 0), 0);
    setItemOwnWeightage(Math.max(0, 100 - used));
  }, [itemRefGradingEnabled, itemRefRows]);

  const updateItemRefRow = (idx, patch) => setItemRefRows((rows) => rows.map((r, i) => (
    i !== idx ? r : {
      ...r, ...patch,
      ...((patch.itemTitle !== undefined || patch.category !== undefined) ? { exists: null } : {}),
    }
  )));

  const checkItemRefRow = async (idx) => {
    const row = itemRefRows[idx];
    if (!row || !String(row.itemTitle || '').trim()) return;
    const key = String(idx);
    setItemRefChecking((c) => ({ ...c, [key]: true }));
    try {
      const res = await API.get(`/classroommarks/check-activity/${classroomId}`, {
        params: { category: row.category || getCategoryTargetKey(itemCategory), title: String(row.itemTitle).trim() },
      });
      const exists = !!res.data?.data?.exists;
      updateItemRefRow(idx, { exists, isFuture: exists ? false : row.isFuture });
    } catch {
      updateItemRefRow(idx, { exists: false });
    } finally {
      setItemRefChecking((c) => ({ ...c, [key]: false }));
    }
  };

  const addItemRefRow = () => setItemRefRows((rows) => [...rows, newItemRefRow()]);
  const removeItemRefRow = (idx) => setItemRefRows((rows) => (rows.length > 1 ? rows.filter((_, i) => i !== idx) : rows));

  const itemRefState = () => ({
    refGradingEnabled: !!itemRefGradingEnabled,
    gradingRefs: itemRefGradingEnabled ? itemRefRows.map((r) => ({
      category: r.category || getCategoryTargetKey(itemCategory),
      categoryLabel: r.category || getCategoryTargetKey(itemCategory),
      title: String(r.itemTitle || '').trim(),
      weightage: Number(r.weightage) || 0,
      isFuture: !!r.isFuture,
      exists: r.exists === true,
    })) : [],
    ownWeightage: itemRefGradingEnabled ? itemOwnWeightage : 100,
  });

  const validateItemRefs = () => {
    if (!itemRefGradingEnabled) return null;
    if (!itemRefRows.length) return 'Add at least one referenced activity.';
    if (itemRefRows.some((r) => !String(r.itemTitle || '').trim())) return 'Every reference needs an activity title.';
    const total = itemRefRows.reduce((sum, r) => sum + (Number(r.weightage) || 0), 0);
    if (total > 100) return 'Reference weightage cannot exceed 100%.';
    if (itemRefRows.some((r) => r.exists !== true && !r.isFuture)) return 'Check each referenced activity (or mark it as future) before continuing.';
    return null;
  };

  // Resolve this category's link mapping while the create dialog is open. Only a
  // mapped category can mirror, so the toggle simply does not appear otherwise.
  useEffect(() => {
    if (!isItemModalOpen || !classroomId) { setItemLinkInfo(null); return undefined; }
    let alive = true;
    setItemMirrorLinked(false);
    API.get(`/linking/CLASSROOM/${classroomId}/pair/resolve`, {
      params: { category: getCategoryTargetKey(itemCategory) },
    })
      .then((res) => { if (alive) setItemLinkInfo(res.data.data || null); })
      .catch(() => { if (alive) setItemLinkInfo(null); });
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isItemModalOpen, itemCategory, classroomId]);

  // The set of category keys that live directly on the marks document. Anything
  // outside this set is a teacher-defined (custom) activity, which is stored
  // under customActivities[].items instead.
  const STANDARD_MARK_KEYS = [
    'quizzes', 'assignments', 'presentations', 'projects', 'homework',
    'classActivities', 'classParticipation', 'vivas', 'specialMarks',
    'mids', 'finals', 'finalProject'
  ];

  // Lowercased lookup for the canonical Mark-doc keys (classActivities,
  // classParticipation and specialMarks are camelCase on the schema).
  const STANDARD_MARK_KEY_BY_LOWER = STANDARD_MARK_KEYS.reduce((acc, key) => {
    acc[key.toLowerCase()] = key;
    return acc;
  }, {});

  // Resolves a configured activity label to where its marks actually live.
  //
  // getCategoryTargetKey cannot be reused here: it ends in `return 'quizzes'`
  // for anything it does not recognise, which is correct for item CREATION
  // (an unknown label must land somewhere) but catastrophic for the leaderboard
  // - a custom "Attendance" activity would resolve to quizzes, overwrite the real
  // quizzes percentage in the per-category map, and render a second "Quizzes"
  // chip. Custom categories are keyed by their lowercased name, matching the key
  // markSchema uses in categoryPercentages.
  const resolveMarkCategory = (catName = '') => {
    const clean = String(catName || '').trim().toLowerCase();
    if (!clean) return { key: '', isCustom: false };
    // Exact canonical key (case-insensitive) first, so configured labels like
    // "Class Activities", "Class Participation" and "Final Project" resolve to
    // their real mixed-case storage keys instead of falling through as custom.
    if (STANDARD_MARK_KEY_BY_LOWER[clean]) {
      return { key: STANDARD_MARK_KEY_BY_LOWER[clean], isCustom: false };
    }
    // Alias matching mirrors backend utils/sessionalWeights.resolveCategoryKey.
    // There is deliberately no fallback: an unrecognised label is a teacher-
    // defined custom category keyed by its lowercased name, not quizzes.
    let alias = '';
    if (clean.includes('quiz')) alias = 'quizzes';
    else if (clean.includes('assign')) alias = 'assignments';
    else if (clean.includes('present')) alias = 'presentations';
    else if (clean.includes('final project') || clean.includes('finalproject')) alias = 'finalProject';
    else if (clean.includes('project')) alias = 'projects';
    else if (clean.includes('homework') || clean.includes('home work')) alias = 'homework';
    else if (clean.includes('class activ') || clean.includes('classactiv')) alias = 'classActivities';
    else if (clean.includes('particip')) alias = 'classParticipation';
    else if (clean.includes('viva')) alias = 'vivas';
    else if (clean.includes('special')) alias = 'specialMarks';
    else if (clean.includes('mid')) alias = 'mids';
    else if (clean.includes('final')) alias = 'finals';
    if (alias) return { key: alias, isCustom: false };
    return { key: clean, isCustom: true };
  };

  const getItemsForCategory = (catName = '') => {
    if (!classroom) return [];
    const { key, isCustom } = resolveMarkCategory(catName);
    if (!key) return [];
    if (!isCustom) {
      const direct = classroom[key];
      if (Array.isArray(direct)) return direct;
      if (direct && typeof direct === 'object' && direct.title) return [direct];
      return [];
    }
    const custom = (classroom.customActivities || []).find(
      (c) => c?.categoryName?.trim().toLowerCase() === key
    );
    return custom && Array.isArray(custom.items) ? custom.items : [];
  };

  // Same lookup as getItemsForCategory, but on one student's marks document.
  const getEntriesForCategory = (doc, catName = '') => {
    if (!doc) return [];
    const { key, isCustom } = resolveMarkCategory(catName);
    if (!key) return [];
    if (!isCustom) {
      const direct = doc[key];
      if (Array.isArray(direct)) return direct;
      if (direct && typeof direct === 'object' && direct.title) return [direct];
      return [];
    }
    const custom = (doc.customActivities || []).find(
      (c) => c?.categoryName?.trim().toLowerCase() === key
    );
    return custom && Array.isArray(custom.items) ? custom.items : [];
  };

  const fetchClassroomData = async () => {
    try {
      setLoading(true);
      setError('');

      const res = await API.get(`/classrooms/${classroomId}`);
      const fetchedClass = res.data?.data?.classroom || res.data?.data;
      if (!fetchedClass) throw new Error('Classroom not found.');
      setClassroom(fetchedClass);

      setEditClassName(fetchedClass.className || '');
      setEditSectionPrefix(fetchedClass.sectionPrefix || '');
      setEditMaxCapacity(fetchedClass.maxCapacity || 50);
      setEditPlaceholderTeacher(fetchedClass.placeholderTeacherName || '');
      setEditColorKey(fetchedClass.colorKey || DEFAULT_ROOM_COLOR);

      if (fetchedClass.gradingScheme) {
        setEditSessionalWeight(fetchedClass.gradingScheme.sessionalWeight || 25);
        setEditMidsWeight(fetchedClass.gradingScheme.midsWeight || 35);
        setEditFinalsWeight(fetchedClass.gradingScheme.finalsWeight || 40);
      }

      const defaultActs = [{ category: 'Quizzes', allocatedMarks: 10 }, { category: 'Assignments', allocatedMarks: 15 }];
      const activities = (fetchedClass.sessionalActivities && fetchedClass.sessionalActivities.length > 0)
        ? fetchedClass.sessionalActivities
        : defaultActs;

      setEditSessionalActivities(activities.map(a => ({ ...a })));
      if (activities.length > 0 && !itemCategory) {
        setItemCategory(activities[0].category);
      }

      try {
        const analyticsRes = await API.get(`/marks/analytics/${classroomId}`);
        if (analyticsRes?.data?.data) {
          setClassAnalytics(analyticsRes.data.data);
        }
      } catch (err) {
        console.warn('Could not fetch analytics data:', err);
      }

      if (user?._id) {
        try {
          const markRes = await API.get(`/marks/student/${classroomId}/${user._id}`);
          const fetchedMarkDoc = markRes?.data?.data?.markDoc || markRes?.data?.markDoc;
          if (fetchedMarkDoc) {
            setStudentMark(fetchedMarkDoc);
          }
        } catch (err) {
          console.warn('Could not fetch student marks:', err);
        }
      }
    } catch (err) {
      console.error('Failed to load classroom:', err);
      setError(err.response?.data?.message || 'Failed to load classroom environment.');
    } finally {
      setLoading(false);
    }
  };

  const fetchComplaints = async ({ peek = false } = {}) => {
    try {
      if (!peek) setLoadingComplaints(true);
      const res = await API.get(`/classrooms/${classroomId}/complaints${peek ? '?peek=1' : ''}`);
      // The backend returns this viewer's own unread count, so the badge is
      // per-staff-member rather than one shared flag for the whole room.
      const unread = res.data?.data?.unreadCount || 0;
      if (peek) {
        setComplaintUnreadCount(unread);
        return;
      }
      setComplaintsList(res.data?.data?.complaints || res.data?.complaints || []);
      // GET without peek already marked the list seen server-side. Reset the
      // badge but keep the per-item `read` flags so this view can show NEW.
      setComplaintUnreadCount(0);
    } catch {
      console.warn('Failed to fetch complaints');
    } finally {
      if (!peek) setLoadingComplaints(false);
    }
  };

  const handleDeleteComplaint = async (complaint) => {
    const confirmed = await confirmDialog({
      title: 'Delete this anonymous submission?',
      message: 'The record is kept only for audit purposes.',
      confirmLabel: 'Delete submission',
      cancelLabel: 'Cancel',
      tone: 'danger',
    });
    if (!confirmed) return;
    try {
      setDeletingComplaintId(complaint._id);
      await API.delete(`/classrooms/${classroomId}/complaints/${complaint._id}`);
      setComplaintsList((prev) => prev.filter((c) => c._id !== complaint._id));
      showToast('Submission deleted.');
    } catch (err) {
      showToast(err.response?.data?.message || 'Failed to delete submission.', 'error');
    } finally {
      setDeletingComplaintId('');
    }
  };

  const fetchPendingActivities = async () => {
    try {
      setLoadingPendingActivities(true);
      const res = await API.get(`/marks/pending-activities/${classroomId}`);
      setPendingActivitiesList(res.data?.data?.pendingActivities || []);
    } catch (err) {
      showToast(err.response?.data?.message || 'Could not load pending grades.', 'error');
    } finally {
      setLoadingPendingActivities(false);
    }
  };

  const openPendingGrades = () => {
    setIsPendingModalOpen(true);
    fetchPendingActivities();
  };

  const fetchRechecks = async ({ peek = false } = {}) => {
    try {
      if (!peek) setLoadingRechecks(true);
      const res = await API.get(`/classrooms/${classroomId}/recheck${peek ? '?peek=1' : ''}`);
      const data = res.data?.data || {};
      if (peek) {
        setRecheckUnreadCount(data.unreadCount || 0);
        return data;
      }
      setRecheckList(data.requests || []);
      // GET without peek marks the list seen server-side; keep the badge at 0
      // but preserve the per-item `read` flags so this first view can label NEW.
      setRecheckUnreadCount(0);
      setRecheckPenalty(Number(data.penalty ?? 3));
      setRecheckPenaltyDraft(Number(data.penalty ?? 3));
      return data;
    } catch (err) {
      if (!peek) showToast(err.response?.data?.message || 'Could not load recheck requests.', 'error');
      return null;
    } finally {
      if (!peek) setLoadingRechecks(false);
    }
  };

  const openRecheckInbox = () => {
    setIsRecheckListOpen(true);
    fetchRechecks();
  };

  const submitRecheck = async (e) => {
    e.preventDefault();
    if (!recheckTarget) return;
    if (!recheckAgreed) {
      showToast('Please read and accept the recheck agreement first.', 'error');
      return;
    }
    try {
      setSubmittingRecheck(true);
      await API.post(`/classrooms/${classroomId}/recheck`, {
        category: recheckTarget.category,
        categoryLabel: recheckTarget.categoryLabel,
        itemTitle: recheckTarget.itemTitle,
        title: recheckTitle.trim(),
        description: recheckDescription.trim(),
      });
      showToast('Recheck request sent to the staff member who graded this result.');
      setIsRecheckModalOpen(false);
      setRecheckTarget(null);
      setRecheckTitle('');
      setRecheckDescription('');
      setRecheckAgreed(false);
    } catch (err) {
      showToast(err.response?.data?.message || 'Could not send recheck request.', 'error');
    } finally {
      setSubmittingRecheck(false);
    }
  };

  const saveRecheckPenalty = async () => {
    try {
      setSavingPenalty(true);
      const res = await API.patch(`/classrooms/${classroomId}/recheck/penalty`, { penaltyMarks: Number(recheckPenaltyDraft) });
      const value = Number(res.data?.data?.penalty ?? recheckPenaltyDraft);
      setRecheckPenalty(value);
      showToast(`Recheck penalty set to ${value} mark(s).`);
    } catch (err) {
      showToast(err.response?.data?.message || 'Could not update the penalty.', 'error');
    } finally {
      setSavingPenalty(false);
    }
  };

  const setRecheckDraftField = (id, field, value) => {
    setRecheckDrafts((prev) => ({ ...prev, [id]: { ...(prev[id] || {}), [field]: value } }));
  };

  const resolveRecheck = async (request, status) => {
    const draft = recheckDrafts[request._id] || {};
    const payload = { status };
    if (status === 'RESOLVED') {
      payload.marksIncreased = Number(draft.increase) || 0;
      payload.marksDecreased = Number(draft.decrease) || 0;
    }
    try {
      setResolvingRecheckId(request._id);
      const res = await API.patch(`/classrooms/${classroomId}/recheck/${request._id}/status`, payload);
      showToast(res.data?.message || 'Recheck updated.');
      await fetchRechecks();
      // Refresh the page-level analytics/student view so corrected marks show.
      window.setTimeout(() => window.location.reload(), 400);
    } catch (err) {
      showToast(err.response?.data?.message || 'Could not resolve recheck.', 'error');
    } finally {
      setResolvingRecheckId('');
    }
  };

  const deleteRecheck = async (request) => {
    const confirmed = await confirmDialog({
      title: 'Delete this recheck request?',
      message: 'This permanently removes the request and leaves no record for staff. This cannot be undone.',
      confirmLabel: 'Delete request',
      cancelLabel: 'Cancel',
      tone: 'danger',
    });
    if (!confirmed) return;
    try {
      setDeletingRecheckId(request._id);
      const res = await API.delete(`/classrooms/${classroomId}/recheck/${request._id}`);
      showToast(res.data?.message || 'Recheck request deleted.');
      await fetchRechecks();
    } catch (err) {
      showToast(err.response?.data?.message || 'Could not delete recheck request.', 'error');
    } finally {
      setDeletingRecheckId('');
    }
  };

  const runAutoBypass = async (e) => {
    e.preventDefault();
    if (!autoBypassCategory) {
      showToast('Choose a category first.', 'error');
      return;
    }
    try {
      setRunningAutoBypass(true);
      const res = await API.post(`/marks/auto-bypass/${classroomId}`, {
        category: autoBypassCategory,
        count: Number(autoBypassCount),
      });
      showToast(res.data?.message || 'Auto-bypass complete.');
      setIsAutoBypassModalOpen(false);
      window.setTimeout(() => window.location.reload(), 500);
    } catch (err) {
      showToast(err.response?.data?.message || 'Auto-bypass failed.', 'error');
    } finally {
      setRunningAutoBypass(false);
    }
  };

  const fetchAvailableAutoStudents = async () => {
    try {
      setLoadingAutoStudents(true);
      const res = await API.get(`/classrooms/${classroomId}/available-students`);
      const students = res.data?.data?.students || [];
      setAvailableAutoStudents(students);
      setRejectedRolls(res.data?.data?.rejectedRolls || []);
    } catch (err) {
      console.warn('Could not fetch auto-detect students:', err);
    } finally {
      setLoadingAutoStudents(false);
    }
  };

  const handleToggleRejectStudent = async (student) => {
    try {
      setRejectingRoll(student.rollNo);
      await API.patch(`/classrooms/${classroomId}/smart-reject`, { rollNo: student.rollNo });
      const res = await API.get(`/classrooms/${classroomId}/available-students`);
      setAvailableAutoStudents(res.data?.data?.students || []);
      setRejectedRolls(res.data?.data?.rejectedRolls || []);
      setSelectedAutoStudentIds(prev => prev.filter(id => id !== student._id));
      showToast(student.rollNo + ' updated in Smart Detect.', 'success');
    } catch (err) {
      showToast(err.response?.data?.message || 'Failed to update Smart Detect.', 'error');
    } finally {
      setRejectingRoll('');
    }
  };

  useEffect(() => {
    if (classroomId && user?._id) fetchClassroomData();
  }, [classroomId, user?._id]);

  useEffect(() => {
    if (isAddStudentModalOpen && addModeType === 'autoDetect') {
      fetchAvailableAutoStudents();
    }
  }, [isAddStudentModalOpen, addModeType]);

  const isClassTeacher = (classroom?.teacher?._id || classroom?.teacher)?.toString() === user?._id?.toString();
  const isAssignedTa = (classroom?.tas || []).some(
    (ta) => (ta?._id || ta)?.toString() === user?._id?.toString()
  );
  const isAdmin = user?.role === 'ADMIN';
  const isGlobalTeacher = user?.role === 'TEACHER';

  const isStaffOrAdmin = isAdmin || isGlobalTeacher || isClassTeacher || isAssignedTa;
  const isTeacherOrAdmin = isAdmin || isGlobalTeacher || isClassTeacher;

  useEffect(() => {
    if (isStaffOrAdmin && classroomId) {
      fetchRechecks({ peek: true });
      fetchComplaints({ peek: true });
    }
  }, [classroomId, isStaffOrAdmin]);

  const handleTabletClick = async (item, targetKey, category, filterUngraded = false) => {
    if (isStaffOrAdmin) {
      navigate(`/classroom/${classroomId}/sheet/${targetKey}/${encodeURIComponent(item.title)}`, {
        state: { 
          totalMarks: item.totalMarks, 
          category: category,
          filterUngraded: filterUngraded, 
          filterUnassigned: filterUngraded 
        }
      });
      return;
    }
    setSelectedActivityItem({ item, targetKey, category });
  };

  // Editing/removing an existing announcement is narrower than posting one:
  // only the author, this classroom's assigned teacher, or an admin may do it.
  const canManageNotice = (notice) => {
    if (isAdmin) return true;
    if (classroom?.teacher && String(classroom.teacher._id || classroom.teacher) === String(user?._id)) return true;
    if (notice?.author && String(notice.author) === String(user?._id)) return true;
    return false;
  };

  const handleNoticeFilesSelected = (e) => {
    const selected = Array.from(e.target.files || []);
    e.target.value = '';
    if (!selected.length) return;

    const remaining = MAX_NOTICE_ATTACHMENTS - noticeFiles.length;
    if (remaining <= 0) {
      showToast(`You can attach up to ${MAX_NOTICE_ATTACHMENTS} files per notice.`, 'error');
      return;
    }
    if (selected.length > remaining) {
      showToast(`Only ${remaining} more file${remaining === 1 ? '' : 's'} can be attached (max ${MAX_NOTICE_ATTACHMENTS}).`, 'error');
    }
    setNoticeFiles([...noticeFiles, ...selected.slice(0, remaining)]);
  };

  const removeNoticeFile = (index) => {
    setNoticeFiles((prev) => prev.filter((_, i) => i !== index));
  };

  const handlePostNotice = async (e) => {
    e.preventDefault();
    if (!noticeTitle.trim() || !noticeContent.trim()) return;

    setPostingNotice(true);
    try {
      const uploadedAttachments = noticeFiles.length > 0
        ? await Promise.all(noticeFiles.map((file) => uploadToCloudinary(file)))
        : [];

      await API.post(`/classrooms/${classroomId}/notices`, {
        title: noticeTitle.trim(),
        content: noticeContent.trim(),
        attachment: uploadedAttachments[0] || null,
        attachments: uploadedAttachments
      });
      setNoticeTitle('');
      setNoticeContent('');
      setNoticeFiles([]);
      fetchClassroomData();
      showToast('Notice published successfully!');
    } catch (err) {
      showToast(err.response?.data?.message || err.message || 'Failed to post notice.', 'error');
    } finally {
      setPostingNotice(false);
    }
  };

  const handleSendComplaint = async (e) => {
    e.preventDefault();
    if (!complaintText.trim()) return;

    setSendingComplaint(true);
    try {
      await API.post(`/classrooms/${classroomId}/complaints`, { message: complaintText.trim() });
      showToast('Anonymous complaint submitted successfully!');
      setComplaintText('');
      setIsComplaintModalOpen(false);
    } catch (err) {
      showToast(err.response?.data?.message || 'Failed to send complaint.', 'error');
    } finally {
      setSendingComplaint(false);
    }
  };

  const finishCreateAndOpenSheet = ({ catKey, title: titleUsed, total: tMarks }) => {
    setIsItemModalOpen(false);
    setLinkConflict(null);
    setItemTitle('');
    setItemTotalMarks(10);
    setItemHasViva(false);
    setItemRefGradingEnabled(false);
    setItemRefRows([]);
    setItemRefChecking({});
    setItemOwnWeightage(100);
    setItemStartRoll('');
    setItemEndRoll('');
    setItemMirrorLinked(false);
    showToast('Opening grading sheet...');

    // hasViva travels in router state so the sheet renders the viva column on
    // first paint instead of waiting on a refetch.
    navigate(`/classroom/${classroomId}/sheet/${catKey}/${encodeURIComponent(titleUsed)}`, {
      state: { totalMarks: tMarks, category: itemCategory, hasViva: itemHasViva, ...itemRefState() }
    });
  };

  const handleCreateAndOpenSheet = async (e) => {
    e.preventDefault();
    setCreatingItem(true);
    try {
      const trimmedTitle = itemTitle.trim();
      if (!trimmedTitle) {
        showToast('Please enter an evaluation title.', 'error');
        setCreatingItem(false);
        return;
      }

      const refError = validateItemRefs();
      if (refError) {
        showToast(refError, 'error');
        setCreatingItem(false);
        return;
      }

      const tMarks = Number(itemTotalMarks) || 10;
      const catKey = getCategoryTargetKey(itemCategory);

      // Mirrored creation: the backend creates the activity on both sides and
      // records the pair, so every later save (and every mark) crosses over.
      if (itemMirrorLinked && itemLinkInfo?.categoryMapping) {
        try {
          await API.post(`/linking/CLASSROOM/${classroomId}/pair`, {
            category: catKey,
            title: trimmedTitle,
            totalMarks: tMarks,
            hasViva: itemHasViva,
            peerCategory: itemLinkInfo.categoryMapping.key,
            peerTitle: trimmedTitle,
          });
        } catch (err) {
          if (err.response?.status === 409 && err.response?.data?.code === 'PEER_EXISTS') {
            const peerTitle = err.response.data.data?.peerTitle || trimmedTitle;
            setLinkConflict({ catKey, total: tMarks, title: trimmedTitle, peerTitle });
            setConflictClassTitle(trimmedTitle);
            setConflictLabTitle(trimmedTitle);
            return;
          }
          throw err;
        }
        finishCreateAndOpenSheet({ catKey, title: trimmedTitle, total: tMarks });
        return;
      }

      const payload = {
        category: itemCategory,
        title: trimmedTitle,
        totalMarks: tMarks,
        mode: itemCreationMode,
        hasViva: itemHasViva
      };

      if (itemCreationMode === 'range') {
        const start = parseInt(itemStartRoll, 10);
        const end = parseInt(itemEndRoll, 10);
        if (isNaN(start) || isNaN(end) || start > end) {
          throw new Error('Please specify a valid numeric roll suffix range.');
        }
        payload.rangeStart = start;
        payload.rangeEnd = end;
      }

      await API.post(`/classrooms/${classroomId}/items`, payload);
      finishCreateAndOpenSheet({ catKey, title: trimmedTitle, total: tMarks });
    } catch (err) {
      showToast(err.response?.data?.message || err.message || 'Failed to open student result sheet.', 'error');
    } finally {
      setCreatingItem(false);
    }
  };

  /**
   * Resolve a name clash with the linked room. Three choices, exactly as the
   * teacher asked: rename this result, suffix the existing labroom activity with
   * "(ref)", or give the two rooms their own names.
   */
  const resolveLinkConflict = async (mode) => {
    if (!linkConflict) return;
    const peerCategory = itemLinkInfo?.categoryMapping?.key;
    if (!peerCategory) { showToast('The category mapping is missing.', 'error'); return; }

    const body = {
      category: linkConflict.catKey,
      totalMarks: linkConflict.total,
      hasViva: itemHasViva,
      peerCategory,
    };
    let selfTitle = linkConflict.title;

    if (mode === 'rename') {
      body.title = linkConflict.title;
      body.peerTitle = linkConflict.peerTitle;
      body.renameExisting = true;
    } else if (mode === 'custom') {
      const classTitle = conflictClassTitle.trim();
      const labTitle = conflictLabTitle.trim();
      if (!classTitle || !labTitle) {
        showToast('Enter a name for both the classroom and labroom result.', 'error');
        return;
      }
      selfTitle = classTitle;
      body.title = classTitle;
      body.peerTitle = labTitle;
    } else {
      setLinkConflict(null);
      return;
    }

    setCreatingItem(true);
    try {
      await API.post(`/linking/CLASSROOM/${classroomId}/pair`, body);
      finishCreateAndOpenSheet({ catKey: linkConflict.catKey, title: selfTitle, total: linkConflict.total });
    } catch (err) {
      showToast(err.response?.data?.message || 'Could not add the result to both rooms.', 'error');
    } finally {
      setCreatingItem(false);
    }
  };

  const handleExcelSyncSubmit = async (e) => {
    e.preventDefault();
    if (!excelFile) {
      showToast('Please select a CSV or Excel file.', 'error');
      return;
    }
    const trimmedTitle = excelTitle.trim();
    if (!trimmedTitle) {
      showToast('Please provide an evaluation title.', 'error');
      return;
    }

    setSyncingExcel(true);
    setSyncReport(null);

    try {
      const formData = new FormData();
      formData.append('file', excelFile);
      formData.append('category', excelCategory);
      formData.append('title', trimmedTitle);
      formData.append('totalMarks', excelTotalMarks);

      const res = await API.post(`/classrooms/${classroomId}/sync-excel`, formData, {
        headers: { 'Content-Type': 'multipart/form-data' }
      });

      setSyncReport(res.data?.data || res.data);
      showToast('Excel/CSV synced successfully!');
      fetchClassroomData();
    } catch (err) {
      showToast(err.response?.data?.message || 'Failed to parse and sync Excel file.', 'error');
    } finally {
      setSyncingExcel(false);
    }
  };

  // Grade and grade point for an exported row. The server already computes both
  // for every ranking row, so that is used verbatim; the local scale is only a
  // fallback. This used to re-derive the letter from the percentage using its own
  // A+/A/B+ ladder, which meant a downloaded sheet could show a different grade
  // than the app and the stored transcript.
  const gradeForRow = (row, overallPct) => {
    const serverGrade = row.letterGrade || row.marksDoc?.letterGrade;
    const serverGp = row.gradePoint ?? row.marksDoc?.gradePoint;
    if (serverGrade) {
      return { grade: serverGrade, gradePoint: Number(serverGp) || 0 };
    }
    const hasExam = !!(row.marksDoc?.mids?.totalMarks || row.marksDoc?.finals?.totalMarks);
    return getGradeAndGpa(overallPct, hasExam);
  };

  /**
   * Export the roster with names and roll numbers only, no marks at all.
   * Useful as a blank sheet to fill in by hand or to hand to another teacher.
   */
  const handleDownloadBlankRoster = () => {
    try {
      const rankings = classAnalytics?.rankings || [];
      if (rankings.length === 0) {
        showToast('No students in this classroom to export.', 'error');
        return;
      }

      const getId = (s) => s?.rollNo || s?.registrationNo || '';
      const { regular, addDrop } = partitionRoster(rankings, classroom.sectionPrefix, (r) => getId(r.student));
      const { roll: rollW, nameHalf, nameTotal } = computeXlsxWidths(
        [...regular, ...addDrop].map((r) => r.student || {}),
        getId
      );

      const rows = [[
        { value: 'Roll Number', style: 'header' },
        { value: 'Student Name', style: 'header', colSpan: 2 },
      ]];
      const emit = (list) => {
        list.forEach((r) => {
          const s = r.student || {};
          rows.push({
            cells: [
              { value: s.rollNo || 'N/A', style: 'text' },
              { value: s.name || 'Unknown', style: 'name', colSpan: 2 },
            ],
            height: estimateTextRowHeight(s.name || '', nameTotal),
          });
        });
      };
      emit(regular);
      // A blank line marks where the add/drop block starts so the two groups are
      // never read as one continuous, unordered roster.
      if (addDrop.length > 0) {
        rows.push(null);
        emit(addDrop);
      }

      const workbook = buildXlsxWorkbook({
        sheetName: `${classroom.className || 'Class'} Roster`,
        columns: [
          { width: rollW },
          { width: nameHalf },
          { width: nameHalf },
        ],
        rows,
      });
      downloadXlsx(`${classroom.className}_Roster.xlsx`, workbook);
      showToast('Blank roster downloaded.');
    } catch (err) {
      console.error(err);
      showToast('Failed to generate blank roster.', 'error');
    }
  };

  const handleDownloadExcelReport = (mode = 'final') => {
    try {
      const rankings = classAnalytics?.rankings || [];
      if (rankings.length === 0) {
        showToast('No student ranking data available to export.', 'error');
        return;
      }

      // Every configured sessional activity gets columns, not just quizzes and
      // assignments - a room can configure any set, and the sheet previously
      // omitted everything else a teacher had added.
      const activityItems = sessionalActivitiesList.map(act => ({
        category: act.category,
        weight: Number(act.allocatedMarks) || 0,
        items: sortActivitiesAscending(getItemsForCategory(act.category))
      }));

      const sWeight = Number(classroom.gradingScheme?.sessionalWeight) || 25;
      const mWeight = Number(classroom.gradingScheme?.midsWeight) || 35;
      const fWeight = Number(classroom.gradingScheme?.finalsWeight) || 40;

      // ---- column sets per export mode -----------------------------------
      // "final" is the deep sheet: every configured activity, item, weighted
      // column and exam. "current" keeps only the activities that actually have
      // marks entered, so a half-finished term does not export a wall of empty
      // zeros. "roster" is handled by handleDownloadBlankRoster above.
      const enteredCats = new Set();
      rankings.forEach((r) => {
        const doc = r.marksDoc || r;
        activityItems.forEach(({ category }) => {
          const entries = getEntriesForCategory(doc, category);
          if (entries.length > 0) enteredCats.add(category);
        });
      });
      const includeActivity = (category) => mode !== 'current' || enteredCats.has(category);
      const shownActivities = activityItems.filter((a) => includeActivity(a.category));

      // In "current" mode drop the whole exam block until an exam has been set,
      // so the sheet shows the sessional work that actually exists.
      const anyExamEntered = rankings.some((r) => {
        const doc = r.marksDoc || r;
        return !!(doc.mids?.obtainedMarks || doc.finals?.obtainedMarks);
      });
      const includeExams = mode !== 'current' || anyExamEntered;

      // Recompute headers and rows against the filtered activity list.
      const shownHeaders = [];
      shownHeaders.push('Roll Number', 'Student Name');
      shownActivities.forEach(({ category, items }) => {
        items.forEach(item => shownHeaders.push(`${category} - ${item.title} (${item.totalMarks})`));
      });
      shownHeaders.push('');
      shownActivities.forEach(({ category, weight }) => {
        shownHeaders.push(`${category} %`, `${category} Marks (wt ${weight} of ${sWeight})`, `${category} Wt`);
      });
      shownHeaders.push('');
      shownHeaders.push('Sessional %', `Sessional Marks (of ${sWeight})`);
      shownHeaders.push('');
      if (includeExams) {
        shownHeaders.push('Mids %', `Mids Marks (wt ${mWeight} of 100)`, 'Finals %', `Finals Marks (wt ${fWeight} of 100)`);
      }
      shownHeaders.push('');
      shownHeaders.push('Overall %', 'Total Obtained (of 100)', 'Grade', 'Grade Point');

      const totalColumns = shownHeaders.length + 1;
      const xlsxRows = [shownHeaders.map((header) => (
        header === 'Student Name'
          ? { value: header, style: 'header', colSpan: 2 }
          : { value: header, style: 'header' }
      ))];
      let hasBypassedRows = false;
      let hasAbsentRows = false;

      // Regular students first in ascending roll order, then add/drop students
      // behind a blank separator line, so the two groups are never mixed up.
      const getStudentId = (s) => s?.rollNo || s?.registrationNo || '';
      const { regular, addDrop } = partitionRoster(rankings, classroom.sectionPrefix, (r) => getStudentId(r.student));
      const widths = computeXlsxWidths(
        [...regular, ...addDrop].map((r) => r.student || {}),
        getStudentId
      );

      // The server's currentMarks.components already carries each configured
      // activity's authoritative percentage (mean of evaluations, viva/ref/absent
      // applied), so the export reads that rather than re-deriving its own number.
      // Fall back to the same helper the leaderboard uses only for older payloads.
      const serverComponentPct = (r, doc, category) => {
        const { key } = resolveMarkCategory(category);
        const components = r.currentMarks?.components || [];
        const normLabel = (v) => String(v || '').trim().toLowerCase();
        const component = components.find((c) => (
          (key && c?.key && String(c.key).toLowerCase() === String(key).toLowerCase()) ||
          normLabel(c?.label) === normLabel(category)
        ));
        if (component && component.percentage !== undefined && component.percentage !== null && Number.isFinite(Number(component.percentage))) {
          return Number(component.percentage);
        }
        return key ? Number(computeCategoryPercentage(doc, key)) || 0 : 0;
      };

      const emitRows = (list) => {
        list.forEach((r) => {
          const student = r.student || {};
          const marksDoc = r.marksDoc || r;
          const row = [
            { value: student.rollNo || 'N/A', style: 'text' },
            { value: student.name || 'Unknown', style: 'name', colSpan: 2 },
          ];

          const activityPcts = {};
          shownActivities.forEach(({ category, items }) => {
            const entries = getEntriesForCategory(marksDoc, category);
            // The category percentage covers every entry in that category, not just
            // the ones with columns, so it must match what the app reports.
            activityPcts[category] = serverComponentPct(r, marksDoc, category);

            items.forEach(item => {
              const match = entries.find(
                e => e?.title?.trim().toLowerCase() === item.title?.trim().toLowerCase()
              );
              if (!match) { row.push({ value: '', style: 'center' }); return; }
              const hasMark = match.obtainedMarks !== undefined
                && match.obtainedMarks !== null
                && String(match.obtainedMarks).trim() !== '';
              if (match.isBypassed) {
                hasBypassedRows = true;
                // Whole-cell yellow fill marks the bypass; actual mark stays visible.
                row.push({ value: hasMark ? effectiveMarks(match) : '', style: 'bypass' });
                return;
              }
              if (match.isAbsent) {
                hasAbsentRows = true;
                // Absent marks show as 0 in a light red cell rather than text.
                row.push({ value: 0, style: 'absent' });
                return;
              }
              // effectiveMarks applies the viva multiplier, honours the final
              // figure stored on referenced rows, and otherwise returns the raw
              // score - so every exported cell matches the grade calculation.
              row.push({
                value: hasMark ? effectiveMarks(match) : '',
                style: 'center',
              });
            });
          });

          row.push({ value: '', style: 'center' });

          shownActivities.forEach(({ category, weight }) => {
            row.push({ value: `${Number(activityPcts[category] || 0).toFixed(2)}%`, style: 'center' });
            row.push({ value: marksFromPct(activityPcts[category], weight).toFixed(2), style: 'center' });
            row.push({ value: weight, style: 'center' });
          });

          row.push({ value: '', style: 'center' });

          const sessPct = Number(r.sessionalPercentage || 0);
          row.push({ value: `${sessPct.toFixed(2)}%`, style: 'center' });
          row.push({ value: marksFromPct(sessPct, sWeight).toFixed(2), style: 'center' });

          row.push({ value: '', style: 'center' });

          if (includeExams) {
            const midsMatch = marksDoc.mids || r.mids;
            const finalsMatch = marksDoc.finals || r.finals;

            // Server-authoritative exam percentages (viva/ref/absent/bypass
            // handled by computeClassroomSolidMarks), with the previous formula
            // only as a fallback for an older payload.
            const examPct = (match, serverPct) => {
              if (serverPct !== undefined && serverPct !== null && Number.isFinite(Number(serverPct))) {
                return Number(serverPct);
              }
              return match && !match.isBypassed && Number(match.totalMarks) > 0
                ? (match.isAbsent ? 0 : (effectiveMarks(match) / Number(match.totalMarks)) * 100)
                : 0;
            };
            const midsPct = examPct(midsMatch, r.midsPercentage);
            const finalsPct = examPct(finalsMatch, r.finalsPercentage);

            row.push({ value: `${Number(midsPct).toFixed(2)}%`, style: 'center' });
            row.push({ value: marksFromPct(midsPct, mWeight).toFixed(2), style: 'center' });
            row.push({ value: `${Number(finalsPct).toFixed(2)}%`, style: 'center' });
            row.push({ value: marksFromPct(finalsPct, fWeight).toFixed(2), style: 'center' });
          }

          row.push({ value: '', style: 'center' });

          const overallPct = Number(r.overallPercentage || 0);
          const { grade, gradePoint } = gradeForRow(r, overallPct);
          row.push({ value: `${overallPct.toFixed(2)}%`, style: 'center' });
          // A course is worth a fixed 100 solid marks, so the total obtained is the
          // overall percentage resolved against 100.
          row.push({ value: Number(r.overallMarks ?? overallPct).toFixed(2), style: 'center' });
          row.push({ value: grade, style: 'center' });
          row.push({ value: gradePoint.toFixed(2), style: 'center' });

          xlsxRows.push({
            cells: row,
            height: estimateTextRowHeight(student.name || '', widths.nameTotal),
          });
        });
      };

      emitRows(regular);
      if (addDrop.length > 0) {
        xlsxRows.push(null);
        emitRows(addDrop);
      }
      if (hasBypassedRows || hasAbsentRows) {
        const legendParts = [];
        if (hasBypassedRows) {
          legendParts.push('Yellow cells are bypassed for that student (excluded from totals; actual marks retained).');
        }
        if (hasAbsentRows) {
          legendParts.push('Light red cells are absent (shown as 0).');
        }
        xlsxRows.push(null);
        xlsxRows.push([{
          value: `Legend: ${legendParts.join(' ')}`,
          style: 'legend',
          colSpan: totalColumns,
        }]);
      }

      const columns = [
        { width: widths.roll },
        { width: widths.nameHalf },
        { width: widths.nameHalf },
        ...shownHeaders.slice(2).map((header) => {
          if (header === '') return { width: 3 };
          if (header === 'Grade') return { width: 9 };
          if (header === 'Grade Point') return { width: 11 };
          return { width: 16 };
        }),
      ];
      const workbook = buildXlsxWorkbook({
        sheetName: `${classroom.className || 'Class'} Result`,
        columns,
        rows: xlsxRows,
      });
      downloadXlsx(`${classroom.className}_Marks_Report.xlsx`, workbook);
      showToast('Excel report downloaded successfully!');
    } catch (err) {
      console.error(err);
      showToast('Failed to generate export report.', 'error');
    }
  };

  const handleUpdateClassSettings = async (e) => {
    e.preventDefault();
    setUpdatingSettings(true);
    setSettingsError('');
    try {
      const sW = Number(editSessionalWeight) || 0;
      const mW = Number(editMidsWeight) || 0;
      const fW = Number(editFinalsWeight) || 0;

      if (sW + mW + fW !== 100) {
        throw new Error(`Grading weights must total exactly 100% (Current: ${sW + mW + fW}%)`);
      }

      const totalSessionalAllocated = editSessionalActivities.reduce((acc, curr) => acc + (Number(curr.allocatedMarks) || 0), 0);
      if (totalSessionalAllocated > sW) {
        throw new Error(`Total sessional activities marks (${totalSessionalAllocated}) cannot exceed Sessional Weight (${sW}%)!`);
      }

      await API.patch(`/classrooms/${classroomId}/settings`, {
        className: editClassName.trim(),
        sectionPrefix: editSectionPrefix.trim().toUpperCase(),
        maxCapacity: Number(editMaxCapacity),
        placeholderTeacherName: editPlaceholderTeacher.trim(),
        colorKey: editColorKey,
        gradingScheme: {
          sessionalWeight: sW,
          midsWeight: mW,
          finalsWeight: fW
        },
        sessionalActivities: editSessionalActivities.map(a => ({
          category: a.category.trim(),
          allocatedMarks: Number(a.allocatedMarks) || 0
        }))
      });
      showToast('Classroom settings & weights updated successfully!');
      setSettingsError('');
      setIsSettingsModalOpen(false);
      fetchClassroomData();
    } catch (err) {
      const message = err.response?.data?.message || err.message || 'Failed to update classroom settings.';
      setSettingsError(message);
      showToast(message, 'error');
    } finally {
      setUpdatingSettings(false);
    }
  };

  const handleLookupStudentForAddDrop = async (e) => {
    e.preventDefault();
    if (!addDropInput.trim()) return;

    setLookingUpStudent(true);
    setLookupTargetStudent(null);
    setAddStudentError('');

    try {
      const res = await API.post(`/classrooms/${classroomId}/lookup-student`, { rollInput: addDropInput.trim() });
      setLookupTargetStudent(res.data?.data?.student || res.data?.student);
    } catch (err) {
      setAddStudentError(err.response?.data?.message || 'Student record not found.');
    } finally {
      setLookingUpStudent(false);
    }
  };

  const handleAddStudentSubmit = async (e) => {
    e.preventDefault();
    setAddingStudent(true);
    setAddStudentError('');

    try {
      if (addModeType === 'suffix') {
        const suffixes = suffixInput.split(/[\n,]+/).map(s => s.trim()).filter(Boolean);
        if (suffixes.length === 0) throw new Error('Please enter at least one roll number suffix.');
        await API.post(`/classrooms/${classroomId}/add-students-by-suffix`, { rollSuffixes: suffixes });
        showToast(`Successfully enrolled ${suffixes.length} students via suffix list!`);
      } else if (addModeType === 'range') {
        const start = parseInt(bulkStart, 10);
        const end = parseInt(bulkEnd, 10);
        if (isNaN(start) || isNaN(end) || start > end) throw new Error('Please specify a valid numeric range.');
        await API.post(`/classrooms/add-bulk-range`, { classroomId, startRoll: start, endRoll: end });
        showToast(`Bulk range from ${start} to ${end} enrolled!`);
      } else if (addModeType === 'addDrop') {
        if (!lookupTargetStudent) throw new Error('Please lookup and verify the student first.');
        await API.post(`/classrooms/add-student-by-roll`, { classroomId, rollInput: lookupTargetStudent.rollNo || addDropInput.trim() });
        showToast(`Student ${lookupTargetStudent.name} enrolled successfully!`);
      } else if (addModeType === 'autoDetect') {
        if (selectedAutoStudentIds.length === 0) throw new Error('Please select at least one student to approve.');
        await API.post(`/classrooms/${classroomId}/bulk-approve-students`, { studentIds: selectedAutoStudentIds });
        showToast(`Successfully approved and added ${selectedAutoStudentIds.length} students!`);
      }

      setIsAddStudentModalOpen(false);
      setSuffixInput('');
      setBulkStart('');
      setBulkEnd('');
      setAddDropInput('');
      setLookupTargetStudent(null);
      setSelectedAutoStudentIds([]);
      fetchClassroomData();
    } catch (err) {
      setAddStudentError(err.response?.data?.message || err.message || 'Failed to process enrollment.');
    } finally {
      setAddingStudent(false);
    }
  };

  const handleRemoveStudent = async (studentId, studentName) => {
    const confirmed = await confirmDialog({
      title: 'Remove student?',
      message: `${studentName || 'This student'} will be removed from this classroom.`,
      confirmLabel: 'Remove student',
      cancelLabel: 'Cancel',
      tone: 'danger',
    });
    if (!confirmed) return;
    try {
      await API.delete(`/classrooms/${classroomId}/students/${studentId}`);
      showToast('Student removed successfully!');
      fetchClassroomData();
    } catch (err) {
      showToast(err.response?.data?.message || 'Failed to remove student.', 'error');
    }
  };

  const handleStaffResetStudentPassword = async (studentUserId, studentName) => {
    const newPassword = prompt(`Enter new temporary password for ${studentName}:`);
    if (!newPassword || newPassword.trim().length < 6) {
      if (newPassword !== null) {
        await alertDialog({
          title: 'Password too short',
          message: 'Password must be at least 6 characters long.',
          tone: 'warning',
        });
      }
      return;
    }

    try {
      await API.patch('/auth/reset-student-password-staff', { 
        studentId: studentUserId, 
        userId: studentUserId, 
        newPassword: newPassword.trim() 
      });
      showToast(`Password successfully updated for ${studentName}!`);
    } catch (err) {
      showToast(err.response?.data?.message || 'Failed to reset password.', 'error');
    }
  };

  const handleDeleteClassroomSubmit = async (e) => {
    e.preventDefault();
    if (deleteInputName.trim() !== classroom.className.trim()) return;

    setDeletingClass(true);
    setDeleteError('');

    try {
      await API.delete(`/classrooms/${classroomId}`);
      clearCacheByPrefix('dashboard:courses:');
      navigate('/', { replace: true });
    } catch (err) {
      setDeleteError(err.response?.data?.message || 'Failed to delete classroom.');
      setDeletingClass(false);
    }
  };

  const handleLookupTa = async (e) => {
    e.preventDefault();
    setTaSearching(true);
    setTaLookupResult(null);
    try {
      const res = await API.post(`/classrooms/${classroomId}/lookup-ta`, { rollNo: taRollNo.trim().toUpperCase() });
      setTaLookupResult(res.data.data);
    } catch (err) {
      setTaLookupResult({ status: 'not_found', message: err.response?.data?.message || 'User account not found.' });
    } finally {
      setTaSearching(false);
    }
  };

  const handleConfirmAddTa = async (userId) => {
    try {
      await API.post(`/classrooms/${classroomId}/add-ta`, { userId });
      showToast('TA assigned successfully!');
      setIsTaModalOpen(false);
      setTaRollNo('');
      setTaLookupResult(null);
      fetchClassroomData();
    } catch (err) {
      showToast(err.response?.data?.message || 'Failed to assign TA.', 'error');
    }
  };

  const handleLookupTeacher = async (e) => {
    e.preventDefault();
    setTeacherSearching(true);
    setTeacherLookupResult(null);
    try {
      const res = await API.post(`/classrooms/${classroomId}/lookup-teacher`, { rollNo: teacherRollNo.trim() });
      setTeacherLookupResult(res.data.data);
    } catch (err) {
      setTeacherLookupResult({ status: 'not_found', message: err.response?.data?.message || 'Teacher account not found.' });
    } finally {
      setTeacherSearching(false);
    }
  };

  const handleConfirmAssignTeacher = async (teacherId) => {
    try {
      await API.patch(`/classrooms/assign-teacher`, { classroomId, teacherId });
      showToast('Teacher assigned successfully!');
      setIsAssignTeacherModalOpen(false);
      setTeacherRollNo('');
      setTeacherLookupResult(null);
      fetchClassroomData();
    } catch (err) {
      showToast(err.response?.data?.message || 'Failed to assign teacher.', 'error');
    }
  };

  if (loading) {
    return <LoadingScreen tone="classroom" status="Syncing classroom workspace…" />;
  }

  if (error || !classroom) {
    return (
      <div className="lm-canvas lm-acc-classroom min-h-dvh overflow-x-hidden flex flex-col items-center justify-center p-4">
        <div className="lm-ambient" />
        <div className="lm-topline" />
        <div className="bg-red-950/60 border border-red-500/40 rounded-3xl p-5 sm:p-6 text-center max-w-sm w-full space-y-4 shadow-lift">
          <ExclamationTriangleIcon className="w-8 h-8 mx-auto text-red-300" />
          <h2 className="font-extrabold text-sm sm:text-base text-slate-100">Connection Error</h2>
          <p className="text-xs text-slate-300 break-words">{error || 'Classroom does not exist.'}</p>
          <button type="button" onClick={() => goBack('/')} className="lm-btn w-full">Dashboard</button>
        </div>
      </div>
    );
  }

  const activeStudents = (classroom.students || [])
    .filter(s => s && (s._id || s.name))
    .sort((a, b) => {
      const prefix = (classroom.sectionPrefix || '').toUpperCase();
      const ra = String(a.rollNo || '').toUpperCase();
      const rb = String(b.rollNo || '').toUpperCase();
      const pa = ra.startsWith(prefix);
      const pb = rb.startsWith(prefix);
      if (pa !== pb) return pb ? 0 : -1;
      if (pa && pb) {
        const da = parseInt((ra.replace(/\D/g, '') || '').slice(-3), 10) || 99999;
        const db = parseInt((rb.replace(/\D/g, '') || '').slice(-3), 10) || 99999;
        return da - db;
      }
      return ra.localeCompare(rb);
    });
  const totalStudentsCount = activeStudents.length;
  const reversedNotices = [...(classroom.notices || [])].reverse();
  const latestNotice = reversedNotices[0];

  const sessionalActivitiesList = (classroom.sessionalActivities && classroom.sessionalActivities.length > 0)
    ? classroom.sessionalActivities
    : [{ category: 'Quizzes', allocatedMarks: 10 }, { category: 'Assignments', allocatedMarks: 15 }];

  // Guard against stale or hand-edited `?tab=` values so an unknown or
  // unauthorized tab falls back to Overview instead of rendering a blank page.
  const validRoomTabs = new Set([
    'overview',
    ...(isStaffOrAdmin ? ['leaderboard'] : []),
    ...sessionalActivitiesList.map((a) => String(a.category || '').toLowerCase()),
  ]);
  const resolvedTab = validRoomTabs.has(activeTab) ? activeTab : 'overview';

  // Solid marks the sessional block is worth out of the fixed 100-mark course
  // split. Each activity's allocatedMarks is a slice of THIS number, which is
  // what lets a "10 mark quiz worth 20 raw marks" be expressed as solid marks.
  const sessionalWeightTotal = Number(classroom.gradingScheme?.sessionalWeight) || 25;

  // Resolves a percentage inside a weighted block into the solid marks it
  // contributes. 80% of an activity allocated 10 of 25 sessional marks is 8.
  const marksFromPct = (pct, allocatedMarks) => {
    const w = Number(allocatedMarks) || 0;
    if (w <= 0) return 0;
    return Number(((Number(pct || 0) / 100) * w).toFixed(2));
  };

  // One generic pass over the class marks yields min / max / average for any
  // graded entity. Item cards, exams and whole categories all use it, so the
  // numbers shown to students and staff cannot drift apart.
  const getItemStats = (targetKey, itemTitle) =>
    getItemMarkStats(classAnalytics?.rankings, targetKey, itemTitle);
  const getExamStats = (targetKey) => getExamMarkStats(classAnalytics?.rankings, targetKey);
  const getCategoryStats = (targetKey) => getCategoryMarkStats(classAnalytics?.rankings, targetKey);
  const getComponentStatsFor = (field) => getComponentStats(classAnalytics?.rankings, field);

  const getItemGradedCount = (targetKey, itemTitle, categoryName) => {
    const rankings = classAnalytics?.rankings || [];
    if (rankings.length === 0) return 0;
    let graded = 0;
    const lookup = categoryName || targetKey;

    rankings.forEach(r => {
      const doc = r.marksDoc || r;
      const scores = getEntriesForCategory(doc, lookup);
      const match = scores.find(s => s.title?.trim().toLowerCase() === itemTitle?.trim().toLowerCase());
      
      if (match && ((match.obtainedMarks !== undefined && match.obtainedMarks !== null && !isNaN(match.obtainedMarks)) || match.isAbsent === true)) {
        graded++;
      }
    });
    
    return graded;
  };

  const getStudentRankInfo = () => {
    const rankings = classAnalytics?.rankings || [];
    if (rankings.length === 0 || !user?._id) return { rank: 'N/A', total: activeStudents.length };
    
    const sorted = [...rankings].sort((a, b) => (b.overallPercentage || 0) - (a.overallPercentage || 0));
    const index = sorted.findIndex(r => {
      const studentId = r.student?._id || r.student;
      return studentId?.toString() === user._id?.toString();
    });

    if (index === -1) return { rank: 'Pending', total: activeStudents.length };
    return { rank: `#${index + 1}`, total: rankings.length };
  };

  const calculateCategoryMarksSummary = (catName) => {
    if (!studentMark) return { obtained: 0, total: 0, percent: 0 };
    let obtained = 0;
    let total = 0;
    // Equal weight per evaluation: the category percentage is the mean of each
    // evaluation's percentage, matching computeSessionalBreakdown on the server.
    let percentSum = 0;
    let evaluationCount = 0;

    // Bypassed entries are excluded from both sides, and an absent entry still
    // contributes its possible marks - so this summary always agrees with
    // computeCategoryPercentage and with the backend totals.
    const collect = (item) => {
      if (!item || item.isBypassed) return;
      // VIVA-ADJUSTED, matching computeSessionalBreakdown. Summing raw marks here
      // would make this summary disagree with the student's stored grade.
      const itemTotal = Number(item.totalMarks || 0);
      const itemObtained = item.isAbsent ? 0 : effectiveMarks(item);
      if (!item.isAbsent) obtained += itemObtained;
      total += itemTotal;
      percentSum += itemTotal > 0 ? (itemObtained / itemTotal) * 100 : 0;
      evaluationCount += 1;
    };

    getEntriesForCategory(studentMark, catName).forEach(collect);
    return {
      obtained,
      total,
      percent: evaluationCount > 0 ? percentSum / evaluationCount : 0,
    };
  };

  // Who graded a category for this student. Prefers the last editor, then the
  // original marker, and de-duplicates so a category marked by one teacher does
  // not repeat the same name once per activity.
  const getCategoryMarker = (catName) => {
    if (!studentMark) return '';
    const list = getEntriesForCategory(studentMark, catName);
    const names = [];
    list.forEach(entry => {
      const name = entry?.lastUpdatedByName || entry?.createdByName;
      if (name && !names.includes(name)) names.push(name);
    });
    return withActorRole(names.join(', '), classroom?.tas);
  };

  // Percentage for ONE category only, out of 100 - this is what a leaderboard
  // filtered to that category ranks by, and it must agree with the backend.
  //
  //  - Bypassed ("B") entries are excluded from BOTH sides. They count for
  //    nothing, not as a zero, matching getArrayTotals in markSchema.
  //  - Absent entries still contribute their possible marks. Dropping the
  //    possible side too would silently rescale the category for that student.
  //  - Custom (teacher-defined) activities are not top-level keys on the marks
  //    document; they live in customActivities[].items under the lowercased
  //    category name, so they need their own lookup.
  const computeCategoryPercentage = (marksDoc, catKey) => {
    if (!marksDoc) return 0;
    // Equal weight per evaluation: mean of each evaluation's percentage, matching
    // computeSessionalBreakdown and the server-side category grade.
    let percentSum = 0;
    let count = 0;
    const collect = (item) => {
      if (!item || item.isBypassed) return;
      // VIVA-ADJUSTED, same as getArrayTotals above, so a category-filtered
      // leaderboard ranks by the marks that actually counted.
      const itemTotal = Number(item.totalMarks || 0);
      const itemObtained = item.isAbsent ? 0 : effectiveMarks(item);
      percentSum += itemTotal > 0 ? (itemObtained / itemTotal) * 100 : 0;
      count += 1;
    };

    if (STANDARD_MARK_KEYS.includes(catKey)) {
      const items = marksDoc[catKey];
      if (Array.isArray(items)) {
        items.forEach(collect);
      } else if (items && typeof items === 'object' && items.totalMarks > 0) {
        collect(items);
      }
      return count > 0 ? percentSum / count : 0;
    }

    const customCat = (marksDoc.customActivities || []).find(
      c => c?.categoryName?.trim().toLowerCase() === catKey
    );
    if (customCat && Array.isArray(customCat.items)) {
      customCat.items.forEach(collect);
    }
    return count > 0 ? percentSum / count : 0;
  };

  const getStudentAnalyticsData = () => {
    const rankings = classAnalytics?.rankings || [];
    if (rankings.length === 0 || !user?._id) {
      return {
        overall: '0.00',
        overallMarks: '0.00',
        letterGrade: '',
        gradePoint: 0,
        sessional: '0.00',
        quizzes: '0.00',
        assignments: '0.00',
        mids: '0.00',
        finals: '0.00',
        currentMarks: null
      };
    }
    
    const found = rankings.find(r => {
      const studentId = r.student?._id || r.student;
      return studentId?.toString() === user._id?.toString();
    });

    if (!found) {
      return {
        overall: '0.00',
        overallMarks: '0.00',
        letterGrade: '',
        gradePoint: 0,
        sessional: '0.00',
        quizzes: '0.00',
        assignments: '0.00',
        mids: '0.00',
        finals: '0.00',
        currentMarks: null
      };
    }

    const marksDoc = found.marksDoc || found;
    const overallNum = Number(found.overallPercentage || 0);
    const overallMarksNum = Number(found.overallMarks ?? overallNum ?? 0);
    const letterGrade = found.letterGrade || marksDoc?.letterGrade || '';
    const gradePoint = Number(found.gradePoint ?? marksDoc?.gradePoint ?? 0) || 0;

    return {
      overall: overallNum.toFixed(2),
      // A course is worth a fixed 100 solid marks, so the final marks achieved is
      // the overall percentage resolved against 100.
      overallMarks: overallMarksNum.toFixed(2),
      // Grade letter and grade point come from the server so the card matches the
      // stored transcript. Fall back to the cached doc for older records that were
      // saved before grade points were stored.
      letterGrade,
      gradePoint,
      sessional: Number(found.sessionalPercentage || 0).toFixed(2),
      quizzes: Number(computeCategoryPercentage(marksDoc, 'quizzes')).toFixed(2),
      assignments: Number(computeCategoryPercentage(marksDoc, 'assignments')).toFixed(2),
      mids: Number(computeCategoryPercentage(marksDoc, 'mids')).toFixed(2),
      finals: Number(computeCategoryPercentage(marksDoc, 'finals')).toFixed(2),
      currentMarks: found.currentMarks || {
        obtained: overallMarksNum,
        total: 100,
        percentage: overallNum,
        letterGrade,
        gradePoint,
        gradedObtained: 0,
        gradedTotal: 0,
        gradedPercentage: 0,
        components: []
      }
    };
  };

  const openStudentProfile = (student) => {
    const rankings = classAnalytics?.rankings || [];
    const studentId = student?._id;
    const sorted = [...rankings]
      .slice()
      .sort((a, b) => (b.overallPercentage || 0) - (a.overallPercentage || 0));
    const foundIdx = sorted.findIndex(r => {
      const rid = r.student?._id || r.student;
      return rid?.toString() === studentId?.toString();
    });

    const found = foundIdx >= 0 ? sorted[foundIdx] : null;
    const marksDoc = found?.marksDoc || found || {};

    const studentsInClass = activeStudents.find(s => (s._id || s)?.toString() === studentId?.toString());
    const hasBypassed = Object.values(marksDoc || {}).some(
      (entries) => Array.isArray(entries) && entries.some((e) => e?.isBypassed)
    );
    const profileStudentData = {
      _id: student?._id || studentId,
      name: student?.name || studentsInClass?.name || 'Unknown Student',
      rollNo: student?.rollNo || studentsInClass?.rollNo || 'N/A',
      email: student?.email || studentsInClass?.email || '',
      rank: foundIdx >= 0 ? `#${foundIdx + 1}` : 'Pending',
      overall: Number(found?.overallPercentage || 0).toFixed(2),
      sessional: Number(found?.sessionalPercentage || 0).toFixed(2),
      mids: Number(found?.midsPercentage || 0).toFixed(2),
      finals: Number(found?.finalsPercentage || 0).toFixed(2),
      hasBypassed,
      marksDoc
    };
    setProfileStudent(profileStudentData);
    setIsStudentProfileModalOpen(true);
  };

  // Single source of truth for the leaderboard score, so the table and the sort
  // can never disagree about which number a filter is ranking by.
  const scoreForFilter = (entry, filter) => {
    if (filter === 'overall') return Number(entry.overallPercentage || 0);
    if (filter === 'sessionals') return Number(entry.sessionalPercentage || 0);
    if (filter === 'mids') return Number(entry.midsPercentage || 0);
    if (filter === 'finals') return Number(entry.finalsPercentage || 0);
    return Number(entry.perCategory?.[filter] ?? 0);
  };

  const getSortedLeaderboard = () => {
    const rankings = classAnalytics?.rankings || [];
    if (rankings.length === 0) return [];

    return [...rankings].map(r => {
      const marksDoc = r.marksDoc || r;
      const perCategory = {};
      // The leaderboard filter is a category label ("Quizzes") or a custom
      // activity name, so it must be resolved to where its marks are actually
      // stored before the lookup.
      sessionalActivitiesList.forEach(act => {
        const { key } = resolveMarkCategory(act.category);
        if (key) perCategory[key] = computeCategoryPercentage(marksDoc, key);
      });
      return {
        ...r,
        perCategory,
        // Surfaced in the leaderboard rows so each student's grade point is visible
        // without opening their profile. Server-authoritative, with the stored doc
        // as a fallback for records saved before grade points existed.
        letterGrade: r.letterGrade || marksDoc?.letterGrade || '',
        gradePoint: Number(r.gradePoint ?? marksDoc?.gradePoint ?? 0) || 0,
        computedQuizPct: perCategory.quizzes ?? 0,
        computedAssignmentPct: perCategory.assignments ?? 0
      };
    }).sort((a, b) => scoreForFilter(b, leaderboardFilter) - scoreForFilter(a, leaderboardFilter));
  };

  const getTotalPendingGradingCount = () => {
    let totalItemsCount = 0;
    let totalExpectedGrades = 0;
    let totalGradedSoFar = 0;

    sessionalActivitiesList.forEach(act => {
      const targetKey = resolveMarkCategory(act.category).key;
      const items = getItemsForCategory(act.category);
      totalItemsCount += items.length;
      items.forEach(item => {
        totalGradedSoFar += getItemGradedCount(targetKey, item.title, act.category);
      });
    });

    totalExpectedGrades = totalItemsCount * totalStudentsCount;
    return Math.max(0, totalExpectedGrades - totalGradedSoFar);
  };

  const studentRankInfo = getStudentRankInfo();
  const studentAnalyticsData = getStudentAnalyticsData();

  // A student's breakdown needs every grading category, not just the sessional
  // activities. Mids and Finals are separate categories in the 100-mark split
  // but were never in sessionalActivitiesList, so the breakdown grid rendered
  // overall, sessional and the sessional activities while silently dropping the
  // Mids and Finals the student's grade is partly built from.
const studentBreakdownItems = [
    ...sessionalActivitiesList.map(act => ({
      label: act.category,
      catName: act.category,
      statsKey: resolveMarkCategory(act.category).key,
      // Sessional activities are slices of the sessional block.
      weight: Number(act.allocatedMarks) || 0,
      weightOf: sessionalWeightTotal,
      marksFromPct: true
    })),
    ...((classroom.mids?.totalMarks > 0) ? [{
      label: 'Mids',
      catName: 'Mids',
      statsKey: 'mids',
      // Mids and finals are slices of the whole 100-mark course, not of the
      // sessional block, so they are shown against their own scheme weight.
      weight: Number(classroom.gradingScheme?.midsWeight) || 35,
      weightOf: 100,
      marksFromPct: false
    }] : []),
    ...((classroom.finals?.totalMarks > 0) ? [{
      label: 'Finals',
      catName: 'Finals',
      statsKey: 'finals',
      weight: Number(classroom.gradingScheme?.finalsWeight) || 40,
      weightOf: 100,
      marksFromPct: false
    }] : [])
  ];
  const totalPendingCount = getTotalPendingGradingCount();

  // Deep Class Metrics helpers (staff overview: per-category averages + progress)
  const getCategoryMetric = (catKey) => {
    const list = classAnalytics?.categoryMetrics || [];
    return list.find(m => (m.category || '').toLowerCase() === String(catKey).toLowerCase()) || null;
  };

  const getMetricProgress = (metric) => {
    if (!metric) return { graded: 0, total: totalStudentsCount, pct: '0.0' };
    return {
      graded: metric.gradedCount || 0,
      total: metric.totalCount || totalStudentsCount,
      pct: Number(metric.progressPercentage || 0).toFixed(1),
    };
  };

  const getAvgColor = (pct) => {
    const v = Number(pct) || 0;
    if (v >= 70) return 'text-emerald-400';
    if (v >= 50) return 'text-amber-400';
    return 'text-rose-400';
  };

  const isStudentViewer = user?.role === 'STUDENT' && !isAssignedTa;
  const classOverallAverage = Number(classAnalytics?.classAverages?.overallPercentage ?? 0) || 0;
  const classOverallMarks = Number(classAnalytics?.classAverages?.overallMarks ?? 0) || 0;
  const classAverageGpa = Number(classAnalytics?.classAverages?.averageGradePoint ?? 0) || 0;
  const classEvaluatedCount = classAnalytics?.rankings?.length || 0;
  const classEvaluatedPercent = totalStudentsCount > 0
    ? Math.min(100, Math.round((classEvaluatedCount / totalStudentsCount) * 100))
    : 0;
  const schemeSessional = Number(classroom.gradingScheme?.sessionalWeight) || 25;
  const schemeMids = Number(classroom.gradingScheme?.midsWeight) || 35;
  const schemeFinals = Number(classroom.gradingScheme?.finalsWeight) || 40;
  const schemeTotal = schemeSessional + schemeMids + schemeFinals || 100;

  return (
    <div className="lm-room-page lm-room-theme-classroom lm-canvas lm-acc-classroom relative min-h-dvh overflow-x-hidden flex flex-col px-4 sm:px-6 lg:px-8 py-4 sm:py-5 selection:bg-orange-300 selection:text-slate-950">

      <div className="lm-ambient" />

      {toastMessage && (
        <div className="fixed top-20 sm:top-5 left-1/2 -translate-x-1/2 z-[100] w-full max-w-sm px-4 pointer-events-none">
          <div className={`lm-toast flex items-center gap-3 px-4 py-3 rounded-2xl border ${
            toastType === 'success' ? 'border-emerald-500/40 text-emerald-300' : 'border-red-500/40 text-red-300'
          }`}>
            {toastType === 'success'
              ? <CheckIcon className="w-5 h-5 shrink-0" />
              : <ExclamationTriangleIcon className="w-5 h-5 shrink-0" />}
            <p className="text-xs font-extrabold uppercase tracking-wide text-slate-100 min-w-0 break-words">{toastMessage}</p>
          </div>
        </div>
      )}

      {/* TOP COMMAND BAR */}
      <header className="lm-room-header sticky top-0 z-30 -mx-4 sm:-mx-6 lg:-mx-8 px-4 sm:px-6 lg:px-8 pt-3 sm:pt-4 pb-2.5">
        <div className="w-full max-w-6xl mx-auto flex flex-col gap-2.5">
          <div className="flex items-center gap-2 sm:gap-3 min-w-0">
            <button type="button" onClick={() => goBack('/')} className="lm-btn-ghost shrink-0 !px-3 !py-2" aria-label="Back" title="Back">
              <ArrowLeftIcon className="w-4 h-4" />
              <span className="hidden sm:inline">Back</span>
            </button>
            <span className="lm-room-icon hidden sm:inline-grid">
              <BookOpenIcon className="w-5 h-5" />
            </span>
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1 min-w-0">
                <h1 className="lm-room-title lm-title text-[1.02rem] sm:text-xl leading-tight break-words min-w-0">{classroom.className}</h1>
                <span className="lm-room-pill lm-room-pill-accent shrink-0">
                  <BookOpenIcon className="w-3 h-3" />
                  Class
                </span>
              </div>
              <p className="lm-room-meta mt-0.5 flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
                <span>{classroom.sectionPrefix}</span>
                <span className="sep">•</span>
                <span>{classroom.students?.length || 0} students</span>
                {(classroom.tas?.length || 0) > 0 && (
                  <>
                    <span className="sep">•</span>
                    <span>{classroom.tas.length} TA{classroom.tas.length === 1 ? '' : 's'}</span>
                  </>
                )}
              </p>
            </div>
          </div>

          <ScrollStrip label="Classroom controls" className="px-0.5 lm-strip-wrap-wide">
            {user?.role === 'STUDENT' && !isAssignedTa && (
              <button type="button" onClick={() => setIsComplaintModalOpen(true)} className="lm-btn-ghost shrink-0 border-amber-500/40 text-amber-300 hover:text-amber-200">
                <ExclamationTriangleIcon className="w-4 h-4" />
                Complaints
              </button>
            )}
            {isStaffOrAdmin && (
              <button
                type="button"
                onClick={() => {
                  setIsViewComplaintsModalOpen(true);
                  fetchComplaints();
                }}
                className="lm-btn-ghost shrink-0 border-amber-500/40 text-amber-200 hover:text-amber-100 relative"
              >
                <ChatBubbleLeftRightIcon className="w-4 h-4" />
                Feedback
                {complaintUnreadCount > 0 && (
                  <span className="lm-badge border-amber-400/40 bg-amber-500/20 text-amber-200 font-mono">
                    {complaintUnreadCount}
                  </span>
                )}
              </button>
            )}
            {isStaffOrAdmin && (
              <button
                type="button"
                onClick={openRecheckInbox}
                className="lm-btn-ghost shrink-0 border-rose-500/40 text-rose-200 hover:text-rose-100 relative"
              >
                <ExclamationTriangleIcon className="w-4 h-4" />
                Recheck Requests
                {recheckUnreadCount > 0 && (
                  <span className="lm-badge border-rose-400/40 bg-rose-500/20 text-rose-200 font-mono">
                    {recheckUnreadCount}
                  </span>
                )}
              </button>
            )}
            <button
              type="button"
              onClick={() => navigate(`/classroom/${classroomId}/attendance`)}
              className="lm-btn-ghost shrink-0 border-emerald-500/40 text-emerald-300 hover:text-emerald-100 relative"
            >
              <ClipboardDocumentCheckIcon className="w-4 h-4" />
              Attendance
            </button>
            {isTeacherOrAdmin && (
              <button
                type="button"
                onClick={() => {
                  setAutoBypassCategory(sessionalActivitiesList[0]?.category || '');
                  setAutoBypassCount(1);
                  setIsAutoBypassModalOpen(true);
                }}
                className="lm-btn-ghost shrink-0 border-amber-500/40 text-amber-200 hover:text-amber-100"
              >
                <ShieldCheckIcon className="w-4 h-4" />
                Auto-bypass
              </button>
            )}
            <button type="button" onClick={() => setIsMembersModalOpen(true)} className="lm-btn-ghost shrink-0 border-cyan-500/40 text-cyan-300 hover:text-cyan-200">
              <UserGroupIcon className="w-4 h-4" />
              Roster
            </button>
            {isAdmin && <button type="button" onClick={() => setIsAssignTeacherModalOpen(true)} className="lm-btn-ghost shrink-0 border-purple-500/40 text-purple-300 hover:text-purple-200"><PlusIcon className="w-4 h-4" />Teacher</button>}
            {isTeacherOrAdmin && <button type="button" onClick={() => setIsTaModalOpen(true)} className="lm-btn-ghost shrink-0 text-orange-200 hover:text-orange-100"><PlusIcon className="w-4 h-4" />TA</button>}
            {isStaffOrAdmin && (
              <>
                <button type="button" onClick={() => setIsAddStudentModalOpen(true)} className="lm-btn-ghost shrink-0 text-orange-200 hover:text-orange-100"><PlusIcon className="w-4 h-4" />Student</button>
                <ExportMenu
                  icon={ArrowDownTrayIcon}
                  buttonClassName="lm-btn-ghost border-emerald-500/40 text-emerald-300 hover:text-emerald-200"
                  items={[
                    { key: 'roster', label: 'Blank Roster', hint: 'Names and roll numbers only, no marks', onClick: handleDownloadBlankRoster },
                    { key: 'current', label: 'Current Result', hint: 'Only activities that have marks entered', onClick: () => handleDownloadExcelReport('current') },
                    { key: 'final', label: 'Final Result', hint: 'Every activity and weighted breakdown', onClick: () => handleDownloadExcelReport('final') }
                  ]}
                />
                <button type="button" onClick={() => setIsExcelModalOpen(true)} className="lm-btn-ghost shrink-0 text-orange-200 hover:text-orange-100">
                  <ChartBarIcon className="w-4 h-4" />
                  Upload Sync
                </button>
                <button type="button" onClick={() => setIsItemModalOpen(true)} className="lm-btn shrink-0"><PlusIcon className="w-4 h-4" />Result</button>
                {isStaffOrAdmin && (
                  <button type="button" onClick={() => setIsAssignmentModalOpen(true)} className="lm-btn-ghost shrink-0 border-violet-500/40 text-violet-200 hover:text-violet-100">
                    <ClipboardDocumentListIcon className="w-4 h-4" />
                    Assign Work
                  </button>
                )}
              </>
            )}
            {isTeacherOrAdmin && <button type="button" onClick={() => { setSettingsTab('general'); setSettingsError(''); setIsSettingsModalOpen(true); }} className="lm-btn-ghost shrink-0"><Cog6ToothIcon className="w-4 h-4" />Settings</button>}
            {isAssignedTa && !isTeacherOrAdmin && <button type="button" onClick={() => setIsBypassModalOpen(true)} className="lm-btn-ghost shrink-0"><ShieldCheckIcon className="w-4 h-4" />Bypass Limits</button>}
          </ScrollStrip>
        </div>
      </header>

      <main className="relative z-10 w-full max-w-6xl mx-auto my-5 sm:my-6 space-y-5 sm:space-y-6 flex-grow min-w-0">
        {user?.role === 'STUDENT' && <AssignmentNoticeBar assignments={myAssignments} roomType="CLASSROOM" roomId={classroomId} />}

        {/* NOTICE BOARD SECTION */}
        <section className="lm-panel min-w-0 p-4 sm:p-5 lg:p-6 space-y-4 sm:space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 border-b border-white/[0.08] pb-2.5 sm:pb-3">
            <div className="flex min-w-0 items-center gap-2.5">
              <span className="lm-panel-icon">
                <MegaphoneIcon className="h-4 w-4" />
              </span>
              <div className="min-w-0">
                <p className="lm-panel-eyebrow">Announcements</p>
                <h2 className="lm-panel-title text-sm sm:text-base leading-tight break-words">Notice Board</h2>
              </div>
            </div>
            {classroom.notices?.length > 0 && (
              <button type="button" onClick={() => setShowAllNotices(!showAllNotices)} className="lm-chip ml-auto shrink-0 px-2.5 py-1.5">
                {showAllNotices ? 'Show Latest Only' : `View All (${classroom.notices.length})`}
              </button>
            )}
          </div>

          {isStaffOrAdmin && (
            <form onSubmit={handlePostNotice} className="lm-composer min-w-0 p-3.5 sm:p-4 space-y-3 sm:space-y-4">
              <input type="text" placeholder="Notice Title" value={noticeTitle} onChange={(e) => setNoticeTitle(e.target.value)} required className="lm-field text-sm" />
              <textarea placeholder="Write announcement details..." value={noticeContent} onChange={(e) => setNoticeContent(e.target.value)} required rows="2" className="lm-field min-h-28 resize-y text-sm leading-relaxed" />
              <div className="space-y-2 min-w-0">
                <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-2.5 sm:gap-3">
                  <label className={`inline-flex min-w-0 max-w-full items-center gap-2 rounded-lg border border-white/10 bg-white/[0.035] px-2.5 py-2 text-xs transition-colors ${noticeFiles.length >= MAX_NOTICE_ATTACHMENTS ? 'cursor-not-allowed text-slate-500' : 'cursor-pointer text-slate-300 hover:border-white/20 hover:text-slate-100'}`}>
                    <PaperClipIcon className="w-4 h-4 shrink-0 text-slate-400" />
                    <span className="min-w-0 break-words">
                      {noticeFiles.length > 0
                        ? `${noticeFiles.length}/${MAX_NOTICE_ATTACHMENTS} files attached`
                        : 'Attach up to 10 Images, PDFs, or ZIPs'}
                    </span>
                    <input
                      type="file"
                      multiple
                      onChange={handleNoticeFilesSelected}
                      className="hidden"
                      accept="image/*,.pdf,.zip"
                      disabled={noticeFiles.length >= MAX_NOTICE_ATTACHMENTS}
                    />
                  </label>
                  <button type="submit" disabled={postingNotice} className="lm-btn w-full shrink-0 sm:w-auto">
                    {postingNotice ? 'Publishing...' : 'Publish Notice'}
                  </button>
                </div>
                {noticeFiles.length >= MAX_NOTICE_ATTACHMENTS && (
                  <p className="text-xs text-amber-300">Maximum of {MAX_NOTICE_ATTACHMENTS} files reached. Remove one to add another.</p>
                )}
                {noticeFiles.length > 0 && (
                  <div className="flex flex-wrap gap-2">
                    {noticeFiles.map((file, index) => (
                      <div key={`${file.name}-${file.lastModified}-${index}`} className="relative flex min-w-0 max-w-full items-center gap-2 rounded-xl border border-white/10 bg-white/[0.035] p-1.5 pr-8 sm:max-w-[15rem]">
                        {noticeFilePreviews[index] ? (
                          <img src={noticeFilePreviews[index]} alt={file.name} className="h-10 w-10 shrink-0 rounded-lg bg-slate-950 object-cover sm:h-12 sm:w-12" />
                        ) : (
                          <div className="flex h-10 w-12 shrink-0 items-center justify-center rounded-lg bg-slate-950 sm:h-12 sm:w-12">
                            <FolderIcon className="w-5 h-5 text-slate-500" />
                          </div>
                        )}
                        <p className="min-w-0 truncate text-xs text-slate-300" title={file.name}>{file.name}</p>
                        <button
                          type="button"
                          onClick={() => removeNoticeFile(index)}
                          aria-label={`Remove ${file.name}`}
                          title="Remove"
                          className="absolute right-1 top-1/2 inline-flex h-6 w-6 -translate-y-1/2 items-center justify-center rounded-lg border border-white/10 bg-slate-950/90 text-slate-300 transition-colors hover:border-rose-400/50 hover:text-rose-200"
                        >
                          <XMarkIcon className="w-3 h-3" />
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </form>
          )}

          <div className="space-y-3 sm:space-y-4">
            {!latestNotice ? (
              <div className="lm-inset px-4 py-8 text-center sm:py-10">
                <MegaphoneIcon className="mx-auto h-8 w-8 text-slate-600" />
                <p className="mt-2 text-sm text-slate-400">No announcements posted yet.</p>
              </div>
            ) : showAllNotices ? (
              reversedNotices.map((n) => (
                <NoticeCard
                  key={n._id || `${n.createdAt}-${n.title}`}
                  id={n._id ? `notice-${n._id}` : undefined}
                  notice={n}
                  canManage={canManageNotice(n)}
                  busy={busyNoticeId === (n._id || '')}
                  onEdit={async ({ title, content }) => {
                    setBusyNoticeId(n._id || '');
                    try {
                      await API.patch(`/classrooms/${classroomId}/notices/${n._id}`, { title, content });
                      await fetchClassroomData();
                      showToast('Notice updated.');
                    } catch (err) {
                      showToast(err.response?.data?.message || 'Failed to update notice.', 'error');
                      throw err;
                    } finally {
                      setBusyNoticeId('');
                    }
                  }}
                  onDelete={async () => {
                    const confirmed = await confirmDialog({
                      title: 'Delete this notice?',
                      message: 'This cannot be undone.',
                      confirmLabel: 'Delete notice',
                      cancelLabel: 'Cancel',
                      tone: 'danger',
                    });
                    if (!confirmed) return;
                    setBusyNoticeId(n._id || '');
                    try {
                      await API.delete(`/classrooms/${classroomId}/notices/${n._id}`);
                      await fetchClassroomData();
                      showToast('Notice deleted.');
                    } catch (err) {
                      showToast(err.response?.data?.message || 'Failed to delete notice.', 'error');
                    } finally {
                      setBusyNoticeId('');
                    }
                  }}
                />
              ))
            ) : (
              <NoticeCard
                notice={latestNotice}
                id={latestNotice._id ? `notice-${latestNotice._id}` : undefined}
                compact
                canManage={canManageNotice(latestNotice)}
                busy={busyNoticeId === (latestNotice._id || '')}
                onEdit={async ({ title, content }) => {
                  setBusyNoticeId(latestNotice._id || '');
                  try {
                    await API.patch(`/classrooms/${classroomId}/notices/${latestNotice._id}`, { title, content });
                    await fetchClassroomData();
                    showToast('Notice updated.');
                  } catch (err) {
                    showToast(err.response?.data?.message || 'Failed to update notice.', 'error');
                    throw err;
                  } finally {
                    setBusyNoticeId('');
                  }
                }}
                onDelete={async () => {
                  const confirmed = await confirmDialog({
                    title: 'Delete this notice?',
                    message: 'This cannot be undone.',
                    confirmLabel: 'Delete notice',
                    cancelLabel: 'Cancel',
                    tone: 'danger',
                  });
                  if (!confirmed) return;
                  setBusyNoticeId(latestNotice._id || '');
                  try {
                    await API.delete(`/classrooms/${classroomId}/notices/${latestNotice._id}`);
                    await fetchClassroomData();
                    showToast('Notice deleted.');
                  } catch (err) {
                    showToast(err.response?.data?.message || 'Failed to delete notice.', 'error');
                  } finally {
                    setBusyNoticeId('');
                  }
                }}
              />
            )}
          </div>
        </section>

        {/* NAVIGATION TABS */}
        <div className="lm-tab-dock min-w-0">
          <ScrollStrip label="Classroom sections" className="px-0.5">
            <button type="button" onClick={() => setActiveTab('overview')} aria-pressed={resolvedTab === 'overview'} className={`lm-chip ${resolvedTab === 'overview' ? 'lm-chip-active' : ''}`}>
              <ChartBarIcon className="lm-ico" />
              Overview
            </button>

            {isStaffOrAdmin && (
              <button type="button" onClick={() => setActiveTab('leaderboard')} aria-pressed={resolvedTab === 'leaderboard'} className={`lm-chip ${resolvedTab === 'leaderboard' ? 'lm-chip-active' : ''}`}>
                <TrophyIcon className="lm-ico" />
                Class Leaderboard
              </button>
            )}

            {sessionalActivitiesList.map((act) => {
              const count = getItemsForCategory(act.category).length;
              const isActive = resolvedTab === act.category.toLowerCase();
              return (
                <button type="button" key={act.category} onClick={() => setActiveTab(act.category.toLowerCase())} aria-pressed={isActive} className={`lm-chip ${isActive ? 'lm-chip-active' : ''}`}>
                  <FolderIcon className="lm-ico" />
                  {act.category}
                  <span className={`px-1.5 py-0.5 rounded-full text-[10px] font-mono ${isActive ? 'bg-black/15 text-black' : 'bg-slate-800 text-slate-300'}`}>
                    {count}
                  </span>
                </button>
              );
            })}
          </ScrollStrip>
        </div>

        {resolvedTab === 'overview' && (
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-4 sm:gap-6 items-start">
            <section className="lg:col-span-2 lm-panel min-w-0 p-4 sm:p-6 space-y-5">
              <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                <div className="flex items-start gap-3 min-w-0">
                  <span className="lm-panel-icon shrink-0">
                    <ChartBarIcon className="h-5 w-5" />
                  </span>
                  <div className="min-w-0">
                    <p className="lm-panel-eyebrow">{isStudentViewer ? 'Student Analytics' : 'Class Intelligence'}</p>
                    <h2 className="lm-panel-title text-base sm:text-lg leading-tight break-words">
                      {isStudentViewer ? 'Your Academic Progress & Breakdown' : 'Class Performance Summary & Deep Metrics'}
                    </h2>
                    <p className="mt-1 text-[11px] sm:text-xs leading-relaxed text-slate-400">
                      {isStudentViewer
                        ? 'Weighted progress across sessionals, mids and finals.'
                        : `Cohort metrics across ${sessionalActivitiesList.length} sessional ${sessionalActivitiesList.length === 1 ? 'activity' : 'activities'} · ${classOverallMarks.toFixed(2)}/100 avg marks`}
                    </p>
                  </div>
                </div>
                <span className="lm-room-pill lm-room-pill-accent self-start shrink-0">
                  <ChartBarIcon className="h-3 w-3" />
                  S:{schemeSessional} · M:{schemeMids} · F:{schemeFinals}
                </span>
              </div>

              <div className="lm-subcard p-3.5 sm:p-4 space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="lm-field-label">Grading weightage</span>
                  <span className="font-mono text-[10px] text-slate-500">100-mark course split</span>
                </div>
                <div className="lm-weight-bar" aria-hidden="true">
                  <span className="lm-weight-seg lm-weight-seg-s" style={{ width: `${(schemeSessional / schemeTotal) * 100}%` }} />
                  <span className="lm-weight-seg lm-weight-seg-m" style={{ width: `${(schemeMids / schemeTotal) * 100}%` }} />
                  <span className="lm-weight-seg lm-weight-seg-f" style={{ width: `${(schemeFinals / schemeTotal) * 100}%` }} />
                </div>
                <div className="flex flex-wrap gap-1.5">
                  <span className="lm-profile-legend"><span className="lm-dot lm-dot-s" /><span className="text-slate-300">Sessional</span><strong className="font-mono text-slate-100">{schemeSessional}%</strong></span>
                  <span className="lm-profile-legend"><span className="lm-dot lm-dot-m" /><span className="text-slate-300">Mids</span><strong className="font-mono text-slate-100">{schemeMids}%</strong></span>
                  <span className="lm-profile-legend"><span className="lm-dot lm-dot-f" /><span className="text-slate-300">Finals</span><strong className="font-mono text-slate-100">{schemeFinals}%</strong></span>
                </div>
                {!isStudentViewer && (() => {
                  const sum = editSessionalActivities.reduce((acc, a) => acc + (Number(a.allocatedMarks) || 0), 0);
                  const target = Number(classroom.gradingScheme?.sessionalWeight) || 25;
                  const exact = Math.abs(sum - target) < 0.01;
                  return (
                    <div className="flex flex-wrap items-center justify-between gap-2 border-t border-white/[0.06] pt-2 font-mono text-[10px]">
                      <span className="text-slate-500">Sessional allocation across activities</span>
                      <span className={exact ? 'text-emerald-300' : 'text-amber-300'}>
                        {sum.toFixed(2)} of {target}{exact ? '' : ` (target ${target})`}
                      </span>
                    </div>
                  );
                })()}
              </div>

              {isStudentViewer ? (
                <div className="space-y-4">
                  <CurrentMarksCard roomType="classroom" marks={studentAnalyticsData.currentMarks} />

                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                    <div className="lm-metric lm-metric--amber">
                      <div className="flex items-center justify-between gap-2">
                        <span className="lm-metric-label">Overall Percentage</span>
                        <ChartBarIcon className="w-4 h-4 text-amber-300/80 shrink-0" />
                      </div>
                      <span className="lm-metric-value">{studentAnalyticsData.overall}<small>%</small></span>
                      <div className="lm-metric-extra space-y-1.5">
                        <div className="lm-progress">
                          <span style={{ width: `${Math.max(0, Math.min(100, Number(studentAnalyticsData.overall) || 0))}%` }} />
                        </div>
                        <span className="lm-metric-sub">Overall standing {studentAnalyticsData.overallMarks} / 100</span>
                        <div className="pt-0.5">
                          <GradeBadge grade={studentAnalyticsData.letterGrade} gradePoint={studentAnalyticsData.gradePoint} />
                        </div>
                      </div>
                    </div>
                    <div className="lm-metric lm-metric--blue">
                      <div className="flex items-center justify-between gap-2">
                        <span className="lm-metric-label">Sessional Activity %</span>
                        <FolderIcon className="w-4 h-4 text-sky-300/80 shrink-0" />
                      </div>
                      <span className="lm-metric-value">{studentAnalyticsData.sessional}<small>%</small></span>
                      <div className="lm-metric-extra space-y-1.5">
                        <div className="lm-progress">
                          <span style={{ width: `${Math.max(0, Math.min(100, Number(studentAnalyticsData.sessional) || 0))}%` }} />
                        </div>
                        <span className="lm-metric-sub">Weighted sessional block</span>
                      </div>
                    </div>
                    <div className="lm-metric lm-metric--rose">
                      <div className="flex items-center justify-between gap-2">
                        <span className="lm-metric-label">Class Standing</span>
                        <TrophyIcon className="w-4 h-4 text-rose-300/80 shrink-0" />
                      </div>
                      <span className="lm-metric-value">{studentRankInfo.rank}<small> / {studentRankInfo.total}</small></span>
                      <span className="lm-metric-sub">Ranked by overall percentage</span>
                    </div>
                  </div>

                  <div className="lm-subcard p-3.5 sm:p-4 space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="lm-field-label">Cohort spread · overall percentage</span>
                      <span className="lm-room-pill">{getComponentStatsFor('overallPercentage').count || 0} evaluated</span>
                    </div>
                    <div className="lm-inset p-3">
                      <StatRangeBubbles stats={getComponentStatsFor('overallPercentage')} mode="pct" accent="orange" />
                    </div>
                  </div>

                  <div className="space-y-3">
                    <div className="flex flex-wrap items-end justify-between gap-2">
                      <div>
                        <p className="lm-panel-eyebrow">Category Analytics</p>
                        <h3 className="lm-panel-title text-sm sm:text-base">Your Breakdown Across All Categories</h3>
                      </div>
                      <span className="lm-room-pill">{studentBreakdownItems.length} categories</span>
                    </div>
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                      {studentBreakdownItems.map((item, i) => {
                        const summary = calculateCategoryMarksSummary(item.catName);
                        const classStats = getCategoryStats(item.statsKey);
                        const marker = getCategoryMarker(item.catName);
                        return (
                          <article key={item.label} className="lm-subcard p-3.5 sm:p-4 min-w-0 flex flex-col gap-3">
                            <div className="flex items-start justify-between gap-2.5 min-w-0">
                              <div className="flex items-center gap-2.5 min-w-0">
                                <span className="lm-activity-index">{String(i + 1).padStart(2, '0')}</span>
                                <div className="min-w-0">
                                  <h4 className="text-xs sm:text-sm font-extrabold text-slate-100 uppercase tracking-wide break-words">{item.label}</h4>
                                  <p className="lm-metric-sub !mt-0">Weight {item.weight} of {item.weightOf}</p>
                                </div>
                              </div>
                              <span className="lm-room-pill lm-room-pill-accent shrink-0">{summary.percent.toFixed(2)}%</span>
                            </div>
                            <div className="space-y-1.5">
                              <div className="lm-progress">
                                <span style={{ width: `${Math.max(0, Math.min(100, Number(summary.percent) || 0))}%` }} />
                              </div>
                              <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 font-mono text-[10px] text-slate-400">
                                <span>Score <strong className="text-slate-100">{summary.obtained}/{summary.total}</strong></span>
                                <span className="text-slate-300">
                                  {item.marksFromPct
                                    ? `${marksFromPct(summary.percent, item.weight)}/${item.weight} marks`
                                    : `${marksFromPct(summary.percent, item.weight)}/${item.weight} of 100 marks`}
                                </span>
                              </div>
                            </div>
                            <div className="lm-inset p-2.5 space-y-2 mt-auto">
                              <div className="flex items-center justify-between gap-2">
                                <span className="lm-field-label">Class min / avg / max</span>
                                <span className="font-mono text-[10px] text-slate-500">{classStats.count > 0 ? `${classStats.count} graded` : 'No grades yet'}</span>
                              </div>
                              <StatRangeBubbles stats={classStats} mode="marks" total={classStats.total} accent="orange" />
                            </div>
                            {marker && (
                              <p className="text-[10px] text-slate-500 break-words">
                                Marked by <span className="text-slate-300 font-semibold">{marker}</span>
                              </p>
                            )}
                          </article>
                        );
                      })}
                    </div>
                  </div>
                </div>
              ) : (
                <div className="space-y-4">
                  <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-3">
                    <div className="lm-metric lm-metric--amber">
                      <div className="flex items-center justify-between gap-2">
                        <span className="lm-metric-label">Overall Class Average</span>
                        <ChartBarIcon className="w-4 h-4 text-amber-300/80 shrink-0" />
                      </div>
                      <span className="lm-metric-value">{classOverallAverage.toFixed(2)}<small>%</small></span>
                      <div className="lm-metric-extra space-y-1.5">
                        <div className="lm-progress">
                          <span style={{ width: `${Math.max(0, Math.min(100, classOverallAverage))}%` }} />
                        </div>
                        <span className="lm-metric-sub">Class avg marks {classOverallMarks.toFixed(2)} / 100</span>
                      </div>
                    </div>
                    <div className="lm-metric lm-metric--cyan">
                      <div className="flex items-center justify-between gap-2">
                        <span className="lm-metric-label">Class Average GPA</span>
                        <SparklesIcon className="w-4 h-4 text-sky-300/80 shrink-0" />
                      </div>
                      <span className="lm-metric-value">{classAverageGpa.toFixed(2)}<small> / 4.00</small></span>
                      <span className="lm-metric-sub">Mean of student grade points</span>
                    </div>
                    <div className="lm-metric lm-metric--emerald">
                      <div className="flex items-center justify-between gap-2">
                        <span className="lm-metric-label">Evaluated Students</span>
                        <UserGroupIcon className="w-4 h-4 text-emerald-300/80 shrink-0" />
                      </div>
                      <span className="lm-metric-value">{classEvaluatedCount}<small> / {totalStudentsCount}</small></span>
                      <div className="lm-metric-extra space-y-1.5">
                        <div className="lm-progress">
                          <span style={{ width: `${classEvaluatedPercent}%` }} />
                        </div>
                        <span className="lm-metric-sub">{classEvaluatedPercent}% of cohort evaluated</span>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => { if (totalPendingCount > 0) openPendingGrades(); }}
                      disabled={totalPendingCount <= 0}
                      className={`lm-metric lm-metric--rose w-full text-left ${totalPendingCount > 0 ? 'cursor-pointer' : 'cursor-default'}`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="lm-metric-label">Pending Grades</span>
                        <ClockIcon className="w-4 h-4 text-rose-300/80 shrink-0" />
                      </div>
                      <span className="lm-metric-value">{totalPendingCount}</span>
                      <span className="lm-metric-sub">{totalPendingCount > 0 ? 'Open pending activities →' : 'All grading up to date'}</span>
                    </button>
                  </div>

                  <div className="grid grid-cols-1 xl:grid-cols-2 gap-3">
                    <div className="lm-subcard p-3.5 sm:p-4 space-y-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="lm-field-label">Cohort spread · overall percentage</span>
                        <span className="lm-room-pill">{classEvaluatedCount} evaluated</span>
                      </div>
                      <div className="lm-inset p-3">
                        <StatRangeBubbles stats={getComponentStatsFor('overallPercentage')} mode="pct" accent="orange" showStudents />
                      </div>
                    </div>
                    <div className="lm-subcard p-3.5 sm:p-4 space-y-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="lm-field-label">Component averages</span>
                        <span className="lm-room-pill">Weighted split</span>
                      </div>
                      <div className="grid grid-cols-1 min-[420px]:grid-cols-3 gap-2">
                        {[
                          { key: 'Sessional', field: 'sessionalPercentage', color: 'text-slate-100', stats: getComponentStatsFor('sessionalPercentage') },
                          { key: 'Mids', field: 'midsPercentage', color: 'text-slate-100', stats: getExamStats('mids') },
                          { key: 'Finals', field: 'finalsPercentage', color: 'text-slate-100', stats: getExamStats('finals') },
                        ].map(c => (
                          <div key={c.key} className="lm-inset p-2.5 space-y-1.5 min-w-0">
                            <span className="lm-field-label whitespace-nowrap">{c.key}</span>
                            <p className={`font-mono font-black text-base leading-none whitespace-nowrap ${c.color}`}>
                              {Number(c.stats.average.pct).toFixed(2)}<small className="ml-0.5 text-xs text-slate-400">%</small>
                            </p>
                            <div className="lm-progress">
                              <span style={{ width: `${Math.max(0, Math.min(100, Number(c.stats.average.pct) || 0))}%` }} />
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                  </div>

                  <div className="space-y-3">
                    <div className="flex flex-wrap items-end justify-between gap-2">
                      <div>
                        <p className="lm-panel-eyebrow">Sessional Analytics</p>
                        <h3 className="lm-panel-title text-sm sm:text-base">Sessional Activities Breakdown</h3>
                      </div>
                      <span className="lm-room-pill">{sessionalActivitiesList.length} activities</span>
                    </div>
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                      {sessionalActivitiesList.map((act, i) => {
                        const catKey = resolveMarkCategory(act.category).key;
                        const metric = getCategoryMetric(catKey);
                        const stats = getCategoryStats(catKey);
                        const avg = stats.average.pct.toFixed(2);
                        const prog = getMetricProgress(metric);
                        const weight = Number(act.allocatedMarks) || 0;
                        const gradedCount = metric ? prog.graded : (stats.count || 0);
                        const progressPct = metric ? Number(prog.pct) || 0 : (stats.count > 0 && totalStudentsCount > 0 ? Math.min(100, (stats.count / totalStudentsCount) * 100) : 0);
                        return (
                          <article key={act.category} className="lm-subcard p-3.5 sm:p-4 min-w-0 flex flex-col gap-3">
                            <div className="flex items-start justify-between gap-2.5 min-w-0">
                              <div className="flex items-center gap-2.5 min-w-0">
                                <span className="lm-activity-index">{String(i + 1).padStart(2, '0')}</span>
                                <div className="min-w-0">
                                  <h4 className="text-xs sm:text-sm font-extrabold text-slate-100 uppercase tracking-wide break-words">{act.category}</h4>
                                  <p className="lm-metric-sub !mt-0">Weight {weight} of {sessionalWeightTotal}</p>
                                </div>
                              </div>
                              <span className={`lm-room-pill lm-room-pill-accent shrink-0 ${getAvgColor(avg)}`}>{avg}%</span>
                            </div>
                            <div className="space-y-1.5">
                              <div className="lm-progress">
                                <span style={{ width: `${Math.max(0, Math.min(100, progressPct))}%` }} />
                              </div>
                              <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 font-mono text-[10px] text-slate-400">
                                <span>{gradedCount}/{metric ? prog.total : totalStudentsCount} graded · {progressPct.toFixed(0)}%</span>
                                <span>Avg <strong className="text-slate-100">{marksFromPct(avg, weight)}</strong> / {weight} marks</span>
                              </div>
                            </div>
                            <div className="lm-inset p-2.5 space-y-2 mt-auto">
                              <div className="flex items-center justify-between gap-2">
                                <span className="lm-field-label">Class min / avg / max</span>
                                <span className="font-mono text-[10px] text-slate-500">{stats.count > 0 ? `${stats.count} graded` : 'No grades yet'}</span>
                              </div>
                              <StatRangeBubbles stats={stats} mode="marks" total={stats.total} accent="orange" showStudents />
                            </div>
                          </article>
                        );
                      })}
                    </div>
                  </div>

                  {['mids', 'finals', 'finalProject'].some(k => getCategoryMetric(k)) && (
                    <div className="space-y-3">
                      <div className="flex flex-wrap items-end justify-between gap-2">
                        <div>
                          <p className="lm-panel-eyebrow">Examination Analytics</p>
                          <h3 className="lm-panel-title text-sm sm:text-base">Mids, Finals &amp; Final Project</h3>
                        </div>
                      </div>
                      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                        {['mids', 'finals', 'finalProject'].map(catKey => {
                          const metric = getCategoryMetric(catKey);
                          if (!metric) return null;
                          const stats = getExamStats(catKey);
                          const avg = stats.average.pct.toFixed(2);
                          const prog = getMetricProgress(metric);
                          return (
                            <article key={catKey} className="lm-subcard p-3.5 sm:p-4 min-w-0 flex flex-col gap-3">
                              <div className="flex items-start justify-between gap-2 min-w-0">
                                <div className="min-w-0">
                                  <h4 className="text-xs sm:text-sm font-extrabold text-slate-100 uppercase tracking-wide break-words">{metric.label}</h4>
                                  <p className="lm-metric-sub !mt-0">{prog.graded}/{prog.total} graded</p>
                                </div>
                                <span className={`lm-room-pill lm-room-pill-accent shrink-0 ${getAvgColor(avg)}`}>{avg}%</span>
                              </div>
                              <div className="lm-progress">
                                <span style={{ width: `${Math.max(0, Math.min(100, Number(prog.pct) || 0))}%` }} />
                              </div>
                              <div className="lm-inset p-2.5 space-y-2 mt-auto">
                                <div className="flex items-center justify-between gap-2">
                                  <span className="lm-field-label">Class min / avg / max</span>
                                  <span className="font-mono text-[10px] text-slate-500">{stats.count > 0 ? `${stats.count} graded` : 'No grades yet'}</span>
                                </div>
                                <StatRangeBubbles stats={stats} mode="marks" total={stats.total} accent="orange" showStudents />
                              </div>
                            </article>
                          );
                        })}
                      </div>
                    </div>
                  )}
                </div>
              )}
            </section>

            {/* COURSE PROFILE BOX */}
            <aside className="lm-profile-card p-4 sm:p-5">
              <div className="lm-profile-banner">
                <span className="lm-profile-avatar">
                  <BuildingOffice2Icon className="h-5 w-5" />
                </span>
                <div className="min-w-0 flex-1">
                  <p className="lm-panel-eyebrow">Course Snapshot</p>
                  <h3 className="lm-panel-title text-sm sm:text-base leading-tight">Course Profile</h3>
                </div>
                <span className="lm-room-pill lm-room-pill-accent shrink-0">
                  {classroom.sectionPrefix}
                </span>
              </div>

              <div className="space-y-2 text-xs">
                <div className="lm-profile-row">
                  <span className="lm-profile-label">Instructor</span>
                  <span className="lm-profile-value">{classroom.teacher?.name || classroom.placeholderTeacherName || 'TBA'}</span>
                </div>
                <div className="lm-profile-row">
                  <span className="lm-profile-label">Enrollment</span>
                  <span className="lm-profile-value font-mono">
                    <strong className="text-slate-100">{totalStudentsCount}</strong>
                    <span className="text-slate-500"> / </span>
                    {classroom.maxCapacity || 50} max
                  </span>
                </div>
                <div className="lm-profile-row lm-profile-grading">
                  <span className="lm-profile-label">Grading Breakdown</span>
                  <div className="lm-weight-bar" aria-hidden="true">
                    <span className="lm-weight-seg lm-weight-seg-s" style={{ width: `${(schemeSessional / schemeTotal) * 100}%` }} />
                    <span className="lm-weight-seg lm-weight-seg-m" style={{ width: `${(schemeMids / schemeTotal) * 100}%` }} />
                    <span className="lm-weight-seg lm-weight-seg-f" style={{ width: `${(schemeFinals / schemeTotal) * 100}%` }} />
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    <span className="lm-profile-legend" title="Sessionals"><span className="lm-dot lm-dot-s" />S: {schemeSessional}%</span>
                    <span className="lm-profile-legend" title="Mids"><span className="lm-dot lm-dot-m" />M: {schemeMids}%</span>
                    <span className="lm-profile-legend" title="Finals"><span className="lm-dot lm-dot-f" />F: {schemeFinals}%</span>
                  </div>
                </div>
                <div className="lm-profile-row">
                  <span className="lm-profile-label">TAs Assigned</span>
                  <span className="lm-profile-value font-mono font-bold text-slate-100">{(classroom.tas || []).length} Active TAs</span>
                </div>
              </div>

              <div className="pt-2 mt-auto">
                <button type="button" onClick={() => setIsMembersModalOpen(true)} className="lm-btn w-full">
                  <UserGroupIcon className="w-4 h-4" />
                  View Full Class Roster
                  <ArrowRightIcon className="w-4 h-4" />
                </button>
              </div>
            </aside>
          </div>
        )}

        {/* STAFF CLASS LEADERBOARD TAB VIEW */}
        {resolvedTab === 'leaderboard' && isStaffOrAdmin && (
          <div className="lm-card p-4 sm:p-6 space-y-5 min-w-0">
            <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 sm:gap-4 border-b border-white/[0.06] pb-4">
              <div className="min-w-0">
                <h3 className="text-sm sm:text-base font-black text-slate-100 uppercase tracking-wider flex items-center gap-2">
                  <TrophyIcon className="w-5 h-5 shrink-0 text-orange-200" />
                  <span className="break-words">Class Leaderboard &amp; Standings</span>
                </h3>
                <p className="text-xs text-slate-400 mt-1">Rankings across all students evaluated in this class.</p>
              </div>

              <div className="lm-scroll-x -mx-4 sm:mx-0 px-4 sm:px-0 w-full sm:w-auto shrink-0">
                <div className="flex items-center gap-1.5 min-w-max">
                  {(() => {
                  // Two configured activities can normalise to the same storage key
                  // ("Quizzes" and "Quiz"), which would render duplicate chips that
                  // rank identically. Keep the first label for each key.
                  const seen = new Set();
                  return [
                    { key: 'overall', label: 'Overall' },
                    { key: 'sessionals', label: 'Sessionals' },
                    ...sessionalActivitiesList.map(act => ({
                      key: resolveMarkCategory(act.category).key,
                      label: act.category
                    })),
                    ...((classroom.mids?.totalMarks > 0) ? [{ key: 'mids', label: 'Mids' }] : []),
                    ...((classroom.finals?.totalMarks > 0) ? [{ key: 'finals', label: 'Finals' }] : []),
                  ].filter(f => f.key && (f.key === 'overall' || f.key === 'sessionals' || !seen.has(f.key) && seen.add(f.key)));
                })().map((filter) => (
                    <button
                      type="button"
                      key={filter.key}
                      onClick={() => setLeaderboardFilter(filter.key)}
                      className={`lm-chip ${leaderboardFilter === filter.key ? 'lm-chip-active' : ''}`}
                    >
                      {filter.label}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            <div className="lm-scroll-x">
              <table className="lm-table">
                <thead>
                  <tr>
                    <th>Rank</th>
                    <th>Roll Number</th>
                    <th>Student Name</th>
                    <th>Grade / GPA</th>
                    <th className="text-right">Score Percentage</th>
                  </tr>
                </thead>
                <tbody>
                  {getSortedLeaderboard().length === 0 ? (
                    <tr>
                      <td colSpan="5" className="text-center py-10 px-4 text-slate-500 italic">No evaluation rankings generated yet. Start grading students to populate leaderboard.</td>
                    </tr>
                  ) : (
                    getSortedLeaderboard().map((entry, idx) => {
                      const studentObj = entry.student || {};
                      const studentName = studentObj.name || 'Unknown Student';
                      const studentRoll = studentObj.rollNo || 'N/A';

                      const currentScore = scoreForFilter(entry, leaderboardFilter);

                      return (
                        <tr key={idx}>
                          <td className="font-mono font-bold whitespace-nowrap">
                            {idx === 0 ? (
                              <span className="lm-rank-badge lm-rank-badge--1"><TrophyIcon className="w-3.5 h-3.5" />#1</span>
                            ) : idx === 1 ? (
                              <span className="lm-rank-badge lm-rank-badge--2"><TrophyIcon className="w-3.5 h-3.5" />#2</span>
                            ) : idx === 2 ? (
                              <span className="lm-rank-badge lm-rank-badge--3"><TrophyIcon className="w-3.5 h-3.5" />#3</span>
                            ) : (
                              <span className="text-slate-400 pl-2">#{idx + 1}</span>
                            )}
                          </td>
                          <td className="font-mono text-orange-200 font-bold break-words">{studentRoll}</td>
                          <td className="text-slate-100 font-medium min-w-0">
                            <div className="flex items-center gap-2">
                              <span className="truncate min-w-0">{studentName}</span>
                              {isStaffOrAdmin && (
                                <button type="button" onClick={() => openStudentProfile(studentObj)} className="lm-btn-ghost px-2 py-1 text-[10px] shrink-0"><EyeIcon className="lm-ico" />Profile</button>
                              )}
                            </div>
                          </td>
                          <td className="whitespace-nowrap">
                            <GradeBadge grade={entry.letterGrade} gradePoint={entry.gradePoint} compact />
                          </td>
                          <td className="font-mono font-extrabold text-emerald-300 text-right">
                            {Number(currentScore || 0).toFixed(2)}%
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {/* SESSIONAL ACTIVITY TABS LISTING */}
        {sessionalActivitiesList.map((act) => {
          const cat = act.category;
          if (resolvedTab !== cat.toLowerCase()) return null;
          const targetKey = resolveMarkCategory(cat).key;
          // The activity cards in the sessional tab are intentionally newest /
          // highest first (Quiz 3, Quiz 2, Quiz 1). Marksheets stay ascending.
          const itemsList = sortActivitiesDescending(getItemsForCategory(cat));

          return (
            <div key={cat} className="lm-card p-4 sm:p-6 space-y-4 min-w-0">
              <div className="flex flex-col gap-3 border-b border-white/[0.07] pb-3.5">
                <div className="flex flex-wrap items-center justify-between gap-2.5">
                  <div className="flex items-center gap-2.5 min-w-0">
                    <span className="inline-grid h-9 w-9 shrink-0 place-items-center rounded-xl border border-orange-300/20 bg-orange-400/10 text-orange-200">
                      <FolderIcon className="w-4 h-4" />
                    </span>
                    <div className="min-w-0">
                      <p className="lm-eyebrow text-[10px]">Activity Portal</p>
                      <h3 className="text-sm sm:text-base font-extrabold text-slate-100 uppercase tracking-wider break-words min-w-0">{cat}</h3>
                    </div>
                  </div>
                  {isStaffOrAdmin && (
                    <button
                      type="button"
                      onClick={() => navigate(`/classroom/${classroomId}/complete/${targetKey}`, {
                        state: { categoryLabel: cat, allocatedMarks: Number(act.allocatedMarks) || 0 }
                      })}
                      className="lm-btn-ghost shrink-0 !px-3.5 !py-2 text-[11px] border-orange-300/30 text-orange-100 hover:text-white"
                    >
                      <RectangleStackIcon className="w-4 h-4" />
                      Complete Marksheet
                    </button>
                  )}
                </div>
                <span className="lm-alloc-note">
                  <span className="lm-alloc-label">Allocated Weight</span>
                  <strong>{Number(act.allocatedMarks) || 0}</strong>
                  <span>of {sessionalWeightTotal} sessional marks</span>
                </span>
              </div>
              {itemsList.length === 0 ? (
                <div className="lm-inset p-6 text-center">
                  <FolderIcon className="w-7 h-7 mx-auto text-slate-600" />
                  <p className="text-slate-400 text-xs italic mt-2">No {cat.toLowerCase()} created yet.</p>
                </div>
              ) : (
                <div className="space-y-4">
                  {itemsList.map((item, idx) => {
                    let studentItemScore = null;
                    if (studentMark) {
                      const rawCat = getEntriesForCategory(studentMark, cat);
                      studentItemScore = rawCat.find(e => e?.title?.trim().toLowerCase() === item.title?.trim().toLowerCase()) || null;
                    }

                    const itemStats = getItemStats(targetKey, item.title);
                    const gradedCount = getItemGradedCount(targetKey, item.title, cat);
                    const ungradedCount = Math.max(0, totalStudentsCount - gradedCount);

                    const rawObtained = studentItemScore?.obtainedMarks ?? 0;
                    const total = Number(item.totalMarks || 10);
                    const hasPhoto = studentItemScore?.file && studentItemScore.file.url;

                    // The adjusted figure is what counts on a viva-gated activity, so
                    // that is what every readout below shows.
                    const obtained = effectiveMarks(studentItemScore);
                    const isVivaGated = !!studentItemScore?.hasViva;
                    // A referenced activity's total is partly borrowed from other
                    // activities, so the student is shown where each slice came from.
                    const refBreakdown = (studentItemScore?.refGradingEnabled && Array.isArray(studentItemScore.refBreakdown))
                      ? studentItemScore.refBreakdown.filter((b) => b && b.itemTitle)
                      : [];
                    // Students only need to know which staff member marked this
                    // result; showing both creator and last editor was confusing.
                    const gradedBy = withActorRole(studentItemScore?.lastUpdatedByName || studentItemScore?.createdByName, classroom?.tas);
                    const studentPercentage = total > 0 ? ((obtained / total) * 100).toFixed(2) : '0.00';

                    return (
                      <div 
                        key={idx} 
                        className={`lm-inset p-4 sm:p-5 space-y-4 transition-all duration-200 hover:-translate-y-px flex flex-col justify-between ${
                          user?.role === 'STUDENT' && studentItemScore?.isBypassed ? 'lm-card-bypassed' : ''
                        }`}
                      >
                        <div className="space-y-3">
                          <div className="flex items-center justify-between gap-3">
                            <div className="min-w-0 flex-1">
                              <div className="flex flex-wrap items-center gap-2">
                                <span className="inline-block h-2.5 w-2.5 shrink-0 rounded-full bg-orange-200 ring-1 ring-inset ring-white/40"></span>
                                <h4 className="min-w-0 break-words text-sm font-bold tracking-tight text-slate-100 sm:text-base">{item.title}</h4>
                                {item.assignmentId && (
                                  <span className="lm-badge border-amber-300/30 bg-amber-300/10 text-amber-200">Assignment</span>
                                )}
                              </div>
                              <p className="mt-1 pl-[1.125rem] text-[11px] text-slate-400">{cat} activity</p>
                            </div>
                            <div className="flex shrink-0 items-center gap-2">
                              {item.assignmentId && isStaffOrAdmin && (
                                <button
                                  type="button"
                                  onClick={() => navigate(`/assignments/${item.assignmentId}`)}
                                  className="lm-btn-ghost !px-2.5 !py-1.5 text-[11px]"
                                >
                                  View Task
                                  <ArrowRightIcon className="h-3.5 w-3.5" />
                                </button>
                              )}
                              <span className="lm-badge font-mono">{total} Marks</span>
                            </div>
                          </div>

                          {user?.role === 'STUDENT' && !isAssignedTa ? (
                            <div className="lm-inset rounded-xl grid grid-cols-1 sm:grid-cols-2 gap-3 p-3.5">
                              <div className="space-y-1 min-w-0">
                                <div>
                                  <span className="text-[10px] sm:text-xs text-slate-400 uppercase block font-bold tracking-wider">Your Score</span>
                                  <span className="font-mono text-emerald-300 font-black text-sm sm:text-base break-words">
                                    {studentItemScore ? (studentItemScore.isAbsent ? 'Marked Absent' : `${obtained} / ${total}`) : 'Pending'}
                                  </span>
                                  {/* Without this a viva-reduced mark looks like a
                                      marking error rather than a deliberate result. */}
                                  {isVivaGated && !studentItemScore?.isAbsent && (
                                    <span className="block text-[9px] sm:text-[10px] text-slate-400 font-normal leading-snug">
                                      {rawObtained} raw × viva {studentItemScore?.vivaMarks}/10
                                    </span>
                                  )}
                                  {!!studentItemScore?.refGradingEnabled && !studentItemScore?.isAbsent && (
                                    <span className="block text-[9px] sm:text-[10px] text-slate-400 font-normal leading-snug">
                                      own {studentItemScore?.ownObtainedMarks ?? 0}/{total}
                                      {refBreakdown.map((b, bi) => (
                                        <span key={bi} className="block">
                                          from {b.itemTitle}: {b.missing ? 'not uploaded yet' : b.bypassed ? (b.bypassedMode === 'original' ? `Bypassed → original ${b.sourceObtained}/${b.sourceTotal}` : b.bypassedMode === 'full' ? 'Bypassed → 100%' : 'Bypassed') : b.absent ? 'Absent' : `${b.sourceObtained}/${b.sourceTotal}`} · {b.weightage}%
                                        </span>
                                      ))}
                                    </span>
                                  )}
                                  {studentItemScore?.isBypassed && (
                                    <span className="block text-[10px] sm:text-[11px] text-emerald-200 font-semibold leading-snug rounded-lg border border-emerald-400/40 bg-emerald-500/10 px-2 py-1.5 mt-1">
                                      The marks of this {cat} activity have been dropped for you and will not count toward your final sessional weightage. Your actual marks ({obtained} / {total}) remain shown above.
                                    </span>
                                  )}
                                  {gradedBy && (
                                    <span className="block text-[9px] sm:text-[10px] text-slate-500 font-normal leading-snug">
                                      Marked by {gradedBy}
                                    </span>
                                  )}
                                </div>
                                <div className="pt-1 border-t border-white/[0.06] space-y-1">
                                  <span className="text-[10px] sm:text-xs text-slate-400 uppercase block font-bold tracking-wider">Class Min / Avg / Max ({total} marks)</span>
                                  <StatRangeBubbles stats={itemStats} mode="marks" total={total} accent="orange" />
                                </div>
                              </div>
                              <div className="text-left sm:text-right space-y-1 min-w-0">
                                <div>
                                  <span className="text-[10px] sm:text-xs text-slate-400 uppercase block font-bold tracking-wider">Your %</span>
                                  <span className="font-mono text-orange-200 font-black text-sm sm:text-base break-words">
                                    {/* Absent is a real 0%, not missing data - showing "N/A" hid a genuine zero.
                                        Bypassed marks stay visible as-is; the notice above explains they are excluded. */}
                                    {studentItemScore
                                       ? `${studentPercentage}%`
                                       : 'Pending'}
                                  </span>
                                </div>
                                <div className="pt-1 border-t border-white/[0.06] space-y-1">
                                  <span className="text-[10px] sm:text-xs text-slate-400 uppercase block font-bold tracking-wider">Class % Min / Avg / Max</span>
                                  <StatRangeBubbles stats={itemStats} mode="pct" accent="orange" />
                                </div>
                              </div>
                            </div>
                          ) : (
                            <div className="lm-inset rounded-xl p-3.5 space-y-2.5 text-xs">
                              <div className="space-y-1">
                                <span className="text-slate-400 font-bold uppercase">Marks Min / Avg / Max ({total})</span>
                                <StatRangeBubbles stats={itemStats} mode="marks" total={total} accent="orange" showStudents />
                              </div>
                              <div className="space-y-1">
                                <span className="text-slate-400 font-bold uppercase">% Min / Avg / Max</span>
                                <StatRangeBubbles stats={itemStats} mode="pct" accent="orange" showStudents />
                              </div>
                              <div className="flex items-center justify-between gap-3">
                                <span className="text-slate-400 font-bold uppercase shrink-0">Grading Progress:</span>
                                <span className="font-mono text-emerald-300 font-bold text-right break-words">{gradedCount} / {totalStudentsCount} Evaluated</span>
                              </div>
                            </div>
                          )}
                        </div>

                        <div className="flex items-center justify-between gap-3 pt-2 border-t border-white/[0.06]">
                          {user?.role === 'STUDENT' && !isAssignedTa ? (
                            <div className="flex w-full flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                              <span className="text-[11px] text-slate-500">Submission status</span>
                              <div className="flex w-full flex-col gap-2 sm:w-auto sm:flex-row">
                                {hasPhoto && (
                                  <button
                                    type="button"
                                    onClick={() => setSelectedActivityItem({ item, targetKey, category: cat, scoreData: studentItemScore })}
                                    className="lm-btn-ghost w-full sm:w-auto !px-3 !py-2 text-[11px]"
                                  >
                                    <CameraIcon className="h-3.5 w-3.5" />
                                    View Photo
                                  </button>
                                )}
                                {studentItemScore && !studentItemScore.isAbsent && !studentItemScore.isBypassed && (
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setRecheckTarget({
                                        category: cat,
                                        categoryLabel: cat,
                                        itemTitle: item.title,
                                      });
                                      setRecheckTitle('');
                                      setRecheckDescription('');
                                      setRecheckAgreed(false);
                                      setIsRecheckModalOpen(true);
                                    }}
                                    className="lm-btn-ghost w-full sm:w-auto !px-3 !py-2 text-[11px] border-rose-300/30 text-rose-200"
                                  >
                                    <ExclamationTriangleIcon className="h-3.5 w-3.5" />
                                    Request Recheck
                                  </button>
                                )}
                                {item.assignmentId && (
                                  <button type="button" onClick={() => navigate(`/assignments/${item.assignmentId}`)} className="lm-btn-ghost w-full sm:w-auto !px-3 !py-2 text-[11px] border-amber-300/30 text-amber-200">
                                    <ArrowRightIcon className="h-3.5 w-3.5" />
                                    Open Task
                                  </button>
                                )}
                                {!hasPhoto && !item.assignmentId && <span className="text-[11px] text-slate-500">No file uploaded</span>}
                              </div>
                            </div>
                          ) : (
                            isStaffOrAdmin && (
                              <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2 w-full">
                                <button
                                  type="button"
                                  onClick={() => handleTabletClick(item, targetKey, cat, false)}
                                  className="lm-btn-ghost flex-1"
                                >
                                  <ArrowRightIcon className="w-4 h-4" />
                                  Marksheet
                                </button>
                                {ungradedCount > 0 ? (
                                  <button
                                    type="button"
                                    onClick={() => handleTabletClick(item, targetKey, cat, true)}
                                    className="lm-btn-ghost flex-1 border-amber-400/35 text-amber-200"
                                  >
                                    <ExclamationTriangleIcon className="w-4 h-4" />
                                    Ungraded ({ungradedCount})
                                  </button>
                                ) : (
                                  <span className="lm-badge flex-1 justify-center py-2 rounded-xl border-emerald-400/25 bg-emerald-400/10 text-emerald-200 font-mono">
                                    <CheckIcon className="w-4 h-4" />
                                    All Graded
                                  </span>
                                )}
                              </div>
                            )
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          );
        })}
      </main>

      {/* MODALS */}

      {/* 1. Roster Modal */}
      {isMembersModalOpen && (
        <div className="lm-scrim">
          <div className="lm-modal lm-modal-wide max-w-3xl p-4 sm:p-6 space-y-4">
            <div className="flex items-start justify-between gap-3">
              <h3 className="text-sm sm:text-base font-extrabold text-orange-200 uppercase break-words">Class Roster &amp; Hierarchy</h3>
              <button type="button" onClick={() => setIsMembersModalOpen(false)} aria-label="Close" title="Close" className="shrink-0 inline-flex h-8 w-8 items-center justify-center rounded-lg text-slate-400 hover:text-slate-100 hover:bg-white/5 transition-colors cursor-pointer">
                <XMarkIcon className="w-4 h-4" />
              </button>
            </div>
            
            <div className="max-h-[55vh] sm:max-h-[60vh] overflow-y-auto space-y-4 pr-1">
              <div className="space-y-1.5">
                <p className="lm-eyebrow text-orange-300">Instructor</p>
                <div className="lm-inset border-orange-400/25 p-3.5 rounded-2xl flex items-center justify-between gap-3 text-xs">
                  <div className="min-w-0">
                    <p className="text-slate-100 font-bold break-words">{classroom.teacher?.name || classroom.placeholderTeacherName || 'TBA'}</p>
                    <p className="font-mono text-orange-200 break-all">{classroom.teacher?.email || 'Primary Instructor'}</p>
                  </div>
                  <span className="lm-badge shrink-0 border-orange-400/25 bg-orange-400/10 text-orange-200">Teacher</span>
                </div>
              </div>

              {(classroom.tas || []).length > 0 && (
                <div className="space-y-1.5">
                  <p className="lm-eyebrow text-rose-300">Teaching Assistants (TAs)</p>
                  {(classroom.tas || []).map((ta, i) => (
                    <div key={i} className="lm-inset border-rose-400/25 p-3.5 rounded-2xl flex items-center justify-between gap-3 text-xs">
                      <div className="min-w-0">
                        <p className="text-slate-100 font-bold break-words">{ta.name || 'TA Member'}</p>
                        <p className="font-mono text-rose-200 break-all">{ta.rollNo || ta.email || 'N/A'}</p>
                      </div>
                      <span className="lm-badge shrink-0 border-rose-400/25 bg-rose-400/10 text-rose-200">TA</span>
                    </div>
                  ))}
                </div>
              )}

              <div className="space-y-1.5">
                <p className="lm-eyebrow">Enrolled Students ({activeStudents.length})</p>
                {activeStudents.map((st, i) => (
                  <div key={i} className="lm-inset p-3.5 rounded-2xl flex flex-col sm:flex-row sm:items-center justify-between gap-2 sm:gap-3 text-xs">
                    <div className="min-w-0">
                      <p className="text-slate-100 font-bold break-words">{st.name}</p>
                      <p className="font-mono text-orange-200 break-all">{st.rollNo}</p>
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5 flex-shrink-0">
                      {isStaffOrAdmin && (
                        <>
                          <button type="button" onClick={() => openStudentProfile(st)} title="View Profile" aria-label="View Profile" className="lm-btn-ghost px-2 py-1.5 text-[10px]"><EyeIcon className="lm-ico" />Profile</button>
                          <button type="button" onClick={() => handleStaffResetStudentPassword(st._id, st.name)} title="Reset Password" aria-label="Reset Password" className="lm-btn-ghost px-2 py-1.5 text-[10px]"><KeyIcon className="lm-ico" />Reset</button>
                          <button type="button" onClick={() => handleRemoveStudent(st._id, st.name)} title="Remove Student" aria-label="Remove Student" className="inline-flex h-8 w-8 items-center justify-center rounded-lg bg-red-950/70 hover:bg-red-900 text-red-300 border border-red-500/40 transition-all cursor-pointer shrink-0">
                            <XMarkIcon className="w-4 h-4" />
                          </button>
                        </>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </div>

            <button type="button" onClick={() => setIsMembersModalOpen(false)} className="lm-btn-ghost w-full py-3">Close Roster</button>
          </div>
        </div>
      )}

      {/* STUDENT PROFILE POPUP */}
      {isStudentProfileModalOpen && profileStudent && (
        <div className="lm-scrim">
          <div className="lm-modal max-w-lg p-4 sm:p-6 space-y-5">
            <div className="flex items-start justify-between gap-3 border-b border-white/[0.06] pb-4">
              <h3 className="text-sm sm:text-base font-extrabold text-orange-200 uppercase flex items-center gap-2">
                <EyeIcon className="w-5 h-5 shrink-0" />
                <span className="break-words">Student Profile</span>
              </h3>
              <button type="button" onClick={() => setIsStudentProfileModalOpen(false)} aria-label="Close" title="Close" className="shrink-0 inline-flex h-8 w-8 items-center justify-center rounded-lg text-slate-400 hover:text-slate-100 hover:bg-white/5 transition-colors cursor-pointer">
                <XMarkIcon className="w-4 h-4" />
              </button>
            </div>

            <div className="flex items-center gap-4">
              <div className="h-14 w-14 shrink-0 rounded-2xl bg-gradient-to-br from-orange-100 via-orange-200 to-orange-400 flex items-center justify-center text-xl font-black text-slate-950 shadow-lift">
                {(profileStudent.name || '?').charAt(0).toUpperCase()}
              </div>
              <div className="min-w-0">
                <h4 className="text-slate-100 font-bold text-base sm:text-lg break-words">{profileStudent.name}</h4>
                <p className="text-slate-400 font-mono text-xs break-words">Roll: <span className="text-orange-200">{profileStudent.rollNo}</span></p>
                {profileStudent.email && <p className="text-slate-500 font-mono text-[10px] break-all">{profileStudent.email}</p>}
              </div>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
              <div className="lm-inset rounded-2xl p-3 text-center">
                <p className="text-[10px] sm:text-xs text-amber-300 uppercase font-bold tracking-wider">Class Rank</p>
                <p className="text-slate-100 font-black text-xl sm:text-2xl font-mono">{profileStudent.rank}</p>
              </div>
              <div className="lm-inset rounded-2xl p-3 text-center">
                <p className="text-[10px] sm:text-xs text-slate-400 uppercase font-bold tracking-wider">Overall</p>
                <p className="text-emerald-300 font-black text-xl sm:text-2xl font-mono">{profileStudent.overall}%</p>
              </div>
              <div className="lm-inset rounded-2xl p-3 text-center">
                <p className="text-[10px] sm:text-xs text-slate-400 uppercase font-bold tracking-wider">Sessional</p>
                <p className="text-orange-200 font-black text-xl sm:text-2xl font-mono">{profileStudent.sessional}%</p>
              </div>
              <div className="lm-inset rounded-2xl p-3 text-center">
                <p className="text-[10px] sm:text-xs text-slate-400 uppercase font-bold tracking-wider">Mids</p>
                <p className="text-sky-300 font-black text-xl sm:text-2xl font-mono">{profileStudent.mids}%</p>
              </div>
            </div>

            <div>
              <h5 className="lm-eyebrow mb-2 flex items-center gap-1.5">
                <PencilSquareIcon className="lm-ico" />
                Marks in All Activities
              </h5>
              {profileStudent.hasBypassed && (
                <p className="mb-2 rounded-lg border border-amber-400/35 bg-amber-500/10 px-2.5 py-1.5 text-[10px] leading-snug text-amber-200">
                  Yellow-highlighted marks are bypassed for this student (actual marks retained, excluded from totals).
                </p>
              )}
              <div className="space-y-3 max-h-[32vh] overflow-y-auto pr-1">
                {sessionalActivitiesList.map((act) => {
                  const itemsList = sortActivitiesAscending(getItemsForCategory(act.category));
                  if (itemsList.length === 0) return null;
                  const mdoc = profileStudent.marksDoc || {};
                  const catScores = getEntriesForCategory(mdoc, act.category);
                  return (
                    <div key={act.category} className="lm-inset rounded-2xl p-3.5 space-y-1.5">
                      <p className="text-[10px] sm:text-xs font-bold uppercase tracking-wider text-orange-200">{act.category}</p>
                      {itemsList.map((item, idx) => {
                        const score = (Array.isArray(catScores) ? catScores : []).find(s => s.title?.trim().toLowerCase() === item.title?.trim().toLowerCase());
                        const obtained = score && !score.isAbsent ? effectiveMarks(score) : null;
                        const isBypassedRow = !!score?.isBypassed;
                        const total = Number(item.totalMarks || 0);
                        // The raw score and the viva are shown alongside the adjusted
                        // figure: without them a reduced mark looks like a marking
                        // mistake rather than the consequence of the student's viva.
                        const vivaNote = score?.hasViva && !score.isAbsent
                          ? ` (${score.obtainedMarks} raw × viva ${score.vivaMarks}/10)`
                          : '';
                        // Referenced rows explain themselves the same way: own marks,
                        // each reference's marks, then the final figure on the right.
                        const refNote = score?.refGradingEnabled && !score.isAbsent
                          ? `own ${score.ownObtainedMarks ?? 0}/${total}${(score.refBreakdown || [])
                              .filter((b) => b.itemTitle)
                              .map((b) => ` · ${b.itemTitle}: ${b.missing ? 'not uploaded' : b.bypassed ? (b.bypassedMode === 'original' ? `B→original ${b.sourceObtained}/${b.sourceTotal}` : b.bypassedMode === 'full' ? 'B→100%' : 'B') : b.absent ? 'absent' : `${b.sourceObtained}/${b.sourceTotal}`} (${b.weightage}%)`)
                              .join('')}`
                          : '';
                        return (
                          <div key={idx} className="flex items-center justify-between gap-3 text-xs">
                            <span className="text-slate-300 min-w-0 break-words">{item.title}</span>
                            <span className={`font-mono font-bold shrink-0 ${isBypassedRow ? 'text-amber-300' : obtained === null ? 'text-slate-600' : score.isAbsent ? 'text-amber-300' : 'text-emerald-300'}`}>
                              {score && score.isAbsent ? 'ABSENT' : obtained === null ? 'Ungraded' : `${obtained} / ${total}`}
                              {isBypassedRow && <span className="block text-[9px] sm:text-[10px] text-amber-300/90 font-normal leading-snug">Bypassed · excluded from totals</span>}
                              {vivaNote && <span className="block text-[9px] sm:text-[10px] text-slate-400 font-normal leading-snug">{vivaNote.trim()}</span>}
                              {refNote && <span className="block text-[9px] sm:text-[10px] text-slate-400 font-normal leading-snug whitespace-normal max-w-[16rem]">{refNote.trim()}</span>}
                            </span>
                          </div>
                        );
                      })}
                    </div>
                  );
                })}
                {profileStudent.finals !== undefined && studentMark && (
                  <div className="lm-inset rounded-2xl p-3.5 space-y-1.5">
                    <p className="text-[10px] sm:text-xs font-bold uppercase tracking-wider text-sky-300">Finals</p>
                    <div className="flex items-center justify-between gap-3 text-xs">
                      <span className="text-slate-300">Final Exam</span>
                      <span className="font-mono font-bold text-emerald-300 shrink-0">{profileStudent.finals}%</span>
                    </div>
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {isAssignmentModalOpen && (
        <AssignmentCreateModal
          roomType="CLASSROOM"
          roomId={classroomId}
          categories={sessionalActivitiesList.map((act) => act.category)}
          onClose={() => setIsAssignmentModalOpen(false)}
          onCreated={(assignment) => {
            setIsAssignmentModalOpen(false);
            navigate(`/assignments/${assignment._id}`);
          }}
        />
      )}

      {/* 2. Create Result Sheet Modal */}
      {isItemModalOpen && (
        <div className="lm-scrim">
          <div className="lm-modal max-w-md p-4 sm:p-6 space-y-5">
            <div className="flex items-start justify-between gap-3">
              <h3 className="text-sm sm:text-base font-extrabold text-orange-200 uppercase break-words">Create Evaluation Item</h3>
              <button type="button" onClick={() => setIsItemModalOpen(false)} aria-label="Close" title="Close" className="shrink-0 inline-flex h-8 w-8 items-center justify-center rounded-lg text-slate-400 hover:text-slate-100 hover:bg-white/5 transition-colors cursor-pointer">
                <XMarkIcon className="w-4 h-4" />
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              <button type="button" onClick={() => setItemCreationMode('all')} className={`lm-chip justify-center whitespace-normal text-center leading-tight py-2.5 ${itemCreationMode === 'all' ? 'lm-chip-active' : ''}`}>Whole Class</button>
              <button type="button" onClick={() => setItemCreationMode('range')} className={`lm-chip justify-center whitespace-normal text-center leading-tight py-2.5 ${itemCreationMode === 'range' ? 'lm-chip-active' : ''}`}>Roll Number Range</button>
            </div>

            <form onSubmit={handleCreateAndOpenSheet} className="space-y-4">
              <div>
                <label className="block lm-eyebrow mb-1.5">Category</label>
                <select value={itemCategory} onChange={(e) => setItemCategory(e.target.value)} className="lm-field uppercase font-mono">
                  {sessionalActivitiesList.map(act => (
                    <option key={act.category} value={act.category}>{act.category}</option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block lm-eyebrow mb-1.5">Item Title</label>
                <input type="text" required placeholder="e.g. Lab Task 1" value={itemTitle} onChange={(e) => setItemTitle(e.target.value)} className="lm-field" />
              </div>
              <div>
                <label className="block lm-eyebrow mb-1.5">Total Marks</label>
                <input type="number" required min="1" value={itemTotalMarks} onChange={(e) => setItemTotalMarks(e.target.value)} className="lm-field font-mono" />
              </div>

              <div className="lm-inset p-3 space-y-2.5">
                <button
                  type="button"
                  role="switch"
                  aria-checked={itemHasViva}
                  onClick={() => setItemHasViva(!itemHasViva)}
                  className="w-full flex items-center justify-between gap-3 text-left cursor-pointer"
                >
                  <span className="text-[10px] sm:text-xs font-bold uppercase text-slate-300">Viva Multiplier</span>
                  <span className={`lm-chip shrink-0 ${itemHasViva ? 'lm-chip-active' : ''}`}>{itemHasViva ? 'On' : 'Off'}</span>
                </button>
                <p className="text-[10px] sm:text-xs text-slate-400 leading-relaxed">
                  {itemHasViva
                    ? 'Each student also gets a viva out of 10. Final marks are the activity marks multiplied by that viva, rounded up.'
                    : 'Off by default. Marks count at face value with no viva multiplier.'}
                </p>
              </div>

              {/* Referenced grading can be set up here; the marksheet keeps its
                  own identical controls for later changes. */}
              <div className="lm-inset p-3 space-y-3">
                <button
                  type="button"
                  role="switch"
                  aria-checked={itemRefGradingEnabled}
                  onClick={() => setItemRefGradingEnabled((v) => !v)}
                  className="w-full flex items-center justify-between gap-3 text-left cursor-pointer"
                >
                  <span className="text-[10px] sm:text-xs font-bold uppercase text-slate-300">
                    Referenced Grading <span className="normal-case tracking-normal text-slate-500 font-medium">({itemOwnWeightage}% own marks)</span>
                  </span>
                  <span className={`lm-chip shrink-0 ${itemRefGradingEnabled ? 'lm-chip-active' : ''}`}>{itemRefGradingEnabled ? 'On' : 'Off'}</span>
                </button>
                <p className="text-[10px] sm:text-xs text-slate-400 leading-relaxed">
                  {itemRefGradingEnabled
                    ? 'Each student also earns a share from other activities. Configure them now, then fine-tune on the marksheet before saving.'
                    : 'Off by default. A student’s own marks count in full.'}
                </p>
                {itemRefGradingEnabled && (
                  <RefGradingPanel
                    rows={itemRefRows}
                    onUpdateRow={updateItemRefRow}
                    onAddRow={addItemRefRow}
                    onRemoveRow={removeItemRefRow}
                    onCheckRow={checkItemRefRow}
                    checking={itemRefChecking}
                    categoryOptions={itemRefCategoryOptions}
                    ownWeightage={itemOwnWeightage}
                    accent="orange"
                  />
                )}
              </div>

              {itemLinkInfo?.linked && itemLinkInfo?.categoryMapping && (
                <div className="lm-inset p-3 space-y-2.5 border-emerald-500/25">
                  <button
                    type="button"
                    role="switch"
                    aria-checked={itemMirrorLinked}
                    onClick={() => setItemMirrorLinked(!itemMirrorLinked)}
                    className="w-full flex items-center justify-between gap-3 text-left cursor-pointer"
                  >
                    <span className="text-[10px] sm:text-xs font-bold uppercase text-slate-300">
                      Add marks in linked {itemLinkInfo.peer?.roomType === 'LABROOM' ? 'labroom' : 'classroom'}
                    </span>
                    <span className={`lm-chip shrink-0 ${itemMirrorLinked ? 'lm-chip-active' : ''}`}>{itemMirrorLinked ? 'On' : 'Off'}</span>
                  </button>
                  <p className="text-[10px] sm:text-xs text-slate-400 leading-relaxed">
                    {itemMirrorLinked
                      ? `“${itemTitle.trim() || 'This activity'}” will also be created in ${itemLinkInfo.peer?.name || 'the linked room'} → ${itemLinkInfo.categoryMapping.label}, and every mark you save here is copied there. Students get one result and one email.`
                      : `This category is linked to ${itemLinkInfo.peer?.name || 'the linked room'} → ${itemLinkInfo.categoryMapping.label}. Turn this on to record the same activity and marks in both rooms.`}
                  </p>
                </div>
              )}

              {itemCreationMode === 'range' && (
                <div className="lm-inset p-3 grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-[10px] sm:text-xs font-bold uppercase text-slate-400 mb-1">Start Suffix</label>
                    <input type="number" required placeholder="1" value={itemStartRoll} onChange={(e) => setItemStartRoll(e.target.value)} className="lm-field px-2.5 py-2 text-xs font-mono" />
                  </div>
                  <div>
                    <label className="block text-[10px] sm:text-xs font-bold uppercase text-slate-400 mb-1">End Suffix</label>
                    <input type="number" required placeholder="25" value={itemEndRoll} onChange={(e) => setItemEndRoll(e.target.value)} className="lm-field px-2.5 py-2 text-xs font-mono" />
                  </div>
                </div>
              )}

              <div className="flex flex-col sm:flex-row gap-3 pt-2">
                <button type="button" onClick={() => setIsItemModalOpen(false)} className="lm-btn-ghost w-full sm:w-1/2 py-3">Cancel</button>
                <button type="submit" disabled={creatingItem} className="lm-btn w-full sm:w-1/2">
                  {creatingItem ? 'Opening...' : 'Open Sheet'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Name clash with the linked room: choose how to resolve it. */}
      {linkConflict && (
        <div className="lm-scrim z-[90]">
          <div className="lm-modal max-w-md p-4 sm:p-6 space-y-4">
            <div className="flex items-start gap-3">
              <ExclamationTriangleIcon className="w-5 h-5 shrink-0 mt-0.5 text-amber-300" />
              <div className="min-w-0">
                <h3 className="text-sm sm:text-base font-extrabold text-amber-200 uppercase">Already in the linked room</h3>
                <p className="mt-1 text-[11px] sm:text-xs text-slate-300 leading-relaxed break-words">
                  <span className="font-semibold text-amber-200">“{linkConflict.peerTitle}”</span> already exists in
                  <span className="font-semibold text-slate-100"> {itemLinkInfo?.peer?.name || 'the linked room'}</span>.
                  Choose how to add this result to both rooms.
                </p>
              </div>
            </div>

            <div className="space-y-2">
              <button
                type="button"
                onClick={() => resolveLinkConflict('rename')}
                disabled={creatingItem}
                className="lm-btn-ghost w-full !py-2.5 text-xs text-left justify-start"
              >
                Add to both, rename the existing one to “{linkConflict.peerTitle} (ref)”
              </button>

              <div className="lm-inset p-3 space-y-2">
                <p className="text-[10px] sm:text-xs font-bold uppercase text-slate-300">Give each room its own name</p>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  <label className="block">
                    <span className="block text-[10px] text-slate-400 mb-1">Classroom name</span>
                    <input
                      type="text"
                      value={conflictClassTitle}
                      onChange={(e) => setConflictClassTitle(e.target.value)}
                      className="lm-field px-2 py-1.5 text-xs"
                    />
                  </label>
                  <label className="block">
                    <span className="block text-[10px] text-slate-400 mb-1">Labroom name</span>
                    <input
                      type="text"
                      value={conflictLabTitle}
                      onChange={(e) => setConflictLabTitle(e.target.value)}
                      className="lm-field px-2 py-1.5 text-xs"
                    />
                  </label>
                </div>
                <button
                  type="button"
                  onClick={() => resolveLinkConflict('custom')}
                  disabled={creatingItem}
                  className="lm-btn w-full !py-2 text-xs"
                >
                  {creatingItem ? 'Adding…' : 'Add to both with these names'}
                </button>
              </div>

              <button
                type="button"
                onClick={() => resolveLinkConflict('change')}
                disabled={creatingItem}
                className="lm-btn-ghost w-full !py-2 text-xs"
              >
                Change this activity's name instead
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 3. Excel Upload Sync Modal */}
      {isExcelModalOpen && (
        <div className="lm-scrim">
          <div className="lm-modal max-w-md p-4 sm:p-6 space-y-5">
            <div className="flex items-start justify-between gap-3">
              <h3 className="text-sm sm:text-base font-extrabold text-orange-200 uppercase flex items-center gap-2 min-w-0">
                <ChartBarIcon className="w-5 h-5 shrink-0" />
                <span className="break-words">Sync Marks via Excel/CSV</span>
              </h3>
              <button type="button" onClick={() => { setIsExcelModalOpen(false); setSyncReport(null); setExcelFile(null); }} aria-label="Close" title="Close" className="shrink-0 inline-flex h-8 w-8 items-center justify-center rounded-lg text-slate-400 hover:text-slate-100 hover:bg-white/5 transition-colors cursor-pointer">
                <XMarkIcon className="w-4 h-4" />
              </button>
            </div>
            
            {syncReport ? (
              <div className="space-y-4">
                <div className="lm-inset border-emerald-500/40 bg-emerald-950/30 p-4 rounded-2xl space-y-2">
                  <p className="text-emerald-300 font-bold text-xs flex items-center gap-1.5">
                    <CheckCircleIcon className="w-4 h-4 shrink-0" />
                    Sync Complete Successfully!
                  </p>
                  <p className="text-xs text-slate-300">Total Rows Processed: <strong className="font-mono text-slate-100">{syncReport.totalProcessed || 0}</strong></p>
                  <p className="text-xs text-slate-300">Successfully Updated: <strong className="font-mono text-emerald-300">{syncReport.updatedCount || 0}</strong></p>
                  {syncReport.errors?.length > 0 && (
                    <p className="text-xs text-amber-300">Warnings/Skipped: {syncReport.errors.length}</p>
                  )}
                </div>
                <button type="button" onClick={() => { setIsExcelModalOpen(false); setSyncReport(null); setExcelFile(null); }} className="lm-btn w-full py-3">Done</button>
              </div>
            ) : (
              <form onSubmit={handleExcelSyncSubmit} className="space-y-4">
                <div>
                  <label className="block lm-eyebrow mb-1.5">Category</label>
                  <select value={excelCategory} onChange={(e) => setExcelCategory(e.target.value)} className="lm-field uppercase font-mono">
                    {sessionalActivitiesList.map(act => (
                      <option key={act.category} value={act.category}>{act.category}</option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block lm-eyebrow mb-1.5">Evaluation Title</label>
                  <input type="text" required placeholder="e.g. Lab Task 1" value={excelTitle} onChange={(e) => setExcelTitle(e.target.value)} className="lm-field" />
                </div>
                <div>
                  <label className="block lm-eyebrow mb-1.5">Total Marks</label>
                  <input type="number" required min="1" value={excelTotalMarks} onChange={(e) => setExcelTotalMarks(e.target.value)} className="lm-field font-mono" />
                </div>
                <div>
                  <label className="block lm-eyebrow mb-1.5">Upload CSV / Excel File</label>
                  <input type="file" required accept=".csv, application/vnd.openxmlformats-officedocument.spreadsheetml.sheet, application/vnd.ms-excel" onChange={(e) => setExcelFile(e.target.files[0])} className="lm-field cursor-pointer file:mr-3 file:rounded-lg file:border-0 file:bg-orange-300 file:px-3 file:py-1.5 file:text-[11px] file:font-bold file:text-slate-950 hover:file:bg-orange-200" />
                  <p className="text-[10px] sm:text-xs text-slate-500 mt-1.5 break-words">File must include columns for Roll Number / Reg ID and Marks Obtained.</p>
                </div>
                <div className="flex flex-col sm:flex-row gap-3 pt-2">
                  <button type="button" onClick={() => setIsExcelModalOpen(false)} className="lm-btn-ghost w-full sm:w-1/2 py-3">Cancel</button>
                  <button type="submit" disabled={syncingExcel} className="lm-btn w-full sm:w-1/2">
                    {syncingExcel ? 'Syncing...' : 'Upload &amp; Sync'}
                  </button>
                </div>
              </form>
            )}
          </div>
        </div>
      )}

      {/* 4. Advanced Add Student Modal */}
      {isAddStudentModalOpen && (
        <div className="lm-scrim">
          <div className="lm-modal max-w-lg p-4 sm:p-6 space-y-5">
            <div className="flex items-start justify-between gap-3">
              <h3 className="text-sm sm:text-base font-extrabold text-slate-100 uppercase break-words">Enroll Students (4 Pathways)</h3>
              <button type="button" onClick={() => { setIsAddStudentModalOpen(false); setLookupTargetStudent(null); }} aria-label="Close" title="Close" className="shrink-0 inline-flex h-8 w-8 items-center justify-center rounded-lg text-slate-400 hover:text-slate-100 hover:bg-white/5 transition-colors cursor-pointer">
                <XMarkIcon className="w-4 h-4" />
              </button>
            </div>

            {addStudentError && <div className="p-3 bg-red-950/70 border border-red-500/60 text-red-200 rounded-xl text-xs break-words">{addStudentError}</div>}
            
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
              <button type="button" onClick={() => setAddModeType('suffix')} className={`lm-chip justify-center whitespace-normal text-center leading-tight py-2.5 ${addModeType === 'suffix' ? 'lm-chip-active' : ''}`}>1. Suffix List</button>
              <button type="button" onClick={() => setAddModeType('range')} className={`lm-chip justify-center whitespace-normal text-center leading-tight py-2.5 ${addModeType === 'range' ? 'lm-chip-active' : ''}`}>2. Range</button>
              <button type="button" onClick={() => setAddModeType('addDrop')} className={`lm-chip justify-center whitespace-normal text-center leading-tight py-2.5 ${addModeType === 'addDrop' ? 'lm-chip-active' : ''}`}>3. Add/Drop</button>
              <button type="button" onClick={() => setAddModeType('autoDetect')} className={`lm-chip justify-center whitespace-normal text-center leading-tight py-2.5 ${addModeType === 'autoDetect' ? 'lm-chip-active' : ''}`}>4. Smart Detect<span className={`px-1.5 py-0.5 rounded-full text-[9px] font-mono ${addModeType === 'autoDetect' ? 'bg-black/25 text-black' : 'bg-slate-700 text-emerald-300'}`}>{availableAutoStudents.filter(s => s.isAlreadyEnrolled).length}</span></button>
            </div>

            <form onSubmit={handleAddStudentSubmit} className="space-y-4">
              {addModeType === 'suffix' && (
                <div className="space-y-2">
                  <label className="block lm-eyebrow">Roll Number Suffixes (Comma or Newline Separated)</label>
                  <textarea 
                    rows="3" 
                    required 
                    placeholder="3, 53, 23, 104" 
                    value={suffixInput} 
                    onChange={(e) => setSuffixInput(e.target.value)} 
                    className="lm-field font-mono resize-none" 
                  />
                  <p className="text-[10px] sm:text-xs text-slate-500 break-words">
                    Automatically prepends course prefix (<span className="font-mono text-orange-200">{classroom?.sectionPrefix}</span>) to short numbers.
                  </p>
                </div>
              )}

              {addModeType === 'range' && (
                <div className="space-y-3">
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label className="block lm-eyebrow mb-1">Start Suffix #</label>
                      <input type="number" required placeholder="1" value={bulkStart} onChange={(e) => setBulkStart(e.target.value)} className="lm-field font-mono" />
                    </div>
                    <div>
                      <label className="block lm-eyebrow mb-1">End Suffix #</label>
                      <input type="number" required placeholder="50" value={bulkEnd} onChange={(e) => setBulkEnd(e.target.value)} className="lm-field font-mono" />
                    </div>
                  </div>
                  <p className="text-[10px] sm:text-xs text-slate-500 break-words">
                    Range iterates from start to end with prefix <span className="font-mono text-orange-200">{classroom?.sectionPrefix}</span>.
                  </p>
                </div>
              )}

              {addModeType === 'addDrop' && (
                <div className="space-y-3">
                  <div className="space-y-1.5">
                    <label className="block lm-eyebrow">Full Roll Number or Registration No</label>
                    <div className="flex flex-col sm:flex-row gap-2">
                      <input 
                        type="text" 
                        placeholder="e.g. BSITF23M025 or 2023123" 
                        value={addDropInput} 
                        onChange={(e) => { setAddDropInput(e.target.value); setLookupTargetStudent(null); }} 
                        className="lm-field flex-1 min-w-0 font-mono uppercase" 
                      />
                      <button 
                        type="button" 
                        onClick={handleLookupStudentForAddDrop} 
                        disabled={lookingUpStudent || !addDropInput.trim()}
                        className="lm-btn-ghost shrink-0 border-orange-400/30 text-orange-200 hover:text-orange-100"
                      >
                        <MagnifyingGlassIcon className="w-4 h-4" />
                        {lookingUpStudent ? 'Searching...' : 'Lookup'}
                      </button>
                    </div>
                  </div>

                  {lookupTargetStudent && (
                    <div className="lm-inset border-emerald-500/40 p-4 rounded-2xl space-y-2 text-xs">
                      <div className="flex items-center justify-between gap-3">
                        <span className="text-slate-400 uppercase shrink-0">Student Name:</span>
                        <strong className="text-slate-100 text-right break-words min-w-0">{lookupTargetStudent.name}</strong>
                      </div>
                      <div className="flex items-center justify-between gap-3">
                        <span className="text-slate-400 uppercase shrink-0">Roll / Reg No:</span>
                        <strong className="font-mono text-orange-200 break-all min-w-0">{lookupTargetStudent.rollNo}</strong>
                      </div>
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="text-slate-400 uppercase">Status:</span>
                        <span className={`lm-badge ${lookupTargetStudent.isAlreadyEnrolled ? 'border-amber-500/40 bg-amber-500/10 text-amber-300' : 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300'}`}>
                          {lookupTargetStudent.isAlreadyEnrolled ? 'Already Enrolled' : lookupTargetStudent.isAddDrop ? 'Add/Drop Senior' : 'Regular Prefix Match'}
                        </span>
                      </div>
                    </div>
                  )}
                </div>
              )}

              {addModeType === 'autoDetect' && (
                <div className="space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <label className="lm-eyebrow">Matching Prefix Students ({availableAutoStudents.length})</label>
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="lm-badge border-emerald-500/40 bg-emerald-500/10 text-emerald-300">
                        <CheckCircleIcon className="lm-ico" />
                        Enrolled <b className="font-mono">{availableAutoStudents.filter(s => s.isAlreadyEnrolled).length}</b>
                      </span>
                      <span className="lm-badge border-orange-400/40 bg-orange-400/10 text-orange-200">
                        <CheckCircleIcon className="lm-ico" />
                        Available <b className="font-mono">{availableAutoStudents.filter(s => !s.isAlreadyEnrolled).length}</b>
                      </span>
                      <button 
                        type="button"
                        onClick={() => setSelectedAutoStudentIds(availableAutoStudents.filter(s => !s.isAlreadyEnrolled).map(s => s._id))}
                        className="lm-btn-ghost text-[10px]"
                      >
                        Select All Unenrolled
                      </button>
                    </div>
                  </div>
                   
                  <div className="lm-inset max-h-56 overflow-y-auto space-y-2 p-2">
                    {loadingAutoStudents ? (
                      <ListModalSkeleton rows={3} showActions={false} status="Scanning database for matching students…" />
                    ) : availableAutoStudents.length === 0 ? (
                      <p className="text-center text-xs text-slate-500 py-4 italic break-words">No matching students found for prefix {classroom?.sectionPrefix}.</p>
                    ) : (
                      [...availableAutoStudents]
                        .sort((a, b) => Number(a.isAlreadyEnrolled) - Number(b.isAlreadyEnrolled))
                        .map(student => (
                        <div key={student._id} className={`flex items-center justify-between gap-2 p-2.5 rounded-xl border text-xs transition-all ${
                          student.isAlreadyEnrolled ? 'bg-slate-900/40 border-white/5 opacity-60 cursor-not-allowed select-none' : 'lm-card-flat hover:border-orange-300/40'
                        }`}>
                          <div className="flex items-center gap-2.5 truncate min-w-0">
                            <input 
                              type="checkbox" 
                              disabled={student.isAlreadyEnrolled}
                              checked={selectedAutoStudentIds.includes(student._id)}
                              onChange={(e) => {
                                if (e.target.checked) {
                                  setSelectedAutoStudentIds([...selectedAutoStudentIds, student._id]);
                                } else {
                                  setSelectedAutoStudentIds(selectedAutoStudentIds.filter(id => id !== student._id));
                                }
                              }}
                              className="rounded accent-orange-300 shrink-0"
                            />
                            <div className="truncate min-w-0">
                              <p className="text-slate-100 font-bold truncate">{student.name}</p>
                              <p className="font-mono text-[10px] text-orange-200">{student.rollNo}</p>
                            </div>
                          </div>
                          <div className="flex items-center gap-2 flex-shrink-0">
                            <span className={`lm-badge ${student.isAlreadyEnrolled ? 'text-slate-400' : 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300'}`}>
                              {student.isAlreadyEnrolled ? 'Enrolled' : 'Available'}
                            </span>
                            {!student.isAlreadyEnrolled && (
                              <button 
                                type="button"
                                disabled={rejectingRoll === student.rollNo}
                                onClick={() => handleToggleRejectStudent(student)}
                                title="Hide from Smart Detect (manual enrollment still available)"
                                aria-label="Hide from Smart Detect (manual enrollment still available)"
                                className="lm-btn-ghost px-2 py-1 text-[10px] border-red-500/40 text-red-300 hover:text-red-200"
                              >
                                {rejectingRoll === student.rollNo ? '…' : <><XMarkIcon className="lm-ico" />Reject</>}
                              </button>
                            )}
                          </div>
                        </div>
                      ))
                    )}
                  </div>

                  {rejectedRolls.length > 0 && (
                    <div className="lm-inset border-red-500/30 p-2.5 rounded-xl space-y-1.5">
                      <p className="text-[10px] sm:text-xs font-bold uppercase tracking-wider text-red-300 flex items-start gap-1.5">
                        <ExclamationTriangleIcon className="lm-ico mt-0.5 shrink-0" />
                        <span>Hidden from Smart Detect ({rejectedRolls.length}) — add these manually if needed</span>
                      </p>
                      <div className="flex flex-wrap gap-1.5">
                        {rejectedRolls.map((roll, i) => (
                          <button 
                            key={i} 
                            type="button" 
                            disabled={rejectingRoll === roll}
                            onClick={() => handleToggleRejectStudent({ _id: 'restore', rollNo: roll })}
                            title="Restore into Smart Detect"
                            className="lm-btn-ghost px-2 py-1 font-mono border-red-500/30 text-red-300 hover:text-red-200"
                          >
                            {rejectingRoll === roll ? '…' : <><ArrowPathIcon className="lm-ico" />{roll}</>}
                          </button>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              )}

              <div className="flex flex-col sm:flex-row gap-3 pt-2">
                <button type="button" onClick={() => setIsAddStudentModalOpen(false)} className="lm-btn-ghost w-full sm:w-1/2 py-3">Cancel</button>
                <button 
                  type="submit" 
                  disabled={addingStudent || (addModeType === 'addDrop' && !lookupTargetStudent)} 
                  className="lm-btn w-full sm:w-1/2"
                >
                  {addingStudent ? 'Processing...' : 'Confirm Enrollment'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}


      {/* 5. Add TA Modal */}
      {isTaModalOpen && (
        <div className="lm-scrim">
          <div className="lm-modal max-w-md p-4 sm:p-6 space-y-4">
            <div className="flex items-start justify-between gap-3">
              <h3 className="text-sm sm:text-base font-extrabold text-orange-200 uppercase break-words">Assign Teaching Assistant</h3>
              <button type="button" onClick={() => setIsTaModalOpen(false)} aria-label="Close" title="Close" className="shrink-0 inline-flex h-8 w-8 items-center justify-center rounded-lg text-slate-400 hover:text-slate-100 hover:bg-white/5 transition-colors cursor-pointer">
                <XMarkIcon className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={handleLookupTa} className="space-y-3">
              <input type="text" required placeholder="Enter student roll number" value={taRollNo} onChange={(e) => setTaRollNo(e.target.value)} className="lm-field font-mono uppercase" />
              <button type="submit" disabled={taSearching} className="lm-btn-ghost w-full py-2.5 border-orange-400/30 text-orange-200 hover:text-orange-100">
                <MagnifyingGlassIcon className="w-4 h-4" />
                {taSearching ? 'Searching...' : 'Lookup Student'}
              </button>
            </form>
            {taLookupResult && (
              <div className="lm-inset p-4 rounded-2xl space-y-3">
                {taLookupResult.status === 'not_found' ? (
                  <p className="text-red-300 text-xs flex items-start gap-1.5 break-words">
                    <ExclamationTriangleIcon className="w-4 h-4 mt-0.5 shrink-0" />
                    <span>{taLookupResult.message}</span>
                  </p>
                ) : (
                  <div className="space-y-2">
                    <p className="text-xs text-slate-100 break-words">Found: <strong className="text-orange-200">{taLookupResult.user.name}</strong> ({taLookupResult.user.rollNo})</p>
                    <button type="button" onClick={() => handleConfirmAddTa(taLookupResult.user._id)} className="lm-btn w-full py-2.5">Assign as TA</button>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      )}

      {/* 6. Assign Teacher Modal */}
      {isAssignTeacherModalOpen && (
        <div className="lm-scrim">
          <div className="lm-modal max-w-md p-4 sm:p-6 space-y-4">
            <div className="flex items-start justify-between gap-3">
              <h3 className="text-sm sm:text-base font-extrabold text-orange-200 uppercase break-words">Assign Instructor</h3>
              <button type="button" onClick={() => setIsAssignTeacherModalOpen(false)} aria-label="Close" title="Close" className="shrink-0 inline-flex h-8 w-8 items-center justify-center rounded-lg text-slate-400 hover:text-slate-100 hover:bg-white/5 transition-colors cursor-pointer">
                <XMarkIcon className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={handleLookupTeacher} className="space-y-3">
              <input type="text" required placeholder="Enter teacher email or ID" value={teacherRollNo} onChange={(e) => setTeacherRollNo(e.target.value)} className="lm-field font-mono" />
              <button type="submit" disabled={teacherSearching} className="lm-btn-ghost w-full py-2.5 border-orange-400/30 text-orange-200 hover:text-orange-100">
                <MagnifyingGlassIcon className="w-4 h-4" />
                {teacherSearching ? 'Searching...' : 'Lookup Teacher'}
              </button>
            </form>
            {teacherLookupResult && (
              <div className="lm-inset p-4 rounded-2xl space-y-3">
                {teacherLookupResult.status === 'not_found' ? (
                  <p className="text-red-300 text-xs flex items-start gap-1.5 break-words">
                    <ExclamationTriangleIcon className="w-4 h-4 mt-0.5 shrink-0" />
                    <span>{teacherLookupResult.message}</span>
                  </p>
                ) : (
                  <div className="space-y-2">
                    <p className="text-xs text-slate-100 break-words">Found: <strong className="text-orange-200">{teacherLookupResult.user.name}</strong> ({teacherLookupResult.user.email})</p>
                    <button type="button" onClick={() => handleConfirmAssignTeacher(teacherLookupResult.user._id)} className="lm-btn w-full py-2.5">Confirm Assignment</button>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      )}

      {/* 7. Settings Modal */}
      {/* Read-only bypass limits for TAs, who cannot open Classroom Settings but
          still need to see the caps that constrain the grades they can enter. */}
      {isBypassModalOpen && (
        <div className="lm-scrim" onClick={() => setIsBypassModalOpen(false)}>
          <div className="lm-modal max-w-lg p-4 sm:p-6 space-y-4" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-start justify-between gap-3 border-b border-white/[0.06] pb-3">
              <div className="min-w-0">
                <h3 className="text-sm sm:text-base font-extrabold text-slate-100 uppercase break-words">Bypass Limits</h3>
                <p className="text-[11px] text-slate-400 mt-1">Read-only &mdash; a teacher or admin sets these caps.</p>
              </div>
              <button type="button" onClick={() => setIsBypassModalOpen(false)} aria-label="Close" title="Close" className="shrink-0 inline-flex h-8 w-8 items-center justify-center rounded-lg text-slate-400 hover:text-slate-100 hover:bg-white/5 transition-colors cursor-pointer">
                <XMarkIcon className="w-4 h-4" />
              </button>
            </div>
            <BypassLimitsPanel
              apiBase="/classroommarks"
              roomId={classroomId}
              roomType="classroom"
              customCategories={editSessionalActivities}
              canEdit={false}
              showToast={showToast}
            />
          </div>
        </div>
      )}

      {isSettingsModalOpen && (
        <div className="lm-scrim">
          <div className="lm-modal max-w-lg p-4 sm:p-6 lg:p-8 space-y-5">
            <div className="flex items-start justify-between gap-3 border-b border-white/[0.06] pb-3">
              <h3 className="text-sm sm:text-base font-extrabold text-slate-100 uppercase break-words">Classroom Settings &amp; Weights</h3>
              <button type="button" onClick={() => setIsSettingsModalOpen(false)} aria-label="Close" title="Close" className="shrink-0 inline-flex h-8 w-8 items-center justify-center rounded-lg text-slate-400 hover:text-slate-100 hover:bg-white/5 transition-colors cursor-pointer">
                <XMarkIcon className="w-4 h-4" />
              </button>
            </div>
            {/* Bypass limits have their own tab. They save through their own
                endpoint and their own button, so they must not sit inside the
                settings <form> - a submit there would fire the wrong save. */}
            <div className="flex gap-1 rounded-lg bg-black/30 p-1 border border-white/[0.06]" role="tablist" aria-label="Classroom settings sections">
              <button
                type="button"
                role="tab"
                aria-selected={settingsTab === 'general'}
                onClick={() => setSettingsTab('general')}
                className={`flex-1 rounded-md px-3 py-1.5 text-[11px] sm:text-xs font-semibold uppercase tracking-wider transition-colors cursor-pointer ${
                  settingsTab === 'general'
                    ? 'bg-orange-500/15 text-orange-200 border border-orange-400/30'
                    : 'text-slate-400 hover:text-slate-200 border border-transparent'
                }`}
              >
                General
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={settingsTab === 'bypass'}
                onClick={() => setSettingsTab('bypass')}
                className={`flex-1 rounded-md px-3 py-1.5 text-[11px] sm:text-xs font-semibold uppercase tracking-wider transition-colors cursor-pointer ${
                  settingsTab === 'bypass'
                    ? 'bg-orange-500/15 text-orange-200 border border-orange-400/30'
                    : 'text-slate-400 hover:text-slate-200 border border-transparent'
                }`}
              >
                Bypass Limits
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={settingsTab === 'linking'}
                onClick={() => setSettingsTab('linking')}
                className={`flex-1 rounded-md px-3 py-1.5 text-[11px] sm:text-xs font-semibold uppercase tracking-wider transition-colors cursor-pointer ${
                  settingsTab === 'linking'
                    ? 'bg-orange-500/15 text-orange-200 border border-orange-400/30'
                    : 'text-slate-400 hover:text-slate-200 border border-transparent'
                }`}
              >
                Linking
              </button>
            </div>

            {settingsTab === 'general' && (
            <>
            <form onSubmit={handleUpdateClassSettings} className="space-y-4">
              {settingsError && (
                <div role="alert" className="flex items-start gap-2 rounded-xl border border-red-500/40 bg-red-950/60 px-3 py-2.5">
                  <ExclamationTriangleIcon className="w-4 h-4 shrink-0 mt-0.5 text-red-300" />
                  <p className="text-xs font-semibold text-red-200 min-w-0 break-words">{settingsError}</p>
                </div>
              )}
              <div>
                <label className="block lm-eyebrow mb-1">Class Name</label>
                <input type="text" required value={editClassName} onChange={(e) => setEditClassName(e.target.value)} className="lm-field" />
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block lm-eyebrow mb-1">Section Prefix</label>
                  <input type="text" required value={editSectionPrefix} onChange={(e) => setEditSectionPrefix(e.target.value)} className="lm-field uppercase font-mono" />
                </div>
                <div>
                  <label className="block lm-eyebrow mb-1">Max Capacity</label>
                  <input type="number" required value={editMaxCapacity} onChange={(e) => setEditMaxCapacity(e.target.value)} className="lm-field font-mono" />
                </div>
              </div>
              <div>
                <label className="block lm-eyebrow mb-1">Placeholder Teacher Name</label>
                <input type="text" value={editPlaceholderTeacher} onChange={(e) => setEditPlaceholderTeacher(e.target.value)} className="lm-field" />
              </div>

              <div className="pt-3 border-t border-white/[0.06] space-y-3">
                <p className="lm-eyebrow text-orange-300">Grading Weights Distribution (%)</p>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                  <div>
                    <span className="text-[10px] sm:text-xs text-slate-400 block mb-1">Sessionals</span>
                    <input type="number" value={editSessionalWeight} onChange={(e) => setEditSessionalWeight(e.target.value)} className="lm-field px-2 py-1.5 rounded-lg text-xs font-mono" />
                  </div>
                  <div>
                    <span className="text-[10px] sm:text-xs text-slate-400 block mb-1">Mids</span>
                    <input type="number" value={editMidsWeight} onChange={(e) => setEditMidsWeight(e.target.value)} className="lm-field px-2 py-1.5 rounded-lg text-xs font-mono" />
                  </div>
                  <div>
                    <span className="text-[10px] sm:text-xs text-slate-400 block mb-1">Finals</span>
                    <input type="number" value={editFinalsWeight} onChange={(e) => setEditFinalsWeight(e.target.value)} className="lm-field px-2 py-1.5 rounded-lg text-xs font-mono" />
                  </div>
                </div>
                {(() => {
                  const total = (Number(editSessionalWeight) || 0) + (Number(editMidsWeight) || 0) + (Number(editFinalsWeight) || 0);
                  const ok = total === 100;
                  return (
                    <p className={`text-[11px] font-mono font-bold ${ok ? 'text-emerald-300' : 'text-red-300'}`}>
                      {ok ? 'Total: 100% (valid)' : `Total: ${total}% - weights must equal 100% before saving`}
                    </p>
                  );
                })()}
              </div>

              <div className="pt-3 border-t border-white/[0.06]">
                <RoomColorPicker
                  value={editColorKey}
                  onChange={setEditColorKey}
                  disabled={updatingSettings}
                />
              </div>

              {/* Strict Preset Sessional Activities Manager */}
              <div className="pt-3 border-t border-white/[0.06] space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="lm-eyebrow text-orange-300">Sessional Activities &amp; Mark Allocations</p>
                  <button 
                    type="button" 
                    onClick={() => setEditSessionalActivities([...editSessionalActivities, { category: 'Quizzes', allocatedMarks: 10 }])}
                    className="lm-btn-ghost border-orange-400/30 text-orange-200 hover:text-orange-100"
                  >
                    <PlusIcon className="w-4 h-4" />
                    Add Activity
                  </button>
                </div>
                
                <div className="space-y-2 max-h-40 overflow-y-auto pr-1">
                  {editSessionalActivities.map((act, index) => {
                    const presetOptions = ['Quizzes', 'Assignments', 'Presentations', 'Projects', 'Homework', 'Class Activity', 'Class Participation', 'Vivas', 'Special Marks'];

                    return (
                      <div key={index} className="lm-inset flex items-center gap-2 p-2">
                        <select
                          value={act.category}
                          onChange={(e) => {
                            const val = e.target.value;
                            const updated = [...editSessionalActivities];
                            updated[index].category = val;
                            setEditSessionalActivities(updated);
                          }}
                          className="lm-field flex-1 min-w-0 px-2 py-1.5 rounded-lg text-xs uppercase font-mono"
                        >
                          {(act.category && !presetOptions.includes(act.category)) && (
                            <option value={act.category}>{act.category}</option>
                          )}
                          {presetOptions.map(opt => (
                            <option key={opt} value={opt}>{opt}</option>
                          ))}
                        </select>

                        <input 
                          type="number" 
                          placeholder="Marks" 
                          value={act.allocatedMarks} 
                          onChange={(e) => {
                            const updated = [...editSessionalActivities];
                            updated[index].allocatedMarks = Number(e.target.value);
                            setEditSessionalActivities(updated);
                          }}
                          className="lm-field w-20 shrink-0 px-2 py-1.5 rounded-lg text-xs font-mono" 
                          min="1"
                          required
                        />
                        <button 
                          type="button"
                          aria-label="Remove Activity"
                          title="Remove Activity"
                          onClick={() => {
                            const updated = editSessionalActivities.filter((_, i) => i !== index);
                            setEditSessionalActivities(updated);
                          }}
                          className="shrink-0 inline-flex h-8 w-8 items-center justify-center rounded-lg bg-red-950/70 hover:bg-red-900 border border-red-500/40 text-red-300 transition-all cursor-pointer"
                        >
                          <XMarkIcon className="w-4 h-4" />
                        </button>
                      </div>
                    );
                  })}
                </div>
                {(() => {
                  const allocated = editSessionalActivities.reduce((acc, act) => acc + (Number(act.allocatedMarks) || 0), 0);
                  const cap = Number(editSessionalWeight) || 0;
                  const ok = allocated <= cap;
                  return (
                    <p className={`text-[11px] font-mono font-bold ${ok ? 'text-slate-400' : 'text-red-300'}`}>
                      {ok
                        ? `Allocated: ${allocated} of ${cap} sessional marks`
                        : `Allocated: ${allocated} exceeds the ${cap}% sessional weight - lower a value before saving`}
                    </p>
                  );
                })()}
              </div>

              <div className="pt-3 flex flex-col sm:flex-row gap-3">
                <button type="button" onClick={() => setIsSettingsModalOpen(false)} className="lm-btn-ghost w-full sm:w-1/2 py-2.5">Cancel</button>
                <button type="submit" disabled={updatingSettings} className="lm-btn w-full sm:w-1/2 py-2.5">
                  {updatingSettings ? 'Saving...' : 'Save Settings'}
                </button>
              </div>
            </form>

            <div className="pt-4 border-t border-red-500/20 space-y-3">
              <p className="lm-eyebrow text-red-300 flex items-center gap-1.5">
                <ExclamationTriangleIcon className="lm-ico" />
                Danger Zone
              </p>
              <form onSubmit={handleDeleteClassroomSubmit} className="space-y-3">
                {deleteError && <p className="text-red-300 text-xs break-words">{deleteError}</p>}
                <p className="text-xs text-slate-300 break-words">Type <strong className="text-slate-100">{classroom.className}</strong> to confirm deletion:</p>
                <input type="text" value={deleteInputName} onChange={(e) => setDeleteInputName(e.target.value)} placeholder="Enter exact class name" className="lm-field" />
                <button type="submit" disabled={deletingClass || deleteInputName.trim() !== classroom.className.trim()} className="lm-btn bg-red-600 w-full py-2.5">
                  {deletingClass ? 'Deleting...' : 'Permanently Delete Class'}
                </button>
              </form>
            </div>
            </>
            )}

            {settingsTab === 'bypass' && (
              <BypassLimitsPanel
                apiBase="/classroommarks"
                roomId={classroomId}
                roomType="classroom"
                customCategories={editSessionalActivities}
                canEdit={isTeacherOrAdmin}
                showToast={showToast}
              />
            )}

            {settingsTab === 'linking' && (
              <LinkingPanel
                roomType="CLASSROOM"
                roomId={classroomId}
                canEdit={isTeacherOrAdmin}
                showToast={showToast}
                accent="orange"
              />
            )}
          </div>
        </div>
      )}

      {/* 8. Anonymous Feedback / Complaints Modal */}
      {isComplaintModalOpen && (
        <div className="lm-scrim">
          <div className="lm-modal max-w-md p-4 sm:p-6 space-y-4">
            <div className="flex items-start justify-between gap-3">
              <h3 className="text-sm sm:text-base font-extrabold text-orange-200 uppercase break-words">Anonymous Complaint Box</h3>
              <button type="button" onClick={() => setIsComplaintModalOpen(false)} aria-label="Close" title="Close" className="shrink-0 inline-flex h-8 w-8 items-center justify-center rounded-lg text-slate-400 hover:text-slate-100 hover:bg-white/5 transition-colors cursor-pointer">
                <XMarkIcon className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={handleSendComplaint} className="space-y-3">
              <textarea rows="4" required placeholder="Write your anonymous query or complaint..." value={complaintText} onChange={(e) => setComplaintText(e.target.value)} className="lm-field resize-none" />
              <button type="submit" disabled={sendingComplaint} className="lm-btn w-full py-3">
                {sendingComplaint ? 'Submitting...' : 'Send Anonymously'}
              </button>
            </form>
          </div>
        </div>
      )}

      {/* 9. View Complaints Modal (Staff/Admin) */}
      {isViewComplaintsModalOpen && (
        <div className="lm-scrim">
          <div className="lm-modal max-w-lg p-4 sm:p-6 space-y-4">
            <div className="flex items-start justify-between gap-3">
              <h3 className="text-sm sm:text-base font-extrabold text-orange-200 uppercase break-words">Anonymous Submissions</h3>
              <button type="button" onClick={() => setIsViewComplaintsModalOpen(false)} aria-label="Close" title="Close" className="shrink-0 inline-flex h-8 w-8 items-center justify-center rounded-lg text-slate-400 hover:text-slate-100 hover:bg-white/5 transition-colors cursor-pointer">
                <XMarkIcon className="w-4 h-4" />
              </button>
            </div>
            {loadingComplaints ? (
              <ListModalSkeleton rows={3} showActions={false} status="Loading submissions…" />
            ) : complaintsList.length === 0 ? (
              <div className="lm-inset p-6 text-center">
                <MegaphoneIcon className="w-7 h-7 mx-auto text-slate-600" />
                <p className="text-center text-xs text-slate-500 italic mt-2">No feedback submissions received yet.</p>
              </div>
            ) : (
              <div className="max-h-[55vh] sm:max-h-[60vh] overflow-y-auto space-y-3 pr-1">
                {complaintsList.map((c) => (
                  <div key={c._id || `${c.createdAt}-${c.message}`} className="lm-inset p-4 rounded-2xl space-y-1">
                    <p className="text-xs text-slate-100 leading-relaxed break-words">
                      {!c.read && <span className="lm-badge border-amber-400/40 bg-amber-500/20 text-amber-200 font-mono mr-1.5">NEW</span>}
                      {c.message}
                    </p>
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <p className="text-[10px] sm:text-xs text-slate-500 font-mono">{c.createdAt ? new Date(c.createdAt).toLocaleDateString() : 'N/A'}</p>
                      {isAdmin && (
                        <button
                          type="button"
                          onClick={() => handleDeleteComplaint(c)}
                          disabled={deletingComplaintId === c._id}
                          className="lm-btn-icon hover:!border-rose-400/50 hover:!text-rose-200"
                          aria-label="Delete submission"
                          title="Delete submission (admin only)"
                        >
                          <TrashIcon className="w-4 h-4" />
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
            <button type="button" onClick={() => setIsViewComplaintsModalOpen(false)} className="lm-btn-ghost w-full py-2.5">Close</button>
          </div>
        </div>
      )}

      {/* 10. Pending Grades Drill-down */}
      {isPendingModalOpen && (
        <div className="lm-scrim">
          <div className="lm-modal max-w-lg p-4 sm:p-6 space-y-4">
            <div className="flex items-start justify-between gap-3">
              <h3 className="text-sm sm:text-base font-extrabold text-rose-200 uppercase break-words">Pending Grades</h3>
              <button type="button" onClick={() => setIsPendingModalOpen(false)} aria-label="Close" title="Close" className="shrink-0 inline-flex h-8 w-8 items-center justify-center rounded-lg text-slate-400 hover:text-slate-100 hover:bg-white/5 transition-colors cursor-pointer">
                <XMarkIcon className="w-4 h-4" />
              </button>
            </div>
            {loadingPendingActivities ? (
              <ListModalSkeleton rows={3} showActions={true} status="Loading pending activities…" />
            ) : pendingActivitiesList.length === 0 ? (
              <div className="lm-inset p-6 text-center">
                <CheckIcon className="w-7 h-7 mx-auto text-emerald-400" />
                <p className="text-center text-xs text-slate-500 italic mt-2">Every configured activity has been graded for all students.</p>
              </div>
            ) : (
              <div className="max-h-[55vh] sm:max-h-[60vh] overflow-y-auto space-y-2.5 pr-1">
                {pendingActivitiesList.map((act, idx) => {
                  const targetKey = resolveMarkCategory(act.category).key;
                  return (
                    <div key={`${act.category}-${act.title}-${idx}`} className="lm-inset p-3.5 rounded-2xl space-y-2">
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <p className="text-xs font-bold text-slate-100 break-words">{act.title}</p>
                          <p className="text-[10px] text-slate-500 uppercase font-bold tracking-wider">{act.category}</p>
                        </div>
                        <span className="lm-badge border-rose-400/30 bg-rose-500/10 text-rose-200 font-mono shrink-0">{act.remainingCount} left</span>
                      </div>
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[10px] text-slate-500 font-mono">{act.gradedCount} / {act.totalStudents} graded</span>
                        <button
                          type="button"
                          onClick={() => {
                            setIsPendingModalOpen(false);
                            navigate(`/classroom/${classroomId}/sheet/${targetKey}/${encodeURIComponent(act.title)}`, {
                              state: { category: act.category, filterUngraded: true, filterUnassigned: true },
                            });
                          }}
                          className="lm-btn-ghost !px-3 !py-1.5 text-[11px] border-amber-300/30 text-amber-200"
                        >
                          <ArrowRightIcon className="h-3.5 w-3.5" />
                          Grade Now
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
            <button type="button" onClick={() => setIsPendingModalOpen(false)} className="lm-btn-ghost w-full py-2.5">Close</button>
          </div>
        </div>
      )}

      {/* 11. Student Recheck Request Modal */}
      {isRecheckModalOpen && recheckTarget && (
        <div className="lm-scrim">
          <div className="lm-modal max-w-md p-4 sm:p-6 space-y-4">
            <div className="flex items-start justify-between gap-3">
              <h3 className="text-sm sm:text-base font-extrabold text-rose-200 uppercase break-words">Request a Recheck</h3>
              <button type="button" onClick={() => setIsRecheckModalOpen(false)} aria-label="Close" title="Close" className="shrink-0 inline-flex h-8 w-8 items-center justify-center rounded-lg text-slate-400 hover:text-slate-100 hover:bg-white/5 transition-colors cursor-pointer">
                <XMarkIcon className="w-4 h-4" />
              </button>
            </div>
            <div className="lm-inset p-3 rounded-xl space-y-1">
              <p className="text-xs font-bold text-slate-100 break-words">{recheckTarget.itemTitle}</p>
              <p className="text-[10px] text-slate-500 uppercase font-bold tracking-wider">{recheckTarget.categoryLabel} activity</p>
            </div>
            <form onSubmit={submitRecheck} className="space-y-3">
              <input
                type="text"
                required
                placeholder="Short subject (e.g. Wrong total)"
                value={recheckTitle}
                onChange={(e) => setRecheckTitle(e.target.value)}
                className="lm-field text-sm"
              />
              <textarea
                rows="3"
                required
                placeholder="Explain clearly what you believe was marked incorrectly..."
                value={recheckDescription}
                onChange={(e) => setRecheckDescription(e.target.value)}
                className="lm-field resize-none text-sm"
              />
              <label className="lm-inset flex items-start gap-2 p-3 rounded-xl cursor-pointer">
                <input type="checkbox" checked={recheckAgreed} onChange={(e) => setRecheckAgreed(e.target.checked)} className="mt-0.5 accent-rose-400" />
                <span className="text-[11px] text-slate-300 leading-snug">
                  I understand this request is reviewed by the staff who graded me. If it is a false alarm, {recheckPenalty} mark(s) may be deducted from this activity.
                </span>
              </label>
              <button type="submit" disabled={submittingRecheck || !recheckAgreed} className="lm-btn w-full py-3">
                {submittingRecheck ? 'Sending...' : 'Submit Recheck Request'}
              </button>
            </form>
          </div>
        </div>
      )}

      
      {/* 12. Staff Recheck Inbox */}
      {isRecheckListOpen && (
        <div className="lm-scrim">
          <div className="lm-modal max-w-2xl p-4 sm:p-6 space-y-4">
            <div className="flex items-start justify-between gap-3">
              <h3 className="text-sm sm:text-base font-extrabold text-rose-200 uppercase break-words">Recheck Requests</h3>
              <button type="button" onClick={() => setIsRecheckListOpen(false)} aria-label="Close" title="Close" className="shrink-0 inline-flex h-8 w-8 items-center justify-center rounded-lg text-slate-400 hover:text-slate-100 hover:bg-white/5 transition-colors cursor-pointer">
                <XMarkIcon className="w-4 h-4" />
              </button>
            </div>
            {isTeacherOrAdmin && (
              <div className="lm-inset p-3 rounded-xl flex flex-wrap items-center gap-2">
                <span className="text-[10px] uppercase font-bold tracking-wider text-slate-400">False-alarm penalty</span>
                <input
                  type="number"
                  min="0"
                  max="100"
                  value={recheckPenaltyDraft}
                  onChange={(e) => setRecheckPenaltyDraft(e.target.value)}
                  className="lm-field !w-24 !py-1.5 text-sm font-mono"
                />
                <span className="text-[10px] text-slate-500">marks (current: {recheckPenalty})</span>
                <button type="button" onClick={saveRecheckPenalty} disabled={savingPenalty} className="lm-btn-ghost !px-3 !py-1.5 text-[11px] ml-auto">
                  {savingPenalty ? 'Saving...' : 'Save'}
                </button>
              </div>
            )}
            {loadingRechecks ? (
              <ListModalSkeleton rows={3} showActions={true} status="Loading recheck requests…" />
            ) : recheckList.length === 0 ? (
              <div className="lm-inset p-6 text-center">
                <CheckIcon className="w-7 h-7 mx-auto text-emerald-400" />
                <p className="text-center text-xs text-slate-500 italic mt-2">No recheck requests have been submitted yet.</p>
              </div>
            ) : (
              <div className="max-h-[60vh] overflow-y-auto space-y-3 pr-1">
                {recheckList.map((r) => {
                  const canManage = isAdmin || String(r.assignedTo || '') === String(user?._id || '') || (!r.assignedTo && isClassTeacher);
                  const draft = recheckDrafts[r._id] || {};
                  const statusTone = r.status === 'PENDING'
                    ? 'border-amber-400/30 bg-amber-500/10 text-amber-200'
                    : r.status === 'RESOLVED'
                      ? 'border-emerald-400/30 bg-emerald-500/10 text-emerald-200'
                      : 'border-rose-400/30 bg-rose-500/10 text-rose-200';
                  return (
                    <div key={r._id} className="lm-inset p-4 rounded-2xl space-y-2">
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div className="min-w-0">
                          <p className="text-xs font-bold text-slate-100 break-words">
                            {!r.read && <span className="lm-badge border-rose-400/40 bg-rose-500/20 text-rose-200 font-mono mr-1.5">NEW</span>}
                            {r.title}
                          </p>
                          <p className="text-[10px] text-slate-500 font-mono break-words">
                            {r.studentName} {r.studentRollNo ? `(${r.studentRollNo})` : ''} · {r.categoryLabel || r.category} · {r.itemTitle}
                          </p>
                        </div>
                        <div className="flex shrink-0 items-center gap-2">
                          {isAdmin && (
                            <button
                              type="button"
                              onClick={() => deleteRecheck(r)}
                              disabled={deletingRecheckId === r._id}
                              title="Delete recheck request"
                              aria-label="Delete recheck request"
                              className="lm-btn-ghost !px-2 !py-1 text-[10px] border-rose-400/30 text-rose-200"
                            >
                              <TrashIcon className="w-3.5 h-3.5" />
                              {deletingRecheckId === r._id ? 'Deleting...' : 'Delete'}
                            </button>
                          )}
                          <span className={`lm-badge font-mono shrink-0 ${statusTone}`}>{r.status}</span>
                        </div>
                      </div>
                      <p className="text-[11px] text-slate-300 leading-relaxed break-words">{r.description}</p>
                      <p className="text-[10px] text-slate-500 font-mono">
                        Submitted {r.createdAt ? new Date(r.createdAt).toLocaleString() : 'N/A'}
                        {r.assignedToName ? ` · Assigned to ${r.assignedToName}` : ''}
                      </p>
                      {r.status !== 'PENDING' && (
                        <p className="text-[10px] text-slate-400 font-mono">
                          {r.status === 'FALSE_ALARM'
                            ? `False alarm · ${r.penaltyApplied || 0} mark(s) deducted`
                            : `Resolved · +${r.marksIncreased || 0} / -${r.marksDecreased || 0}`}
                          {r.handledByName ? ` · by ${r.handledByName}` : ''}
                        </p>
                      )}
                      {r.status === 'PENDING' && canManage && (
                        <div className="pt-2 border-t border-white/[0.06] space-y-2">
                          <div className="grid grid-cols-2 gap-2">
                            <input
                              type="number"
                              min="0"
                              placeholder="Marks to add"
                              value={draft.increase || ''}
                              onChange={(e) => setRecheckDraftField(r._id, 'increase', e.target.value)}
                              className="lm-field !py-1.5 text-xs font-mono"
                            />
                            <input
                              type="number"
                              min="0"
                              placeholder="Marks to remove"
                              value={draft.decrease || ''}
                              onChange={(e) => setRecheckDraftField(r._id, 'decrease', e.target.value)}
                              className="lm-field !py-1.5 text-xs font-mono"
                            />
                          </div>
                          <div className="flex flex-col sm:flex-row gap-2">
                            <button
                              type="button"
                              onClick={() => resolveRecheck(r, 'RESOLVED')}
                              disabled={resolvingRecheckId === r._id}
                              className="lm-btn-ghost flex-1 !py-2 text-[11px] border-emerald-400/30 text-emerald-200"
                            >
                              Genuine — Resolve
                            </button>
                            <button
                              type="button"
                              onClick={() => resolveRecheck(r, 'FALSE_ALARM')}
                              disabled={resolvingRecheckId === r._id}
                              className="lm-btn-ghost flex-1 !py-2 text-[11px] border-rose-400/30 text-rose-200"
                            >
                              False Alarm (-{recheckPenalty})
                            </button>
                          </div>
                        </div>
                      )}
                      {r.status === 'PENDING' && !canManage && (
                        <p className="text-[10px] text-slate-500 italic">Only the staff member who marked this result or an admin can resolve it.</p>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
            <button type="button" onClick={() => setIsRecheckListOpen(false)} className="lm-btn-ghost w-full py-2.5">Close</button>
          </div>
        </div>
      )}

      {/* 13. Auto-bypass Modal */}
      {isAutoBypassModalOpen && (
        <div className="lm-scrim">
          <div className="lm-modal max-w-md p-4 sm:p-6 space-y-4">
            <div className="flex items-start justify-between gap-3">
              <h3 className="text-sm sm:text-base font-extrabold text-amber-200 uppercase break-words">Auto-bypass Category</h3>
              <button type="button" onClick={() => setIsAutoBypassModalOpen(false)} aria-label="Close" title="Close" className="shrink-0 inline-flex h-8 w-8 items-center justify-center rounded-lg text-slate-400 hover:text-slate-100 hover:bg-white/5 transition-colors cursor-pointer">
                <XMarkIcon className="w-4 h-4" />
              </button>
            </div>
            <p className="text-[11px] text-slate-400 leading-relaxed">
              Bypass the weakest evaluations in a category so they stop counting towards the final result. Absent evaluations are bypassed first, then the lowest percentages.
            </p>
            <form onSubmit={runAutoBypass} className="space-y-3">
              <label className="block space-y-1">
                <span className="lm-eyebrow">Category</span>
                <select value={autoBypassCategory} onChange={(e) => setAutoBypassCategory(e.target.value)} className="lm-field text-sm">
                  {sessionalActivitiesList.map((act) => (
                    <option key={act.category} value={act.category}>{act.category}</option>
                  ))}
                </select>
              </label>
              <label className="block space-y-1">
                <span className="lm-eyebrow">How many per student</span>
                <input
                  type="number"
                  min="1"
                  max="50"
                  value={autoBypassCount}
                  onChange={(e) => setAutoBypassCount(e.target.value)}
                  className="lm-field text-sm font-mono"
                />
              </label>
              <p className="text-[10px] text-slate-500 leading-snug">
                The highest allowed count is one less than the number of evaluations in the chosen category. Existing bypasses are kept.
              </p>
              <button type="submit" disabled={runningAutoBypass} className="lm-btn w-full py-3">
                {runningAutoBypass ? 'Bypassing...' : 'Run Auto-bypass'}
              </button>
            </form>
          </div>
        </div>
      )}

      {/* 10. Focused Photo-Only Modal */}
      {selectedActivityItem && (
        <div className="lm-scrim">
          <div className="lm-modal max-w-md p-4 sm:p-5 space-y-4 text-center">
            <div className="flex items-start justify-between gap-3 border-b border-white/[0.06] pb-2">
              <h3 className="text-xs font-bold text-orange-200 uppercase font-mono text-left break-words min-w-0">{selectedActivityItem.item.title} — Uploaded Photo</h3>
              <button type="button" onClick={() => setSelectedActivityItem(null)} aria-label="Close" title="Close" className="shrink-0 inline-flex h-8 w-8 items-center justify-center rounded-lg text-slate-400 hover:text-slate-100 hover:bg-white/5 transition-colors cursor-pointer">
                <XMarkIcon className="w-4 h-4" />
              </button>
            </div>

            {selectedActivityItem.scoreData?.file?.url && (
              <div className="lm-inset rounded-2xl p-2 overflow-hidden">
                <img 
                  src={selectedActivityItem.scoreData.file.url} 
                  alt="Activity File" 
                  className="max-h-[55vh] mx-auto rounded-xl border border-white/10 object-contain" 
                />
              </div>
            )}

            <button 
              type="button"
              onClick={() => setSelectedActivityItem(null)} 
              className="lm-btn-ghost w-full py-2.5"
            >
              Close
            </button>
          </div>
        </div>
      )}

      {/* Footer */}
      <footer className="relative z-10 mt-8 pt-6 border-t border-white/[0.04] text-center text-xs text-slate-600">
        <p className="break-words">© 2026 PUCIT Classroom Portal • All Rights Reserved</p>
      </footer>
    </div>
  );
};


export default ClassroomDetail;