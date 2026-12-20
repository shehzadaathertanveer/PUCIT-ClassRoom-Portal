import { BeakerIcon, BookOpenIcon, ShieldCheckIcon } from '@heroicons/react/24/outline';

/**
 * Shared boot / loading screen in the Liquid Metal visual language.
 *
 * Used for the protected-route gate, lazy-route suspense fallback and the
 * data-sync gates inside classroom, labroom and spreadsheet pages so the whole
 * portal shares one polished loading experience instead of a bare card.
 */
const TONES = {
  portal: { badge: 'Secure Portal', icon: ShieldCheckIcon },
  classroom: { badge: 'Classroom Workspace', icon: BookOpenIcon },
  lab: { badge: 'Lab Workspace', icon: BeakerIcon },
};

export default function LoadingScreen({
  status = 'Loading portal…',
  tone = 'portal',
  compact = false,
}) {
  const meta = TONES[tone] || TONES.portal;
  const BadgeIcon = meta.icon;

  return (
    <div
      role="status"
      aria-live="polite"
      aria-busy="true"
      className={`lm-canvas lm-boot relative isolate flex w-full flex-col items-center justify-center overflow-hidden px-5 text-slate-100 ${
        compact ? 'min-h-[62vh] py-12' : 'min-h-dvh py-10'
      }`}
    >
      <div className="lm-ambient" aria-hidden="true" />
      <div className="lm-topline" aria-hidden="true" />
      <div className="lm-boot-beams" aria-hidden="true" />

      <div className="lm-boot-content relative z-10 flex w-full max-w-md flex-col items-center gap-5 text-center">
        <div className="lm-boot-logo" aria-hidden="true">
          <span className="lm-boot-logo-frame">
            <img src="/icons/icon-192x192.png" alt="" />
          </span>
        </div>

        <div className="space-y-1.5">
          <p className="lm-boot-eyebrow">{meta.badge}</p>
          <h1 className="lm-boot-title">PUCIT Classroom &amp; Lab Portal</h1>
        </div>

        <div className="lm-boot-card w-full space-y-4 px-5 py-4">
          <div className="lm-boot-progress" aria-hidden="true">
            <span />
          </div>
          <p className="flex items-center justify-center gap-2 font-mono text-[11px] uppercase tracking-[0.18em] text-slate-300">
            <span className="lm-boot-dot" aria-hidden="true" />
            <span>{status}</span>
          </p>
          <div className="lm-boot-chips" aria-hidden="true">
            <span className="lm-boot-chip" style={{ width: '3.6rem' }} />
            <span className="lm-boot-chip" style={{ width: '2.4rem' }} />
            <span className="lm-boot-chip" style={{ width: '4.4rem' }} />
            <span className="lm-boot-chip" style={{ width: '2rem' }} />
          </div>
        </div>

        <p className="lm-boot-foot">
          <BadgeIcon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          Liquid Metal Workspace · Loading securely
        </p>
      </div>
    </div>
  );
}
