import { normalizeBypassedRefMode, BYPASSED_REF_MODES } from '../utils/refGrading';

const OPTIONS = [
  {
    value: BYPASSED_REF_MODES.ORIGINAL,
    label: 'Original marks',
    title: 'Use the bypassed source activity\'s original marks for this reference.',
  },
  {
    value: BYPASSED_REF_MODES.FULL,
    label: '100% score',
    title: 'Give the bypassed source activity a 100% score in this reference.',
  },
];

/**
 * Per-student choice shown on a referencing activity only when one of its
 * referenced source activities is bypassed for that student.
 */
const BypassedRefModeControl = ({ value, onChange, disabled = false, accent = 'orange' }) => {
  const mode = normalizeBypassedRefMode(value);
  const activeCls = accent === 'blue'
    ? 'border-sky-400/70 bg-sky-500/20 text-sky-100'
    : 'border-orange-400/70 bg-orange-500/20 text-orange-100';

  return (
    <div className="mt-1.5 space-y-1" role="radiogroup" aria-label="Bypassed referenced activity handling">
      <span className="block text-[9px] sm:text-[10px] font-semibold uppercase tracking-wide text-slate-400">
        Bypassed reference
      </span>
      <div className="flex flex-wrap items-center justify-center gap-1">
        {OPTIONS.map((opt) => {
          const selected = mode === opt.value;
          return (
            <button
              key={opt.value}
              type="button"
              role="radio"
              aria-checked={selected}
              title={opt.title}
              disabled={disabled}
              onClick={() => {
                if (!disabled && !selected) onChange(opt.value);
              }}
              className={`rounded-md border px-1.5 py-1 text-[9px] sm:text-[10px] font-semibold leading-tight transition-colors disabled:cursor-not-allowed disabled:opacity-60 ${
                selected
                  ? activeCls
                  : 'border-white/10 bg-white/[0.03] text-slate-400 hover:border-white/25 hover:text-slate-200'
              }`}
            >
              {opt.label}
            </button>
          );
        })}
      </div>
    </div>
  );
};

export default BypassedRefModeControl;
