/** Onboarding flow constants (profile, password and backup screens). */

/** Gender picker options — 'x' = non-binary / prefer not to say. Drives gendered
 *  copy ("bienvenido/bienvenida/bienvenidx") so the app never misgenders anyone.
 *  Shared by the onboarding ProfileSetup and the EditProfile screen. */
export const GENDER_OPTIONS = [
  { id: 'm', labelKey: 'setup.genderM' },
  { id: 'f', labelKey: 'setup.genderF' },
  { id: 'x', labelKey: 'setup.genderX' },
] as const;

/** Minimum age to use the app: 13 (fiat has its own 18+ gate later). */
export const MIN_AGE = 13;

/** Input length caps for the profile form. */
export const NAME_MAX_LEN = 24;
export const EMAIL_MAX_LEN = 80;

/** Password policy: minimum length (the live criteria checklist mirrors this). */
export const PWD_MIN_LEN = 8;

/**
 * The profile's steps, in order (`features/onboarding/ProfileSetup.tsx`): one question each —
 * the email's code proves it for the Cosmos Wallet account that comes with the wallet — then
 * the two optional consents. Each is a stop on the way back (`goStep`).
 */
export const PROFILE_STEPS = ['name', 'email', 'code', 'about', 'optional'] as const;
export type ProfileStep = (typeof PROFILE_STEPS)[number];

/**
 * How long a first run is kept after its last change (`src/lib/onboardingKeep.ts`): every step
 * comes back on the same device for a day, the kept session's default auto-lock. A finished
 * sign-in and a proven inbox go sooner, when their session token does; an emailed code after
 * the server's 15 minutes.
 */
export const FIRST_RUN_KEEP_MS = 24 * 60 * 60 * 1000;

/** The longest path kept: the onboarding is a few steps deep, anything longer was not written here. */
export const FIRST_RUN_MAX_PLACES = 24;
