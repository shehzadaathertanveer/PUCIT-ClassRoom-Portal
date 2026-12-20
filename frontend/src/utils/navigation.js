import { useCallback, useEffect, useRef } from 'react';
import { useLocation, useNavigate, useSearchParams } from 'react-router-dom';

const historyIndex = () => {
  if (typeof window === 'undefined') return 0;
  const idx = window.history.state?.idx;
  return typeof idx === 'number' && Number.isFinite(idx) ? idx : 0;
};

/**
 * Go back to the previous in-app view when there is history to pop, otherwise
 * fall back to a sensible parent route instead of leaving the app.
 */
export function useSmartBack(fallback = '/') {
  const navigate = useNavigate();

  return useCallback(
    (overrideFallback, options = {}) => {
      const target = overrideFallback || fallback || '/';
      if (historyIndex() > 0) {
        navigate(-1);
        return;
      }
      navigate(target, { replace: true, ...options });
    },
    [navigate, fallback]
  );
}

/**
 * Back handler for a Classroom/Labroom workspace.
 *
 * Tab switches are pushed as history entries so the browser Back button walks
 * through previously viewed tabs. The header Back button, however, should leave
 * the workspace entirely — this jumps over any tab entries created since the
 * room was opened, landing on the view the user came from (usually Dashboard).
 */
export function useRoomBack(roomKey, fallback = '/') {
  const navigate = useNavigate();
  const baseRef = useRef({ key: null, idx: 0 });

  // Capture the history index the room was entered at. Effects run before the
  // user can interact, and refs are only read inside the click handler below.
  useEffect(() => {
    if (baseRef.current.key !== roomKey) {
      baseRef.current = { key: roomKey, idx: historyIndex() };
    }
  }, [roomKey]);

  return useCallback(() => {
    const currentIdx = historyIndex();
    const baseIdx = baseRef.current.key === roomKey ? baseRef.current.idx : currentIdx;
    const tabSteps = Math.max(0, currentIdx - baseIdx);

    if (tabSteps > 0) {
      // Skip the room's tab history entries. If there is a real previous page
      // behind the room entry, include it in the jump.
      if (baseIdx > 0) navigate(-(tabSteps + 1));
      else navigate(fallback || '/', { replace: true });
      return;
    }

    if (currentIdx > 0) {
      navigate(-1);
      return;
    }
    navigate(fallback || '/', { replace: true });
  }, [navigate, roomKey, fallback]);
}

/**
 * Store the active workspace tab in the URL (`?tab=...`). `notice` and other
 * query params are preserved and the entry is replaced by default so browser
 * Back moves straight to the previous page/view.
 */
export function useUrlTab(defaultTab = 'overview') {
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const location = useLocation();

  const activeTab = searchParams.get('tab') || defaultTab;

  const setActiveTab = useCallback(
    (nextTab, { replace = true } = {}) => {
      const normalized = String(nextTab || defaultTab);
      const nextParams = new URLSearchParams(searchParams);
      if (normalized === defaultTab) nextParams.delete('tab');
      else nextParams.set('tab', normalized);

      const nextSearch = nextParams.toString();
      if (nextSearch === searchParams.toString()) return;

      // Tab switches replace the current history entry instead of pushing a
      // new one. That keeps Back leaving the room in a single press rather
      // than replaying every tab the user clicked through.
      navigate(
        {
          pathname: location.pathname,
          search: nextSearch ? `?${nextSearch}` : '',
          hash: location.hash,
        },
        {
          replace,
          state: { ...(location.state || {}), lmTab: true },
        }
      );
    },
    [defaultTab, searchParams, navigate, location.pathname, location.hash, location.state]
  );

  return [activeTab, setActiveTab];
}
