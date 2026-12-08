import { useEffect, useState, type AnimationEvent, type ReactNode } from 'react';
import { cx } from '@/lib/cx';
import '@/styles/ui/tab-slides.css';

/** How long the old tab may stay when its slide never reports its end (a hidden page holds it). */
const SLIDE_GIVE_UP_MS = 1_000;

/**
 * What a tab panel shows, sliding sideways when the tab changes, the way pages side by side
 * would: the new tab comes in from the side its tab sits on and the old one leaves by the other,
 * while the tabs' line slides along with them (src/ui/Tabs.tsx).
 *
 * Both are on screen only for the slide. The old one is inert and hidden from assistive
 * technology meanwhile, and goes once the new one is in. It slides under reduced motion too (the
 * user's call, 2026-12-08).
 */
export function TabSlides<K extends string>({
  order,
  value,
  render,
  className,
}: {
  /** Every tab, in the order the tabs show them: it says which side a new tab comes from. */
  order: readonly K[];
  value: K;
  /** One tab's contents. */
  render: (key: K) => ReactNode;
  className?: string;
}) {
  const [shown, setShown] = useState(value);
  const [leaving, setLeaving] = useState<K | null>(null);
  const [back, setBack] = useState(false);
  // Once a tab has slid in, the slide is the contents' entrance: `.has-slid` lets a caller drop
  // their own (rows fading up one by one inside a moving panel). It stays, so an entrance never
  // starts over when the slide ends.
  const [slid, setSlid] = useState(false);

  // A new tab: the one on screen starts leaving in this same render, so no frame shows the new
  // tab standing still before it slides.
  if (value !== shown) {
    setLeaving(shown);
    setBack(order.indexOf(value) < order.indexOf(shown));
    setShown(value);
    setSlid(true);
  }

  useEffect(() => {
    if (leaving === null) return;
    const id = window.setTimeout(() => setLeaving(null), SLIDE_GIVE_UP_MS);
    return () => window.clearTimeout(id);
  }, [leaving]);

  // Only the slide's own end: the contents' entrances end here too, by bubbling.
  const arrived = (event: AnimationEvent<HTMLDivElement>) => {
    if (event.target === event.currentTarget) setLeaving(null);
  };

  const sliding = leaving !== null;
  return (
    <div className={cx('tab-slides', sliding && 'is-sliding', back && 'is-back', slid && 'has-slid', className)}>
      {sliding && (
        <div key={leaving} className="tab-slide is-out" aria-hidden="true" inert>
          {render(leaving)}
        </div>
      )}
      <div key={shown} className={cx('tab-slide', sliding && 'is-in')} onAnimationEnd={arrived}>
        {render(shown)}
      </div>
    </div>
  );
}
