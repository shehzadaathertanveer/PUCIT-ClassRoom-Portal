/**
 * Three compact "tablet" bubbles showing the class Min / Avg / Max of a graded
 * entity. Replaces the old single dense line ("Min 0 · Avg 12.5 · Max 20") that
 * was hard to scan. Staff additionally see the roll number of the student who
 * scored the minimum and the maximum, so the topper and the lowest scorer are
 * identifiable at a glance.
 *
 * `stats` accepts either the rich shape from utils/markStats
 * (`{ min: { marks, pct }, max: { marks, pct }, average: { marks, pct } }`) or the
 * plain numeric shape (`{ min, max, average }`).
 */

const ACCENTS = {
  orange: {
    avg: 'border-amber-400/25 bg-amber-500/[0.08] text-amber-100',
    label: 'text-amber-300',
  },
  blue: {
    avg: 'border-sky-400/25 bg-sky-500/[0.08] text-sky-100',
    label: 'text-sky-300',
  },
  cyan: {
    avg: 'border-cyan-400/25 bg-cyan-500/[0.08] text-cyan-100',
    label: 'text-cyan-300',
  },
  emerald: {
    avg: 'border-emerald-400/25 bg-emerald-500/[0.08] text-emerald-100',
    label: 'text-emerald-300',
  },
};

const readValue = (entry, mode) => {
  if (entry === null || entry === undefined) return 0;
  if (typeof entry === 'object') return Number(mode === 'pct' ? entry.pct : entry.marks) || 0;
  return Number(entry) || 0;
};

const StatRangeBubbles = ({
  stats,
  mode = 'pct',
  total = 0,
  showStudents = false,
  accent = 'orange',
  className = '',
}) => {
  if (!stats) return null;
  const theme = ACCENTS[accent] || ACCENTS.orange;
  const suffix = mode === 'pct' ? '%' : '';
  const minValue = readValue(stats.min, mode);
  const avgValue = readValue(stats.average, mode);
  const maxValue = readValue(stats.max, mode);
  const count = Number(stats.count) || 0;

  const bubbles = [
    {
      key: 'min',
      label: 'Min',
      value: minValue,
      student: stats.minStudent,
      tone: 'border-rose-400/18 bg-rose-500/[0.05] text-rose-100',
      labelTone: 'text-rose-300/80',
    },
    {
      key: 'avg',
      label: 'Avg',
      value: avgValue,
      student: null,
      tone: theme.avg,
      labelTone: theme.label,
    },
    {
      key: 'max',
      label: 'Max',
      value: maxValue,
      student: stats.maxStudent,
      tone: 'border-emerald-400/20 bg-emerald-500/[0.06] text-emerald-100',
      labelTone: 'text-emerald-300/85',
    },
  ];

  const studentLabel = (student) =>
    student && (student.rollNo || student.name) ? student.rollNo || student.name : '';
  const hasStudents = showStudents && bubbles.some((bubble) => studentLabel(bubble.student));

  // When a student is shown, three narrow columns squeeze a full roll number
  // (e.g. BITF26A001) into an ellipsis. A stacked list gives the roll number
  // the whole row to wrap onto, so staff can always read it in full.
  if (hasStudents) {
    return (
      <div className={`space-y-1 min-w-0 ${className}`}>
        {bubbles.map((bubble) => {
          const label = studentLabel(bubble.student);
          return (
            <div
              key={bubble.key}
              className={`flex items-center gap-2 min-w-0 rounded-lg border px-2 py-1 ${bubble.tone}`}
            >
              <span className={`shrink-0 w-8 text-[9px] font-bold uppercase tracking-[0.12em] ${bubble.labelTone}`}>
                {bubble.label}
              </span>
              <span className="shrink-0 font-mono text-xs font-black tabular-nums leading-none sm:text-sm">
                {Number(bubble.value).toFixed(2)}{suffix}
              </span>
              {label && (
                <span
                  className="ml-auto min-w-0 break-all text-right font-mono text-[10px] leading-tight text-slate-400"
                  title={bubble.student.name || label}
                >
                  {label}
                </span>
              )}
            </div>
          );
        })}
        {mode === 'marks' && Number(total) > 0 && (
          <span className="block text-right font-mono text-[9px] text-slate-500">
            out of {Number(total)} · {count} graded
          </span>
        )}
      </div>
    );
  }

  return (
    <div className={`grid grid-cols-3 gap-1.5 min-w-0 ${className}`}>
      {bubbles.map((bubble) => (
        <div
          key={bubble.key}
          className={`min-w-0 rounded-xl border px-1.5 py-1.5 text-center ${bubble.tone}`}
        >
          <span className={`block text-[8px] font-bold uppercase tracking-[0.14em] ${bubble.labelTone}`}>
            {bubble.label}
          </span>
          <span className="block font-mono text-xs font-black leading-tight sm:text-sm">
            {Number(bubble.value).toFixed(2)}{suffix}
          </span>
        </div>
      ))}
      {mode === 'marks' && Number(total) > 0 && (
        <span className="col-span-3 block text-right font-mono text-[9px] text-slate-500">
          out of {Number(total)} · {count} graded
        </span>
      )}
    </div>
  );
};

export default StatRangeBubbles;
