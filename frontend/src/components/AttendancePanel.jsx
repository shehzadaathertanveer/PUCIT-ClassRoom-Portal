import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  ArrowDownTrayIcon,
  ArrowPathIcon,
  CalendarDaysIcon,
  CheckIcon,
  LockClosedIcon,
  PencilSquareIcon,
  TrashIcon,
  XMarkIcon,
} from '@heroicons/react/24/outline';
import API from '../api/axios';
import { AttendanceBodySkeleton, ListModalSkeleton } from './LoadingScreen';
import {
  buildXlsxWorkbook,
  computeXlsxWidths,
  estimateTextRowHeight,
  downloadXlsx,
} from '../utils/xlsxExport';

const DAY_NAMES = ['Sunday','Monday','Tuesday','Wednesday','Thursday','Friday','Saturday'];

function todayKey() {
  const d = new Date();
  const p = (n) => String(n).padStart(2,'0');
  return `${d.getFullYear()}-${p(d.getMonth()+1)}-${p(d.getDate())}`;
}

function formatDateDDMM(iso) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(iso || '').trim());
  return m ? `${m[3]}/${m[2]}` : String(iso || '');
}

function formatDateDDMMYYYY(iso) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(iso || '').trim());
  return m ? `${m[3]}/${m[2]}/${m[1]}` : String(iso || '');
}

function DateInputDDMMYYYY({ value, onChange, disabled = false, ariaLabel = 'Date', title = '' }) {
  const inputRef = useRef(null);

  const openPicker = () => {
    if (disabled) return;
    try {
      inputRef.current?.showPicker?.();
    } catch {
      // Fallback: overlaid native input handles tap/click directly
    }
  };

  return (
    <div
      title={title}
      onClick={openPicker}
      className={`relative inline-flex items-center justify-between gap-2.5 rounded-xl border px-3 py-2 font-mono text-sm font-bold transition-colors select-none ${
        disabled
          ? 'border-white/10 bg-[#080c12] text-slate-300 opacity-75 cursor-default'
          : 'border-white/15 bg-[#080c12] text-slate-100 hover:border-cyan-400/50 focus-within:border-cyan-400/75 focus-within:ring-2 focus-within:ring-cyan-400/20 cursor-pointer'
      }`}
    >
      <CalendarDaysIcon className="w-4 h-4 text-cyan-300 shrink-0 pointer-events-none" />
      <span className="tabular-nums tracking-wide">{formatDateDDMMYYYY(value) || 'DD/MM/YYYY'}</span>
      <input
        ref={inputRef}
        type="date"
        aria-label={ariaLabel}
        value={value || ''}
        disabled={disabled}
        onChange={(e) => {
          if (e.target.value) onChange(e.target.value);
        }}
        className="absolute inset-0 h-full w-full opacity-0 cursor-pointer disabled:cursor-not-allowed"
      />
    </div>
  );
}

