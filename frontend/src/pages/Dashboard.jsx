import { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  AcademicCapIcon,
  ArrowPathIcon,
  ArrowRightIcon,
  ArrowRightOnRectangleIcon,
  BeakerIcon,
  BellAlertIcon,
  BookOpenIcon,
  ChartBarIcon,
  CheckCircleIcon,
  CheckIcon,
  ClockIcon,
  Cog6ToothIcon,
  EnvelopeIcon,
  ExclamationTriangleIcon,
  EyeIcon,
  MagnifyingGlassIcon,
  PaperAirplaneIcon,
  PlusIcon,
  ShieldCheckIcon,
  SparklesIcon,
  TrashIcon,
  UserGroupIcon,
  UserIcon,
  UserPlusIcon,
  UsersIcon,
  WrenchScrewdriverIcon,
  XMarkIcon,
} from '@heroicons/react/24/outline';
import { useAuth } from '../context/AuthContext';
import { useUI } from '../context/UIContext';
import API from '../api/axios';
import GradeBadge from '../components/GradeBadge';
import RoomColorPicker from '../components/RoomColorPicker';
import { AdminAnalyticsSkeleton, CourseCardsSkeleton, ListModalSkeleton } from '../components/LoadingScreen';
import AssignmentNoticeBar, { useMyAssignments, remainingTime, useTick } from '../components/AssignmentNoticeBar';
import { DEFAULT_ROOM_COLOR, roomAccentStyle, roomRowStyle } from '../utils/roomColors';
import { readCache, writeCache, mutateCache } from '../utils/dataCache';
import {
  fetchVapidConfig,
  getCurrentPushSubscription,
  getNotificationPermission,
  getPushSupportHint,
  isIOSNonStandalone,
  isPushSupported,
  registerServiceWorker,
  subscribeToPush,
  unsubscribeFromPush,
} from '../utils/pushNotifications';

const COURSES_CACHE_TTL = 60_000;
const ADMIN_CACHE_TTL = 30_000;

const formatClassroomList = (classrooms = []) =>
  classrooms.map((cls) => ({
    ...cls,
    _id: cls._id || cls.id || cls.classId,
    courseType: 'CLASSROOM',
    className: cls.className || cls.name || 'Untitled Classroom'
  }));

const formatLabroomList = (labrooms = []) =>
  labrooms.map((lab) => ({
    ...lab,
    _id: lab._id || lab.id || lab.labId,
    courseType: 'LAB',
    className: lab.labName || lab.name || 'Untitled Lab'
  }));

const ACTIVE_WINDOW_MINUTES = 5;

const formatLastActive = (value) => {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '—';
  return date.toLocaleString('en-GB', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
  });
};

