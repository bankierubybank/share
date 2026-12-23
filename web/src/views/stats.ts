// Trip stats card (#11): computed client-side from the bills. Lazy-loaded with the summary.
import type { Bill, Member } from "../api";
import { spendDays } from "../dates";
import { h } from "../dom";
import { t } from "../i18n";

export interface TripStats {
  days: number;
  total: number;
  perDay: number;
  perPersonPerDay: number;
  topPayer: { memberId: string; amount: number } | null;
  biggest: Bill | null;
}

/** `trip`: the trip's own dates, so days with no bills count too (and days still to come don't: `spendDays`). */
export function computeStats(bills: Bill[], members: Member[], trip: { startDate: string | null; endDate: string | null }, today: string): TripStats | null {
  const expenses = bills.filter((b) => b.kind === "expense");
  if (!expenses.length) return null;
  const dates = expenses.map((b) => b.date).sort();
  const first = trip.startDate && trip.startDate < dates[0] ? trip.startDate : dates[0];
  const days = spendDays(first, dates[dates.length - 1], trip.endDate, today);
  const total = expenses.reduce((a, b) => a + b.amount, 0);
  const paid = new Map<string, number>();
  for (const b of expenses) for (const p of b.payers) paid.set(p.memberId, (paid.get(p.memberId) ?? 0) + p.amount);
  const top = [...paid].sort((a, b) => b[1] - a[1])[0];
  return {
    days,
    total,
    perDay: Math.round(total / days),
    perPersonPerDay: members.length ? Math.round(total / days / members.length) : 0,
    topPayer: top ? { memberId: top[0], amount: top[1] } : null,
    biggest: expenses.reduce((a, b) => (b.amount > a.amount ? b : a)),
  };
}

export function statsCard(s: TripStats, money: (n: number) => string, nameOf: (id: string) => string) {
  const tile = (label: string, value: string, testid: string) =>
    h("div", { class: "stat-tile", dataset: { testid } },
      h("div", { class: "md-typescale-body-small muted" }, label),
      h("div", { class: "md-typescale-title-medium tabular" }, value));
  return h("section", { class: "card flush", "aria-labelledby": "stats-title", dataset: { testid: "trip-stats" } },
    h("div", { class: "card-head" }, h("h2", { class: "md-typescale-title-medium", id: "stats-title" }, t("stats.title"))),
    h("div", { class: "stat-grid" },
      tile(t("stats.days"), String(s.days), "stat-days"),
      tile(t("stats.perDay"), money(s.perDay), "stat-per-day"),
      tile(t("stats.perPersonDay"), money(s.perPersonPerDay), "stat-ppd"),
      s.topPayer && tile(t("stats.paidMost"), `${nameOf(s.topPayer.memberId)} · ${money(s.topPayer.amount)}`, "stat-top"),
      s.biggest && tile(t("stats.biggest"), `${s.biggest.description} · ${money(s.biggest.amount)}`, "stat-biggest")));
  // 0.12.16 (UX review #6): its own per-day chart is gone; "Spending per day" above shows the same, with dates.
}
