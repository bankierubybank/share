// Calendar dates for display (0.12.12, review #20): the year only when it isn't this year.
// "Mon 15 Dec" this year, "Tue 30 Dec 2025" for an older (or future-year) bill.

/** `YYYY-MM-DD` (a calendar day, no time zone) → local Date at midnight. */
export const dayOf = (iso: string) => {
  const [y, m, d] = iso.slice(0, 10).split("-").map(Number);
  return new Date(y, m - 1, d);
};

export function formatDay(iso: string, locale: string | undefined, opts: { weekday?: boolean } = {}, now = new Date()): string {
  const date = iso.length > 10 ? new Date(iso) : dayOf(iso);
  return date.toLocaleDateString(locale, {
    ...(opts.weekday === false ? {} : { weekday: "short" }),
    day: "numeric",
    month: "short",
    ...(date.getFullYear() === now.getFullYear() ? {} : { year: "numeric" }),
  });
}

const dayNo = (iso: string) => Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10)) / 86_400_000;

/**
 * How many days a trip's spending is averaged over (0.12.16, UX review #6): from its first day (trip start, or the first
 * bill if earlier) up to today, or up to the last bill if that's later. Days still to come don't count, and neither do
 * days after the trip's end. Without an end date, the last bill closes the range once it's in the past.
 */
export function spendDays(first: string, lastBill: string, end: string | null, today: string): number {
  const ongoing = end ? (today < end ? today : end) : lastBill;
  const upto = lastBill > ongoing ? lastBill : ongoing;
  return Math.max(1, Math.round(dayNo(upto) - dayNo(first)) + 1);
}
