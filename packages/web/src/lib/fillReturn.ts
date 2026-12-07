import {
  COMPANION_ADDRESS_HELP,
  checkFillRedirect,
  isCompanionShorthand,
  type CompanionAddressSetting,
  type FillRedirectVerdict,
} from "@app/shared";

/**
 * The fill page's return trip (spec 6.1–6.2, PR #79). Whether a target is allowed is decided by
 * `checkFillRedirect` in `@app/shared`, never here. This only decides when the saved Companion
 * address has to be asked for, and what a missing answer means.
 *
 * The rule is: the return never holds back the fill. The address is read beside the apply, and a
 * request that fails or stalls refuses the return trip, never the apply.
 */

/** How long the page waits for the saved address after applying, before it gives up on returning. */
export const ADDRESS_TIMEOUT_MS = 3000;

/** Why the page stayed when it needed the saved address and could not get it. */
export const ADDRESS_UNREADABLE = `The fill page could not read the saved Companion address, so it did not return there. Press the button again, or check ${COMPANION_ADDRESS_HELP}.`;

/**
 * Why the page stayed when the link named some other address that is not local, and the saved
 * address could not be read to check it against. The link did not ask for Companion by name, so
 * the page does not send anyone to the Companion address setting over it.
 */
export const NOT_LOCAL_UNREADABLE =
  "It is not a local address, and the saved Companion address could not be read to check it against, so the fill page did not go there. Press the button again.";

/** What the page is returning to: "Companion" for Companion's own address, else the host. */
export function returnLabel(verdict: Extract<FillRedirectVerdict, { ok: true }>): string {
  if (verdict.companion) return "Companion";
  try {
    return new URL(verdict.url).host;
  } catch {
    return verdict.url;
  }
}

/**
 * True when only the saved address could allow this target: the shorthand, or a host that is not
 * local by its text. A local or same-origin return is decided without it, so the page never asks.
 */
export function needsSavedAddress(redirect: string, origin: string): boolean {
  return !checkFillRedirect(redirect, { companionAddress: null, origin }).ok;
}

export interface ReturnContext {
  /** The fill page's own origin. */
  origin: string;
  /** The saved address: a request already under way, or how to start one. */
  address: Promise<CompanionAddressSetting> | (() => Promise<CompanionAddressSetting>);
  /** How long to wait for it from here on. */
  timeoutMs?: number;
}

/** Where to go after applying, or why not. */
export async function decideReturn(redirect: string, ctx: ReturnContext): Promise<FillRedirectVerdict> {
  if (!needsSavedAddress(redirect, ctx.origin)) {
    return checkFillRedirect(redirect, { companionAddress: null, origin: ctx.origin });
  }
  try {
    const pending = typeof ctx.address === "function" ? ctx.address() : ctx.address;
    const { companionAddress } = await withTimeout(pending, ctx.timeoutMs ?? ADDRESS_TIMEOUT_MS);
    return checkFillRedirect(redirect, { companionAddress, origin: ctx.origin });
  } catch {
    const reason = isCompanionShorthand(redirect) ? ADDRESS_UNREADABLE : NOT_LOCAL_UNREADABLE;
    return { ok: false, target: redirect, reason };
  }
}

/** The promise, or a rejection once `ms` has passed without an answer. */
export function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`The request did not answer within ${ms} ms.`)), ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (err: unknown) => {
        clearTimeout(timer);
        reject(err);
      },
    );
  });
}
