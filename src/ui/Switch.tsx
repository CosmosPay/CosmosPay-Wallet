import { cx } from '@/lib/cx';
import { LockIcon } from '@/ui/Icons';
import '@/styles/ui/switch.css';

/**
 * On or off, as a real `role="switch"`: a line track, and on, an ink track with the canvas knob.
 * Named by the row it sits in (`labelledBy`) or by its own `label`.
 *
 * `locked` is a switch that cannot be turned off, such as a network's coin in Add asset: on, a
 * lock in the knob, and not a control (disabled, without the dimming `disabled` means while
 * something is being signed). Its label says why.
 */
export function Switch({
  on,
  onChange,
  label,
  labelledBy,
  describedBy,
  disabled = false,
  locked = false,
}: {
  on: boolean;
  onChange?: (on: boolean) => void;
  label?: string;
  labelledBy?: string;
  describedBy?: string;
  disabled?: boolean;
  locked?: boolean;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={locked || on}
      aria-label={label}
      aria-labelledby={labelledBy}
      aria-describedby={describedBy}
      disabled={disabled || locked}
      onClick={() => onChange?.(!on)}
      className={cx('switch', (locked || on) && 'is-on', locked && 'is-locked')}
    >
      <span className="switch-knob">{locked && <LockIcon />}</span>
    </button>
  );
}
