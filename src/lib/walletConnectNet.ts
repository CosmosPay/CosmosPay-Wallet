/**
 * WalletConnect without a network: what the wallet does when the relay cannot be reached, so an
 * answer the person gave is either delivered or reported, never left spinning.
 *
 * The SDK fails fast when the device says it is offline (`confirmOnlineStateOrThrow`), but a
 * phone on a network that drops every packet still says it is online, and a publish or a
 * subscription on a socket that died silently waits far longer than anyone watches a button.
 * Every call the wallet makes to it goes through `wcWithin`, and a failure is read by
 * `wcNetFailure` into the one thing the person can act on: "no connection".
 */

/** An SDK call that did not finish in time. */
export class WcTimeoutError extends Error {
  constructor(what: string) {
    super(`WalletConnect: ${what} did not finish in time.`);
    this.name = 'WcTimeoutError';
  }
}

/** `p`, or a `WcTimeoutError` after `ms`. The call itself is not cancelled (the SDK has no way to). */
export function wcWithin<T>(p: Promise<T>, ms: number, what: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new WcTimeoutError(what)), ms);
  });
  return Promise.race([p, late]).finally(() => clearTimeout(timer));
}

/**
 * Whether a failed SDK call failed for want of a network: it timed out, the device reports no
 * network, or the relay's socket is down. Read from the state, never from the SDK's message text.
 */
export function wcNetFailure(e: unknown, relayUp: boolean, deviceOnline: boolean): boolean {
  return e instanceof WcTimeoutError || !deviceOnline || !relayUp;
}
