import { describe, expect, it } from "vitest";
import { formatDay } from "../../../web/src/dates";

// 0.12.12 (UI review #20): bill dates show the year only when it isn't this year.
describe("formatDay", () => {
  const now = new Date(2026, 11, 15);
  it("leaves the year out this year", () => {
    expect(formatDay("2026-12-15", "en-GB", {}, now)).toBe("Tue 15 Dec");
    expect(formatDay("2026-01-02", "en-GB", { weekday: false }, now)).toBe("2 Jan");
  });
  it("shows it for another year, past or future", () => {
    expect(formatDay("2025-12-30", "en-GB", {}, now)).toMatch(/^Tue,? 30 Dec 2025$/);
    expect(formatDay("2027-01-01", "en-GB", { weekday: false }, now)).toBe("1 Jan 2027");
  });
  it("reads a calendar day as local (no UTC shift) and a timestamp as an instant", () => {
    expect(formatDay("2026-01-01", "en-GB", { weekday: false }, now)).toBe("1 Jan");
    const ts = new Date(2025, 5, 3, 12).toISOString();
    expect(formatDay(ts, "en-GB", { weekday: false }, now)).toBe("3 Jun 2025");
  });
  it("Thai uses the Buddhist year when shown", () => {
    expect(formatDay("2025-12-30", "th-TH", { weekday: false }, now)).toContain("2568");
    expect(formatDay("2026-12-15", "th-TH", { weekday: false }, now)).not.toMatch(/25\d\d/);
  });
});
