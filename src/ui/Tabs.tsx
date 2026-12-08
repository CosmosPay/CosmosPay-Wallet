import { useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';
import { cx } from '@/lib/cx';
import '@/styles/ui/tabs.css';

/**
 * Tabs under a line, as the Figma's Home draws them (Assets · Activity · Performance ·
 * Watchlist): each tab sits on the line, the chosen one on a stretch of brand blue — the active
 * indicator, the one place the blue goes. Its label is ink: blue type on the dark canvas falls
 * short of AA at this size. The stretch slides to a new tab rather than jumping (the user's call,
 * 2026-12-08), in step with a panel that slides (src/ui/TabSlides.tsx).
 *
 * Its place is measured from the chosen tab and written as custom properties at runtime, the way
 * src/ui/Segmented.tsx places its thumb: no `style` prop in JSX, and the paint stays in CSS. It
 * shows only once placed, so it never slides in from the row's edge on the first paint.
 *
 * A WAI-ARIA tablist: the arrows, Home and End move between tabs and choose as they go, and
 * only the chosen tab is in the tab order. The panel is the caller's, labelled by `panelId`.
 */
export function Tabs<K extends string>({
  tabs,
  value,
  onChange,
  label,
  panelId,
  className,
}: {
  tabs: readonly { key: K; label: string }[];
  value: K;
  onChange: (key: K) => void;
  /** The tablist's accessible name. */
  label: string;
  /** The id of the panel these tabs control. */
  panelId?: string;
  className?: string;
}) {
  const listRef = useRef<HTMLDivElement>(null);
  const refs = useRef<(HTMLButtonElement | null)[]>([]);
  const [placed, setPlaced] = useState(false);
  const at = Math.max(0, tabs.findIndex((tb) => tb.key === value));

  // The stretch under the chosen tab: placed again on every choice and whenever the row resizes.
  useLayoutEffect(() => {
    const list = listRef.current;
    if (!list) return;
    const place = () => {
      const tab = refs.current[at];
      if (!tab) return;
      list.style.setProperty('--tab-ink-x', `${tab.offsetLeft}px`);
      list.style.setProperty('--tab-ink-w', `${tab.offsetWidth}px`);
    };
    place();
    setPlaced(true);
    const resized = new ResizeObserver(place);
    resized.observe(list);
    return () => resized.disconnect();
  }, [at, tabs.length]);

  const move = (e: KeyboardEvent) => {
    const last = tabs.length - 1;
    const next =
      e.key === 'ArrowRight' ? (at === last ? 0 : at + 1)
      : e.key === 'ArrowLeft' ? (at === 0 ? last : at - 1)
      : e.key === 'Home' ? 0
      : e.key === 'End' ? last
      : null;
    if (next === null) return;
    e.preventDefault();
    onChange(tabs[next].key);
    refs.current[next]?.focus();
  };

  return (
    <div
      ref={listRef}
      role="tablist"
      aria-label={label}
      className={cx('tabs', placed && 'has-ink', className)}
      onKeyDown={move}
    >
      {tabs.map((tb, i) => {
        const on = i === at;
        return (
          <button
            key={tb.key}
            ref={(el) => {
              refs.current[i] = el;
            }}
            type="button"
            id={panelId ? `${panelId}-${tb.key}` : undefined}
            role="tab"
            aria-selected={on}
            aria-controls={panelId}
            tabIndex={on ? 0 : -1}
            onClick={() => onChange(tb.key)}
            className={cx('tabs-tab', on && 'is-on')}
          >
            {tb.label}
          </button>
        );
      })}
      <span className="tabs-ink" aria-hidden="true" />
    </div>
  );
}
