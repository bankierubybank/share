/// <reference types="node" />
import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { isTestToken } from "../../src/lib/identity";
import { TRIP_LIMIT, tripLimit } from "../../src/lib/limits";

describe("tripLimit (ISSUES #72)", () => {
  it("200 by default; the test token has none; TRIP_LIMIT overrides with a positive whole number only", () => {
    expect(TRIP_LIMIT).toBe(200);
    expect(tripLimit({}, false)).toBe(200);
    expect(tripLimit({}, true)).toBeNull();
    expect(tripLimit({ TRIP_LIMIT: "1000000" }, false)).toBe(1_000_000);
    for (const bad of ["", "0", "-5", "2.5", "lots"]) expect(tripLimit({ TRIP_LIMIT: bad }, false), bad).toBe(200);
  });
});

describe("isTestToken (0.12.10, ISSUES #52)", () => {
  const id = "svc:0123456789abcdef.access";
  const hash = createHash("sha256").update(id).digest("hex");
  it("only the service token whose identity hashes to TEST_TOKEN_SHA256", async () => {
    expect(await isTestToken(id, hash)).toBe(true);
    expect(await isTestToken(id, hash.toUpperCase())).toBe(true);
    expect(await isTestToken("svc:another.access", hash)).toBe(false); // other service tokens count like people
    expect(await isTestToken(id, undefined)).toBe(false); // not configured: nobody is exempt
    expect(await isTestToken(null, hash)).toBe(false);
  });
  it("a person's email never qualifies, even with a matching hash", async () => {
    const email = "ann@x.io";
    expect(await isTestToken(email, createHash("sha256").update(email).digest("hex"))).toBe(false);
  });
});
