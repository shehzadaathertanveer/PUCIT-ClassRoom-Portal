import { useEffect, useLayoutEffect, useRef } from 'react';
import { useLocation, useNavigationType } from 'react-router-dom';

const positions = new Map();

const scrollInstant = (top, left = 0) => {
  try {
    window.scrollTo({ top, left, behavior: 'instant' });
  } catch {
    window.scrollTo(top, left);
  }
};

/**
 * SPA scroll restoration:
 * - new pages open at the top (without fighting `scroll-behavior: smooth`),
 * - tab switches inside a workspace keep the current scroll offset,
 * - browser Back/Forward restores the position the previous view was left at.
 */
export default function ScrollManager() {
  const location = useLocation();
  const navigationType = useNavigationType();
  const lastKeyRef = useRef(location.key);

  useEffect(() => {
    if ('scrollRestoration' in window.history) {
      window.history.scrollRestoration = 'manual';
    }
  }, []);

  useEffect(() => {
    const key = location.key;
    let frame = 0;
    const onScroll = () => {
      if (frame) return;
      frame = window.requestAnimationFrame(() => {
        frame = 0;
        positions.set(key, window.scrollY);
      });
    };
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      if (frame) window.cancelAnimationFrame(frame);
      window.removeEventListener('scroll', onScroll);
    };
  }, [location.key]);

  useLayoutEffect(() => {
    const key = location.key;
    const previousKey = lastKeyRef.current;
    lastKeyRef.current = key;

    const isPop = navigationType === 'POP';
    const isTabSwitch = Boolean(location.state?.lmTab);
    const saved = positions.get(key);

    if (isPop) {
      if (typeof saved === 'number') {
        // Wait one frame so cached/initial content has laid out, then restore.
        const raf = window.requestAnimationFrame(() => scrollInstant(saved));
        return () => window.cancelAnimationFrame(raf);
      }
      if (previousKey !== key) scrollInstant(0);
      return undefined;
    }

    if (isTabSwitch) {
      // Keep the user's place while switching tabs in a room.
      positions.set(key, window.scrollY);
      return undefined;
    }

    if (!location.hash) scrollInstant(0);
    return undefined;
  }, [location.key, location.state, location.hash, navigationType]);

  return null;
}
