import { useCallback, useEffect, useRef, useState } from 'react';
import { ChevronLeftIcon, ChevronRightIcon } from '@heroicons/react/24/outline';

/**
 * Horizontal control rail with polished back/forward scroll buttons.
 *
 * The rail scrolls natively with touch, trackpad and wheel gestures and only
 * shows the arrow buttons when its content is wider than the viewport. Used
 * for compact room action bars and workspace tab strips so they stay on one
 * line on phones instead of wrapping into several tall rows.
 */
export default function ScrollStrip({
  children,
  label = 'Scrollable controls',
  className = '',
  scrollerClassName = '',
  hideScrollbar = true,
}) {
  const scrollerRef = useRef(null);
  const [edge, setEdge] = useState({ left: false, right: false, overflow: false });

  const sync = useCallback(() => {
    const el = scrollerRef.current;
    if (!el) return;
    const max = el.scrollWidth - el.clientWidth;
    const next = {
      left: el.scrollLeft > 2,
      right: max - el.scrollLeft > 2,
      overflow: max > 2,
    };
    setEdge((prev) =>
      prev.left === next.left && prev.right === next.right && prev.overflow === next.overflow
        ? prev
        : next
    );
  }, []);

  useEffect(() => {
    const el = scrollerRef.current;
    if (!el) return undefined;
    const frame = window.requestAnimationFrame(sync);
    const resizeObs = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(sync) : null;
    const mutObs = typeof MutationObserver !== 'undefined' ? new MutationObserver(sync) : null;
    resizeObs?.observe(el);
    mutObs?.observe(el, { childList: true, subtree: false });
    window.addEventListener('resize', sync);
    return () => {
      window.cancelAnimationFrame(frame);
      resizeObs?.disconnect();
      mutObs?.disconnect();
      window.removeEventListener('resize', sync);
    };
  }, [sync]);

  const scrollByStep = (direction) => {
    const el = scrollerRef.current;
    if (!el) return;
    const step = Math.max(180, Math.round(el.clientWidth * 0.72));
    try {
      el.scrollBy({ left: direction * step, behavior: 'smooth' });
    } catch {
      el.scrollLeft += direction * step;
    }
  };

  return (
    <div className={`lm-strip ${className}`}>
      {edge.overflow && (
        <button
          type="button"
          onClick={() => scrollByStep(-1)}
          disabled={!edge.left}
          className="lm-strip-btn"
          aria-label={`Scroll ${label} left`}
          title="Scroll left"
        >
          <ChevronLeftIcon className="w-4 h-4" />
        </button>
      )}
      <div
        ref={scrollerRef}
        onScroll={sync}
        className={`lm-strip-scroll ${hideScrollbar ? 'lm-strip-scroll-hidden' : ''} ${scrollerClassName}`}
      >
        {children}
      </div>
      {edge.overflow && (
        <button
          type="button"
          onClick={() => scrollByStep(1)}
          disabled={!edge.right}
          className="lm-strip-btn"
          aria-label={`Scroll ${label} right`}
          title="Scroll right"
        >
          <ChevronRightIcon className="w-4 h-4" />
        </button>
      )}
    </div>
  );
}
