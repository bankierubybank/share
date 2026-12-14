import { describe, expect, it } from "vitest";
import { TRIP_LIMIT, tripLimit } from "../../src/lib/limits";

describe("tripLimit (ISSUES #72)", () => {
  it("200 by default; service tokens have none; TRIP_LIMIT overrides with a positive whole number only", () => {
    expect(TRIP_LIMIT).toBe(200);
    expect(tripLimit({}, "a@x.io")).toBe(200);
    expect(tripLimit({}, "svc:0123456789abcdef.access")).toBeNull();
    expect(tripLimit({ TRIP_LIMIT: "1000000" }, "a@x.io")).toBe(1_000_000);
    for (const bad of ["", "0", "-5", "2.5", "lots"]) expect(tripLimit({ TRIP_LIMIT: bad }, "a@x.io"), bad).toBe(200);
  });
});
