import { useEffect, useRef, useState } from 'react';
import jsQR from 'jsqr';
import type { WalletStore } from '@/state/store';
import { CheckIcon, ChevronDownIcon } from '@/ui/Icons';
import { Notice } from '@/ui/Notice';
import { ScreenHeader } from '@/ui/ScreenHeader';
import { buildKind } from '@/lib/platform';
import { cameraFailure, cameraFailureKey, openCameraStream, type CameraFailure } from '@/lib/camera';
import { canReadClipboardImage } from '@/lib/clipboard';
import type { ScanRefusal } from '@/lib/scanPayload';
import { SCAN_DECODE_MAX_PX } from '@/constants/extras';
import '@/styles/features/extras/scan-qr.css';
import { cx } from '@/lib/cx';
import { parseWcUri } from '@/lib/walletConnect';

/** Why a decoded QR (or an image) was not opened: `sep7Network` is a request for another Stellar network. */
type Refusal = ScanRefusal | 'sep7Network' | 'noQr';

/* ----------------------------- SCAN QR ------------------------------ */
export function ScanQR({ store }: { store: WalletStore }) {
  const t = store.t;
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const fileRef = useRef<HTMLInputElement | null>(null);
  // Why the camera is not showing, if it is not — never a pre-rendered string, so the screen
  // can key both the message and the recovery it offers off the same classification.
  const [failure, setFailure] = useState<CameraFailure | null>(null);
  // Bumping this re-runs the camera effect -> re-triggers the permission prompt.
  const [retry, setRetry] = useState(0);
  // Available video inputs (populated once permission is granted) + the user's pick.
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
  const [deviceId, setDeviceId] = useState('');
  const [devOpen, setDevOpen] = useState(false);
  // Why the last QR was not opened, said on the screen until another one is: never silence.
  const [refusal, setRefusal] = useState<Refusal | null>(null);
  // The camera decodes the same QR many times a second; each one is classified once.
  const lastRefused = useRef('');

  /** Say why `text` was not opened: a request for another Stellar network, an address of another network, or neither. */
  const refuse = (text: string, sep7Network: boolean) => {
    if (lastRefused.current === text) return;
    lastRefused.current = text;
    if (sep7Network) return setRefusal('sep7Network');
    // Only now: it reads every family's address rules.
    void import('@/lib/scanPayload')
      .then(({ scanRefusal }) => setRefusal(scanRefusal(text, store.chainNet)))
      .catch(() => setRefusal('unsupported'));
  };

  /**
   * Shared for camera + uploaded images: parse the QR text and jump to Send.
   * Delegates to `store.applySep7` rather than re-implementing the mapping — this
   * used to keep its own copy, which dropped the memo type and the asset, so a
   * scanned "10 USDC / MEMO_ID" request prefilled 10 XLM with a text memo. A scan
   * starts a new draft: nothing of an earlier one rides along (lib/sendDraft.ts).
   */
  const applyScan = (text: string): boolean => {
    // A shop's WalletConnect Pay link (checked before a pairing: a `wc:` URI may carry one).
    if (store.wcPayOpen(text)) return true;
    // A site's WalletConnect QR: pair with it, and its proposal opens over the pairing screen.
    if (store.wcEnabled && parseWcUri(text)) {
      void store.wcPair(text);
      store.setScreen('wc-pair');
      return true;
    }
    const outcome = store.applySep7(text);
    if (outcome !== 'applied') {
      refuse(text, outcome === 'otherNetwork');
      return false;
    }
    store.setScreen('send');
    return true;
  };

  /** An image with no QR in it. Forgets the last refused QR, so the next upload of it is said again. */
  const noQr = () => {
    lastRefused.current = '';
    setRefusal('noQr');
  };

  /** Fallback without camera: decode a QR from any image blob (file or clipboard). */
  const decodeBlob = async (blob: Blob) => {
    try {
      const url = URL.createObjectURL(blob);
      const img = new Image();
      await new Promise((res, rej) => {
        img.onload = res;
        img.onerror = rej;
        img.src = url;
      });
      const canvas = document.createElement('canvas');
      // Cap the working size (perf) while keeping enough pixels for dense codes.
      const scale = Math.min(1, SCAN_DECODE_MAX_PX / Math.max(img.width, img.height));
      canvas.width = Math.max(1, Math.round(img.width * scale));
      canvas.height = Math.max(1, Math.round(img.height * scale));
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new Error('canvas');
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      URL.revokeObjectURL(url);
      const data = ctx.getImageData(0, 0, canvas.width, canvas.height);
      const res = jsQR(data.data, canvas.width, canvas.height); // default also tries inverted
      if (res?.data) applyScan(res.data);
      else noQr();
    } catch {
      noQr();
    }
  };
  const decodeRef = useRef(decodeBlob);
  decodeRef.current = decodeBlob;

  const onFile = (e: { target: HTMLInputElement }) => {
    const f = e.target.files?.[0];
    e.target.value = '';
    if (f) void decodeBlob(f);
  };

  /** Read an image straight from the clipboard (button; Ctrl+V also works below). */
  const pasteImage = async () => {
    try {
      const items = await navigator.clipboard.read();
      for (const it of items) {
        const type = it.types.find((tp) => tp.startsWith('image/'));
        if (type) {
          void decodeBlob(await it.getType(type));
          return;
        }
      }
      store.flash(t('scan.noClipImg'), 'info');
    } catch {
      store.flash(t('scan.noClipImg'), 'err');
    }
  };

  // Ctrl/Cmd+V anywhere on this screen decodes a pasted image too.
  useEffect(() => {
    const onPaste = (ev: ClipboardEvent) => {
      const item = Array.from(ev.clipboardData?.items ?? []).find((i) => i.type.startsWith('image/'));
      const f = item?.getAsFile();
      if (f) {
        ev.preventDefault();
        void decodeRef.current(f);
      }
    };
    window.addEventListener('paste', onPaste);
    return () => window.removeEventListener('paste', onPaste);
  }, []);

  /** Extension popups often can't render the camera prompt — open the helper page
   *  in a full tab, where it can; the grant persists for the extension origin. */
  const openGrantTab = () => {
    const ext = globalThis as unknown as { chrome?: any; browser?: any };
    const url = (ext.chrome ?? ext.browser)?.runtime?.getURL?.('camera.html');
    if (url) window.open(url, '_blank');
  };

  useEffect(() => {
    let stream: MediaStream | null = null;
    let raf = 0;
    let stopped = false;
    setFailure(null);

    // Accept a bare G-address or a SEP-0007 payment URI (web+stellar:pay?…).
    const finish = (text: string) => {
      if (!applyScan(text)) return false;
      cleanup();
      return true;
    };

    const tick = () => {
      if (stopped) return;
      const video = videoRef.current;
      const canvas = canvasRef.current;
      if (video && canvas && video.readyState === video.HAVE_ENOUGH_DATA) {
        const w = video.videoWidth;
        const h = video.videoHeight;
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        if (ctx && w && h) {
          ctx.drawImage(video, 0, 0, w, h);
          const img = ctx.getImageData(0, 0, w, h);
          const res = jsQR(img.data, w, h, { inversionAttempts: 'dontInvert' });
          if (res && res.data && finish(res.data)) return;
        }
      }
      raf = requestAnimationFrame(tick);
    };

    const cleanup = () => {
      stopped = true;
      cancelAnimationFrame(raf);
      stream?.getTracks().forEach((tr) => tr.stop());
    };

    (async () => {
      try {
        // Explicit device when the user picked one; otherwise the back camera. On a phone this
        // is the call that raises the OS permission prompt: the Android WebView's chrome client turns
        // it into a runtime request for the CAMERA permission that scripts/native-permissions.ts
        // declares — without that declaration Android denies it silently, with no prompt.
        stream = await openCameraStream(deviceId || undefined);
        if (stopped) {
          stream.getTracks().forEach((tr) => tr.stop());
          return;
        }
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          await videoRef.current.play();
          raf = requestAnimationFrame(tick);
        }
        // With permission granted, device labels become readable — offer a picker.
        try {
          const all = await navigator.mediaDevices.enumerateDevices();
          setDevices(all.filter((d) => d.kind === 'videoinput'));
        } catch {
          /* enumeration unavailable — keep the default camera */
        }
      } catch (err) {
        setFailure(cameraFailure(err));
      }
    })();

    return cleanup;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [retry, deviceId]);

  return (
    <div className="scr screen col">
      {/* Back to wherever the scanner was opened from (send, home, More, drawer…). */}
      <ScreenHeader title={t('scan.title')} onBack={store.goBack} />
      <div className="scan-hint">{t(store.wcEnabled ? 'scan.pointWc' : 'scan.point')}</div>
      <div role="status" aria-live="polite">
        {refusal && (
          <Notice tone={refusal === 'otherNetwork' ? 'info' : 'danger'} className="scan-refusal">
            {refusal === 'sep7Network'
              ? t('sep7.otherNetwork', { network: `Stellar ${store.network.label}` })
              : refusal === 'unsupported'
                ? t(store.wcEnabled ? 'scan.unsupportedWc' : 'scan.unsupported')
                : t(refusal === 'otherNetwork' ? 'scan.otherNetwork' : 'scan.noQr')}
          </Notice>
        )}
      </div>
      <div className="glass center scan-viewport">
        {failure ? (
          <div className="scan-denied">
            {t(cameraFailureKey(failure))}
            {/* Only a refused permission gets recovery advice, and it differs per build:
                the extension popup cannot render the prompt at all, while on the phone a
                second refusal is final until the user reopens it in system settings. */}
            {failure === 'denied' && buildKind() === 'ext' && (
              <button onClick={openGrantTab} className="glass-bright scan-cam-btn scan-grant">
                {t('scan.grant')}
              </button>
            )}
            {failure === 'denied' && buildKind() === 'app' && (
              <div className="scan-settings-hint">{t('scan.settingsHint')}</div>
            )}
            {/* Re-running the effect re-calls getUserMedia -> re-asks for permission. */}
            <button onClick={() => setRetry((r) => r + 1)} className="glass-soft scan-cam-btn scan-retry">
              {t(failure === 'denied' ? 'scan.retry' : 'scan.retryPlain')}
            </button>
          </div>
        ) : (
          <>
            <video ref={videoRef} playsInline muted className="scan-video" />
            <div className="scan-frame" />
          </>
        )}
      </div>

      {/* More than one camera? Fully-styled custom picker (no native <select> —
          its option list can't be themed), same pattern as the network dropdown. */}
      {devices.length > 1 && !failure && (
        <div className="shrink0 scan-device-wrap">
          <button type="button" aria-expanded={devOpen} aria-haspopup="listbox" onClick={() => setDevOpen((o) => !o)} className="glass-soft row between g10 scan-device-btn">
            <span className="scan-ellipsis">
              {deviceId
                ? devices.find((d) => d.deviceId === deviceId)?.label || t('scan.device')
                : `${t('scan.device')} · auto`}
            </span>
            <ChevronDownIcon className={cx('shrink0 scan-caret', devOpen && 'is-open')} />
          </button>
          {devOpen && (
            <>
              <div onClick={() => setDevOpen(false)} className="scan-dd-backdrop" aria-hidden="true" />
              <div className="scan-dd" role="listbox">
                {[{ id: '', label: `${t('scan.device')} · auto` }, ...devices.map((d, i) => ({ id: d.deviceId, label: d.label || `${t('scan.device')} ${i + 1}` }))].map((opt) => {
                  const on = opt.id === deviceId;
                  return (
                    <button
                      type="button"
                      role="option"
                      aria-selected={on}
                      key={opt.id || 'auto'}
                      onClick={() => { setDeviceId(opt.id); setDevOpen(false); }}
                      className={cx('row g9 scan-opt', on && 'is-on')}
                    >
                      <span className="f1 scan-ellipsis scan-opt-label">{opt.label}</span>
                      {on && <CheckIcon className="shrink0 scan-check" />}
                    </button>
                  );
                })}
              </div>
            </>
          )}
        </div>
      )}

      {/* No camera / permission denied? Decode a QR from an image instead — the two
          fallbacks stack full-width so their labels never get cramped. */}
      <div className="col g8 shrink0 scan-fallbacks">
        <button onClick={() => fileRef.current?.click()} className="glass-soft pill-btn">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" className="shrink0"><rect x="3" y="3" width="18" height="18" rx="3" stroke="currentColor" strokeWidth="1.8" /><path d="M3 16l5-5 4 4 3-3 6 6" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" /><circle cx="9" cy="8" r="1.6" fill="currentColor" /></svg>
          {t('scan.upload')}
        </button>
        {/* Not on a phone: an Android WebView has no async clipboard read, so this button
            could only ever answer "there is no image in the clipboard". Ctrl+V still works
            wherever a keyboard does — that arrives as a paste event, not as a read. */}
        {canReadClipboardImage() && (
          <button onClick={pasteImage} className="glass-soft pill-btn">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" className="shrink0"><rect x="6" y="4" width="12" height="16" rx="2.5" stroke="currentColor" strokeWidth="1.8" /><path d="M9 4.5V3.5A1.5 1.5 0 0 1 10.5 2h3A1.5 1.5 0 0 1 15 3.5v1" stroke="currentColor" strokeWidth="1.8" /></svg>
            {t('scan.paste')}
          </button>
        )}
      </div>
      <input ref={fileRef} type="file" accept="image/*" onChange={onFile} className="scan-hidden" />

      <canvas ref={canvasRef} className="scan-hidden" />
    </div>
  );
}
