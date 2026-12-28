import { useState, useEffect, useMemo, useRef } from 'react';
import { useParams, useNavigate, useSearchParams } from 'react-router-dom';
import {
  AcademicCapIcon,
  ArrowDownTrayIcon,
  ArrowLeftIcon,
  ArrowPathIcon,
  ArrowRightIcon,
  BeakerIcon,
  ChartBarIcon,
  ChatBubbleLeftRightIcon,
  CheckCircleIcon,
  CheckIcon,
  ClipboardDocumentCheckIcon,
  ClipboardDocumentListIcon,
  ClockIcon,
  Cog6ToothIcon,
  ShieldCheckIcon,
  DocumentTextIcon,
  EnvelopeIcon,
  ExclamationTriangleIcon,
  EyeIcon,
  FolderIcon,
  KeyIcon,
  MagnifyingGlassIcon,
  MegaphoneIcon,
  PaperAirplaneIcon,
  PaperClipIcon,
  PencilSquareIcon,
  PlusIcon,
  RectangleStackIcon,
  SparklesIcon,
  TrashIcon,
  TrophyIcon,
  UserGroupIcon,
  XMarkIcon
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
import GradeBadge from '../components/GradeBadge';
import CurrentMarksCard from '../components/CurrentMarksCard';
import RefGradingPanel from '../components/RefGradingPanel';
import RoomColorPicker from '../components/RoomColorPicker';
import ExportMenu from '../components/ExportMenu';
import LoadingScreen, { ListModalSkeleton } from '../components/LoadingScreen';
import ScrollStrip from '../components/ScrollStrip';
import StatRangeBubbles from '../components/StatRangeBubbles';
import { DEFAULT_ROOM_COLOR } from '../utils/roomColors';
import { effectiveMarks } from '../utils/viva';
import { withActorRole } from '../utils/actorRole';
import { sortActivitiesAscending, sortActivitiesDescending } from '../utils/activitySort';
import {
  getItemMarkStats,
  getCategoryMarkStats,
  getComponentStats,
} from '../utils/markStats';
import { useUrlTab, useRoomBack } from '../utils/navigation';
import { clearCacheByPrefix } from '../utils/dataCache';

const MAX_NOTICE_ATTACHMENTS = 10;

// Only lab categories that already hold activities are offered as references.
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

// Every lab activity option the backend can grade. Kept in one place so the
// settings dropdown, creation form and marksheet all offer the same set.
const LAB_PRESET_CATEGORIES = [
  'Lab Tasks', 'Vivas', 'Lab Tests', 'Projects', 'Quizzes', 'Assignments',
  'Presentations', 'Lab Behaviour', 'Lab Participation', 'Problem Solving',
  'Homework', 'Special Marks', 'Final Project', 'Lab Mids', 'Lab Finals',
  'Lab Activities', 'Lab Worksheets', 'Troubleshooting',
];

const LabroomDetail = () => {
  const { labroomId } = useParams();
  const { user } = useAuth();
  const { confirm: confirmDialog, alert: alertDialog } = useUI();
  const { assignments: myAssignments } = useMyAssignments(user?.role === 'STUDENT', user?._id);
  const [labroom, setLabroom] = useState(null);
  const [studentMark, setStudentMark] = useState(null);
  const [labAnalytics, setLabAnalytics] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const [activeTab, setActiveTab] = useUrlTab('overview');
  const goBack = useRoomBack(`lab:${labroomId}`);
  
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
      el.classList.add('ring-2', 'ring-cyan-400/60');
      setTimeout(() => el.classList.remove('ring-2', 'ring-cyan-400/60'), 2500);
    }, 80);
    return () => clearTimeout(timer);
  }, [targetNoticeId, labroom]);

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
  const [complaintUnreadCount, setComplaintUnreadCount] = useState(0);
  const [deletingComplaintId, setDeletingComplaintId] = useState('');
  const [loadingComplaints, setLoadingComplaints] = useState(false);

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
  const [evaluationMode, setEvaluationMode] = useState(null); // 'full' or 'range'
  const [itemCategory, setItemCategory] = useState('Lab Tasks');
  const [itemTitle, setItemTitle] = useState('');
  const [itemTotalMarks, setItemTotalMarks] = useState(10);
  // Off by default, matching the classroom: a new lab evaluation grades at face
  // value unless the teacher explicitly turns the viva on.
  const [itemHasViva, setItemHasViva] = useState(false);
  // Preconfigured here, finalized on the marksheet (which keeps its controls).
  const [itemRefGradingEnabled, setItemRefGradingEnabled] = useState(false);
  const [itemRefRows, setItemRefRows] = useState([]);
  const [itemRefChecking, setItemRefChecking] = useState({});
  const [itemOwnWeightage, setItemOwnWeightage] = useState(100);
  const [rangeStart, setRangeStart] = useState('');
  const [rangeEnd, setRangeEnd] = useState('');
  const [creatingItem, setCreatingItem] = useState(false);
  // Linking: if the chosen lab category maps to a classroom category, the dialog
  // offers to create the activity (and mirror its marks) in both rooms.
  const [itemLinkInfo, setItemLinkInfo] = useState(null);
  const [itemMirrorLinked, setItemMirrorLinked] = useState(false);
  const [linkConflict, setLinkConflict] = useState(null);
  const [conflictClassTitle, setConflictClassTitle] = useState('');
  const [conflictLabTitle, setConflictLabTitle] = useState('');

  // Excel / CSV Sync states for Staff
  const [isExcelModalOpen, setIsExcelModalOpen] = useState(false);
  const [excelCategory, setExcelCategory] = useState('Lab Tasks');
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

  // Assign Instructor modal state (Admin only)
  const [isAssignTeacherModalOpen, setIsAssignTeacherModalOpen] = useState(false);
  const [teacherRollNo, setTeacherRollNo] = useState('');
  const [teacherLookupResult, setTeacherLookupResult] = useState(null);
  const [teacherSearching, setTeacherSearching] = useState(false);

  // Advanced Add Student Modal
  const [isAddStudentModalOpen, setIsAddStudentModalOpen] = useState(false);
  const [addModeType, setAddModeType] = useState('shorthand');
  const [studentRollInput, setStudentRollInput] = useState('');
  const [bulkStart, setBulkStart] = useState('');
  const [bulkEnd, setBulkEnd] = useState('');
  const [addDropInput, setAddDropInput] = useState('');
  const [addingStudent, setAddingStudent] = useState(false);
  const [addStudentError, setAddStudentError] = useState('');

  // Add/Drop single-student lookup preview (mirrors ClassroomDetail addDrop flow)
  const [lookupTargetStudent, setLookupTargetStudent] = useState(null);
  const [lookingUpStudent, setLookingUpStudent] = useState(false);

  // Smart Detect / Class Roster lookup state
  const [classDirectoryStudents, setClassDirectoryStudents] = useState([]);
  const [loadingDirectory, setLoadingDirectory] = useState(false);
  const [selectedDirectoryRolls, setSelectedDirectoryRolls] = useState([]);
  const [rejectedRolls, setRejectedRolls] = useState([]);
  const [rejectingRoll, setRejectingRoll] = useState('');

  // Lab Roster / Members Overview Modal
  const [isMembersModalOpen, setIsMembersModalOpen] = useState(false);

  // Student Profile Popup State
  const [profileStudent, setProfileStudent] = useState(null);
  const [isStudentProfileModalOpen, setIsStudentProfileModalOpen] = useState(false);

  // Lab Settings & Weights modal state
  const [isSettingsModalOpen, setIsSettingsModalOpen] = useState(false);
  // Settings tab: 'general' (details, colour, weights, danger zone), 'bypass'
  // (per-category bypass caps), or 'linking'. Attendance has its own header
  // button and full page, so it is not a settings tab any more.
  const [settingsTab, setSettingsTab] = useState('general');
  // Persisted inline error for the settings form. The toast auto-hides and can
  // render behind the modal scrim, so a failed save must also be reported
  // inside the dialog itself.
  const [settingsError, setSettingsError] = useState('');
  // TAs cannot open Labroom Settings, but still need to see the bypass caps.
  const [isBypassModalOpen, setIsBypassModalOpen] = useState(false);
  const [editLabName, setEditLabName] = useState('');
  const [editSectionPrefix, setEditSectionPrefix] = useState('');
  const [editMaxCapacity, setEditMaxCapacity] = useState(40);
  // Total solid marks this lab is worth. Activity weights below are percentages
  // OF this number, so it only rescales the marks awarded, never the percentage.
  const [editTotalMarks, setEditTotalMarks] = useState(100);
  const [editPlaceholderTeacher, setEditPlaceholderTeacher] = useState('');
  const [editColorKey, setEditColorKey] = useState(DEFAULT_ROOM_COLOR);
  const [editSessionalActivities, setEditSessionalActivities] = useState([]);
  const [updatingSettings, setUpdatingSettings] = useState(false);

  // Delete Labroom confirmation state
  const [deleteInputName, setDeleteInputName] = useState('');
  const [deletingLab, setDeletingLab] = useState(false);

  const navigate = useNavigate();

  const getCategoryTargetKey = (catName = '') => {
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
  };

  // --- Referenced grading in the evaluation dialog --------------------------
  const newItemRefRow = () => ({
    category: getCategoryTargetKey(itemCategory),
    itemTitle: '', weightage: 0, isFuture: false, exists: null,
  });

  const itemRefCategoryOptions = useMemo(() => LAB_REF_CATEGORIES.filter((c) => {
    const v = labroom?.[c.key];
    return Array.isArray(v) && v.some((it) => it && it.title);
  }), [labroom]);

  useEffect(() => {
    if (!isItemModalOpen) return;
    setItemRefRows((rows) => {
      const nextCategory = getCategoryTargetKey(itemCategory);
      if (!rows.length) return [{ ...newItemRefRow(), category: nextCategory }];
      // Changing the evaluation category only retargets rows that are still
      // empty; configured references are preserved.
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
      const res = await API.get(`/labmarks/check-activity/${labroomId}`, {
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

  // Resolve the link mapping for the selected lab category while the create
  // dialog is open; only mapped categories offer the mirror toggle.
  useEffect(() => {
    if (!isItemModalOpen || !labroomId) { setItemLinkInfo(null); return undefined; }
    let alive = true;
    setItemMirrorLinked(false);
    API.get(`/linking/LABROOM/${labroomId}/pair/resolve`, {
      params: { category: getCategoryTargetKey(itemCategory) },
    })
      .then((res) => { if (alive) setItemLinkInfo(res.data.data || null); })
      .catch(() => { if (alive) setItemLinkInfo(null); });
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isItemModalOpen, itemCategory, labroomId]);

  const fetchLabroomData = async () => {
    try {
      setLoading(true);
      setError('');

      const res = await API.get(`/labrooms/${labroomId}`);
      const fetchedLab = res.data?.data?.labroom || res.data?.data;
      if (!fetchedLab) throw new Error('Labroom not found.');
      setLabroom(fetchedLab);

      setEditLabName(fetchedLab.labName || '');
      setEditSectionPrefix(fetchedLab.sectionPrefix || '');
      setEditMaxCapacity(fetchedLab.maxCapacity || 40);
      setEditTotalMarks(fetchedLab.totalMarks || 100);
      setEditPlaceholderTeacher(fetchedLab.placeholderTeacherName || '');
    setEditColorKey(fetchedLab.colorKey || DEFAULT_ROOM_COLOR);

      const defaultActs = [
        { category: 'Lab Tasks', allocatedMarks: 50 },
        { category: 'Vivas', allocatedMarks: 30 },
        { category: 'Lab Tests', allocatedMarks: 20 }
      ];

      const activities = (fetchedLab.sessionalActivities && fetchedLab.sessionalActivities.length > 0)
        ? fetchedLab.sessionalActivities
        : defaultActs;

      setEditSessionalActivities(activities.map(a => ({ ...a })));
      const activityCategories = activities.map(a => a.category).filter(Boolean);
      if (activityCategories.length > 0) {
        const firstCategory = activityCategories[0];
        // Keep the current selection only when it is still offered; otherwise
        // fall back to the first activity so the visible option and state agree.
        setItemCategory((prev) => (activityCategories.includes(prev) ? prev : firstCategory));
        setExcelCategory((prev) => (activityCategories.includes(prev) ? prev : firstCategory));
      }

      try {
        const analyticsRes = await API.get(`/labmarks/analytics/${labroomId}`);
        const analyticsData = analyticsRes?.data?.data || analyticsRes?.data;
        if (analyticsData) {
          setLabAnalytics(analyticsData);
          if (analyticsData.studentMark) {
            setStudentMark(analyticsData.studentMark);
          }
        }
      } catch (err) {
        console.warn('Could not fetch analytics data:', err);
      }

      if (user?._id && !studentMark) {
        try {
          const markRes = await API.get(`/labmarks/student/${labroomId}/${user._id}`);
          const fetchedMarkDoc = markRes?.data?.data?.markDoc || markRes?.data?.markDoc || markRes?.data;
          if (fetchedMarkDoc) {
            setStudentMark(fetchedMarkDoc);
          }
        } catch (err) {
          console.warn('Could not fetch student lab marks:', err);
        }
      }
    } catch (err) {
      console.error('Failed to load labroom:', err);
      setError(err.response?.data?.message || 'Failed to load labroom environment.');
    } finally {
      setLoading(false);
    }
  };

  const fetchClassDirectory = async (prefix) => {
    if (!prefix) return;
    try {
      setLoadingDirectory(true);
      const res = await API.get(`/labrooms/${labroomId}/available-students`);
      setClassDirectoryStudents(res.data?.data?.students || res.data?.students || []);
      setRejectedRolls(res.data?.data?.rejectedRolls || []);
    } catch (err) {
      console.warn('Could not load class prefix directory:', err);
      setClassDirectoryStudents([]);
    } finally {
      setLoadingDirectory(false);
    }
  };

  const handleToggleRejectStudent = async (rollNo) => {
    try {
      setRejectingRoll(rollNo);
      await API.patch(`/labrooms/${labroomId}/smart-reject`, { rollNo });
      const res = await API.get(`/labrooms/${labroomId}/available-students`);
      setClassDirectoryStudents(res.data?.data?.students || []);
      setRejectedRolls(res.data?.data?.rejectedRolls || []);
      setSelectedDirectoryRolls(prev => prev.filter(r => r !== rollNo));
      showToast(rollNo + ' updated in Smart Detect.', 'success');
    } catch (err) {
      showToast(err.response?.data?.message || 'Failed to update Smart Detect.', 'error');
    } finally {
      setRejectingRoll('');
    }
  };

  const fetchComplaints = async ({ peek = false } = {}) => {
    try {
      if (!peek) setLoadingComplaints(true);
      const res = await API.get(`/labrooms/${labroomId}/complaints${peek ? '?peek=1' : ''}`);
      // The backend returns this viewer's own unread count, so the badge is
      // per-staff-member rather than one shared flag for the whole labroom.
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
      await API.delete(`/labrooms/${labroomId}/complaints/${complaint._id}`);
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
      const res = await API.get(`/labmarks/pending-activities/${labroomId}`);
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
      const res = await API.get(`/labrooms/${labroomId}/recheck${peek ? '?peek=1' : ''}`);
      const data = res.data?.data || {};
      if (peek) {
        setRecheckUnreadCount(data.unreadCount || 0);
        return data;
      }
      setRecheckList(data.requests || []);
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
      await API.post(`/labrooms/${labroomId}/recheck`, {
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
      const res = await API.patch(`/labrooms/${labroomId}/recheck/penalty`, { penaltyMarks: Number(recheckPenaltyDraft) });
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
      const res = await API.patch(`/labrooms/${labroomId}/recheck/${request._id}/status`, payload);
      showToast(res.data?.message || 'Recheck updated.');
      await fetchRechecks();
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
      const res = await API.delete(`/labrooms/${labroomId}/recheck/${request._id}`);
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
      const res = await API.post(`/labmarks/auto-bypass/${labroomId}`, {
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

  useEffect(() => {
    if (labroomId && user?._id) fetchLabroomData();
  }, [labroomId, user?._id]);

  useEffect(() => {
    if (isAddStudentModalOpen && addModeType === 'smartDetect' && labroom?.sectionPrefix) {
      fetchClassDirectory(labroom.sectionPrefix);
    }
  }, [isAddStudentModalOpen, addModeType, labroom?.sectionPrefix]);

  const isLabInstructor = (labroom?.teacher?._id || labroom?.teacher)?.toString() === user?._id?.toString();
  const isAssignedTa = (labroom?.tas || []).some(
    (ta) => (ta?._id || ta)?.toString() === user?._id?.toString()
  );
  const isAdmin = user?.role === 'ADMIN';
  const isGlobalTeacher = user?.role === 'TEACHER';

  const isStaffOrAdmin = isAdmin || isGlobalTeacher || isLabInstructor || isAssignedTa;
  const isTeacherOrAdmin = isAdmin || isGlobalTeacher || isLabInstructor;

  useEffect(() => {
    if (isStaffOrAdmin && labroomId) {
      fetchRechecks({ peek: true });
      fetchComplaints({ peek: true });
    }
  }, [labroomId, isStaffOrAdmin]);

  const handleTabletClick = async (item, targetKey, category, filterUngraded = false) => {
    if (isStaffOrAdmin) {
      navigate(`/labrooms/${labroomId}/sheet/${targetKey}/${encodeURIComponent(item.title)}`, {
        state: { 
          totalMarks: item.totalMarks, 
          filterUngraded: filterUngraded, 
          filterUnassigned: filterUngraded 
        }
      });
      return;
    }
    setSelectedActivityItem({ item, targetKey, category });
  };

  // Editing/removing an existing announcement is narrower than posting one:
  // only the author, this labroom's assigned teacher, or an admin may do it.
  const canManageNotice = (notice) => {
    if (isAdmin) return true;
    if (labroom?.teacher && String(labroom.teacher._id || labroom.teacher) === String(user?._id)) return true;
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

      await API.post(`/labrooms/${labroomId}/notices`, {
        title: noticeTitle.trim(),
        content: noticeContent.trim(),
        attachment: uploadedAttachments[0] || null,
        attachments: uploadedAttachments
      });
      setNoticeTitle('');
      setNoticeContent('');
      setNoticeFiles([]);
      await fetchLabroomData();
      showToast('Lab notice published successfully!');
    } catch (err) {
      showToast(err.response?.data?.message || err.message || 'Failed to post lab notice.', 'error');
    } finally {
      setPostingNotice(false);
    }
  };

  const handleSendComplaint = async (e) => {
    e.preventDefault();
    if (!complaintText.trim()) return;

    setSendingComplaint(true);
    try {
      await API.post(`/labrooms/${labroomId}/complaints`, { message: complaintText.trim() });
      showToast('Anonymous lab feedback submitted successfully!');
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
    setEvaluationMode(null);
    setLinkConflict(null);
    setItemTitle('');
    setItemTotalMarks(10);
    setItemHasViva(false);
    setItemRefGradingEnabled(false);
    setItemRefRows([]);
    setItemRefChecking({});
    setItemOwnWeightage(100);
    setRangeStart('');
    setRangeEnd('');
    setItemMirrorLinked(false);
    showToast('Opening lab result sheet...');

    // hasViva rides along so the sheet shows the viva column immediately
    // instead of flashing the old layout until a refetch lands.
    const sheetState = { totalMarks: tMarks, hasViva: itemHasViva, ...itemRefState() };
    if (evaluationMode === 'range') {
      sheetState.filterRange = { start: Number(rangeStart), end: Number(rangeEnd) };
    }

    navigate(`/labrooms/${labroomId}/sheet/${catKey}/${encodeURIComponent(titleUsed)}`, {
      state: sheetState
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

      // Mirrored creation: one action creates the activity in both rooms and
      // records the pair, so every saved mark is copied to the classroom.
      if (itemMirrorLinked && itemLinkInfo?.categoryMapping) {
        try {
          await API.post(`/linking/LABROOM/${labroomId}/pair`, {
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

      await API.post(`/labrooms/${labroomId}/items`, {
        category: catKey,
        title: trimmedTitle,
        totalMarks: tMarks,
        hasViva: itemHasViva
      });

      finishCreateAndOpenSheet({ catKey, title: trimmedTitle, total: tMarks });
    } catch (err) {
      showToast(err.response?.data?.message || 'Failed to open lab result sheet.', 'error');
    } finally {
      setCreatingItem(false);
    }
  };

  /** Same three-way resolution as the classroom: rename this, suffix the peer, or name both. */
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
      selfTitle = labTitle;
      body.title = labTitle;
      body.peerTitle = classTitle;
    } else {
      setLinkConflict(null);
      return;
    }

    setCreatingItem(true);
    try {
      await API.post(`/linking/LABROOM/${labroomId}/pair`, body);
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
      formData.append('category', getCategoryTargetKey(excelCategory));
      formData.append('title', trimmedTitle);
      formData.append('totalMarks', excelTotalMarks);

      const res = await API.post(`/labrooms/${labroomId}/sync-excel`, formData, {
        headers: { 'Content-Type': 'multipart/form-data' }
      });

      setSyncReport(res.data?.data || res.data);
      showToast('Excel/CSV synced successfully!');
      fetchLabroomData();
    } catch (err) {
      showToast(err.response?.data?.message || 'Failed to parse and sync Excel file.', 'error');
    } finally {
      setSyncingExcel(false);
    }
  };

  const handleUpdateLabSettings = async (e) => {
    e.preventDefault();
    setUpdatingSettings(true);
    setSettingsError('');
    try {
      await API.patch(`/labrooms/${labroomId}/settings`, {
        labName: editLabName.trim(),
        sectionPrefix: editSectionPrefix.trim().toUpperCase(),
        maxCapacity: Number(editMaxCapacity),
        totalMarks: Number(editTotalMarks) || 100,
        placeholderTeacherName: editPlaceholderTeacher.trim(),
        colorKey: editColorKey,
        sessionalActivities: editSessionalActivities.map(a => ({
          category: a.category.trim(),
          allocatedMarks: Number(a.allocatedMarks) || 0
        }))
      });
      showToast('Labroom settings & activities updated successfully!');
      setSettingsError('');
      setIsSettingsModalOpen(false);
      fetchLabroomData();
    } catch (err) {
      const message = err.response?.data?.message || err.message || 'Failed to update lab settings.';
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
      const res = await API.post(`/labrooms/${labroomId}/lookup-student`, { rollInput: addDropInput.trim() });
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
      if (addModeType === 'shorthand') {
        const nums = studentRollInput.split(/[\s,]+/).filter(Boolean);
        if (nums.length === 0) throw new Error('Enter at least one roll number.');
        
        const prefix = (labroom?.sectionPrefix || '').trim().toUpperCase();
        const formattedRolls = nums.map(n => {
          if (/^\d+$/.test(n)) {
            return prefix + n.padStart(3, '0');
          }
          return n.toUpperCase();
        });

        await API.post(`/labrooms/add-drop-seniors`, { labroomId, rollNumbers: formattedRolls });
        showToast(`Successfully enrolled ${formattedRolls.length} students via shorthand!`);
      } else if (addModeType === 'range') {
        const start = parseInt(bulkStart, 10);
        const end = parseInt(bulkEnd, 10);
        if (isNaN(start) || isNaN(end) || start > end) throw new Error('Specify a valid numeric range.');
        await API.post(`/labrooms/add-bulk-range`, { labroomId, startRoll: start, endRoll: end });
        showToast(`Bulk range from ${start} to ${end} enrolled!`);
      } else if (addModeType === 'batch') {
        if (!lookupTargetStudent) throw new Error('Please lookup and verify the student first.');
        await API.post(`/labrooms/add-student-by-roll`, { labroomId, rollInput: lookupTargetStudent.rollNo || addDropInput.trim() });
        showToast(`Student ${lookupTargetStudent.name} enrolled successfully!`);
      } else if (addModeType === 'smartDetect') {
        if (selectedDirectoryRolls.length === 0) throw new Error('Please select at least one student from the directory.');
        const selectedIds = classDirectoryStudents
          .filter(st => selectedDirectoryRolls.includes(st.rollNo))
          .map(st => st._id);
        await API.post(`/labrooms/${labroomId}/bulk-approve`, { studentIds: selectedIds });
        showToast(`Successfully enrolled ${selectedDirectoryRolls.length} students!`);
      }

      setIsAddStudentModalOpen(false);
      setStudentRollInput('');
      setBulkStart('');
      setBulkEnd('');
      setAddDropInput('');
      setLookupTargetStudent(null);
      setSelectedDirectoryRolls([]);
      fetchLabroomData();
    } catch (err) {
      setAddStudentError(err.response?.data?.message || err.message || 'Failed lab enrollment.');
    } finally {
      setAddingStudent(false);
    }
  };

  const handleRemoveStudent = async (studentId, studentName) => {
    const confirmed = await confirmDialog({
      title: 'Remove student from lab?',
      message: `${studentName || 'This student'} will be removed from this lab.`,
      confirmLabel: 'Remove student',
      cancelLabel: 'Cancel',
      tone: 'danger',
    });
    if (!confirmed) return;
    try {
      await API.delete(`/labrooms/${labroomId}/students/${studentId}`);
      showToast('Student removed from labroom!');
      fetchLabroomData();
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
          message: 'Password must be at least 6 characters.',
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

  const handleDeleteLabroomSubmit = async (e) => {
    e.preventDefault();
    if (deleteInputName.trim() !== labroom.labName.trim()) return;

    setDeletingLab(true);
    setError('');

    try {
      await API.delete(`/labrooms/${labroomId}`);
      clearCacheByPrefix('dashboard:courses:');
      navigate('/', { replace: true });
    } catch (err) {
      setError(err.response?.data?.message || 'Failed to delete labroom.');
      setDeletingLab(false);
    }
  };

  const handleLookupTa = async (e) => {
    e.preventDefault();
    setTaSearching(true);
    setTaLookupResult(null);
    try {
      const res = await API.post(`/labrooms/${labroomId}/lookup-ta`, { rollNo: taRollNo.trim().toUpperCase() });
      setTaLookupResult(res.data.data);
    } catch (err) {
      setTaLookupResult({ status: 'not_found', message: err.response?.data?.message || 'User account not found.' });
    } finally {
      setTaSearching(false);
    }
  };

  const handleConfirmAddTa = async (userId) => {
    try {
      await API.post(`/labrooms/${labroomId}/add-ta`, { userId });
      showToast('Lab TA assigned successfully!');
      setIsTaModalOpen(false);
      setTaRollNo('');
      setTaLookupResult(null);
      fetchLabroomData();
    } catch (err) {
      showToast(err.response?.data?.message || 'Failed to assign lab TA.', 'error');
    }
  };

  const handleLookupTeacher = async (e) => {
    e.preventDefault();
    setTeacherSearching(true);
    setTeacherLookupResult(null);
    try {
      const res = await API.post(`/labrooms/${labroomId}/lookup-teacher`, { rollNo: teacherRollNo.trim() });
      setTeacherLookupResult(res.data.data);
    } catch (err) {
      setTeacherLookupResult({ status: 'not_found', message: err.response?.data?.message || 'Instructor account not found.' });
    } finally {
      setTeacherSearching(false);
    }
  };

  const handleConfirmAssignTeacher = async (teacherId) => {
    try {
      await API.patch(`/labrooms/assign-teacher`, { labroomId, teacherId });
      showToast('Lab Instructor assigned successfully!');
      setIsAssignTeacherModalOpen(false);
      setTeacherRollNo('');
      setTeacherLookupResult(null);
      fetchLabroomData();
    } catch (err) {
      showToast(err.response?.data?.message || 'Failed to assign lab instructor.', 'error');
    }
  };

  const [isExportingSheet, setIsExportingSheet] = useState(false);

  // Fetches the result sheet from the server rather than rebuilding it in the
  // browser. The client-side version only emitted the activity columns and the
  // overall percentage, so total obtained marks, grade and grade point were missing
  // even though the backend already computed them correctly. One source of truth.
  //
  // mode: roster = names/ids only, current = activities with marks entered,
  // final = full weighted breakdown.
  const handleExportExcelSheet = async (mode = 'final') => {
    if (isExportingSheet) return;
    setIsExportingSheet(true);
    try {
      const res = await API.get(`/labmarks/export-excel/${labroomId}`, {
        params: { mode },
        responseType: 'blob'
      });

      // Prefer the filename the server chose so it stays in step with the room.
      const disposition = res.headers['content-disposition'] || '';
      const match = disposition.match(/filename="?([^";]+)"?/i);
      const fileName = match
        ? match[1]
        : `${labroom?.labName || 'Lab'}_${labroom?.sectionPrefix || ''}_Result_Sheet.xlsx`;

      const url = URL.createObjectURL(new Blob([res.data], {
        type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      }));
      const link = document.createElement('a');
      link.setAttribute('href', url);
      link.setAttribute('download', fileName);
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      URL.revokeObjectURL(url);

      showToast('Result sheet exported successfully!');
    } catch (err) {
      console.error(err);
      showToast(err.response?.data?.message || 'Failed to export lab results file.', 'error');
    } finally {
      setIsExportingSheet(false);
    }
  };

  if (loading) {
    return <LoadingScreen tone="lab" status="Syncing lab workspace…" />;
  }

  if (error || !labroom) {
    return (
      <div className="relative min-h-dvh overflow-x-hidden lm-canvas lm-acc-lab flex flex-col items-center justify-center p-4 text-slate-100">
        <div className="lm-topline" />
        <div className="lm-ambient" />
        <div className="bg-red-950/60 border border-red-500/40 rounded-3xl p-6 sm:p-8 text-center max-w-sm w-full space-y-4 shadow-xl">
          <ExclamationTriangleIcon className="w-8 h-8 mx-auto text-red-300" />
          <h2 className="font-extrabold text-sm text-slate-100">Lab Connection Error</h2>
          <p className="text-xs text-slate-300 break-words">{error || 'Labroom does not exist.'}</p>
          <button type="button" onClick={() => goBack('/')} className="lm-btn w-full">Dashboard</button>
        </div>
      </div>
    );
  }

  const activeStudents = (labroom.students || [])
    .filter(s => s && (s._id || s.name))
    .sort((a, b) => {
      const prefix = (labroom.sectionPrefix || '').toUpperCase();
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
  const reversedNotices = [...(labroom?.notices || [])].reverse();
  const latestNotice = reversedNotices[0];

  const sessionalActivitiesList = (labroom.sessionalActivities && labroom.sessionalActivities.length > 0)
    ? labroom.sessionalActivities
    : [{ category: 'Lab Tasks', allocatedMarks: 50 }, { category: 'Vivas', allocatedMarks: 30 }, { category: 'Lab Tests', allocatedMarks: 20 }];

  // Guard against stale or hand-edited `?tab=` values so an unknown or
  // unauthorized tab falls back to Overview instead of rendering a blank page.
  const validRoomTabs = new Set([
    'overview',
    ...(isStaffOrAdmin ? ['leaderboard'] : []),
    ...sessionalActivitiesList.map((a) => String(a.category || '').toLowerCase()),
  ]);
  const resolvedTab = validRoomTabs.has(activeTab) ? activeTab : 'overview';

  // Mirrors the weighted model in getLabroomAnalytics: each configured activity
  // contributes its CATEGORY percentage (all that category's marks combined)
//  weighted by allocatedMarks, normalised by the weights actually in play.
//
//  Three things this must get right, because the leaderboard falls back to it
//  whenever the analytics payload has no value for a category:
//   1. Bypassed ("B") entries drop out of BOTH sides - keeping their possible
//      marks would drag the percentage down for a student who was never asked.
//   2. Absent entries still count toward the possible total. Only skipping the
//      earned marks is correct; skipping the possible marks as well inflated
//      everyone else's percentage for that category.
//   3. A category with no marks for this student contributes nothing to either
//      side of the ratio. Folding its weight into the denominator while adding a
//      0% numerator made early-term students look like they had failed.
  const calculateStudentPercentages = (markDoc) => {
    if (!markDoc) return { overall: '0.00', letterGrade: '', gradePoint: 0, categories: {} };

    let totalActiveWeight = 0;
    let weightedEarnedSum = 0;
    const catPercentages = {};

    sessionalActivitiesList.forEach(act => {
      const targetKey = getCategoryTargetKey(act.category);
      const entries = markDoc[targetKey];
      const allocatedWeight = Number(act.allocatedMarks || 0);

      let catPercentSum = 0;
      let catCount = 0;
      const items = Array.isArray(entries) ? entries : (entries && entries.title ? [entries] : []);
      items.forEach(item => {
        if (!item || item.isBypassed) return;
        // Equal weight per evaluation, mirroring labWeights.sumCategory on the
        // server. Absent counts as a real 0%; bypassed is excluded entirely.
        const itemTotal = Number(item.totalMarks || 0);
        const itemObtained = item.isAbsent ? 0 : effectiveMarks(item);
        catPercentSum += itemTotal > 0 ? (itemObtained / itemTotal) * 100 : 0;
        catCount += 1;
      });

      if (catCount <= 0) {
        catPercentages[act.category] = '0.00';
        return;
      }

      const catPct = catPercentSum / catCount;
      catPercentages[act.category] = catPct.toFixed(2);
      if (allocatedWeight > 0) {
        weightedEarnedSum += catPct * allocatedWeight;
        totalActiveWeight += allocatedWeight;
      }
    });

    const overallPct = totalActiveWeight > 0 ? (weightedEarnedSum / totalActiveWeight) : 0;
    return {
      overall: overallPct.toFixed(2),
      // Best-effort local fallback only, for the rare case where the analytics row
      // is missing (e.g. offline). The server value wins whenever it is present,
      // so the two can never disagree about a graded student.
      letterGrade: markDoc.letterGrade || '',
      gradePoint: Number(markDoc.gradePoint ?? 0) || 0,
      categories: catPercentages
    };
  };

  // Generic class-wide stats shared with the classroom page. The lab has no
  // separate exam objects - mids/finals are array categories too - so every
  // graded entity here goes through the same category/item collectors.
  const getItemStats = (targetKey, itemTitle) =>
    getItemMarkStats(labAnalytics?.rankings, targetKey, itemTitle, studentMark ? [studentMark] : []);
  const getCategoryStats = (targetKey) => getCategoryMarkStats(labAnalytics?.rankings, targetKey);
  const getComponentStatsFor = (field) => getComponentStats(labAnalytics?.rankings, field);

  // Who graded a category for this student. Students only need one marker name,
  // so the last editor is preferred and duplicates are collapsed.
  const getCategoryMarker = (catName) => {
    if (!studentMark) return '';
    const entries = studentMark[getCategoryTargetKey(catName)];
    const list = Array.isArray(entries) ? entries : (entries ? [entries] : []);
    const names = [];
    list.forEach(entry => {
      const name = entry?.lastUpdatedByName || entry?.createdByName;
      if (name && !names.includes(name)) names.push(name);
    });
    return withActorRole(names.join(', '), labroom?.tas);
  };

  const getItemGradedCount = (targetKey, itemTitle) => {
    const rankings = labAnalytics?.rankings || [];
    if (rankings.length === 0) return 0;
    let graded = 0;

    rankings.forEach(r => {
      const doc = r.marksDoc || r;
      const scores = doc[targetKey] || r[targetKey] || [];
      const match = scores.find(s => s.title?.trim().toLowerCase() === itemTitle?.trim().toLowerCase());
      
      if (match && ((match.obtainedMarks !== undefined && match.obtainedMarks !== null && !isNaN(match.obtainedMarks)) || match.isAbsent === true)) {
        graded++;
      }
    });
    
    return graded;
  };

  // The lab's allocated total solid marks, and the sum of the configured activity
  // percentages. Teachers are not forced to make the percentages add up to
  // exactly 100, so every contribution below is expressed relative to whatever
  // they actually entered - that keeps the displayed marks reconciling with the
  // overall percentage instead of quietly disagreeing with it.
  const labTotalMarks = Number(labroom?.totalMarks) || 100;
  const labWeightTotal = (() => {
    const sum = (Array.isArray(labroom?.sessionalActivities) ? labroom.sessionalActivities : [])
      .reduce((acc, a) => acc + (Number(a.allocatedMarks) || 0), 0);
    return sum > 0 ? sum : 100;
  })();

  // A student's final marks out of the lab total. The analytics row carries them
  // already; derive from the row's percentage if an older payload is missing the
  // field. Reads only from `rankings` so it stays safe to evaluate here, before
  // studentAnalyticsData is declared further down the component body.
  const studentLabMarks = (() => {
    const rankings = labAnalytics?.rankings || [];
    const me = rankings.find(r => (r.student?._id || r.student)?.toString() === user?._id?.toString());
    if (!me) return (0).toFixed(2);
    const rowTotal = Number(me.totalMarks) || labTotalMarks;
    if (me.finalMarks !== undefined && me.finalMarks !== null) return Number(me.finalMarks).toFixed(2);
    const pct = Number(me.overallPercentage ?? me.percentage ?? 0);
    return ((pct / 100) * rowTotal).toFixed(2);
  })();

  const getStudentRankInfo = () => {
    const rankings = labAnalytics?.rankings || [];
    if (rankings.length === 0 || !user?._id) {
      return { rank: 'Pending', total: activeStudents.length };
    }
    
    const sorted = [...rankings].sort((a, b) => {
      const docA = a.marksDoc || a;
      const docB = b.marksDoc || b;
      const calcA = Number(a.overallPercentage || a.percentage || calculateStudentPercentages(docA).overall || 0);
      const calcB = Number(b.overallPercentage || b.percentage || calculateStudentPercentages(docB).overall || 0);
      return calcB - calcA;
    });

    const currentUserIdStr = user._id.toString();
    const index = sorted.findIndex(r => {
      const studentIdObj = r.student?._id || r.student || r.studentId;
      if (!studentIdObj) return false;
      return studentIdObj.toString() === currentUserIdStr;
    });

    if (index === -1) return { rank: 'Pending', total: activeStudents.length };
    return { rank: `#${index + 1}`, total: rankings.length };
  };

  const getStudentAnalyticsData = () => {
    const rankings = labAnalytics?.rankings || [];
    const currentUserIdStr = user?._id?.toString();

    let found = null;
    if (rankings.length > 0 && currentUserIdStr) {
      found = rankings.find(r => {
        const studentIdObj = r.student?._id || r.student || r.studentId;
        if (!studentIdObj) return false;
        return studentIdObj.toString() === currentUserIdStr;
      });
    }

    if (!found) {
      const local = calculateStudentPercentages(studentMark);
      const localOverall = Number(local.overall || 0);
      const localObtained = Number(((localOverall / 100) * labTotalMarks).toFixed(2));
      const fallbackComponents = sessionalActivitiesList.map((act) => {
        const weight = Number(act.allocatedMarks) || 0;
        const maxMarks = Number(((weight / labWeightTotal) * labTotalMarks).toFixed(2));
        const pct = Number(local.categories?.[act.category] || 0);
        const targetKey = getCategoryTargetKey(act.category);
        const entries = studentMark?.[targetKey];
        const items = Array.isArray(entries) ? entries : (entries && entries.title ? [entries] : []);
        const isGraded = items.some((it) => it && !it.isBypassed && (it.isGraded !== false || it.isAbsent === true));
        const solidMarks = Number(((pct / 100) * maxMarks).toFixed(2));
        return {
          label: act.category,
          key: targetKey,
          weight,
          percentage: Number(pct.toFixed(2)),
          solidMarks: isGraded ? solidMarks : 0,
          maxMarks,
          graded: isGraded
        };
      });
      const gradedObtained = fallbackComponents.reduce((s, c) => s + (c.graded ? c.solidMarks : 0), 0);
      const gradedTotal = fallbackComponents.reduce((s, c) => s + (c.graded ? c.maxMarks : 0), 0);
      return {
        ...local,
        currentMarks: {
          obtained: localObtained,
          total: labTotalMarks,
          percentage: Number(localOverall.toFixed(2)),
          letterGrade: local.letterGrade,
          gradePoint: local.gradePoint,
          gradedObtained: Number(gradedObtained.toFixed(2)),
          gradedTotal: Number(gradedTotal.toFixed(2)),
          gradedPercentage: gradedTotal > 0 ? Number(((gradedObtained / gradedTotal) * 100).toFixed(2)) : 0,
          components: fallbackComponents
        }
      };
    }

    const doc = found.marksDoc || found;
    let overallVal = found.overallPercentage || found.percentage || found.totalPercentage;
    let catPercentages = {};

    sessionalActivitiesList.forEach(act => {
      const targetKey = getCategoryTargetKey(act.category);
      const val = found[targetKey + 'Percentage'] || found[act.category.toLowerCase() + 'Percentage'] || found[act.category.toLowerCase()] || found[act.category];
      if (val !== undefined && val !== null && !isNaN(val)) {
        catPercentages[act.category] = Number(val).toFixed(2);
      }
    });

    if (overallVal === undefined || overallVal === null || isNaN(overallVal)) {
      const calculated = calculateStudentPercentages(doc);
      overallVal = calculated.overall;
      if (Object.keys(catPercentages).length === 0) {
        catPercentages = calculated.categories;
      }
    }

    const overallNum = Number(overallVal || 0);
    const finalMarksNum = Number(found.finalMarks ?? ((overallNum / 100) * labTotalMarks));
    const letterGrade = found.letterGrade || doc.letterGrade || '';
    const gradePoint = Number(found.gradePoint ?? doc.gradePoint ?? 0) || 0;

    return {
      overall: overallNum.toFixed(2),
      // Server-authoritative, with the stored doc as a fallback for records saved
      // before lab grades were cached.
      letterGrade,
      gradePoint,
      categories: catPercentages,
      currentMarks: found.currentMarks || {
        obtained: Number(finalMarksNum.toFixed(2)),
        total: Number(found.totalMarks) || labTotalMarks,
        percentage: Number(overallNum.toFixed(2)),
        letterGrade,
        gradePoint,
        gradedObtained: 0,
        gradedTotal: 0,
        gradedPercentage: 0,
        components: []
      }
    };
  };

  const getSortedLeaderboard = () => {
    const rankings = labAnalytics?.rankings || [];
    if (rankings.length === 0) return [];

    return [...rankings].sort((a, b) => {
      const docA = a.marksDoc || a;
      const docB = b.marksDoc || b;
      let scoreA = Number(a.overallPercentage || a.percentage || calculateStudentPercentages(docA).overall || 0);
      let scoreB = Number(b.overallPercentage || b.percentage || calculateStudentPercentages(docB).overall || 0);

      if (leaderboardFilter !== 'overall') {
        const targetKey = getCategoryTargetKey(leaderboardFilter);
        const calcA2 = calculateStudentPercentages(docA);
        const calcB2 = calculateStudentPercentages(docB);
        const catMatchA = Object.keys(calcA2.categories).find(k => k.toLowerCase() === leaderboardFilter.toLowerCase());
        const catMatchB = Object.keys(calcB2.categories).find(k => k.toLowerCase() === leaderboardFilter.toLowerCase());
        scoreA = Number(a[targetKey + 'Percentage'] || a[leaderboardFilter.toLowerCase() + 'Percentage'] || a[leaderboardFilter + 'Percentage'] || calcA2.categories[leaderboardFilter] || (catMatchA ? calcA2.categories[catMatchA] : 0)) || 0;
        scoreB = Number(b[targetKey + 'Percentage'] || b[leaderboardFilter.toLowerCase() + 'Percentage'] || b[leaderboardFilter + 'Percentage'] || calcB2.categories[leaderboardFilter] || (catMatchB ? calcB2.categories[catMatchB] : 0)) || 0;
      }

      return scoreB - scoreA;
    });
  };

  const openStudentProfile = (student) => {
    const rankings = labAnalytics?.rankings || [];
    const studentId = student?._id;

    const sortedRankings = [...rankings].sort((a, b) => {
      const docA = a.marksDoc || a;
      const docB = b.marksDoc || b;
      const calcA = Number(a.overallPercentage || a.percentage || calculateStudentPercentages(docA).overall || 0);
      const calcB = Number(b.overallPercentage || b.percentage || calculateStudentPercentages(docB).overall || 0);
      return calcB - calcA;
    });

    const foundIdx = sortedRankings.findIndex(r => {
      const rid = r.student?._id || r.student || r.studentId;
      return rid?.toString() === studentId?.toString();
    });

    const found = foundIdx >= 0 ? sortedRankings[foundIdx] : null;
    const marksDoc = found?.marksDoc || found || {};

    const studentsInLab = activeStudents.find(s => (s._id || s)?.toString() === studentId?.toString());

    const categPcts = calculateStudentPercentages(marksDoc);
    const hasBypassed = Object.values(marksDoc || {}).some(
      (entries) => Array.isArray(entries) && entries.some((e) => e?.isBypassed)
    );
    setProfileStudent({
      _id: student?._id || studentId,
      name: student?.name || studentsInLab?.name || 'Unknown Student',
      rollNo: student?.rollNo || studentsInLab?.rollNo || 'N/A',
      email: student?.email || studentsInLab?.email || '',
      rank: foundIdx >= 0 ? `#${foundIdx + 1}` : 'Pending',
      overall: Number(found?.overallPercentage || found?.percentage || categPcts.overall || 0).toFixed(2),
      // Server-authoritative grade point, with the stored doc as a fallback for
      // records saved before lab grades were cached.
      letterGrade: found?.letterGrade || marksDoc.letterGrade || '',
      gradePoint: Number(found?.gradePoint ?? marksDoc.gradePoint ?? 0) || 0,
      categories: categPcts.categories,
      hasBypassed,
      marksDoc
    });
    setIsStudentProfileModalOpen(true);
  };

  const getTotalPendingGradingCount = () => {
    let totalItemsCount = 0;
    let totalExpectedGrades = 0;
    let totalGradedSoFar = 0;

    sessionalActivitiesList.forEach(act => {
      const targetKey = getCategoryTargetKey(act.category);
      const items = labroom[targetKey] || [];
      totalItemsCount += items.length;
      items.forEach(item => {
        totalGradedSoFar += getItemGradedCount(targetKey, item.title);
      });
    });

    totalExpectedGrades = totalItemsCount * totalStudentsCount;
    return Math.max(0, totalExpectedGrades - totalGradedSoFar);
  };

  const studentRankInfo = getStudentRankInfo();
  const studentAnalyticsData = getStudentAnalyticsData();
  const totalPendingCount = getTotalPendingGradingCount();
  const isStudentViewer = user?.role === 'STUDENT' && !isAssignedTa;
  const classAverageOverall = Number(
    labAnalytics?.classAverages?.overallLabPercentage
      ?? labAnalytics?.classAverages?.overallPercentage
      ?? labAnalytics?.averageOverallPercentage
      ?? 0
  ) || 0;
  const classAverageMarks = Number(labAnalytics?.classAverages?.overallMarks ?? 0) || 0;
  const classAverageGpa = Number(labAnalytics?.classAverages?.averageGradePoint ?? 0) || 0;
  const evaluatedStudentsCount = labAnalytics?.rankings?.length || 0;
  const evaluatedPercent = totalStudentsCount > 0
    ? Math.min(100, Math.round((evaluatedStudentsCount / totalStudentsCount) * 100))
    : 0;

  return (
    <div className="lm-room-page lm-room-theme-lab relative min-h-dvh overflow-x-hidden lm-canvas lm-acc-lab flex flex-col justify-between px-4 sm:px-6 lg:px-8 py-4 sm:py-5 text-slate-100 selection:bg-orange-300 selection:text-slate-950">

      <div className="lm-topline" />
      <div className="lm-ambient" />

      {toastMessage && (
        <div className="fixed top-20 sm:top-5 left-1/2 -translate-x-1/2 z-[100] px-4 w-full max-w-sm pointer-events-none">
          <div className={`lm-toast flex items-center gap-3 px-4 py-3 ${
            toastType === 'success' ? 'border-emerald-500/40 text-emerald-300' : 'border-red-500/40 text-red-300'
          }`}>
            {toastType === 'success'
              ? <CheckIcon className="w-4 h-4 shrink-0" />
              : <ExclamationTriangleIcon className="w-4 h-4 shrink-0" />}
            <p className="text-xs font-extrabold uppercase tracking-wide text-slate-100 break-words min-w-0">{toastMessage}</p>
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
            <BeakerIcon className="w-5 h-5" />
          </span>
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1 min-w-0">
              <h1 className="lm-room-title lm-title text-[1.05rem] sm:text-xl leading-tight break-words min-w-0">{labroom.labName}</h1>
              <span className="lm-room-pill lm-room-pill-accent shrink-0">
                <BeakerIcon className="w-3 h-3" />
                Lab
              </span>
            </div>
            <p className="lm-room-meta mt-0.5 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 break-words">
              <span>{labroom.sectionPrefix}</span>
              <span className="sep">•</span>
              <span>{labroom.students?.length || 0} students</span>
            </p>
          </div>
        </div>

        <ScrollStrip label="Lab controls" className="px-0.5 lm-strip-wrap-wide">
          {user?.role === 'STUDENT' && !isAssignedTa && (
            <button onClick={() => setIsComplaintModalOpen(true)} className="lm-btn-ghost uppercase text-blue-300 border border-blue-500/30">
              <ExclamationTriangleIcon className="w-4 h-4" />
              Complaints
            </button>
          )}
          <button
            type="button"
            onClick={() => navigate(`/labroom/${labroomId}/attendance`)}
            className="lm-btn-ghost uppercase text-emerald-300 border border-emerald-500/30"
          >
            <ClipboardDocumentCheckIcon className="w-4 h-4" />
            Attendance
          </button>
          {isStaffOrAdmin && (
            <>
              <button
                onClick={() => {
                  setIsViewComplaintsModalOpen(true);
                  fetchComplaints();
                }}
                className="lm-btn-ghost uppercase text-cyan-300 border border-cyan-500/30 relative"
              >
                <ChatBubbleLeftRightIcon className="w-4 h-4" />
                Feedback
                {complaintUnreadCount > 0 && (
                  <span className="lm-badge border-cyan-400/40 bg-cyan-500/20 text-cyan-200 font-mono">
                    {complaintUnreadCount}
                  </span>
                )}
              </button>
              <button
                onClick={openRecheckInbox}
                className="lm-btn-ghost uppercase text-rose-300 border border-rose-500/30 relative"
              >
                <ExclamationTriangleIcon className="w-4 h-4" />
                Recheck Requests
                {recheckUnreadCount > 0 && (
                  <span className="lm-badge border-rose-400/40 bg-rose-500/20 text-rose-200 font-mono">
                    {recheckUnreadCount}
                  </span>
                )}
              </button>
              {isTeacherOrAdmin && (
                <button
                  onClick={() => {
                    setAutoBypassCategory(sessionalActivitiesList[0]?.category || '');
                    setAutoBypassCount(1);
                    setIsAutoBypassModalOpen(true);
                  }}
                  className="lm-btn-ghost uppercase text-amber-300 border border-amber-500/30"
                >
                  <ShieldCheckIcon className="w-4 h-4" />
                  Auto-bypass
                </button>
              )}
              <ExportMenu
                icon={ChartBarIcon}
                busy={isExportingSheet}
                buttonClassName="lm-btn-ghost uppercase text-emerald-300 border border-emerald-500/30"
                items={[
                  { key: 'roster', label: 'Blank Roster', hint: 'Names and roll numbers only, no marks', onClick: () => handleExportExcelSheet('roster') },
                  { key: 'current', label: 'Current Result', hint: 'Only activities that have marks entered', onClick: () => handleExportExcelSheet('current') },
                  { key: 'final', label: 'Final Result', hint: 'Every activity and weighted breakdown', onClick: () => handleExportExcelSheet('final') }
                ]}
              />
            </>
          )}
          <button onClick={() => setIsMembersModalOpen(true)} className="lm-btn-ghost uppercase text-cyan-300 border border-cyan-500/30">
            <UserGroupIcon className="w-4 h-4" />
            Roster
          </button>
          {isAdmin && <button onClick={() => setIsAssignTeacherModalOpen(true)} className="lm-btn-ghost uppercase text-purple-300 border border-purple-500/30"><PlusIcon className="w-4 h-4" />Instructor</button>}
          {isTeacherOrAdmin && <button onClick={() => setIsTaModalOpen(true)} className="lm-btn-ghost uppercase text-blue-300"><PlusIcon className="w-4 h-4" />TA</button>}
          {isStaffOrAdmin && (
            <>
              <button onClick={() => setIsAddStudentModalOpen(true)} className="lm-btn-ghost uppercase text-blue-300"><PlusIcon className="w-4 h-4" />Student</button>
              <button onClick={() => setIsExcelModalOpen(true)} className="lm-btn-ghost uppercase text-blue-300"><ChartBarIcon className="w-4 h-4" />Upload Sync</button>
              <button onClick={() => setIsItemModalOpen(true)} className="lm-btn uppercase"><PlusIcon className="w-4 h-4" />Evaluation</button>
              {isStaffOrAdmin && (
                <button type="button" onClick={() => setIsAssignmentModalOpen(true)} className="lm-btn-ghost shrink-0 border-violet-500/40 text-violet-200 hover:text-violet-100">
                  <ClipboardDocumentListIcon className="w-4 h-4" />
                  Assign Work
                </button>
              )}
            </>
          )}
          {isTeacherOrAdmin && <button type="button" onClick={() => { setSettingsTab('general'); setSettingsError(''); setIsSettingsModalOpen(true); }} className="lm-btn-ghost uppercase text-slate-200"><Cog6ToothIcon className="w-4 h-4" />Settings</button>}
          {isAssignedTa && !isTeacherOrAdmin && <button type="button" onClick={() => setIsBypassModalOpen(true)} className="lm-btn-ghost uppercase text-slate-200"><ShieldCheckIcon className="w-4 h-4" />Bypass Limits</button>}
        </ScrollStrip>
        </div>
      </header>

      <main className="relative z-10 w-full max-w-6xl mx-auto my-5 sm:my-6 space-y-4 sm:space-y-6 flex-grow min-w-0">
        {user?.role === 'STUDENT' && <AssignmentNoticeBar assignments={myAssignments} roomType="LABROOM" roomId={labroomId} />}

        {/* NOTICE BOARD SECTION */}
        <section className="lm-panel min-w-0 p-4 sm:p-5 lg:p-6 space-y-4 sm:space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 border-b border-white/[0.08] pb-2.5 sm:pb-3">
            <div className="flex min-w-0 items-center gap-2.5">
              <span className="lm-panel-icon"><MegaphoneIcon className="h-4 w-4" /></span>
              <div className="min-w-0">
                <p className="lm-panel-eyebrow">Announcements</p>
                <h2 className="lm-panel-title text-sm sm:text-base leading-tight break-words">Notice Board</h2>
              </div>
            </div>
            {labroom?.notices?.length > 0 && (
              <button type="button" onClick={() => setShowAllNotices(!showAllNotices)} className="lm-chip ml-auto px-2.5 py-1.5">
                {showAllNotices ? 'Show Latest Only' : `View All (${labroom.notices.length})`}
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
                    <PaperClipIcon className="w-4 h-4 shrink-0 text-orange-300" />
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
                            <DocumentTextIcon className="w-5 h-5 text-slate-500" />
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
                <p className="text-sm text-slate-400">No announcements posted yet.</p>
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
                      await API.patch(`/labrooms/${labroomId}/notices/${n._id}`, { title, content });
                      await fetchLabroomData();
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
                      await API.delete(`/labrooms/${labroomId}/notices/${n._id}`);
                      await fetchLabroomData();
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
                busy={busyNoticeId === (latestNotice?._id || '')}
                onEdit={async ({ title, content }) => {
                  setBusyNoticeId(latestNotice?._id || '');
                  try {
                    await API.patch(`/labrooms/${labroomId}/notices/${latestNotice?._id}`, { title, content });
                    await fetchLabroomData();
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
                  setBusyNoticeId(latestNotice?._id || '');
                  try {
                    await API.delete(`/labrooms/${labroomId}/notices/${latestNotice?._id}`);
                    await fetchLabroomData();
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

        {/* NAVIGATION TABS WITH ACTIVITY COUNTS */}
        <div className="lm-tab-dock min-w-0">
          <ScrollStrip label="Lab sections" className="px-0.5">
            <button onClick={() => setActiveTab('overview')} aria-pressed={resolvedTab === 'overview'} className={`lm-chip ${resolvedTab === 'overview' ? 'lm-chip-active' : ''}`}>
              <ChartBarIcon className="w-3.5 h-3.5" />
              Overview
            </button>

            {isStaffOrAdmin && (
              <button onClick={() => setActiveTab('leaderboard')} aria-pressed={resolvedTab === 'leaderboard'} className={`lm-chip ${resolvedTab === 'leaderboard' ? 'lm-chip-active' : ''}`}>
                <TrophyIcon className="w-3.5 h-3.5" />
                Lab Leaderboard
              </button>
            )}

            {sessionalActivitiesList.map((act) => {
              const targetKey = getCategoryTargetKey(act.category);
              const count = (labroom[targetKey] || []).length;
              const isActive = resolvedTab === act.category.toLowerCase();
              return (
                <button key={act.category} onClick={() => setActiveTab(act.category.toLowerCase())} aria-pressed={isActive} className={`lm-chip ${isActive ? 'lm-chip-active' : ''}`}>
                  <FolderIcon className="w-3.5 h-3.5" />
                  <span>{act.category}</span>
                  <span className={`lm-badge ${isActive ? 'bg-slate-900/15 text-slate-950 border-slate-950/30' : 'text-slate-300'}`}>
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
                    <p className="lm-panel-eyebrow">{isStudentViewer ? 'Student Analytics' : 'Lab Intelligence'}</p>
                    <h2 className="lm-panel-title text-base sm:text-lg leading-tight break-words">
                      {isStudentViewer ? 'Your Lab Progress & Detailed Breakdown' : 'Lab Performance Summary & Deep Metrics'}
                    </h2>
                    <p className="mt-1 text-[11px] sm:text-xs leading-relaxed text-slate-400">
                      {isStudentViewer
                        ? 'Weighted standing across every configured lab activity.'
                        : `Cohort averages across ${sessionalActivitiesList.length} configured ${sessionalActivitiesList.length === 1 ? 'activity' : 'activities'} · ${labTotalMarks} total marks`}
                    </p>
                  </div>
                </div>
                <span className="lm-room-pill lm-room-pill-accent self-start shrink-0">
                  <ChartBarIcon className="h-3 w-3" />
                  {labWeightTotal}% weight
                </span>
              </div>

              <div className="lm-subcard p-3.5 sm:p-4 space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="lm-field-label">Assessment weightage</span>
                  <span className="font-mono text-[10px] text-slate-500">{sessionalActivitiesList.length} activities · {labTotalMarks} marks</span>
                </div>
                <div className="lm-weight-bar" aria-hidden="true">
                  {sessionalActivitiesList.map((act, i) => (
                    <span
                      key={`${act.category}-${i}`}
                      className={`lm-weight-seg ${i % 3 === 0 ? 'lm-weight-seg-s' : i % 3 === 1 ? 'lm-weight-seg-m' : 'lm-weight-seg-f'}`}
                      style={{ width: `${labWeightTotal > 0 ? ((Number(act.allocatedMarks) || 0) / labWeightTotal) * 100 : 0}%` }}
                    />
                  ))}
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {sessionalActivitiesList.map((act, i) => (
                    <span key={`${act.category}-legend-${i}`} className="lm-profile-legend">
                      <span className={`lm-dot ${i % 3 === 0 ? 'lm-dot-s' : i % 3 === 1 ? 'lm-dot-m' : 'lm-dot-f'}`} />
                      <span className="text-slate-300">{act.category}</span>
                      <strong className="font-mono text-slate-100">{Number(act.allocatedMarks) || 0}%</strong>
                    </span>
                  ))}
                </div>
              </div>

              {isStudentViewer ? (
                <div className="space-y-4">
                  <CurrentMarksCard roomType="lab" marks={studentAnalyticsData.currentMarks} />

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 sm:gap-4">
                    <div className="lm-metric lm-metric--blue">
                      <div className="flex items-center justify-between gap-2">
                        <span className="lm-metric-label">Overall Lab Percentage</span>
                        <ChartBarIcon className="w-4 h-4 text-sky-300/80 shrink-0" />
                      </div>
                      <span className="lm-metric-value">{studentAnalyticsData.overall}<small>%</small></span>
                      <div className="lm-metric-extra space-y-1.5">
                        <div className="lm-progress">
                          <span style={{ width: `${Math.max(0, Math.min(100, Number(studentAnalyticsData.overall) || 0))}%` }} />
                        </div>
                        <span className="lm-metric-sub">Overall standing {studentLabMarks} / {labTotalMarks}</span>
                        <div className="pt-0.5 flex flex-wrap items-center gap-2">
                          <GradeBadge grade={studentAnalyticsData.letterGrade} gradePoint={studentAnalyticsData.gradePoint} />
                          <span className="lm-profile-legend">Weighted total</span>
                        </div>
                      </div>
                    </div>
                    <div className="lm-metric lm-metric--cyan">
                      <div className="flex items-center justify-between gap-2">
                        <span className="lm-metric-label">Lab Standing & Rank</span>
                        <TrophyIcon className="w-4 h-4 text-cyan-300/80 shrink-0" />
                      </div>
                      <span className="lm-metric-value">{studentRankInfo.rank}<small> / {studentRankInfo.total}</small></span>
                      <span className="lm-metric-sub">Ranked by weighted lab percentage</span>
                    </div>
                  </div>

                  <div className="lm-subcard p-3.5 sm:p-4 space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="lm-field-label">Cohort spread · overall percentage</span>
                      <span className="lm-room-pill">{getComponentStatsFor('percentage').count || 0} graded</span>
                    </div>
                    <div className="lm-inset p-3">
                      <StatRangeBubbles stats={getComponentStatsFor('percentage')} mode="pct" accent="blue" />
                    </div>
                  </div>

                  <div className="space-y-3">
                    <div className="flex flex-wrap items-end justify-between gap-2">
                      <div>
                        <p className="lm-panel-eyebrow">Category Analytics</p>
                        <h3 className="lm-panel-title text-sm sm:text-base">Activity Category Breakdown</h3>
                      </div>
                      <span className="lm-room-pill">{sessionalActivitiesList.length} categories</span>
                    </div>
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                      {sessionalActivitiesList.map((act, i) => {
                        const catPct = Number(studentAnalyticsData.categories?.[act.category] || 0);
                        const classStats = getCategoryStats(getCategoryTargetKey(act.category));
                        const marker = getCategoryMarker(act.category);
                        const weight = Number(act.allocatedMarks) || 0;
                        const contrib = (labTotalMarks * (catPct / 100) * (weight / labWeightTotal));
                        const maxContrib = labTotalMarks * weight / labWeightTotal;
                        return (
                          <article key={`${act.category}-${i}`} className="lm-subcard p-3.5 sm:p-4 min-w-0 flex flex-col gap-3">
                            <div className="flex items-start justify-between gap-2.5 min-w-0">
                              <div className="flex items-center gap-2.5 min-w-0">
                                <span className="lm-activity-index">{String(i + 1).padStart(2, '0')}</span>
                                <div className="min-w-0">
                                  <h4 className="text-xs sm:text-sm font-extrabold text-slate-100 uppercase tracking-wide break-words">{act.category}</h4>
                                  <p className="lm-metric-sub !mt-0">Weight {weight}% of {labTotalMarks} marks</p>
                                </div>
                              </div>
                              <span className="lm-room-pill lm-room-pill-accent shrink-0">{catPct.toFixed(2)}%</span>
                            </div>
                            <div className="space-y-1.5">
                              <div className="lm-progress">
                                <span style={{ width: `${Math.max(0, Math.min(100, catPct))}%` }} />
                              </div>
                              <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 font-mono text-[10px] text-slate-400">
                                <span>Contributes <strong className="text-slate-100">{contrib.toFixed(2)}</strong> / {maxContrib.toFixed(2)} marks</span>
                                {marker && <span className="break-words">Marked by <strong className="text-slate-300">{marker}</strong></span>}
                              </div>
                            </div>
                            <div className="lm-inset p-2.5 space-y-2 mt-auto">
                              <div className="flex items-center justify-between gap-2">
                                <span className="lm-field-label">Class min / avg / max</span>
                                <span className="font-mono text-[10px] text-slate-500">{classStats.count > 0 ? `${classStats.count} graded` : 'No grades yet'}</span>
                              </div>
                              <StatRangeBubbles stats={classStats} mode="marks" total={classStats.total} accent="blue" />
                            </div>
                          </article>
                        );
                      })}
                    </div>
                  </div>
                </div>
              ) : (
                <div className="space-y-4">
                  <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-3">
                    <div className="lm-metric lm-metric--blue sm:col-span-2 xl:col-span-1">
                      <div className="flex items-center justify-between gap-2">
                        <span className="lm-metric-label">Overall Lab Average</span>
                        <ChartBarIcon className="w-4 h-4 text-sky-300/80 shrink-0" />
                      </div>
                      <span className="lm-metric-value">{classAverageOverall.toFixed(2)}<small>%</small></span>
                      <div className="lm-metric-extra space-y-1.5">
                        <div className="lm-progress">
                          <span style={{ width: `${Math.max(0, Math.min(100, classAverageOverall))}%` }} />
                        </div>
                        <span className="lm-metric-sub">Class avg marks {classAverageMarks.toFixed(2)} / {labTotalMarks}</span>
                      </div>
                    </div>
                    <div className="lm-metric lm-metric--cyan">
                      <div className="flex items-center justify-between gap-2">
                        <span className="lm-metric-label">Class Average GPA</span>
                        <SparklesIcon className="w-4 h-4 text-cyan-300/80 shrink-0" />
                      </div>
                      <span className="lm-metric-value">{classAverageGpa.toFixed(2)}<small> / 4.00</small></span>
                      <span className="lm-metric-sub">Mean of student grade points</span>
                    </div>
                    <div className="lm-metric lm-metric--emerald">
                      <div className="flex items-center justify-between gap-2">
                        <span className="lm-metric-label">Evaluated Students</span>
                        <UserGroupIcon className="w-4 h-4 text-emerald-300/80 shrink-0" />
                      </div>
                      <span className="lm-metric-value">{evaluatedStudentsCount}<small> / {totalStudentsCount}</small></span>
                      <div className="lm-metric-extra space-y-1.5">
                        <div className="lm-progress">
                          <span style={{ width: `${evaluatedPercent}%` }} />
                        </div>
                        <span className="lm-metric-sub">{evaluatedPercent}% of cohort evaluated</span>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => { if (totalPendingCount > 0) openPendingGrades(); }}
                      disabled={totalPendingCount <= 0}
                      className={`lm-metric lm-metric--amber w-full text-left sm:col-span-2 xl:col-span-1 ${totalPendingCount > 0 ? 'cursor-pointer' : 'cursor-default'}`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="lm-metric-label">Pending Grades</span>
                        <ClockIcon className="w-4 h-4 text-amber-300/80 shrink-0" />
                      </div>
                      <span className="lm-metric-value">{totalPendingCount}</span>
                      <span className="lm-metric-sub">
                        {totalPendingCount > 0 ? 'Open pending activities →' : 'All grading up to date'}
                      </span>
                    </button>
                  </div>

                  <div className="lm-subcard p-3.5 sm:p-4 space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="lm-field-label">Cohort spread · percentage & marks</span>
                      <span className="lm-room-pill">{evaluatedStudentsCount} evaluated</span>
                    </div>
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                      <div className="lm-inset p-3 space-y-2">
                        <span className="lm-field-label">Percentage min / avg / max</span>
                        <StatRangeBubbles stats={getComponentStatsFor('percentage')} mode="pct" accent="blue" showStudents />
                      </div>
                      <div className="lm-inset p-3 space-y-2">
                        <span className="lm-field-label">Marks min / avg / max</span>
                        <StatRangeBubbles stats={getComponentStatsFor('finalMarks')} mode="marks" total={labTotalMarks} accent="blue" showStudents />
                      </div>
                    </div>
                  </div>

                  <div className="space-y-3">
                    <div className="flex flex-wrap items-end justify-between gap-2">
                      <div>
                        <p className="lm-panel-eyebrow">Category Analytics</p>
                        <h3 className="lm-panel-title text-sm sm:text-base">Deep Category Breakdown (Lab Averages)</h3>
                      </div>
                      <span className="lm-room-pill">{sessionalActivitiesList.length} categories</span>
                    </div>
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                      {sessionalActivitiesList.map((act, i) => {
                        const targetKey = getCategoryTargetKey(act.category);
                        const stats = getCategoryStats(targetKey);
                        // Absent students contribute no score, so the range and
                        // headline average describe only students who were graded.
                        const avgVal = Number(stats.average.pct) || 0;
                        const weight = Number(act.allocatedMarks) || 0;
                        const contrib = (labTotalMarks * (avgVal / 100) * (weight / labWeightTotal));
                        const maxContrib = labTotalMarks * weight / labWeightTotal;
                        const catItems = labroom[targetKey] || [];
                        const catGraded = catItems.reduce((sum, item) => sum + getItemGradedCount(targetKey, item.title), 0);
                        const catExpected = catItems.length * totalStudentsCount;
                        const catProgress = catExpected > 0 ? Math.min(100, Math.round((catGraded / catExpected) * 100)) : 0;
                        return (
                          <article key={`${act.category}-${i}`} className="lm-subcard p-3.5 sm:p-4 min-w-0 flex flex-col gap-3">
                            <div className="flex items-start justify-between gap-2.5 min-w-0">
                              <div className="flex items-center gap-2.5 min-w-0">
                                <span className="lm-activity-index">{String(i + 1).padStart(2, '0')}</span>
                                <div className="min-w-0">
                                  <h4 className="text-xs sm:text-sm font-extrabold text-slate-100 uppercase tracking-wide break-words">{act.category}</h4>
                                  <p className="lm-metric-sub !mt-0">Weight {weight}% · {catItems.length} {catItems.length === 1 ? 'activity' : 'activities'}</p>
                                </div>
                              </div>
                              <span className="lm-room-pill lm-room-pill-accent shrink-0">{avgVal.toFixed(2)}%</span>
                            </div>
                            <div className="space-y-1.5">
                              <div className="lm-progress">
                                <span style={{ width: `${Math.max(0, Math.min(100, avgVal))}%` }} />
                              </div>
                              <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 font-mono text-[10px] text-slate-400">
                                <span>Class avg <strong className="text-slate-100">{contrib.toFixed(2)}</strong> / {maxContrib.toFixed(2)} marks</span>
                                <span>{catItems.length > 0 ? `${catProgress}% graded` : 'Not configured'}</span>
                              </div>
                            </div>
                            <div className="lm-inset p-2.5 space-y-2 mt-auto">
                              <div className="flex items-center justify-between gap-2">
                                <span className="lm-field-label">Class min / avg / max</span>
                                <span className="font-mono text-[10px] text-slate-500">{stats.count > 0 ? `${stats.count} graded` : 'No grades yet'}</span>
                              </div>
                              <StatRangeBubbles stats={stats} mode="marks" total={stats.total} accent="blue" showStudents />
                            </div>
                          </article>
                        );
                      })}
                    </div>
                  </div>
                </div>
              )}
            </section>

            {/* LAB PROFILE BOX */}
            <aside className="lm-profile-card p-4 sm:p-5">
              <div className="lm-profile-banner">
                <span className="lm-profile-avatar">
                  <BeakerIcon className="h-5 w-5" />
                </span>
                <div className="min-w-0 flex-1">
                  <p className="lm-panel-eyebrow">Lab Snapshot</p>
                  <h3 className="lm-panel-title text-sm sm:text-base leading-tight">Lab Profile</h3>
                </div>
                <span className="lm-room-pill lm-room-pill-accent shrink-0">
                  {labroom.sectionPrefix}
                </span>
              </div>

              <div className="space-y-2 text-xs">
                <div className="lm-profile-row">
                  <span className="lm-profile-label">Lab Code</span>
                  <span className="lm-profile-value font-mono font-bold text-slate-100">{labroom.sectionPrefix}-{labroomId.slice(-4).toUpperCase()}</span>
                </div>
                <div className="lm-profile-row">
                  <span className="lm-profile-label">Instructor</span>
                  <span className="lm-profile-value">{labroom.teacher?.name || labroom.placeholderTeacherName || 'TBA'}</span>
                </div>
                <div className="lm-profile-row">
                  <span className="lm-profile-label">Section</span>
                  <span className="lm-profile-value font-mono font-bold text-slate-100">{labroom.sectionPrefix}</span>
                </div>
                <div className="lm-profile-row">
                  <span className="lm-profile-label">Enrollment</span>
                  <span className="lm-profile-value font-mono">
                    <strong className="text-slate-100">{totalStudentsCount}</strong>
                    <span className="text-slate-500"> / </span>
                    {labroom.maxCapacity || 40} max
                  </span>
                </div>
                <div className="lm-profile-row">
                  <span className="lm-profile-label">TAs Assigned</span>
                  <span className="lm-profile-value font-mono font-bold text-slate-100">{(labroom.tas || []).length} Active TAs</span>
                </div>
              </div>

              <div className="pt-2 mt-auto">
                <button type="button" onClick={() => setIsMembersModalOpen(true)} className="lm-btn w-full">
                  <UserGroupIcon className="w-4 h-4" />
                  <span>View Full Lab Roster</span>
                  <ArrowRightIcon className="w-4 h-4" />
                </button>
              </div>
            </aside>
          </div>
        )}

        {/* LEADERBOARD TAB VIEW */}
        {resolvedTab === 'leaderboard' && isStaffOrAdmin && (
          <div className="lm-card p-4 sm:p-6 space-y-5">
            <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4 border-b border-white/5 pb-4">
              <div className="min-w-0">
                <h3 className="text-base font-black text-slate-100 uppercase tracking-wider flex items-center gap-2">
                  <TrophyIcon className="w-4 h-4 text-orange-300 shrink-0" />
                  Lab Leaderboard & Standings
                </h3>
                <p className="text-xs text-slate-400 mt-1">Rankings across all students evaluated in this lab.</p>
              </div>

              <div className="lm-scroll-x -mx-1 px-1 w-full sm:w-auto sm:mx-0 sm:px-0">
                <div className="flex items-center gap-1.5 min-w-max w-max">
                  {[
                    { key: 'overall', label: 'Overall' },
                    ...sessionalActivitiesList.map(a => ({ key: a.category.toLowerCase(), label: a.category }))
                  ].map((filter) => (
                    <button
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

            <div className="lm-scroll-x rounded-xl">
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
                      <td colSpan="5" className="text-center py-10 text-slate-500 italic">No lab evaluation rankings generated yet. Start grading students to populate leaderboard.</td>
                    </tr>
                  ) : (
                    getSortedLeaderboard().map((entry, idx) => {
                      const studentObj = entry.student || {};
                      const studentName = studentObj.name || 'Unknown Student';
                      const studentRoll = studentObj.rollNo || 'N/A';
                      const doc = entry.marksDoc || entry;

                      let currentScore = entry.overallPercentage || entry.percentage || calculateStudentPercentages(doc).overall;
                      if (leaderboardFilter !== 'overall') {
                        const targetKey = getCategoryTargetKey(leaderboardFilter);
                        const calcEntry = calculateStudentPercentages(doc);
                        const catMatch = Object.keys(calcEntry.categories).find(k => k.toLowerCase() === leaderboardFilter.toLowerCase());
                        currentScore = entry[targetKey + 'Percentage'] || entry[leaderboardFilter.toLowerCase() + 'Percentage'] || entry[leaderboardFilter + 'Percentage'] || calcEntry.categories[leaderboardFilter] || (catMatch ? calcEntry.categories[catMatch] : 0) || 0;
                      }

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
                          <td className="font-mono text-cyan-400 font-bold break-all">{studentRoll}</td>
                          <td className="text-slate-100 font-medium">
                            <div className="flex items-center gap-2.5 min-w-0">
                              <span className="truncate min-w-0">{studentName}</span>
                              {isStaffOrAdmin && (
                                <button type="button" onClick={() => openStudentProfile(studentObj)} className="lm-btn-ghost shrink-0 text-[9px] px-2 py-1">
                                  <EyeIcon className="w-3.5 h-3.5" />
                                  Profile
                                </button>
                              )}
                            </div>
                          </td>
                          <td className="whitespace-nowrap">
                            <GradeBadge grade={entry.letterGrade || doc.letterGrade} gradePoint={entry.gradePoint ?? doc.gradePoint ?? 0} compact />
                          </td>
                          <td className="font-mono font-extrabold text-emerald-400 text-right whitespace-nowrap">
                            {Number(currentScore || 0).toFixed(2)}%
                            {leaderboardFilter === 'overall' && (
                              <span className="block text-[9px] sm:text-[10px] text-slate-400 font-normal">
                                {Number(entry.finalMarks ?? (Number(currentScore || 0) / 100) * (Number(labroom?.totalMarks) || 100)).toFixed(2)}/{Number(entry.totalMarks) || Number(labroom?.totalMarks) || 100} marks
                              </span>
                            )}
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
          const targetKey = getCategoryTargetKey(cat);
          // The activity cards in the sessional tab are intentionally newest /
          // highest first (Quiz 3, Quiz 2, Quiz 1). Marksheets stay ascending.
          const itemsList = sortActivitiesDescending(labroom[targetKey] || []);

          return (
            <div key={cat} className="lm-card p-4 sm:p-6 space-y-4 min-w-0">
              <div className="flex flex-col gap-3 border-b border-white/[0.07] pb-3.5">
                <div className="flex flex-wrap items-center justify-between gap-2.5">
                  <div className="flex items-center gap-2.5 min-w-0">
                    <span className="inline-grid h-9 w-9 shrink-0 place-items-center rounded-xl border border-blue-300/20 bg-blue-400/10 text-blue-200">
                      <FolderIcon className="w-4 h-4" />
                    </span>
                    <div className="min-w-0">
                      <p className="lm-eyebrow text-[10px]">Lab Activity Portal</p>
                      <h3 className="text-sm sm:text-base font-extrabold text-slate-100 uppercase tracking-wider min-w-0 break-words">{cat}</h3>
                    </div>
                  </div>
                  {isStaffOrAdmin && (
                    <button
                      type="button"
                      onClick={() => navigate(`/labrooms/${labroomId}/complete/${targetKey}`, {
                        state: {
                          categoryLabel: cat,
                          allocatedMarks: labWeightTotal > 0 ? Number(((labTotalMarks * (Number(act.allocatedMarks) || 0)) / labWeightTotal).toFixed(2)) : 0
                        }
                      })}
                      className="lm-btn-ghost shrink-0 !px-3.5 !py-2 text-[11px] border-blue-300/30 text-blue-100 hover:text-white"
                    >
                      <RectangleStackIcon className="w-4 h-4" />
                      Complete Marksheet
                    </button>
                  )}
                </div>
                <span className="lm-alloc-note [--alloc-accent:#8fc7ff]">
                  <span className="lm-alloc-label">Allocated Weight</span>
                  <strong>{Number(act.allocatedMarks) || 0}%</strong>
                  <span>of {labTotalMarks} marks</span>
                </span>
              </div>
              {itemsList.length === 0 ? (
                <div className="lm-inset p-6 text-center">
                  <p className="text-slate-500 text-xs italic">No {cat.toLowerCase()} created yet.</p>
                </div>
              ) : (
                <div className="space-y-4">
                  {itemsList.map((item, idx) => {
                    const rawCat = studentMark?.[targetKey];
                    const studentItemScore = Array.isArray(rawCat)
                      ? rawCat.find(e => e?.title?.trim().toLowerCase() === item.title?.trim().toLowerCase()) || null
                      : null;
                    const itemStats = getItemStats(targetKey, item.title);
                    const gradedCount = getItemGradedCount(targetKey, item.title);
                    const ungradedCount = Math.max(0, totalStudentsCount - gradedCount);

                    const rawObtained = studentItemScore?.obtainedMarks ?? 0;
                    const total = Number(item.totalMarks || 10);
                    const hasFile = studentItemScore?.file && studentItemScore.file.url;

                    // On a viva-gated activity the number that counts is the adjusted
                    // one, so that is what every readout below shows. The raw score is
                    // still labelled separately so a student can see both.
                    const obtained = effectiveMarks(studentItemScore);
                    const isVivaGated = !!studentItemScore?.hasViva;
                    const vivaScore = studentItemScore?.vivaMarks;
                    // A referenced activity's total is partly borrowed from other
                    // activities, so the student is shown where each slice came from.
                    const refBreakdown = (studentItemScore?.refGradingEnabled && Array.isArray(studentItemScore.refBreakdown))
                      ? studentItemScore.refBreakdown.filter((b) => b && b.itemTitle)
                      : [];
                    // Students see a single marker name; showing both the creator
                    // and last editor was confusing.
                    const gradedBy = withActorRole(studentItemScore?.lastUpdatedByName || studentItemScore?.createdByName, labroom?.tas);
                    const studentPercentage = total > 0 ? ((obtained / total) * 100).toFixed(2) : '0.00';

                    return (
                      <div
                        key={idx}
                        className={`lm-card-flat hover:border-white/20 hover:-translate-y-px p-4 sm:p-5 space-y-4 transition-all flex flex-col justify-between ${
                          user?.role === 'STUDENT' && studentItemScore?.isBypassed ? 'lm-card-bypassed' : ''
                        }`}
                      >
                        <div className="space-y-3">
                          <div className="flex items-center justify-between gap-3">
                            <div className="min-w-0 flex-1">
                              <div className="flex flex-wrap items-center gap-2">
                                <span className="inline-block h-2.5 w-2.5 shrink-0 rounded-full bg-orange-300"></span>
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

                          {/* Stacked full-width on a phone, exactly like the
                              classroom activity card: two columns this narrow
                              crush each Min/Avg/Max box until the value wraps
                              and the strip reads as a column of tiny text.
                              They sit side by side from `sm` up. */}
                          {user?.role === 'STUDENT' && !isAssignedTa ? (
                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 lm-inset p-3.5">
                              <div className="space-y-1 min-w-0">
                                <div>
                                  <span className="text-[10px] sm:text-xs text-slate-400 uppercase block font-extrabold tracking-wider">Your Score</span>
                                  <span className="font-mono text-emerald-400 font-black text-sm break-words">
                                    {studentItemScore ? (studentItemScore.isAbsent ? 'Marked Absent' : `${obtained} / ${total}`) : 'Pending'}
                                  </span>
                                  {/* Spelled out rather than just showing a smaller number:
                                      a viva-gated score that drops is otherwise invisible
                                      and looks like a marking error. */}
                                  {isVivaGated && !studentItemScore?.isAbsent && (
                                    <span className="block text-[9px] sm:text-[10px] text-slate-400 font-normal leading-snug">
                                      {rawObtained} raw × viva {vivaScore}/10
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
                                <div className="pt-1 border-t border-white/5 space-y-1">
                                  <span className="text-[10px] sm:text-xs text-slate-400 uppercase block font-extrabold tracking-wider">Class Min / Avg / Max ({total} marks)</span>
                                  <StatRangeBubbles stats={itemStats} mode="marks" total={total} accent="blue" />
                                </div>
                              </div>
                              <div className="text-left sm:text-right space-y-1 min-w-0">
                                <div>
                                  <span className="text-[10px] sm:text-xs text-slate-400 uppercase block font-extrabold tracking-wider">Your %</span>
                                  <span className="font-mono text-blue-400 font-black text-sm break-words">
                                    {/* Absent is a real 0%, not missing data - showing "N/A" hid a genuine zero.
                                        Bypassed marks stay visible as-is; the notice above explains they are excluded. */}
                                    {studentItemScore
                                       ? `${studentPercentage}%`
                                       : 'Pending'}
                                  </span>
                                </div>
                                <div className="pt-1 border-t border-white/5 space-y-1">
                                  <span className="text-[10px] sm:text-xs text-slate-400 uppercase block font-extrabold tracking-wider">Class % Min / Avg / Max</span>
                                  <StatRangeBubbles stats={itemStats} mode="pct" accent="blue" />
                                </div>
                              </div>
                            </div>
                          ) : (
                            <div className="lm-inset p-3.5 space-y-2.5 text-xs">
                              <div className="space-y-1">
                                <span className="text-slate-400 font-bold uppercase">Marks Min / Avg / Max ({total})</span>
                                <StatRangeBubbles stats={itemStats} mode="marks" total={total} accent="blue" showStudents />
                              </div>
                              <div className="space-y-1">
                                <span className="text-slate-400 font-bold uppercase">% Min / Avg / Max</span>
                                <StatRangeBubbles stats={itemStats} mode="pct" accent="blue" showStudents />
                              </div>
                              <div className="flex items-center justify-between gap-3">
                                <span className="text-slate-400 font-bold uppercase shrink-0">Grading Progress:</span>
                                <span className="font-mono text-emerald-400 font-bold text-right min-w-0">{gradedCount} / {totalStudentsCount} Evaluated</span>
                              </div>
                            </div>
                          )}
                        </div>

                        {/* Card Action Controls */}
                        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pt-3 border-t border-white/5">
                          {user?.role === 'STUDENT' && !isAssignedTa ? (
                            <div className="flex w-full flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                              <span className="text-[11px] text-slate-500">Submission status</span>
                              <div className="flex w-full flex-col gap-2 sm:w-auto sm:flex-row">
                                {hasFile && (
                                  <button
                                    type="button"
                                    onClick={() => setSelectedActivityItem({ item, targetKey, category: cat, scoreData: studentItemScore })}
                                    className="lm-btn-ghost w-full sm:w-auto !px-3 !py-2 text-[11px]"
                                  >
                                    <PaperClipIcon className="h-3.5 w-3.5" />
                                    View Attempt
                                  </button>
                                )}
                                {studentItemScore && !studentItemScore.isAbsent && !studentItemScore.isBypassed && (
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setRecheckTarget({
                                        category: targetKey,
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
                                {!hasFile && !item.assignmentId && <span className="text-[11px] text-slate-500">No file uploaded</span>}
                              </div>
                            </div>
                          ) : (
                            isStaffOrAdmin && (
                              <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2 w-full min-w-0">
                                <button
                                  type="button"
                                  onClick={() => handleTabletClick(item, targetKey, cat, false)}
                                  className="lm-btn-ghost flex-1 text-slate-100"
                                >
                                  <ArrowRightIcon className="w-4 h-4" />
                                  Marksheet
                                </button>
                                {ungradedCount > 0 ? (
                                  <button
                                    type="button"
                                    onClick={() => handleTabletClick(item, targetKey, cat, true)}
                                    className="lm-btn-ghost flex-1 border border-amber-400/35 text-amber-200"
                                  >
                                    <ExclamationTriangleIcon className="w-4 h-4" />
                                    Ungraded ({ungradedCount})
                                  </button>
                                ) : (
                                  <span className="flex-1 inline-flex items-center justify-center gap-1.5 rounded-xl border border-emerald-400/25 bg-emerald-400/10 px-3 py-2 text-[10px] sm:text-xs font-mono font-bold uppercase text-emerald-200">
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
          <div className="lm-modal lm-modal-wide p-4 sm:p-6 space-y-4">
            <div className="flex items-center justify-between gap-3">
              <h3 className="text-base font-extrabold text-cyan-300 uppercase min-w-0 break-words">Lab Roster & Hierarchy</h3>
              <button onClick={() => setIsMembersModalOpen(false)} aria-label="Close" title="Close" className="lm-btn-ghost shrink-0 !px-2.5 !py-2">
                <XMarkIcon className="w-4 h-4" />
              </button>
            </div>
            
            <div className="max-h-[55vh] sm:max-h-[60vh] overflow-y-auto space-y-4 pr-1">
              <div className="space-y-1.5">
                <p className="text-[10px] sm:text-xs text-blue-400 uppercase font-extrabold tracking-wider">Instructor</p>
                <div className="lm-card-flat p-3.5 flex items-center justify-between gap-3 text-xs">
                  <div className="min-w-0">
                    <p className="text-slate-100 font-bold truncate">{labroom.teacher?.name || labroom.placeholderTeacherName || 'TBA'}</p>
                    <p className="font-mono text-blue-300 break-all">{labroom.teacher?.email || 'Primary Instructor'}</p>
                  </div>
                  <span className="lm-badge text-blue-400 bg-blue-500/10 border-blue-500/30 shrink-0">Instructor</span>
                </div>
              </div>

              {(labroom.tas || []).length > 0 && (
                <div className="space-y-1.5">
                  <p className="text-[10px] sm:text-xs text-cyan-400 uppercase font-extrabold tracking-wider">Teaching Assistants (TAs)</p>
                  {(labroom.tas || []).map((ta, i) => (
                    <div key={i} className="lm-card-flat p-3.5 flex items-center justify-between gap-3 text-xs">
                      <div className="min-w-0">
                        <p className="text-slate-100 font-bold truncate">{ta.name || 'TA Member'}</p>
                        <p className="font-mono text-cyan-400 break-all">{ta.rollNo || ta.email || 'N/A'}</p>
                      </div>
                      <span className="lm-badge text-cyan-300 bg-cyan-500/10 border-cyan-500/30 shrink-0">TA</span>
                    </div>
                  ))}
                </div>
              )}

              <div className="space-y-1.5">
                <p className="text-[10px] sm:text-xs text-slate-400 uppercase font-extrabold tracking-wider">Enrolled Students ({activeStudents.length})</p>
                {activeStudents.map((st, i) => (
                  <div key={i} className="lm-card-flat p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2 sm:gap-3 text-xs">
                    <div className="min-w-0">
                      <p className="text-slate-100 font-bold break-words">{st.name}</p>
                      <p className="font-mono text-cyan-400 break-all">{st.rollNo}</p>
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5 flex-shrink-0">
                      {isStaffOrAdmin && (
                        <>
                          <button onClick={() => openStudentProfile(st)} title="View Profile" aria-label="View Profile" className="lm-btn-ghost px-2 py-1.5 text-[10px]">
                            <EyeIcon className="w-3.5 h-3.5" />
                            Profile
                          </button>
                          <button onClick={() => handleStaffResetStudentPassword(st._id, st.name)} title="Reset Password" aria-label="Reset Password" className="lm-btn-ghost px-2 py-1.5 text-[10px]">
                            <KeyIcon className="w-3.5 h-3.5" />
                            Reset
                          </button>
                          <button onClick={() => handleRemoveStudent(st._id, st.name)} title="Remove Student" aria-label="Remove Student" className="inline-flex h-8 w-8 items-center justify-center rounded-lg bg-red-950/70 hover:bg-red-900 text-red-300 border border-red-500/40 transition-all cursor-pointer shrink-0">
                            <XMarkIcon className="w-4 h-4" />
                          </button>
                        </>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </div>

            <button onClick={() => setIsMembersModalOpen(false)} className="lm-btn-ghost w-full uppercase">Close Roster</button>
          </div>
        </div>
      )}

      {/* STUDENT PROFILE POPUP (LAB) */}
      {isStudentProfileModalOpen && profileStudent && (
        <div className="lm-scrim">
          <div className="lm-modal max-w-lg p-4 sm:p-6 space-y-5">
            <div className="flex items-center justify-between gap-3 border-b border-white/5 pb-4">
              <h3 className="text-base font-extrabold text-blue-300 uppercase flex items-center gap-2 min-w-0 break-words">
                <EyeIcon className="w-4 h-4 shrink-0" />
                Student Profile
              </h3>
              <button type="button" onClick={() => setIsStudentProfileModalOpen(false)} aria-label="Close" title="Close" className="lm-btn-ghost shrink-0 !px-2.5 !py-2">
                <XMarkIcon className="w-4 h-4" />
              </button>
            </div>

            <div className="flex items-center gap-4">
              <div className="h-14 w-14 shrink-0 rounded-2xl lm-badge !px-0 bg-gradient-to-br from-orange-200 to-orange-400 text-xl font-black text-slate-950 flex items-center justify-center">
                {(profileStudent.name || '?').charAt(0).toUpperCase()}
              </div>
              <div className="min-w-0">
                <h4 className="text-slate-100 font-bold text-lg truncate">{profileStudent.name}</h4>
                <p className="text-slate-400 font-mono text-xs">Roll: <span className="text-cyan-300 break-all">{profileStudent.rollNo}</span></p>
                {profileStudent.email && <p className="text-slate-500 font-mono text-[10px] truncate">{profileStudent.email}</p>}
              </div>
            </div>

            <div className="grid grid-cols-2 gap-2">
              <div className="lm-inset p-3 text-center">
                <p className="text-[10px] sm:text-xs text-blue-400 uppercase font-extrabold tracking-wider">Lab Rank</p>
                <p className="text-slate-100 font-black text-xl sm:text-2xl font-mono">{profileStudent.rank}</p>
              </div>
              <div className="lm-inset p-3 text-center">
                <p className="text-[10px] sm:text-xs text-slate-400 uppercase font-extrabold tracking-wider">Overall</p>
                <p className="text-emerald-400 font-black text-xl sm:text-2xl font-mono">{profileStudent.overall}%</p>
              </div>
            </div>

            <div>
              <h5 className="text-xs font-bold text-slate-300 uppercase tracking-wider mb-2 flex items-center gap-2">
                <PencilSquareIcon className="w-4 h-4 text-orange-300 shrink-0" />
                Marks in All Activities
              </h5>
              {profileStudent.hasBypassed && (
                <p className="mb-2 rounded-lg border border-amber-400/35 bg-amber-500/10 px-2.5 py-1.5 text-[10px] leading-snug text-amber-200">
                  Yellow-highlighted marks are bypassed for this student (actual marks retained, excluded from totals).
                </p>
              )}
              <div className="space-y-3 max-h-[32vh] overflow-y-auto pr-1">
                {sessionalActivitiesList.map((act) => {
                  const targetKey = getCategoryTargetKey(act.category);
                  const itemsList = sortActivitiesAscending(labroom[targetKey] || []);
                  if (itemsList.length === 0) return null;
                  const mdoc = profileStudent.marksDoc || {};
                  const catScores = mdoc[targetKey] || [];
                  const catPct = profileStudent.categories?.[act.category];
                  return (
                    <div key={act.category} className="lm-card-flat p-3.5 space-y-1.5">
                      <div className="flex items-center justify-between gap-3">
                        <p className="text-[10px] sm:text-xs font-bold uppercase tracking-wider text-blue-400 min-w-0 truncate">{act.category}</p>
                        {catPct !== undefined && (
                          <span className="text-[10px] sm:text-xs font-mono font-bold text-cyan-300 shrink-0">{catPct}%</span>
                        )}
                      </div>
                      {itemsList.map((item, idx) => {
                        const score = (Array.isArray(catScores) ? catScores : []).find(s => s.title?.trim().toLowerCase() === item.title?.trim().toLowerCase());
                        const obtained = score && !score.isAbsent ? effectiveMarks(score) : null;
                        const isBypassedRow = !!score?.isBypassed;
                        const total = Number(item.totalMarks || 0);
                        const vivaNote = score?.hasViva && !score.isAbsent
                          ? ` (${score.obtainedMarks} raw × viva ${score.vivaMarks}/10)`
                          : '';
                        const refNote = score?.refGradingEnabled && !score.isAbsent
                          ? `own ${score.ownObtainedMarks ?? 0}/${total}${(score.refBreakdown || [])
                              .filter((b) => b.itemTitle)
                              .map((b) => ` · ${b.itemTitle}: ${b.missing ? 'not uploaded' : b.bypassed ? (b.bypassedMode === 'original' ? `B→original ${b.sourceObtained}/${b.sourceTotal}` : b.bypassedMode === 'full' ? 'B→100%' : 'B') : b.absent ? 'absent' : `${b.sourceObtained}/${b.sourceTotal}`} (${b.weightage}%)`)
                              .join('')}`
                          : '';
                        return (
                          <div key={idx} className="flex items-center justify-between gap-2 text-xs">
                            <span className="text-slate-300 truncate min-w-0">{item.title}</span>
                            <span className={`font-mono font-bold shrink-0 ml-2 ${isBypassedRow ? 'text-amber-300' : obtained === null ? 'text-slate-600' : score.isAbsent ? 'text-amber-400' : 'text-emerald-400'}`}>
                              {score && score.isAbsent ? 'ABSENT' : obtained === null ? 'Ungraded' : `${obtained} / ${total}`}
                              {isBypassedRow && <span className="block text-[9px] text-amber-300/90 font-normal leading-snug">Bypassed · excluded from totals</span>}
                              {vivaNote && <span className="block text-[9px] text-slate-400 font-normal leading-snug">{vivaNote.trim()}</span>}
                              {refNote && <span className="block text-[9px] text-slate-400 font-normal leading-snug whitespace-normal max-w-[16rem]">{refNote.trim()}</span>}
                            </span>
                          </div>
                        );
                      })}
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
        </div>
      )}

      {isAssignmentModalOpen && (
        <AssignmentCreateModal
          roomType="LABROOM"
          roomId={labroomId}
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
            <div className="flex items-center justify-between gap-3">
              <h3 className="text-base font-extrabold text-blue-400 uppercase min-w-0 break-words">Create Evaluation Item</h3>
              <button onClick={() => { setIsItemModalOpen(false); setEvaluationMode(null); }} aria-label="Close" title="Close" className="lm-btn-ghost shrink-0 !px-2.5 !py-2">
                <XMarkIcon className="w-4 h-4" />
              </button>
            </div>

            {!evaluationMode ? (
              <div className="space-y-3">
                <p className="text-xs text-slate-300">Select evaluation spread configuration:</p>
                <button 
                  onClick={() => setEvaluationMode('full')} 
                  className="lm-inset hover:border-blue-500/40 hover:-translate-y-px p-4 text-left transition-all cursor-pointer space-y-1 w-full"
                >
                  <p className="text-xs font-bold text-slate-100 uppercase">1. Full Class Spreadsheet</p>
                  <p className="text-[10px] sm:text-xs text-slate-400">Generates or opens the grading sheet for all enrolled students in the lab.</p>
                </button>
                <button 
                  onClick={() => setEvaluationMode('range')} 
                  className="lm-inset hover:border-blue-500/40 hover:-translate-y-px p-4 text-left transition-all cursor-pointer space-y-1 w-full"
                >
                  <p className="text-xs font-bold text-slate-100 uppercase">2. Select From a Range</p>
                  <p className="text-[10px] sm:text-xs text-slate-400">Filters sheet rows to a specific numeric suffix or ID range (e.g., 1 to 25).</p>
                </button>
              </div>
            ) : (
              <form onSubmit={handleCreateAndOpenSheet} className="space-y-4">
                <div>
                  <label className="block text-xs font-bold uppercase text-slate-400 mb-1.5">Category</label>
                  <select value={itemCategory} onChange={(e) => setItemCategory(e.target.value)} className="lm-field uppercase font-mono">
                    {sessionalActivitiesList.map(act => (
                      <option key={act.category} value={act.category}>{act.category}</option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-bold uppercase text-slate-400 mb-1.5">Item Title</label>
                  <input type="text" required placeholder="e.g. Lab Task 1" value={itemTitle} onChange={(e) => setItemTitle(e.target.value)} className="lm-field" />
                </div>
                <div>
                  <label className="block text-xs font-bold uppercase text-slate-400 mb-1.5">Total Marks</label>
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
                      ? 'Each student also gets a viva out of 10. Final marks are the evaluation marks multiplied by that viva, rounded up, and the lab total scales from those adjusted marks.'
                      : 'Off by default. Marks count at face value with no viva multiplier.'}
                  </p>
                </div>

                {/* Same referenced-grading options as the marksheet, available
                    while the evaluation itself is being created. */}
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
                      ? 'Each student also earns a share from other lab activities. Configure them now, then fine-tune on the marksheet before saving.'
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
                      accent="blue"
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
                        Add marks in linked {itemLinkInfo.peer?.roomType === 'CLASSROOM' ? 'classroom' : 'labroom'}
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

                {evaluationMode === 'range' && (
                  <div className="grid grid-cols-2 gap-3 lm-inset p-3">
                    <div className="min-w-0">
                      <label className="block text-[10px] sm:text-xs font-bold uppercase text-slate-400 mb-1">Start #</label>
                      <input type="number" required placeholder="1" value={rangeStart} onChange={(e) => setRangeStart(e.target.value)} className="lm-field font-mono" />
                    </div>
                    <div className="min-w-0">
                      <label className="block text-[10px] sm:text-xs font-bold uppercase text-slate-400 mb-1">End #</label>
                      <input type="number" required placeholder="25" value={rangeEnd} onChange={(e) => setRangeEnd(e.target.value)} className="lm-field font-mono" />
                    </div>
                  </div>
                )}

                <div className="flex flex-col sm:flex-row gap-3 pt-2">
                  <button type="button" onClick={() => setEvaluationMode(null)} className="lm-btn-ghost w-full sm:w-1/2 uppercase">
                    <ArrowLeftIcon className="w-4 h-4" />
                    Back
                  </button>
                  <button type="submit" disabled={creatingItem} className="lm-btn w-full sm:w-1/2">
                    {creatingItem ? 'Opening...' : 'Open Sheet'}
                  </button>
                </div>
              </form>
            )}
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
            <div className="flex items-center justify-between gap-3">
              <h3 className="text-base font-extrabold text-blue-300 uppercase flex items-center gap-2 min-w-0 break-words">
                <ChartBarIcon className="w-4 h-4 shrink-0" />
                Sync Lab Marks via Excel/CSV
              </h3>
              <button type="button" aria-label="Close" title="Close" onClick={() => { setIsExcelModalOpen(false); setSyncReport(null); setExcelFile(null); }} className="lm-btn-ghost shrink-0 !px-2.5 !py-2">
                <XMarkIcon className="w-4 h-4" />
              </button>
            </div>
            
            {syncReport ? (
              <div className="space-y-4">
                <div className="lm-inset p-4 bg-emerald-950/60 border border-emerald-500/40 space-y-2">
                  <p className="text-emerald-300 font-bold text-xs flex items-center gap-2">
                    <CheckIcon className="w-4 h-4 shrink-0" />
                    Sync Complete Successfully!
                  </p>
                  <p className="text-xs text-slate-300">Total Rows Processed: <strong className="font-mono text-white">{syncReport.totalProcessed || 0}</strong></p>
                  <p className="text-xs text-slate-300">Successfully Updated: <strong className="font-mono text-emerald-400">{syncReport.updatedCount || 0}</strong></p>
                  {syncReport.errors?.length > 0 && (
                    <p className="text-xs text-amber-300">Warnings/Skipped: {syncReport.errors.length}</p>
                  )}
                </div>
                <button type="button" onClick={() => { setIsExcelModalOpen(false); setSyncReport(null); setExcelFile(null); }} className="lm-btn w-full">Done</button>
              </div>
            ) : (
              <form onSubmit={handleExcelSyncSubmit} className="space-y-4">
                <div>
                  <label className="lm-eyebrow block mb-1.5">Category</label>
                  <select value={excelCategory} onChange={(e) => setExcelCategory(e.target.value)} className="lm-field uppercase font-mono">
                    {sessionalActivitiesList.map(act => (
                      <option key={act.category} value={act.category}>{act.category}</option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="lm-eyebrow block mb-1.5">Evaluation Title</label>
                  <input type="text" required placeholder="e.g. Lab Task 1 or Viva 1" value={excelTitle} onChange={(e) => setExcelTitle(e.target.value)} className="lm-field" />
                </div>
                <div>
                  <label className="lm-eyebrow block mb-1.5">Total Marks</label>
                  <input type="number" required min="1" value={excelTotalMarks} onChange={(e) => setExcelTotalMarks(e.target.value)} className="lm-field font-mono" />
                </div>
                <div>
                  <label className="lm-eyebrow block mb-1.5">Upload CSV / Excel File</label>
                  <input type="file" required accept=".csv, application/vnd.openxmlformats-officedocument.spreadsheetml.sheet, application/vnd.ms-excel" onChange={(e) => setExcelFile(e.target.files[0])} className="lm-field file:mr-4 file:py-1 file:px-3 file:rounded-lg file:border-0 file:text-xs file:font-bold file:bg-slate-700 file:text-slate-100 hover:file:bg-slate-600 cursor-pointer" />
                  <p className="text-[10px] sm:text-xs text-slate-500 mt-1.5 leading-relaxed">File must include columns for Roll Number / Reg ID and Marks Obtained.</p>
                </div>
                <div className="flex flex-col sm:flex-row gap-2 sm:gap-3 pt-2">
                  <button type="button" onClick={() => setIsExcelModalOpen(false)} className="lm-btn-ghost w-full sm:w-1/2 uppercase">Cancel</button>
                  <button type="submit" disabled={syncingExcel} className="lm-btn w-full sm:w-1/2">
                    {syncingExcel ? 'Syncing...' : 'Upload & Sync'}
                  </button>
                </div>
              </form>
            )}
          </div>
        </div>
      )}

      {/* 4. Supercharged Add Student Modal */}
      {isAddStudentModalOpen && (
        <div className="lm-scrim">
          <div className="lm-modal max-w-lg p-4 sm:p-6 space-y-5">
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <h3 className="text-base font-extrabold text-slate-100 uppercase">Enroll Students</h3>
                <p className="text-[10px] sm:text-xs text-slate-400 mt-1 break-words">Choose your preferred quick-entry method for section <strong className="text-blue-400 font-mono break-all">{labroom?.sectionPrefix}</strong></p>
              </div>
              <button type="button" aria-label="Close" title="Close" onClick={() => { setIsAddStudentModalOpen(false); setLookupTargetStudent(null); setAddDropInput(''); }} className="lm-btn-ghost shrink-0 !px-2.5 !py-2">
                <XMarkIcon className="w-4 h-4" />
              </button>
            </div>
            
            {addStudentError && <div className="lm-inset p-3 bg-red-950/60 border border-red-500/40 text-red-300 text-xs">{addStudentError}</div>}
            
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-1.5">
              <button type="button" onClick={() => setAddModeType('shorthand')} className={`lm-chip justify-center ${addModeType === 'shorthand' ? 'lm-chip-active' : ''}`}>1. Shorthand</button>
              <button type="button" onClick={() => setAddModeType('range')} className={`lm-chip justify-center ${addModeType === 'range' ? 'lm-chip-active' : ''}`}>2. Range</button>
              <button type="button" onClick={() => setAddModeType('batch')} className={`lm-chip justify-center ${addModeType === 'batch' ? 'lm-chip-active' : ''}`}>3. Add/Drop</button>
              <button type="button" onClick={() => setAddModeType('smartDetect')} className={`lm-chip justify-center ${addModeType === 'smartDetect' ? 'lm-chip-active' : ''}`}>
                <span className="whitespace-nowrap">4. Smart Add</span>
                <span className={`lm-badge text-[9px] font-mono ${addModeType === 'smartDetect' ? 'bg-slate-900/15 text-slate-950 border-slate-950/30' : 'text-emerald-300'}`}>{classDirectoryStudents.filter(st => activeStudents.some(as => as._id?.toString() === st._id?.toString())).length}</span>
              </button>
            </div>

            <form onSubmit={handleAddStudentSubmit} className="space-y-4">
              {addModeType === 'shorthand' && (
                <div className="space-y-2">
                  <label className="block text-xs font-bold uppercase text-slate-400">Quick Suffix Entry (e.g. 3, 4, 56)</label>
                  <input 
                    type="text" 
                    required 
                    placeholder="e.g. 3, 4, 56, 23" 
                    value={studentRollInput} 
                    onChange={(e) => setStudentRollInput(e.target.value)} 
                    className="lm-field font-mono uppercase" 
                  />
                  <p className="text-[10px] sm:text-xs text-slate-500 leading-tight">
                    Quickly maps digits into full roll numbers using <span className="font-mono text-blue-400">{labroom?.sectionPrefix}</span> prefix (e.g., <span className="font-mono text-cyan-400">3</span> becomes <span className="font-mono text-blue-400">{labroom?.sectionPrefix}003</span>).
                  </p>
                </div>
              )}

              {addModeType === 'range' && (
                <div className="space-y-3">
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div className="min-w-0">
                      <label className="block text-xs font-bold uppercase text-slate-400 mb-1">Start Suffix / #</label>
                      <input type="number" required placeholder="1" value={bulkStart} onChange={(e) => setBulkStart(e.target.value)} className="lm-field font-mono" />
                    </div>
                    <div className="min-w-0">
                      <label className="block text-xs font-bold uppercase text-slate-400 mb-1">End Suffix / #</label>
                      <input type="number" required placeholder="40" value={bulkEnd} onChange={(e) => setBulkEnd(e.target.value)} className="lm-field font-mono" />
                    </div>
                  </div>
                  <p className="text-[10px] sm:text-xs text-slate-500">
                    Bulk enrolls a continuous numeric sequence under <span className="font-mono text-blue-400">{labroom?.sectionPrefix}</span>.
                  </p>
                </div>
              )}

              {addModeType === 'batch' && (
                <div className="space-y-3">
                  <div className="space-y-1.5">
                    <label className="block text-xs font-bold uppercase text-slate-400">Full Roll Number or Registration No</label>
                    <div className="flex gap-2">
                      <input 
                        type="text" 
                        placeholder="e.g. BITF26A047 or 2023123" 
                        value={addDropInput} 
                        onChange={(e) => { setAddDropInput(e.target.value); setLookupTargetStudent(null); }} 
                        className="lm-field flex-1 min-w-0 font-mono uppercase" 
                      />
                      <button 
                        type="button" 
                        onClick={handleLookupStudentForAddDrop} 
                        disabled={lookingUpStudent || !addDropInput.trim()}
                        className="lm-btn-ghost shrink-0 text-blue-300 border border-blue-500/30"
                      >
                        <MagnifyingGlassIcon className="w-4 h-4" />
                        {lookingUpStudent ? 'Searching...' : 'Lookup'}
                      </button>
                    </div>
                    <p className="text-[10px] sm:text-xs text-slate-500 leading-relaxed">Enter the student's full roll number or registration number, then Lookup. Verify their info and status before confirming enrollment.</p>
                  </div>

                  {lookupTargetStudent && (
                    <div className="lm-inset p-4 space-y-2 text-xs border-emerald-500/40 bg-emerald-950/25">
                      <div className="flex items-center justify-between gap-3">
                        <span className="text-slate-400 uppercase shrink-0">Student Name:</span>
                        <strong className="text-slate-100 min-w-0 text-right break-words">{lookupTargetStudent.name}</strong>
                      </div>
                      <div className="flex items-center justify-between gap-3">
                        <span className="text-slate-400 uppercase shrink-0">Email:</span>
                        <strong className="text-blue-300 min-w-0 text-right break-all">{lookupTargetStudent.personalNotificationEmail || lookupTargetStudent.email || 'N/A'}</strong>
                      </div>
                      <div className="flex items-center justify-between gap-3">
                        <span className="text-slate-400 uppercase shrink-0">Roll / Reg No:</span>
                        <strong className="font-mono text-cyan-400 min-w-0 text-right break-all">{lookupTargetStudent.rollNo}{lookupTargetStudent.registrationNo && lookupTargetStudent.registrationNo !== 'N/A' ? ` / ${lookupTargetStudent.registrationNo}` : ''}</strong>
                      </div>
                      <div className="flex items-center justify-between gap-3">
                        <span className="text-slate-400 uppercase shrink-0">Status:</span>
                        <span className={`lm-badge ${lookupTargetStudent.isAlreadyEnrolled ? 'bg-amber-950/70 text-amber-300 border-amber-500/40' : 'bg-emerald-950/70 text-emerald-300 border-emerald-500/40'}`}>
                          {lookupTargetStudent.isAlreadyEnrolled ? 'Already Enrolled' : lookupTargetStudent.isAddDrop ? 'Add/Drop Senior' : 'Regular Prefix Match'}
                        </span>
                      </div>
                    </div>
                  )}
                </div>
              )}

              {addModeType === 'smartDetect' && (
                <div className="space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-400">
                    <span>Matching Prefix: <strong className="text-blue-400 font-mono">{labroom?.sectionPrefix}</strong></span>
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="lm-badge bg-emerald-950/70 border-emerald-500/40 text-emerald-300"><CheckIcon className="w-3.5 h-3.5" />Enrolled <b className="font-mono">{classDirectoryStudents.filter(st => activeStudents.some(as => as._id?.toString() === st._id?.toString())).length}</b></span>
                      <span className="lm-badge bg-blue-950/70 border-blue-500/40 text-blue-300"><CheckCircleIcon className="w-3.5 h-3.5" />Available <b className="font-mono">{classDirectoryStudents.filter(st => !activeStudents.some(as => as._id?.toString() === st._id?.toString())).length}</b></span>
                      <button 
                        type="button" 
                        onClick={() => {
                          const unenrolled = classDirectoryStudents
                            .filter(st => !activeStudents.some(as => as._id?.toString() === st._id?.toString()))
                            .map(st => st.rollNo);
                          setSelectedDirectoryRolls(unenrolled);
                        }} 
                        className="lm-btn-ghost text-blue-300 border border-blue-500/30"
                      >
                        Select All Unenrolled
                      </button>
                    </div>
                  </div>

                  <div className="lm-inset max-h-56 overflow-y-auto space-y-2 p-3">
                    {loadingDirectory ? (
                      <ListModalSkeleton rows={3} showActions={false} status="Scanning class directory…" />
                    ) : classDirectoryStudents.length === 0 ? (
                      <p className="text-center text-xs text-slate-500 py-6 italic">No registered user accounts found matching prefix {labroom?.sectionPrefix}. Try shorthand or range mode.</p>
                    ) : (
                      [...classDirectoryStudents]
                        .sort((a, b) => {
                          const aEnr = activeStudents.some(as => as._id?.toString() === a._id?.toString());
                          const bEnr = activeStudents.some(as => as._id?.toString() === b._id?.toString());
                          return Number(aEnr) - Number(bEnr);
                        })
                        .map((st, i) => {
                        const alreadyEnrolled = activeStudents.some(as => as._id?.toString() === st._id?.toString());
                        const isSelected = selectedDirectoryRolls.includes(st.rollNo);

                        return (
                          <div 
                            key={i} 
                            onClick={() => {
                              if (alreadyEnrolled) return;
                              if (isSelected) {
                                setSelectedDirectoryRolls(selectedDirectoryRolls.filter(r => r !== st.rollNo));
                              } else {
                                setSelectedDirectoryRolls([...selectedDirectoryRolls, st.rollNo]);
                              }
                            }}
                            className={`p-2.5 rounded-xl border flex items-center justify-between gap-2 text-xs transition-all ${
                              alreadyEnrolled 
                                ? 'bg-slate-950/40 border-slate-900/60 opacity-40 cursor-not-allowed select-none' 
                                : isSelected 
                                  ? 'bg-blue-950/60 border-blue-500/50 text-slate-100 cursor-pointer' 
                                  : 'bg-slate-900/60 border-slate-800 hover:border-slate-700 text-slate-300 cursor-pointer'
                            }`}
                          >
                            <div className="flex items-center gap-2.5 min-w-0 truncate">
                              <input 
                                type="checkbox" 
                                checked={isSelected || alreadyEnrolled} 
                                disabled={alreadyEnrolled}
                                onChange={() => {}} 
                                className={`rounded accent-blue-500 shrink-0 ${alreadyEnrolled ? 'cursor-not-allowed opacity-50' : 'cursor-pointer'}`} 
                              />
                              <div className="truncate min-w-0">
                                <p className={`font-bold truncate ${alreadyEnrolled ? 'text-slate-500 line-through' : 'text-slate-100'}`}>{st.name}</p>
                                <p className="font-mono text-cyan-400 text-[10px] sm:text-[11px] break-all">{st.rollNo}</p>
                              </div>
                            </div>
                            <div className="flex items-center gap-1.5 flex-shrink-0">
                              <span className={`lm-badge ${alreadyEnrolled ? 'text-slate-500' : 'text-slate-400'}`}>
                                {alreadyEnrolled ? 'Enrolled' : 'Available'}
                              </span>
                              {!alreadyEnrolled && (
                                <button 
                                  type="button"
                                  disabled={rejectingRoll === st.rollNo}
                                  onClick={(e) => { e.stopPropagation(); handleToggleRejectStudent(st.rollNo); }}
                                  aria-label="âœ• Reject"
                                  title="Hide from Smart Add (manual enrollment still available)"
                                  className="lm-btn-ghost !px-2 !py-0.5 text-red-300 border border-red-500/40"
                                >
                                  <XMarkIcon className="w-3.5 h-3.5" />
                                  {rejectingRoll === st.rollNo ? '…' : 'Reject'}
                                </button>
                              )}
                            </div>
                          </div>
                        );
                      })
                    )}
                  </div>

                  {rejectedRolls.length > 0 && (
                    <div className="lm-inset p-3 space-y-2 border-red-500/40 bg-red-950/40">
                      <p className="text-[10px] sm:text-xs font-bold uppercase tracking-wider text-red-300 flex items-start gap-1.5">
                        <ExclamationTriangleIcon className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                        <span>Hidden from Smart Add ({rejectedRolls.length}) — add these manually if needed</span>
                      </p>
                      <div className="flex flex-wrap gap-1.5">
                        {rejectedRolls.map((roll, i) => (
                          <button 
                            key={i} 
                            type="button" 
                            disabled={rejectingRoll === roll}
                            onClick={() => handleToggleRejectStudent(roll)}
                            aria-label={`â†º ${roll}`}
                            title="Restore into Smart Add"
                            className="lm-btn-ghost !px-2 !py-0.5 text-red-300 border border-red-500/30 font-mono !text-[10px]"
                          >
                            <ArrowPathIcon className="w-3.5 h-3.5" />
                            {rejectingRoll === roll ? '…' : roll}
                          </button>
                        ))}
                      </div>
                    </div>
                  )}
                  <p className="text-[10px] sm:text-xs text-slate-500">Selected: <strong className="text-emerald-400 font-mono">{selectedDirectoryRolls.length}</strong> new students ready to enroll.</p>
                </div>
              )}

              <div className="flex flex-col sm:flex-row gap-2 sm:gap-3 pt-2">
                <button type="button" onClick={() => { setIsAddStudentModalOpen(false); setLookupTargetStudent(null); setAddDropInput(''); }} className="lm-btn-ghost w-full sm:w-1/2 uppercase">Cancel</button>
                <button type="submit" disabled={addingStudent || (addModeType === 'batch' && !lookupTargetStudent)} className="lm-btn w-full sm:w-1/2">
                  {addingStudent ? 'Processing...' : (addModeType === 'batch' ? 'Confirm Enrollment' : 'Enroll Students')}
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
            <div className="flex items-center justify-between gap-3">
              <h3 className="text-base font-extrabold text-blue-300 uppercase flex items-center gap-2 min-w-0 break-words">
                <UserGroupIcon className="w-4 h-4 shrink-0" />
                Assign Teaching Assistant
              </h3>
              <button type="button" aria-label="Close" title="Close" onClick={() => setIsTaModalOpen(false)} className="lm-btn-ghost shrink-0 !px-2.5 !py-2">
                <XMarkIcon className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={handleLookupTa} className="space-y-3">
              <input type="text" required placeholder="Enter student roll number" value={taRollNo} onChange={(e) => setTaRollNo(e.target.value)} className="lm-field font-mono uppercase" />
              <button type="submit" disabled={taSearching} className="lm-btn-ghost w-full text-blue-300 border border-blue-500/30">
                <MagnifyingGlassIcon className="w-4 h-4" />
                {taSearching ? 'Searching...' : 'Lookup Student'}
              </button>
            </form>
            {taLookupResult && (
              <div className="lm-inset p-4 space-y-3">
                {taLookupResult.status === 'not_found' ? (
                  <p className="text-red-300 text-xs flex items-start gap-2">
                    <ExclamationTriangleIcon className="w-4 h-4 shrink-0 mt-px" />
                    <span>{taLookupResult.message}</span>
                  </p>
                ) : (
                  <div className="space-y-2">
                    <p className="text-xs text-slate-100 break-words">Found: <strong className="text-blue-400">{taLookupResult.user.name}</strong> ({taLookupResult.user.rollNo})</p>
                    <button type="button" onClick={() => handleConfirmAddTa(taLookupResult.user._id)} className="lm-btn w-full uppercase">Assign as TA</button>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      )}

      {/* 6. Assign Instructor Modal */}
      {isAssignTeacherModalOpen && (
        <div className="lm-scrim">
          <div className="lm-modal max-w-md p-4 sm:p-6 space-y-4">
            <div className="flex items-center justify-between gap-3">
              <h3 className="text-base font-extrabold text-purple-300 uppercase flex items-center gap-2 min-w-0 break-words">
                <AcademicCapIcon className="w-4 h-4 shrink-0" />
                Assign Instructor
              </h3>
              <button type="button" aria-label="Close" title="Close" onClick={() => setIsAssignTeacherModalOpen(false)} className="lm-btn-ghost shrink-0 !px-2.5 !py-2">
                <XMarkIcon className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={handleLookupTeacher} className="space-y-3">
              <input type="text" required placeholder="Enter teacher email or ID" value={teacherRollNo} onChange={(e) => setTeacherRollNo(e.target.value)} className="lm-field font-mono" />
              <button type="submit" disabled={teacherSearching} className="lm-btn-ghost w-full text-purple-300 border border-purple-500/40">
                <MagnifyingGlassIcon className="w-4 h-4" />
                {teacherSearching ? 'Searching...' : 'Lookup Teacher'}
              </button>
            </form>
            {teacherLookupResult && (
              <div className="lm-inset p-4 space-y-3">
                {teacherLookupResult.status === 'not_found' ? (
                  <p className="text-red-300 text-xs flex items-start gap-2">
                    <ExclamationTriangleIcon className="w-4 h-4 shrink-0 mt-px" />
                    <span>{teacherLookupResult.message}</span>
                  </p>
                ) : (
                  <div className="space-y-2">
                    <p className="text-xs text-slate-100 break-all">Found: <strong className="text-purple-300">{teacherLookupResult.user.name}</strong> ({teacherLookupResult.user.email})</p>
                    <button type="button" onClick={() => handleConfirmAssignTeacher(teacherLookupResult.user._id)} className="lm-btn w-full uppercase">Confirm Assignment</button>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      )}

      {/* 7. Settings Modal with Strict Backend Options */}
      {/* Read-only bypass limits for TAs, who cannot open Labroom Settings. */}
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
              apiBase="/labmarks"
              roomId={labroomId}
              roomType="labroom"
              customCategories={editSessionalActivities}
              canEdit={false}
              showToast={showToast}
            />
          </div>
        </div>
      )}

      {isSettingsModalOpen && (
        <div className="lm-scrim">
          <div className="lm-modal max-w-2xl p-4 sm:p-6 space-y-5">
            <div className="flex items-center justify-between gap-3">
              <h3 className="text-base font-extrabold text-slate-100 uppercase flex items-center gap-2 min-w-0 break-words">
                <Cog6ToothIcon className="w-4 h-4 shrink-0" />
                Lab Settings &amp; Activities
              </h3>
              <button type="button" aria-label="Close" title="Close" onClick={() => setIsSettingsModalOpen(false)} className="lm-btn-ghost shrink-0 !px-2.5 !py-2">
                <XMarkIcon className="w-4 h-4" />
              </button>
            </div>
            {/* Bypass limits save through their own endpoint and button, so they get
                their own tab instead of living inside the settings form where a
                submit would fire the wrong save. */}
            <div className="flex gap-1 rounded-lg bg-black/30 p-1 border border-white/[0.06]" role="tablist" aria-label="Labroom settings sections">
              <button
                type="button"
                role="tab"
                aria-selected={settingsTab === 'general'}
                onClick={() => setSettingsTab('general')}
                className={`flex-1 rounded-md px-3 py-1.5 text-[11px] sm:text-xs font-bold uppercase transition-colors cursor-pointer ${
                  settingsTab === 'general'
                    ? 'bg-blue-500/15 text-blue-200 border border-blue-400/30'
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
                className={`flex-1 rounded-md px-3 py-1.5 text-[11px] sm:text-xs font-bold uppercase transition-colors cursor-pointer ${
                  settingsTab === 'bypass'
                    ? 'bg-blue-500/15 text-blue-200 border border-blue-400/30'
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
                className={`flex-1 rounded-md px-3 py-1.5 text-[11px] sm:text-xs font-bold uppercase transition-colors cursor-pointer ${
                  settingsTab === 'linking'
                    ? 'bg-blue-500/15 text-blue-200 border border-blue-400/30'
                    : 'text-slate-400 hover:text-slate-200 border border-transparent'
                }`}
              >
                Linking
              </button>
            </div>

            {settingsTab === 'general' && (
            <>
            <form onSubmit={handleUpdateLabSettings} className="space-y-4">
              {settingsError && (
                <div role="alert" className="flex items-start gap-2 rounded-xl border border-red-500/40 bg-red-950/60 px-3 py-2.5">
                  <ExclamationTriangleIcon className="w-4 h-4 shrink-0 mt-0.5 text-red-300" />
                  <p className="text-xs font-semibold text-red-200 min-w-0 break-words">{settingsError}</p>
                </div>
              )}
              <div>
                <label className="block text-xs font-bold uppercase text-slate-400 mb-1">Lab Name</label>
                <input type="text" required value={editLabName} onChange={(e) => setEditLabName(e.target.value)} className="lm-field" />
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="min-w-0">
                  <label className="block text-xs font-bold uppercase text-slate-400 mb-1">Section Prefix</label>
                  <input type="text" required value={editSectionPrefix} onChange={(e) => setEditSectionPrefix(e.target.value)} className="lm-field uppercase font-mono" />
                </div>
                <div className="min-w-0">
                  <label className="block text-xs font-bold uppercase text-slate-400 mb-1">Max Capacity</label>
                  <input type="number" required value={editMaxCapacity} onChange={(e) => setEditMaxCapacity(e.target.value)} className="lm-field font-mono" />
                </div>
                <div className="min-w-0">
                  <label className="block text-xs font-bold uppercase text-slate-400 mb-1">Total Lab Marks</label>
                  <input type="number" required min="1" value={editTotalMarks} onChange={(e) => setEditTotalMarks(e.target.value)} className="lm-field font-mono" />
                  <p className="text-[10px] text-slate-500 mt-1 leading-snug">
                    Activity percentages below are percentages of this total. Changing it rescales the marks awarded, not the percentage.
                  </p>
                </div>
              </div>
              <div>
                <label className="block text-xs font-bold uppercase text-slate-400 mb-1">Placeholder Teacher Name</label>
                <input type="text" value={editPlaceholderTeacher} onChange={(e) => setEditPlaceholderTeacher(e.target.value)} className="lm-field" />
              </div>

              <div className="pt-3 border-t border-white/[0.06]">
                <RoomColorPicker
                  value={editColorKey}
                  onChange={setEditColorKey}
                  disabled={updatingSettings}
                />
              </div>

              {/* Dynamic Sessional Activities Manager with Backend Options Only */}
              <div className="pt-4 border-t border-white/5 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="text-xs font-bold text-blue-400 uppercase min-w-0 break-words">Lab Activities &amp; Mark Weights</p>
                  <button 
                    type="button" 
                    onClick={() => setEditSessionalActivities([...editSessionalActivities, { category: 'Lab Tasks', allocatedMarks: 20 }])}
                    className="lm-chip"
                  >
                    + Add Activity
                  </button>
                </div>
                
                <div className="space-y-2 max-h-48 overflow-y-auto pr-1">
                  {editSessionalActivities.map((act, index) => {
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
                          className="lm-field flex-1 min-w-0 !rounded-lg !py-1.5 !px-2.5 font-mono uppercase !text-xs"
                        >
                          {!LAB_PRESET_CATEGORIES.includes(act.category) && (
                            <option value={act.category} key={`current-${act.category}`}>{act.category}</option>
                          )}
                          {LAB_PRESET_CATEGORIES.map(cat => (
                            <option key={cat} value={cat}>{cat}</option>
                          ))}
                        </select>

                        <input 
                          type="number" 
                          placeholder="Weight" 
                          value={act.allocatedMarks} 
                          onChange={(e) => {
                            const updated = [...editSessionalActivities];
                            updated[index].allocatedMarks = Number(e.target.value);
                            setEditSessionalActivities(updated);
                          }}
                          className="lm-field !rounded-lg !py-1.5 !px-2 font-mono !text-xs w-20 shrink-0" 
                          min="0"
                          step="0.5"
                          title="Percentage of the lab's total marks"
                        />
                        <button 
                          type="button"
                          aria-label="Remove Activity"
                          title="Remove Activity"
                          onClick={() => {
                            const updated = editSessionalActivities.filter((_, i) => i !== index);
                            setEditSessionalActivities(updated);
                          }}
                          className="lm-btn-ghost !px-2 !py-1.5 text-red-300 border border-red-500/40 shrink-0"
                        >
                          <TrashIcon className="w-4 h-4" />
                        </button>
                      </div>
                    );
                  })}
                </div>

                {/* Running total. The percentages are meant to add up to 100, so
                    showing the sum lets the teacher see when they have not. */}
                {(() => {
                  const sum = editSessionalActivities.reduce((acc, a) => acc + (Number(a.allocatedMarks) || 0), 0);
                  const exact = Math.abs(sum - 100) < 0.01;
                  return (
                    <div className="flex items-center justify-between gap-2 text-[10px] sm:text-xs font-mono">
                      <span className="text-slate-500">Total allocated</span>
                      <span className={exact ? 'text-emerald-400' : 'text-amber-400'}>
                        {sum.toFixed(2)}%{exact ? '' : ' (target 100%)'}
                      </span>
                    </div>
                  );
                })()}
              </div>

              <div className="pt-3 flex flex-col sm:flex-row gap-2 sm:gap-3">
                <button type="button" onClick={() => setIsSettingsModalOpen(false)} className="lm-btn-ghost w-full sm:w-1/2 uppercase">Cancel</button>
                <button type="submit" disabled={updatingSettings} className="lm-btn w-full sm:w-1/2">
                  {updatingSettings ? 'Saving...' : 'Save Settings'}
                </button>
              </div>
            </form>

            <div className="pt-4 border-t border-white/5 space-y-3">
              <p className="text-xs font-bold text-red-300 uppercase flex items-center gap-2">
                <ExclamationTriangleIcon className="w-4 h-4 shrink-0" />
                Danger Zone
              </p>
              <form onSubmit={handleDeleteLabroomSubmit} className="space-y-3">
                {error && <p className="text-red-300 text-xs">{error}</p>}
                <p className="text-xs text-slate-300 break-words">Type <strong className="text-slate-100">{labroom.labName}</strong> to confirm deletion:</p>
                <input type="text" value={deleteInputName} onChange={(e) => setDeleteInputName(e.target.value)} placeholder="Enter exact lab name" className="lm-field" />
                <button type="submit" disabled={deletingLab || deleteInputName.trim() !== labroom.labName.trim()} className="lm-btn w-full bg-red-600 hover:bg-red-500 text-white">
                  <TrashIcon className="w-4 h-4" />
                  {deletingLab ? 'Deleting...' : 'Permanently Delete Lab'}
                </button>
              </form>
            </div>
            </>
            )}

            {settingsTab === 'bypass' && (
              <BypassLimitsPanel
                apiBase="/labmarks"
                roomId={labroomId}
                roomType="labroom"
                customCategories={editSessionalActivities}
                canEdit={isTeacherOrAdmin}
                showToast={showToast}
              />
            )}

            {settingsTab === 'linking' && (
              <LinkingPanel
                roomType="LABROOM"
                roomId={labroomId}
                canEdit={isTeacherOrAdmin}
                showToast={showToast}
                accent="blue"
              />
            )}

          </div>
        </div>
      )}

      {/* 8. Anonymous Feedback / Complaints Modal */}
      {isComplaintModalOpen && (
        <div className="lm-scrim">
          <div className="lm-modal max-w-md p-4 sm:p-6 space-y-4">
            <div className="flex items-center justify-between gap-3">
              <h3 className="text-base font-extrabold text-blue-300 uppercase flex items-center gap-2 min-w-0 break-words">
                <EnvelopeIcon className="w-4 h-4 shrink-0" />
                Anonymous Complaint Box
              </h3>
              <button type="button" aria-label="Close" title="Close" onClick={() => setIsComplaintModalOpen(false)} className="lm-btn-ghost shrink-0 !px-2.5 !py-2">
                <XMarkIcon className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={handleSendComplaint} className="space-y-3">
              <textarea rows="4" required placeholder="Write your anonymous query or complaint..." value={complaintText} onChange={(e) => setComplaintText(e.target.value)} className="lm-field resize-none" />
              <button type="submit" disabled={sendingComplaint} className="lm-btn w-full">
                <PaperAirplaneIcon className="w-4 h-4" />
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
            <div className="flex items-center justify-between gap-3">
              <h3 className="text-base font-extrabold text-blue-300 uppercase flex items-center gap-2 min-w-0 break-words">
                <MegaphoneIcon className="w-4 h-4 shrink-0" />
                Anonymous Submissions
              </h3>
              <button type="button" aria-label="Close" title="Close" onClick={() => setIsViewComplaintsModalOpen(false)} className="lm-btn-ghost shrink-0 !px-2.5 !py-2">
                <XMarkIcon className="w-4 h-4" />
              </button>
            </div>
            {loadingComplaints ? (
              <ListModalSkeleton rows={3} showActions={false} status="Loading submissions…" />
            ) : complaintsList.length === 0 ? (
              <div className="lm-inset p-6 text-center">
                <p className="text-xs text-slate-500 italic">No feedback submissions received yet.</p>
              </div>
            ) : (
              <div className="max-h-[60vh] overflow-y-auto space-y-3 pr-1">
                {complaintsList.map((c) => (
                  <div key={c._id || `${c.createdAt}-${c.message}`} className="lm-card-flat p-4 space-y-1.5">
                    <p className="text-xs text-slate-100 leading-relaxed break-words">
                      {!c.read && <span className="lm-badge border-cyan-400/40 bg-cyan-500/20 text-cyan-200 font-mono mr-1.5">NEW</span>}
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
            <button type="button" onClick={() => setIsViewComplaintsModalOpen(false)} className="lm-btn-ghost w-full uppercase">Close</button>
          </div>
        </div>
      )}

      {/* Pending Grades Drill-down */}
      {isPendingModalOpen && (
        <div className="lm-scrim">
          <div className="lm-modal max-w-lg p-4 sm:p-6 space-y-4">
            <div className="flex items-start justify-between gap-3">
              <h3 className="text-base font-extrabold text-amber-300 uppercase break-words">Pending Grades</h3>
              <button type="button" aria-label="Close" title="Close" onClick={() => setIsPendingModalOpen(false)} className="lm-btn-ghost shrink-0 !px-2.5 !py-2">
                <XMarkIcon className="w-4 h-4" />
              </button>
            </div>
            {loadingPendingActivities ? (
              <ListModalSkeleton rows={3} showActions={true} status="Loading pending activities…" />
            ) : pendingActivitiesList.length === 0 ? (
              <div className="lm-inset p-6 text-center">
                <CheckIcon className="w-7 h-7 mx-auto text-emerald-400" />
                <p className="text-xs text-slate-500 italic mt-2">Every configured evaluation has been graded for all students.</p>
              </div>
            ) : (
              <div className="max-h-[60vh] overflow-y-auto space-y-2.5 pr-1">
                {pendingActivitiesList.map((act, idx) => {
                  const targetKey = getCategoryTargetKey(act.category);
                  return (
                    <div key={`${act.category}-${act.title}-${idx}`} className="lm-inset p-3.5 rounded-2xl space-y-2">
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <p className="text-xs font-bold text-slate-100 break-words">{act.title}</p>
                          <p className="text-[10px] text-slate-500 uppercase font-bold tracking-wider">{act.category}</p>
                        </div>
                        <span className="lm-badge border-amber-400/30 bg-amber-500/10 text-amber-200 font-mono shrink-0">{act.remainingCount} left</span>
                      </div>
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[10px] text-slate-500 font-mono">{act.gradedCount} / {act.totalStudents} graded</span>
                        <button
                          type="button"
                          onClick={() => {
                            setIsPendingModalOpen(false);
                            navigate(`/labrooms/${labroomId}/sheet/${targetKey}/${encodeURIComponent(act.title)}`, {
                              state: { filterUngraded: true, filterUnassigned: true },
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
            <button type="button" onClick={() => setIsPendingModalOpen(false)} className="lm-btn-ghost w-full uppercase">Close</button>
          </div>
        </div>
      )}

      {/* Student Recheck Request Modal */}
      {isRecheckModalOpen && recheckTarget && (
        <div className="lm-scrim">
          <div className="lm-modal max-w-md p-4 sm:p-6 space-y-4">
            <div className="flex items-start justify-between gap-3">
              <h3 className="text-base font-extrabold text-rose-300 uppercase break-words">Request a Recheck</h3>
              <button type="button" aria-label="Close" title="Close" onClick={() => setIsRecheckModalOpen(false)} className="lm-btn-ghost shrink-0 !px-2.5 !py-2">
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
                  I understand this request is reviewed by the staff who graded me. If it is a false alarm, {recheckPenalty} mark(s) may be deducted from this evaluation.
                </span>
              </label>
              <button type="submit" disabled={submittingRecheck || !recheckAgreed} className="lm-btn w-full py-3 uppercase">
                {submittingRecheck ? 'Sending...' : 'Submit Recheck Request'}
              </button>
            </form>
          </div>
        </div>
      )}

      {/* Staff Recheck Inbox */}
      {isRecheckListOpen && (
        <div className="lm-scrim">
          <div className="lm-modal max-w-2xl p-4 sm:p-6 space-y-4">
            <div className="flex items-start justify-between gap-3">
              <h3 className="text-base font-extrabold text-rose-300 uppercase break-words">Recheck Requests</h3>
              <button type="button" aria-label="Close" title="Close" onClick={() => setIsRecheckListOpen(false)} className="lm-btn-ghost shrink-0 !px-2.5 !py-2">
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
                <p className="text-xs text-slate-500 italic mt-2">No recheck requests have been submitted yet.</p>
              </div>
            ) : (
              <div className="max-h-[60vh] overflow-y-auto space-y-3 pr-1">
                {recheckList.map((r) => {
                  const canManage = isAdmin || String(r.assignedTo || '') === String(user?._id || '') || (!r.assignedTo && isLabInstructor);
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
                        <div className="pt-2 border-t border-white/5 space-y-2">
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
            <button type="button" onClick={() => setIsRecheckListOpen(false)} className="lm-btn-ghost w-full uppercase">Close</button>
          </div>
        </div>
      )}

      {/* Auto-bypass Modal */}
      {isAutoBypassModalOpen && (
        <div className="lm-scrim">
          <div className="lm-modal max-w-md p-4 sm:p-6 space-y-4">
            <div className="flex items-start justify-between gap-3">
              <h3 className="text-base font-extrabold text-amber-300 uppercase break-words">Auto-bypass Category</h3>
              <button type="button" aria-label="Close" title="Close" onClick={() => setIsAutoBypassModalOpen(false)} className="lm-btn-ghost shrink-0 !px-2.5 !py-2">
                <XMarkIcon className="w-4 h-4" />
              </button>
            </div>
            <p className="text-[11px] text-slate-400 leading-relaxed">
              Bypass the weakest evaluations in a category so they stop counting towards the final result. Absent evaluations are bypassed first, then the lowest percentages.
            </p>
            <form onSubmit={runAutoBypass} className="space-y-3">
              <label className="block space-y-1">
                <span className="lm-eyebrow block">Category</span>
                <select value={autoBypassCategory} onChange={(e) => setAutoBypassCategory(e.target.value)} className="lm-field text-sm">
                  {sessionalActivitiesList.map((act) => (
                    <option key={act.category} value={act.category}>{act.category}</option>
                  ))}
                </select>
              </label>
              <label className="block space-y-1">
                <span className="lm-eyebrow block">How many per student</span>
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
              <button type="submit" disabled={runningAutoBypass} className="lm-btn w-full py-3 uppercase">
                {runningAutoBypass ? 'Bypassing...' : 'Run Auto-bypass'}
              </button>
            </form>
          </div>
        </div>
      )}

      {/* 10. Focused Attachment / Photo Inspection Modal */}
      {selectedActivityItem && (
        <div className="lm-scrim">
          <div className="lm-modal max-w-md p-4 sm:p-5 space-y-4 text-center">
            <div className="flex items-start justify-between gap-3 text-left">
              <h3 className="text-xs font-bold text-blue-400 uppercase font-mono min-w-0 break-words">
                {selectedActivityItem.item.title} — Attachment Inspection
              </h3>
              <button type="button" aria-label="Close" title="Close" onClick={() => setSelectedActivityItem(null)} className="lm-btn-ghost shrink-0 !px-2.5 !py-2">
                <XMarkIcon className="w-4 h-4" />
              </button>
            </div>

            {(() => {
              const rawTarget = studentMark?.[selectedActivityItem.targetKey];
              const sScore = Array.isArray(rawTarget)
                ? rawTarget.find(e => e?.title?.trim().toLowerCase() === selectedActivityItem.item.title?.trim().toLowerCase())
                : null;
              const fileObj = sScore?.file || selectedActivityItem.scoreData?.file;

              return fileObj?.url ? (
                <div className="lm-inset p-3 space-y-2">
                  {fileObj.fileType === 'image' || fileObj.url.match(/\.(jpeg|jpg|png|gif)$/i) ? (
                    <img src={fileObj.url} alt="Activity Script" className="max-h-[60vh] mx-auto rounded-xl border border-white/10 object-contain" />
                  ) : (
                    <a href={fileObj.url} target="_blank" rel="noreferrer" className="lm-btn-ghost w-full py-6 text-emerald-300 underline break-words">
<DocumentTextIcon className="w-4 h-4" />
                      Download Attached Script ({fileObj.fileName || 'File'})
                    </a>
                  )}
                </div>
              ) : (
                <div className="lm-inset p-6 space-y-1.5">
                  <p className="text-[10px] sm:text-xs text-slate-400 uppercase">Your Obtained Score</p>
                  <p className="text-2xl sm:text-3xl font-black font-mono text-emerald-400 break-words">
                    {sScore ? (sScore.isAbsent ? 'Marked Absent' : `${effectiveMarks(sScore)} / ${selectedActivityItem.item.totalMarks}`) : 'Pending Evaluation'}
                  </p>
                  {/* The breakdown matters here: this is the headline number a
                      student sees, so a viva-reduced mark needs its cause shown. */}
                  {sScore?.hasViva && !sScore.isAbsent && (
                    <p className="text-[10px] sm:text-xs font-mono text-slate-400">
                      {sScore.obtainedMarks} raw × viva {sScore.vivaMarks}/10
                    </p>
                  )}
                  {sScore?.refGradingEnabled && !sScore.isAbsent && (
                    <p className="text-[10px] sm:text-xs font-mono text-slate-400 leading-snug break-words">
                      own {sScore.ownObtainedMarks ?? 0}/{selectedActivityItem.item.totalMarks}
                      {(sScore.refBreakdown || []).filter((b) => b && b.itemTitle).map((b, bi) => (
                        <span key={bi} className="block">
                          from {b.itemTitle}: {b.missing ? 'not uploaded yet' : b.bypassed ? (b.bypassedMode === 'original' ? `Bypassed → original ${b.sourceObtained}/${b.sourceTotal}` : b.bypassedMode === 'full' ? 'Bypassed → 100%' : 'Bypassed') : b.absent ? 'Absent' : `${b.sourceObtained}/${b.sourceTotal}`} · {b.weightage}%
                        </span>
                      ))}
                    </p>
                  )}
                </div>
              );
            })()}

            <button 
              type="button"
              onClick={() => setSelectedActivityItem(null)} 
              className="lm-btn-ghost w-full uppercase"
            >
              <XMarkIcon className="w-4 h-4" />
              Close
            </button>
          </div>
        </div>
      )}

      {/* Footer */}
      <footer className="relative z-10 mt-8 text-center text-xs text-slate-500">
        <p>© 2026 PUCIT Lab Portal • All Rights Reserved</p>
      </footer>
    </div>
  );
};

export default LabroomDetail;