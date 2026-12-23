import { readdirSync, readFileSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import { setLang } from "../../../web/src/i18n";
import { serverText } from "../../../web/src/server-text";

/** Every error the Worker can answer with, read from its source: [code, message with ${…} filled in]. */
function serverErrors(): [string, string][] {
  const out: [string, string][] = [];
  const fill = (s: string) => s.replace(/\$\{[^}]*max[^}]*\}/gi, "60").replace(/\$\{[^}]*(PER|limit)[^}]*\}/gi, "50").replace(/\$\{[^}]*\}/g, "Ann");
  for (const dir of ["src/", "src/lib/"])
    for (const f of readdirSync(dir).filter((x) => x.endsWith(".ts"))) {
      const s = readFileSync(dir + f, "utf8");
      for (const m of s.matchAll(/apiError\(c, \d+, "([a-z_]+)", (?:"([^"]*)"|`([^`]*)`)/g)) out.push([m[1], fill(m[2] ?? m[3])]);
      for (const m of s.matchAll(/(?:fail|new ValidationError)\((?:"([^"]*)"|`([^`]*)`)/g)) out.push(["validation", fill(m[1] ?? m[2])]);
    }
  return out;
}

afterEach(() => setLang("en"));

describe("serverText", () => {
  it("shows Thai for every error the server has", () => {
    const all = serverErrors();
    expect(all.length).toBeGreaterThan(120);
    setLang("th");
    for (const [code, msg] of all) expect(serverText(code, msg), msg).toMatch(/[฀-๿]/);
  });

  it("never says \"group\" for a trip in the errors people meet", () => {
    for (const [code, msg] of serverErrors().filter(([c]) => c !== "validation"))
      expect(serverText(code, msg), msg).not.toMatch(/\bgroup\b/i);
  });

  it("keeps names and numbers from the message", () => {
    setLang("th");
    expect(serverText("validation", "duplicate member name: Ann B")).toBe("มีชื่อ Ann B ซ้ำในรายการ");
    expect(serverText("email_locked", "Ben has already joined with that email; only they can change it")).toContain("Ben");
    expect(serverText("validation", "name must be at most 60 characters")).toContain("60");
    expect(serverText("validation", "currencies differ (THB vs JPY); move needs the same currency")).toMatch(/THB.*JPY/);
  });

  it("falls back by code in Thai and to the server's own words in English", () => {
    expect(serverText("validation", "some new rule")).toBe("Some new rule");
    expect(serverText("http", "")).toMatch(/went wrong/);
    setLang("th");
    expect(serverText("conflict", "some new conflict")).toMatch(/ลองอีกครั้ง/);
    expect(serverText("brand_new_code", "whatever")).toBe("เกิดข้อผิดพลาดบางอย่าง");
  });
});
