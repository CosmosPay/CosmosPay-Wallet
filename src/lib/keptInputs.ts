/**
 * What a person typed or chose on a step of a flow, kept while they walk back and forth
 * through it — the user's call: going back must not mean typing it all again
 * (`hooks/useKeptState.ts`, keys in `constants/keptInputs.ts`).
 *
 * Never a password, a recovery phrase, a secret key or a one-time code: those stay in the
 * screen that uses them and are asked again. Held in memory, and a finished flow forgets all of
 * it (`forgetKeptInputs`, when a terminal screen is reached); the first run's own inputs
 * (`FIRST_RUN_INPUTS`) are also kept with the first run when the popup closes
 * (`lib/onboardingKeep.ts`), which is why a change is announced (`onKeptInputsChange`).
 */
const kept = new Map<string, unknown>();

let listener: (() => void) | null = null;

/**
 * Be told when a kept input changes — the store's one subscriber, which keeps the first run.
 * Called from inside a state updater, so the callback may only schedule work, never set state.
 */
export function onKeptInputsChange(cb: (() => void) | null): void {
  listener = cb;
}

export function keptInput<T>(key: string): T | undefined {
  return kept.get(key) as T | undefined;
}

export function keepInput(key: string, value: unknown): void {
  kept.set(key, value);
  listener?.();
}

export function forgetKeptInput(key: string): void {
  kept.delete(key);
  listener?.();
}

export function forgetKeptInputs(): void {
  kept.clear();
  listener?.();
}