const formatRelativeLastActive = (value, now = Date.now()) => {
  if (!value) return 'Never';
  const timestamp = new Date(value).getTime();
  if (Number.isNaN(timestamp)) return 'Never';
  const diff = now - timestamp;
  if (diff <= 0) return 'Just now';
  const minutes = Math.floor(diff / 60000);
  if (minutes < 1) return 'Just now';
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} hr${hours === 1 ? '' : 's'} ago`;
  const days = Math.floor(hours / 24);
  if (days < 30) return `${days} day${days === 1 ? '' : 's'} ago`;
  const months = Math.floor(days / 30);
  if (months < 12) return `${months} month${months === 1 ? '' : 's'} ago`;
  const years = Math.floor(days / 365);
  return `${years} year${years === 1 ? '' : 's'} ago`;
};

const isUserCurrentlyActive = (u, now = Date.now(), windowMinutes = ACTIVE_WINDOW_MINUTES) => {
  const timestamp = new Date(u?.lastActive || u?.createdAt).getTime();
  if (Number.isNaN(timestamp)) return false;
  return now - timestamp <= windowMinutes * 60 * 1000;
};

const PendingWorkList = ({ items }) => {
  const navigate = useNavigate();
  const now = useTick();
  const active = items.filter((item) => new Date(item.dueAt).getTime() > now);
  if (!active.length) return null;

  return (
    <div className="lm-inset border-amber-400/25 bg-amber-950/25 p-2.5 space-y-1.5">
      <p className="text-xs font-bold uppercase tracking-wide text-amber-200 inline-flex items-center gap-1.5">
        <ClockIcon className="w-3.5 h-3.5 text-amber-300" />
        Pending Work
      </p>
      {active.slice(0, 3).map((item) => (
        <button key={item._id} type="button" onClick={() => navigate(`/assignments/${item._id}`)} className="flex w-full items-center justify-between gap-2 text-left text-xs text-slate-200 hover:text-amber-200 transition-colors">
          <span className="truncate">{item.title}</span>
          <span className="font-mono text-amber-300 shrink-0">{remainingTime(item.dueAt, now)}</span>
        </button>
      ))}
    </div>
  );
};

const RoomPendingWork = ({ assignments, roomType, courseId }) => {
  const candidatePending = useMemo(() => {
    if (!assignments || assignments.length === 0) return [];
    const now = Date.now();
    return assignments.filter((item) => {
      const itemRoomId = item.roomId || item.room?._id || item.room;
      return item.roomType === roomType && String(itemRoomId) === String(courseId) && !item.mySubmission && new Date(item.dueAt).getTime() > now;
    });
  }, [assignments, roomType, courseId]);

  if (!candidatePending.length) return null;
  return <PendingWorkList items={candidatePending} />;
};

const Dashboard = () => {
  const { user, logout, updateUser, maintenance, setMaintenance } = useAuth();
  const { confirm: confirmDialog, alert: alertDialog } = useUI();
  const { assignments: myAssignments } = useMyAssignments(user?.role === 'STUDENT', user?._id);

  // Cache keys are scoped per user so switching accounts can never show another
  // user's dashboard data. Reading sessionStorage once gives an instant first
  // paint when navigating back from a classroom.
  const cacheIdentity = user?._id ? `${user._id}:${user.role || 'GUEST'}` : '';
  const coursesCacheKey = cacheIdentity ? `dashboard:courses:${cacheIdentity}` : '';
  const adminCacheKey = cacheIdentity && user?.role === 'ADMIN' ? `dashboard:admin:${cacheIdentity}` : '';
  const initialCoursesCache = useMemo(
    () => (coursesCacheKey ? readCache(coursesCacheKey) : null),
    [coursesCacheKey]
  );
  const initialAdminCache = useMemo(
    () => (adminCacheKey ? readCache(adminCacheKey) : null),
    [adminCacheKey]
  );

  const [classroomsList, setClassroomsList] = useState(() =>
    Array.isArray(initialCoursesCache?.data) ? initialCoursesCache.data : []
  );
  const [pendingTeachers, setPendingTeachers] = useState(() =>
    Array.isArray(initialAdminCache?.data?.pendingTeachers) ? initialAdminCache.data.pendingTeachers : []
  );
  const [analytics, setAnalytics] = useState(() => initialAdminCache?.data?.analytics || null);
  
  // Detailed Analytics Modal & Drill-down states
  const [isAnalyticsModalOpen, setIsAnalyticsModalOpen] = useState(false);
  const [selectedAnalyticsTab, setSelectedAnalyticsTab] = useState('users'); // 'users' | 'classrooms' | 'labrooms' | 'pending'
  const [userRoleFilter, setUserRoleFilter] = useState('ALL'); // 'ALL' | 'STUDENT' | 'TEACHER' | 'TA' | 'ADMIN'
  const [userSearchQuery, setUserSearchQuery] = useState('');
  const [userAssignmentFilter, setUserAssignmentFilter] = useState('ALL'); // 'ALL' | 'UNASSIGNED_USERS' | 'UNASSIGNED_STUDENTS'
  const [detailedAnalyticsData, setDetailedAnalyticsData] = useState(() =>
    initialAdminCache?.data?.detailedAnalyticsData && Array.isArray(initialAdminCache.data.detailedAnalyticsData.users)
      ? initialAdminCache.data.detailedAnalyticsData
      : { users: [], teachers: [] }
  );
  const [viewingUser, setViewingUser] = useState(null);
  const [isViewUserModalOpen, setIsViewUserModalOpen] = useState(false);

  // Admin Activity Log modal state
  const [isActivityLogOpen, setIsActivityLogOpen] = useState(false);
  const [activityLogUsers, setActivityLogUsers] = useState([]);
  const [activityLogLoading, setActivityLogLoading] = useState(false);
  const [activityLogError, setActivityLogError] = useState('');
  const [activityServerMeta, setActivityServerMeta] = useState({
    totalUsers: 0,
    activeWindowMinutes: ACTIVE_WINDOW_MINUTES,
  });
  const [activityRoleFilter, setActivityRoleFilter] = useState('ALL'); // 'ALL' | 'STUDENT' | 'TEACHER' | 'TA' | 'ADMIN' | 'PENDING_TEACHER'
  const [activitySearchQuery, setActivitySearchQuery] = useState('');
  const [activityDateAfter, setActivityDateAfter] = useState('');
  const [activityDateBefore, setActivityDateBefore] = useState('');
  const [activityActiveOnly, setActivityActiveOnly] = useState(false);
  const [activityNow, setActivityNow] = useState(() => Date.now());
  // Offset between the server clock and this browser's clock. Relative times
  // and the "Active Now" window must be measured against server time so a
  // skewed device clock never makes users look active/inactive incorrectly.
  const activityClockOffsetRef = useRef(0);

  // Delete User Confirmation State
  const [userToDelete, setUserToDelete] = useState(null);
  const [isDeleteUserModalOpen, setIsDeleteUserModalOpen] = useState(false);
  const [deletingUser, setDeletingUser] = useState(false);

  // Navbar Quick-Pills Detail Modal State
  const [isNavDetailModalOpen, setIsNavDetailModalOpen] = useState(false);
  const [navModalConfig, setNavModalConfig] = useState({ title: '', items: [], type: 'classroom' });

  const [loading, setLoading] = useState(() => !Array.isArray(initialCoursesCache?.data));
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [fetchError, setFetchError] = useState('');
  const [partialError, setPartialError] = useState('');
  
  // Modal state for Create Classroom / Lab popup
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [newClassData, setNewClassData] = useState({
    name: '',
    courseType: 'CLASSROOM',
    creditHours: 3,
    sectionPrefix: '',
    maxCapacity: 50,
    totalMarks: 100,
    colorKey: DEFAULT_ROOM_COLOR,
    sessionalWeight: 25,
    midsWeight: 35,
    finalsWeight: 40
  });

  // Dynamic Sessional Activities state for Classrooms
  const [sessionalActivities, setSessionalActivities] = useState([
    { category: 'Quiz', customCategory: '', allocatedMarks: 10 },
    { category: 'Assignment', customCategory: '', allocatedMarks: 15 }
  ]);

  // Dynamic Activities state for Labs
  const [labActivities, setLabActivities] = useState([
    { category: 'Lab Tasks', customCategory: '', allocatedMarks: 50 },
    { category: 'Vivas', customCategory: '', allocatedMarks: 30 },
    { category: 'Lab Tests', customCategory: '', allocatedMarks: 20 }
  ]);

  const [creating, setCreating] = useState(false);
  const [modalError, setModalError] = useState('');

  // Approve Teachers modal state (Admin only)
  const [isApproveModalOpen, setIsApproveModalOpen] = useState(false);
  const [loadingPending, setLoadingPending] = useState(false);

  // Maintenance Toggle modal state (Admin only)
  const [isMaintenanceModalOpen, setIsMaintenanceModalOpen] = useState(false);
  const [maintMessage, setMaintMessage] = useState(maintenance?.message || 'Portal is undergoing scheduled maintenance.');
  const [togglingMaint, setTogglingMaint] = useState(false);

  // Fresher registration mode + email quota (Admin only)
  const [fresherMode, setFresherMode] = useState(() =>
    typeof initialAdminCache?.data?.fresherMode === 'boolean' ? initialAdminCache.data.fresherMode : null
  );
  const [emailQuota, setEmailQuota] = useState(() => initialAdminCache?.data?.emailQuota || null);
  const [togglingFresherMode, setTogglingFresherMode] = useState(false);

  // Email quota editor (Admin only): daily hard cap + OTP-only reserve
  const [quotaDraft, setQuotaDraft] = useState(() => {
    const quota = initialAdminCache?.data?.emailQuota;
    return quota
      ? { dailyQuota: String(quota.dailyQuota), otpReserveThreshold: String(quota.otpReserveThreshold) }
      : { dailyQuota: '', otpReserveThreshold: '' };
  });
  const [savingQuota, setSavingQuota] = useState(false);
  const [quotaSaveMsg, setQuotaSaveMsg] = useState('');

  // Student email/roll integrity repair (Admin only)
  const [repairingStudents, setRepairingStudents] = useState(false);
  const [repairMessage, setRepairMessage] = useState('');

  // Registration / OTP delivery lookup (Admin only): "student never received
  // their code" support tool.
  const [isOtpLookupOpen, setIsOtpLookupOpen] = useState(false);
  const [otpLookupQuery, setOtpLookupQuery] = useState('');
  const [otpLookupResult, setOtpLookupResult] = useState(null);
  const [otpLookupError, setOtpLookupError] = useState('');
  const [otpLookupLoading, setOtpLookupLoading] = useState(false);

  // Edit Profile / Password & Email Verification modal state
  const [isProfileModalOpen, setIsProfileModalOpen] = useState(false);
  const [profileData, setProfileData] = useState({
    name: user?.name || '',
    password: '',
    currentPassword: '',
    personalNotificationEmail: user?.personalNotificationEmail || ''
  });
  const [updatingProfile, setUpdatingProfile] = useState(false);
  const [profileError, setProfileError] = useState('');
  const [profileSuccess, setProfileSuccess] = useState('');
  const [showNewPassword, setShowNewPassword] = useState(false);
  const [showCurrentPassword, setShowCurrentPassword] = useState(false);
  const [notifSettingBusy, setNotifSettingBusy] = useState(false);
  const [notifSettingMessage, setNotifSettingMessage] = useState('');
  const [notifSettingError, setNotifSettingError] = useState('');
  const [notifPromptVisible, setNotifPromptVisible] = useState(false);
  const [notifPromptBusy, setNotifPromptBusy] = useState(false);
  const [notifPromptHint, setNotifPromptHint] = useState('');

  // Roll Number & Official Email Missing Check States
  const [isRollNoModalOpen, setIsRollNoModalOpen] = useState(false);
  const [missingRollNoInput, setMissingRollNoInput] = useState('');
  const [rollNoUpdating, setRollNoUpdating] = useState(false);
  const [rollNoMessage, setRollNoMessage] = useState('');

  // PUCIT Email Linking States (For Students)
  const [pucitEmailInput, setPucitEmailInput] = useState('');
  const [emailOtpInput, setEmailOtpInput] = useState('');
  const [emailStep, setEmailStep] = useState('idle'); // 'idle' | 'otp_sent'
  const [emailLoading, setEmailLoading] = useState(false);
  const [emailMessage, setEmailMessage] = useState('');

  const navigate = useNavigate();

  const fetchDashboardData = async ({ force = false } = {}) => {
    if (!coursesCacheKey) return;

    const cached = readCache(coursesCacheKey);
    const cachedCourses = Array.isArray(cached?.data) ? cached.data : null;
    const hasCached = Boolean(cachedCourses);

    // Fresh cache: paint instantly and skip the network entirely. Admin data
    // has its own shorter TTL and is revalidated independently when stale.
    if (!force && cached && !cached.stale) {
      setLoading(false);
      if (user?.role === 'ADMIN') {
        const adminCached = adminCacheKey ? readCache(adminCacheKey) : null;
        if (!adminCached || adminCached.stale) fetchAdminData();
      }
      return;
    }

    try {
      if (hasCached) {
        setLoading(false);
        setIsRefreshing(true);
      } else {
        setLoading(true);
      }
      setFetchError('');
      setPartialError('');

      const [classRes, labRes] = await Promise.all([
        API.get('/classrooms').catch((e) => ({ __failed: true, error: e })),
        API.get('/labrooms').catch((e) => ({ __failed: true, error: e }))
      ]);

      const classFailed = Boolean(classRes.__failed);
      const labFailed = Boolean(labRes.__failed);
      const failedReq = classFailed ? classRes.error : (labFailed ? labRes.error : null);
      const anyFailed = classFailed || labFailed;

      if (failedReq) {
        const resp = failedReq.response;
        const isMaint = resp?.status === 503 || resp?.data?.isUnderMaintenance;
        if (isMaint) {
          setMaintenance({
            isUnderMaintenance: true,
            message: resp?.data?.message || maintenance?.message || 'Portal is currently undergoing scheduled maintenance.',
            retryAfter: resp?.data?.retryAfter
          });
        }
      }

      const classrooms = classFailed ? [] : (classRes.data?.data?.classrooms || classRes.data?.classrooms || []);
      const labrooms = labFailed ? [] : (labRes.data?.data?.labrooms || labRes.data?.labrooms || []);

      // If one half fails on a refresh, keep the cached copy for that half
      // instead of wiping the cards off screen.
      const cachedClasses = cachedCourses ? cachedCourses.filter(c => c.courseType !== 'LAB') : [];
      const cachedLabs = cachedCourses ? cachedCourses.filter(c => c.courseType === 'LAB') : [];
      const nextClasses = classFailed ? cachedClasses : formatClassroomList(classrooms);
      const nextLabs = labFailed ? cachedLabs : formatLabroomList(labrooms);
      const mergedCourses = [...nextClasses, ...nextLabs];

      if (mergedCourses.length > 0 || !anyFailed) {
        setClassroomsList(mergedCourses);
        // Only cache a complete fetch so a transient partial failure never locks
        // a student into seeing only 1 lab or 0 classes for the cache TTL.
        if (!anyFailed) {
          writeCache(coursesCacheKey, mergedCourses, { ttl: COURSES_CACHE_TTL });
        }
      }

      if (anyFailed) {
        const resp = failedReq?.response;
        const isMaint = resp?.status === 503 || resp?.data?.isUnderMaintenance;
        if (!isMaint) {
          if (classFailed && labFailed && !hasCached) {
            setFetchError('Could not load your courses from the server right now. Please try again.');
          } else if (classFailed && cachedClasses.length === 0) {
            setPartialError('Some classrooms could not be loaded right now. Click Retry to load all courses.');
          } else if (labFailed && cachedLabs.length === 0) {
            setPartialError('Some labs could not be loaded right now. Click Retry to load all courses.');
          }
        }
      }

      if (user?.role === 'ADMIN') {
        fetchAdminData();
      }
    } catch (err) {
      console.error('Failed to sync dashboard data:', err);
      if (!hasCached) {
        setFetchError(err.response?.data?.message || 'Could not connect to server to fetch courses.');
      }
    } finally {
      setLoading(false);
      setIsRefreshing(false);
    }
  };

  const fetchAdminData = async ({ force = false } = {}) => {
    if (!adminCacheKey) return;

    const cachedAdmin = readCache(adminCacheKey);
    if (!force && cachedAdmin && !cachedAdmin.stale) return;

    const prevAdmin = cachedAdmin?.data || {};
    const hasCachedAdmin = Boolean(cachedAdmin?.data);
    if (!hasCachedAdmin) setLoadingPending(true);

    try {
      const [pendingRes, analyticsRes, usersRes, quotaRes, modeRes] = await Promise.all([
        API.get('/auth/admin/pending-teachers').catch(() => null),
        API.get('/auth/admin/analytics').catch(() => null),
        API.get('/auth/admin/users').catch(() => null),
        API.get('/auth/admin/email-quota').catch(() => null),
        API.get('/auth/registration-mode').catch(() => null)
      ]);

      const anySuccess = Boolean(pendingRes || analyticsRes || usersRes || quotaRes || modeRes);
      if (!anySuccess) return;

      const fetchedQuota = quotaRes?.data?.data?.emailQuota;
      if (fetchedQuota) {
        setEmailQuota(fetchedQuota);
        setQuotaDraft({
          dailyQuota: String(fetchedQuota.dailyQuota),
          otpReserveThreshold: String(fetchedQuota.otpReserveThreshold)
        });
      }
      const fetchedMode = modeRes?.data?.data?.fresherRegistrationEnabled;
      if (typeof fetchedMode === 'boolean') setFresherMode(fetchedMode);

      const fetchedTeachersRaw = pendingRes?.data?.data?.teachers;
      const fetchedTeachers = Array.isArray(fetchedTeachersRaw) ? fetchedTeachersRaw : null;
      if (fetchedTeachers) setPendingTeachers(fetchedTeachers);

      const fetchedUsersRaw = usersRes?.data?.data?.users || usersRes?.data?.users;
      const fetchedUsers = Array.isArray(fetchedUsersRaw) ? fetchedUsersRaw : null;

      const analyticsData = analyticsRes?.data?.data || null;
      const courseSnapshot = readCache(coursesCacheKey)?.data || classroomsList;
      const nextTeachers = fetchedTeachers || (Array.isArray(prevAdmin.pendingTeachers) ? prevAdmin.pendingTeachers : []);
      const nextUsers = fetchedUsers || (Array.isArray(prevAdmin.detailedAnalyticsData?.users) ? prevAdmin.detailedAnalyticsData.users : []);
      const fallbackAnalytics = {
        totalUsers: nextUsers.length || 1,
        totalClassrooms: courseSnapshot.filter(c => c.courseType !== 'LAB').length,
        totalLabrooms: courseSnapshot.filter(c => c.courseType === 'LAB').length
      };
      const nextAnalytics = analyticsData || prevAdmin.analytics || fallbackAnalytics;

      if (fetchedUsers || fetchedTeachers) {
        setDetailedAnalyticsData((prevData) => ({
          users: fetchedUsers || prevData.users,
          teachers: fetchedTeachers || prevData.teachers
        }));
      }
      setAnalytics((prevAnalytics) => analyticsData || prevAnalytics || fallbackAnalytics);

      writeCache(adminCacheKey, {
        pendingTeachers: nextTeachers,
        analytics: nextAnalytics,
        detailedAnalyticsData: { users: nextUsers, teachers: nextTeachers },
        emailQuota: fetchedQuota || prevAdmin.emailQuota || null,
        fresherMode: typeof fetchedMode === 'boolean'
          ? fetchedMode
          : (typeof prevAdmin.fresherMode === 'boolean' ? prevAdmin.fresherMode : null)
      }, { ttl: ADMIN_CACHE_TTL });
    } catch {
      console.warn('Failed to fetch admin backend data');
    } finally {
      setLoadingPending(false);
    }
  };

  useEffect(() => {
    const cached = coursesCacheKey ? readCache(coursesCacheKey) : null;
    if (Array.isArray(cached?.data)) {
      setClassroomsList(cached.data);
      setLoading(false);
    } else {
      setClassroomsList([]);
    }
    fetchDashboardData();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [coursesCacheKey]);

  // Admin: load the full Activity Log (lastActive timestamps) for local filtering
  const fetchActivityLog = useCallback(async ({ silent = false } = {}) => {
    if (!silent) {
      setActivityLogLoading(true);
      setActivityLogError('');
    }
    try {
      const res = await API.get('/auth/admin/activity-log');
      const data = res.data?.data || {};
      const users = Array.isArray(data.users) ? data.users : [];
      const serverTimeMs = new Date(data.serverTime).getTime();
      if (!Number.isNaN(serverTimeMs)) {
        activityClockOffsetRef.current = serverTimeMs - Date.now();
      }
      setActivityLogUsers(users);
      setActivityServerMeta({
        totalUsers: data.totalUsers ?? users.length,
        activeWindowMinutes: data.activeWindowMinutes ?? ACTIVE_WINDOW_MINUTES,
      });
      setActivityNow(Date.now() + activityClockOffsetRef.current);
      if (silent) setActivityLogError('');
    } catch (err) {
      if (!silent) {
        setActivityLogError(err.response?.data?.message || 'Could not load the activity log. Please try again.');
      }
    } finally {
      if (!silent) setActivityLogLoading(false);
    }
  }, []);

  const handleOpenActivityLog = () => {
    setActivityRoleFilter('ALL');
    setActivitySearchQuery('');
    setActivityDateAfter('');
    setActivityDateBefore('');
    setActivityActiveOnly(false);
    setIsActivityLogOpen(true);
    fetchActivityLog();
  };

  useEffect(() => {
    if (!isActivityLogOpen) return undefined;
    setActivityNow(Date.now() + activityClockOffsetRef.current);
    // Keep the open log live: advance the relative clock and silently pull
    // fresh lastActive timestamps every 30 seconds.
    const timer = setInterval(() => {
      setActivityNow(Date.now() + activityClockOffsetRef.current);
      fetchActivityLog({ silent: true });
    }, 30000);
    return () => clearInterval(timer);
  }, [isActivityLogOpen, fetchActivityLog]);

  const handleToggleFresherMode = async () => {
    if (togglingFresherMode) return;
    setTogglingFresherMode(true);
    try {
      const res = await API.post('/auth/admin/registration-mode', { fresherRegistrationEnabled: !fresherMode });
      const updated = res.data?.data?.fresherRegistrationEnabled;
      if (typeof updated === 'boolean') {
        setFresherMode(updated);
        mutateCache(adminCacheKey, (prev) => ({ ...prev, fresherMode: updated }));
      }
    } catch (err) {
      console.warn('Failed to toggle fresher registration mode:', err?.response?.data?.message || err.message);
    } finally {
      setTogglingFresherMode(false);
    }
  };

  // Admin: trace where a registration OTP was actually delivered
  const handleOtpLookup = async (e) => {
    if (e) e.preventDefault();
    const value = otpLookupQuery.trim();
    if (!value || otpLookupLoading) return;
    setOtpLookupLoading(true);
    setOtpLookupError('');
    setOtpLookupResult(null);
    try {
      const res = await API.get('/auth/admin/registration-lookup', { params: { value } });
      setOtpLookupResult(res.data?.data || null);
    } catch (err) {
      setOtpLookupError(err.response?.data?.message || 'Lookup failed. Try again.');
    } finally {
      setOtpLookupLoading(false);
    }
  };

  // Admin: save the daily email hard cap + OTP-only reserve threshold
  const handleSaveQuota = async () => {
    if (savingQuota) return;
    setSavingQuota(true);
    setQuotaSaveMsg('');
    try {
      const daily = Number(quotaDraft.dailyQuota);
      const reserve = Number(quotaDraft.otpReserveThreshold);
      if (!Number.isFinite(daily) || daily < 1 || !Number.isFinite(reserve) || reserve < 1) {
        setQuotaSaveMsg('Both limits must be positive whole numbers.');
        return;
      }
      await API.patch('/auth/admin/email-quota', { dailyQuota: daily, otpReserveThreshold: reserve });
      setQuotaSaveMsg('Saved. Apply for the next email.');
      fetchAdminData({ force: true });
    } catch (err) {
      setQuotaSaveMsg(err.response?.data?.message || 'Failed to save email quota settings.');
    } finally {
      setSavingQuota(false);
    }
  };

  // Admin: zero the daily email counter immediately
  const handleResetQuota = async () => {
    if (savingQuota) return;
    setSavingQuota(true);
    try {
      await API.post('/auth/admin/email-quota/reset');
      setQuotaSaveMsg('Daily counter reset. Emails can be sent again.');
      fetchAdminData({ force: true });
    } catch (err) {
      setQuotaSaveMsg(err.response?.data?.message || 'Failed to reset daily counter.');
    } finally {
      setSavingQuota(false);
    }
  };

  // Admin one-click repair: dry-run preview first, then a confirmation to commit
  // (promotes verified roll@pucit emails, deletes flaw-group students, dedupes roll numbers).
  const handleRepairStudents = async () => {
    if (repairingStudents) return;
    setRepairingStudents(true);
    setRepairMessage('');
    try {
      const dryRunRes = await API.post('/auth/admin/fix-student-email-integrity', { dryRun: true });
      const dryReport = dryRunRes.data?.data?.report || {};
      const summary = `Preview: ${dryReport.promoted?.length || 0} to promote, ${dryReport.deletedFlawGroup?.length || 0} to delete (flaw group), ${dryReport.duplicateRolls?.length || 0} duplicate roll(s) to remove, ${dryReport.conflicts?.length || 0} conflicts.`;
      await alertDialog({
        title: 'Student repair (dry run)',
        message: `${summary}\n\nThis preview will NOT modify anything.`,
        confirmLabel: 'Continue',
      });
      const confirmed = await confirmDialog({
        title: 'Commit the repair now?',
        message:
          'This promotes/fixes verified accounts and permanently deletes flaw-group students. This cannot be undone.',
        confirmLabel: 'Commit repair',
        cancelLabel: 'Cancel',
        tone: 'danger',
      });
      if (!confirmed) {
        setRepairingStudents(false);
        return;
      }
      const commitRes = await API.post('/auth/admin/fix-student-email-integrity', { dryRun: false });
      setRepairMessage(commitRes.data?.message || 'Student repair completed.');
    } catch (err) {
      setRepairMessage(err.response?.data?.message || 'Student repair failed.');
    } finally {
      setRepairingStudents(false);
      fetchDashboardData({ force: true });
    }
  };

  const handleCourseTypeChange = (type) => {
    setNewClassData({
      ...newClassData,
      courseType: type,
      creditHours: type === 'LAB' ? 1 : 3
    });
  };

  const handleAddActivityRow = (type) => {
    if (type === 'CLASSROOM') {
      setSessionalActivities([...sessionalActivities, { category: 'Quiz', customCategory: '', allocatedMarks: 5 }]);
    } else {
      setLabActivities([...labActivities, { category: 'Lab Tasks', customCategory: '', allocatedMarks: 20 }]);
    }
  };

  const handleRemoveActivityRow = (index, type) => {
    if (type === 'CLASSROOM') {
      if (sessionalActivities.length === 1) return;
      setSessionalActivities(sessionalActivities.filter((_, i) => i !== index));
    } else {
      if (labActivities.length === 1) return;
      setLabActivities(labActivities.filter((_, i) => i !== index));
    }
  };

  const handleActivityChange = (index, field, value, type) => {
    if (type === 'CLASSROOM') {
      const updated = [...sessionalActivities];
      updated[index][field] = field === 'allocatedMarks' ? Number(value) : value;
      setSessionalActivities(updated);
    } else {
      const updated = [...labActivities];
      updated[index][field] = field === 'allocatedMarks' ? Number(value) : value;
      setLabActivities(updated);
    }
  };

  const handleCreateClassroomRequest = async () => {
    const sWeight = Number(newClassData.sessionalWeight) || 0;
    const mWeight = Number(newClassData.midsWeight) || 0;
    const fWeight = Number(newClassData.finalsWeight) || 0;

    if (sWeight + mWeight + fWeight !== 100) {
      throw new Error(`Main grading weights must total exactly 100% (Current sum: ${sWeight + mWeight + fWeight}%)`);
    }

    const totalSessionalAllocated = sessionalActivities.reduce((acc, curr) => acc + (Number(curr.allocatedMarks) || 0), 0);
    if (totalSessionalAllocated > sWeight) {
      throw new Error(`Total sessional activities marks (${totalSessionalAllocated}) cannot exceed your allocated Sessional Weight (${sWeight}%)!`);
    }

    const payload = {
      className: newClassData.name.trim(),
      creditHours: Number(newClassData.creditHours) || 3,
sectionPrefix: newClassData.sectionPrefix.trim().toUpperCase(),
      maxCapacity: newClassData.maxCapacity,
      // Total solid marks this lab is worth. The activity percentages below are
      // percentages OF this number, so a 50-mark lab and a 100-mark lab produce
      // the same percentages but different marks awarded. Editable later in
      // Lab Settings.
      totalMarks: Number(newClassData.totalMarks) || 100,
      colorKey: newClassData.colorKey,
      gradingScheme: {
        sessionalWeight: sWeight,
        midsWeight: mWeight,
        finalsWeight: fWeight
      },
      sessionalActivities: sessionalActivities.map(act => ({
        category: act.category,
        allocatedMarks: Number(act.allocatedMarks) || 0
      }))
    };

    return await API.post('/classrooms', payload);
  };

  const handleCreateLabRequest = async () => {
    const payload = {
      labName: newClassData.name.trim(),
      creditHours: Number(newClassData.creditHours) || 1,
      sectionPrefix: newClassData.sectionPrefix.trim().toUpperCase(),
      maxCapacity: Number(newClassData.maxCapacity) || 40,
      colorKey: newClassData.colorKey,
      sessionalActivities: labActivities.map(act => ({
        category: act.category,
        allocatedMarks: Number(act.allocatedMarks) || 0
      }))
    };

    return await API.post('/labrooms', payload);
  };

  const handleCreateClassroom = async (e) => {
    e.preventDefault();
    setCreating(true);
    setModalError('');

    try {
      const isLab = newClassData.courseType === 'LAB';
      if (isLab) {
        await handleCreateLabRequest();
      } else {
        await handleCreateClassroomRequest();
      }

      await fetchDashboardData({ force: true });
      setIsModalOpen(false);
      
        setNewClassData({
          name: '',
          courseType: 'CLASSROOM',
          creditHours: 3,
          sectionPrefix: '',
          maxCapacity: 50,
          totalMarks: 100,
          colorKey: DEFAULT_ROOM_COLOR,
          sessionalWeight: 25,
          midsWeight: 35,
          finalsWeight: 40
        });
      setSessionalActivities([
        { category: 'Quiz', customCategory: '', allocatedMarks: 10 },
        { category: 'Assignment', customCategory: '', allocatedMarks: 15 }
      ]);
      setLabActivities([
        { category: 'Lab Tasks', customCategory: '', allocatedMarks: 50 },
        { category: 'Vivas', customCategory: '', allocatedMarks: 30 },
        { category: 'Lab Tests', customCategory: '', allocatedMarks: 20 }
      ]);
    } catch (err) {
      setModalError(err.message || err.response?.data?.message || 'Failed to create classroom/lab.');
    } finally {
      setCreating(false);
    }
  };

  const handleToggleMaintenance = async () => {
    setTogglingMaint(true);
    try {
      const nextStatus = !maintenance.isUnderMaintenance;
      const res = await API.post('/auth/admin/maintenance', {
        isUnderMaintenance: nextStatus,
        message: maintMessage
      });
      if (res.data?.data) {
        setMaintenance(res.data.data);
      }
      setIsMaintenanceModalOpen(false);
      await alertDialog({
        title: 'Maintenance mode updated',
        message: `Maintenance mode successfully turned ${nextStatus ? 'ON' : 'OFF'}.`,
      });
    } catch (err) {
      await alertDialog({
        title: 'Update failed',
        message: err.response?.data?.message || 'Failed to update maintenance mode.',
        tone: 'danger',
      });
    } finally {
      setTogglingMaint(false);
    }
  };

  const notificationsEnabled = user?.notificationsEnabled !== false;
  const notificationDeviceHint =
    getPushSupportHint() ||
    (notificationsEnabled && getNotificationPermission() === 'denied'
      ? 'Notifications are blocked in your browser settings for this site. Allow them, then toggle notifications off and on again.'
      : '');

  // Show a one-time prompt on the dashboard so users know notifications exist.
  // Once they turn notifications on or dismiss it, it never comes back.
  useEffect(() => {
    if (!user?._id || user.notificationsEnabled === false) {
      setNotifPromptVisible(false);
      return undefined;
    }
    const dismissKey = `lm-notif-prompt-dismissed:${user._id}`;
    try {
      if (localStorage.getItem(dismissKey) === '1') {
        setNotifPromptVisible(false);
        return undefined;
      }
    } catch {
      // Ignore storage access errors and decide from device state.
    }
    if (!isPushSupported() || isIOSNonStandalone()) {
      setNotifPromptVisible(false);
      return undefined;
    }

    let cancelled = false;
    const checkPrompt = async () => {
      try {
        const config = await fetchVapidConfig();
        if (cancelled) return;
        if (!config.enabled || !config.publicKey) {
          setNotifPromptVisible(false);
          return;
        }
        await registerServiceWorker();
        const permission = getNotificationPermission();
        const subscription = await getCurrentPushSubscription();
        if (cancelled) return;
        setNotifPromptVisible(!(permission === 'granted' && subscription));
      } catch {
        if (!cancelled) setNotifPromptVisible(false);
      }
    };
    checkPrompt();
    return () => {
      cancelled = true;
    };
  }, [user?._id, user?.notificationsEnabled]);

  const dismissNotificationPrompt = () => {
    if (user?._id) {
      try {
        localStorage.setItem(`lm-notif-prompt-dismissed:${user._id}`, '1');
      } catch {
        // Ignore storage access errors.
      }
    }
    setNotifPromptVisible(false);
    setNotifPromptHint('');
  };

  const handleEnableNotificationsFromPrompt = async () => {
    setNotifPromptBusy(true);
    setNotifPromptHint('');
    try {
      const hint = getPushSupportHint();
      if (hint) throw new Error(hint);
      await subscribeToPush();
      dismissNotificationPrompt();
    } catch (err) {
      setNotifPromptHint(
        err?.response?.data?.message || err?.message || 'Could not enable notifications.'
      );
    } finally {
      setNotifPromptBusy(false);
    }
  };

  const handleToggleNotificationsSetting = async () => {
    if (notifSettingBusy) return;
    const nextEnabled = !notificationsEnabled;
    setNotifSettingBusy(true);
    setNotifSettingError('');
    setNotifSettingMessage('');
    try {
      if (nextEnabled) {
        const hint = getPushSupportHint();
        if (hint) throw new Error(hint);
        await subscribeToPush();
      }
      const res = await API.patch('/auth/update-profile', {
        notificationsEnabled: nextEnabled,
      });
      if (res.data?.data?.user) {
        updateUser(res.data.data.user);
      }
      if (!nextEnabled) {
        await unsubscribeFromPush();
        try {
          if (user?._id) localStorage.setItem(`lm-notif-prompt-dismissed:${user._id}`, '1');
        } catch {
          // Ignore storage access errors.
        }
      }
      setNotifSettingMessage(
        nextEnabled
          ? 'Notifications are on for this device.'
          : 'Notifications are off for your account.'
      );
    } catch (err) {
      setNotifSettingError(
        err?.response?.data?.message ||
          err?.message ||
          'Could not update notification settings.'
      );
    } finally {
      setNotifSettingBusy(false);
    }
  };

  const openProfileModal = () => {
    setProfileData({
      name: user?.name || '',
      password: '',
      currentPassword: '',
      personalNotificationEmail: user?.personalNotificationEmail || '',
    });
    setProfileError('');
    setProfileSuccess('');
    setNotifSettingError('');
    setNotifSettingMessage('');
    setIsProfileModalOpen(true);
  };

  const handleUpdateProfile = async (e) => {
    e.preventDefault();
    setUpdatingProfile(true);
    setProfileError('');
    setProfileSuccess('');

    try {
      const payload = { name: profileData.name.trim() };
      
      if (!isPucitVerified) {
        payload.personalNotificationEmail = profileData.personalNotificationEmail.trim().toLowerCase();
      }

      if (profileData.password.trim().length > 0) {
        if (profileData.currentPassword.trim().length === 0) {
          setProfileError('Current password is required to set a new password.');
          setUpdatingProfile(false);
          return;
        }
        payload.password = profileData.password.trim();
        payload.currentPassword = profileData.currentPassword.trim();
      }

      const res = await API.patch('/auth/update-profile', payload);
      setProfileSuccess(res.data?.message || 'Profile updated successfully!');
      if (res.data?.data?.user) {
        updateUser(res.data.data.user);
      }
      setTimeout(() => {
        setIsProfileModalOpen(false);
      }, 1000);
    } catch (err) {
      setProfileError(err.response?.data?.message || 'Failed to update profile details.');
    } finally {
      setUpdatingProfile(false);
    }
  };

  const handleUpdateMissingRollNo = async (e) => {
    e.preventDefault();
    setRollNoUpdating(true);
    setRollNoMessage('');

    try {
      const res = await API.patch('/auth/update-rollno', {
        rollNo: missingRollNoInput.trim().toUpperCase()
      });
      setRollNoMessage('Official roll number claimed successfully!');
      if (res.data?.data?.user) {
        updateUser(res.data.data.user);
      }
      setTimeout(() => {
        setIsRollNoModalOpen(false);
        window.location.reload();
      }, 1000);
    } catch (err) {
      setRollNoMessage(err.response?.data?.message || 'Failed to update roll number.');
    } finally {
      setRollNoUpdating(false);
    }
  };

  const handleInitiateEmailLink = async (e) => {
    e.preventDefault();
    setEmailLoading(true);
    setEmailMessage('');

    try {
      // Official email is always derived from the roll number — not changeable.
      const officialEmail = user?.rollNo ? `${user.rollNo.toLowerCase()}@pucit.edu.pk` : pucitEmailInput.trim().toLowerCase();
      const res = await API.post('/auth/attach-email/initiate', {
        universityEmail: officialEmail
      });
      setEmailMessage(res.data?.message || 'OTP sent to your PUCIT email!');
      setEmailStep('otp_sent');
    } catch (err) {
      setEmailMessage(err.response?.data?.message || 'Failed to send verification code.');
    } finally {
      setEmailLoading(false);
    }
  };

  const handleVerifyEmailOtp = async (e) => {
    e.preventDefault();
    setEmailLoading(true);
    setEmailMessage('');

    try {
      const officialEmail = user?.rollNo ? `${user.rollNo.toLowerCase()}@pucit.edu.pk` : pucitEmailInput.trim().toLowerCase();
      const res = await API.post('/auth/attach-email/verify-otp', {
        universityEmail: officialEmail,
        otp: emailOtpInput.trim()
      });
      setEmailMessage(res.data?.message || 'PUCIT email verified successfully!');
      
      if (res.data?.data?.user) {
        updateUser(res.data.data.user);
      }

      setTimeout(() => {
        window.location.reload();
      }, 1200);
    } catch (err) {
      setEmailMessage(err.response?.data?.message || 'Invalid or expired OTP.');
    } finally {
      setEmailLoading(false);
    }
  };

  const handleApproveTeacher = async (teacherId) => {
    try {
      await API.patch(`/auth/admin/approve-teacher/${teacherId}`);
      setPendingTeachers((prev) => prev.filter((t) => t._id !== teacherId));
      setDetailedAnalyticsData((prev) => ({
        ...prev,
        teachers: (prev.teachers || []).filter((t) => t._id !== teacherId)
      }));
      mutateCache(adminCacheKey, (prev) => ({
        ...prev,
        pendingTeachers: (prev.pendingTeachers || []).filter((t) => t._id !== teacherId),
        detailedAnalyticsData: prev.detailedAnalyticsData
          ? { ...prev.detailedAnalyticsData, teachers: (prev.detailedAnalyticsData.teachers || []).filter((t) => t._id !== teacherId) }
          : prev.detailedAnalyticsData
      }));
      await alertDialog({
        title: 'Teacher approved',
        message: 'Role updated to TEACHER and the welcome email has been dispatched.',
      });
    } catch (err) {
      await alertDialog({
        title: 'Approval failed',
        message: err.response?.data?.message || 'Failed to approve teacher.',
        tone: 'danger',
      });
    }
  };

  const handleRejectTeacher = async (teacherId) => {
    try {
      await API.patch(`/auth/admin/reject-teacher/${teacherId}`).catch(() => {
        API.delete(`/admin/users/${teacherId}`);
      });
      setPendingTeachers((prev) => prev.filter((t) => t._id !== teacherId));
      setDetailedAnalyticsData((prev) => ({
        ...prev,
        teachers: (prev.teachers || []).filter((t) => t._id !== teacherId)
      }));
      mutateCache(adminCacheKey, (prev) => ({
        ...prev,
        pendingTeachers: (prev.pendingTeachers || []).filter((t) => t._id !== teacherId),
        detailedAnalyticsData: prev.detailedAnalyticsData
          ? { ...prev.detailedAnalyticsData, teachers: (prev.detailedAnalyticsData.teachers || []).filter((t) => t._id !== teacherId) }
          : prev.detailedAnalyticsData
      }));
      await alertDialog({ title: 'Request rejected', message: 'The teacher request has been rejected.' });
    } catch (err) {
      await alertDialog({
        title: 'Rejection failed',
        message: err.response?.data?.message || 'Failed to reject teacher request.',
        tone: 'danger',
      });
    }
  };

  const handleConfirmDeleteUser = async () => {
    if (!userToDelete) return;
    setDeletingUser(true);
    try {
      await API.delete(`/auth/admin/users/${userToDelete._id}`).catch(() => {
        API.delete(`/admin/users/${userToDelete._id}`);
      });

      // Update local state
      setDetailedAnalyticsData(prev => ({
        ...prev,
        users: prev.users.filter(u => u._id !== userToDelete._id)
      }));
      setAnalytics(prev => prev ? ({ ...prev, totalUsers: Math.max(0, (prev.totalUsers || 1) - 1) }) : null);
      mutateCache(adminCacheKey, (prev) => ({
        ...prev,
        analytics: prev.analytics
          ? { ...prev.analytics, totalUsers: Math.max(0, (prev.analytics.totalUsers || 1) - 1) }
          : prev.analytics,
        detailedAnalyticsData: prev.detailedAnalyticsData
          ? { ...prev.detailedAnalyticsData, users: (prev.detailedAnalyticsData.users || []).filter((u) => u._id !== userToDelete._id) }
          : prev.detailedAnalyticsData
      }));

      setIsDeleteUserModalOpen(false);
      setUserToDelete(null);
      await alertDialog({ title: 'Account deleted', message: 'The user account has been deleted.' });
    } catch (err) {
      await alertDialog({
        title: 'Delete failed',
        message: err.response?.data?.message || 'Failed to delete user account.',
        tone: 'danger',
      });
    } finally {
      setDeletingUser(false);
    }
  };

  const getParticipantRole = (cls) => {
    const uid = user?._id ? String(user._id) : '';
    if (user?.role === 'ADMIN') return { label: 'Administrator', color: 'bg-purple-500/12 border-purple-400/35 text-purple-200' };
    if (String(cls.teacher?._id || cls.teacher || '') === uid) return { label: 'Instructor', color: 'bg-amber-500/12 border-amber-400/35 text-amber-200' };
    if (cls.tas?.some(ta => String(ta?._id || ta || '') === uid)) return { label: 'Teaching Assistant (TA)', color: 'bg-sky-500/12 border-sky-400/35 text-sky-200' };
    return { label: 'Student Enrolled', color: 'bg-emerald-500/12 border-emerald-400/35 text-emerald-200' };
  };

  const isStudent = user?.role === 'STUDENT';
  const isAdmin = user?.role === 'ADMIN';
  const isTeacherOrAdmin = ['TEACHER', 'ADMIN'].includes(user?.role);
  
  const rawRoll = (user?.rollNo || user?.rollNumber || '').trim().toUpperCase();
  const isTempOrFresherRoll = Boolean(
    !rawRoll ||
    rawRoll.startsWith('FRESHER_') ||
    /^[A-Z]{2,5}[FS]\d{2}[A-Z]?$/.test(rawRoll)
  );

  const isPucitVerified = Boolean(
    user?.isUniversityEmailVerified || 
    (user?.email && user.email.endsWith('@pucit.edu.pk')) ||
    !isStudent || 
    isAdmin
  );

  const needsRollNo = isStudent && isTempOrFresherRoll;
  const needsEmailLink = isStudent && !isPucitVerified;

  const {
    classroomsOnly,
    labroomsOnly,
    enrolledClassrooms,
    enrolledLabs,
    assignedTAsCourses,
    createdClassrooms,
    createdLabrooms,
    assignedTeacherCourses,
    assignedUserIds,
    classEnrolledStudentIds,
    labEnrolledStudentIds,
  } = useMemo(() => {
    const uid = user?._id ? String(user._id) : '';
    const classes = classroomsList.filter(c => c.courseType !== 'LAB');
    const labs = classroomsList.filter(c => c.courseType === 'LAB');
    const assignedIds = new Set();
    const classStudentIds = new Set();
    const labStudentIds = new Set();

    classroomsList.forEach(c => {
      const isClass = c.courseType === 'CLASSROOM';
      const isLab = c.courseType === 'LAB';
      (c.students || []).forEach(s => {
        const id = s?._id || s;
        if (!id) return;
        assignedIds.add(String(id));
        if (isClass) classStudentIds.add(String(id));
        if (isLab) labStudentIds.add(String(id));
      });
      (c.tas || []).forEach(t => {
        const id = t?._id || t;
        if (id) assignedIds.add(String(id));
      });
      const tid = c.teacher?._id || c.teacher;
      if (tid) assignedIds.add(String(tid));
      const cid = c.createdBy?._id || c.createdBy;
      if (cid) assignedIds.add(String(cid));
    });

    return {
      classroomsOnly: classes,
      labroomsOnly: labs,
      enrolledClassrooms: classes.filter(c => c.students?.some(s => String(s?._id || s) === uid)),
      enrolledLabs: labs.filter(l => l.students?.some(s => String(s?._id || s) === uid)),
      assignedTAsCourses: classroomsList.filter(c => c.tas?.some(ta => String(ta?._id || ta) === uid)),
      createdClassrooms: classes.filter(c => String(c.teacher?._id || c.teacher) === uid),
      createdLabrooms: labs.filter(l => String(l.teacher?._id || l.teacher) === uid),
      assignedTeacherCourses: classroomsList.filter(c => String(c.teacher?._id || c.teacher) === uid || c.tas?.some(ta => String(ta?._id || ta) === uid)),
      assignedUserIds: assignedIds,
      classEnrolledStudentIds: classStudentIds,
      labEnrolledStudentIds: labStudentIds,
    };
  }, [classroomsList, user?._id]);

  // Students assigned as TAs on any active classroom/lab keep role STUDENT.
  // Build a TA identity directory so role filters and the Active Log can show
  // them under "TAs" too without changing their permanent role.
  const taDirectory = useMemo(() => {
    const ids = new Set();
    const rolls = new Set();
    classroomsList.forEach((c) => {
      (c.tas || []).forEach((ta) => {
        const id = ta?._id || ta;
        if (id) ids.add(String(id));
        const roll = String(ta?.rollNo || '').trim().toUpperCase();
        if (roll) rolls.add(roll);
      });
      (c.taRollNumbers || []).forEach((r) => {
        const roll = String(r || '').trim().toUpperCase();
        if (roll) rolls.add(roll);
      });
    });
    return { ids, rolls };
  }, [classroomsList]);

  const isEffectiveTA = (u) => {
    if (!u) return false;
    if (u.role === 'TA' || u.isTA === true) return true;
    if (u._id && taDirectory.ids.has(String(u._id))) return true;
    const roll = String(u.rollNo || '').trim().toUpperCase();
    return Boolean(roll && taDirectory.rolls.has(roll));
  };

  const unassignedUsersCount = useMemo(
    () => detailedAnalyticsData.users.filter(u => !assignedUserIds.has(String(u._id))).length,
    [detailedAnalyticsData.users, assignedUserIds]
  );
  const unassignedStudentsCount = useMemo(
    () => detailedAnalyticsData.users.filter(u => u.role === 'STUDENT' && !classEnrolledStudentIds.has(String(u._id)) && !labEnrolledStudentIds.has(String(u._id))).length,
    [detailedAnalyticsData.users, classEnrolledStudentIds, labEnrolledStudentIds]
  );
  const assignmentFilterLabel = userAssignmentFilter === 'UNASSIGNED_USERS' ? 'Unassigned Users' : userAssignmentFilter === 'UNASSIGNED_STUDENTS' ? 'Unassigned Students' : 'ALL';

  const filteredAnalyticsUsers = useMemo(() => {
    const q = userSearchQuery.trim().toLowerCase();
    return detailedAnalyticsData.users.filter(u => {
      if (userRoleFilter === 'TA') {
        if (!isEffectiveTA(u)) return false;
      } else if (userRoleFilter !== 'ALL' && u.role !== userRoleFilter) {
        return false;
      }
      if (userAssignmentFilter === 'UNASSIGNED_USERS' && assignedUserIds.has(String(u._id))) return false;
      if (userAssignmentFilter === 'UNASSIGNED_STUDENTS' && (u.role !== 'STUDENT' || classEnrolledStudentIds.has(String(u._id)) || labEnrolledStudentIds.has(String(u._id)))) return false;
      if (q) {
        return (u.name || '').toLowerCase().includes(q)
          || (u.email || '').toLowerCase().includes(q)
          || (u.rollNo || '').toLowerCase().includes(q)
          || (u.registrationNo || '').toLowerCase().includes(q);
      }
      return true;
    });
  }, [detailedAnalyticsData.users, userRoleFilter, userAssignmentFilter, userSearchQuery, assignedUserIds, classEnrolledStudentIds, labEnrolledStudentIds, taDirectory]);

  const activityRoleCounts = useMemo(() => {
    const counts = { ALL: activityLogUsers.length, STUDENT: 0, TEACHER: 0, TA: 0, ADMIN: 0, PENDING_TEACHER: 0 };
    activityLogUsers.forEach((u) => {
      if (counts[u.role] !== undefined) counts[u.role] += 1;
      if (isEffectiveTA(u)) counts.TA += 1;
    });
    return counts;
  }, [activityLogUsers, taDirectory]);

  const activityActiveCount = useMemo(
    () => activityLogUsers.filter((u) => isUserCurrentlyActive(u, activityNow, activityServerMeta.activeWindowMinutes)).length,
    [activityLogUsers, activityNow, activityServerMeta.activeWindowMinutes]
  );

  const filteredActivityLog = useMemo(() => {
    const q = activitySearchQuery.trim().toLowerCase();
    const afterTs = activityDateAfter ? new Date(`${activityDateAfter}T00:00:00`).getTime() : null;
    const beforeTs = activityDateBefore ? new Date(`${activityDateBefore}T23:59:59.999`).getTime() : null;
    const activeWindowMs = (activityServerMeta.activeWindowMinutes || ACTIVE_WINDOW_MINUTES) * 60 * 1000;

    return activityLogUsers
      .filter((u) => {
        if (activityRoleFilter === 'TA') {
          if (!isEffectiveTA(u)) return false;
        } else if (activityRoleFilter !== 'ALL' && u.role !== activityRoleFilter) {
          return false;
        }
        const lastActiveTs = new Date(u.lastActive || u.createdAt).getTime();
        if (Number.isNaN(lastActiveTs)) return false;
        if (activityActiveOnly && activityNow - lastActiveTs > activeWindowMs) return false;
        if (afterTs !== null && lastActiveTs < afterTs) return false;
        if (beforeTs !== null && lastActiveTs > beforeTs) return false;
        if (q) {
          return (u.name || '').toLowerCase().includes(q)
            || (u.email || '').toLowerCase().includes(q)
            || (u.rollNo || '').toLowerCase().includes(q)
            || (u.registrationNo || '').toLowerCase().includes(q);
        }
        return true;
      })
      .sort((a, b) => new Date(b.lastActive || b.createdAt).getTime() - new Date(a.lastActive || a.createdAt).getTime());
  }, [
    activityLogUsers,
    activityRoleFilter,
    activitySearchQuery,
    activityDateAfter,
    activityDateBefore,
    activityActiveOnly,
    activityNow,
    activityServerMeta.activeWindowMinutes,
    taDirectory,
  ]);

  const activityFiltersDirty = activityRoleFilter !== 'ALL'
    || activitySearchQuery.trim() !== ''
    || activityDateAfter !== ''
    || activityDateBefore !== ''
    || activityActiveOnly;

  const resetActivityFilters = () => {
    setActivityRoleFilter('ALL');
    setActivitySearchQuery('');
    setActivityDateAfter('');
    setActivityDateBefore('');
    setActivityActiveOnly(false);
  };

  const quickTiles = isStudent
    ? [
        {
          key: 'classes',
          label: 'Classes',
          count: enrolledClassrooms.length,
          icon: BookOpenIcon,
          tone: 'border-orange-400/25 bg-orange-500/10 text-orange-200',
          numTone: 'text-orange-100',
          onClick: () => { setNavModalConfig({ title: 'Enrolled Classrooms', items: enrolledClassrooms, type: 'CLASSROOM' }); setIsNavDetailModalOpen(true); },
        },
        {
          key: 'labs',
          label: 'Labs',
          count: enrolledLabs.length,
          icon: BeakerIcon,
          tone: 'border-blue-400/25 bg-blue-500/10 text-blue-200',
          numTone: 'text-blue-100',
          onClick: () => { setNavModalConfig({ title: 'Enrolled Labs', items: enrolledLabs, type: 'LAB' }); setIsNavDetailModalOpen(true); },
        },
        {
          key: 'ta',
          label: 'TA Courses',
          count: assignedTAsCourses.length,
          icon: ShieldCheckIcon,
          tone: 'border-purple-400/25 bg-purple-500/10 text-purple-200',
          numTone: 'text-purple-100',
          onClick: () => { setNavModalConfig({ title: 'Assigned TA Courses', items: assignedTAsCourses, type: 'CLASSROOM' }); setIsNavDetailModalOpen(true); },
        },
      ]
    : [
        {
          key: 'classes',
          label: 'Classes',
          count: createdClassrooms.length,
          icon: BookOpenIcon,
          tone: 'border-orange-400/25 bg-orange-500/10 text-orange-200',
          numTone: 'text-orange-100',
          onClick: () => { setNavModalConfig({ title: 'Created Classrooms', items: createdClassrooms, type: 'CLASSROOM' }); setIsNavDetailModalOpen(true); },
        },
        {
          key: 'labs',
          label: 'Labs',
          count: createdLabrooms.length,
          icon: BeakerIcon,
          tone: 'border-blue-400/25 bg-blue-500/10 text-blue-200',
          numTone: 'text-blue-100',
          onClick: () => { setNavModalConfig({ title: 'Created Labs', items: createdLabrooms, type: 'LAB' }); setIsNavDetailModalOpen(true); },
        },
        {
          key: 'assigned',
          label: 'Assigned Courses',
          count: assignedTeacherCourses.length,
          icon: UserGroupIcon,
          tone: 'border-emerald-400/25 bg-emerald-500/10 text-emerald-200',
          numTone: 'text-emerald-100',
          onClick: () => { setNavModalConfig({ title: 'Assigned/Instructed Courses', items: assignedTeacherCourses, type: 'CLASSROOM' }); setIsNavDetailModalOpen(true); },
        },
      ];

  return (
    <div className="lm-canvas relative min-h-dvh flex flex-col justify-between overflow-x-hidden px-4 sm:px-6 lg:px-8 py-4 sm:py-6 lg:py-8">
      <div className="lm-ambient" />
      <div className="lm-topline" />

      {notifPromptVisible && (
        <div className="relative z-20 max-w-6xl mx-auto w-full mb-4 rounded-2xl border border-orange-400/35 bg-[#161210]/90 p-3.5 sm:p-4 flex flex-col sm:flex-row items-center justify-between gap-3 shadow-chrome">
          <div className="flex items-start sm:items-center gap-3 text-center sm:text-left min-w-0">
            <span className="inline-grid h-9 w-9 shrink-0 place-items-center rounded-xl border border-orange-400/30 bg-orange-500/15 text-orange-300">
              <BellAlertIcon className="w-5 h-5" />
            </span>
            <div className="min-w-0">
              <p className="text-xs font-bold text-orange-200 uppercase tracking-wide">Never miss a notification</p>
              <p className="text-[11px] text-slate-300">
                Turn on notifications to get push alerts for notices, marks, enrollments, assignments and more on this device. You can change this anytime in Profile settings.
              </p>
              {notifPromptHint && (
                <p className="mt-1 text-[11px] font-semibold text-amber-300">{notifPromptHint}</p>
              )}
            </div>
          </div>
          <div className="flex w-full sm:w-auto items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={handleEnableNotificationsFromPrompt}
              disabled={notifPromptBusy}
              className="lm-btn flex-1 sm:flex-none !py-2.5 disabled:opacity-50"
            >
              <BellAlertIcon className="w-4 h-4" />
              {notifPromptBusy ? 'Turning on...' : 'Turn On'}
            </button>
            <button
              type="button"
              onClick={dismissNotificationPrompt}
              disabled={notifPromptBusy}
              className="lm-btn-ghost flex-1 sm:flex-none !py-2.5 disabled:opacity-50"
            >
              Not now
            </button>
          </div>
        </div>
      )}

      {needsRollNo && (
        <div className="relative z-20 max-w-6xl mx-auto w-full mb-4 rounded-2xl border border-rose-400/35 bg-[#1b0e14]/90 p-3.5 sm:p-4 flex flex-col sm:flex-row items-center justify-between gap-3 shadow-chrome">
          <div className="flex items-start sm:items-center gap-3 text-center sm:text-left min-w-0">
            <span className="inline-grid h-9 w-9 shrink-0 place-items-center rounded-xl border border-rose-400/30 bg-rose-500/15 text-rose-300">
              <AcademicCapIcon className="w-5 h-5" />
            </span>
            <div className="min-w-0">
              <p className="text-xs font-bold text-rose-200 uppercase tracking-wide">Official Roll Number Required</p>
              <p className="text-[11px] text-slate-300">You currently have a temporary prefix assigned. Claim your official roll number (e.g. <span className="font-mono text-rose-300">BITF26A001</span>) to complete your profile.</p>
            </div>
          </div>
          <button
            onClick={() => setIsRollNoModalOpen(true)}
            className="lm-btn w-full sm:w-auto shrink-0"
          >
            Claim Official Roll No
            <ArrowRightIcon className="w-4 h-4" />
          </button>
        </div>
      )}

      {!needsRollNo && needsEmailLink && (
        <div className="relative z-20 max-w-6xl mx-auto w-full mb-4 rounded-2xl border border-amber-400/35 bg-[#1a150c]/90 p-3.5 sm:p-4 flex flex-col sm:flex-row items-center justify-between gap-3 shadow-chrome">
          <div className="flex items-start sm:items-center gap-3 text-center sm:text-left min-w-0">
            <span className="inline-grid h-9 w-9 shrink-0 place-items-center rounded-xl border border-amber-400/30 bg-amber-500/15 text-amber-300">
              <ExclamationTriangleIcon className="w-5 h-5" />
            </span>
            <div className="min-w-0">
              <p className="text-xs font-bold text-amber-200 uppercase tracking-wide">Official PUCIT Email Not Verified</p>
              <p className="text-[11px] text-slate-300">Link and verify your official <span className="font-mono text-orange-300">@pucit.edu.pk</span> email address to unlock complete portal features.</p>
            </div>
          </div>
          <button
            onClick={openProfileModal}
            className="lm-btn w-full sm:w-auto shrink-0"
          >
            Verify Email Now
            <ArrowRightIcon className="w-4 h-4" />
          </button>
        </div>
      )}

      <div className="relative z-20 max-w-6xl mx-auto w-full">
        <AssignmentNoticeBar assignments={myAssignments} className="mb-4" />
      </div>

      {/* HERO COMMAND DECK */}
      <header className="lm-card lm-hero relative z-10 w-full max-w-6xl mx-auto px-4 sm:px-6 lg:px-8 py-5 sm:py-6">
        <div className="relative z-10 flex flex-col gap-5">
          <div className="flex flex-col lg:flex-row lg:items-start justify-between gap-5">
            <div className="flex flex-col sm:flex-row items-center sm:items-start gap-3.5 sm:gap-4 text-center sm:text-left min-w-0">
              <div className="lm-hero-logo-ring shadow-chrome">
                <img
                  src="/icons/icon-192x192.png"
                  alt="The Classroom logo"
                  className="h-14 w-14 sm:h-16 sm:w-16"
                />
              </div>
              <div className="space-y-1.5 min-w-0">
                <p className="lm-eyebrow inline-flex items-center gap-2 text-sky-200/90">
                  <span className="relative flex h-1.5 w-1.5">
                    <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-sky-300 opacity-70" />
                    <span className="relative inline-flex rounded-full h-1.5 w-1.5 bg-sky-300" />
                  </span>
                  Portal Console
                </p>
                <h1 className="lm-title text-2xl sm:text-3xl xl:text-[2.6rem] font-black tracking-tight leading-[1.08] break-words">
                  PUCIT Classroom &amp; Lab Portal
                </h1>
                <div className="flex flex-wrap items-center justify-center sm:justify-start gap-1.5 pt-1">
                  <span className="lm-badge border-white/10 bg-white/[0.055] text-slate-100 font-semibold">
                    <UserIcon className="lm-ico text-orange-300" />
                    {user?.name || 'User'}
                  </span>
                  <span className={`lm-badge uppercase font-mono ${isAdmin ? 'border-purple-400/30 bg-purple-500/10 text-purple-200' : isTeacherOrAdmin ? 'border-orange-400/30 bg-orange-500/10 text-orange-200' : 'border-sky-400/30 bg-sky-500/10 text-sky-200'}`}>
                    {user?.role}
                  </span>
                  <span className="lm-badge border-white/10 bg-white/[0.035] text-slate-400 font-mono break-all max-w-full">
                    {user?.rollNo || user?.email}
                  </span>
                </div>
              </div>
            </div>

            {!isAdmin && (
              <div className="grid w-full shrink-0 grid-cols-2 gap-2 sm:flex sm:flex-wrap sm:items-center lg:w-auto lg:justify-end">
                {isTeacherOrAdmin && (
                  <button
                    onClick={() => setIsModalOpen(true)}
                    className="lm-btn col-span-2 w-full !py-2.5 sm:w-auto"
                  >
                    <PlusIcon className="w-4 h-4" />
                    Create Course
                  </button>
                )}

                <button
                  onClick={openProfileModal}
                  className="lm-btn-ghost w-full sm:w-auto"
                >
                  <Cog6ToothIcon className="w-4 h-4" />
                  Profile
                </button>

                <button
                  onClick={logout}
                  className="lm-btn-ghost w-full border-red-500/35 bg-red-950/55 text-red-200 hover:text-red-50 sm:w-auto"
                >
                  <ArrowRightOnRectangleIcon className="w-4 h-4" />
                  Logout
                </button>
              </div>
            )}
          </div>

          {isAdmin && (
            <div className="lm-admin-rail border-t border-white/[0.08] pt-4">
              <button
                onClick={() => setIsModalOpen(true)}
                className="lm-btn col-span-2 w-full !py-2.5 sm:col-span-3 lg:w-auto"
              >
                <PlusIcon className="w-4 h-4" />
                Create Course
              </button>

              <button
                onClick={openProfileModal}
                className="lm-btn-ghost w-full lg:w-auto"
              >
                <Cog6ToothIcon className="w-4 h-4" />
                Profile
              </button>

              <button
                onClick={() => { setIsApproveModalOpen(true); fetchAdminData({ force: true }); }}
                className="lm-btn-ghost w-full text-purple-200 hover:text-purple-100 lg:w-auto"
              >
                <ShieldCheckIcon className="w-4 h-4" />
                Teachers {pendingTeachers.length > 0 && `(${pendingTeachers.length})`}
              </button>

              <button
                onClick={() => setIsMaintenanceModalOpen(true)}
                className={`lm-btn-ghost w-full lg:w-auto ${
                  maintenance?.isUnderMaintenance
                    ? 'border-red-500/40 bg-red-950/60 text-red-300 animate-pulse'
                    : 'border-emerald-500/30 bg-emerald-950/60 text-emerald-300'
                }`}
              >
                <WrenchScrewdriverIcon className="w-4 h-4" />
                Maint: {maintenance?.isUnderMaintenance ? 'ON' : 'OFF'}
              </button>

              <button
                onClick={handleToggleFresherMode}
                disabled={togglingFresherMode || fresherMode === null}
                className={`lm-btn-ghost w-full disabled:cursor-not-allowed disabled:opacity-50 lg:w-auto ${
                  fresherMode
                    ? 'border-sky-500/30 bg-sky-950/60 text-sky-300'
                    : 'text-slate-400'
                }`}
              >
                <UserPlusIcon className="w-4 h-4" />
                Fresher Reg: {fresherMode === null ? '…' : fresherMode ? 'ON' : 'OFF'}
              </button>

              <button
                onClick={handleOpenActivityLog}
                title="View which users are active and when they were last active"
                className="lm-btn-ghost w-full text-emerald-200 hover:text-emerald-100 lg:w-auto"
              >
                <ClockIcon className="w-4 h-4" />
                Active Log
              </button>

              <button
                onClick={() => { setIsOtpLookupOpen(true); setOtpLookupResult(null); setOtpLookupError(''); setOtpLookupQuery(''); }}
                title="Trace where a registration OTP was delivered"
                className="lm-btn-ghost w-full text-teal-200 hover:text-teal-100 lg:w-auto"
              >
                <MagnifyingGlassIcon className="w-4 h-4" />
                OTP Lookup
              </button>

              <button
                onClick={handleRepairStudents}
                disabled={repairingStudents}
                title={repairMessage || 'Dry-run preview, then confirm to fix student emails/roll numbers'}
                className="lm-btn-ghost w-full border-amber-500/30 bg-amber-950/50 text-amber-300 disabled:opacity-50 lg:w-auto"
              >
                <SparklesIcon className="w-4 h-4" />
                {repairingStudents ? 'Repairing…' : 'Fix Student Emails'}
              </button>

              <button
                onClick={logout}
                className="lm-btn-ghost col-span-2 w-full border-red-500/35 bg-red-950/55 text-red-200 hover:text-red-50 sm:col-span-1 lg:w-auto"
              >
                <ArrowRightOnRectangleIcon className="w-4 h-4" />
                Logout
              </button>
            </div>
          )}

          {!isAdmin && (
            <div className="flex flex-col sm:flex-row sm:items-center gap-2.5 sm:gap-4 border-t border-white/[0.08] pt-4">
              <span className="lm-eyebrow px-1 shrink-0 text-center sm:text-left">Quick Overview</span>
              <div className="grid w-full grid-cols-1 min-[380px]:grid-cols-2 sm:grid-cols-3 gap-2">
                {quickTiles.map((tile, index) => {
                  const TileIcon = tile.icon;
                  const isOddLast = index === quickTiles.length - 1 && quickTiles.length % 2 === 1;
                  return (
                    <button key={tile.key} type="button" onClick={tile.onClick} className={`lm-stat-tile group ${isOddLast ? 'min-[380px]:col-span-2 sm:col-span-1' : ''}`}>
                      <span className={`lm-stat-icon ${tile.tone}`}>
                        <TileIcon className="w-4 h-4" />
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-[10px] font-bold uppercase tracking-wider text-slate-400">{tile.label}</span>
                        <span className={`block text-lg font-black lm-num leading-tight ${tile.numTone}`}>{tile.count}</span>
                      </span>
                      <ArrowRightIcon className="w-3.5 h-3.5 shrink-0 text-slate-500 transition-transform duration-200 group-hover:translate-x-0.5 group-hover:text-slate-200" />
                    </button>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      </header>

      <main className="relative z-10 w-full max-w-6xl mx-auto my-5 sm:my-6 space-y-6 flex-grow flex flex-col justify-center">
        
        {user?.role === 'ADMIN' && (!analytics && (loading || loadingPending) ? (
          <AdminAnalyticsSkeleton status="Loading system analytics…" />
        ) : (
          <div className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="lm-eyebrow flex items-center gap-2">
                <ChartBarIcon className="lm-ico" />
                System Analytics Overview
              </h2>
              <button 
                onClick={() => { fetchAdminData({ force: true }); setIsAnalyticsModalOpen(true); }}
                className="lm-chip"
              >
                Open Full Analytics Vault
                <ArrowRightIcon className="lm-ico" />
              </button>
            </div>
            <div className="grid grid-cols-1 min-[400px]:grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
              <button
                type="button"
                onClick={() => { setSelectedAnalyticsTab('users'); setUserRoleFilter('ALL'); fetchAdminData({ force: true }); setIsAnalyticsModalOpen(true); }}
                className="lm-metric lm-metric--violet cursor-pointer group"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="lm-metric-label">Total Users</span>
                  <UsersIcon className="w-4 h-4 text-purple-300/80 group-hover:text-purple-200" />
                </div>
                <span className="lm-metric-value">{analytics?.totalUsers || detailedAnalyticsData.users.length || 0}</span>
                <span className="lm-metric-sub text-purple-300/90 inline-flex items-center gap-1 font-semibold">View Records <ArrowRightIcon className="w-3 h-3 transition-transform group-hover:translate-x-0.5" /></span>
              </button>

              <button
                type="button"
                onClick={() => { setSelectedAnalyticsTab('classrooms'); setIsAnalyticsModalOpen(true); }}
                className="lm-metric lm-metric--amber cursor-pointer group"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="lm-metric-label">Classrooms</span>
                  <BookOpenIcon className="w-4 h-4 text-amber-300/80 group-hover:text-amber-200" />
                </div>
                <span className="lm-metric-value">{classroomsOnly.length}</span>
                <span className="lm-metric-sub text-amber-300/90 inline-flex items-center gap-1 font-semibold">View Classes <ArrowRightIcon className="w-3 h-3 transition-transform group-hover:translate-x-0.5" /></span>
              </button>

              <button
                type="button"
                onClick={() => { setSelectedAnalyticsTab('labrooms'); setIsAnalyticsModalOpen(true); }}
                className="lm-metric lm-metric--blue cursor-pointer group"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="lm-metric-label">Lab Rooms</span>
                  <BeakerIcon className="w-4 h-4 text-sky-300/80 group-hover:text-sky-200" />
                </div>
                <span className="lm-metric-value">{labroomsOnly.length}</span>
                <span className="lm-metric-sub text-sky-300/90 inline-flex items-center gap-1 font-semibold">View Labs <ArrowRightIcon className="w-3 h-3 transition-transform group-hover:translate-x-0.5" /></span>
              </button>

              <button
                type="button"
                onClick={() => { setSelectedAnalyticsTab('pending'); fetchAdminData({ force: true }); setIsAnalyticsModalOpen(true); }}
                className="lm-metric lm-metric--emerald cursor-pointer group"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="lm-metric-label">Pending Teachers</span>
                  <ShieldCheckIcon className="w-4 h-4 text-emerald-300/80 group-hover:text-emerald-200" />
                </div>
                <span className="lm-metric-value">{pendingTeachers.length}</span>
                <span className="lm-metric-sub text-emerald-300/90 inline-flex items-center gap-1 font-semibold">Review List <ArrowRightIcon className="w-3 h-3 transition-transform group-hover:translate-x-0.5" /></span>
              </button>
            </div>

            {emailQuota && (
              <div className="lm-card p-3.5 sm:p-4 flex flex-col gap-3 border-teal-500/30">
                <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3 w-full min-w-0">
                  <div className="flex items-start lg:items-center gap-3 text-center sm:text-left min-w-0 flex-1">
                    <EnvelopeIcon className="w-6 h-6 text-teal-300 shrink-0 mt-0.5 lg:mt-0" />
                    <div className="min-w-0">
                      <p className="text-[10px] sm:text-xs font-mono uppercase text-slate-400">Daily Email Quota</p>
                      <p className="text-xs text-slate-300 leading-snug">
                        <span className={`font-black ${emailQuota.sent >= emailQuota.dailyQuota ? 'text-red-300' : emailQuota.sent >= emailQuota.otpReserveThreshold ? 'text-orange-300' : emailQuota.sent >= emailQuota.importantThreshold ? 'text-amber-300' : 'text-teal-300'}`}>{emailQuota.sent}</span>
                        <span className="text-slate-500"> / {emailQuota.dailyQuota}</span> sent in last 24h
                        {emailQuota.sent >= emailQuota.dailyQuota
                          ? <span className="text-red-300 font-bold"> • Quota reached — all mail paused until reset</span>
                          : emailQuota.otpOnly
                          ? <span className="text-orange-300 font-bold"> • OTPs only (registrations / password recovery)</span>
                          : emailQuota.importantOnly
                          ? <span className="text-amber-300 font-bold"> • Important emails only (OTP / critical)</span>
                          : <span className="text-teal-300 font-bold"> • All mail allowed</span>}
                      </p>
                      <p className="text-[9px] sm:text-[10px] text-slate-500 uppercase font-bold tracking-wider">
                        Resets {emailQuota.resetAt ? new Date(emailQuota.resetAt).toLocaleTimeString() : 'in 24h'} • {Math.max(emailQuota.remaining, 0)} remaining
                      </p>
                    </div>
                  </div>
                  <div className="w-full sm:w-48 h-2 rounded-full bg-[#0a0f16] border border-white/10 overflow-hidden shrink-0">
                    <div
                      className={`h-full transition-all duration-500 ${emailQuota.sent >= emailQuota.dailyQuota ? 'bg-red-500' : emailQuota.sent >= emailQuota.otpReserveThreshold ? 'bg-orange-400' : emailQuota.sent >= emailQuota.importantThreshold ? 'bg-amber-400' : 'bg-teal-400'}`}
                      style={{ width: `${Math.min(100, Math.round((emailQuota.sent / emailQuota.dailyQuota) * 100))}%` }}
                    />
                  </div>
                </div>

                {user?.role === 'ADMIN' && (
                  <div className="flex flex-col sm:flex-row sm:flex-wrap sm:items-end gap-2.5 pt-3 border-t border-white/10 w-full min-w-0">
                    <label className="flex flex-col gap-1 flex-1 min-w-0">
                      <span className="text-[9px] sm:text-[10px] font-mono uppercase text-slate-400">Daily Limit (hard stop)</span>
                      <input
                        type="number"
                        min="1"
                        value={quotaDraft.dailyQuota}
                        onChange={(e) => setQuotaDraft({ ...quotaDraft, dailyQuota: e.target.value })}
                        className="lm-field text-teal-200 font-bold px-3 py-1.5"
                      />
                    </label>
                    <label className="flex flex-col gap-1 flex-1 min-w-0">
                      <span className="text-[9px] sm:text-[10px] font-mono uppercase text-slate-400">OTP-only after</span>
                      <input
                        type="number"
                        min="1"
                        value={quotaDraft.otpReserveThreshold}
                        onChange={(e) => setQuotaDraft({ ...quotaDraft, otpReserveThreshold: e.target.value })}
                        className="lm-field text-orange-200 font-bold px-3 py-1.5"
                      />
                    </label>
                    <div className="flex gap-2 shrink-0">
                      <button
                        onClick={handleSaveQuota}
                        disabled={savingQuota}
                        className="lm-btn disabled:opacity-50"
                      >
                        Save
                      </button>
                      <button
                        onClick={handleResetQuota}
                        disabled={savingQuota}
                        className="lm-btn-ghost disabled:opacity-50"
                      >
                        Reset counter
                      </button>
                    </div>
                    {quotaSaveMsg && (
                      <p className={`w-full text-[10px] font-bold ${quotaSaveMsg.startsWith('Failed') ? 'text-red-300' : quotaSaveMsg.startsWith('Both') ? 'text-amber-300' : 'text-teal-300'}`}>{quotaSaveMsg}</p>
                    )}
                  </div>
                )}
              </div>
            )}
          </div>
        ))}

        <div className="space-y-4 sm:space-y-5">
          <div className="flex flex-wrap items-end justify-between gap-3">
            <div className="min-w-0">
              <p className="lm-eyebrow">{user?.role === 'ADMIN' ? 'Portal Directory' : 'Your Workspace'}</p>
              <h2 className="mt-1 text-lg sm:text-2xl font-extrabold text-slate-100 tracking-tight break-words">
                {user?.role === 'ADMIN' ? 'All Active Classrooms & Labs' : 'Your Classrooms & Labs'}
              </h2>
            </div>
            <div className="flex items-center gap-2">
              <span className="lm-badge font-mono text-orange-200 border-orange-300/25 bg-orange-500/10 px-3 py-1.5">
                {classroomsList.length} {classroomsList.length === 1 ? 'Course' : 'Courses'}
              </span>
              <button
                type="button"
                onClick={() => fetchDashboardData({ force: true })}
                disabled={isRefreshing}
                className="lm-btn-ghost !px-3 !py-1.5 text-[10px] uppercase tracking-wider gap-1.5"
                aria-label="Refresh dashboard"
                title="Refresh dashboard"
              >
                <ArrowPathIcon className={`w-3.5 h-3.5 ${isRefreshing ? 'animate-spin' : ''}`} />
                <span className="hidden sm:inline">Refresh</span>
              </button>
            </div>
          </div>

          {partialError && !loading && !fetchError && (
            <div className="rounded-2xl border border-amber-400/35 bg-amber-950/35 px-4 py-3 flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2.5 min-w-0">
                <ExclamationTriangleIcon className="w-4 h-4 text-amber-300 shrink-0" />
                <p className="text-xs text-amber-100 break-words">{partialError}</p>
              </div>
              <button
                type="button"
                onClick={() => fetchDashboardData({ force: true })}
                disabled={isRefreshing}
                className="lm-btn-ghost !py-1.5 !px-3 text-[11px] border-amber-300/30 text-amber-100 shrink-0"
              >
                <ArrowPathIcon className={`w-3.5 h-3.5 ${isRefreshing ? 'animate-spin' : ''}`} />
                Retry
              </button>
            </div>
          )}

          {loading ? (
            <CourseCardsSkeleton status="Syncing academic portal…" />
          ) : fetchError ? (
            <div className="rounded-3xl border border-red-500/40 bg-red-950/55 backdrop-blur-xl p-6 sm:p-8 text-center space-y-3 max-w-md mx-auto shadow-chrome">
              <ExclamationTriangleIcon className="w-10 h-10 text-red-300 mx-auto" />
              <p className="text-red-300 font-bold text-sm">Connection Error</p>
              <p className="text-xs text-slate-300 break-words">{fetchError}</p>
              <button 
                onClick={() => fetchDashboardData({ force: true })}
                className="lm-btn"
              >
                <ArrowPathIcon className={`w-4 h-4 ${isRefreshing ? 'animate-spin' : ''}`} />
                Retry Connection
              </button>
            </div>
          ) : classroomsList.length === 0 ? (
            <div className="lm-card p-6 sm:p-12 text-center space-y-4 max-w-md mx-auto">
              <div className="w-14 h-14 lm-inset flex items-center justify-center mx-auto text-orange-300">
                <BookOpenIcon className="w-7 h-7" />
              </div>
              <h3 className="text-slate-100 font-bold text-base">No Courses Available</h3>
              
              <p className="text-slate-400 text-xs sm:text-sm leading-relaxed">
                {user?.role === 'STUDENT' 
                  ? 'You are not currently enrolled in any active classes or labs. Contact your TA or teacher to add you.' 
                  : 'You have not created or been assigned to any classrooms or labs yet. Click below to launch your first course!'}
              </p>

              {isTeacherOrAdmin && (
                <button
                  onClick={() => setIsModalOpen(true)}
                  className="lm-btn mt-3 w-full sm:w-auto"
                >
                  <PlusIcon className="w-4 h-4" />
                  Create Course / Lab Now
                </button>
              )}
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4 sm:gap-5">
              {classroomsList.map((cls, idx) => {
                const roleBadge = getParticipantRole(cls);
                const isLab = cls.courseType === 'LAB';
                const courseId = cls._id || cls.id || cls.labId;
                const detailRoute = isLab ? `/labrooms/${courseId}` : `/classroom/${courseId}`;
                const creatorName = cls.teacher?.name || cls.placeholderTeacherName || 'System Admin / TBA';
                const creatorEmail = cls.teacher?.email || '';
                const RoomTypeIcon = isLab ? BeakerIcon : BookOpenIcon;
                const enrolledCount = cls.students?.length || 0;
                const maxCapacity = Number(cls.maxCapacity) || 50;
                const capacityPct = Math.max(0, Math.min(100, Math.round((enrolledCount / maxCapacity) * 100)));
                const creatorInitial = String(creatorName || '?').trim().charAt(0).toUpperCase() || '?';

                return (
                  <article
                    key={courseId}
                    className={`lm-course-card ${isLab ? 'lm-course-card--lab' : 'lm-course-card--class'} p-4 sm:p-5 flex flex-col gap-3.5 min-w-0 ${idx >= 6 ? 'lm-deferred-card' : ''}`}
                    style={roomAccentStyle(cls.colorKey)}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-1.5 min-w-0">
                        <span
                          className={`lm-badge font-mono uppercase tracking-wider font-bold ${
                            isLab
                              ? 'border-sky-400/35 bg-sky-500/15 text-sky-200'
                              : 'border-amber-400/35 bg-amber-500/15 text-amber-200'
                          }`}
                        >
                          {cls.sectionPrefix || 'Section'}
                        </span>
                        <span
                          className={`lm-badge uppercase tracking-wider font-mono text-[10px] font-bold ${
                            isLab
                              ? 'border-cyan-400/35 bg-cyan-500/15 text-cyan-200'
                              : 'border-orange-400/35 bg-orange-500/15 text-orange-200'
                          }`}
                        >
                          <RoomTypeIcon className="lm-ico" />
                          {isLab ? 'Lab' : 'Class'} · {cls.creditHours || (isLab ? 1 : 3)} Cr
                        </span>
                      </div>
                      <span className="lm-badge shrink-0 border-emerald-400/25 bg-emerald-500/10 text-emerald-300">
                        <span className="relative flex h-1.5 w-1.5">
                          <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-70" />
                          <span className="relative inline-flex rounded-full h-1.5 w-1.5 bg-emerald-400" />
                        </span>
                        <span className="text-[10px] font-bold uppercase tracking-wider">Active</span>
                      </span>
                    </div>

                    <div className="flex items-start justify-between gap-3 min-w-0">
                      <div className="space-y-2 min-w-0 flex-1">
                        <h3 className="text-[1.05rem] sm:text-xl font-extrabold text-slate-50 leading-snug tracking-tight break-words">
                          {cls.className || cls.labName || cls.name || 'Untitled Course'}
                        </h3>
                        <span className={`inline-flex text-[10px] font-bold px-2.5 py-1 rounded-full border uppercase tracking-wider ${roleBadge.color}`}>
                          {roleBadge.label}
                        </span>
                      </div>
                      <span
                        aria-hidden="true"
                        className={`shrink-0 h-10 w-10 rounded-xl border grid place-items-center ${
                          isLab
                            ? 'border-sky-400/30 bg-sky-500/12 text-sky-300'
                            : 'border-amber-400/30 bg-amber-500/12 text-amber-300'
                        }`}
                      >
                        <RoomTypeIcon className="w-5 h-5" />
                      </span>
                    </div>

                    <RoomPendingWork assignments={myAssignments} roomType={isLab ? 'LABROOM' : 'CLASSROOM'} courseId={courseId} />

                    {isStudent && cls.currentMarks && !cls.tas?.some(ta => String(ta?._id || ta || '') === String(user?._id || '')) && (() => {
                      const cm = cls.currentMarks;
                      const obtained = Number(cm.obtained ?? 0);
                      const total = Number(cm.total ?? 100);
                      const pct = Math.max(0, Math.min(100, Number(cm.percentage ?? (total > 0 ? (obtained / total) * 100 : 0))));
                      const gradedTotal = Number(cm.gradedTotal ?? 0);
                      const gradedObtained = Number(cm.gradedObtained ?? 0);
                      const pendingCount = Array.isArray(cm.components) ? cm.components.filter((c) => !c.graded).length : 0;
                      return (
                        <div className={`rounded-xl border p-3 space-y-2 ${
                          isLab
                            ? 'border-sky-400/20 bg-sky-950/25'
                            : 'border-amber-400/20 bg-amber-950/25'
                        }`}>
                          <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1.5">
                            <span className={`min-w-0 text-[10px] font-bold uppercase tracking-wider ${
                              isLab ? 'text-sky-200' : 'text-amber-200'
                            }`}>
                              {isLab ? 'Current Lab Solid Marks' : 'Current Solid Marks'}
                            </span>
                            {cm.letterGrade ? (
                              <GradeBadge grade={cm.letterGrade} gradePoint={cm.gradePoint} compact />
                            ) : pendingCount > 0 ? (
                              <span className="font-mono text-[10px] text-slate-400">{pendingCount} pending</span>
                            ) : null}
                          </div>

                          <div className="flex items-baseline justify-between gap-2">
                            <div className="flex items-baseline gap-1 font-mono min-w-0">
                              <span className={`text-xl font-black leading-none ${
                                isLab ? 'text-sky-100' : 'text-amber-100'
                              }`}>
                                {obtained.toFixed(2)}
                              </span>
                              <span className="text-[11px] font-semibold text-slate-400">
                                / {total.toFixed(2)}
                              </span>
                            </div>
                            <span className={`font-mono text-xs font-extrabold ${
                              isLab ? 'text-sky-300' : 'text-amber-300'
                            }`}>
                              {pct.toFixed(2)}%
                            </span>
                          </div>

                          <div className="h-1.5 w-full overflow-hidden rounded-full bg-black/40" aria-hidden="true">
                            <div
                              className={`h-full rounded-full bg-gradient-to-r transition-all duration-500 ${
                                isLab ? 'from-sky-400 to-cyan-200' : 'from-amber-400 to-orange-200'
                              }`}
                              style={{ width: `${pct}%` }}
                            />
                          </div>

                          <p className="font-mono text-[10px] text-slate-400 truncate">
                            {gradedTotal > 0
                              ? `${gradedObtained.toFixed(2)} / ${gradedTotal.toFixed(2)} from graded work${pendingCount > 0 ? ` · ${pendingCount} pending` : ''}`
                              : 'No graded components yet'}
                          </p>
                        </div>
                      );
                    })()}

                    <div className="lm-inset p-3 space-y-2.5">
                      <div className="flex items-center gap-2.5 min-w-0">
                        <span className="inline-grid h-8 w-8 shrink-0 place-items-center rounded-full border border-white/10 bg-white/[0.06] text-xs font-black text-slate-200">
                          {creatorInitial}
                        </span>
                        <div className="min-w-0 flex-1">
                          <p className="text-[10px] uppercase tracking-wider text-slate-500 font-bold">Created / Instructed By</p>
                          <p className="text-xs font-semibold text-slate-100 truncate">{creatorName}</p>
                          {creatorEmail && (
                            <p className="text-[10px] font-mono text-slate-500 truncate">{creatorEmail}</p>
                          )}
                        </div>
                      </div>

                      <div className="space-y-1.5 pt-2 border-t border-white/[0.06]">
                        <div className="flex items-center justify-between gap-2 text-[11px]">
                          <span className="text-slate-400">Students Enrolled</span>
                          <span className="font-mono font-bold text-slate-100">{enrolledCount} / {maxCapacity}</span>
                        </div>
                        <div className="lm-progress" aria-hidden="true">
                          <span style={{ width: `${capacityPct}%` }} />
                        </div>
                      </div>
                    </div>

                    <div className="mt-auto pt-3 border-t border-white/[0.08] flex items-center justify-between gap-3">
                      <span className="text-[11px] text-slate-400 font-mono">
                        TAs: {cls.tas?.length || 0}
                      </span>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.preventDefault();
                          navigate(detailRoute);
                        }}
                        className={`lm-btn flex-1 sm:flex-none !py-2 !px-4 text-[11px] ${
                          isLab ? '!border-sky-400/40 !text-sky-100 hover:!border-sky-300/60' : ''
                        }`}
                      >
                        {isLab ? 'Open Lab' : 'Open Class'}
                        <ArrowRightIcon className="w-4 h-4" />
                      </button>
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </div>

      </main>

      {/* NAVBAR QUICK-PILLS DETAIL MODAL */}
      {isNavDetailModalOpen && (
        <div className="lm-scrim">
          <div className="w-full max-w-lg flex justify-center">
          <div className="lm-modal p-4 sm:p-6 space-y-5">
            <div className="flex items-start justify-between gap-3 pb-3 border-b border-white/10">
              <h3 className="text-base font-extrabold text-slate-100 uppercase tracking-wide">
                {navModalConfig.title} ({navModalConfig.items.length})
              </h3>
              <button 
                onClick={() => setIsNavDetailModalOpen(false)}
                className="text-slate-400 hover:text-slate-100 transition-colors cursor-pointer p-1 -mt-1 shrink-0"
                aria-label="Close"
                title="Close"
              >
                <XMarkIcon className="w-5 h-5" />
              </button>
            </div>

            {navModalConfig.items.length === 0 ? (
              <div className="lm-inset text-center py-8 px-4">
                <p className="text-slate-400 text-xs italic">No courses found in this category.</p>
              </div>
            ) : (
              <div className="space-y-3">
                {navModalConfig.items.map((item, idx) => {
                  const isLab = item.courseType === 'LAB' || item.labName;
                  const courseId = item._id || item.id || item.labId;
                  const detailRoute = isLab ? `/labrooms/${courseId}` : `/classroom/${courseId}`;
                  const creatorName = item.teacher?.name || item.placeholderTeacherName || 'System Admin';

                  return (
                    <div
                      key={idx}
                      className="lm-inset p-4 space-y-2.5"
                      style={roomRowStyle(item.colorKey, isLab ? 'labroom' : 'classroom')}
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span
                          className={`text-[10px] sm:text-[11px] font-mono uppercase px-2 py-0.5 rounded-lg lm-badge ${
                            isLab
                              ? 'border-sky-400/35 bg-sky-500/15 text-sky-200'
                              : 'border-amber-400/35 bg-amber-500/15 text-amber-200'
                          }`}
                        >
                          {item.sectionPrefix || 'Section'}
                        </span>
                        <span
                          className={`text-[10px] sm:text-[11px] font-mono font-bold inline-flex items-center gap-1.5 px-2 py-0.5 rounded-lg border ${
                            isLab
                              ? 'border-cyan-400/35 bg-cyan-500/15 text-cyan-200'
                              : 'border-orange-400/35 bg-orange-500/15 text-orange-200'
                          }`}
                        >
                          {isLab ? <BeakerIcon className="lm-ico" /> : <BookOpenIcon className="lm-ico" />}
                          {isLab ? 'Lab Room' : 'Classroom'}
                        </span>
                      </div>
                      <div className="min-w-0">
                        <h4 className="text-slate-100 font-bold text-sm sm:text-base break-words">{item.className || item.labName || item.name}</h4>
                        <p className="text-xs text-slate-400 mt-0.5 break-words">Instructor: <span className="text-slate-100 font-semibold">{creatorName}</span></p>
                        <p className="text-xs text-slate-400">Enrolled Students: <span className="font-mono text-emerald-300 font-bold">{item.students?.length || 0} / {item.maxCapacity || 50}</span></p>
                      </div>
                      <div className="pt-2 border-t border-white/10 flex justify-end">
                        <button
                          onClick={() => { setIsNavDetailModalOpen(false); navigate(detailRoute); }}
                          className="lm-btn"
                        >
                          View Course
                          <ArrowRightIcon className="w-4 h-4" />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
          </div>
        </div>
      )}

      {/* FULL ANALYTICS VAULT MODAL */}
      {isAnalyticsModalOpen && (
        <div className="lm-scrim">
          <div className="lm-modal lm-modal-wide p-4 sm:p-6 space-y-5">
            <div className="flex items-start justify-between gap-3 pb-4 border-b border-white/10">
              <h3 className="text-base sm:text-lg font-extrabold text-slate-100 uppercase tracking-wide flex items-center gap-2 min-w-0">
                <ChartBarIcon className="w-5 h-5 text-orange-300 shrink-0" />
                System Analytics Vault
              </h3>
              <button 
                onClick={() => setIsAnalyticsModalOpen(false)}
                className="inline-flex items-center justify-center w-10 h-10 shrink-0 -mr-2 rounded-lg text-slate-400 hover:text-slate-100 hover:bg-white/[0.07] transition-colors text-sm cursor-pointer"
                aria-label="Close"
                title="Close"
              >
                <XMarkIcon className="w-5 h-5" />
              </button>
            </div>

            <div className="lm-scroll-x -mx-4 px-4 sm:mx-0 sm:px-0">
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 min-w-max">
                <button
                  onClick={() => setSelectedAnalyticsTab('users')}
                  className={`lm-chip ${selectedAnalyticsTab === 'users' ? 'lm-chip-active' : ''}`}
                >
                  Users ({detailedAnalyticsData.users.length})
                </button>
                <button
                  onClick={() => setSelectedAnalyticsTab('classrooms')}
                  className={`lm-chip ${selectedAnalyticsTab === 'classrooms' ? 'lm-chip-active' : ''}`}
                >
                  Classrooms ({classroomsOnly.length})
                </button>
                <button
                  onClick={() => setSelectedAnalyticsTab('labrooms')}
                  className={`lm-chip ${selectedAnalyticsTab === 'labrooms' ? 'lm-chip-active' : ''}`}
                >
                  Lab Rooms ({labroomsOnly.length})
                </button>
                <button
                  onClick={() => setSelectedAnalyticsTab('pending')}
                  className={`lm-chip ${selectedAnalyticsTab === 'pending' ? 'lm-chip-active' : ''}`}
                >
                  Pending ({pendingTeachers.length})
                </button>
              </div>
            </div>

{selectedAnalyticsTab === 'users' && (
              <div className="flex flex-wrap items-center gap-1.5 lm-inset p-2">
                <span className="text-[10px] sm:text-[11px] font-bold text-slate-400 uppercase tracking-wider px-2">Filter Role:</span>
                {['ALL', 'STUDENT', 'TEACHER', 'TA', 'ADMIN'].map(role => (
                  <button
                    key={role}
                    onClick={() => setUserRoleFilter(role)}
                    className={`lm-chip ${userRoleFilter === role ? 'lm-chip-active' : ''}`}
                  >
                    {role}
                  </button>
                ))}
              </div>
            )}

            {selectedAnalyticsTab === 'users' && (
              <div className="flex flex-wrap items-center gap-1.5 lm-inset p-2">
                <span className="text-[10px] sm:text-[11px] font-bold text-slate-400 uppercase tracking-wider px-2">Assignment:</span>
                {[
                  { key: 'ALL', label: 'ALL', count: detailedAnalyticsData.users.length },
                  { key: 'UNASSIGNED_USERS', label: 'Unassigned Users', count: unassignedUsersCount },
                  { key: 'UNASSIGNED_STUDENTS', label: 'Unassigned Students', count: unassignedStudentsCount }
                ].map(opt => (
                  <button
                    key={opt.key}
                    onClick={() => setUserAssignmentFilter(opt.key)}
                    className={`lm-chip ${userAssignmentFilter === opt.key ? 'lm-chip-active' : ''}`}
                  >
                    {opt.label} ({opt.count})
                  </button>
                ))}
              </div>
            )}

            {selectedAnalyticsTab === 'users' && (
              <div className="relative">
                <MagnifyingGlassIcon className="w-4 h-4 text-slate-500 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input 
                  type="text"
                  value={userSearchQuery}
                  onChange={(e) => setUserSearchQuery(e.target.value)}
                  placeholder="Search students by name, email, roll no or registration no..."
                  className="lm-field pl-10 pr-10"
                />
                {userSearchQuery && (
                  <button 
                    onClick={() => setUserSearchQuery('')}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-100 transition-colors p-1 cursor-pointer"
                    aria-label="Clear search"
                    title="Clear search"
                  >
                    <XMarkIcon className="w-4 h-4" />
                  </button>
                )}
              </div>
            )}

            <div className="space-y-3 max-h-[50vh] overflow-y-auto pr-1">
              {selectedAnalyticsTab === 'users' && (
                filteredAnalyticsUsers.length === 0 ? (
                  <div className="lm-inset text-center py-6 px-3">
                    <p className="text-slate-400 text-xs italic">No user records found for filter: {userRoleFilter}{userAssignmentFilter !== 'ALL' ? ` + ${assignmentFilterLabel}` : ''}</p>
                  </div>
                ) : (
                  filteredAnalyticsUsers.map((u, idx) => (
                    <div key={idx} className="lm-inset p-3.5 sm:p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                      <div className="min-w-0">
                        <h4 className="text-slate-100 font-bold text-sm break-words">{u.name}</h4>
                        <p className="text-xs text-slate-400 break-words">{u.email} • <span className="font-mono text-orange-300">{u.rollNo || 'No RollNo'}</span></p>
                      </div>
                      <div className="flex flex-wrap items-center gap-2 self-start sm:self-auto shrink-0">
                        <span className="text-[10px] font-mono font-bold uppercase px-2.5 py-1 rounded-lg lm-badge text-purple-300">
                          {u.role}
                        </span>
                        {isEffectiveTA(u) && u.role !== 'TA' && (
                          <span
                            className="text-[10px] font-mono font-bold uppercase px-2.5 py-1 rounded-lg lm-badge text-sky-300 border-sky-400/30"
                            title="Assigned as TA in a classroom or lab"
                          >
                            TA
                          </span>
                        )}
                        <button 
                          onClick={() => { setViewingUser(u); setIsViewUserModalOpen(true); }}
                          className="lm-btn-ghost"
                          title="View User Profile"
                        >
                          <EyeIcon className="w-4 h-4" />
                          Profile
                        </button>
                        {u._id && u._id !== user?._id && (
                          <button 
                            onClick={() => { setUserToDelete(u); setIsDeleteUserModalOpen(true); }}
                            className="lm-btn-ghost border-red-500/40 bg-red-950/60 text-red-300 hover:text-red-200"
                            title="Delete User Account"
                            aria-label="Delete User Account"
                          >
                            <TrashIcon className="w-4 h-4" />
                          </button>
                        )}
                      </div>
                    </div>
                  ))
                )
              )}

              {selectedAnalyticsTab === 'classrooms' && (
                classroomsOnly.length === 0 ? (
                  <div className="lm-inset text-center py-6 px-3">
                    <p className="text-slate-400 text-xs italic">No active classrooms created.</p>
                  </div>
                ) : (
                  classroomsOnly.map((cls, idx) => {
                    const creatorName = cls.teacher?.name || cls.placeholderTeacherName || 'System Admin / TBA';
                    const creatorEmail = cls.teacher?.email || '';
                    return (
                      <div
                        key={idx}
                        className="lm-inset lm-room-row p-3.5 sm:p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                        style={roomRowStyle(cls.colorKey, 'classroom')}
                      >
                        <div className="space-y-1 min-w-0">
                          <h4 className="text-slate-100 font-bold text-sm break-words">{cls.className}</h4>
                          <p className="text-xs text-slate-400">
                            Section: <span className="font-mono text-orange-300">{cls.sectionPrefix}</span> • Enrolled: <span className="font-mono">{cls.students?.length || 0}</span>
                          </p>
                          <p className="text-[11px] text-slate-300 flex items-start gap-1.5 break-words">
                            <UserIcon className="lm-ico text-slate-500 mt-0.5 shrink-0" />
                            <span>Created By: <span className="text-slate-100 font-semibold">{creatorName}</span> {creatorEmail && <span className="font-mono text-slate-400 break-all">({creatorEmail})</span>}</span>
                          </p>
                        </div>
                        <button 
                          onClick={() => navigate(`/classroom/${cls._id || cls.id}`)}
                          className="lm-btn self-start sm:self-auto shrink-0"
                        >
                          Open Class
                        </button>
                      </div>
                    );
                  })
                )
              )}

              {selectedAnalyticsTab === 'labrooms' && (
                labroomsOnly.length === 0 ? (
                  <div className="lm-inset text-center py-6 px-3">
                    <p className="text-slate-400 text-xs italic">No active lab rooms created.</p>
                  </div>
                ) : (
                  labroomsOnly.map((lab, idx) => {
                    const creatorName = lab.teacher?.name || lab.placeholderTeacherName || 'System Admin / TBA';
                    const creatorEmail = lab.teacher?.email || '';
                    return (
                      <div
                        key={idx}
                        className="lm-inset lm-room-row p-3.5 sm:p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                        style={roomRowStyle(lab.colorKey, 'labroom')}
                      >
                        <div className="space-y-1 min-w-0">
                          <h4 className="text-slate-100 font-bold text-sm break-words">{lab.className}</h4>
                          <p className="text-xs text-slate-400">
                            Section: <span className="font-mono text-blue-300">{lab.sectionPrefix}</span> • Enrolled: <span className="font-mono">{lab.students?.length || 0}</span>
                          </p>
                          <p className="text-[11px] text-slate-300 flex items-start gap-1.5 break-words">
                            <UserIcon className="lm-ico text-slate-500 mt-0.5 shrink-0" />
                            <span>Created By: <span className="text-slate-100 font-semibold">{creatorName}</span> {creatorEmail && <span className="font-mono text-slate-400 break-all">({creatorEmail})</span>}</span>
                          </p>
                        </div>
                        <button 
                          onClick={() => navigate(`/labrooms/${lab._id || lab.id}`)}
                          className="lm-btn self-start sm:self-auto shrink-0"
                        >
                          Open Lab
                        </button>
                      </div>
                    );
                  })
                )
              )}

              {selectedAnalyticsTab === 'pending' && (
                pendingTeachers.length === 0 ? (
                  <div className="lm-inset text-center py-6 px-3">
                    <p className="text-slate-400 text-xs italic">No pending teacher approvals.</p>
                  </div>
                ) : (
                  pendingTeachers.map((t, idx) => (
                    <div key={idx} className="lm-inset p-3.5 sm:p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                      <div className="min-w-0">
                        <h4 className="text-slate-100 font-bold text-sm break-words">{t.name}</h4>
                        <p className="text-xs text-slate-400 break-words">{t.email}</p>
                      </div>
                      <div className="flex gap-2 shrink-0">
                        <button onClick={() => handleApproveTeacher(t._id)} className="lm-btn"><CheckIcon className="w-4 h-4" />Approve</button>
                        <button onClick={() => handleRejectTeacher(t._id)} className="lm-btn-ghost border-red-500/40 bg-red-950/60 text-red-300 hover:text-red-200"><XMarkIcon className="w-4 h-4" />Reject</button>
                      </div>
                    </div>
                  ))
                )
              )}
            </div>
          </div>
        </div>
      )}


      {/* ADMIN ACTIVITY LOG MODAL */}
      {isAdmin && isActivityLogOpen && (
        <div className="lm-scrim">
          <div className="lm-modal lm-modal-wide p-4 sm:p-6 space-y-5">
            <div className="flex items-start justify-between gap-3 pb-4 border-b border-white/10">
              <div className="min-w-0">
                <h3 className="text-base sm:text-lg font-extrabold text-slate-100 uppercase tracking-wide flex items-center gap-2 min-w-0">
                  <ClockIcon className="w-5 h-5 text-emerald-300 shrink-0" />
                  Active Log
                </h3>
                <p className="text-[11px] text-slate-400 mt-1 leading-snug">
                  Last active updates whenever a user logs in or opens the portal. New accounts start at their account creation date.
                </p>
              </div>
              <button
                onClick={() => setIsActivityLogOpen(false)}
                className="inline-flex items-center justify-center w-10 h-10 shrink-0 -mr-2 rounded-lg text-slate-400 hover:text-slate-100 hover:bg-white/[0.07] transition-colors text-sm cursor-pointer"
                aria-label="Close"
                title="Close"
              >
                <XMarkIcon className="w-5 h-5" />
              </button>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5">
              <div className="lm-inset p-3">
                <p className="text-[10px] font-mono uppercase tracking-wider text-slate-400">Total Users</p>
                <p className="text-xl font-black text-slate-100 lm-num leading-tight">{activityServerMeta.totalUsers}</p>
              </div>
              <div className="lm-inset p-3 border-emerald-500/25">
                <p className="text-[10px] font-mono uppercase tracking-wider text-emerald-300/90">Currently Active</p>
                <p className="text-xl font-black text-emerald-300 lm-num leading-tight">{activityActiveCount}</p>
                <p className="text-[9px] text-slate-500 uppercase font-bold tracking-wider">
                  Last {activityServerMeta.activeWindowMinutes} min
                </p>
              </div>
              <div className="lm-inset p-3 col-span-2 sm:col-span-1 border-orange-500/20">
                <p className="text-[10px] font-mono uppercase tracking-wider text-slate-400">Showing</p>
                <p className="text-xl font-black text-orange-300 lm-num leading-tight">{filteredActivityLog.length}</p>
              </div>
            </div>

            {activityLogError && (
              <div className="rounded-xl border border-red-500/40 bg-red-950/50 px-3 py-2 text-xs text-red-200 flex items-center justify-between gap-2">
                <span className="break-words">{activityLogError}</span>
                <button type="button" onClick={fetchActivityLog} className="lm-btn-ghost !py-1 !px-2.5 shrink-0">
                  <ArrowPathIcon className={`w-3.5 h-3.5 ${activityLogLoading ? 'animate-spin' : ''}`} />
                  Retry
                </button>
              </div>
            )}

            <div className="lm-scroll-x -mx-4 px-4 sm:mx-0 sm:px-0">
              <div className="flex flex-wrap items-center gap-1.5 lm-inset p-2 min-w-max">
                <span className="text-[10px] sm:text-[11px] font-bold text-slate-400 uppercase tracking-wider px-2">Role:</span>
                {[
                  { key: 'ALL', label: 'All Users' },
                  { key: 'STUDENT', label: 'Students' },
                  { key: 'TEACHER', label: 'Teachers' },
                  { key: 'TA', label: 'TAs' },
                  { key: 'ADMIN', label: 'Admins' },
                  { key: 'PENDING_TEACHER', label: 'Pending' },
                ].map((opt) => (
                  <button
                    key={opt.key}
                    type="button"
                    onClick={() => setActivityRoleFilter(opt.key)}
                    className={`lm-chip ${activityRoleFilter === opt.key ? 'lm-chip-active' : ''}`}
                  >
                    {opt.label} ({activityRoleCounts[opt.key] ?? 0})
                  </button>
                ))}
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-1.5 lm-inset p-2">
              <span className="text-[10px] sm:text-[11px] font-bold text-slate-400 uppercase tracking-wider px-2">Filters:</span>
              <button
                type="button"
                onClick={() => setActivityActiveOnly((prev) => !prev)}
                className={`lm-chip ${activityActiveOnly ? 'lm-chip-active' : ''}`}
              >
                <span className={`inline-block h-1.5 w-1.5 rounded-full ${activityActiveOnly ? 'bg-emerald-300' : 'bg-slate-500'}`} />
                Currently Active Only
              </button>
              {activityFiltersDirty && (
                <button type="button" onClick={resetActivityFilters} className="lm-chip">
                  <XMarkIcon className="w-3.5 h-3.5" />
                  Reset Filters
                </button>
              )}
              <button
                type="button"
                onClick={fetchActivityLog}
                disabled={activityLogLoading}
                className="lm-chip disabled:opacity-50"
                title="Refresh activity log"
              >
                <ArrowPathIcon className={`w-3.5 h-3.5 ${activityLogLoading ? 'animate-spin' : ''}`} />
                Refresh
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              <label className="flex flex-col gap-1 min-w-0">
                <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400">Last Active After</span>
                <input
                  type="date"
                  value={activityDateAfter}
                  onChange={(e) => setActivityDateAfter(e.target.value)}
                  className="lm-field text-xs px-3 py-2"
                />
              </label>
              <label className="flex flex-col gap-1 min-w-0">
                <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400">Last Active Before</span>
                <input
                  type="date"
                  value={activityDateBefore}
                  onChange={(e) => setActivityDateBefore(e.target.value)}
                  className="lm-field text-xs px-3 py-2"
                />
              </label>
            </div>

            <div className="relative">
              <MagnifyingGlassIcon className="w-4 h-4 text-slate-500 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={activitySearchQuery}
                onChange={(e) => setActivitySearchQuery(e.target.value)}
                placeholder="Search students/users by name, email, roll no or registration no..."
                className="lm-field pl-10 pr-10"
              />
              {activitySearchQuery && (
                <button
                  type="button"
                  onClick={() => setActivitySearchQuery('')}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-100 transition-colors p-1 cursor-pointer"
                  aria-label="Clear search"
                  title="Clear search"
                >
                  <XMarkIcon className="w-4 h-4" />
                </button>
              )}
            </div>

            <div className="space-y-2 max-h-[42vh] overflow-y-auto pr-1">
              {activityLogLoading && activityLogUsers.length === 0 ? (
                <div className="lm-inset text-center py-6 px-3">
                  <p className="text-slate-400 text-xs">Loading activity log…</p>
                </div>
              ) : filteredActivityLog.length === 0 ? (
                <div className="lm-inset text-center py-6 px-3">
                  <p className="text-slate-400 text-xs italic">No users match the current activity filters.</p>
                </div>
              ) : (
                filteredActivityLog.map((u) => {
                  const activeNow = isUserCurrentlyActive(u, activityNow, activityServerMeta.activeWindowMinutes);
                  return (
                    <div
                      key={u._id}
                      className={`lm-inset p-3 sm:p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 ${activeNow ? 'border-emerald-500/25' : ''}`}
                    >
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <h4 className="text-slate-100 font-bold text-sm break-words">{u.name}</h4>
                          <span className="text-[9px] font-mono font-bold uppercase px-2 py-0.5 rounded-lg lm-badge text-purple-300 border-purple-400/25">
                            {u.role}
                          </span>
                          {isEffectiveTA(u) && u.role !== 'TA' && (
                            <span
                              className="text-[9px] font-mono font-bold uppercase px-2 py-0.5 rounded-lg lm-badge text-sky-300 border-sky-400/30"
                              title="Assigned as TA in a classroom or lab"
                            >
                              TA
                            </span>
                          )}
                          {activeNow && (
                            <span className="inline-flex items-center gap-1 text-[9px] font-mono font-bold uppercase px-2 py-0.5 rounded-lg lm-badge text-emerald-300 border-emerald-400/30">
                              <span className="inline-block h-1.5 w-1.5 rounded-full bg-emerald-300" />
                              Active Now
                            </span>
                          )}
                        </div>
                        <p className="text-xs text-slate-400 break-words mt-0.5">
                          {u.email} • <span className="font-mono text-orange-300">{u.rollNo || u.registrationNo || 'No RollNo'}</span>
                        </p>
                      </div>
                      <div className="text-left sm:text-right shrink-0">
                        <p className={`text-xs font-bold ${activeNow ? 'text-emerald-300' : 'text-slate-200'}`}>
                          {formatRelativeLastActive(u.lastActive, activityNow)}
                        </p>
                        <p className="text-[10px] font-mono text-slate-500">
                          Last active: {formatLastActive(u.lastActive)}
                        </p>
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </div>
        </div>
      )}

      {/* VIEW USER PROFILE POPUP (ADMIN) */}
      {isViewUserModalOpen && viewingUser && (
        <div className="lm-scrim">
          <div className="w-full max-w-lg flex justify-center">
          <div className="lm-modal p-4 sm:p-6 space-y-5">
            <div className="flex items-start justify-between gap-3 pb-4 border-b border-white/10">
              <h3 className="text-base font-extrabold text-slate-100 uppercase tracking-wide flex items-center gap-2 min-w-0">
                <EyeIcon className="w-5 h-5 text-purple-300 shrink-0" />
                User Profile
              </h3>
              <button onClick={() => setIsViewUserModalOpen(false)} className="inline-flex items-center justify-center w-10 h-10 shrink-0 -mr-2 rounded-lg text-slate-400 hover:text-slate-100 hover:bg-white/[0.07] transition-colors text-sm cursor-pointer" aria-label="Close" title="Close"><XMarkIcon className="w-5 h-5" /></button>
            </div>

            <div className="space-y-4">
              <div className="flex items-center gap-4 min-w-0">
                <div className="h-14 w-14 shrink-0 rounded-2xl bg-gradient-to-br from-slate-300 to-slate-500 flex items-center justify-center text-2xl font-black text-slate-950 shadow-chrome">
                  {(viewingUser.name || '?').charAt(0).toUpperCase()}
                </div>
                <div className="min-w-0">
                  <h4 className="text-slate-100 font-bold text-lg truncate">{viewingUser.name}</h4>
                  <p className="text-slate-400 font-mono text-xs break-all">{viewingUser.email}</p>
                </div>
              </div>

              <div className="lm-inset p-4 space-y-2.5 text-xs">
                <div className="flex items-center justify-between gap-3">
                  <span className="text-slate-400 uppercase tracking-wider font-bold">Role</span>
                  <span className="flex items-center gap-1.5">
                    <span className="font-mono font-bold px-2.5 py-0.5 rounded-lg lm-badge text-purple-300 uppercase">{viewingUser.role}</span>
                    {isEffectiveTA(viewingUser) && viewingUser.role !== 'TA' && (
                      <span className="font-mono font-bold px-2.5 py-0.5 rounded-lg lm-badge text-sky-300 border-sky-400/30 uppercase">TA</span>
                    )}
                  </span>
                </div>
                {isEffectiveTA(viewingUser) && viewingUser.role !== 'TA' && (
                  <p className="text-[10px] text-sky-300/90 leading-snug">
                    Currently assigned as a Teaching Assistant (role stays {viewingUser.role}).
                  </p>
                )}
                <div className="flex items-center justify-between gap-3">
                  <span className="text-slate-400 uppercase tracking-wider font-bold">Roll No</span>
                  <span className="font-mono text-orange-300 break-all text-right">{viewingUser.rollNo || '—'}</span>
                </div>
                <div className="flex items-center justify-between gap-3">
                  <span className="text-slate-400 uppercase tracking-wider font-bold">Registration No</span>
                  <span className="font-mono text-orange-300 break-all text-right">{viewingUser.registrationNo || '—'}</span>
                </div>
                <div className="flex items-center justify-between gap-3">
                  <span className="text-slate-400 uppercase tracking-wider font-bold">University Email</span>
                  <span className={`inline-flex items-center gap-1 ${viewingUser.isUniversityEmailVerified ? 'text-emerald-300 font-semibold' : 'text-slate-500'}`}>
                    {viewingUser.isUniversityEmailVerified && <CheckIcon className="lm-ico" />}
                    {viewingUser.isUniversityEmailVerified ? 'Verified' : 'Not Linked'}
                  </span>
                </div>
                <div className="flex items-center justify-between gap-3">
                  <span className="text-slate-400 uppercase tracking-wider font-bold">Email Verified</span>
                  <span className={`inline-flex items-center gap-1 ${viewingUser.isEmailVerified ? 'text-emerald-300 font-semibold' : 'text-amber-300 font-semibold'}`}>
                    {viewingUser.isEmailVerified && <CheckIcon className="lm-ico" />}
                    {viewingUser.isEmailVerified ? 'Yes' : 'No'}
                  </span>
                </div>
                <div className="flex items-center justify-between gap-3">
                  <span className="text-slate-400 uppercase tracking-wider font-bold">Personal Email</span>
                  <span className="font-mono text-slate-300 truncate ml-3 text-right">{viewingUser.personalNotificationEmail || '—'}</span>
                </div>
                <div className="flex items-center justify-between gap-3">
                  <span className="text-slate-400 uppercase tracking-wider font-bold">User Since</span>
                  <span className="font-mono text-slate-300">{viewingUser.createdAt ? new Date(viewingUser.createdAt).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' }) : '—'}</span>
                </div>
                <div className="flex items-center justify-between gap-3">
                  <span className="text-slate-400 uppercase tracking-wider font-bold">Last Active</span>
                  <span className="font-mono text-slate-300 text-right">
                    {formatLastActive(viewingUser.lastActive || viewingUser.createdAt)}
                    {isUserCurrentlyActive(viewingUser) && (
                      <span className="ml-1.5 text-emerald-300 font-bold">• Active</span>
                    )}
                  </span>
                </div>
              </div>

              <div>
                <h5 className="text-xs font-bold text-slate-300 uppercase tracking-wider mb-2 flex items-center gap-1.5">
                  <BookOpenIcon className="lm-ico text-slate-400" />
                  Enrollments &amp; Assignments
                </h5>
                {(() => {
                  const uid = String(viewingUser._id || '');
                  const enrollments = classroomsList.filter(c => {
                    const isStudent = (c.students || []).some(s => String(s._id || s) === uid);
                    const isTeacher = String(c.teacher?._id || c.teacher || '') === uid;
                    const isTA = (c.tas || []).some(t => String(t._id || t) === uid);
                    return isStudent || isTeacher || isTA;
                  });
                  if (enrollments.length === 0) {
                    return <p className="text-slate-500 text-xs italic py-4 px-3 text-center lm-inset">No classroom or lab enrollments found.</p>;
                  }
                  return (
                    <div className="space-y-2 max-h-[24vh] overflow-y-auto pr-1">
                      {enrollments.map((c, i) => {
                        const uidStr = String(viewingUser._id || '');
                        const roleTag = String(c.teacher?._id || c.teacher || '') === uidStr
                          ? 'Teacher'
                          : (c.tas || []).some(t => String(t._id || t) === uidStr)
                            ? 'TA'
                            : 'Student';
                        return (
                          <div key={i} className="flex items-center justify-between gap-2 lm-inset px-3 py-2.5">
                            <div className="min-w-0">
                              <p className="text-slate-100 text-xs font-bold truncate">{c.className}</p>
                              <p className="text-[10px] text-slate-400 font-mono">Section {c.sectionPrefix} • {c.courseType === 'LAB' ? 'Lab Room' : 'Classroom'}</p>
                            </div>
                            <span className={`text-[9px] font-bold uppercase px-2 py-0.5 rounded-lg shrink-0 lm-badge ${roleTag === 'Teacher' ? 'text-orange-300 border-orange-500/30' : roleTag === 'TA' ? 'text-sky-300 border-sky-500/30' : 'text-emerald-300 border-emerald-500/30'}`}>{roleTag}</span>
                          </div>
                        );
                      })}
                    </div>
                  );
                })()}
              </div>
            </div>
          </div>
          </div>
        </div>
      )}

      {/* DOUBLE CONFIRMATION DELETE USER MODAL */}
      {isDeleteUserModalOpen && userToDelete && (
        <div className="lm-scrim">
          <div className="w-full max-w-md flex justify-center">
          <div className="lm-modal p-4 sm:p-5 space-y-5">
            <div className="flex items-start justify-between gap-3 pb-3 border-b border-white/10">
              <h3 className="text-base font-extrabold text-red-300 uppercase tracking-wide flex items-center gap-2 min-w-0">
                <ExclamationTriangleIcon className="w-5 h-5 shrink-0" />
                Confirm User Deletion
              </h3>
              <button onClick={() => setIsDeleteUserModalOpen(false)} className="inline-flex items-center justify-center w-10 h-10 shrink-0 -mr-2 rounded-lg text-slate-400 hover:text-slate-100 hover:bg-white/[0.07] transition-colors text-sm cursor-pointer" aria-label="Close" title="Close"><XMarkIcon className="w-5 h-5" /></button>
            </div>
            
            <div className="space-y-2 text-xs text-slate-300">
              <p>Are you sure you want to permanently delete this user account?</p>
              <div className="rounded-xl border border-red-500/30 bg-[#0a0f16] p-3 space-y-1 font-mono">
                <p className="text-slate-100 font-bold break-words">{userToDelete.name}</p>
                <p className="text-slate-400 text-[11px] break-all">{userToDelete.email}</p>
                <p className="text-orange-300 text-[10px] uppercase">Role: {userToDelete.role}</p>
              </div>
              <p className="text-red-300 text-[11px] italic">This action cannot be undone.</p>
            </div>

            <div className="flex flex-col sm:flex-row gap-3 pt-2">
              <button 
                type="button"
                onClick={() => setIsDeleteUserModalOpen(false)}
                className="lm-btn-ghost sm:flex-1"
              >
                Cancel
              </button>
              <button 
                type="button"
                disabled={deletingUser}
                onClick={handleConfirmDeleteUser}
                className="inline-flex items-center justify-center gap-2 sm:flex-1 rounded-xl border border-red-400/50 bg-gradient-to-b from-red-400 to-red-600 text-slate-950 font-extrabold uppercase tracking-wider text-xs px-4 py-2.5 cursor-pointer transition-all duration-200 hover:brightness-110 active:scale-[0.99] disabled:opacity-50 disabled:cursor-not-allowed shadow-[inset_0_1px_0_0_rgb(255_255_255/0.5),0_10px_24px_-12px_rgb(0_0_0/0.9)]"
              >
                <TrashIcon className="w-4 h-4" />
                {deletingUser ? 'Deleting...' : 'Delete User'}
              </button>
            </div>
          </div>
          </div>
        </div>
      )}

      {/* CLAIM OFFICIAL ROLL NUMBER MODAL */}
      {isRollNoModalOpen && (
        <div className="lm-scrim">
          <div className="w-full max-w-md flex justify-center">
          <div className="lm-modal p-4 sm:p-6 space-y-5">
            <div className="flex items-start justify-between gap-3 pb-3 border-b border-white/10">
              <h3 className="text-base font-extrabold text-rose-300 uppercase tracking-wide min-w-0">
                Claim Official Roll Number
              </h3>
              <button onClick={() => setIsRollNoModalOpen(false)} className="inline-flex items-center justify-center w-10 h-10 shrink-0 -mr-2 rounded-lg text-slate-400 hover:text-slate-100 hover:bg-white/[0.07] transition-colors text-sm cursor-pointer" aria-label="Close" title="Close"><XMarkIcon className="w-5 h-5" /></button>
            </div>

            {rollNoMessage && (
              <div className="p-3 lm-inset text-slate-200 rounded-xl text-xs font-mono">
                {rollNoMessage}
              </div>
            )}

            <form onSubmit={handleUpdateMissingRollNo} className="space-y-4">
              <div>
                <label className="block text-xs font-bold uppercase text-slate-400 mb-1.5">Official Roll Number</label>
                <input 
                  type="text"
                  required
                  value={missingRollNoInput}
                  onChange={(e) => setMissingRollNoInput(e.target.value)}
                  placeholder="e.g. BITF26A001"
                  className="lm-field font-mono uppercase"
                />
              </div>
              <div className="flex flex-col sm:flex-row gap-3 pt-2">
                <button 
                  type="button"
                  onClick={() => setIsRollNoModalOpen(false)}
                  className="lm-btn-ghost sm:flex-1"
                >
                  Cancel
                </button>
                <button 
                  type="submit"
                  disabled={rollNoUpdating}
                  className="inline-flex items-center justify-center gap-2 sm:flex-1 rounded-xl border border-rose-300/50 bg-gradient-to-b from-rose-200 to-rose-400 text-slate-950 font-extrabold uppercase tracking-wider text-xs px-4 py-2.5 cursor-pointer transition-all duration-200 hover:brightness-110 active:scale-[0.99] disabled:opacity-50 disabled:cursor-not-allowed shadow-[inset_0_1px_0_0_rgb(255_255_255/0.6),0_10px_24px_-12px_rgb(0_0_0/0.9)]"
                >
                  {rollNoUpdating ? 'Claiming...' : 'Claim Roll No'}
                </button>
              </div>
            </form>
          </div>
          </div>
        </div>
      )}

      {/* EDIT PROFILE MODAL */}
      {isProfileModalOpen && (
        <div className="lm-scrim">
          <div className="w-full max-w-lg flex justify-center">
          <div className="lm-modal p-4 sm:p-6 space-y-5">
            <div className="flex items-start justify-between gap-3 pb-4 border-b border-white/10">
              <h3 className="text-base sm:text-lg font-extrabold text-slate-100 uppercase tracking-wide min-w-0">
                Account Settings &amp; Profile
              </h3>
              <button 
                onClick={() => setIsProfileModalOpen(false)}
                className="inline-flex items-center justify-center w-10 h-10 shrink-0 -mr-2 rounded-lg text-slate-400 hover:text-slate-100 hover:bg-white/[0.07] transition-colors text-sm cursor-pointer"
                aria-label="Close"
                title="Close"
              >
                <XMarkIcon className="w-5 h-5" />
              </button>
            </div>

            <div className="lm-inset p-3.5">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <p className="text-xs font-bold uppercase tracking-wider text-slate-200 flex items-center gap-1.5">
                    <BellAlertIcon className="w-4 h-4 text-orange-300" />
                    Notifications
                  </p>
                  <p className="mt-1 text-[11px] leading-snug text-slate-400">
                    {notificationsEnabled
                      ? 'Push notifications are on. You will get alerts for notices, marks, enrollments, assignments and more.'
                      : 'Push notifications are off. Turn them on to get alerts on this device.'}
                  </p>
                  {notifSettingMessage && (
                    <p className="mt-1 text-[11px] font-semibold text-emerald-300">
                      {notifSettingMessage}
                    </p>
                  )}
                  {notifSettingError && (
                    <p className="mt-1 text-[11px] font-semibold text-rose-300">
                      {notifSettingError}
                    </p>
                  )}
                  {!notifSettingError && notificationDeviceHint && (
                    <p className="mt-1 text-[11px] leading-snug text-amber-300">
                      {notificationDeviceHint}
                    </p>
                  )}
                  {notifSettingBusy && (
                    <p className="mt-1 text-[11px] font-semibold text-slate-400">Updating...</p>
                  )}
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={notificationsEnabled}
                  aria-label="Toggle notifications"
                  disabled={notifSettingBusy}
                  onClick={handleToggleNotificationsSetting}
                  className={`relative inline-flex h-7 w-12 shrink-0 items-center rounded-full border transition-colors cursor-pointer disabled:opacity-50 ${
                    notificationsEnabled
                      ? 'border-orange-400/70 bg-orange-500/80'
                      : 'border-white/15 bg-white/10'
                  }`}
                >
                  <span
                    className={`inline-block h-5 w-5 rounded-full bg-white shadow transition-transform ${
                      notificationsEnabled ? 'translate-x-6' : 'translate-x-1'
                    }`}
                  />
                </button>
              </div>
            </div>

            {profileError && (
              <div className="bg-red-950/60 border border-red-500/40 text-red-200 p-3 rounded-xl text-xs font-medium flex items-start gap-2">
                <ExclamationTriangleIcon className="w-4 h-4 shrink-0 mt-0.5" />
                {profileError}
              </div>
            )}
            {profileSuccess && (
              <div className="bg-emerald-950/60 border border-emerald-500/40 text-emerald-200 p-3 rounded-xl text-xs font-medium flex items-start gap-2">
                <CheckCircleIcon className="w-4 h-4 shrink-0 mt-0.5" />
                {profileSuccess}
              </div>
            )}

            <form onSubmit={handleUpdateProfile} className="space-y-4">
              <p className="lm-eyebrow text-orange-300">Personal Information</p>
              <div>
                <label className="block text-xs font-bold uppercase tracking-wider text-slate-400 mb-1.5">
                  Full Name
                </label>
                <input 
                  type="text" 
                  required
                  value={profileData.name}
                  onChange={(e) => setProfileData({ ...profileData, name: e.target.value })}
                  className="lm-field"
                />
              </div>

              {isPucitVerified ? (
                <div>
                  <label className="block text-xs font-bold uppercase tracking-wider text-slate-400 mb-1.5">
                    Official PUCIT Email
                  </label>
                  <input 
                    type="text" 
                    disabled
                    value={user?.email || ''}
                    className="lm-field opacity-70 text-emerald-300 font-mono cursor-not-allowed select-none"
                  />
                </div>
              ) : (
                <div>
                  <label className="block text-xs font-bold uppercase tracking-wider text-slate-400 mb-1.5">
                    Personal Notification Email (Fallback - Locked)
                  </label>
                  <input 
                    type="email" 
                    disabled
                    value={profileData.personalNotificationEmail}
                    className="lm-field opacity-70 text-slate-400 font-mono cursor-not-allowed select-none"
                  />
                </div>
              )}

              <div>
                <label className="block text-xs font-bold uppercase tracking-wider text-slate-400 mb-1.5">
                  New Password (Optional)
                </label>
                <div className="relative">
                  <input 
                    type={showNewPassword ? 'text' : 'password'} 
                    value={profileData.password}
                    onChange={(e) => setProfileData({ ...profileData, password: e.target.value })}
                    placeholder="Leave blank to keep current password"
                    className="lm-field pr-20"
                  />
                  <button type="button" onClick={() => setShowNewPassword(!showNewPassword)} className="absolute right-1.5 top-1/2 -translate-y-1/2 inline-flex items-center justify-center min-w-[3rem] h-9 px-2 rounded-lg text-[10px] font-bold uppercase tracking-wider text-slate-400 hover:text-orange-300 hover:bg-white/[0.06] transition-colors cursor-pointer">{showNewPassword ? 'Hide' : 'Show'}</button>
                </div>
              </div>

              {profileData.password.trim().length > 0 && (
                <div>
                  <label className="block text-xs font-bold uppercase tracking-wider text-amber-300 mb-1.5">
                    Current Password (Required to change)
                  </label>
                  <div className="relative">
                    <input 
                      type={showCurrentPassword ? 'text' : 'password'} 
                      value={profileData.currentPassword}
                      onChange={(e) => setProfileData({ ...profileData, currentPassword: e.target.value })}
                      placeholder="Enter current password"
                      className="lm-field pr-20 border-amber-500/40"
                    />
                    <button type="button" onClick={() => setShowCurrentPassword(!showCurrentPassword)} className="absolute right-1.5 top-1/2 -translate-y-1/2 inline-flex items-center justify-center min-w-[3rem] h-9 px-2 rounded-lg text-[10px] font-bold uppercase tracking-wider text-amber-300 hover:text-amber-200 hover:bg-white/[0.06] transition-colors cursor-pointer">{showCurrentPassword ? 'Hide' : 'Show'}</button>
                  </div>
                </div>
              )}

              <button
                type="submit"
                disabled={updatingProfile}
                className="lm-btn w-full py-3 disabled:opacity-50"
              >
                {updatingProfile ? 'Saving...' : 'Save Profile Changes'}
              </button>
            </form>

            {isStudent && (
              <div className="space-y-4 pt-4 border-t border-white/10">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="text-xs font-bold text-cyan-300 uppercase tracking-wider flex items-center gap-1.5">
                    <EnvelopeIcon className="lm-ico" />
                    Official PUCIT Email Verification
                  </p>
                  <span className={`text-[10px] font-mono px-2 py-0.5 rounded border uppercase font-bold lm-badge ${isPucitVerified ? 'border-emerald-500/30 text-emerald-300' : 'border-amber-500/30 text-amber-300'}`}>
                    {isPucitVerified ? 'Verified' : 'Unverified'}
                  </span>
                </div>

                {!isPucitVerified && (
                  <div className="space-y-3 lm-inset p-4">
                    {emailMessage && (
                      <div className="p-2.5 lm-card-flat text-slate-200 rounded-xl text-xs font-mono">
                        {emailMessage}
                      </div>
                    )}

                    {emailStep === 'idle' ? (
                      <form onSubmit={handleInitiateEmailLink} className="space-y-3">
                        <div>
                          <label className="block text-[11px] font-bold uppercase text-slate-400 mb-1">Official PUCIT Email (Locked)</label>
                          <input 
                            type="email"
                            required
                            readOnly
                            value={user?.rollNo ? `${user.rollNo.toLowerCase()}@pucit.edu.pk` : pucitEmailInput}
                            onChange={(e) => setPucitEmailInput(e.target.value)}
                            placeholder="e.g. bitf26a047@pucit.edu.pk"
                            className="lm-field text-emerald-300 font-mono text-xs opacity-70 cursor-not-allowed select-none"
                          />
                          <p className="text-[10px] text-slate-500 mt-1">Your official inbox is tied to your roll number and cannot be changed.</p>
                        </div>
                        <button
                          type="submit"
                          disabled={emailLoading}
                          className="lm-btn w-full disabled:opacity-50"
                        >
                          <PaperAirplaneIcon className="w-4 h-4" />
                          {emailLoading ? 'Sending OTP...' : 'Send Verification OTP'}
                        </button>
                      </form>
                    ) : (
                      <form onSubmit={handleVerifyEmailOtp} className="space-y-3">
                        <p className="text-xs text-slate-300 break-words">Enter the 6-digit verification code sent to <span className="font-mono text-cyan-300 break-all">{user?.rollNo ? `${user.rollNo.toLowerCase()}@pucit.edu.pk` : pucitEmailInput}</span></p>
                        <div>
                          <input 
                            type="text"
                            required
                            value={emailOtpInput}
                            onChange={(e) => setEmailOtpInput(e.target.value)}
                            placeholder="Enter 6-digit OTP"
                            className="lm-field text-xs font-mono tracking-widest text-center"
                          />
                        </div>
                        <div className="flex gap-2">
                          <button
                            type="button"
                            onClick={() => setEmailStep('idle')}
                            className="lm-btn-ghost flex-1"
                          >
                            Back
                          </button>
                          <button
                            type="submit"
                            disabled={emailLoading}
                            className="lm-btn flex-1 disabled:opacity-50"
                          >
                            <CheckIcon className="w-4 h-4" />
                            {emailLoading ? 'Verifying...' : 'Verify Email'}
                          </button>
                        </div>
                      </form>
                    )}
                  </div>
                )}
              </div>
            )}
          </div>
          </div>
        </div>
      )}

      {/* APPROVE TEACHERS MODAL */}
      {isApproveModalOpen && (
        <div className="lm-scrim">
          <div className="w-full max-w-lg flex justify-center">
          <div className="lm-modal p-4 sm:p-6 space-y-5">
            <div className="flex items-start justify-between gap-3 pb-3 border-b border-white/10">
              <h3 className="text-base sm:text-lg font-extrabold text-purple-300 uppercase tracking-wide flex items-center gap-2 min-w-0">
                <ShieldCheckIcon className="w-5 h-5 shrink-0" />
                Pending Teacher Requests
              </h3>
              <button 
                onClick={() => setIsApproveModalOpen(false)}
                className="inline-flex items-center justify-center w-10 h-10 shrink-0 -mr-2 rounded-lg text-slate-400 hover:text-slate-100 hover:bg-white/[0.07] transition-colors text-sm cursor-pointer"
                aria-label="Close"
                title="Close"
              >
                <XMarkIcon className="w-5 h-5" />
              </button>
            </div>

            {loadingPending ? (
              <ListModalSkeleton rows={3} status="Loading pending teacher requests…" />
            ) : pendingTeachers.length === 0 ? (
              <div className="lm-inset text-center py-10 px-4">
                <CheckCircleIcon className="w-8 h-8 text-emerald-300 mx-auto mb-2" />
                <p className="text-slate-400 text-xs italic">No pending teacher registration requests.</p>
              </div>
            ) : (
              <div className="space-y-3 max-h-[60vh] overflow-y-auto pr-1">
                {pendingTeachers.map((t) => (
                  <div key={t._id} className="lm-inset p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                    <div className="min-w-0">
                      <h4 className="text-slate-100 font-bold text-sm break-words">{t.name}</h4>
                      <p className="text-xs text-slate-400 break-words">{t.email} • <span className="font-mono text-orange-300">{t.rollNo || 'N/A'}</span></p>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      <button 
                        onClick={() => handleApproveTeacher(t._id)}
                        className="lm-btn"
                      >
                        <CheckIcon className="w-4 h-4" />
                        Approve
                      </button>
                      <button 
                        onClick={() => handleRejectTeacher(t._id)}
                        className="lm-btn-ghost border-red-500/40 bg-red-950/60 text-red-300 hover:text-red-200"
                      >
                        <XMarkIcon className="w-4 h-4" />
                        Reject
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
          </div>
        </div>
      )}

      {/* MAINTENANCE MODE TOGGLE MODAL */}
      {isMaintenanceModalOpen && (
        <div className="lm-scrim">
          <div className="w-full max-w-md flex justify-center">
          <div className="lm-modal p-4 sm:p-6 space-y-5">
            <div className="flex items-start justify-between gap-3 pb-3 border-b border-white/10">
              <h3 className="text-base font-extrabold text-orange-300 uppercase tracking-wide flex items-center gap-2 min-w-0">
                <Cog6ToothIcon className="w-5 h-5 shrink-0" />
                Global Maintenance Mode
              </h3>
              <button onClick={() => setIsMaintenanceModalOpen(false)} className="inline-flex items-center justify-center w-10 h-10 shrink-0 -mr-2 rounded-lg text-slate-400 hover:text-slate-100 hover:bg-white/[0.07] transition-colors text-sm cursor-pointer" aria-label="Close" title="Close"><XMarkIcon className="w-5 h-5" /></button>
            </div>
            <p className="text-xs text-slate-300 leading-relaxed">
              When enabled, all non-admin users will be blocked from accessing the portal and presented with a maintenance screen.
            </p>
            <div>
              <label className="block text-xs font-bold uppercase text-slate-400 mb-1.5">Maintenance Banner Message</label>
              <textarea 
                rows="3"
                value={maintMessage}
                onChange={(e) => setMaintMessage(e.target.value)}
                className="lm-field text-xs resize-y"
              />
            </div>
            <div className="flex flex-col sm:flex-row gap-3 pt-2">
              <button 
                type="button"
                onClick={() => setIsMaintenanceModalOpen(false)}
                className="lm-btn-ghost sm:flex-1"
              >
                Cancel
              </button>
              <button 
                type="button"
                disabled={togglingMaint}
                onClick={handleToggleMaintenance}
                className={`inline-flex items-center justify-center gap-2 sm:flex-1 rounded-xl border text-slate-950 font-extrabold uppercase tracking-wider text-xs px-4 py-2.5 cursor-pointer transition-all duration-200 hover:brightness-110 active:scale-[0.99] disabled:opacity-50 disabled:cursor-not-allowed shadow-[inset_0_1px_0_0_rgb(255_255_255/0.55),0_10px_24px_-12px_rgb(0_0_0/0.9)] ${
                  maintenance?.isUnderMaintenance 
                    ? 'border-emerald-300/50 bg-gradient-to-b from-emerald-300 to-emerald-500' 
                    : 'border-red-400/50 bg-gradient-to-b from-red-400 to-red-600'
                }`}
              >
                {togglingMaint ? 'Updating...' : (maintenance?.isUnderMaintenance ? 'Turn OFF' : 'Turn ON')}
              </button>
            </div>
          </div>
          </div>
        </div>
      )}

      {/* REGISTRATION / OTP DELIVERY LOOKUP (Admin) */}
      {isOtpLookupOpen && (
        <div className="lm-scrim">
          <div className="w-full max-w-lg flex justify-center">
            <div className="lm-modal p-4 sm:p-6 space-y-4">
              <div className="flex items-start justify-between gap-3 pb-3 border-b border-white/10">
                <h3 className="text-base font-extrabold text-teal-300 uppercase tracking-wide flex items-center gap-2 min-w-0">
                  <MagnifyingGlassIcon className="w-5 h-5 shrink-0" />
                  Registration / OTP Lookup
                </h3>
                <button onClick={() => setIsOtpLookupOpen(false)} className="inline-flex items-center justify-center w-10 h-10 shrink-0 -mr-2 rounded-lg text-slate-400 hover:text-slate-100 hover:bg-white/[0.07] transition-colors cursor-pointer" aria-label="Close" title="Close"><XMarkIcon className="w-5 h-5" /></button>
              </div>

              <p className="text-xs text-slate-300 leading-relaxed">
                A student says the code never arrived. Search by roll number, registration number or email to see whether an account or an OTP attempt exists and exactly which inbox the code was handed to.
              </p>

              <form onSubmit={handleOtpLookup} className="flex gap-2">
                <input
                  type="text"
                  value={otpLookupQuery}
                  onChange={(e) => setOtpLookupQuery(e.target.value)}
                  placeholder="BITF26A060 or 2026-NTS-001"
                  autoCapitalize="characters"
                  className="lm-field flex-1 min-w-0 uppercase font-mono"
                />
                <button type="submit" disabled={otpLookupLoading || !otpLookupQuery.trim()} className="lm-btn px-4 disabled:opacity-50 disabled:cursor-not-allowed">
                  {otpLookupLoading ? '…' : 'Look up'}
                </button>
              </form>

              {otpLookupLoading && (
                <ListModalSkeleton rows={2} showActions={false} status="Looking up OTP delivery…" />
              )}

              {!otpLookupLoading && otpLookupError && (
                <div role="alert" className="bg-red-950/60 border border-red-500/40 text-red-200 p-3 rounded-xl text-xs font-medium flex items-start gap-2">
                  <ExclamationTriangleIcon className="w-4 h-4 shrink-0 mt-0.5" />
                  {otpLookupError}
                </div>
              )}

              {!otpLookupLoading && otpLookupResult && (
                <div className="space-y-3">
                  <div className="lm-inset p-3 text-xs text-slate-300 leading-relaxed">
                    Fresher registration is{' '}
                    <span className={otpLookupResult.fresherRegistrationEnabled ? 'font-bold text-sky-300' : 'font-bold text-slate-400'}>
                      {otpLookupResult.fresherRegistrationEnabled ? 'ON' : 'OFF'}
                    </span>
                    {' — '}
                    {otpLookupResult.fresherRegistrationEnabled
                      ? 'freshers may verify through their personal inbox; seniors still use @pucit.edu.pk.'
                      : 'every student must verify through their official @pucit.edu.pk inbox, no exceptions.'}
                  </div>

                  <div className="lm-inset p-3 space-y-1.5">
                    <p className="text-[11px] font-bold uppercase tracking-wide text-slate-400">Account</p>
                    {otpLookupResult.user ? (
                      <>
                        <p className="text-xs text-slate-200">
                          <span className="font-bold">{otpLookupResult.user.name}</span>
                          <span className="ml-2 font-mono text-slate-400">{otpLookupResult.user.rollNo || otpLookupResult.user.email}</span>
                        </p>
                        <p className="text-[11px] text-slate-400">
                          Role <span className="font-mono text-slate-300">{otpLookupResult.user.role}</span>
                          {' · '}Email {otpLookupResult.user.isEmailVerified ? 'verified' : 'NOT verified'}
                          {' · '}joined {new Date(otpLookupResult.user.createdAt).toLocaleDateString()}
                        </p>
                      </>
                    ) : (
                      <p className="text-xs text-slate-400">No account exists yet for this roll number / email.</p>
                    )}
                  </div>

                  <div className="lm-inset p-3 space-y-1.5">
                    <p className="text-[11px] font-bold uppercase tracking-wide text-slate-400">Last OTP attempt</p>
                    {otpLookupResult.pending ? (
                      <>
                        <p className="text-xs text-slate-200 break-all">
                          Code delivered to <span className="font-mono text-teal-200">{otpLookupResult.pending.otpDeliveredTo}</span>
                        </p>
                        <p className="text-[11px] text-slate-400 break-all">
                          Started {new Date(otpLookupResult.pending.startedAt).toLocaleString()}
                          {otpLookupResult.pending.otpExpiresAt && (
                            <>
                              {' · '}expires {new Date(otpLookupResult.pending.otpExpiresAt).toLocaleString()}
                            </>
                          )}
                        </p>
                        {otpLookupResult.pending.otpExpired && (
                          <p className="text-[11px] font-bold text-amber-300">
                            This code has EXPIRED — the student must request a new one.
                          </p>
                        )}
                        {otpLookupResult.pending.personalNotificationEmail && (
                          <p className="text-[11px] text-slate-400 break-all">
                            Personal inbox on file: <span className="font-mono">{otpLookupResult.pending.personalNotificationEmail}</span>
                          </p>
                        )}
                      </>
                    ) : (
                      <p className="text-xs text-slate-400">
                        No attempt on file. Either the student never submitted the registration form, or the record has already expired — attempts are purged 24 hours after they are created.
                      </p>
                    )}
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* CREATE COURSE / LAB POPUP MODAL */}
      {isModalOpen && (
        <div className="lm-scrim">
          <div className="lm-modal p-4 sm:p-6 space-y-5">
            <div className="flex items-start justify-between gap-3 pb-3 border-b border-white/10">
              <h3 className="text-base sm:text-lg font-extrabold text-slate-100 uppercase tracking-wide min-w-0">
                Create New Classroom or Lab
              </h3>
              <button 
                onClick={() => setIsModalOpen(false)}
                className="inline-flex items-center justify-center w-10 h-10 shrink-0 -mr-2 rounded-lg text-slate-400 hover:text-slate-100 hover:bg-white/[0.07] transition-colors text-sm cursor-pointer"
                aria-label="Close"
                title="Close"
              >
                <XMarkIcon className="w-5 h-5" />
              </button>
            </div>

            {modalError && (
              <div className="bg-red-950/60 border border-red-500/40 text-red-200 p-3 rounded-xl text-xs font-medium flex items-start gap-2">
                <ExclamationTriangleIcon className="w-4 h-4 shrink-0 mt-0.5" />
                {modalError}
              </div>
            )}

            <form onSubmit={handleCreateClassroom} className="space-y-4">
              <div>
                <label className="block text-xs font-bold uppercase tracking-wider text-orange-300 mb-2">
                  Course Type
                </label>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <button
                    type="button"
                    onClick={() => handleCourseTypeChange('CLASSROOM')}
                    className={`lm-chip py-2.5 px-3 ${newClassData.courseType === 'CLASSROOM' ? 'lm-chip-active' : ''}`}
                  >
                    <BookOpenIcon className="lm-ico" />
                    Classroom (Theory)
                  </button>
                  <button
                    type="button"
                    onClick={() => handleCourseTypeChange('LAB')}
                    className={`lm-chip py-2.5 px-3 ${newClassData.courseType === 'LAB' ? 'lm-chip-active' : ''}`}
                  >
                    <BeakerIcon className="lm-ico" />
                    Lab (Practical)
                  </button>
                </div>
              </div>

              <div>
                <label className="block text-xs font-bold uppercase tracking-wider text-orange-300 mb-2">
                  Course / Lab Name
                </label>
                <input 
                  type="text" 
                  required
                  value={newClassData.name}
                  onChange={(e) => setNewClassData({ ...newClassData, name: e.target.value })}
                  placeholder={newClassData.courseType === 'LAB' ? 'Data Structures Lab' : 'Data Structures & Algorithms'}
                  className="lm-field"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div className="min-w-0">
                  <label className="block text-xs font-bold uppercase tracking-wider text-orange-300 mb-2">
                    Section Prefix
                  </label>
                  <input 
                    type="text" 
                    required
                    value={newClassData.sectionPrefix}
                    onChange={(e) => setNewClassData({ ...newClassData, sectionPrefix: e.target.value })}
                    placeholder="BITF26A"
                    className="lm-field font-mono uppercase"
                  />
                </div>

                <div className="min-w-0">
                  <label className="block text-xs font-bold uppercase tracking-wider text-orange-300 mb-2">
                    Credit Hours
                  </label>
                  <input 
                    type="number" 
                    min="1"
                    max="6"
                    required
                    value={newClassData.creditHours}
                    onChange={(e) => setNewClassData({ ...newClassData, creditHours: e.target.value })}
                    className="lm-field font-mono"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-bold uppercase tracking-wider text-orange-300 mb-2">
                  Max Capacity
                </label>
                <input 
                  type="number" 
                  min="10"
                  max="200"
                  required
                  value={newClassData.maxCapacity}
                  onChange={(e) => setNewClassData({ ...newClassData, maxCapacity: e.target.value })}
                  className="lm-field font-mono"
                />
              </div>

              {newClassData.courseType === 'LAB' && (
                <div>
                  <label className="block text-xs font-bold uppercase tracking-wider text-orange-300 mb-2">
                    Total Lab Marks
                  </label>
                  <input
                    type="number"
                    min="1"
                    required
                    value={newClassData.totalMarks}
                    onChange={(e) => setNewClassData({ ...newClassData, totalMarks: e.target.value })}
                    className="lm-field font-mono"
                  />
                  <p className="text-[10px] text-slate-400 mt-1.5 leading-snug">
                    Total solid marks this lab is worth. The activity percentages below are percentages of this
                    number, so a 50-mark lab and a 100-mark lab give the same percentages but different marks awarded.
                  </p>
                </div>
              )}

              <div className="pt-3 border-t border-white/10">
                <RoomColorPicker
                  value={newClassData.colorKey}
                  onChange={(colorKey) => setNewClassData({ ...newClassData, colorKey })}
                  disabled={creating}
                />
              </div>

              {newClassData.courseType === 'CLASSROOM' && (
                <div className="space-y-4 pt-3 border-t border-white/10">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <label className="block text-xs font-bold uppercase tracking-wider text-orange-300">
                      Grading Weight Distribution (%)
                    </label>
                    <span className="text-[10px] sm:text-[11px] text-slate-400 font-mono">Must total 100%</span>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                    <div className="min-w-0">
                      <span className="text-[10px] sm:text-[11px] text-slate-400 uppercase font-bold block mb-1">Sessionals</span>
                      <input 
                        type="number" 
                        min="0"
                        max="100"
                        value={newClassData.sessionalWeight}
                        onChange={(e) => setNewClassData({ ...newClassData, sessionalWeight: e.target.value })}
                        className="lm-field text-xs font-mono px-3 py-2"
                      />
                    </div>
                    <div className="min-w-0">
                      <span className="text-[10px] sm:text-[11px] text-slate-400 uppercase font-bold block mb-1">Mids</span>
                      <input 
                        type="number" 
                        min="0"
                        max="100"
                        value={newClassData.midsWeight}
                        onChange={(e) => setNewClassData({ ...newClassData, midsWeight: e.target.value })}
                        className="lm-field text-xs font-mono px-3 py-2"
                      />
                    </div>
                    <div className="min-w-0">
                      <span className="text-[10px] sm:text-[11px] text-slate-400 uppercase font-bold block mb-1">Finals</span>
                      <input 
                        type="number" 
                        min="0"
                        max="100"
                        value={newClassData.finalsWeight}
                        onChange={(e) => setNewClassData({ ...newClassData, finalsWeight: e.target.value })}
                        className="lm-field text-xs font-mono px-3 py-2"
                      />
                    </div>
                  </div>

                  <div className="space-y-3 lm-inset p-3.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-xs font-bold uppercase text-orange-300 flex items-center gap-1.5">
                        <ChartBarIcon className="lm-ico" />
                        Sessional Breakdown
                      </span>
                      <button 
                        type="button" 
                        onClick={() => handleAddActivityRow('CLASSROOM')}
                        className="lm-chip"
                      >
                        <PlusIcon className="lm-ico" />
                        Add Activity
                      </button>
                    </div>

                    <p className="text-[11px] text-slate-400">
                      Total allocated marks must not exceed your Sessional Weight ({newClassData.sessionalWeight}%).
                    </p>

                    <div className="space-y-2 max-h-48 overflow-y-auto pr-1">
                      {sessionalActivities.map((act, idx) => (
                        <div key={idx} className="space-y-1.5 lm-card-flat p-2.5">
                          <div className="flex items-center gap-2 min-w-0">
                            <select 
                              value={act.category}
                              onChange={(e) => handleActivityChange(idx, 'category', e.target.value, 'CLASSROOM')}
                              className="lm-field flex-grow min-w-0 text-xs uppercase font-mono px-3 py-1.5"
                            >
                              <option value="Quiz">Quiz</option>
                              <option value="Assignment">Assignment</option>
                              <option value="Presentation">Presentation</option>
                              <option value="Project">Project</option>
                              <option value="Homework">Homework</option>
                              <option value="Class Activity">Class Activity</option>
                              <option value="Class Participation">Class Participation</option>
                              <option value="Viva">Viva</option>
                              <option value="Special Marks">Special Marks</option>
                            </select>
                            <input 
                              type="number" 
                              required
                              min="1"
                              placeholder="Marks"
                              value={act.allocatedMarks}
                              onChange={(e) => handleActivityChange(idx, 'allocatedMarks', e.target.value, 'CLASSROOM')}
                              className="lm-field w-16 sm:w-20 shrink-0 px-2 py-1.5 text-xs font-mono text-center"
                            />
                            {sessionalActivities.length > 1 && (
                              <button 
                                type="button" 
                                onClick={() => handleRemoveActivityRow(idx, 'CLASSROOM')}
                                className="text-red-300 hover:text-red-200 transition-colors p-1.5 shrink-0 cursor-pointer"
                                aria-label="Remove Activity"
                                title="Remove Activity"
                              >
                                <XMarkIcon className="w-4 h-4" />
                              </button>
                            )}
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                </div>
              )}

              {newClassData.courseType === 'LAB' && (
                <div className="space-y-3 lm-inset p-3.5 border-blue-500/25">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-xs font-bold uppercase text-blue-300 flex items-center gap-1.5">
                      <BeakerIcon className="lm-ico" />
                      Lab Component Activities
                    </span>
                    <button 
                      type="button" 
                      onClick={() => handleAddActivityRow('LAB')}
                      className="lm-chip"
                    >
                      <PlusIcon className="lm-ico" />
                      Add Lab Activity
                    </button>
                  </div>

                  <p className="text-[11px] text-slate-400">
                    Define lab evaluation categories and allocated marks.
                  </p>

                  <div className="space-y-2 max-h-48 overflow-y-auto pr-1">
                    {labActivities.map((act, idx) => (
                      <div key={idx} className="space-y-1.5 lm-card-flat p-2.5">
                        <div className="flex items-center gap-2 min-w-0">
                          <select 
                            value={act.category}
                            onChange={(e) => handleActivityChange(idx, 'category', e.target.value, 'LAB')}
                            className="lm-field flex-grow min-w-0 text-xs uppercase font-mono px-3 py-1.5"
                          >
                            <option value="Lab Tasks">Lab Tasks</option>
                            <option value="Lab Tests">Lab Tests</option>
                            <option value="Quizzes">Quizzes</option>
                            <option value="Assignments">Assignments</option>
                            <option value="Presentations">Presentations</option>
                            <option value="Lab Behaviour">Lab Behaviour</option>
                            <option value="Lab Participation">Lab Participation</option>
                            <option value="Problem Solving">Problem Solving</option>
                            <option value="Vivas">Vivas</option>
                            <option value="Projects">Projects</option>
                            <option value="Homework">Homework</option>
                            <option value="Special Marks">Special Marks</option>
                            <option value="Final Project">Final Project</option>
                            <option value="Lab Mids">Lab Mids</option>
                            <option value="Lab Finals">Lab Finals</option>
                            <option value="Lab Activities">Lab Activities</option>
                            <option value="Lab Worksheets">Lab Worksheets</option>
                            <option value="Troubleshooting">Troubleshooting</option>
                          </select>
                          <input 
                            type="number" 
                            required
                            min="1"
                            placeholder="Marks"
                            value={act.allocatedMarks}
                            onChange={(e) => handleActivityChange(idx, 'allocatedMarks', e.target.value, 'LAB')}
                            className="lm-field w-20 sm:w-24 shrink-0 px-2 py-1.5 text-xs font-mono text-center"
                          />
                          {labActivities.length > 1 && (
                            <button 
                              type="button" 
                              onClick={() => handleRemoveActivityRow(idx, 'LAB')}
                              className="text-red-300 hover:text-red-200 transition-colors p-1.5 shrink-0 cursor-pointer"
                              aria-label="Remove Activity"
                              title="Remove Activity"
                            >
                              <XMarkIcon className="w-4 h-4" />
                            </button>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              <div className="flex flex-col sm:flex-row items-stretch gap-3 pt-3">
                <button
                  type="button"
                  onClick={() => setIsModalOpen(false)}
                  className="lm-btn-ghost w-full sm:w-1/2 py-3"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={creating}
                  className="lm-btn w-full sm:w-1/2 py-3 disabled:opacity-50"
                >
                  {creating ? 'Creating...' : 'Launch Course'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      <footer className="relative z-10 mt-8 mb-2 text-center text-xs text-slate-500 space-y-1.5">
        <hr className="lm-divider max-w-xs mx-auto mb-4" />
        <p>© 2026 PUCIT Classroom (Non-Official) • All Rights Reserved</p>
        <p className="text-slate-600">Designed &amp; Administered by <span className="text-orange-300 font-semibold">Shehzada Ather</span></p>
      </footer>

    </div>
  );
};

export default Dashboard;