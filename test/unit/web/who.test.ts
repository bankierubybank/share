import { describe, expect, it } from "vitest";
import { whoDid } from "../../../web/src/who";

// 0.12.14 (UI review #15): history, "Added by" and comments show names, not sign-in emails.
describe("whoDid", () => {
  const members = [{ name: "Ann", email: "ann@example.com" }, { name: "Ben", email: null }];
  it("the name the email is linked to", () => expect(whoDid("ann@example.com", members)).toBe("Ann"));
  it("no longer linked: the email stays", () => expect(whoDid("old@example.com", members)).toBe("old@example.com"));
  it("system actors stay as they are", () => {
    expect(whoDid("recurring", members)).toBe("recurring");
    expect(whoDid("service token", members)).toBe("service token");
  });
  it("unknown is null, never a person without an email", () => expect(whoDid(null, members)).toBeNull());
});
