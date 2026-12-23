/**
 * Client-side mirror of backend/utils/bypassRules.js parseMarkInput.
 *
 * A bypassed activity keeps its actual score. Teachers can type "4.5 B",
 * "4.5B", "B 4.5", "B4.5", or a standalone "B" (which preserves whatever
 * score is already stored for that student). This helper parses the cell so
 * every marksheet validates, previews and submits bypass marks the same way
 * the server does.
 */
export const UNGRADED_MARK = '-99';
export const BYPASS_MARK = 'B';
export const BYPASS_CSV_MARKER = '🟨';

export const parseBypassInput = (raw) => {
  const base = {
    ungraded: false,
    absent: false,
    bypass: false,
    value: null,
    hasValue: false,
    valid: false,
  };

  if (raw === undefined || raw === null) {
    return { ...base, ungraded: true, valid: true };
  }

  const str = String(raw).trim();
  if (str === '' || str === UNGRADED_MARK) {
    return { ...base, ungraded: true, valid: true };
  }

  const upper = str.toUpperCase();
  if (upper === 'A') return { ...base, absent: true, valid: true };
  if (upper === BYPASS_MARK) return { ...base, bypass: true, valid: true };

  const bypassMatch = upper.match(/^B\s*(-?\d+(?:\.\d+)?)$/) || upper.match(/^(-?\d+(?:\.\d+)?)\s*B$/);
  if (bypassMatch) {
    const num = Number(bypassMatch[1]);
    if (!Number.isFinite(num) || num < 0) {
      return { ...base, bypass: true, valid: false };
    }
    return { ...base, bypass: true, value: num, hasValue: true, valid: true };
  }

  if (/^-?\d+(?:\.\d+)?$/.test(upper)) {
    const num = Number(upper);
    if (!Number.isFinite(num) || num < 0) return { ...base, valid: false };
    return { ...base, value: num, hasValue: true, valid: true };
  }

  return base;
};

/**
 * What a bypassed stored row should show in a marksheet input: the actual
 * mark followed by "B" (e.g. "4.5 B"), or a bare "B" when no score exists.
 */
export const formatBypassHydrated = (stored) => {
  if (stored === undefined || stored === null || String(stored).trim() === '') return BYPASS_MARK;
  const str = String(stored).trim();
  if (str === UNGRADED_MARK) return BYPASS_MARK;
  return `${str} ${BYPASS_MARK}`;
};

/** CSV cell value for a bypassed activity: yellow marker + actual mark. */
export const formatBypassCsvCell = (rawValue) => {
  const parsed = parseBypassInput(rawValue);
  const actual = parsed.hasValue ? parsed.value : BYPASS_MARK;
  return `${BYPASS_CSV_MARKER} ${actual} (Bypassed)`;
};
