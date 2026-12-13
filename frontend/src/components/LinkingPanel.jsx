import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ArrowPathIcon,
  CheckCircleIcon,
  LinkIcon,
  MagnifyingGlassIcon,
  NoSymbolIcon,
  TrashIcon,
} from '@heroicons/react/24/outline';
import API from '../api/axios';

/**
 * Connect a classroom to its labroom (or vice versa) and map which categories
 * mirror into each other.
 *
 * One-to-one and prefix-scoped: the backend refuses a link when the section
 * prefixes differ or either room is already connected, so this panel only has to
 * present the legal candidates and keep the mapping readable.
 */
const LinkingPanel = ({ roomType, roomId, canEdit = true, showToast, accent = 'orange' }) => {
  const [status, setStatus] = useState(null);
  const [candidates, setCandidates] = useState([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [search, setSearch] = useState('');
  const [selectedPeer, setSelectedPeer] = useState('');
  const [draftMap, setDraftMap] = useState([]);

  const tone = accent === 'blue'
    ? { text: 'text-blue-300', border: 'border-blue-400/30', chip: 'bg-blue-500/15 text-blue-200', button: 'lm-btn' }
    : { text: 'text-orange-300', border: 'border-orange-400/30', chip: 'bg-orange-500/15 text-orange-200', button: 'lm-btn' };

  const base = `/linking/${roomType}/${roomId}`;

  const refresh = useCallback(async () => {
    try {
      const [statusRes, candRes] = await Promise.all([
        API.get(`${base}/status`),
        API.get(`${base}/candidates`),
      ]);
      const next = statusRes.data.data;
      setStatus(next);
      setCandidates(candRes.data.data.candidates || []);
      setDraftMap(next.categoryMap?.length
        ? next.categoryMap.map((m) => ({ classKey: m.classKey, labKey: m.labKey }))
        : (next.suggestedMap || []).map((m) => ({ classKey: m.classKey, labKey: m.labKey })));
    } catch (err) {
      setError(err.response?.data?.message || 'Could not load linking settings.');
    } finally {
      setLoading(false);
    }
  }, [base]);

  useEffect(() => { refresh(); }, [refresh]);

  // The UI always talks in classKey/labKey, so the same table works whichever
  // side the teacher opened the settings from.
  const classOptions = useMemo(() => {
    if (!status?.linked) return [];
    return roomType === 'CLASSROOM' ? status.categoryOptions.self : status.categoryOptions.peer;
  }, [status, roomType]);

  const labOptions = useMemo(() => {
    if (!status?.linked) return [];
    return roomType === 'CLASSROOM' ? status.categoryOptions.peer : status.categoryOptions.self;
  }, [status, roomType]);

  const classLabel = (key) => classOptions.find((o) => o.key === key)?.label || key;

  const filteredCandidates = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return candidates;
    return candidates.filter((c) => c.name.toLowerCase().includes(q) || c.sectionPrefix.toLowerCase().includes(q));
  }, [candidates, search]);

  const run = async (fn, successMessage) => {
    if (!canEdit) return;
    setBusy(true);
    setError('');
    try {
      // The handler may return the server's own message (connect reports the
      // sessional activities it had to add), which is more useful than a
      // hardcoded one.
      const returned = await fn();
      const message = returned || successMessage;
      if (message) showToast?.(message, 'success');
      await refresh();
    } catch (err) {
      const message = err.response?.data?.message || 'Something went wrong.';
      setError(message);
      showToast?.(message, 'error');
    } finally {
      setBusy(false);
    }
  };

  const connect = () => {
    if (!selectedPeer) {
      setError('Choose a room first.');
      return;
    }
    run(async () => {
      const res = await API.post(`${base}/connect`, { peerId: selectedPeer });
      return res.data?.message;
    });
  };

  const disconnect = () => {
    if (!window.confirm('Disconnect these rooms? Marks already recorded in both rooms are kept.')) return;
    run(async () => { await API.delete(`${base}/connect`); }, 'Rooms disconnected.');
  };

  const saveMapping = () => {
    run(async () => {
      await API.put(`${base}/category-map`, { map: draftMap.filter((m) => m.classKey && m.labKey) });
    }, 'Category mapping saved.');
  };

  const unpair = (pair) => {
    if (!window.confirm(`Stop mirroring "${pair.selfTitle}"? Marks already recorded stay in both rooms.`)) return;
    run(async () => {
      await API.delete(`${base}/pair`, { data: { category: pair.selfKey, title: pair.selfTitle } });
    }, 'Activity unpaired.');
  };

  const setMapForClass = (classKey, labKey) => {
    setDraftMap((prev) => {
      const without = prev.filter((m) => m.classKey !== classKey);
      if (!labKey) return without;
      return [...without, { classKey, labKey }];
    });
  };

  if (loading) {
    return (
      <div className="flex items-center gap-2 text-xs text-slate-400 py-6 justify-center">
        <ArrowPathIcon className="w-4 h-4 animate-spin" />
        Loading linking settings…
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {error && (
        <div role="alert" className="rounded-xl border border-red-500/40 bg-red-950/60 px-3 py-2.5">
          <p className="text-xs font-semibold text-red-200 break-words">{error}</p>
        </div>
      )}

      <div className={`lm-inset p-3 space-y-3 border ${tone.border}`}>
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <p className="lm-eyebrow flex items-center gap-1.5">
              <LinkIcon className="w-3.5 h-3.5" />
              {roomType === 'CLASSROOM' ? 'Linked Labroom' : 'Linked Classroom'}
            </p>
            <p className="text-[11px] text-slate-400 mt-0.5 break-words">
              Connect a class and a lab that share the same section prefix. One room can only be linked to one counterpart.
            </p>
          </div>
          {status?.linked && (
            <span className={`shrink-0 inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-bold ${tone.chip}`}>
              <CheckCircleIcon className="w-3 h-3" /> Connected
            </span>
          )}
        </div>

        {status?.linked ? (
          <div className="space-y-2">
            <div className="rounded-xl border border-white/10 bg-black/20 px-3 py-2">
              <p className="text-sm font-bold text-slate-100 break-words">{status.peer?.name}</p>
              <p className="text-[10px] font-mono uppercase tracking-wider text-slate-500">
                Prefix {status.peer?.sectionPrefix || '—'}
              </p>
            </div>
            {canEdit && (
              <button type="button" onClick={disconnect} disabled={busy} className="lm-btn-ghost w-full !py-2 text-xs border-red-400/30 text-red-200">
                <NoSymbolIcon className="w-4 h-4" />
                Disconnect rooms
              </button>
            )}
          </div>
        ) : (
          <div className="space-y-2">
            {candidates.length === 0 ? (
              <p className="text-xs text-slate-400 rounded-xl border border-dashed border-white/10 px-3 py-3">
                No {roomType === 'CLASSROOM' ? 'labroom' : 'classroom'} shares the prefix
                <span className="font-mono font-bold text-slate-200"> {status?.me?.sectionPrefix || '—'}</span>.
                Create one with the same prefix first.
              </p>
            ) : (
              <>
                <div className="relative">
                  <MagnifyingGlassIcon className="w-4 h-4 absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-500" />
                  <input
                    type="text"
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    placeholder="Search by room name…"
                    className="lm-field pl-8 text-xs"
                  />
                </div>
                <select
                  value={selectedPeer}
                  onChange={(e) => setSelectedPeer(e.target.value)}
                  className="lm-field text-xs"
                  disabled={!canEdit || busy}
                >
                  <option value="">Select a room…</option>
                  {filteredCandidates.map((c) => (
                    <option key={c._id} value={c._id} disabled={Boolean(c.linkedRoomId) && !c.linkedToSelf}>
                      {c.name} · {c.sectionPrefix}{c.linkedRoomId && !c.linkedToSelf ? ' (already linked)' : ''}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  onClick={connect}
                  disabled={busy || !selectedPeer || !canEdit}
                  className={`${tone.button} w-full !py-2 text-xs`}
                >
                  {busy ? 'Connecting…' : 'Connect'}
                </button>
              </>
            )}
          </div>
        )}
      </div>

      {status?.linked && (
        <div className="lm-inset p-3 space-y-3">
          <div>
            <p className="lm-eyebrow">Activity mapping</p>
            <p className="text-[11px] text-slate-400 mt-0.5">
              Choose which {roomType === 'CLASSROOM' ? 'classroom' : 'labroom'} category pairs with which
              {roomType === 'CLASSROOM' ? ' labroom' : ' classroom'} category. Leave a row blank to keep it separate.
            </p>
          </div>
          {classOptions.length === 0 ? (
            <p className="text-xs text-slate-400">Add activities to this room first, then come back to map them.</p>
          ) : (
            <div className="space-y-2">
              {classOptions.map((c) => {
                const current = draftMap.find((m) => m.classKey === c.key)?.labKey || '';
                return (
                  <div key={c.key} className="grid grid-cols-1 sm:grid-cols-[1fr_auto_1fr] items-center gap-2">
                    <span className="text-xs font-semibold text-slate-200 truncate">{c.label}</span>
                    <span className="hidden sm:block text-slate-500 text-xs">→</span>
                    <select
                      value={current}
                      onChange={(e) => setMapForClass(c.key, e.target.value)}
                      disabled={!canEdit || busy}
                      className="lm-field text-xs"
                    >
                      <option value="">Don't link</option>
                      {labOptions.map((l) => (
                        <option key={l.key} value={l.key}>{l.label}</option>
                      ))}
                    </select>
                  </div>
                );
              })}
            </div>
          )}
          {canEdit && classOptions.length > 0 && (
            <button type="button" onClick={saveMapping} disabled={busy} className={`${tone.button} w-full !py-2 text-xs`}>
              {busy ? 'Saving…' : 'Save mapping'}
            </button>
          )}

          {status.itemPairs?.length > 0 && (
            <div className="pt-2 border-t border-white/[0.06] space-y-2">
              <p className="lm-eyebrow">Mirrored activities</p>
              {status.itemPairs.map((p) => (
                <div key={`${p.selfKey}::${p.selfTitle}`} className="flex items-center justify-between gap-2 rounded-lg bg-black/20 px-2.5 py-2">
                  <div className="min-w-0">
                    <p className="text-xs font-semibold text-slate-100 truncate">{p.selfTitle}</p>
                    <p className="text-[10px] text-slate-500 truncate">
                      {classLabel(roomType === 'CLASSROOM' ? p.selfKey : p.peerKey)} → {p.peerTitle}
                    </p>
                  </div>
                  {canEdit && (
                    <button
                      type="button"
                      onClick={() => unpair(p)}
                      disabled={busy}
                      aria-label={`Unpair ${p.selfTitle}`}
                      title="Stop mirroring"
                      className="shrink-0 inline-flex h-7 w-7 items-center justify-center rounded-lg border border-red-500/30 text-red-300 hover:bg-red-950/60"
                    >
                      <TrashIcon className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
};

export default LinkingPanel;
