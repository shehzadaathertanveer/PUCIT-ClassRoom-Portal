import { useEffect, useMemo, useRef, useState } from 'react';
import { useLocation, useParams } from 'react-router-dom';
import { ArrowLeftIcon, CheckIcon, ClipboardDocumentCheckIcon } from '@heroicons/react/24/outline';
import { useAuth } from '../context/AuthContext';
import API from '../api/axios';
import AttendancePanel from '../components/AttendancePanel';
import { AttendancePageSkeleton } from '../components/LoadingScreen';
import { useSmartBack } from '../utils/navigation';

/**
 * Full-page attendance, laid out exactly like the marksheet page: same canvas,
 * same sticky card header, same scrollable table card. The header Attendance
 * button lands here instead of opening a floating sheet, so the sheet has room
 * to breathe on a phone.
 *
 * The room's own detail page already knows how to work this out, but it is a
 * 4000-line component - this page only fetches what the panel actually needs.
 */

// Same fallbacks the room pages render when a room has never configured its
// sessional activities, so the reference-activity list matches what the teacher
// sees on the room page.
const DEFAULT_SESSIONAL = {
  CLASSROOM: [{ category: 'Quizzes', allocatedMarks: 10 }, { category: 'Assignments', allocatedMarks: 15 }],
  LABROOM: [
    { category: 'Lab Tasks', allocatedMarks: 50 },
    { category: 'Vivas', allocatedMarks: 30 },
    { category: 'Lab Tests', allocatedMarks: 20 },
  ],
};

// Mirrors ClassroomDetail's resolver (with "Final Project" tested first, so it
// does not fall into the Finals slot). The key is what the auto-attendance
// config stores and what the mark document is read by.
const classroomTargetKey = (catName = '') => {
  const clean = catName.trim().toLowerCase();
  if (clean.includes('final project') || clean.includes('finalproject')) return 'finalProject';
  if (clean.includes('quiz')) return 'quizzes';
  if (clean.includes('assign')) return 'assignments';
  if (clean.includes('mid')) return 'mids';
  if (clean.includes('final')) return 'finals';
  if (clean.includes('viva')) return 'vivas';
  if (clean.includes('project')) return 'projects';
  if (clean.includes('present')) return 'presentations';
  if (clean.includes('homework') || clean.includes('home')) return 'homework';
  if (clean.includes('class activity') || clean.includes('classactiv')) return 'classActivities';
  if (clean.includes('participation')) return 'classParticipation';
  if (clean.includes('special')) return 'specialMarks';
  const standardKeys = ['quizzes', 'assignments', 'mids', 'finals', 'vivas', 'projects', 'presentations', 'homework', 'classactivities', 'classparticipation', 'specialmarks'];
  const potentialKey = clean.endsWith('s') ? clean : clean + 's';
  if (standardKeys.includes(potentialKey)) return potentialKey;
  return 'quizzes';
};

