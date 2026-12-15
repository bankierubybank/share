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
