const THEME_CLASS = {
  classroom: 'lm-room-theme-classroom',
  lab: 'lm-room-theme-lab',
};

const skeletonStyle = (delay, style) => {
  const out = {};
  if (delay) out.animationDelay = `${delay}ms`;
  if (style) Object.assign(out, style);
  return out;
};

function Line({ className = '', delay = 0, style }) {
  return (
    <span
      aria-hidden="true"
      className={`lm-skel block rounded-full ${className}`}
      style={skeletonStyle(delay, style)}
    />
  );
}

function Block({ className = '', delay = 0, style }) {
  return (
    <span
      aria-hidden="true"
      className={`lm-skel block ${className}`}
      style={skeletonStyle(delay, style)}
    />
  );
}

function PortalSkeleton({ status, admin = false }) {
  return (
    <div
      role="status"
      aria-live="polite"
      aria-busy="true"
      className="lm-canvas relative isolate flex min-h-dvh flex-col overflow-hidden px-4 py-4 text-slate-100 sm:px-6 sm:py-6 lg:px-8 lg:py-8"
    >
      <span className="sr-only">{status}</span>
      <div className="lm-ambient" aria-hidden="true" />
      <div className="lm-topline" aria-hidden="true" />

      <div className="relative z-10 mx-auto flex w-full max-w-6xl flex-1 flex-col">
        <header className="lm-card lm-hero relative z-10 w-full px-4 py-5 sm:px-6 sm:py-6 lg:px-8">
          <div className="relative z-10 flex flex-col gap-5">
            <div className="flex flex-col justify-between gap-5 lg:flex-row lg:items-start">
              <div className="flex min-w-0 flex-col items-center gap-3.5 sm:flex-row sm:items-start sm:gap-4">
                <Block className="h-14 w-14 shrink-0 rounded-2xl sm:h-16 sm:w-16" />
                <div className="flex min-w-0 flex-col items-center gap-2 sm:items-start">
                  <Line className="h-2.5 w-24" delay={40} />
                  <Line className="h-7 w-64 max-w-full rounded-lg sm:h-8 sm:w-80" delay={80} />
                  <div className="flex flex-wrap items-center justify-center gap-1.5 pt-1 sm:justify-start">
                    <Line className="h-6 w-28" delay={120} />
                    <Line className="h-6 w-20" delay={150} />
                    <Line className="h-6 w-32 max-w-full" delay={180} />
                  </div>
                </div>
              </div>
              {!admin && (
                <div className="flex flex-wrap items-center justify-center gap-2 lg:justify-end">
                  <Line className="h-10 w-32" delay={140} />
                  <Line className="h-10 w-24" delay={180} />
                  <Line className="h-10 w-24" delay={220} />
                </div>
              )}
            </div>

            {admin ? (
              <div className="flex flex-wrap gap-2 border-t border-white/[0.07] pt-4">
                {[128, 92, 116, 102, 128, 110, 138, 92].map((w, i) => (
                  <Line key={i} className="h-10 shrink-0" style={{ width: w }} delay={140 + i * 40} />
                ))}
              </div>
            ) : (
              <div className="flex flex-col gap-3 border-t border-white/[0.07] pt-5 xl:flex-row xl:items-center">
                <Line className="mx-auto h-2.5 w-28 shrink-0 xl:mx-0" delay={160} />
                <div className="grid flex-1 grid-cols-1 gap-2.5 sm:grid-cols-3">
                  {[0, 1, 2].map((i) => (
                    <div key={i} className="lm-inset flex items-center gap-3 p-3 sm:p-3.5">
                      <Block className="h-9 w-9 shrink-0 rounded-xl" delay={180 + i * 80} />
                      <div className="min-w-0 flex-1 space-y-1.5">
                        <Line className="h-2 w-20 max-w-full" delay={200 + i * 80} />
                        <Line className="h-5 w-8 rounded-md" delay={220 + i * 80} />
                      </div>
                      <Line className="h-2 w-6 shrink-0" delay={240 + i * 80} />
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        </header>

        {admin && (
          <>
            <section className="mt-6 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <Line className="h-2.5 w-52" delay={60} />
                <Line className="h-8 w-52" delay={90} />
              </div>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
                {[0, 1, 2, 3].map((i) => (
                  <div key={i} className="lm-card min-w-0 space-y-2.5 p-4">
                    <Line className="mx-auto h-2 w-24 max-w-full" delay={100 + i * 60} />
                    <Line className="mx-auto h-7 w-12 rounded-md" delay={120 + i * 60} />
                    <Line className="mx-auto h-2 w-20 max-w-full" delay={140 + i * 60} />
                  </div>
                ))}
              </div>
            </section>

            <section className="lm-card mt-4 min-w-0 space-y-3 p-4 sm:p-5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="min-w-0 space-y-1.5">
                  <Line className="h-2.5 w-40 max-w-full" delay={120} />
                  <Line className="h-2 w-56 max-w-full" delay={140} />
                </div>
                <Line className="h-2 w-48 max-w-[40%]" delay={160} />
              </div>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <Block className="h-10 w-full rounded-xl" delay={180} />
                <Block className="h-10 w-full rounded-xl" delay={210} />
              </div>
            </section>
          </>
        )}

        <section className="mt-8 sm:mt-10">
          <div className="flex items-end justify-between gap-4">
            <div className="min-w-0 space-y-2">
              <Line className="h-2.5 w-28" delay={60} />
              <Line className="h-6 w-56 max-w-full rounded-lg sm:h-7 sm:w-72" delay={100} />
            </div>
            <div className="hidden shrink-0 items-center gap-2 sm:flex">
              <Line className="h-8 w-24" delay={120} />
              <Line className="h-8 w-24" delay={160} />
            </div>
          </div>

          <div className="mt-5 grid grid-cols-1 gap-4 sm:gap-5 md:grid-cols-2 lg:grid-cols-3">
            {[0, 1, 2].map((i) => {
              const accent = i === 0
                ? { '--room-hex': '#f4b978', '--room-wash': 'rgb(244 185 120 / 0.18)' }
                : { '--room-hex': '#74b5ff', '--room-wash': 'rgb(116 181 255 / 0.18)' };
              const base = i * 120;
              return (
                <div key={i} className="lm-course-card p-4 sm:p-5" style={accent}>
                  <div className="space-y-4">
                    <div className="flex items-center gap-1.5">
                      <Line className="h-5 w-16" delay={base + 40} />
                      <Line className="h-5 w-24" delay={base + 70} />
                      <Line className="ml-auto h-5 w-16" delay={base + 100} />
                    </div>
                    <Line className="h-6 w-4/5 max-w-full rounded-lg" delay={base + 80} />
                    <Line className="h-5 w-24" delay={base + 110} />
                    <div className="lm-inset flex items-center gap-3 p-3.5 sm:p-4">
                      <Block className="h-9 w-9 shrink-0 rounded-full" delay={base + 140} />
                      <div className="min-w-0 flex-1 space-y-1.5">
                        <Line className="h-2 w-36 max-w-full" delay={base + 160} />
                        <Line className="h-3.5 w-28 max-w-full" delay={base + 180} />
                        <Line className="h-2 w-40 max-w-full" delay={base + 200} />
                      </div>
                    </div>
                    <div className="space-y-2">
                      <div className="flex items-center justify-between gap-3">
                        <Line className="h-2.5 w-24" delay={base + 220} />
                        <Line className="h-2.5 w-10" delay={base + 240} />
                      </div>
                      <Block className="h-1.5 w-full rounded-full" delay={base + 260} />
                    </div>
                    <div className="flex items-center justify-between gap-3 border-t border-white/[0.07] pt-4">
                      <Line className="h-2.5 w-16" delay={base + 280} />
                      <Line className="h-9 w-28" delay={base + 300} />
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </section>

        <div className="mt-auto flex items-center justify-center pt-10">
          <Line className="h-2.5 w-44 max-w-full" delay={320} />
        </div>
      </div>
    </div>
  );
}

function RoomSkeleton({ tone, status, showComposer = true }) {
  const themeClass = THEME_CLASS[tone] || THEME_CLASS.classroom;

  return (
    <div
      role="status"
      aria-live="polite"
      aria-busy="true"
      className={`lm-room-page ${themeClass} lm-canvas relative isolate flex min-h-dvh flex-col overflow-x-hidden px-4 py-4 text-slate-100 sm:px-6 sm:py-5 lg:px-8`}
    >
      <span className="sr-only">{status}</span>
      <div className="lm-ambient" aria-hidden="true" />
      <div className="lm-topline" aria-hidden="true" />

      <header className="lm-room-header sticky top-0 z-30 -mx-4 px-4 pb-2.5 pt-3 sm:-mx-6 sm:px-6 sm:pt-4 lg:-mx-8 lg:px-8">
        <div className="mx-auto flex w-full max-w-6xl flex-col gap-2.5">
          <div className="flex min-w-0 items-center gap-2 sm:gap-3">
            <Line className="h-9 w-[4.6rem] shrink-0" delay={20} />
            <Block className="hidden h-10 w-10 shrink-0 rounded-2xl sm:block" delay={40} />
            <div className="min-w-0 flex-1 space-y-1.5">
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                <Line className="h-5 w-48 max-w-[58vw] rounded-lg sm:h-6 sm:w-64" delay={60} />
                <Line className="h-5 w-16 shrink-0" delay={80} />
              </div>
              <Line className="h-2.5 w-36 max-w-[70vw]" delay={100} />
            </div>
          </div>
          <div className="flex gap-2 overflow-hidden px-0.5 pb-0.5">
            {[92, 76, 118, 98, 104, 70].map((w, i) => (
              <Line key={i} className="h-9 shrink-0" style={{ width: w }} delay={120 + i * 60} />
            ))}
          </div>
        </div>
      </header>

      <main className="relative z-10 mx-auto mt-3 flex w-full max-w-6xl flex-1 flex-col gap-4 sm:mt-4 sm:gap-5">
        <section className="lm-panel min-w-0 space-y-4 p-4 sm:p-5 lg:p-6">
          <div className="flex items-center gap-2.5 border-b border-white/[0.08] pb-3">
            <Block className="h-9 w-9 shrink-0 rounded-xl" delay={80} />
            <div className="min-w-0 flex-1 space-y-1.5">
              <Line className="h-2 w-24" delay={100} />
              <Line className="h-3.5 w-36 max-w-full rounded-md" delay={120} />
            </div>
            <Line className="hidden h-2.5 w-20 sm:block" delay={140} />
          </div>
          {showComposer ? (
            <div className="lm-composer min-w-0 space-y-3 p-3.5 sm:p-4">
              <Block className="h-11 w-full rounded-xl" delay={140} />
              <Block className="h-20 w-full rounded-xl" delay={180} />
              <div className="flex flex-wrap items-center justify-between gap-2">
                <Line className="h-8 w-40 max-w-[60%]" delay={220} />
                <Line className="h-9 w-28" delay={250} />
              </div>
              <div className="lm-inset flex min-h-[4.5rem] flex-col items-center justify-center gap-2 p-3.5">
                <Line className="h-2.5 w-40 max-w-full" delay={280} />
                <Line className="h-2 w-24 max-w-full" delay={310} />
              </div>
            </div>
          ) : (
            <div className="lm-inset space-y-2.5 p-4">
              <div className="flex items-center justify-between gap-2">
                <Line className="h-3.5 w-48 max-w-[65%]" delay={140} />
                <Line className="h-2.5 w-24" delay={170} />
              </div>
              <Line className="h-2.5 w-full" delay={200} />
              <Line className="h-2.5 w-4/5" delay={230} />
            </div>
          )}
        </section>

        <div className="lm-tab-dock min-w-0 p-2">
          <div className="flex gap-2 overflow-hidden px-0.5">
            {[88, 108, 104, 92].map((w, i) => (
              <Line key={i} className="h-9 shrink-0" style={{ width: w }} delay={300 + i * 60} />
            ))}
          </div>
        </div>

        <div className="grid grid-cols-1 items-start gap-4 sm:gap-6 lg:grid-cols-3">
          <section className="lm-panel order-2 min-w-0 space-y-5 p-4 sm:p-6 lg:order-1 lg:col-span-2">
            <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
              <div className="flex min-w-0 items-start gap-3">
                <Block className="h-10 w-10 shrink-0 rounded-2xl" delay={320} />
                <div className="min-w-0 flex-1 space-y-2">
                  <Line className="h-2 w-24" delay={340} />
                  <Line className="h-4 w-56 max-w-full rounded-md sm:h-5 sm:w-72" delay={360} />
                  <Line className="h-2.5 w-64 max-w-full" delay={380} />
                </div>
              </div>
              <Line className="h-7 w-28 shrink-0" delay={400} />
            </div>

            <div className="lm-subcard min-w-0 space-y-3 p-3.5 sm:p-4">
              <div className="flex items-center justify-between gap-2">
                <Line className="h-2.5 w-32" delay={400} />
                <Line className="h-2.5 w-24" delay={420} />
              </div>
              <Block className="h-2 w-full rounded-full" delay={440} />
              <div className="flex flex-wrap gap-1.5">
                <Line className="h-6 w-24" delay={460} />
                <Line className="h-6 w-28" delay={480} />
                <Line className="h-6 w-20" delay={500} />
              </div>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
              {[0, 1, 2, 3].map((i) => (
                <div key={i} className="lm-metric min-w-0 space-y-2">
                  <Line className="h-2 w-20 max-w-full" delay={500 + i * 70} />
                  <Line className="h-7 w-24 max-w-full rounded-md" delay={520 + i * 70} />
                  <Block className="h-1.5 w-full rounded-full" delay={540 + i * 70} />
                  <Line className="h-2 w-28 max-w-full" delay={560 + i * 70} />
                </div>
              ))}
            </div>

            <div className="lm-subcard min-w-0 space-y-3 p-3.5 sm:p-4">
              <div className="flex items-center justify-between gap-2">
                <Line className="h-2.5 w-40" delay={620} />
                <Line className="h-6 w-24" delay={640} />
              </div>
              <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                {[0, 1].map((i) => (
                  <div key={i} className="lm-inset min-w-0 space-y-3 p-3">
                    <Line className="h-2.5 w-32" delay={660 + i * 60} />
                    <Line className="h-8 w-full rounded-lg" delay={680 + i * 60} />
                    <Line className="h-8 w-full rounded-lg" delay={700 + i * 60} />
                    <Line className="h-8 w-full rounded-lg" delay={720 + i * 60} />
                  </div>
                ))}
              </div>
            </div>
          </section>

          <aside className="lm-profile-card order-1 min-w-0 p-4 sm:p-5 lg:order-2">
            <div className="lm-profile-banner">
              <Block className="h-12 w-12 shrink-0 rounded-[1.05rem]" delay={360} />
              <div className="min-w-0 flex-1 space-y-1.5">
                <Line className="h-2 w-20" delay={380} />
                <Line className="h-4 w-28 max-w-full rounded-md" delay={400} />
              </div>
              <Line className="h-6 w-16 shrink-0" delay={420} />
            </div>
            <div className="space-y-2">
              {[0, 1, 2, 3, 4].map((i) => (
                <div key={i} className="lm-profile-row">
                  <Line className="h-2 w-16 sm:w-20" delay={440 + i * 50} />
                  <Line className="h-3 w-24 max-w-[55%]" delay={460 + i * 50} />
                </div>
              ))}
            </div>
            <div className="mt-auto pt-2">
              <Line className="h-10 w-full" delay={620} />
            </div>
          </aside>
        </div>

        <div className="flex items-center justify-center pb-4 pt-2">
          <Line className="h-2.5 w-44 max-w-full" delay={640} />
        </div>
      </main>
    </div>
  );
}

function SheetSkeleton({ tone, status }) {
  const themeClass = THEME_CLASS[tone] || THEME_CLASS.classroom;
  const gridCols = 'grid-cols-[1.5rem_minmax(0,1fr)_3.25rem_3.5rem] sm:grid-cols-[2.25rem_minmax(0,1.3fr)_minmax(0,1fr)_4.5rem_5rem_4.5rem]';

  return (
    <div
      role="status"
      aria-live="polite"
      aria-busy="true"
      className={`${themeClass} lm-canvas relative isolate flex min-h-dvh flex-col overflow-hidden px-4 py-4 text-slate-100 sm:px-6 sm:py-5 lg:px-8`}
    >
      <span className="sr-only">{status}</span>
      <div className="lm-ambient" aria-hidden="true" />
      <div className="lm-topline" aria-hidden="true" />

      <div className="relative z-10 mx-auto flex w-full max-w-6xl flex-1 flex-col gap-4 sm:gap-5">
        <header className="lm-card w-full min-w-0 px-4 py-4 sm:px-5">
          <div className="flex flex-col justify-between gap-3 sm:flex-row sm:items-center">
            <div className="flex min-w-0 flex-col gap-2.5 sm:flex-row sm:items-center sm:gap-3">
              <Line className="h-9 w-[4.6rem] shrink-0 self-start" delay={20} />
              <div className="min-w-0 space-y-1.5">
                <Line className="h-4 w-52 max-w-full rounded-lg" delay={60} />
                <Line className="h-2.5 w-36 max-w-full" delay={80} />
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Line className="h-9 w-28 shrink-0" delay={100} />
              <Line className="h-9 w-32 shrink-0" delay={120} />
            </div>
          </div>
        </header>

        <section className="lm-card min-w-0 flex-1 space-y-5 p-4 sm:p-6">
          <div className="flex flex-col gap-3 rounded-2xl border border-white/[0.06] bg-white/[0.02] p-3 sm:flex-row sm:items-center sm:justify-between sm:p-3.5">
            <div className="min-w-0 space-y-1.5">
              <Line className="h-2 w-20" delay={100} />
              <Line className="h-3 w-32 max-w-full" delay={120} />
            </div>
            <div className="w-full min-w-0 space-y-2 sm:w-72">
              <Line className="h-2.5 w-24" delay={140} />
              <div className="grid grid-cols-3 gap-1.5">
                <Block className="h-8 rounded-lg" delay={160} />
                <Block className="h-8 rounded-lg" delay={180} />
                <Block className="h-8 rounded-lg" delay={200} />
              </div>
            </div>
          </div>

          <div className="flex flex-col gap-3 lg:flex-row lg:items-end">
            <div className="w-full space-y-2 lg:w-1/3">
              <Line className="h-2 w-24" delay={200} />
              <Block className="h-10 w-full rounded-xl" delay={220} />
            </div>
            <div className="w-full space-y-2 lg:w-1/4">
              <Line className="h-2 w-20" delay={230} />
              <Block className="h-10 w-full rounded-xl" delay={250} />
            </div>
            <div className="w-full space-y-2 lg:w-1/4">
              <Line className="h-2 w-24" delay={260} />
              <Block className="h-10 w-full rounded-xl" delay={280} />
            </div>
            <Line className="h-10 w-full shrink-0 lg:ml-auto lg:w-28" delay={300} />
          </div>

          <div className="overflow-hidden rounded-2xl border border-white/[0.07] bg-white/[0.015]">
            <div className={`grid ${gridCols} items-center gap-2 border-b border-white/[0.07] bg-white/[0.03] px-3 py-2.5 sm:gap-3 sm:px-4`}>
              <Line className="h-2 w-3" delay={260} />
              <Line className="h-2 w-16 max-w-full" delay={280} />
              <Line className="hidden h-2 w-14 sm:block" delay={300} />
              <Line className="h-2 w-12" delay={320} />
              <Line className="h-2 w-12" delay={340} />
              <Line className="hidden h-2 w-10 sm:block" delay={360} />
            </div>
            {[0, 1, 2, 3, 4, 5, 6, 7].map((i) => (
              <div
                key={i}
                className={`grid ${gridCols} items-center gap-2 border-b border-white/[0.05] px-3 py-2.5 last:border-b-0 sm:gap-3 sm:px-4`}
              >
                <Line className="h-2.5 w-4" delay={300 + i * 45} />
                <div className="min-w-0 space-y-1">
                  <Line className="h-3 w-4/5 max-w-[11rem]" delay={320 + i * 45} />
                  <Line className="h-2 w-1/2 max-w-[6rem] sm:hidden" delay={340 + i * 45} />
                </div>
                <Line className="hidden h-2.5 w-16 sm:block" delay={340 + i * 45} />
                <Block className="h-8 w-full rounded-lg" delay={360 + i * 45} />
                <Block className="h-8 w-full rounded-lg" delay={380 + i * 45} />
                <Line className="hidden h-5 w-14 sm:block" delay={400 + i * 45} />
              </div>
            ))}
          </div>
        </section>
      </div>
    </div>
  );
}

function AssignmentSkeleton({ status }) {
  return (
    <div
      role="status"
      aria-live="polite"
      aria-busy="true"
      className="lm-canvas relative isolate flex min-h-dvh flex-col overflow-hidden px-4 py-4 text-slate-100 sm:px-6 sm:py-6 lg:px-8"
    >
      <span className="sr-only">{status}</span>
      <div className="lm-ambient" aria-hidden="true" />
      <div className="lm-topline" aria-hidden="true" />

      <div className="relative z-10 mx-auto flex w-full max-w-6xl flex-1 flex-col gap-5">
        <section className="lm-card min-w-0 overflow-hidden p-5 sm:p-6 lg:p-7 space-y-6">
          <div className="flex flex-col gap-5 lg:flex-row lg:items-start lg:justify-between">
            <div className="flex min-w-0 gap-4">
              <Block className="h-12 w-12 shrink-0 rounded-2xl" delay={40} />
              <div className="min-w-0 flex-1 space-y-2.5">
                <div className="flex flex-wrap items-center gap-2">
                  <Line className="h-2.5 w-28" delay={60} />
                  <Line className="h-5 w-20" delay={80} />
                </div>
                <Line className="h-7 w-72 max-w-full rounded-lg sm:h-8" delay={100} />
                <div className="flex flex-wrap gap-2 pt-1">
                  <Line className="h-6 w-20 rounded-lg" delay={120} />
                  <Line className="h-6 w-16 rounded-lg" delay={140} />
                  <Line className="h-6 w-24 rounded-lg" delay={160} />
                </div>
              </div>
            </div>
            <div className="flex flex-wrap gap-2">
              <Line className="h-9 w-20" delay={120} />
              <Line className="h-9 w-28" delay={150} />
              <Line className="h-9 w-28" delay={180} />
            </div>
          </div>

          <div className="grid grid-cols-1 min-[350px]:grid-cols-2 gap-3 lg:grid-cols-4">
            {[0, 1, 2, 3].map((i) => (
              <div key={i} className="lm-inset px-3 py-3 space-y-2">
                <Line className="h-2 w-16" delay={160 + i * 40} />
                <Line className="h-4 w-24 rounded-md" delay={180 + i * 40} />
              </div>
            ))}
          </div>
        </section>

        <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
          <section className="lm-card min-w-0 p-5 sm:p-6 lg:col-span-2 space-y-3">
            <div className="flex items-start gap-3">
              <Block className="h-9 w-9 shrink-0 rounded-lg" delay={200} />
              <div className="min-w-0 flex-1 space-y-2.5">
                <Line className="h-2.5 w-24" delay={220} />
                <Line className="h-3 w-full" delay={240} />
                <Line className="h-3 w-11/12" delay={260} />
                <Line className="h-3 w-3/4" delay={280} />
              </div>
            </div>
          </section>
          <div className="lm-card p-4 space-y-3">
            <div className="flex items-center justify-between">
              <Line className="h-2.5 w-28" delay={240} />
              <Block className="h-4 w-4 rounded" delay={260} />
            </div>
            <Line className="h-7 w-44 rounded-lg" delay={280} />
            <Line className="h-2.5 w-48 max-w-full" delay={300} />
          </div>
        </div>

        <section className="lm-card min-w-0 space-y-4 p-5 sm:p-6">
          <div className="flex items-center justify-between gap-2">
            <Line className="h-4 w-44 max-w-full rounded-md" delay={320} />
            <Line className="h-8 w-24" delay={340} />
          </div>
          {[0, 1, 2].map((i) => (
            <div key={i} className="flex items-center gap-3 border-t border-white/[0.05] pt-3 first:border-t-0 first:pt-0">
              <Block className="h-9 w-9 shrink-0 rounded-full" delay={360 + i * 60} />
              <div className="min-w-0 flex-1 space-y-1.5">
                <Line className="h-3 w-36 max-w-full" delay={380 + i * 60} />
                <Line className="h-2 w-24" delay={400 + i * 60} />
              </div>
              <Line className="h-8 w-20 shrink-0" delay={420 + i * 60} />
            </div>
          ))}
        </section>
      </div>
    </div>
  );
}

function AuthFrame({ status, children }) {
  return (
    <div
      role="status"
      aria-live="polite"
      aria-busy="true"
      className="lm-canvas auth-shell relative flex min-h-dvh w-full flex-col items-center justify-between overflow-x-hidden px-4 py-5 text-slate-100 sm:px-6 sm:py-8 lg:px-8"
    >
      <span className="sr-only">{status}</span>
      <div className="lm-topline" aria-hidden="true" />
      <div className="lm-ambient" aria-hidden="true" />
      <div className="hidden sm:block" aria-hidden="true" />

      <div className="lm-card lm-auth-card relative z-10 my-auto w-full max-w-md space-y-5 p-5 sm:p-8">
        <div className="flex flex-col items-center gap-3">
          <Block className="h-16 w-16 rounded-2xl" delay={20} />
          <div className="flex w-full flex-col items-center gap-2">
            <Line className="h-7 w-52 max-w-full rounded-lg" delay={50} />
            <Line className="h-2.5 w-36" delay={80} />
          </div>
        </div>
        {children}
      </div>

      <div className="relative z-10 flex w-full flex-col items-center gap-2 pt-8">
        <Line className="h-2.5 w-64 max-w-full" delay={340} />
        <Line className="h-2 w-52 max-w-full" delay={360} />
      </div>
    </div>
  );
}

function AuthSkeleton({ status }) {
  return (
    <AuthFrame status={status}>
      <Block className="h-14 w-full rounded-xl" delay={110} />
      <div className="space-y-2">
        <Line className="h-2.5 w-24" delay={140} />
        <Block className="h-11 w-full rounded-xl" delay={160} />
      </div>
      <div className="flex items-center gap-3">
        <Line className="h-px flex-1 rounded-none" delay={180} />
        <Line className="h-2.5 w-12" delay={190} />
        <Line className="h-px flex-1 rounded-none" delay={180} />
      </div>
      <div className="space-y-2">
        <Line className="h-2.5 w-28" delay={200} />
        <Block className="h-11 w-full rounded-xl" delay={220} />
      </div>
      <div className="space-y-2">
        <div className="flex items-center justify-between gap-2">
          <Line className="h-2.5 w-20" delay={240} />
          <Line className="h-2.5 w-24" delay={260} />
        </div>
        <Block className="h-11 w-full rounded-xl" delay={280} />
      </div>
      <Block className="h-11 w-full rounded-xl" delay={310} />
      <div className="flex items-center justify-center gap-2 border-t border-white/[0.07] pt-4">
        <Line className="h-2.5 w-40 max-w-full" delay={330} />
      </div>
    </AuthFrame>
  );
}

function RegisterSkeleton({ status }) {
  return (
    <AuthFrame status={status}>
      <Block className="h-14 w-full rounded-xl" delay={110} />
      {[0, 1, 2, 3, 4].map((i) => (
        <div key={i} className="space-y-2">
          <Line className="h-2.5 w-32" delay={130 + i * 35} />
          <Block className="h-11 w-full rounded-xl" delay={150 + i * 35} />
        </div>
      ))}
      <Block className="h-11 w-full rounded-xl" delay={330} />
      <div className="flex items-center justify-center border-t border-white/[0.07] pt-4">
        <Line className="h-2.5 w-44 max-w-full" delay={350} />
      </div>
    </AuthFrame>
  );
}

function OtpSkeleton({ status }) {
  return (
    <AuthFrame status={status}>
      <Block className="h-16 w-full rounded-xl" delay={110} />
      <Block className="h-10 w-full rounded-xl" delay={140} />
      <div className="space-y-2 pt-1">
        <Line className="mx-auto h-2.5 w-36" delay={170} />
        <Block className="h-14 w-full rounded-xl" delay={200} />
      </div>
      <Block className="h-11 w-full rounded-xl" delay={240} />
      <div className="flex flex-col items-center gap-2 pt-2">
        <Line className="h-2.5 w-32" delay={270} />
        <Line className="h-8 w-28" delay={300} />
      </div>
    </AuthFrame>
  );
}

function ForgotPasswordSkeleton({ status }) {
  return (
    <AuthFrame status={status}>
      <div className="space-y-2">
        <Line className="h-2.5 w-28" delay={120} />
        <Block className="h-11 w-full rounded-xl" delay={150} />
      </div>
      <Block className="h-11 w-full rounded-xl" delay={190} />
      <div className="flex items-center justify-center border-t border-white/[0.07] pt-4">
        <Line className="h-3 w-24" delay={230} />
      </div>
    </AuthFrame>
  );
}

function ResetPasswordSkeleton({ status }) {
  return (
    <AuthFrame status={status}>
      {[0, 1].map((i) => (
        <div key={i} className="space-y-2">
          <Line className="h-2.5 w-32" delay={120 + i * 50} />
          <Block className="h-11 w-full rounded-xl" delay={150 + i * 50} />
        </div>
      ))}
      <Block className="h-11 w-full rounded-xl" delay={240} />
      <div className="flex items-center justify-center border-t border-white/[0.07] pt-4">
        <Line className="h-3 w-24" delay={270} />
      </div>
    </AuthFrame>
  );
}

function MaintenanceSkeleton({ status }) {
  return (
    <div
      role="status"
      aria-live="polite"
      aria-busy="true"
      className="lm-canvas relative flex min-h-dvh w-full items-center justify-center overflow-x-hidden px-4 py-6 sm:px-6 sm:py-8"
    >
      <span className="sr-only">{status}</span>
      <div className="lm-topline" aria-hidden="true" />
      <div className="lm-ambient" aria-hidden="true" />
      <div className="lm-card lm-auth-card relative z-10 w-full max-w-md space-y-5 p-5 text-center sm:p-8">
        <Block className="mx-auto h-16 w-16 rounded-2xl" delay={30} />
        <Line className="mx-auto h-7 w-52 rounded-lg" delay={60} />
        <Line className="mx-auto h-6 w-48" delay={90} />
        <div className="space-y-2">
          <Line className="mx-auto h-3 w-full" delay={120} />
          <Line className="mx-auto h-3 w-5/6" delay={150} />
        </div>
        <div className="space-y-3 pt-2">
          <Block className="h-11 w-full rounded-full" delay={180} />
          <Block className="h-11 w-full rounded-full" delay={210} />
        </div>
      </div>
    </div>
  );
}

/** The course cards in their final shape: one per column, same gaps. */
export function CourseCardsSkeleton({ status = 'Syncing academic portal…' }) {
  return (
    <div role="status" aria-live="polite" aria-busy="true" className="grid grid-cols-1 gap-4 sm:gap-5 md:grid-cols-2 lg:grid-cols-3">
      <span className="sr-only">{status}</span>
      {[0, 1, 2].map((i) => {
        const accent = i % 2 === 0
          ? { '--room-hex': '#f4b978', '--room-wash': 'rgb(244 185 120 / 0.18)' }
          : { '--room-hex': '#74b5ff', '--room-wash': 'rgb(116 181 255 / 0.18)' };
        const base = i * 120;
        return (
          <div key={i} className="lm-course-card p-4 sm:p-5" style={accent}>
            <div className="space-y-4">
              <div className="flex items-center gap-1.5">
                <Line className="h-5 w-16" delay={base + 40} />
                <Line className="h-5 w-24" delay={base + 70} />
                <Line className="ml-auto h-5 w-16" delay={base + 100} />
              </div>
              <Line className="h-6 w-4/5 max-w-full rounded-lg" delay={base + 80} />
              <Line className="h-5 w-24" delay={base + 110} />
              <div className="lm-inset flex items-center gap-3 p-3.5 sm:p-4">
                <Block className="h-9 w-9 shrink-0 rounded-full" delay={base + 140} />
                <div className="min-w-0 flex-1 space-y-1.5">
                  <Line className="h-2 w-36 max-w-full" delay={base + 160} />
                  <Line className="h-3.5 w-28 max-w-full" delay={base + 180} />
                  <Line className="h-2 w-40 max-w-full" delay={base + 200} />
                </div>
              </div>
              <div className="space-y-2">
                <div className="flex items-center justify-between gap-3">
                  <Line className="h-2.5 w-24" delay={base + 220} />
                  <Line className="h-2.5 w-10" delay={base + 240} />
                </div>
                <Block className="h-1.5 w-full rounded-full" delay={base + 260} />
              </div>
              <div className="flex items-center justify-between gap-3 border-t border-white/[0.07] pt-4">
                <Line className="h-2.5 w-16" delay={base + 280} />
                <Line className="h-9 w-28" delay={base + 300} />
              </div>
            </div>
          </div>
        );
      })}
    </div>
  );
}

/** Body-only portal skeleton. Dashboard pages paint the hero straight away,
 *  so only the course list needs a placeholder in its exact final shape. */
export function PortalBodySkeleton({ admin = false, status = 'Syncing academic portal…' }) {
  return (
    <div role="status" aria-live="polite" aria-busy="true" className="space-y-5">
      <span className="sr-only">{status}</span>
      {admin && (
        <>
          <div className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <Line className="h-2.5 w-52" delay={40} />
              <Line className="h-8 w-52" delay={60} />
            </div>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
              {[0, 1, 2, 3].map((i) => (
                <div key={i} className="lm-card min-w-0 space-y-2.5 p-4">
                  <Line className="mx-auto h-2 w-24 max-w-full" delay={80 + i * 50} />
                  <Line className="mx-auto h-7 w-12 rounded-md" delay={100 + i * 50} />
                  <Line className="mx-auto h-2 w-20 max-w-full" delay={120 + i * 50} />
                </div>
              ))}
            </div>
          </div>
          <div className="lm-card min-w-0 space-y-3 p-4 sm:p-5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="min-w-0 space-y-1.5">
                <Line className="h-2.5 w-40 max-w-full" delay={120} />
                <Line className="h-2 w-56 max-w-full" delay={140} />
              </div>
              <Line className="h-2 w-48 max-w-[40%]" delay={160} />
            </div>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <Block className="h-10 w-full rounded-xl" delay={180} />
              <Block className="h-10 w-full rounded-xl" delay={210} />
            </div>
          </div>
        </>
      )}

      <div className="flex flex-wrap items-end justify-between gap-3 pt-2">
        <div className="min-w-0 space-y-2">
          <Line className="h-2.5 w-28" delay={60} />
          <Line className="h-6 w-64 max-w-full rounded-lg" delay={90} />
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <Line className="h-8 w-24" delay={110} />
          <Line className="h-8 w-24" delay={130} />
        </div>
      </div>

      <CourseCardsSkeleton status={status} />
    </div>
  );
}

/** Reusable list-of-rows skeleton for modals (teachers, complaints, pending items, rechecks, roster). */
export function ListModalSkeleton({ rows = 4, showActions = true, status = 'Loading items…' }) {
  return (
    <div role="status" aria-live="polite" aria-busy="true" className="space-y-3">
      <span className="sr-only">{status}</span>
      {Array.from({ length: rows }).map((_, i) => {
        const base = i * 65;
        return (
          <div key={i} className="lm-inset p-3.5 sm:p-4 rounded-2xl flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="min-w-0 flex-1 space-y-2">
              <Line className="h-3.5 w-44 max-w-[80%]" delay={base} />
              <Line className="h-2.5 w-64 max-w-[95%]" delay={base + 30} />
              <Line className="h-2 w-32 max-w-[60%]" delay={base + 55} />
            </div>
            {showActions && (
              <div className="flex items-center gap-2 shrink-0">
                <Line className="h-8 w-20" delay={base + 40} />
                <Line className="h-8 w-20" delay={base + 70} />
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}

/** Compact panel skeleton for settings panels (Bypass Limits, Linking, Notice bars). */
export function CompactPanelSkeleton({ rows = 3, status = 'Loading settings…' }) {
  return (
    <div role="status" aria-live="polite" aria-busy="true" className="space-y-3 py-1">
      <span className="sr-only">{status}</span>
      <div className="flex items-center justify-between gap-3">
        <Line className="h-3 w-36" delay={20} />
        <Line className="h-5 w-24" delay={50} />
      </div>
      <Line className="h-2.5 w-full max-w-md" delay={70} />
      <div className="space-y-2">
        {Array.from({ length: rows }).map((_, i) => (
          <div key={i} className="lm-inset p-3 rounded-xl flex items-center justify-between gap-3">
            <div className="min-w-0 flex-1 space-y-1.5">
              <Line className="h-3 w-32 max-w-[75%]" delay={90 + i * 50} />
              <Line className="h-2 w-48 max-w-[90%]" delay={110 + i * 50} />
            </div>
            <Block className="h-8 w-20 shrink-0 rounded-lg" delay={130 + i * 50} />
          </div>
        ))}
      </div>
    </div>
  );
}

/** Skeleton for AttendancePanel body (menu / dates / roster table). */
export function AttendanceBodySkeleton({ rows = 6, status = 'Loading attendance…' }) {
  return (
    <div role="status" aria-live="polite" aria-busy="true" className="space-y-4">
      <span className="sr-only">{status}</span>
      <div className="flex flex-wrap items-center justify-between gap-2.5">
        <div className="flex flex-wrap items-center gap-2">
          <Line className="h-9 w-28" delay={20} />
          <Line className="h-9 w-36" delay={50} />
        </div>
        <div className="flex items-center gap-2">
          <Line className="h-9 w-24" delay={80} />
          <Line className="h-9 w-28" delay={110} />
        </div>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
        {[0, 1, 2].map((i) => (
          <div key={i} className="lm-inset p-3.5 space-y-2">
            <Line className="h-2 w-20" delay={100 + i * 50} />
            <Line className="h-5 w-16 rounded-md" delay={130 + i * 50} />
          </div>
        ))}
      </div>

      <div className="overflow-hidden rounded-2xl border border-white/[0.07] bg-white/[0.015]">
        <div className="grid grid-cols-[6rem_minmax(0,1fr)_5rem] items-center gap-3 border-b border-white/[0.07] bg-white/[0.03] px-3.5 py-2.5">
          <Line className="h-2 w-14" delay={160} />
          <Line className="h-2 w-24" delay={180} />
          <Line className="ml-auto h-2 w-12" delay={200} />
        </div>
        {Array.from({ length: rows }).map((_, i) => (
          <div key={i} className="grid grid-cols-[6rem_minmax(0,1fr)_5rem] items-center gap-3 border-b border-white/[0.05] px-3.5 py-3 last:border-b-0">
            <Line className="h-3 w-20" delay={200 + i * 45} />
            <Line className="h-3 w-40 max-w-full" delay={220 + i * 45} />
            <Block className="ml-auto h-7 w-14 rounded-full" delay={240 + i * 45} />
          </div>
        ))}
      </div>
    </div>
  );
}

export function AttendancePageSkeleton({ tone = 'classroom', status = 'Loading attendance…' }) {
  const themeClass = THEME_CLASS[tone] || THEME_CLASS.classroom;
  return (
    <div
      role="status"
      aria-live="polite"
      aria-busy="true"
      className={`${themeClass} lm-canvas relative isolate flex min-h-dvh flex-col overflow-hidden px-4 py-4 text-slate-100 sm:px-6 sm:py-6 lg:px-8`}
    >
      <span className="sr-only">{status}</span>
      <div className="lm-ambient" aria-hidden="true" />
      <div className="lm-topline" aria-hidden="true" />

      <div className="relative z-10 mx-auto flex w-full max-w-6xl flex-1 flex-col gap-5">
        <header className="lm-card w-full min-w-0 px-4 py-4 sm:px-5">
          <div className="flex items-center gap-3">
            <Line className="h-9 w-20 shrink-0" delay={20} />
            <Block className="hidden h-10 w-10 shrink-0 rounded-2xl sm:block" delay={40} />
            <div className="min-w-0 space-y-1.5">
              <Line className="h-5 w-32 rounded-lg" delay={50} />
              <Line className="h-2.5 w-48 max-w-full" delay={80} />
            </div>
          </div>
        </header>

        <section className="lm-card min-w-0 flex-1 p-4 sm:p-6">
          <AttendanceBodySkeleton status={status} />
        </section>
      </div>
    </div>
  );
}

/** Wide multi-activity matrix skeleton matching CompleteMarksSheet.jsx. */
export function CompleteSheetSkeleton({ tone = 'classroom', status = 'Loading complete marksheet…' }) {
  const themeClass = THEME_CLASS[tone] || THEME_CLASS.classroom;
  const gridCols = 'grid-cols-[1.5rem_minmax(0,1fr)_3.25rem_3.25rem] sm:grid-cols-[2.25rem_6.5rem_minmax(0,1.2fr)_repeat(3,4.75rem)_5rem_4.5rem]';

  return (
    <div
      role="status"
      aria-live="polite"
      aria-busy="true"
      className={`${themeClass} lm-canvas relative isolate flex min-h-dvh flex-col overflow-hidden px-4 py-4 text-slate-100 sm:px-6 sm:py-6 lg:px-8`}
    >
      <span className="sr-only">{status}</span>
      <div className="lm-ambient" aria-hidden="true" />
      <div className="lm-topline" aria-hidden="true" />

      <div className="relative z-10 mx-auto flex w-full max-w-[1400px] flex-1 flex-col gap-5">
        <header className="lm-card w-full min-w-0 px-4 py-4 sm:px-5">
          <div className="flex flex-col justify-between gap-3 sm:flex-row sm:items-center">
            <div className="flex flex-col gap-2.5 sm:flex-row sm:items-center sm:gap-3">
              <Line className="h-9 w-20 shrink-0 self-start" delay={20} />
              <div className="min-w-0 space-y-1.5">
                <Line className="h-5 w-60 max-w-full rounded-lg" delay={50} />
                <Line className="h-2.5 w-48 max-w-full" delay={80} />
              </div>
            </div>
            <Line className="h-9 w-28 shrink-0" delay={100} />
          </div>
        </header>

        <section className="lm-card min-w-0 flex-1 space-y-5 p-4 sm:p-6">
          <div className="flex flex-col gap-3 rounded-2xl border border-white/[0.06] bg-white/[0.02] p-3.5 lg:flex-row lg:items-center lg:justify-between">
            <Line className="h-3.5 w-96 max-w-full" delay={120} />
            <Line className="h-10 w-36 shrink-0" delay={150} />
          </div>

          <div className="lm-inset flex flex-wrap gap-2 p-3">
            {[84, 156, 98, 92, 180].map((w, i) => (
              <Line key={i} className="h-5 shrink-0" style={{ width: w }} delay={160 + i * 30} />
            ))}
          </div>

          <div className="overflow-hidden rounded-2xl border border-white/[0.07] bg-white/[0.015]">
            <div className={`grid ${gridCols} items-center gap-2 border-b border-white/[0.07] bg-white/[0.03] px-3 py-3 sm:gap-3 sm:px-4`}>
              <Line className="h-2 w-3" delay={200} />
              <Line className="h-2 w-16" delay={220} />
              <Line className="hidden h-2 w-24 sm:block" delay={240} />
              <Line className="hidden h-2 w-12 sm:block" delay={260} />
              <Line className="hidden h-2 w-12 sm:block" delay={280} />
              <Line className="hidden h-2 w-12 sm:block" delay={300} />
              <Line className="h-2 w-14" delay={320} />
              <Line className="h-2 w-12" delay={340} />
            </div>
            {[0, 1, 2, 3, 4, 5, 6, 7].map((i) => (
              <div
                key={i}
                className={`grid ${gridCols} items-center gap-2 border-b border-white/[0.05] px-3 py-3 last:border-b-0 sm:gap-3 sm:px-4`}
              >
                <Line className="h-2.5 w-4" delay={260 + i * 40} />
                <Line className="h-3 w-20 max-w-full" delay={280 + i * 40} />
                <Line className="hidden h-3 w-32 max-w-full sm:block" delay={300 + i * 40} />
                <Block className="hidden h-8 w-full rounded-lg sm:block" delay={320 + i * 40} />
                <Block className="hidden h-8 w-full rounded-lg sm:block" delay={340 + i * 40} />
                <Block className="hidden h-8 w-full rounded-lg sm:block" delay={360 + i * 40} />
                <Line className="h-3 w-12 ml-auto" delay={380 + i * 40} />
                <Line className="h-3 w-12 ml-auto" delay={400 + i * 40} />
              </div>
            ))}
          </div>
        </section>
      </div>
    </div>
  );
}

/** Admin Analytics + Daily Email Quota placeholder for Dashboard initial load. */
export function AdminAnalyticsSkeleton({ status = 'Loading system analytics…' }) {
  return (
    <div role="status" aria-live="polite" aria-busy="true" className="space-y-3">
      <span className="sr-only">{status}</span>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Line className="h-2.5 w-48" delay={30} />
        <Line className="h-8 w-44" delay={60} />
      </div>
      <div className="grid grid-cols-1 min-[400px]:grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
        {[0, 1, 2, 3].map((i) => (
          <div key={i} className="lm-metric min-w-0 space-y-2.5">
            <div className="flex items-center justify-between">
              <Line className="h-2 w-24" delay={80 + i * 45} />
              <Block className="h-4 w-4 rounded" delay={90 + i * 45} />
            </div>
            <Line className="h-7 w-12 rounded-md" delay={110 + i * 45} />
            <Line className="h-2 w-20" delay={130 + i * 45} />
          </div>
        ))}
      </div>
      <div className="lm-card min-w-0 space-y-3 p-3.5 sm:p-4">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0 flex-1">
            <Block className="h-6 w-6 shrink-0 rounded-md" delay={160} />
            <div className="min-w-0 flex-1 space-y-1.5">
              <Line className="h-2 w-32" delay={180} />
              <Line className="h-3 w-64 max-w-full" delay={200} />
            </div>
          </div>
          <Block className="h-2 w-full sm:w-48 rounded-full" delay={220} />
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-2 border-t border-white/10">
          <Block className="h-10 w-full rounded-xl" delay={240} />
          <Block className="h-10 w-full rounded-xl" delay={260} />
        </div>
      </div>
    </div>
  );
}

/** Pick the skeleton that matches the route, so the session check and the
 *  lazy-chunk fallback never paint a portal skeleton on a room or sheet. */
const cachedRole = () => {
  try {
    return JSON.parse(localStorage.getItem('user') || '{}')?.role || '';
  } catch {
    return '';
  }
};

export function RouteLoading({ pathname = '/', status = 'Loading portal…' }) {
  const path = pathname || '/';
  if (/^\/login\/?$/.test(path)) return <AuthSkeleton status={status} />;
  if (/^\/register\/?$/.test(path)) return <RegisterSkeleton status={status} />;
  if (/^\/(otp-verify|verify-recovery-otp)\/?$/.test(path)) return <OtpSkeleton status={status} />;
  if (/^\/forgot-password\/?$/.test(path)) return <ForgotPasswordSkeleton status={status} />;
  if (/^\/reset-password\/?$/.test(path)) return <ResetPasswordSkeleton status={status} />;
  if (/^\/maintenance\/?$/.test(path)) return <MaintenanceSkeleton status={status} />;
  if (/^\/assignments\//.test(path)) return <AssignmentSkeleton status={status} />;
  if (/\/attendance\/?$/.test(path)) {
    const labPath = /^\/labrooms?\//.test(path);
    return <AttendancePageSkeleton tone={labPath ? 'lab' : 'classroom'} status={status} />;
  }
  if (/\/complete\//.test(path)) {
    const labPath = /^\/labrooms?\//.test(path);
    return <CompleteSheetSkeleton tone={labPath ? 'lab' : 'classroom'} status={status} />;
  }
  if (/\/sheet\//.test(path)) {
    const labPath = /^\/labrooms?\//.test(path);
    return <SheetSkeleton tone={labPath ? 'lab' : 'classroom'} status={status} />;
  }
  if (/^\/(classroom|labroom|labrooms)\//.test(path)) {
    const labPath = /^\/labrooms?\//.test(path);
    return <RoomSkeleton tone={labPath ? 'lab' : 'classroom'} status={status} showComposer={cachedRole() !== 'STUDENT'} />;
  }
  return <PortalSkeleton status={status} admin={cachedRole() === 'ADMIN'} />;
}

/**
 * Portal-faithful skeleton loading screens.
 *
 * Full views mirror the dashboard (portal) or room workspace (classroom / lab)
 * so the page appears in place instead of flashing a centered splash card.
 * Compact mode renders a marksheet table skeleton for spreadsheet pages and
 * an assignment workspace skeleton for assignment routes.
 */
export default function LoadingScreen({
  status = 'Loading portal…',
  tone = 'portal',
  compact = false,
  admin = false,
  showComposer,
}) {
  if (tone === 'portal') {
    return compact ? <AssignmentSkeleton status={status} /> : <PortalSkeleton status={status} admin={admin} />;
  }
  if (tone === 'auth') {
    return <AuthSkeleton status={status} />;
  }
  const canCompose = showComposer !== undefined ? showComposer : cachedRole() !== 'STUDENT';
  return compact
    ? <SheetSkeleton tone={tone} status={status} />
    : <RoomSkeleton tone={tone} status={status} showComposer={canCompose} />;
}
