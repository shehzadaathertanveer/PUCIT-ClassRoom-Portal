/**
 * Orders activities from lower to higher (e.g. Quiz 1, Quiz 2, ... Quiz 10).
 *
 * Uses numeric-aware, case-insensitive comparison so multi-digit numbers are
 * compared as numbers rather than as text. Returns a new array and never
 * mutates the source.
 */
export const compareActivityTitles = (a, b) => {
  const titleA = String(a?.title ?? a ?? '').trim();
  const titleB = String(b?.title ?? b ?? '').trim();
  return titleA.localeCompare(titleB, undefined, { numeric: true, sensitivity: 'base' });
};

export const sortActivitiesAscending = (items = []) =>
  [...items].sort(compareActivityTitles);

/** Orders activities from higher to lower (e.g. Quiz 10 ... Quiz 2, Quiz 1). */
export const sortActivitiesDescending = (items = []) =>
  [...items].sort((a, b) => compareActivityTitles(b, a));
