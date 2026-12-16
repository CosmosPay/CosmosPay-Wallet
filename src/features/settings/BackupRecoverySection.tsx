import { useState } from 'react';
import type { WalletStore } from '@/state/store';
import { SettingsSection } from '@/features/settings/SettingsSection';
import { Field } from '@/ui/Field';
import { useBusy } from '@/hooks/useBusy';
import { useRecoveryReachable } from '@/hooks/useRecoveryReachable';
import { cx } from '@/lib/cx';
import { isAccessCode, normalizeAccessCode } from '@/lib/validate';
import '@/styles/features/settings/recovery.css';

/**
 * The backup's email door (`lib/backupRecovery.ts`): forgot the password, prove the inbox to
 * both recovery servers, get the WHOLE wallet back under a new password.
 *
 * A wallet backed up since the door existed already has it — every sign-in, restore and
 * password change files it. This is for one backed up before: it re-seals the backup behind
 * this device's doors plus the new one. The bargain is said before the button, as SEP-30's
 * is: the two servers together could open the backup, and that is the price of "recover
 * with my email".
 *
 * A wallet with no cloud backup yet (made from its phrase) gets the same door here, which is
 * what recovering a wallet is (the user's call, 2026-12-16: never SEP-30's signers on the
 * account, with a reserve someone pays). The server keeps a first backup only from a sign-in,
 * so an emailed code proves the inbox and the password (or the passkey) seals the box with
 * the door: the account card's flow (`submitLinkCode`, `backup: true`).
 *
 * Only while both servers answer.
 */
export function BackupRecoverySection({ store }: { store: WalletStore }) {
  const t = store.t;
  const [busy, run] = useBusy();
  const [pwd, setPwd] = useState('');
  const [code, setCode] = useState('');
  const reachable = useRecoveryReachable(store.network);
  const meta = store.meta;
  if (!meta || reachable !== true) return null;

  const filed = meta.backupRecoveryEmail ?? '';
  const email = meta.email.trim().toLowerCase();
  const passkey = store.passkeyUnlock;

  if (!meta.cloudBackup) {
    const sent = !!store.cosmosLink;
    return (
      <SettingsSection title={t('backupRecovery.title')}>
        <div className="desc recovery-desc">{t('backupRecovery.noBackup')}</div>
        <div className="recovery-status">
          <span className="recovery-status-off">{t('recovery.statusOff')}</span>
        </div>
        <div className="recovery-note">{email ? t('backupRecovery.bargain', { email }) : t('recovery.error.noEmail')}</div>
        {sent ? (
          <>
            <div className="recovery-note">{t('backupRecovery.codeSent', { email })}</div>
            <input
              value={code}
              onChange={(e) => setCode(normalizeAccessCode((e.target as HTMLInputElement).value))}
              inputMode="numeric"
              autoComplete="one-time-code"
              placeholder={t('cosmospay.codePlaceholder')}
              className="input recovery-code-input"
            />
            {!passkey && <Field password label={t('pwd.label')} value={pwd} onChange={setPwd} />}
            <button
              disabled={busy || !isAccessCode(code) || (!passkey && !pwd)}
              onClick={() =>
                run(async () => {
                  await store.submitLinkCode(code, passkey ? '' : pwd, { backup: true });
                  setPwd('');
                })
              }
              className={cx('btn-primary recovery-btn', busy && 'is-busy')}
            >
              {t('backupRecovery.turnOn')}
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                setCode('');
                setPwd('');
                store.cancelLink();
              }}
              className="link-btn"
            >
              {t('common.cancel')}
            </button>
          </>
        ) : (
          <button
            disabled={busy || !email}
            onClick={() => run(() => store.enableReceiving())}
            className={cx('btn-primary recovery-btn', busy && 'is-busy')}
          >
            {t('backupRecovery.sendCode')}
          </button>
        )}
      </SettingsSection>
    );
  }

  return (
    <SettingsSection title={t('backupRecovery.title')}>
      <div className="desc recovery-desc">{t('backupRecovery.what')}</div>
      {filed ? (
        <div className="row between recovery-status">
          <span className="recovery-status-on">{t('recovery.statusOn')}</span>
          <span className="recovery-email">{filed}</span>
        </div>
      ) : (
        <>
          <div className="recovery-status">
            <span className="recovery-status-off">{t('recovery.statusOff')}</span>
          </div>
          <div className="recovery-note">{email ? t('backupRecovery.bargain', { email }) : t('recovery.error.noEmail')}</div>
          {/* A passkey device proves itself with the passkey; anything else with the password,
              which is also what the re-sealed backup opens with. */}
          {!passkey && <Field password label={t('pwd.label')} value={pwd} onChange={setPwd} />}
          <button
            disabled={busy || !email || (!passkey && !pwd)}
            onClick={() =>
              run(async () => {
                if (await store.enableBackupRecovery(passkey ? undefined : pwd)) setPwd('');
              })
            }
            className={cx('btn-primary recovery-btn', busy && 'is-busy')}
          >
            {t('backupRecovery.turnOn')}
          </button>
        </>
      )}
    </SettingsSection>
  );
}
