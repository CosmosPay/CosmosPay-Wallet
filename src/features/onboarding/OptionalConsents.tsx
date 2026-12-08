import type { WalletStore } from '@/state/store';
import { CheckRow } from '@/ui/CheckRow';
import '@/styles/features/onboarding/atoms.css';

/**
 * The two optional consents every new wallet is shown: diagnostics and promotional email.
 * Neither ever blocks the flow.
 *
 * Diagnostics start CHECKED on a new device (the product owner's call, 2026-12-08: the
 * wallet needs its metrics) and at the device's own answer when a wallet is added
 * (`telemetryConsentDefault` in `lib/telemetry.ts`, so an untouched box never turns an
 * 'off' on). The label says it helps improve Cosmos Pay and can be turned off in Settings,
 * and STORE_LISTING.md discloses the same: on by default, can be turned off. Promotional
 * email starts unchecked.
 *
 * Shared rather than written twice, because the two onboarding paths that ask are the
 * same question and were drifting apart before this existed: the seed path asks on
 * `profile-setup`, and the sign-in path — which skips that screen entirely — once asked
 * nowhere at all, so its wallets were created with `metricsOptIn` absent: never shown the
 * choice. A default is only honest while the box that carries it is on screen.
 */
export function OptionalConsents({ store }: { store: WalletStore }) {
  const t = store.t;
  return (
    <div className="ob-consents">
      <CheckRow on={store.draftMetricsOptIn} onToggle={() => store.setDraftMetricsOptIn(!store.draftMetricsOptIn)}>
        {t('setup.metricsOptIn')}
      </CheckRow>
      <CheckRow on={store.draftPromoOptIn} onToggle={() => store.setDraftPromoOptIn(!store.draftPromoOptIn)}>
        {t('setup.promoOptIn')}
      </CheckRow>
    </div>
  );
}
