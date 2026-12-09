import type { WcAuthReview } from '@/lib/walletConnectAuth';
import { KVRow } from '@/ui/KVRow';
import '@/styles/features/walletconnect/wc-auth.css';

type TFn = (key: string, params?: Record<string, string | number>) => string;

/**
 * What a 1-Click Auth asks, in rows: the site it signs the person in to (the SIWE `domain`, which
 * `lib/walletConnectAuth.ts` has already checked is the site asking), the resource, the one-time
 * code and when it expires; what the site says, what it may ask for afterwards, and the message
 * itself, whole, exactly as it is signed for the first network. The account and the networks are
 * the sheet's (`WcHost.tsx`), as on a proposal.
 */
export function WcAuth({ review, t }: { review: WcAuthReview; t: TFn }) {
  return (
    <div className="wc-auth col">
      <div className="wc-auth-card">
        {review.domain && <KVRow label={t('wc.auth.rowDomain')} value={review.domain} mono />}
        {review.uri && <KVRow label={t('wc.auth.rowUri')} value={review.uri} mono />}
        {review.nonce && <KVRow label={t('wc.auth.rowNonce')} value={review.nonce} mono />}
        {review.expiresAt && <KVRow label={t('wc.auth.rowExpires')} value={review.expiresAt} mono />}
      </div>
      {review.statement && (
        <div className="wc-auth-block">
          <div className="wc-auth-label">{t('wc.auth.statement')}</div>
          <p className="wc-auth-statement">{review.statement}</p>
        </div>
      )}
      {review.methods.length > 0 && (
        <div className="wc-auth-block">
          <div className="wc-auth-label">{t('wc.auth.methods')}</div>
          <p className="wc-auth-methods">{review.methods.join(', ')}</p>
        </div>
      )}
      {review.message && (
        <div className="wc-auth-block">
          <div className="wc-auth-label">{t('approve.messageToSign')}</div>
          <pre className="wc-auth-raw">{review.message}</pre>
        </div>
      )}
    </div>
  );
}