export default function AttendancePanel({
  roomType, // 'CLASSROOM' | 'LABROOM'
  roomId,
  roomName,
  sectionPrefix,
  isStaff,
  isTeacherOrAdmin,
  categoryOptions = [], // [{key,label}]
  showToast,
  onClose,
  // 'modal' keeps the floating sheet used by the settings tab; 'page' renders
  // only the content so the caller can wrap it in a full page shell, the same
  // way the marksheet page does.
  variant = 'modal',
}) {
  const [mode, setMode] = useState('menu'); // menu | mark | dates | viewDate | full | my
  const [loading, setLoading] = useState(false);
  const [date, setDate] = useState(todayKey());
  const [sheet, setSheet] = useState(null); // {date, records, exists, canEdit, source}
  const [dates, setDates] = useState([]);
  const [full, setFull] = useState(null);
  const [my, setMy] = useState(null);
  const [editEnabled, setEditEnabled] = useState(false);
  // IDs of the students who were A when Save was pressed. The popup shows only
  // these rows; their live status comes from `sheet`, so an A/P fix in the
  // popup is also what gets sent to the server.
  const [confirmAbsentees, setConfirmAbsentees] = useState(null);
  const [saving, setSaving] = useState(false);
  const [config, setConfig] = useState({ autoEnabled: false, dayOfWeek: 1, categoryKey: '', categoryLabel: '', defaultStatus: 'A' });
  // Baseline of the loaded sheet, used to warn before losing unsaved edits.
  const [sheetBaseline, setSheetBaseline] = useState(null);
  const [pendingSheetDate, setPendingSheetDate] = useState('');
  const [dateChange, setDateChange] = useState(null); // { next }
  const [dateMove, setDateMove] = useState(null); // { from, to }
  const [movingDate, setMovingDate] = useState(false);
  const [pendingDelete, setPendingDelete] = useState(null); // { date, origin }
  const [deleting, setDeleting] = useState(false);
  const [configSaving, setConfigSaving] = useState(false);
  // The menu renders before the config request lands, so without this flag the
  // Auto Attendance chip reads "Off" for a moment even when it is on.
  const [configLoaded, setConfigLoaded] = useState(false);
  // Full sheet editing (teacher/admin only): draft statuses keyed by date -> studentId
  const [fullEditEnabled, setFullEditEnabled] = useState(false);
  const [fullDraft, setFullDraft] = useState(null);

  const base = `/attendance/${roomType}/${roomId}`;

  const loadConfig = async () => {
    if (!isStaff) { setConfigLoaded(true); return; }
    try {
      const res = await API.get(`${base}/config`);
      setConfig((c) => ({ ...c, ...(res.data?.data?.config || {}) }));
    } catch { /* ignore */ }
    finally { setConfigLoaded(true); }
  };

  useEffect(() => { loadConfig(); }, [roomId, roomType]); // eslint-disable-line

  const loadDates = async ({ silent = false } = {}) => {
    if (!silent) setLoading(true);
    try {
      const res = await API.get(`${base}/dates`);
      setDates(res.data?.data?.dates || []);
    } catch (e) {
      if (!silent) showToast(e.response?.data?.message || 'Failed to load dates', 'error');
    } finally {
      if (!silent) setLoading(false);
    }
  };

  const loadSheet = async (d, forEdit = false) => {
    setLoading(true);
    try {
      const res = await API.get(`${base}/sheet`, { params: { date: d } });
      const data = res.data?.data;
      setSheet(data);
      setSheetBaseline((data?.records || []).map((r) => ({ id: String(r.student?._id || r.student), status: r.status })));
      setPendingSheetDate(data?.date || d);
      setDate(d);
      setEditEnabled(Boolean(forEdit && data?.canEdit && !data?.exists));
      setMode('viewDate');
    } catch (e) { showToast(e.response?.data?.message || 'Failed to load attendance', 'error'); }
    finally { setLoading(false); }
  };

  const loadFull = async () => {
    setLoading(true);
    try {
      const res = await API.get(`${base}/full`);
      setFull(res.data?.data || null);
      setFullEditEnabled(false);
      setFullDraft(null);
      setMode('full');
    } catch (e) { showToast(e.response?.data?.message || 'Failed to load full attendance', 'error'); }
    finally { setLoading(false); }
  };

  // The configured default only applies where no saved status exists. It never
  // rewrites an existing A/P record.
  const sheetDefault = sheet?.defaultStatus || config.defaultStatus || 'A';
  const fullDefault = full?.defaultStatus || config.defaultStatus || 'A';

  const marksDirty = useMemo(() => {
    if (!editEnabled || !sheet || !sheetBaseline) return false;
    const before = new Map(sheetBaseline.map((r) => [r.id, r.status]));
    return sheet.records.some((r) => (before.get(String(r.student?._id || r.student)) || sheetDefault) !== r.status);
  }, [editEnabled, sheet, sheetBaseline, sheetDefault]);

  const dateDirty = Boolean(editEnabled && sheet?.exists && pendingSheetDate && pendingSheetDate !== sheet.date);
  const sheetDirty = marksDirty || dateDirty;

  // On an existing saved sheet in edit mode, changing the date prepares a
  // date move (keeping all records intact) instead of switching to an empty sheet.
  // On a brand-new sheet, changing the date opens that date.
  const requestDateChange = (next) => {
    if (!next) return;
    if (sheet?.exists && editEnabled) {
      setPendingSheetDate(next);
      return;
    }
    if (next === sheet?.date) return;
    if (marksDirty) { setDateChange({ next }); return; }
    loadSheet(next, !sheet?.exists);
  };

  const confirmDateChange = () => {
    if (!dateChange) return;
    const next = dateChange.next;
    setDateChange(null);
    setConfirmAbsentees(null);
    loadSheet(next, !sheet?.exists);
  };

  const cancelSheetEdit = () => {
    if (!sheet) return;
    if (sheetBaseline) {
      const before = new Map(sheetBaseline.map((r) => [r.id, r.status]));
      setSheet((prev) => prev ? {
        ...prev,
        records: prev.records.map((r) => ({
          ...r,
          status: before.get(String(r.student?._id || r.student)) || r.status,
        })),
      } : prev);
    }
    setPendingSheetDate(sheet.date);
    setEditEnabled(false);
    setConfirmAbsentees(null);
  };

  // --- Full sheet editing (teacher/admin) ---
  const startFullEdit = () => {
    if (!full) return;
    const draft = {};
    full.dates.forEach((d) => { draft[d] = {}; });
    full.rows.forEach((r) => {
      const sid = String(r.student?._id || r.student);
      full.dates.forEach((d) => { draft[d][sid] = r.statuses[d] || fullDefault; });
    });
    setFullDraft(draft);
    setFullEditEnabled(true);
  };

  const cancelFullEdit = () => {
    setFullEditEnabled(false);
    setFullDraft(null);
    // A save loop can fail midway (some dates already written), so reload
    // from the server instead of keeping possibly-stale local statuses.
    loadFull();
  };

  const toggleFullCell = (d, sid) => {
    if (!fullEditEnabled) return;
    setFullDraft((prev) => ({ ...prev, [d]: { ...prev[d], [sid]: prev[d][sid] === 'P' ? 'A' : 'P' } }));
  };

  const fullChangedDates = useMemo(() => {
    if (!fullEditEnabled || !fullDraft || !full) return [];
    return full.dates.filter((d) => full.rows.some((r) => {
      const sid = String(r.student?._id || r.student);
      return (r.statuses[d] || fullDefault) !== (fullDraft[d]?.[sid] || fullDefault);
    }));
  }, [fullEditEnabled, fullDraft, full, fullDefault]);

  const saveFull = async () => {
    if (!full || fullChangedDates.length === 0) return;
    setSaving(true);
    try {
      for (const d of fullChangedDates) {
        const records = full.rows.map((r) => {
          const sid = String(r.student?._id || r.student);
          return { studentId: sid, status: fullDraft[d][sid] === 'P' ? 'P' : 'A' };
        });
        // eslint-disable-next-line no-await-in-loop
        await API.post(`${base}/manual`, { date: d, records });
      }
      showToast(`Attendance updated for ${fullChangedDates.length} date${fullChangedDates.length > 1 ? 's' : ''}`);
      setFullEditEnabled(false);
      setFullDraft(null);
      await loadFull();
    } catch (e) { showToast(e.response?.data?.message || 'Failed to save attendance', 'error'); }
    finally { setSaving(false); }
  };

  const loadMy = async () => {
    setLoading(true);
    try {
      const res = await API.get(`${base}/me`);
      setMy(res.data?.data || null);
      setMode('my');
    } catch (e) { showToast(e.response?.data?.message || 'Failed to load your attendance', 'error'); }
    finally { setLoading(false); }
  };

  // Students land straight on their own record: dates + percentage.
  useEffect(() => { if (!isStaff) loadMy(); }, []); // eslint-disable-line

  const startMark = async () => {
    if (!date) { showToast('Pick a date first', 'error'); return; }
    await loadSheet(date, true);
  };

  const setRecordStatus = (studentId, status) => {
    if (!editEnabled) return;
    const next = status === 'P' ? 'P' : 'A';
    setSheet((prev) => {
      if (!prev) return prev;
      return {
        ...prev,
        records: prev.records.map((r) => {
          const id = String(r.student?._id || r.student);
          return id === String(studentId) ? { ...r, status: next } : r;
        }),
      };
    });
  };

  const toggleStatus = (studentId) => {
    const current = sheet?.records?.find((r) => String(r.student?._id || r.student) === String(studentId));
    setRecordStatus(studentId, current?.status === 'P' ? 'A' : 'P');
  };

  // One source of truth for both the sheet and the confirm popup: only the
  // students who were absent when Save was pressed are listed there, and their
  // current A/P comes straight from `sheet` after any in-popup fix.
  const confirmedRows = useMemo(() => {
    if (!confirmAbsentees || !sheet) return [];
    const ids = new Set(confirmAbsentees.map(String));
    return sheet.records.filter((r) => ids.has(String(r.student?._id || r.student)));
  }, [confirmAbsentees, sheet]);

  const saveDateOnlyMove = async () => {
    if (!sheet || !pendingSheetDate || pendingSheetDate === sheet.date) return;
    setSaving(true);
    try {
      const res = await API.post(`${base}/move-date`, { from: sheet.date, to: pendingSheetDate });
      showToast(res.data?.message || 'Attendance date updated');
      setEditEnabled(false);
      await loadSheet(pendingSheetDate, false);
      loadDates({ silent: true });
    } catch (e) {
      showToast(e.response?.data?.message || 'Failed to change attendance date', 'error');
    } finally {
      setSaving(false);
    }
  };

  const handleSaveClick = () => {
    if (!sheet) return;
    if (!marksDirty && dateDirty) {
      saveDateOnlyMove();
      return;
    }
    setConfirmAbsentees(sheet.records.filter((r) => r.status !== 'P').map((r) => String(r.student?._id || r.student)));
  };

  const confirmSave = async () => {
    if (!sheet) return;
    setSaving(true);
    try {
      let targetDate = sheet.date;
      if (dateDirty && pendingSheetDate && pendingSheetDate !== sheet.date) {
        await API.post(`${base}/move-date`, { from: sheet.date, to: pendingSheetDate });
        targetDate = pendingSheetDate;
      }
      const payload = {
        date: targetDate,
        records: sheet.records.map((r) => ({ studentId: r.student?._id || r.student, status: r.status === 'P' ? 'P' : 'A' })),
      };
      const res = await API.post(`${base}/manual`, payload);
      showToast(dateDirty ? 'Attendance date and marks updated' : (res.data?.message || 'Attendance saved'));
      setConfirmAbsentees(null);
      setEditEnabled(false);
      await loadSheet(targetDate, false);
      loadDates({ silent: true });
    } catch (e) { showToast(e.response?.data?.message || 'Failed to save attendance', 'error'); }
    finally { setSaving(false); }
  };

  const persistConfig = async (next, silent = false) => {
    setConfigSaving(true);
    const payload = { ...next };
    const opt = categoryOptions.find((c) => c.key === next.categoryKey);
    payload.categoryLabel = opt ? opt.label : (next.categoryLabel || '');
    try {
      const res = await API.put(`${base}/config`, payload);
      setConfig((c) => ({ ...c, ...(res.data?.data?.config || payload) }));
      if (!silent) showToast(res.data?.message || 'Settings saved');
      return true;
    } catch (e) {
      showToast(e.response?.data?.message || 'Failed to save settings', 'error');
      return false;
    } finally { setConfigSaving(false); }
  };

  const saveConfig = () => persistConfig(config);

  // A single click changes the default for new sheets and persists it. The
  // optimistic value is rolled back if the server rejects the change.
  const changeDefaultStatus = async (next) => {
    if (next === config.defaultStatus) return;
    const previous = config;
    setConfig((c) => ({ ...c, defaultStatus: next }));
    if (!isTeacherOrAdmin) return;
    const ok = await persistConfig({ ...previous, defaultStatus: next }, true);
    if (ok) showToast(`New sheets now default to ${next === 'P' ? 'Present' : 'Absent'}`);
    else setConfig(previous);
  };

  const submitDateMove = async () => {
    if (!dateMove) return;
    if (!dateMove.to) { showToast('Choose the corrected date first', 'error'); return; }
    if (dateMove.to === dateMove.from) { setDateMove(null); return; }
    setMovingDate(true);
    try {
      const res = await API.post(`${base}/move-date`, { from: dateMove.from, to: dateMove.to });
      showToast(res.data?.message || 'Attendance date updated');
      setDateMove(null);
      await loadFull();
    } catch (e) { showToast(e.response?.data?.message || 'Failed to change attendance date', 'error'); }
    finally { setMovingDate(false); }
  };

  const confirmDelete = async () => {
    if (!pendingDelete) return;
    const { date: deleteDate, origin } = pendingDelete;
    setDeleting(true);
    try {
      const res = await API.delete(`${base}/sheet`, { params: { date: deleteDate } });
      showToast(res.data?.message || `Attendance for ${formatDateDDMMYYYY(deleteDate)} deleted`);
      setPendingDelete(null);
      setEditEnabled(false);
      setConfirmAbsentees(null);
      if (origin === 'full') {
        await loadFull();
      } else if (origin === 'viewDate') {
        setSheet((prev) => (prev && prev.date === deleteDate ? null : prev));
        await loadDates({ silent: true });
        setMode('dates');
      } else {
        if (sheet?.date === deleteDate) setSheet(null);
        await loadDates({ silent: true });
      }
    } catch (e) {
      showToast(e.response?.data?.message || 'Failed to delete attendance', 'error');
    } finally {
      setDeleting(false);
    }
  };

  const exportDay = () => {
    if (!sheet) return;
    const records = sheet.records || [];
    const getId = (student) => student?.rollNo || student?.registrationNo || '';
    const { roll: rollWidth, nameHalf, nameTotal } = computeXlsxWidths(
      records.map((r) => r.student || {}),
      getId
    );
    const headerCells = [
      { value: '#', style: 'header' },
      { value: 'Roll No', style: 'header' },
      { value: 'Student Name', style: 'header', colSpan: 2 },
      { value: 'Status', style: 'header' },
    ];
    const rows = [
      [{ value: `Attendance - ${roomName || ''}`, style: 'legend', colSpan: 5 }],
      [{ value: `Date: ${formatDateDDMMYYYY(sheet.date)} · Section: ${sectionPrefix || ''}`, style: 'legend', colSpan: 5 }],
      null,
      headerCells,
      ...records.map((r, i) => ({
        cells: [
          { value: i + 1, style: 'center' },
          { value: r.student?.rollNo || r.student?.registrationNo || '', style: 'text' },
          { value: r.student?.name || '', style: 'name', colSpan: 2 },
          { value: r.status === 'P' ? 'Present' : 'Absent', style: 'center' },
        ],
        height: estimateTextRowHeight(r.student?.name || '', nameTotal),
      })),
    ];
    const present = records.filter((r) => r.status === 'P').length;
    rows.push(null);
    rows.push([{
      value: `Present: ${present} · Absent: ${records.length - present} · Total: ${records.length}`,
      style: 'legend',
      colSpan: 5,
    }]);
    const workbook = buildXlsxWorkbook({
      sheetName: `Attendance ${formatDateDDMMYYYY(sheet.date)}`,
      columns: [
        { width: 5 },
        { width: rollWidth },
        { width: nameHalf },
        { width: nameHalf },
        { width: 12 },
      ],
      rows,
    });
    downloadXlsx(`attendance_${sectionPrefix || roomType}_${formatDateDDMMYYYY(sheet.date).replace(/\//g, '-')}.xlsx`, workbook);
  };

  const exportFull = () => {
    if (!full) return;
    const getId = (student) => student?.rollNo || student?.registrationNo || '';
    const { roll: rollWidth, nameHalf, nameTotal } = computeXlsxWidths(
      full.rows.map((r) => r.student || {}),
      getId
    );
    const headerCells = [
      { value: '#', style: 'header' },
      { value: 'Roll No', style: 'header' },
      { value: 'Student Name', style: 'header', colSpan: 2 },
      ...full.dates.map((d) => ({ value: formatDateDDMMYYYY(d), style: 'header' })),
      { value: 'Present', style: 'header' },
      { value: 'Total', style: 'header' },
      { value: 'Percentage', style: 'header' },
    ];
    const totalColumns = headerCells.reduce((sum, c) => sum + (c.colSpan || 1), 0);
    const rows = [
      [{ value: `Full Attendance - ${roomName || ''} · Section: ${sectionPrefix || ''}`, style: 'legend', colSpan: totalColumns }],
      null,
      headerCells,
      ...full.rows.map((r, i) => {
        const sid = String(r.student?._id || r.student);
        // While editing, export the draft so unsaved toggles are included.
        const statuses = full.dates.map((d) => (
          fullEditEnabled && fullDraft ? (fullDraft[d]?.[sid] || fullDefault) : (r.statuses[d] || fullDefault)
        ));
        const present = statuses.filter((s) => s === 'P').length;
        const pct = full.dates.length ? ((present / full.dates.length) * 100).toFixed(2) : '0.00';
        return {
          cells: [
            { value: i + 1, style: 'center' },
            { value: r.student?.rollNo || r.student?.registrationNo || '', style: 'text' },
            { value: r.student?.name || '', style: 'name', colSpan: 2 },
            ...statuses.map((st) => ({ value: st, style: 'center' })),
            { value: present, style: 'center' },
            { value: full.dates.length, style: 'center' },
            { value: `${pct}%`, style: 'center' },
          ],
          height: estimateTextRowHeight(r.student?.name || '', nameTotal),
        };
      }),
    ];
    const workbook = buildXlsxWorkbook({
      sheetName: `Full Attendance ${sectionPrefix || roomType || ''}`,
      columns: [
        { width: 5 },
        { width: rollWidth },
        { width: nameHalf },
        { width: nameHalf },
        ...full.dates.map(() => ({ width: 11 })),
        { width: 9 },
        { width: 8 },
        { width: 11 },
      ],
      rows,
    });
    downloadXlsx(`attendance_full_${sectionPrefix || roomType}.xlsx`, workbook);
  };

  const exportMy = () => {
    if (!my) return;
    const rows = [
      [{ value: `My Attendance - ${roomName || ''}`, style: 'legend', colSpan: 2 }],
      null,
      [
        { value: 'Date', style: 'header' },
        { value: 'Status', style: 'header' },
      ],
      ...(my.records || []).map((r) => ({
        cells: [
          { value: formatDateDDMMYYYY(r.date), style: 'text' },
          { value: r.status === 'P' ? 'Present' : 'Absent', style: 'center' },
        ],
      })),
      null,
      [{
        value: `Present: ${my.present} · Total: ${my.total} · Percentage: ${my.percentage}%`,
        style: 'legend',
        colSpan: 2,
      }],
    ];
    const workbook = buildXlsxWorkbook({
      sheetName: `My Attendance ${sectionPrefix || roomType || ''}`,
      columns: [{ width: 14 }, { width: 12 }],
      rows,
    });
    downloadXlsx(`my_attendance_${sectionPrefix || roomType}.xlsx`, workbook);
  };

  const pctColor = (p) => p >= 75 ? 'text-emerald-300' : p >= 60 ? 'text-amber-300' : 'text-rose-300';

  // Page variant drops the floating chrome entirely so the caller can render
  // this inside a full page shell that mirrors the marksheet layout.
  const isPage = variant === 'page';

  return (
    <div className={isPage
      ? 'relative z-10 w-full min-w-0'
      : 'fixed inset-0 z-[80] flex items-center justify-center p-3 sm:p-4'}>
      {!isPage && <div className="absolute inset-0 bg-slate-950/70 backdrop-blur-sm" onClick={onClose} />}
      <div className={isPage
        ? 'w-full min-w-0'
        : 'relative w-full max-w-6xl max-h-[92vh] overflow-hidden rounded-3xl border border-white/10 bg-slate-900/95 shadow-2xl flex flex-col'}>
        {!isPage && (
          <div className="flex items-center justify-between gap-3 px-4 sm:px-6 py-4 border-b border-white/10">
            <div className="min-w-0">
              <p className="text-[10px] uppercase tracking-[0.25em] text-cyan-300 font-bold">Attendance</p>
              <h3 className="text-base sm:text-lg font-extrabold text-slate-100 truncate">{roomName} <span className="text-slate-400 font-mono text-sm">{sectionPrefix}</span></h3>
            </div>
            <button type="button" onClick={onClose} aria-label="Close" title="Close" className="inline-flex h-9 w-9 items-center justify-center rounded-xl text-slate-400 hover:text-slate-100 hover:bg-white/5"><XMarkIcon className="w-5 h-5" /></button>
          </div>
        )}

        <div className={isPage ? 'space-y-4' : 'flex-1 overflow-auto p-4 sm:p-6 space-y-4'}>
          {mode === 'menu' && (
            <div className={`grid grid-cols-1 gap-3 ${
              (isStaff ? 2 : 0) + 1 + (isTeacherOrAdmin ? 1 : 0) >= 4
                ? 'sm:grid-cols-2 lg:grid-cols-4'
                : (isStaff ? 2 : 0) + 1 === 3 ? 'sm:grid-cols-3' : ''
            }`}>
              {isStaff && (
                <button type="button" onClick={() => setMode('mark')} className="lm-card p-5 text-left hover:border-cyan-400/40 transition-colors">
                  <CalendarDaysIcon className="w-6 h-6 text-cyan-300 mb-2" />
                  <p className="font-bold text-slate-100">Mark Attendance</p>
                  <p className="text-xs text-slate-400 mt-1">Pick a date and mark present/absent.</p>
                </button>
              )}
              {isStaff && (
                <button type="button" onClick={async () => { await loadDates(); setMode('dates'); }} className="lm-card p-5 text-left hover:border-cyan-400/40 transition-colors">
                  <CheckIcon className="w-6 h-6 text-emerald-300 mb-2" />
                  <p className="font-bold text-slate-100">View Attendance by Date</p>
                  <p className="text-xs text-slate-400 mt-1">All marked dates with view &amp; download.</p>
                </button>
              )}
              <button type="button" onClick={isStaff ? loadFull : loadMy} className="lm-card p-5 text-left hover:border-cyan-400/40 transition-colors">
                <ArrowDownTrayIcon className="w-6 h-6 text-orange-300 mb-2" />
                <p className="font-bold text-slate-100">{isStaff ? 'Full Attendance Sheet' : 'My Attendance'}</p>
                <p className="text-xs text-slate-400 mt-1">{isStaff ? 'All dates with percentages. Export to Excel.' : 'Your attendance record and percentage.'}</p>
              </button>

              {isTeacherOrAdmin && (
                <button type="button" onClick={() => setMode('auto')} className="lm-card p-5 text-left hover:border-purple-400/40 transition-colors">
                  <div className="flex items-start justify-between gap-2">
                    <ArrowPathIcon className="w-6 h-6 text-purple-300" />
                    <span className={`lm-badge shrink-0 ${!configLoaded
                      ? 'border-white/10 text-slate-500'
                      : config.autoEnabled
                        ? 'border-emerald-400/40 bg-emerald-500/15 text-emerald-200'
                        : 'border-white/10 text-slate-400'}`}>
                      {!configLoaded ? '…' : config.autoEnabled ? 'Enabled' : 'Off'}
                    </span>
                  </div>
                  <p className="font-bold text-slate-100 mt-2">Auto Attendance Sync</p>
                  <p className="text-xs text-slate-400 mt-1">Reference activity + weekday. No marks that week = week skipped.</p>
                </button>
              )}
            </div>
          )}

          {mode === 'auto' && isTeacherOrAdmin && createPortal(
            <div className="fixed inset-0 z-[90] flex items-center justify-center p-4 bg-slate-950/70 backdrop-blur-sm">
              <div className="w-full max-w-xl max-h-[88vh] overflow-auto rounded-2xl border border-white/10 bg-slate-900 p-5 space-y-4 shadow-2xl">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <p className="text-[10px] uppercase tracking-[0.25em] text-purple-300 font-bold">Auto Attendance Sync</p>
                    <h4 className="text-base font-extrabold text-slate-100">Automatic weekly attendance</h4>
                  </div>
                  <button type="button" onClick={() => setMode('menu')} aria-label="Close" title="Close" className="shrink-0 inline-flex h-8 w-8 items-center justify-center rounded-lg text-slate-400 hover:text-slate-100 hover:bg-white/5">
                    <XMarkIcon className="w-5 h-5" />
                  </button>
                </div>

                <p className="text-xs text-slate-400 leading-relaxed">
                  Pick a reference activity and the weekday your class meets. When marks are uploaded for that
                  activity, attendance is written for that weekday's week. <span className="text-slate-300">No marks uploaded that week = the week is skipped</span> (no class held), so nothing is invented.
                </p>

                <div className="rounded-xl border border-white/10 bg-black/20 px-3 py-2.5 flex flex-wrap items-center justify-between gap-3">
                  <div className="min-w-0">
                    <p className="text-xs font-bold uppercase tracking-wider text-slate-300">Default for new sheets</p>
                    <p className="text-[11px] text-slate-500 mt-0.5">Legacy dates and saved A/P marks are never changed.</p>
                  </div>
                  <div className="inline-flex items-center gap-1 rounded-xl border border-white/10 bg-slate-950/50 p-1" role="group" aria-label="Default attendance status">
                    {[['A', 'Absent'], ['P', 'Present']].map(([value, label]) => (
                      <button
                        key={value}
                        type="button"
                        onClick={() => changeDefaultStatus(value)}
                        aria-pressed={config.defaultStatus === value}
                        title={`Make ${label} the default for new attendance sheets`}
                        className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-colors ${
                          config.defaultStatus === value
                            ? value === 'P'
                              ? 'bg-emerald-500/20 text-emerald-200 border border-emerald-400/40'
                              : 'bg-rose-500/20 text-rose-200 border border-rose-400/40'
                            : 'text-slate-400 hover:text-slate-100 hover:bg-white/5 border border-transparent'
                        }`}
                      >
                        {value} · {label}
                      </button>
                    ))}
                  </div>
                </div>

                <button
                  type="button"
                  role="switch"
                  aria-checked={!!config.autoEnabled}
                  onClick={() => setConfig((c) => ({ ...c, autoEnabled: !c.autoEnabled }))}
                  className="w-full flex items-center justify-between gap-3 rounded-xl border border-white/10 bg-black/20 px-3 py-2.5 text-left cursor-pointer"
                >
                  <span className="text-xs font-bold uppercase tracking-wider text-slate-300">Auto attendance</span>
                  <span className={`lm-chip shrink-0 ${config.autoEnabled ? 'lm-chip-active' : ''}`}>{config.autoEnabled ? 'On' : 'Off'}</span>
                </button>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <label className="text-xs text-slate-300 space-y-1">
                    <span className="block lm-eyebrow">Day of week</span>
                    <select className="lm-input w-full" value={config.dayOfWeek} onChange={(e) => setConfig((c) => ({ ...c, dayOfWeek: Number(e.target.value) }))}>
                      {DAY_NAMES.map((n, i) => (<option key={n} value={i}>{n}</option>))}
                    </select>
                  </label>
                  <label className="text-xs text-slate-300 space-y-1 sm:col-span-2">
                    <span className="block lm-eyebrow">Reference activity (marks source)</span>
                    <select className="lm-input w-full" value={config.categoryKey} onChange={(e) => setConfig((c) => ({ ...c, categoryKey: e.target.value }))}>
                      <option value="">Select activity...</option>
                      {categoryOptions.map((o) => (<option key={o.key} value={o.key}>{o.label}</option>))}
                    </select>
                  </label>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                  <span className="text-[11px] text-slate-500">
                    Currently: <span className={!configLoaded ? 'text-slate-400 font-bold' : config.autoEnabled ? 'text-emerald-300 font-bold' : 'text-slate-400 font-bold'}>{!configLoaded ? 'Loading…' : config.autoEnabled ? 'Enabled' : 'Disabled'}</span>
                    {configLoaded && config.autoEnabled && config.categoryKey ? ` · ${DAY_NAMES[config.dayOfWeek]}` : ''}
                  </span>
                  <div className="flex items-center gap-2">
                    <button type="button" onClick={() => setMode('menu')} className="lm-btn-ghost px-4 py-2 text-sm">Close</button>
                    <button type="button" onClick={saveConfig} disabled={configSaving || !configLoaded} className="lm-btn px-4 py-2 text-sm">
                      {!configLoaded ? 'Loading...' : configSaving ? 'Saving...' : 'Save Settings'}
                    </button>
                  </div>
                </div>
              </div>
            </div>,
            document.body,
          )}

          {mode === 'mark' && isStaff && (
            <div className="space-y-4">
              <button type="button" onClick={()=>setMode('menu')} className="text-xs text-cyan-300 hover:underline">&larr; Back</button>
              <div className="flex flex-wrap items-end gap-3">
                <div className="text-xs text-slate-300 space-y-1">
                  <span className="block font-bold uppercase tracking-wider">Attendance date (DD/MM/YYYY)</span>
                  <DateInputDDMMYYYY value={date} onChange={setDate} ariaLabel="Attendance date" />
                </div>
                <button type="button" onClick={startMark} className="lm-btn px-4 py-2.5 text-sm">Open Sheet</button>
              </div>
              <div className="lm-inset rounded-xl p-3 flex flex-wrap items-center justify-between gap-3">
                <div className="min-w-0">
                  <p className="text-xs font-bold uppercase tracking-wider text-slate-300">Default status on new sheets</p>
                  <p className="text-[11px] text-slate-500 mt-0.5">Saved sheets keep their existing marks.</p>
                </div>
                {isTeacherOrAdmin ? (
                  <div className="inline-flex items-center gap-1 rounded-xl border border-white/10 bg-slate-950/50 p-1" role="group" aria-label="Default attendance status">
                    {[['A', 'Absent'], ['P', 'Present']].map(([value, label]) => (
                      <button
                        key={value}
                        type="button"
                        onClick={() => changeDefaultStatus(value)}
                        aria-pressed={config.defaultStatus === value}
                        className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-colors ${
                          config.defaultStatus === value
                            ? value === 'P' ? 'bg-emerald-500/20 text-emerald-200 border border-emerald-400/40'
                              : 'bg-rose-500/20 text-rose-200 border border-rose-400/40'
                            : 'text-slate-400 hover:text-slate-100 hover:bg-white/5 border border-transparent'
                        }`}
                      >
                        {value} · {label}
                      </button>
                    ))}
                  </div>
                ) : (
                  <span className="lm-badge border-white/10 text-slate-300"><LockClosedIcon className="w-3.5 h-3.5" />{config.defaultStatus === 'P' ? 'Present' : 'Absent'} by default</span>
                )}
              </div>
              <p className="text-xs text-slate-400">New dates start as <span className="font-bold text-slate-200">{config.defaultStatus === 'P' ? 'Present (P)' : 'Absent (A)'}</span>. Tap a cell to toggle. You'll confirm absentees before saving.</p>
            </div>
          )}

          {mode === 'dates' && isStaff && (
            <div className="space-y-3">
              <button type="button" onClick={()=>setMode('menu')} className="text-xs text-cyan-300 hover:underline">&larr; Back</button>
              <h4 className="font-bold text-slate-100">Attendance Dates</h4>
              {loading ? <ListModalSkeleton rows={4} showActions={false} status="Loading attendance dates…" /> : dates.length === 0 ? (
                <p className="text-sm text-slate-400">No attendance marked yet.</p>
              ) : (
                <div className="space-y-2">
                  {dates.map((d) => (
                    <div key={d.date} className="lm-inset p-3 rounded-xl flex items-center justify-between gap-3">
                      <div className="min-w-0">
                        <p className="font-mono text-sm font-bold text-slate-100">{formatDateDDMMYYYY(d.date)}</p>
                        <p className="text-[10px] text-slate-400 uppercase tracking-wider">{d.source}{d.by ? ` · ${d.by}` : ''}</p>
                      </div>
                      <div className="flex shrink-0 items-center gap-2">
                        <button type="button" onClick={() => loadSheet(d.date, false)} className="lm-btn-ghost px-3 py-1.5 text-xs border-cyan-400/30 text-cyan-200">View</button>
                        {isTeacherOrAdmin && (
                          <button
                            type="button"
                            onClick={() => setPendingDelete({ date: d.date, origin: 'dates' })}
                            className="lm-btn-ghost px-3 py-1.5 text-xs border-rose-400/30 text-rose-200"
                            title={`Delete attendance for ${formatDateDDMMYYYY(d.date)}`}
                          >
                            <TrashIcon className="w-4 h-4" />Delete
                          </button>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {mode === 'viewDate' && sheet && (
            <div className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <button type="button" onClick={()=>setMode(isStaff ? 'dates' : 'menu')} className="text-xs text-cyan-300 hover:underline">&larr; Back</button>
                  {isStaff ? (
                    <DateInputDDMMYYYY
                      value={sheet.exists && editEnabled ? (pendingSheetDate || sheet.date) : sheet.date}
                      disabled={!editEnabled}
                      ariaLabel="Attendance date"
                      title={editEnabled ? (sheet.exists ? 'Move this sheet to a corrected date' : 'Change attendance date') : 'Enable Edit to change the date'}
                      onChange={requestDateChange}
                    />
                  ) : (
                    <span className="text-sm font-bold text-slate-100 font-mono">{formatDateDDMMYYYY(sheet.date)}</span>
                  )}
                  <span className="lm-badge border-white/10 text-slate-300">{sheet.source}</span>
                  {dateDirty && (
                    <span className="lm-badge border-cyan-400/40 bg-cyan-500/15 text-cyan-200 font-mono">
                      {formatDateDDMMYYYY(sheet.date)} → {formatDateDDMMYYYY(pendingSheetDate)}
                    </span>
                  )}
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  {isStaff && (
                    <button type="button" onClick={exportDay} className="lm-btn-ghost px-3 py-1.5 text-xs"><ArrowDownTrayIcon className="w-4 h-4" />Export Excel</button>
                  )}
                  {(sheet.canDelete ?? isTeacherOrAdmin) && sheet.exists && !editEnabled && (
                    <button
                      type="button"
                      onClick={() => setPendingDelete({ date: sheet.date, origin: 'viewDate' })}
                      className="lm-btn-ghost px-3 py-1.5 text-xs border-rose-400/30 text-rose-200"
                      title={`Delete attendance for ${formatDateDDMMYYYY(sheet.date)}`}
                    >
                      <TrashIcon className="w-4 h-4" />Delete
                    </button>
                  )}
                  {!sheet.canEdit && !editEnabled && (
                    <span className="lm-badge border-white/10 text-slate-400"><LockClosedIcon className="w-3.5 h-3.5" />Read-only</span>
                  )}
                  {sheet.canEdit && !editEnabled && (
                    <button type="button" onClick={() => { setPendingSheetDate(sheet.date); setEditEnabled(true); }} className="lm-btn-ghost px-3 py-1.5 text-xs border-amber-400/30 text-amber-200"><PencilSquareIcon className="w-4 h-4" />Enable Edit</button>
                  )}
                  {editEnabled && (
                    <>
                      {sheetDirty && <span className="lm-badge border-amber-400/40 bg-amber-500/10 text-amber-200">Unsaved changes</span>}
                      {sheet.exists && (
                        <button type="button" onClick={cancelSheetEdit} disabled={saving} className="lm-btn-ghost px-3 py-1.5 text-xs">Cancel</button>
                      )}
                      <button type="button" onClick={handleSaveClick} disabled={saving} className="lm-btn px-3 py-1.5 text-xs">
                        {saving ? 'Saving...' : 'Save Attendance'}
                      </button>
                    </>
                  )}
                </div>
              </div>
              {sheet.isAutoLocked && <p className="text-[11px] text-amber-300">Auto attendance is read-only for TAs. Teacher/Admin can enable editing.</p>}
              {loading ? <AttendanceBodySkeleton rows={6} status="Loading attendance sheet…" /> : (
                <div className="lm-scroll-x rounded-2xl border border-white/[0.06] shadow-chrome">
                  <table className="lm-table keep-roll att-tight">
                    <thead>
                      <tr>
                        {/* Short header: the roll number column is pinned on a
                            phone, so its width is the width of the frozen
                            strip - every extra letter eats the screen. */}
                        <th>Roll No</th>
                        <th>Student Name</th>
                        <th className="text-center">Status (A / P)</th>
                      </tr>
                    </thead>
                    <tbody>
                      {sheet.records.map((r) => {
                        const id = String(r.student?._id || r.student);
                        const present = r.status === 'P';
                        return (
                          <tr key={id}>
                            <td className="font-mono text-orange-300 font-bold whitespace-nowrap">{r.student?.rollNo || r.student?.registrationNo || '-'}</td>
                            <td className="text-slate-100 font-medium whitespace-nowrap">{r.student?.name || '-'}</td>
                            <td className="text-center">
                              <button
                                type="button"
                                onClick={() => toggleStatus(id)}
                                disabled={!editEnabled}
                                className={`inline-flex items-center justify-center w-10 h-10 rounded-xl font-extrabold text-sm border transition-all ${
                                  present
                                    ? 'bg-emerald-500/20 border-emerald-400/60 text-emerald-200 shadow-[0_0_12px_rgba(52,211,153,0.45)]'
                                    : 'bg-rose-500/15 border-rose-400/60 text-rose-200 shadow-[0_0_12px_rgba(251,113,133,0.40)]'
                                } ${editEnabled ? 'cursor-pointer hover:scale-110 active:scale-95' : 'cursor-default'}`}
                                title={editEnabled ? 'Toggle attendance' : (present ? 'Present' : 'Absent')}
                              >
                                {present ? 'P' : 'A'}
                              </button>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
              <div className="flex flex-wrap gap-3 text-xs text-slate-300">
                <span className="text-emerald-300 font-bold">Present: {sheet.records.filter(r=>r.status==='P').length}</span>
                <span className="text-rose-300 font-bold">Absent: {sheet.records.filter(r=>r.status!=='P').length}</span>
                <span>Total: {sheet.records.length}</span>
              </div>
            </div>
          )}

          {mode === 'full' && full && (
            <div className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 flex-wrap">
                  <button type="button" onClick={()=>setMode('menu')} className="text-xs text-cyan-300 hover:underline">&larr; Back</button>
                  {fullEditEnabled ? (
                    <span className="lm-badge border-amber-400/40 bg-amber-500/15 text-amber-200">
                      Editing · {fullChangedDates.length} date{fullChangedDates.length === 1 ? '' : 's'} changed
                    </span>
                  ) : (
                    <span className="lm-badge border-white/10 text-slate-400"><LockClosedIcon className="w-3.5 h-3.5" />Read-only</span>
                  )}
                  <span className="lm-badge border-white/10 text-slate-400">Default: {fullDefault === 'P' ? 'P' : 'A'}</span>
                </div>
                <div className="flex items-center gap-2 flex-wrap">
                  {full.canEditAuto && !fullEditEnabled && (
                    <button type="button" onClick={startFullEdit} className="lm-btn-ghost px-3 py-1.5 text-xs border-amber-400/30 text-amber-200"><PencilSquareIcon className="w-4 h-4" />Enable Edit</button>
                  )}
                  {fullEditEnabled && (
                    <>
                      <button type="button" onClick={cancelFullEdit} className="lm-btn-ghost px-3 py-1.5 text-xs">Cancel</button>
                      <button type="button" onClick={saveFull} disabled={saving || fullChangedDates.length === 0} className="lm-btn px-3 py-1.5 text-xs disabled:opacity-50">
                        {saving ? 'Saving...' : `Save${fullChangedDates.length ? ` (${fullChangedDates.length})` : ''}`}
                      </button>
                    </>
                  )}
                  <button type="button" onClick={exportFull} className="lm-btn-ghost px-3 py-1.5 text-xs"><ArrowDownTrayIcon className="w-4 h-4" />Export Excel</button>
                </div>
              </div>
              {loading ? <AttendanceBodySkeleton rows={6} status="Loading attendance summary…" /> : full.dates.length === 0 ? (
                <p className="text-sm text-slate-400">No attendance marked yet.</p>
              ) : (
                <div className="lm-scroll-x rounded-2xl border border-white/[0.06] shadow-chrome">
                  <table className="lm-table keep-roll att-tight">
                    <thead>
                      <tr>
                        {/* Same short header as the date sheet: this column is
                            the frozen strip on a phone. */}
                        <th>Roll No</th>
                        <th>Student Name</th>
                        {full.dates.map((d) => (
                          <th key={d} className="text-center font-mono normal-case tracking-normal" title={formatDateDDMMYYYY(d)}>
                            <span className="inline-flex items-center gap-1">
                              {formatDateDDMM(d)}
                              {fullEditEnabled && (
                                <button
                                  type="button"
                                  onClick={() => setDateMove({ from: d, to: d })}
                                  disabled={fullChangedDates.length > 0 || movingDate}
                                  title={fullChangedDates.length > 0 ? 'Save or cancel cell edits before changing a date' : 'Correct this attendance date'}
                                  aria-label={`Change attendance date ${formatDateDDMMYYYY(d)}`}
                                  className="inline-flex h-5 w-5 items-center justify-center rounded-md text-amber-300 hover:bg-amber-300/10 disabled:opacity-30 disabled:cursor-not-allowed"
                                >
                                  <PencilSquareIcon className="w-3 h-3" />
                                </button>
                              )}
                              {full.canEditAuto && !fullEditEnabled && (
                                <button
                                  type="button"
                                  onClick={() => setPendingDelete({ date: d, origin: 'full' })}
                                  title={`Delete attendance for ${formatDateDDMMYYYY(d)}`}
                                  aria-label={`Delete attendance for ${formatDateDDMMYYYY(d)}`}
                                  className="inline-flex h-5 w-5 items-center justify-center rounded-md text-rose-300 hover:bg-rose-300/10"
                                >
                                  <TrashIcon className="w-3 h-3" />
                                </button>
                              )}
                            </span>
                          </th>
                        ))}
                        <th className="text-center">%</th>
                      </tr>
                    </thead>
                    <tbody>
                      {full.rows.map((r) => {
                        const sid = String(r.student?._id || r.student);
                        // In edit mode the percentage previews the draft so the
                        // teacher sees the impact before saving.
                        let presentCount = 0;
                        full.dates.forEach((d) => {
                          const st = fullEditEnabled && fullDraft ? (fullDraft[d]?.[sid] || fullDefault) : (r.statuses[d] || fullDefault);
                          if (st === 'P') presentCount++;
                        });
                        const livePct = full.dates.length ? Number(((presentCount / full.dates.length) * 100).toFixed(2)) : 0;
                        return (
                          <tr key={sid}>
                            <td className="font-mono text-orange-300 font-bold whitespace-nowrap">{r.student?.rollNo || r.student?.registrationNo || '-'}</td>
                            <td className="text-slate-100 font-medium whitespace-nowrap">{r.student?.name || '-'}</td>
                            {full.dates.map((d) => {
                              const orig = r.statuses[d] || fullDefault;
                              const st = fullEditEnabled && fullDraft ? (fullDraft[d]?.[sid] || fullDefault) : orig;
                              const p = st === 'P';
                              const changed = fullEditEnabled && fullDraft && orig !== st;
                              return (
                                <td key={d} className="text-center">
                                  {fullEditEnabled && fullDraft ? (
                                    <button
                                      type="button"
                                      onClick={() => toggleFullCell(d, sid)}
                                      className={`inline-flex items-center justify-center w-8 h-8 rounded-lg font-extrabold text-xs border transition-all cursor-pointer hover:scale-110 active:scale-95 ${
                                        p
                                          ? 'bg-emerald-500/20 border-emerald-400/60 text-emerald-200 shadow-[0_0_10px_rgba(52,211,153,0.40)]'
                                          : 'bg-rose-500/15 border-rose-400/60 text-rose-200 shadow-[0_0_10px_rgba(251,113,133,0.35)]'
                                      } ${changed ? 'ring-2 ring-amber-300/70' : ''}`}
                                      title={changed ? 'Unsaved change - click to revert' : (p ? 'Present' : 'Absent')}
                                    >
                                      {p ? 'P' : 'A'}
                                    </button>
                                  ) : (
                                    <span className={`font-bold ${p ? 'text-emerald-300' : 'text-rose-300'}`}>{p ? 'P' : 'A'}</span>
                                  )}
                                </td>
                              );
                            })}
                            <td className={`text-center font-mono font-bold ${pctColor(livePct)}`}>{livePct}%</td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}

          {mode === 'my' && my && (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <button type="button" onClick={()=>setMode('menu')} className="text-xs text-cyan-300 hover:underline">&larr; Back</button>
                <button type="button" onClick={exportMy} className="lm-btn-ghost px-3 py-1.5 text-xs"><ArrowDownTrayIcon className="w-4 h-4" />Export Excel</button>
              </div>
              {my.records.length === 0 ? <p className="text-sm text-slate-400">No attendance marked yet.</p> : (
                <div className="lm-scroll-x rounded-2xl border border-white/[0.06] shadow-chrome">
                  <table className="lm-table att-tight">
                    <thead>
                      <tr>
                        <th>Date</th>
                        <th className="text-center">Status</th>
                      </tr>
                    </thead>
                    <tbody>
                      {my.records.map((r) => (
                        <tr key={r.date}>
                          <td className="font-mono text-slate-200 whitespace-nowrap">{formatDateDDMMYYYY(r.date)}</td>
                          <td className={`text-center font-bold whitespace-nowrap ${r.status === 'P' ? 'text-emerald-300' : 'text-rose-300'}`}>{r.status === 'P' ? 'Present' : 'Absent'}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
              <div className="lm-inset p-4 rounded-2xl flex flex-wrap items-center justify-between gap-3">
                <div className="text-sm text-slate-300">Present <span className="text-emerald-300 font-bold font-mono">{my.present}</span> / <span className="font-mono">{my.total}</span></div>
                <div className={`text-lg font-extrabold font-mono ${pctColor(my.percentage)}`}>{my.percentage}%</div>
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Confirm absentees: only the students who were A when Save was pressed,
          each with an A/P switch so a mistake can be fixed without going back. */}
      {confirmAbsentees && createPortal(
        <div className="fixed inset-0 z-[90] flex items-center justify-center p-4 bg-slate-950/70 backdrop-blur-sm">
          <div className="w-full max-w-lg max-h-[88vh] overflow-auto rounded-2xl border border-white/10 bg-slate-900 p-5 space-y-4 shadow-2xl">
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <h4 className="text-base font-extrabold text-slate-100">Confirm Absentees</h4>
                <p className="text-xs text-slate-400 mt-1">
                  Only absent students are listed. Fix a mistake here with the <span className="text-emerald-300 font-bold">P</span> button — no need to go back.
                </p>
              </div>
              <button type="button" onClick={()=>setConfirmAbsentees(null)} aria-label="Close" title="Close" className="shrink-0 inline-flex h-8 w-8 items-center justify-center rounded-lg text-slate-400 hover:text-slate-100 hover:bg-white/5"><XMarkIcon className="w-5 h-5" /></button>
            </div>
            {confirmedRows.length === 0 ? (
              <p className="text-sm text-emerald-300 font-semibold">No absentees. Everyone is present.</p>
            ) : (
              <div className="max-h-56 overflow-auto space-y-1.5 pr-1">
                {confirmedRows.map((r) => {
                  const sid = String(r.student?._id || r.student);
                  const present = r.status === 'P';
                  return (
                    <div key={sid} className="flex items-center justify-between gap-2 text-sm lm-inset px-3 py-2 rounded-lg">
                      <div className="min-w-0 flex-1">
                        <span className="font-mono text-slate-300 text-xs">{r.student?.rollNo || r.student?.registrationNo || '-'}</span>
                        <span className="text-slate-200 truncate block">{r.student?.name || '-'}</span>
                      </div>
                      <div className="inline-flex items-center gap-1 rounded-lg border border-white/10 bg-slate-950/50 p-0.5 shrink-0" role="group" aria-label={`Attendance for ${r.student?.name || sid}`}>
                        {['A', 'P'].map((value) => (
                          <button
                            key={value}
                            type="button"
                            onClick={() => setRecordStatus(sid, value)}
                            aria-pressed={present ? value === 'P' : value === 'A'}
                            className={`w-9 h-8 rounded-md text-xs font-extrabold transition-colors ${
                              (value === 'P') === present
                                ? value === 'P' ? 'bg-emerald-500/20 text-emerald-200' : 'bg-rose-500/20 text-rose-200'
                                : 'text-slate-500 hover:text-slate-200 hover:bg-white/5'
                            }`}
                          >
                            {value}
                          </button>
                        ))}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
            <div className="flex items-center justify-between gap-2 pt-1 flex-wrap">
              <span className="text-[11px] text-slate-400">
                Still absent: <span className="text-rose-300 font-bold">{confirmedRows.filter((r) => r.status !== 'P').length}</span>
              </span>
              <div className="flex items-center gap-2">
                <button type="button" onClick={()=>setConfirmAbsentees(null)} className="lm-btn-ghost px-4 py-2 text-sm">Go Back</button>
                <button type="button" onClick={confirmSave} disabled={saving} className="lm-btn px-4 py-2 text-sm">{saving ? 'Saving...' : 'Confirm & Save'}</button>
              </div>
            </div>
          </div>
        </div>,
        document.body,
      )}

      {/* Delete attendance confirmation: first click Delete, then confirm here. */}
      {pendingDelete && createPortal(
        <div className="fixed inset-0 z-[95] flex items-center justify-center p-4 bg-slate-950/70 backdrop-blur-sm">
          <div role="alertdialog" aria-modal="true" aria-labelledby="delete-attendance-title" className="w-full max-w-md rounded-2xl border border-rose-400/20 bg-slate-900 p-5 space-y-4 shadow-2xl">
            <div className="flex items-start gap-3">
              <span className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-rose-400/30 bg-rose-500/10 text-rose-300">
                <TrashIcon className="w-5 h-5" />
              </span>
              <div className="min-w-0">
                <h4 id="delete-attendance-title" className="text-base font-extrabold text-slate-100">Delete attendance?</h4>
                <p className="text-xs text-slate-400 leading-relaxed mt-1">
                  This permanently deletes the saved attendance for <span className="font-mono font-bold text-slate-200">{formatDateDDMMYYYY(pendingDelete.date)}</span>. Present/absent marks for every student on that date will be removed. This cannot be undone.
                </p>
              </div>
            </div>
            <div className="flex items-center justify-end gap-2 flex-wrap">
              <button type="button" onClick={() => setPendingDelete(null)} disabled={deleting} className="lm-btn-ghost px-4 py-2 text-sm disabled:opacity-50">Cancel</button>
              <button type="button" onClick={confirmDelete} disabled={deleting} className="lm-btn bg-rose-600 hover:bg-rose-500 text-white px-4 py-2 text-sm disabled:opacity-50">
                {deleting ? 'Deleting...' : 'Confirm Delete'}
              </button>
            </div>
          </div>
        </div>,
        document.body,
      )}

      {/* Unsaved-edit guard when the sheet date is changed inline. */}
      {dateChange && createPortal(
        <div className="fixed inset-0 z-[95] flex items-center justify-center p-4 bg-slate-950/70 backdrop-blur-sm">
          <div className="w-full max-w-md rounded-2xl border border-white/10 bg-slate-900 p-5 space-y-4 shadow-2xl">
            <h4 className="text-base font-extrabold text-slate-100">Discard unsaved changes?</h4>
            <p className="text-xs text-slate-400 leading-relaxed">You have unsaved A/P changes on <span className="font-mono text-slate-200">{formatDateDDMMYYYY(sheet?.date)}</span>. Opening <span className="font-mono text-slate-200">{formatDateDDMMYYYY(dateChange.next)}</span> will discard them.</p>
            <div className="flex items-center justify-end gap-2 flex-wrap">
              <button type="button" onClick={()=>setDateChange(null)} className="lm-btn-ghost px-4 py-2 text-sm">Keep Editing</button>
              <button type="button" onClick={confirmDateChange} className="lm-btn px-4 py-2 text-sm">Discard &amp; Open Date</button>
            </div>
          </div>
        </div>,
        document.body,
      )}

      {/* Correct a date on the full sheet (teacher/admin, in edit mode). */}
      {dateMove && createPortal(
        <div className="fixed inset-0 z-[95] flex items-center justify-center p-4 bg-slate-950/70 backdrop-blur-sm">
          <div className="w-full max-w-md rounded-2xl border border-white/10 bg-slate-900 p-5 space-y-4 shadow-2xl">
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <h4 className="text-base font-extrabold text-slate-100">Correct attendance date</h4>
                <p className="text-xs text-slate-400 mt-1">The saved sheet moves from <span className="font-mono text-slate-200">{formatDateDDMMYYYY(dateMove.from)}</span> to the new date. Existing attendance on the new date is never overwritten.</p>
              </div>
              <button type="button" onClick={()=>setDateMove(null)} aria-label="Close" title="Close" className="shrink-0 inline-flex h-8 w-8 items-center justify-center rounded-lg text-slate-400 hover:text-slate-100 hover:bg-white/5"><XMarkIcon className="w-5 h-5" /></button>
            </div>
            <div className="block text-xs text-slate-300 space-y-1.5">
              <span className="block lm-eyebrow">New date (DD/MM/YYYY)</span>
              <DateInputDDMMYYYY value={dateMove.to} onChange={(next) => setDateMove((m) => ({ ...m, to: next }))} ariaLabel="New attendance date" />
            </div>
            <div className="flex items-center justify-end gap-2 flex-wrap">
              <button type="button" onClick={()=>setDateMove(null)} className="lm-btn-ghost px-4 py-2 text-sm">Cancel</button>
              <button type="button" onClick={submitDateMove} disabled={movingDate || !dateMove.to || dateMove.to === dateMove.from} className="lm-btn px-4 py-2 text-sm disabled:opacity-50">{movingDate ? 'Saving...' : 'Move Sheet'}</button>
            </div>
          </div>
        </div>,
        document.body,
      )}
    </div>
  );
}
