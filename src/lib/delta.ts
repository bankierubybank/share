// Refresh after a change (0.12.11, ISSUES #52). GET …/full?since= sends only the bills changed after `since` plus
// every live bill's stamp (src/db.ts → BILL_STAMP); mergeDelta rebuilds the full page from the last full answer.
// Any stamp that doesn't match that copy (a restore, merge, comment or receipt doesn't move updated_at) → null,
// and the app loads in full. Pure, shared by the Worker's tests and the web app (like ./summary).
import { summarize, type Summary, type SummaryBill } from "./summary";

export interface StampedBill extends SummaryBill {
  id: string;
  updatedAt: string;
  commentCount?: number;
  hasReceipt: boolean;
}

/** Must match BILL_STAMP in src/db.ts: updated_at / comment count / receipt 0|1. */
export const billStamp = (b: StampedBill) => `${b.updatedAt}/${b.commentCount ?? 0}/${b.hasReceipt ? 1 : 0}`;

/** The newest updatedAt of these bills ("" = none: load in full). */
export const sinceOf = (bills: StampedBill[]) => bills.reduce((m, b) => (b.updatedAt > m ? b.updatedAt : m), "");

interface PageLike<B> {
  members: { id: string }[];
  bills: B[];
  summary?: unknown;
  stamps?: [string, string][];
}

export function mergeDelta<B extends StampedBill, P extends PageLike<B>>(
  d: P, base: B[],
): (Omit<P, "stamps"> & { bills: B[]; summary: Summary }) | null {
  const { stamps, ...rest } = d;
  if (!stamps) return d.summary ? { ...rest, summary: d.summary as Summary } : null; // a server that ignored ?since=
  const changed = new Map(d.bills.map((b) => [b.id, b]));
  const old = new Map(base.map((b) => [b.id, b]));
  const bills: B[] = [];
  for (const [id, stamp] of stamps) {
    const b = changed.get(id) ?? old.get(id);
    if (!b || billStamp(b) !== stamp) return null;
    bills.push(b);
  }
  // The same math the Worker runs for the full page (src/routes.ts → summaryOf).
  return { ...rest, bills, summary: summarize(d.members.map((m) => m.id), bills) };
}
