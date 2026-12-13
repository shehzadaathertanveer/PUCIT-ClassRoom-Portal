import { useEffect, useMemo, useState } from 'react';
import {
  ArrowDownTrayIcon,
  CalendarDaysIcon,
  CheckIcon,
  LockClosedIcon,
  PencilSquareIcon,
  XMarkIcon,
} from '@heroicons/react/24/outline';
import API from '../api/axios';

const DAY_NAMES = ['Sunday','Monday','Tuesday','Wednesday','Thursday','Friday','Saturday'];

function todayKey() {
  const d = new Date();
  const p = (n) => String(n).padStart(2,'0');
  return `${d.getFullYear()}-${p(d.getMonth()+1)}-${p(d.getDate())}`;
}

function downloadCsv(filename, rows) {
  const esc = (v) => {
    const s = v == null ? '' : String(v);
    return /[",\n]/.test(s) ? `"${s.replace(/"/g,'""')}"` : s;
  };
  const csv = rows.map((r) => r.map(esc).join(',')).join('\n');
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = filename; a.click();
  URL.revokeObjectURL(url);
}

export default function AttendancePanel({
  roomType, // 'CLASSROOM' | 'LABROOM'
  roomId,
  roomName,
  sectionPrefix,
  students = [],
  isStaff,
  isTeacherOrAdmin,
  currentUserId,
  categoryOptions = [], // [{key,label}]
  showToast,
  onClose,
}) {
  const [mode, setMode] = useState('menu'); // menu | mark | dates | viewDate | full | my
  const [loading, setLoading] = useState(false);
  const [date, setDate] = useState(todayKey());
  const [sheet, setSheet] = useState(null); // {date, records, exists, canEdit, source}
  const [dates, setDates] = useState([]);
  const [full, setFull] = useState(null);
  const [my, setMy] = useState(null);
  const [editEnabled, setEditEnabled] = useState(false);
  const [confirmAbsentees, setConfirmAbsentees] = useState(null); // array of records
  const [saving, setSaving] = useState(false);
  const [config, setConfig] = useState({ autoEnabled: false, dayOfWeek: 1, categoryKey: '', categoryLabel: '' });
  const [configSaving, setConfigSaving] = useState(false);
  // Full sheet editing (teacher/admin only): draft statuses keyed by date -> studentId
  const [fullEditEnabled, setFullEditEnabled] = useState(false);
  const [fullDraft, setFullDraft] = useState(null);

  const base = `/attendance/${roomType}/${roomId}`;

  const loadConfig = async () => {
    if (!isStaff) return;
    try {
      const res = await API.get(`${base}/config`);
      setConfig(res.data?.data?.config || config);
    } catch { /* ignore */ }
  };

  useEffect(() => { loadConfig(); }, [roomId, roomType]); // eslint-disable-line

  const loadDates = async () => {
    setLoading(true);
    try {
      const res = await API.get(`${base}/dates`);
      setDates(res.data?.data?.dates || []);
    } catch (e) { showToast(e.response?.data?.message || 'Failed to load dates', 'error'); }
    finally { setLoading(false); }
  };

  const loadSheet = async (d, forEdit = false) => {
    setLoading(true);
    try {
      const res = await API.get(`${base}/sheet`, { params: { date: d } });
      const data = res.data?.data;
      setSheet(data);
      setDate(d);
      setEditEnabled(forEdit && !!data?.canEdit && !data?.exists ? true : false);
      // if opening for mark and it's a new sheet, enable editing by default for staff
      if (forEdit && data && !data.exists && data.canEdit) setEditEnabled(true);
      if (forEdit && data && data.exists && data.canEdit) setEditEnabled(false); // existing needs explicit enable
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

  // --- Full sheet editing (teacher/admin) ---
  const startFullEdit = () => {
    if (!full) return;
    const draft = {};
    full.dates.forEach((d) => { draft[d] = {}; });
    full.rows.forEach((r) => {
      const sid = String(r.student?._id || r.student);
      full.dates.forEach((d) => { draft[d][sid] = r.statuses[d] || 'A'; });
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
      return (r.statuses[d] || 'A') !== (fullDraft[d]?.[sid] || 'A');
    }));
  }, [fullEditEnabled, fullDraft, full]);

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

  const toggleStatus = (studentId) => {
    if (!editEnabled) return;
    setSheet((prev) => {
      if (!prev) return prev;
      return {
        ...prev,
        records: prev.records.map((r) => {
          const id = String(r.student?._id || r.student);
          if (id !== String(studentId)) return r;
          return { ...r, status: r.status === 'P' ? 'A' : 'P' };
        }),
      };
    });
  };

  const absentees = useMemo(() => (sheet?.records || []).filter((r) => r.status !== 'P'), [sheet]);

  const handleSaveClick = () => {
    if (!sheet) return;
    setConfirmAbsentees(absentees);
  };

  const confirmSave = async () => {
    if (!sheet) return;
    setSaving(true);
    try {
      const payload = {
        date: sheet.date,
        records: sheet.records.map((r) => ({ studentId: r.student?._id || r.student, status: r.status === 'P' ? 'P' : 'A' })),
      };
      const res = await API.post(`${base}/manual`, payload);
      showToast(res.data?.message || 'Attendance saved');
      setConfirmAbsentees(null);
      setEditEnabled(false);
      await loadSheet(sheet.date, false);
    } catch (e) { showToast(e.response?.data?.message || 'Failed to save attendance', 'error'); }
    finally { setSaving(false); }
  };

  const saveConfig = async () => {
    setConfigSaving(true);
    try {
      const payload = { ...config };
      // keep label in sync
      const opt = categoryOptions.find((c) => c.key === config.categoryKey);
      payload.categoryLabel = opt ? opt.label : (config.categoryLabel || '');
      const res = await API.put(`${base}/config`, payload);
      setConfig(res.data?.data?.config || payload);
      showToast(res.data?.message || 'Settings saved');
    } catch (e) { showToast(e.response?.data?.message || 'Failed to save settings', 'error'); }
    finally { setConfigSaving(false); }
  };

  const exportDay = () => {
    if (!sheet) return;
    const rows = [
      [`Attendance - ${roomName || ''}`, `Date: ${sheet.date}`, `Section: ${sectionPrefix || ''}`],
      [],
      ['#', 'Roll No', 'Name', 'Status'],
      ...sheet.records.map((r, i) => [i+1, r.student?.rollNo || r.student?.registrationNo || '', r.student?.name || '', r.status === 'P' ? 'Present' : 'Absent'])
    ];
    const present = sheet.records.filter(r=>r.status==='P').length;
    rows.push([]);
    rows.push(['Present', present, 'Absent', sheet.records.length - present, 'Total', sheet.records.length]);
    downloadCsv(`attendance_${sectionPrefix || roomType}_${sheet.date}.csv`, rows);
  };

  const exportFull = () => {
    if (!full) return;
    const header = ['#','Roll No','Name', ...full.dates, 'Present','Total','Percentage'];
    const rows = [
      [`Full Attendance - ${roomName || ''}`, `Section: ${sectionPrefix || ''}`],
      [],
      header,
      ...full.rows.map((r, i) => {
        const sid = String(r.student?._id || r.student);
        // While editing, export the draft so unsaved toggles are included.
        const statuses = full.dates.map((d) => (
          fullEditEnabled && fullDraft ? (fullDraft[d]?.[sid] || 'A') : (r.statuses[d] || 'A')
        ));
        const present = statuses.filter((s) => s === 'P').length;
        const pct = full.dates.length ? ((present / full.dates.length) * 100).toFixed(2) : '0.00';
        return [i+1, r.student?.rollNo || r.student?.registrationNo || '', r.student?.name || '', ...statuses, present, full.dates.length, `${pct}%`];
      })
    ];
    downloadCsv(`attendance_full_${sectionPrefix || roomType}.csv`, rows);
  };

  const exportMy = () => {
    if (!my) return;
    const rows = [
      [`My Attendance - ${roomName || ''}`],
      [],
      ['Date','Status'],
      ... (my.records || []).map(r => [r.date, r.status === 'P' ? 'Present' : 'Absent']),
      [],
      ['Present', my.present, 'Total', my.total, 'Percentage', `${my.percentage}%`]
    ];
    downloadCsv(`my_attendance_${sectionPrefix || roomType}.csv`, rows);
  };

  const pctColor = (p) => p >= 75 ? 'text-emerald-300' : p >= 60 ? 'text-amber-300' : 'text-rose-300';

  return (
    <div className="fixed inset-0 z-[80] flex items-center justify-center p-3 sm:p-4">
      <div className="absolute inset-0 bg-slate-950/70 backdrop-blur-sm" onClick={onClose} />
      <div className="relative w-full max-w-6xl max-h-[92vh] overflow-hidden rounded-3xl border border-white/10 bg-slate-900/95 shadow-2xl flex flex-col">
        <div className="flex items-center justify-between gap-3 px-4 sm:px-6 py-4 border-b border-white/10">
          <div className="min-w-0">
            <p className="text-[10px] uppercase tracking-[0.25em] text-cyan-300 font-bold">Attendance</p>
            <h3 className="text-base sm:text-lg font-extrabold text-slate-100 truncate">{roomName} <span className="text-slate-400 font-mono text-sm">{sectionPrefix}</span></h3>
          </div>
          <button type="button" onClick={onClose} aria-label="Close" title="Close" className="inline-flex h-9 w-9 items-center justify-center rounded-xl text-slate-400 hover:text-slate-100 hover:bg-white/5"><XMarkIcon className="w-5 h-5" /></button>
        </div>

        <div className="flex-1 overflow-auto p-4 sm:p-6 space-y-4">
          {mode === 'menu' && (
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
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
                <p className="text-xs text-slate-400 mt-1">{isStaff ? 'All dates with percentages. Export to CSV.' : 'Your attendance record and percentage.'}</p>
              </button>

              {isTeacherOrAdmin && (
                <div className="sm:col-span-3 lm-card p-4 sm:p-5 space-y-3">
                  <div className="flex items-center justify-between gap-3 flex-wrap">
                    <div>
                      <p className="font-bold text-slate-100">Auto Attendance Sync</p>
                      <p className="text-xs text-slate-400">Ask for a reference activity and day: marks uploaded for that activity mark attendance for that weekday's week. No marks uploaded that week = week skipped (no lab held).</p>
                    </div>
                    <label className="inline-flex items-center gap-2 text-sm text-slate-200">
                      <input type="checkbox" checked={!!config.autoEnabled} onChange={(e)=>setConfig(c=>({...c, autoEnabled: e.target.checked}))} />
                      Enable
                    </label>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                    <label className="text-xs text-slate-300 space-y-1">
                      <span className="block">Day of week</span>
                      <select className="lm-input w-full" value={config.dayOfWeek} onChange={(e)=>setConfig(c=>({...c, dayOfWeek: Number(e.target.value)}))}>
                        {DAY_NAMES.map((n,i)=>(<option key={n} value={i}>{n}</option>))}
                      </select>
                    </label>
                    <label className="text-xs text-slate-300 space-y-1 sm:col-span-2">
                      <span className="block">Reference activity (marks source)</span>
                      <select className="lm-input w-full" value={config.categoryKey} onChange={(e)=>setConfig(c=>({...c, categoryKey: e.target.value}))}>
                        <option value="">Select activity...</option>
                        {categoryOptions.map((o)=>(<option key={o.key} value={o.key}>{o.label}</option>))}
                      </select>
                    </label>
                  </div>
                  <div className="flex justify-end">
                    <button type="button" onClick={saveConfig} disabled={configSaving} className="lm-btn px-4 py-2 text-sm">{configSaving ? 'Saving...' : 'Save Auto-Attendance Settings'}</button>
                  </div>
                </div>
              )}
            </div>
          )}

          {mode === 'mark' && isStaff && (
            <div className="space-y-4">
              <button type="button" onClick={()=>setMode('menu')} className="text-xs text-cyan-300 hover:underline">&larr; Back</button>
              <div className="flex flex-wrap items-end gap-3">
                <label className="text-xs text-slate-300 space-y-1">
                  <span className="block font-bold uppercase tracking-wider">Attendance date</span>
                  <input type="date" className="lm-input" value={date} onChange={(e)=>setDate(e.target.value)} />
                </label>
                <button type="button" onClick={startMark} className="lm-btn px-4 py-2 text-sm">Open Sheet</button>
              </div>
              <p className="text-xs text-slate-400">Default is Absent (A). Tap a cell to toggle Present (P). You'll confirm absentees before saving.</p>
            </div>
          )}

          {mode === 'dates' && isStaff && (
            <div className="space-y-3">
              <button type="button" onClick={()=>setMode('menu')} className="text-xs text-cyan-300 hover:underline">&larr; Back</button>
              <h4 className="font-bold text-slate-100">Attendance Dates</h4>
              {loading ? <p className="text-sm text-slate-400">Loading...</p> : dates.length === 0 ? (
                <p className="text-sm text-slate-400">No attendance marked yet.</p>
              ) : (
                <div className="space-y-2">
                  {dates.map((d) => (
                    <div key={d.date} className="lm-inset p-3 rounded-xl flex items-center justify-between gap-3">
                      <div className="min-w-0">
                        <p className="font-mono text-sm text-slate-100">{d.date}</p>
                        <p className="text-[10px] text-slate-400 uppercase tracking-wider">{d.source}{d.by ? ` · ${d.by}` : ''}</p>
                      </div>
                      <button type="button" onClick={() => loadSheet(d.date, false)} className="lm-btn-ghost px-3 py-1.5 text-xs border-cyan-400/30 text-cyan-200">View</button>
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
                  <span className="text-sm font-bold text-slate-100 font-mono">{sheet.date}</span>
                  <span className="lm-badge border-white/10 text-slate-300">{sheet.source}</span>
                </div>
                <div className="flex items-center gap-2">
                  {isStaff && (
                    <button type="button" onClick={exportDay} className="lm-btn-ghost px-3 py-1.5 text-xs"><ArrowDownTrayIcon className="w-4 h-4" />Export CSV</button>
                  )}
                  {!sheet.canEdit && !editEnabled && (
                    <span className="lm-badge border-white/10 text-slate-400"><LockClosedIcon className="w-3.5 h-3.5" />Read-only</span>
                  )}
                  {sheet.canEdit && !editEnabled && (
                    <button type="button" onClick={()=>setEditEnabled(true)} className="lm-btn-ghost px-3 py-1.5 text-xs border-amber-400/30 text-amber-200"><PencilSquareIcon className="w-4 h-4" />Enable Edit</button>
                  )}
                  {editEnabled && (
                    <button type="button" onClick={handleSaveClick} className="lm-btn px-3 py-1.5 text-xs">Save Attendance</button>
                  )}
                </div>
              </div>
              {sheet.isAutoLocked && <p className="text-[11px] text-amber-300">Auto attendance is read-only for TAs. Teacher/Admin can enable editing.</p>}
              {loading ? <p className="text-sm text-slate-400">Loading...</p> : (
                <div className="overflow-auto max-h-[60vh] rounded-2xl border border-white/[0.06] shadow-chrome">
                  <table className="lm-table keep-roll">
                    <thead>
                      <tr>
                        <th>Roll Number</th>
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
                  <button type="button" onClick={exportFull} className="lm-btn-ghost px-3 py-1.5 text-xs"><ArrowDownTrayIcon className="w-4 h-4" />Export CSV</button>
                </div>
              </div>
              {loading ? <p className="text-sm text-slate-400">Loading...</p> : full.dates.length === 0 ? (
                <p className="text-sm text-slate-400">No attendance marked yet.</p>
              ) : (
                <div className="overflow-auto max-h-[60vh] rounded-2xl border border-white/[0.06] shadow-chrome">
                  <table className="lm-table keep-roll">
                    <thead>
                      <tr>
                        <th>Roll Number</th>
                        <th>Student Name</th>
                        {full.dates.map((d) => (
                          <th key={d} className="text-center font-mono normal-case tracking-normal">{d.slice(5)}</th>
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
                          const st = fullEditEnabled && fullDraft ? (fullDraft[d]?.[sid] || 'A') : (r.statuses[d] || 'A');
                          if (st === 'P') presentCount++;
                        });
                        const livePct = full.dates.length ? Number(((presentCount / full.dates.length) * 100).toFixed(2)) : 0;
                        return (
                          <tr key={sid}>
                            <td className="font-mono text-orange-300 font-bold whitespace-nowrap">{r.student?.rollNo || r.student?.registrationNo || '-'}</td>
                            <td className="text-slate-100 font-medium whitespace-nowrap">{r.student?.name || '-'}</td>
                            {full.dates.map((d) => {
                              const orig = r.statuses[d] || 'A';
                              const st = fullEditEnabled && fullDraft ? (fullDraft[d]?.[sid] || 'A') : orig;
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
                <button type="button" onClick={exportMy} className="lm-btn-ghost px-3 py-1.5 text-xs"><ArrowDownTrayIcon className="w-4 h-4" />Export CSV</button>
              </div>
              {my.records.length === 0 ? <p className="text-sm text-slate-400">No attendance marked yet.</p> : (
                <div className="overflow-auto border border-white/10 rounded-2xl max-h-[55vh]">
                  <table className="min-w-full text-sm border-separate border-spacing-0">
                    <thead className="sticky top-0 bg-slate-900">
                      <tr>
                        <th className="px-4 py-2 text-left text-[11px] uppercase tracking-wider text-slate-400 border-b border-white/10">Date</th>
                        <th className="px-4 py-2 text-center text-[11px] uppercase tracking-wider text-slate-400 border-b border-white/10">Status</th>
                      </tr>
                    </thead>
                    <tbody>
                      {my.records.map((r) => (
                        <tr key={r.date}>
                          <td className="px-4 py-2 font-mono text-slate-200 border-b border-white/5">{r.date}</td>
                          <td className={`px-4 py-2 text-center font-bold border-b border-white/5 ${r.status === 'P' ? 'text-emerald-300' : 'text-rose-300'}`}>{r.status === 'P' ? 'Present' : 'Absent'}</td>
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

      {/* Confirm absentees modal */}
      {confirmAbsentees && (
        <div className="absolute inset-0 z-[90] flex items-center justify-center p-4 bg-slate-950/60">
          <div className="w-full max-w-lg rounded-2xl border border-white/10 bg-slate-900 p-5 space-y-4 shadow-2xl">
            <h4 className="text-base font-extrabold text-slate-100">Confirm Absentees</h4>
            <p className="text-xs text-slate-400">These students will be marked <span className="text-rose-300 font-bold">Absent (A)</span>. Confirm before saving.</p>
            {confirmAbsentees.length === 0 ? (
              <p className="text-sm text-emerald-300 font-semibold">No absentees. Everyone is present.</p>
            ) : (
              <div className="max-h-56 overflow-auto space-y-1.5 pr-1">
                {confirmAbsentees.map((r) => (
                  <div key={String(r.student?._id || r.student)} className="flex items-center justify-between gap-2 text-sm lm-inset px-3 py-2 rounded-lg">
                    <span className="font-mono text-slate-300">{r.student?.rollNo || r.student?.registrationNo || '-'}</span>
                    <span className="text-slate-200 truncate">{r.student?.name || '-'}</span>
                    <span className="text-rose-300 font-bold">A</span>
                  </div>
                ))}
              </div>
            )}
            <div className="flex items-center justify-end gap-2 pt-1">
              <button type="button" onClick={()=>setConfirmAbsentees(null)} className="lm-btn-ghost px-4 py-2 text-sm">Go Back</button>
              <button type="button" onClick={confirmSave} disabled={saving} className="lm-btn px-4 py-2 text-sm">{saving ? 'Saving...' : 'Confirm & Save'}</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
