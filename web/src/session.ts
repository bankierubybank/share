// Who this browser's local copies belong to (0.12.11, ISSUES #52). localStorage holds per-person data: recent trips
// (names + ids, which are secrets), offline trip pages, unsent bills, pins, last payer per trip. Two ways to drop it:
// - Sign out (home bar / trip menu): wipe, turn this device's notifications off, then Cloudflare Access logout.
// - Every API answer carries X-Share-Who (src/lib/identity.ts → whoTag): when it differs from the stored tag,
//   someone else signed in here (e.g. after an Access logout elsewhere) — wipe before their data is shown.
// Browser preferences (theme, language, last currency, sort, dismissed tips) stay.

import { t, tn } from "./i18n";

export const WHO_KEY = "share.who";
/** Window event after a wipe for another person: main.ts re-renders the current page. */
export const IDENTITY_CHANGED = "share:identity-changed";
export const LOGOUT_URL = "/cdn-cgi/access/logout";

const KEEP = new Set(["share.theme", "share.lang", "share.lastCurrency", "share.tripSort", "share.tipsDismissed", "share.pollMs"]);

function keys(s: Storage): string[] {
  const out: string[] = [];
  for (let i = 0; i < s.length; i++) {
    const k = s.key(i);
    if (k !== null) out.push(k);
  }
  return out;
}

/** Removes every per-person `share.*` key (localStorage and sessionStorage); keeps browser preferences. */
export function wipeLocalData() {
  for (const s of [() => localStorage, () => sessionStorage]) {
    try {
      const store = s();
      for (const k of keys(store)) if (k.startsWith("share.") && !KEEP.has(k)) store.removeItem(k);
    } catch {
      /* storage unavailable */
    }
  }
}

/** Called with each API answer's X-Share-Who. The first tag seen is adopted (data from before 0.12.11 stays). */
export function noteWho(tag: string) {
  let stored: string | null = null;
  try {
    stored = localStorage.getItem(WHO_KEY);
  } catch {
    return;
  }
  if (stored === tag) return;
  if (stored !== null) wipeLocalData();
  try {
    localStorage.setItem(WHO_KEY, tag);
  } catch {
    /* ignore */
  }
  if (stored !== null) window.dispatchEvent(new Event(IDENTITY_CHANGED));
}

/** Changes made offline and not sent yet, across all trips (sign-out asks first when there are any). */
export function unsentCount(): number {
  let n = 0;
  try {
    for (const k of keys(localStorage)) {
      if (!k.startsWith("share.outbox:")) continue;
      const v = JSON.parse(localStorage.getItem(k) ?? "[]");
      if (Array.isArray(v)) n += v.length;
    }
  } catch {
    /* ignore */
  }
  return n;
}

/** Sign out: notifications off for this device (best effort, ≤ 3 s), local copies gone, then Access logout. */
export async function signOut() {
  const { disablePush } = await import("./push");
  await Promise.race([disablePush().catch(() => undefined), new Promise((r) => setTimeout(r, 3000))]);
  wipeLocalData();
  try {
    localStorage.removeItem(WHO_KEY);
  } catch {
    /* ignore */
  }
  location.assign(LOGOUT_URL);
}

/** The Sign out buttons: asks first when unsent offline changes would be lost. */
export async function askSignOut() {
  const n = unsentCount();
  if (n) {
    const { confirmDialog } = await import("./dialogs");
    if (!(await confirmDialog(tn("auth.unsent", n), t("auth.unsentText"), t("auth.signOut")))) return;
  }
  await signOut();
}
