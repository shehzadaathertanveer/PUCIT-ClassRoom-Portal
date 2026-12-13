import { useRef, useState } from 'react';
import { CheckCircleIcon, ExclamationTriangleIcon, PlusIcon, TrashIcon, XMarkIcon } from '@heroicons/react/24/outline';

/**
 * Builder for referenced grading ("grade this activity partly from other
 * activities"). Rendered inside a marksheet once the teacher turns the
 * Referenced Grading toggle on.
 *
 * The component is intentionally dumb: it owns no fetching. The parent passes
 * `onCheckRow(index)` which calls the room-specific existence endpoint, so the
 * same UI drives both Classroom and Labroom without duplicating logic.
 */
const RefGradingPanel = ({
  rows = [],
  onUpdateRow,
  onAddRow,
  onRemoveRow,
  onCheckRow,
  checking = {},
  categoryOptions = [],
  ownWeightage = 100,
  readOnly = false,
  accent = 'orange',
}) => {
  const tone = {
    orange: { label: 'text-orange-300', ring: 'border-orange-400/30', chip: 'bg-orange-500/15 text-orange-200' },
    blue: { label: 'text-blue-300', ring: 'border-blue-400/30', chip: 'bg-blue-500/15 text-blue-200' },
  }[accent] || { label: 'text-slate-300', ring: 'border-white/10', chip: 'bg-white/5 text-slate-200' };

  const totalWeight = rows.reduce((s, r) => s + (Number(r.weightage) || 0), 0);
  const weightOver = totalWeight > 100;

  // A "not found" reference opens a popup, as the workflow asks: choose between
  // correcting the name and scheduling the activity as a future reference.
  // Dismissals are keyed by row + title, so renaming the reference brings the
  // popup back the next time the new name fails to resolve.
  const [dismissedKeys, setDismissedKeys] = useState({});
  const rowKey = (idx, row) => `${idx}::${String(row?.itemTitle || '').trim().toLowerCase()}`;
  const notFoundIdx = rows.findIndex((r, i) => r.exists === false && !r.isFuture && !dismissedKeys[rowKey(i, r)]);
  const notFoundRow = notFoundIdx > -1 ? rows[notFoundIdx] : null;
  const closeNotFound = () => {
    if (notFoundIdx < 0) return;
    setDismissedKeys((prev) => ({ ...prev, [rowKey(notFoundIdx, notFoundRow)]: true }));
  };
  // "Try again" returns the teacher to the name field so they can correct it,
  // rather than instantly re-checking the same (already failing) spelling.
  const inputRefs = useRef([]);
  const retryFromPopup = () => {
    const idx = notFoundIdx;
    closeNotFound();
    requestAnimationFrame(() => inputRefs.current[idx]?.focus());
  };

  return (
    <div className={`rounded-2xl border ${tone.ring} bg-white/[0.02] p-3 sm:p-4 space-y-3`}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className={`lm-eyebrow ${tone.label}`}>Referenced Grading</p>
        <span className={`lm-badge ${weightOver ? 'border-red-500/50 text-red-300' : tone.chip}`}>
          References {totalWeight}% · Own {ownWeightage}%
        </span>
      </div>
      <p className="text-[11px] text-slate-400 leading-relaxed">
        Each reference contributes its percentage of this activity. A student who is
        absent for a reference scores 0 for that slice and keeps the other slices.
        Uploading a future reference later re-applies it automatically.
      </p>

      <div className="space-y-2">
        {rows.map((row, idx) => {
          const isChecking = !!checking[idx];
          const exists = row.exists;
          const notFound = exists === false && !row.isFuture;
          const inputClass = notFound
            ? 'border-red-500/70 bg-red-950/30 text-red-200'
            : exists === true
              ? 'border-emerald-400/60 bg-emerald-950/25 text-emerald-100 ring-1 ring-emerald-400/30'
              : row.isFuture
                ? 'border-amber-400/50 bg-amber-950/20 text-amber-100'
                : 'border-white/10 text-slate-100';

          return (
            <div key={idx} className="rounded-xl border border-white/[0.06] bg-black/20 p-2.5 space-y-2">
              <div className="flex flex-col sm:flex-row gap-2">
                <select
                  value={row.category || ''}
                  onChange={(e) => onUpdateRow(idx, { category: e.target.value })}
                  disabled={readOnly}
                  className="lm-field !py-1.5 !px-2.5 text-[11px] sm:text-xs font-mono uppercase sm:w-40 shrink-0"
                  aria-label="Reference category"
                >
                  {categoryOptions.map((opt) => (
                    <option key={opt.key} value={opt.key}>{opt.label}</option>
                  ))}
                </select>
                <div className="relative flex-1 min-w-0">
                  <input
                    ref={(el) => { inputRefs.current[idx] = el; }}
                    type="text"
                    value={row.itemTitle || ''}
                    onChange={(e) => onUpdateRow(idx, { itemTitle: e.target.value })}
                    onBlur={() => { if (!readOnly && row.itemTitle?.trim() && exists == null) onCheckRow(idx); }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') { e.preventDefault(); if (!readOnly && row.itemTitle?.trim()) onCheckRow(idx); }
                    }}
                    disabled={readOnly}
                    placeholder="Activity name, e.g. Quiz 5"
                    className={`lm-field w-full !py-1.5 !px-2.5 text-[11px] sm:text-xs ${inputClass}`}
                    aria-label="Reference activity name"
                  />
                  {isChecking && (
                    <span className="absolute right-2 top-1/2 -translate-y-1/2 text-[10px] text-slate-400">checking…</span>
                  )}
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <input
                    type="number"
                    min="0"
                    max="100"
                    value={row.weightage ?? 0}
                    onChange={(e) => onUpdateRow(idx, { weightage: Math.max(0, Math.min(100, Number(e.target.value) || 0)) })}
                    disabled={readOnly}
                    className="lm-field lm-num !py-1.5 !px-2 w-20 text-center text-[11px] sm:text-xs"
                    aria-label="Reference weightage percent"
                  />
                  <span className="text-[10px] text-slate-500">%</span>
                  {!readOnly && rows.length > 1 && (
                    <button
                      type="button"
                      onClick={() => onRemoveRow(idx)}
                      className="inline-flex h-8 w-8 items-center justify-center rounded-lg bg-red-950/60 hover:bg-red-900 border border-red-500/40 text-red-300"
                      aria-label="Remove reference"
                      title="Remove reference"
                    >
                      <TrashIcon className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              </div>

              {/* Status / recovery row. "Add future reference" is what lets a
                  teacher plan an activity that has not been created yet; it is
                  stored and auto-applied when its marks are eventually uploaded. */}
              <div className="flex flex-wrap items-center gap-2 text-[10px] sm:text-[11px]">
                {exists === true && (
                  <span className="inline-flex items-center gap-1 text-emerald-300">
                    <CheckCircleIcon className="w-3.5 h-3.5" /> Found — will use its marks
                  </span>
                )}
                {row.isFuture && exists !== true && (
                  <span className="inline-flex items-center gap-1 text-amber-300">
                    <ExclamationTriangleIcon className="w-3.5 h-3.5" /> Future reference — applied once it has marks
                  </span>
                )}
                {notFound && (
                  <>
                    <span className="inline-flex items-center gap-1 text-red-300">
                      <ExclamationTriangleIcon className="w-3.5 h-3.5" /> Not found in this room
                    </span>
                    {!readOnly && (
                      <>
                        <button type="button" onClick={() => onCheckRow(idx)} className="lm-chip !py-0.5 !px-2">Try again</button>
                        <button type="button" onClick={() => onUpdateRow(idx, { isFuture: true })} className="lm-chip !py-0.5 !px-2 border-amber-400/40 text-amber-200">Add future reference</button>
                      </>
                    )}
                  </>
                )}
                {exists == null && row.itemTitle?.trim() && !readOnly && !isChecking && (
                  <button type="button" onClick={() => onCheckRow(idx)} className="lm-chip !py-0.5 !px-2">Check activity</button>
                )}
              </div>
            </div>
          );
        })}
      </div>

      {!readOnly && (
        <button type="button" onClick={onAddRow} className="lm-btn-ghost w-full text-[11px] sm:text-xs py-2">
          <PlusIcon className="w-4 h-4" /> Add another reference
        </button>
      )}
      {weightOver && (
        <p className="text-[11px] text-red-300">Reference weightage totals {totalWeight}% — it cannot exceed 100%.</p>
      )}

      {notFoundRow && (
        <div
          className="fixed inset-0 z-[80] flex items-center justify-center bg-black/70 backdrop-blur-sm p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="ref-not-found-title"
          onClick={closeNotFound}
        >
          <div
            className="w-full max-w-md rounded-2xl border border-red-500/30 bg-slate-950 p-5 shadow-2xl space-y-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-start gap-3 min-w-0">
                <span className="mt-0.5 inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-red-950/70 border border-red-500/40 text-red-300">
                  <ExclamationTriangleIcon className="w-5 h-5" />
                </span>
                <div className="min-w-0">
                  <h3 id="ref-not-found-title" className="text-sm sm:text-base font-bold text-slate-100">Activity not found</h3>
                  <p className="mt-1 text-[11px] sm:text-xs text-slate-400 leading-relaxed break-words">
                    <span className="font-semibold text-red-300">“{notFoundRow.itemTitle}”</span> does not exist in
                    this room's <span className="font-mono uppercase">{notFoundRow.category || 'selected'}</span> category.
                    Check the name, or schedule it as a future reference so it applies automatically once its marks are uploaded.
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={closeNotFound}
                className="shrink-0 inline-flex h-8 w-8 items-center justify-center rounded-lg border border-white/10 text-slate-400 hover:text-slate-100 hover:bg-white/5"
                aria-label="Close"
              >
                <XMarkIcon className="w-4 h-4" />
              </button>
            </div>
            <div className="flex flex-col sm:flex-row gap-2">
              <button
                type="button"
                onClick={retryFromPopup}
                className="lm-btn-ghost flex-1 !py-2 text-xs"
              >
                Try again
              </button>
              <button
                type="button"
                onClick={() => { onUpdateRow(notFoundIdx, { isFuture: true }); closeNotFound(); }}
                className="lm-btn flex-1 !py-2 text-xs"
              >
                Add future reference
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default RefGradingPanel;
