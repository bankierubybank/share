import { exports } from "cloudflare:workers";
import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import * as db from "../../src/db";

// ISSUES #68 (audit lead 5, 0.12.10): "a trip keeps at least one linked person" is enforced inside the write
// (link_guard, migration 0012), not only by the route's count before it — two removals at once can't both pass.

async function call(who: string, method: string, path: string, body?: unknown) {
  const headers: Record<string, string> = { "Cf-Access-Authenticated-User-Email": who };
  if (body !== undefined) headers["Content-Type"] = "application/json";
  const res = await exports.default.fetch(new Request(`http://example.com${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) }));
  const text = await res.text();
  return { status: res.status, json: text ? JSON.parse(text) : undefined };
}

/** A trip with A (creator) and B, both linked. */
async function pair(tag: string) {
  const A = `${tag}a@x.io`, B = `${tag}b@x.io`;
  const r = await call(A, "POST", "/api/groups", { name: tag, currency: "THB", members: ["A", "B"] });
  const gid = r.json.group.id as string;
  const [a, b] = (r.json.members as { id: string }[]).map((m) => m.id);
  expect((await call(A, "PATCH", `/api/groups/${gid}/members/${b}`, { email: B })).status).toBe(200);
  return { A, B, gid, a, b };
}
const linked = async (gid: string) => db.linkedCount(env.DB, gid);

describe("last link, enforced in the write (ISSUES #68)", () => {
  it("the db refuses to unlink the last person, whichever way — even past the route's check", async () => {
    const t = await pair("ll1");
    await db.leaveTrip(env.DB, t.gid, t.b, null); // fine: A still linked
    await expect(db.leaveTrip(env.DB, t.gid, t.a, null)).rejects.toThrow(/last_link/);
    await expect(db.updateMember(env.DB, t.gid, t.a, { email: null }, null)).rejects.toThrow(/last_link/);
    await expect(db.deleteMember(env.DB, t.gid, t.a, null)).rejects.toThrow(/last_link/);
    expect(await linked(t.gid)).toBe(1);
    expect((await db.getMember(env.DB, t.gid, t.a))?.email).toBe(t.A); // rolled back, nothing half-done
    expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM link_guard").first<{ n: number }>()).toEqual({ n: 0 });
  });

  it("two people leaving at the same moment: one leaves, one gets 409 last_link, the trip keeps a link", async () => {
    const t = await pair("ll2");
    const [ra, rb] = await Promise.all([call(t.A, "POST", `/api/groups/${t.gid}/leave`, {}), call(t.B, "POST", `/api/groups/${t.gid}/leave`, {})]);
    expect([ra.status, rb.status].sort()).toEqual([204, 409]);
    expect([ra, rb].find((r) => r.status === 409)!.json.error.code).toBe("last_link");
    expect(await linked(t.gid)).toBe(1);
  });

  it("both clearing their own email at the same moment: one wins", async () => {
    const t = await pair("ll3");
    await call(t.B, "GET", `/api/groups/${t.gid}`); // B opens it (joined: only B may change B's email)
    const [ra, rb] = await Promise.all([
      call(t.A, "PATCH", `/api/groups/${t.gid}/members/${t.a}`, { email: null }),
      call(t.B, "PATCH", `/api/groups/${t.gid}/members/${t.b}`, { email: null }),
    ]);
    expect([ra.status, rb.status].sort()).toEqual([200, 409]);
    expect(await linked(t.gid)).toBe(1);
  });

  it("moving my link to another person still works when I'm the only one linked", async () => {
    const A = "ll4a@x.io";
    const r = await call(A, "POST", "/api/groups", { name: "ll4", currency: "THB", members: ["A", "Alias"] });
    const gid = r.json.group.id as string;
    const alias = r.json.members[1].id as string;
    expect((await call(A, "POST", `/api/groups/${gid}/me`, { memberId: alias })).status).toBe(200);
    expect((await db.getMember(env.DB, gid, alias))?.email).toBe(A);
    expect(await linked(gid)).toBe(1);
  });
});
