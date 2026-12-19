/**
 * Adds the correct display role for a grader/uploader name.
 *
 * TAs in this portal keep their STUDENT account role so they can still be
 * enrolled and keep their roll number. The room's `tas` list is the source of
 * truth for who is acting as a TA, so a matching name is shown with "(TA)".
 */
export const withActorRole = (name, tas = []) => {
  const raw = String(name || '').trim();
  if (!raw) return '';

  const taNames = new Set(
    (tas || [])
      .map((ta) => (ta && typeof ta === 'object' ? ta.name : ''))
      .filter(Boolean)
      .map((n) => String(n).trim().toLowerCase())
  );

  return raw
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part) => (taNames.has(part.toLowerCase()) ? `${part} (TA)` : part))
    .join(', ');
};
