/**
 * The inputs a flow keeps while the person walks back and forth through it
 * (`src/lib/keptInputs.ts`), one key each. Only what was typed or chosen and is not a
 * secret: never a password, a recovery phrase, a secret key or a one-time code.
 */
export const KEPT_INPUT = {
  /** BackupChoice: the account or the twelve words. */
  backupChoice: 'backup-choice.choice',
  /** Backup: "I saved my phrase" — for THIS phrase; a new one clears it (`startCreate`). */
  backupSaved: 'backup.saved',
  /** Backup: the Terms. */
  backupTerms: 'backup.terms',
  /** The sign-in's email step. */
  signInEmail: 'sign-in.email',
  /** RecoverAccount: which of the inbox's wallets to recover. */
  recoverAccount: 'recover-account.address',
  /** SignInPassword: turn this device to a passkey on the restore. */
  restorePasskey: 'sign-in-password.passkey',
  /** Home: the tab under the actions, and the holdings' network filter. */
  homeTab: 'home.tab',
  homeNetwork: 'home.network',
  /** Ramp: buying or selling, and each side's order (currency, method, token, amount) per mode. */
  rampSide: 'ramp.side',
  rampDraft: 'ramp.draft',
  /** Charge with QR: the form (currency, token, amount, description) per mode. */
  chargeDraft: 'charge.draft',
} as const;

/**
 * The kept inputs of the first run's steps: these are kept with it, sealed, when the popup
 * closes (`src/lib/onboardingKeep.ts`). The rest stay in memory.
 */
export const FIRST_RUN_INPUTS: readonly string[] = [
  KEPT_INPUT.backupChoice,
  KEPT_INPUT.backupSaved,
  KEPT_INPUT.backupTerms,
  KEPT_INPUT.signInEmail,
  KEPT_INPUT.recoverAccount,
  KEPT_INPUT.restorePasskey,
];

/**
 * The kept inputs of the session's screens: kept with the session when the popup closes
 * (`src/lib/sessionKeep.ts`), for the release that wrote them.
 */
export const SESSION_INPUTS: readonly string[] = [
  KEPT_INPUT.homeTab,
  KEPT_INPUT.homeNetwork,
  KEPT_INPUT.rampSide,
  KEPT_INPUT.rampDraft,
  KEPT_INPUT.chargeDraft,
];
