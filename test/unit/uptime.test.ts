/// <reference types="node" />
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { describe, expect, it } from "vitest";
// @ts-expect-error plain .mjs script, no types
import { lastCheck as untypedLast, problems as untyped } from "../../scripts/uptime.mjs";

// 0.12.13: the outside check reports each problem once, however often (or late) GitHub starts it.
type Status = { db: boolean; job: { at: string; failed: string[] } | null; lastError: { at: string; method: string; route: string } | null };
const problems = untyped as (s: Status, since: number, now: number) => string[];
const lastCheck = untypedLast as (runs: { conclusion: string; run_started_at: string }[]) => number | null;
const T = (s: string) => Date.parse(`2026-12-${s}:00Z`);
const ok: Status = { db: true, job: { at: "2026-12-15T00:17:00Z", failed: [] }, lastError: null };
/** Days/hours with a problem reported, checking hourly (xx:43) over a range. */
const alerts = (s: Status, from: string, hours: number) => {
  const out: string[] = [];
  for (let i = 0; i < hours; i++) {
    const now = T(from) + i * 3_600_000;
    if (problems(s, now - 3_600_000, now).length) out.push(new Date(now).toISOString().slice(8, 16));
  }
  return out;
};

describe("problems", () => {
  it("quiet when all is well", () => expect(alerts(ok, "15T00:43", 25)).toEqual([]));
  it("a failed step is reported once, right after the run", () =>
    expect(alerts({ ...ok, job: { ...ok.job!, failed: ["backup"] } }, "15T00:43", 25)).toEqual(["15T00:43"]));
  it("an overdue job is reported once a day", () => expect(alerts(ok, "15T01:43", 72)).toEqual(["16T02:43", "17T02:43"]));
  it("so is a job that never ran", () => expect(alerts({ ...ok, job: null }, "15T00:43", 48)).toEqual(["15T02:43", "16T02:43"]));
  it("an error is reported once; a late check still sees it", () => {
    const s = { ...ok, lastError: { at: "2026-12-15T05:00:00Z", method: "GET", route: "/api/x" } };
    expect(alerts(s, "15T05:43", 10)).toEqual(["15T05:43"]);
    expect(problems(s, T("15T04:43"), T("15T09:00"))).toHaveLength(1);
  });
  it("a dead database is reported every time", () => expect(alerts({ ...ok, db: false }, "15T04:43", 3)).toHaveLength(3));
});

describe("lastCheck", () => {
  const run = (conclusion: string, s: string) => ({ conclusion, run_started_at: `2026-12-${s}:00Z` });
  it("skips runs that never checked, so their gap is still looked at", () =>
    expect(lastCheck([run("cancelled", "15T05:07"), run("skipped", "15T04:52"), run("failure", "15T04:37"), run("success", "15T04:22")])).toBe(T("15T04:37")));
  it("none yet", () => expect(lastCheck([run("cancelled", "15T05:07")])).toBeNull());
});

describe("uptime.mjs", () => {
  async function run(handler: (path: string, id: string | undefined) => { status: number; location?: string; body?: unknown }, env: Record<string, string> = {}) {
    const srv = createServer((req, res) => {
      const r = handler(req.url!, req.headers["cf-access-client-id"] as string | undefined);
      res.writeHead(r.status, r.location ? { Location: r.location } : {}).end(JSON.stringify(r.body ?? {}));
    });
    await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
    const p = spawn(process.execPath, ["scripts/uptime.mjs"], {
      env: { PATH: process.env.PATH, PROD_URL: `http://127.0.0.1:${(srv.address() as AddressInfo).port}`, RETRY_MS: "1", SINCE: new Date(Date.now() - 3_600_000).toISOString(), ...env } as unknown as NodeJS.ProcessEnv,
    });
    let out = "";
    p.stdout.on("data", (d) => (out += d));
    p.stderr.on("data", (d) => (out += d));
    const code = await new Promise((r) => p.on("close", r));
    srv.close();
    return { code, out };
  }
  const login = { status: 302, location: "https://team.cloudflareaccess.com/cdn-cgi/access/login" };
  const token = { UPTIME_CLIENT_ID: "idvalue", UPTIME_CLIENT_SECRET: "secretvalue" };
  const status = (failed: string[]) => ({ db: true, job: { at: new Date().toISOString(), failed }, lastError: null });

  it("no token: checks the sign-in page, says the rest is off", async () => {
    const r = await run(() => login);
    expect(r.out).toContain("only the sign-in page is checked");
    expect(r.code).toBe(0);
  });
  it("site down, or open without sign-in → fails", async () => {
    expect((await run(() => ({ status: 503 }))).code).toBe(1);
    expect((await run(() => ({ status: 200 }))).code).toBe(1);
  });
  it("with a token: passes when all is well, fails on a failed step, never prints the token", async () => {
    const site = (failed: string[]) => (path: string, id?: string) => (path === "/api/status" && id === "idvalue" ? { status: 200, body: status(failed) } : login);
    expect((await run(site([]), token)).code).toBe(0);
    const bad = await run(site(["backup"]), token);
    expect(bad.code).toBe(1);
    expect(bad.out).toContain("nightly job steps failed: backup");
    expect(bad.out).not.toMatch(/idvalue|secretvalue/);
  });
  it("token refused → says so", async () => {
    const r = await run(() => login, token);
    expect(r.code).toBe(1);
    expect(r.out).toContain("service token refused");
  });
});
