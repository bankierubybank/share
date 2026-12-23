import { describe, expect, it } from "vitest";
import { spendDays } from "../../../web/src/dates";

// 0.12.16 (UX review #6): "a day on average" counts the days so far, not the days still to come.
describe("spendDays", () => {
  it("mid-trip: up to today, not the trip's last day", () => expect(spendDays("2026-12-14", "2026-12-20", "2026-12-22", "2026-12-20")).toBe(7));
  it("a bill dated later than today still counts", () => expect(spendDays("2026-12-14", "2026-12-21", "2026-12-22", "2026-12-20")).toBe(8));
  it("after the trip: every trip day, quiet ones too", () => expect(spendDays("2026-12-14", "2026-12-18", "2026-12-22", "2027-01-05")).toBe(9));
  it("no end date: first to last bill", () => expect(spendDays("2026-12-14", "2026-12-16", null, "2027-01-05")).toBe(3));
  it("before the trip starts: at least one day", () => expect(spendDays("2026-12-24", "2026-12-24", "2026-12-30", "2026-12-20")).toBe(1));
});
