import GradeBadge from './GradeBadge';

const num = (value) => (Number.isFinite(Number(value)) ? Number(value) : 0);
const fmt = (value) => num(value).toFixed(2);

/**
 * Student-facing "current solid marks" summary shared by classrooms and labs.
 *
 * `marks` is the authoritative object returned by the backend:
 *   { obtained, total, percentage, letterGrade, gradePoint,
 *     gradedObtained, gradedTotal, gradedPercentage,
 *     components: [{ label, solidMarks, maxMarks, percentage, graded }] }
 *
 * The headline is the student's current solid marks out of the room's total
 * marks. Pending components still count as 0 in that standing (matching the
 * official grade), while the component tiles clearly mark them as pending so
 * "not graded yet" is never mistaken for a real zero.
 */
export default function CurrentMarksCard({ roomType = 'classroom', marks }) {
  if (!marks) return null;

  const isLab = roomType === 'lab';
  const obtained = num(marks.obtained ?? marks.overallMarks ?? marks.finalMarks);
  const total = num(marks.total ?? marks.totalMarks);
  const percentage = num(marks.percentage ?? (total > 0 ? (obtained / total) * 100 : 0));
  const pctClamped = Math.max(0, Math.min(100, percentage));

  const components = Array.isArray(marks.components) ? marks.components : [];
  const pendingCount = components.filter((c) => !c.graded).length;
  const gradedTotal = num(marks.gradedTotal);
  const gradedObtained = num(marks.gradedObtained);
  const gradedPercentage = num(marks.gradedPercentage);
  const hasGradedWork = gradedTotal > 0 || components.some((c) => c.graded);
  const partiallyGraded = hasGradedWork && gradedTotal > 0 && Math.abs(gradedTotal - total) > 0.01;

  const tone = isLab
    ? {
        shell: 'border-sky-400/25 bg-gradient-to-br from-sky-500/[0.13] via-slate-900/70 to-slate-950/40',
        accent: 'text-sky-200',
        strong: 'text-sky-100',
        bar: 'from-sky-400 to-cyan-200',
        tile: 'border-sky-400/15',
      }
    : {
        shell: 'border-amber-400/25 bg-gradient-to-br from-amber-500/[0.13] via-slate-900/70 to-slate-950/40',
        accent: 'text-amber-200',
        strong: 'text-amber-100',
        bar: 'from-amber-400 to-orange-200',
        tile: 'border-amber-400/15',
      };

  return (
    <section
      className={`relative overflow-hidden rounded-2xl border p-4 sm:p-5 space-y-4 shadow-[inset_0_1px_0_rgb(255_255_255/0.06)] ${tone.shell}`}
      aria-label="Current solid marks"
    >
      <div className="pointer-events-none absolute -right-16 -top-20 h-44 w-44 rounded-full bg-white/[0.045] blur-2xl" />

      <div className="relative flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <p className={`lm-field-label !text-[10px] tracking-[0.16em] ${tone.accent}`}>
              {isLab ? 'Current Lab Solid Marks' : 'Current Solid Marks'}
            </p>
            {pendingCount > 0 && (
              <span className="rounded-full border border-white/10 bg-white/[0.04] px-2 py-0.5 font-mono text-[9px] font-bold uppercase tracking-wider text-slate-400">
                {pendingCount} pending
              </span>
            )}
          </div>

          <div className="mt-1.5 flex flex-wrap items-end gap-x-2 gap-y-1">
            <span className={`font-mono text-4xl sm:text-[2.75rem] font-black leading-none tracking-tight ${tone.strong}`}>
              {fmt(obtained)}
            </span>
            <span className="pb-1 font-mono text-sm sm:text-base font-bold text-slate-400">
              / {fmt(total)} marks
            </span>
          </div>

          <p className="mt-2 text-[11px] sm:text-xs leading-relaxed text-slate-400">
            {hasGradedWork
              ? partiallyGraded
                ? `Based on ${fmt(gradedTotal)} graded marks so far (${fmt(gradedObtained)} earned, ${gradedPercentage.toFixed(2)}%). Pending components count as 0 in the overall standing.`
                : `All graded components included. Marks are out of the total ${fmt(total)} solid marks.`
              : 'Marks will appear here as soon as your teacher posts the first component.'}
          </p>
        </div>

        <div className="flex shrink-0 flex-row items-center gap-3 sm:flex-col sm:items-end">
          <span className={`font-mono text-2xl sm:text-3xl font-black leading-none ${tone.strong}`}>
            {percentage.toFixed(2)}<small className="ml-0.5 text-sm text-slate-400">%</small>
          </span>
          <GradeBadge grade={marks.letterGrade} gradePoint={marks.gradePoint} />
        </div>
      </div>

      <div className="relative space-y-1.5">
        <div className="h-2 w-full overflow-hidden rounded-full bg-black/35">
          <div
            className={`h-full rounded-full bg-gradient-to-r transition-all duration-500 ${tone.bar}`}
            style={{ width: `${pctClamped}%` }}
          />
        </div>
        <div className="flex items-center justify-between gap-2 font-mono text-[10px] text-slate-500">
          <span>{pctClamped.toFixed(2)}% of {fmt(total)} marks</span>
          <span>{fmt(Math.max(total - obtained, 0))} marks remaining</span>
        </div>
      </div>

      {components.length > 0 && (
        <div className="relative border-t border-white/[0.07] pt-3.5 space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="lm-field-label !text-[10px]">Solid marks breakdown</span>
            <span className="font-mono text-[10px] text-slate-500">
              {gradedTotal > 0
                ? `${fmt(gradedObtained)} / ${fmt(gradedTotal)} from graded work`
                : 'No components graded yet'}
            </span>
          </div>

          <div className="grid grid-cols-1 min-[360px]:grid-cols-2 lg:grid-cols-3 gap-2">
            {components.map((comp, index) => {
              const compMax = num(comp.maxMarks);
              const compPct = Math.max(0, Math.min(100, num(comp.percentage)));
              const compSolid = num(comp.solidMarks);
              const graded = comp.graded === true;
              return (
                <div
                  key={`${comp.label || comp.key || 'component'}-${index}`}
                  className={`min-w-0 rounded-xl border bg-black/25 p-2.5 ${tone.tile} ${
                    graded ? '' : 'opacity-70'
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <span className="min-w-0 truncate text-[10px] font-bold uppercase tracking-wider text-slate-300" title={comp.label}>
                      {comp.label}
                    </span>
                    <span className={`shrink-0 font-mono text-[10px] font-bold ${
                      graded ? tone.accent : 'text-slate-500'
                    }`}>
                      {graded ? `${compPct.toFixed(2)}%` : 'Pending'}
                    </span>
                  </div>
                  <div className="mt-1.5 flex items-baseline gap-1 font-mono">
                    <span className={`text-base font-black leading-none ${graded ? 'text-slate-100' : 'text-slate-500'}`}>
                      {graded ? fmt(compSolid) : '—'}
                    </span>
                    <span className="text-[10px] font-semibold text-slate-500">/ {fmt(compMax)}</span>
                  </div>
                  <div className="mt-2 h-1 w-full overflow-hidden rounded-full bg-white/[0.07]">
                    <div
                      className={`h-full rounded-full bg-gradient-to-r ${tone.bar}`}
                      style={{ width: `${graded ? compPct : 0}%` }}
                    />
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </section>
  );
}