const labTargetKey = (catName = '') => {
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

const AttendancePage = () => {
  const params = useParams();
  const location = useLocation();
  const { user } = useAuth();

  const roomType = location.pathname.startsWith('/classroom') ? 'CLASSROOM' : 'LABROOM';
  const roomId = params.classroomId || params.labroomId || '';

  const [room, setRoom] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [toastMessage, setToastMessage] = useState('');
  const toastTimer = useRef(null);

  const showToast = (message) => {
    setToastMessage(message || '');
    window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToastMessage(''), 3200);
  };

  useEffect(() => {
    if (!roomId) return undefined;
    let alive = true;
    setLoading(true);
    setError('');
    const url = roomType === 'CLASSROOM' ? `/classrooms/${roomId}` : `/labrooms/${roomId}`;
    API.get(url)
      .then((res) => {
        if (!alive) return;
        const fetched = res.data?.data?.classroom || res.data?.data?.labroom || res.data?.data;
        if (!fetched) throw new Error('Room not found.');
        setRoom(fetched);
      })
      .catch((err) => { if (alive) setError(err.response?.data?.message || 'Failed to load this room.'); })
      .finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
  }, [roomId, roomType]);

  const backPath = roomType === 'CLASSROOM' ? `/classroom/${roomId}` : `/labroom/${roomId}`;
  const goBack = useSmartBack(backPath);
  const roomName = roomType === 'CLASSROOM' ? room?.className : room?.labName;

  const isRoomOwner = String(room?.teacher?._id || room?.teacher || '') === String(user?._id || '');
  const isAssignedTa = (room?.tas || []).some((ta) => String(ta?._id || ta) === String(user?._id || ''));
  const isAdmin = user?.role === 'ADMIN';
  // Match the backend: only an admin or the room's assigned teacher may delete
  // attendance, edit existing sheets, or change attendance settings. TAs keep
  // their marking powers through isStaff.
  const isTeacherOrAdmin = isAdmin || isRoomOwner;
  const isStaff = isTeacherOrAdmin || isAssignedTa;

  const targetKeyOf = roomType === 'CLASSROOM' ? classroomTargetKey : labTargetKey;
  const categoryOptions = useMemo(() => {
    const configured = Array.isArray(room?.sessionalActivities) && room.sessionalActivities.length
      ? room.sessionalActivities
      : DEFAULT_SESSIONAL[roomType];
    return configured.map((a) => ({ key: targetKeyOf(a.category), label: a.category }));
  }, [room, roomType, targetKeyOf]);

  if (loading) {
    return <AttendancePageSkeleton tone={roomType === 'LABROOM' ? 'lab' : 'classroom'} status="Loading attendance…" />;
  }

  return (
    <div className="lm-canvas relative min-h-dvh flex flex-col px-4 sm:px-6 lg:px-8 py-4 sm:py-6 overflow-x-clip text-slate-100 selection:bg-orange-300 selection:text-slate-950">
      <div className="lm-ambient" />

      {toastMessage && (
        <div className="fixed top-4 sm:top-5 left-1/2 -translate-x-1/2 z-[100] px-4 w-full max-w-sm" aria-live="polite" role="status">
          <div className="lm-toast flex items-center gap-3 px-4 py-3 border-white/10">
            <CheckIcon className="w-5 h-5 shrink-0 text-orange-300" />
            <span className="text-xs font-extrabold uppercase tracking-wide text-slate-100 break-words min-w-0">{toastMessage}</span>
          </div>
        </div>
      )}

      {/* Header - same shape as the marksheet page */}
      <header className="sticky top-0 z-30 -mx-4 sm:-mx-6 lg:-mx-8 px-4 sm:px-6 lg:px-8 pt-3 sm:pt-4 pb-2.5">
        <div className="lm-topline" />
        <div className="lm-card w-full max-w-6xl mx-auto px-4 sm:px-5 py-4 min-w-0">
          <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-3 min-w-0">
            <div className="flex items-center gap-3 min-w-0">
              <button type="button" onClick={() => goBack()} className="lm-btn-ghost shrink-0" aria-label="Back" title="Back">
                <ArrowLeftIcon className="w-4 h-4" />
                Back
              </button>
              <span className="lm-room-icon hidden sm:inline-grid !w-10 !h-10 !text-emerald-300 !border-emerald-400/25">
                <ClipboardDocumentCheckIcon className="w-5 h-5" />
              </span>
              <div className="min-w-0">
                <h1 className="lm-title text-sm sm:text-lg font-black uppercase break-words leading-tight">Attendance</h1>
                <p className="lm-eyebrow font-mono text-orange-300 break-words mt-1">
                  {roomName || 'Loading room…'}{room?.sectionPrefix ? ` • ${room.sectionPrefix}` : ''}
                </p>
              </div>
            </div>
          </div>
          <hr className="lm-divider -mx-4 sm:-mx-5 mt-4" />
        </div>
      </header>

      <main className="relative z-10 w-full max-w-6xl mx-auto my-5 sm:my-6 flex-grow min-w-0">
        <section className="lm-card p-4 sm:p-6 space-y-5 min-w-0">
          {error ? (
            <div role="alert" className="rounded-xl border border-red-500/40 bg-red-950/60 px-3 py-2.5">
              <p className="text-xs font-semibold text-red-200 break-words">{error}</p>
              <button type="button" onClick={() => goBack()} className="lm-btn-ghost mt-3 inline-flex text-xs">Back to room</button>
            </div>
          ) : (
            <AttendancePanel
              variant="page"
              roomType={roomType}
              roomId={roomId}
              roomName={roomName}
              sectionPrefix={room?.sectionPrefix}
              isStaff={isStaff}
              isTeacherOrAdmin={isTeacherOrAdmin}
              categoryOptions={categoryOptions}
              showToast={showToast}
              onClose={() => {}}
            />
          )}
        </section>
      </main>
    </div>
  );
};

export default AttendancePage;
