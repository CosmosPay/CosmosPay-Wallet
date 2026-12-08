/**
 * Reading what a computed style will animate. A panel that closes on its own `transitionend`
 * (src/ui/Sheet.tsx, src/ui/Dropdown.tsx) has to know first whether that transition runs at
 * all: with the system's reduced motion the panel's slide is dropped and only its fade is left
 * (src/styles/animations.css), and waiting for an end that never comes leaves it open forever.
 */

/** A CSS time (`0.3s`, `180ms`) in milliseconds; 0 for anything else. */
function timeMs(value: string): number {
  const v = value.trim();
  const n = parseFloat(v);
  if (!Number.isFinite(n) || n <= 0) return 0;
  if (v.endsWith('ms')) return n;
  if (v.endsWith('s')) return n * 1000;
  return 0;
}

/**
 * How long `property` transitions, in milliseconds, given a computed style's
 * `transition-property` and `transition-duration`. CSS pairs the two lists by position and
 * repeats the durations when there are fewer of them; `all` covers every property and the
 * last entry naming one wins. 0 when the property does not transition.
 */
export function transitionMs(property: string, properties: string, durations: string): number {
  const names = properties.split(',').map((p) => p.trim());
  const times = durations.split(',').map(timeMs);
  if (!times.length) return 0;
  let ms = 0;
  names.forEach((name, i) => {
    if (name === property || name === 'all') ms = times[i % times.length];
  });
  return ms;
}

/** Whether `el` transitions any of `properties` now. */
export function transitions(el: Element, ...properties: string[]): boolean {
  const style = getComputedStyle(el);
  return properties.some((p) => transitionMs(p, style.transitionProperty, style.transitionDuration) > 0);
}
