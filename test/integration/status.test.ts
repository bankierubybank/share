import { env } from "cloudflare:test";
import { createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import worker from "../../src/index";
import { scheduledMaintenance } from "../../src/routes";
import { ERROR_KEY, JOB_KEY, routeShape } from "../../src/lib/status";

// 0.12.13: what the hourly outside check reads (GET /api/status, scripts/uptime.mjs).

async function get(path: string, e: Env = env, who = "status@x.io") {
  const ctx = createExecutionContext();
  const req = new Request(`http://example.com${path}`, { headers: { "Cf-Access-Authenticated-User-Email": who } });
  const res = await worker.fetch(req as Parameters<typeof worker.fetch>[0], e, ctx);
  await waitOnExecutionContext(ctx);
  return { status: res.status, json: (await res.json()) as any };
}
const brokenDb = { prepare() { throw new Error("secret detail D1 down"); }, batch() { throw new Error("secret detail D1 down"); } } as unknown as D1Database;
const brokenEnv = { ...env, DB: { prepare: () => ({ first: () => Promise.reject(new Error("down")) }) } as unknown as D1Database };

describe("GET /api/status", () => {
  it("needs a signed-in caller", async () => {
    expect((await get("/api/status", env, "<b>junk</b>")).status).toBe(401);
  });

  it("nothing recorded yet → nulls; a nightly run is recorded", async () => {
    await env.BACKUPS.delete([JOB_KEY, ERROR_KEY]);
    expect((await get("/api/status")).json).toMatchObject({ db: true, job: null, lastError: null });
    const t0 = Date.now();
    await scheduledMaintenance(env);
    const { job } = (await get("/api/status")).json;
    expect(job.failed).toEqual([]);
    expect(Date.parse(job.at)).toBeGreaterThanOrEqual(t0);
  });

  it("failed steps are recorded by name, and the run still fails", async () => {
    await expect(scheduledMaintenance({ ...env, DB: brokenDb })).rejects.toThrow(/scheduled maintenance failed/);
    const { json } = await get("/api/status");
    expect(json.job.failed).toEqual(["backup", "recurring", "purge", "bin", "activity"]);
    expect(JSON.stringify(json)).not.toContain("secret detail");
  });

  it("an unexpected error is recorded as a route shape: no ids, no error text", async () => {
    const gid = "A".repeat(22);
    expect((await get(`/api/groups/${gid}/full`, { ...env, DB: brokenDb })).status).toBe(500);
    const { json } = await get("/api/status");
    expect(json.lastError).toMatchObject({ method: "GET", route: "/api/groups/:id/full" });
    expect(JSON.stringify(json)).not.toMatch(/A{22}|secret detail/);
  });

  it("says when the database doesn't answer; a broken bucket doesn't change the 500", async () => {
    expect((await get("/api/status", brokenEnv)).json.db).toBe(false);
    const noBucket = { ...env, DB: brokenDb, BACKUPS: { put: () => Promise.reject(new Error("down")) } as unknown as R2Bucket };
    expect((await get(`/api/groups/${"B".repeat(22)}/full`, noBucket)).json.error.code).toBe("internal");
  });

  it("a bucket that never answers doesn't hold the 500 back", async () => {
    const stuck = { ...env, DB: brokenDb, BACKUPS: { put: () => new Promise(() => {}) } as unknown as R2Bucket };
    const req = new Request(`http://example.com/api/groups/${"C".repeat(22)}/full`, { headers: { "Cf-Access-Authenticated-User-Email": "status@x.io" } });
    const res = await worker.fetch(req as Parameters<typeof worker.fetch>[0], stuck, createExecutionContext());
    expect(res.status).toBe(500);
  }, 5_000);

  it("routeShape hides ids and link tokens", () => {
    expect(routeShape(`/api/view/${"x-Y_9".repeat(5)}`)).toBe("/api/view/:id");
  });
});
