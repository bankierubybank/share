import { exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import type { Bill } from "../../src/db";
import { billStamp, mergeDelta, sinceOf } from "../../src/lib/delta";
import type { Summary } from "../../src/lib/summary";

type TripPage = { members: { id: string }[]; bills: Bill[]; summary: Summary };
type DeltaPage = { members: { id: string }[]; bills: Bill[]; summary?: Summary; stamps?: [string, string][] };

// 0.12.11 (ISSUES #52): refresh after a save loads only what changed (GET …/full?since=), and every API answer says
// who is signed in (X-Share-Who) so the app can drop the last person's local copies.

async function call(who: string, method: string, path: string, body?: unknown) {
  const headers: Record<string, string> = { "Cf-Access-Authenticated-User-Email": who };
  if (body !== undefined) headers["Content-Type"] = "application/json";
  const res = await exports.default.fetch(new Request(`http://example.com${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) }));
  const text = await res.text();
  const isJson = res.headers.get("Content-Type")?.includes("json");
  return { status: res.status, headers: res.headers, json: text && isJson ? JSON.parse(text) : undefined };
}

const ME = "delta@x.io";
async function trip(tag: string, n: number) {
  const r = await call(ME, "POST", "/api/groups", { name: tag, currency: "THB", members: ["A", "B"] });
  const gid = r.json.group.id as string;
  const ids = (r.json.members as { id: string }[]).map((m) => m.id);
  const bills: Bill[] = [];
  for (let i = 0; i < n; i++) {
    const b = await call(ME, "POST", `/api/groups/${gid}/bills`, {
      description: `Bill ${i}`, amount: 1000 + i, paidBy: ids[i % 2], date: `2026-10-${String(10 + i).padStart(2, "0")}`,
      category: "food", split: { mode: "equal", members: ids },
    });
    expect(b.status).toBe(201);
    bills.push(b.json.bill);
  }
  return { gid, ids };
}
const full = async (gid: string) => (await call(ME, "GET", `/api/groups/${gid}/full`)).json as TripPage;
const since = async (gid: string, s: string) => (await call(ME, "GET", `/api/groups/${gid}/full?since=${encodeURIComponent(s)}`)).json as DeltaPage;

describe("GET …/full?since= (delta page)", () => {
  it("nothing changed → no bills, every stamp matches, merge equals the full page", async () => {
    const t = await trip("d1", 3);
    const f = await full(t.gid);
    const d = await since(t.gid, sinceOf(f.bills));
    expect(d.bills).toEqual([]);
    expect(d.summary).toBeUndefined();
    expect(d.stamps).toEqual(f.bills.map((b) => [b.id, billStamp(b)]));
    expect(mergeDelta(d, f.bills)).toEqual(f);
  });

  it("an edit → only that bill comes back; the merged page (and summary) equals a full load", async () => {
    const t = await trip("d2", 3);
    const f = await full(t.gid);
    const target = f.bills[1];
    const e = await call(ME, "PUT", `/api/groups/${t.gid}/bills/${target.id}`, {
      description: "Edited", amount: 5000, paidBy: t.ids[0], date: target.date, category: "food", split: { mode: "equal", members: t.ids },
    });
    expect(e.status).toBe(200);
    const d = await since(t.gid, sinceOf(f.bills));
    expect(d.bills.map((b) => b.id)).toEqual([target.id]);
    const merged = mergeDelta(d, f.bills)!;
    expect(merged).toEqual(await full(t.gid));
    expect(merged.summary.total).toBe(f.summary.total - target.amount + 5000);
  });

  it("new and deleted bills: new comes back, deleted drops out of the stamps", async () => {
    const t = await trip("d3", 3);
    const f = await full(t.gid);
    expect((await call(ME, "DELETE", `/api/groups/${t.gid}/bills/${f.bills[0].id}`)).status).toBe(204);
    const add = await call(ME, "POST", `/api/groups/${t.gid}/bills`, {
      description: "New", amount: 700, paidBy: t.ids[1], date: "2026-11-01", category: "food", split: { mode: "equal", members: t.ids },
    });
    const d = await since(t.gid, sinceOf(f.bills));
    expect(d.bills.map((b) => b.id)).toEqual([add.json.bill.id]);
    expect(d.stamps!.map(([id]) => id)).not.toContain(f.bills[0].id);
    expect(mergeDelta(d, f.bills)).toEqual(await full(t.gid));
  });

  it("changes that don't move updated_at (comment, receipt, restore) → a stamp mismatch → load in full", async () => {
    const t = await trip("d4", 2);
    let f = await full(t.gid);
    expect((await call(ME, "POST", `/api/groups/${t.gid}/bills/${f.bills[0].id}/comments`, { body: "hi" })).status).toBe(201);
    let d = await since(t.gid, sinceOf(f.bills));
    expect(d.bills).toEqual([]); // nothing newer by updated_at…
    expect(mergeDelta(d, f.bills)).toBeNull(); // …but the comment count changed: not trusted

    f = await full(t.gid);
    expect((await call(ME, "DELETE", `/api/groups/${t.gid}/bills/${f.bills[1].id}`)).status).toBe(204);
    const afterDelete = await full(t.gid);
    expect((await call(ME, "POST", `/api/groups/${t.gid}/bills/${f.bills[1].id}/restore`, {})).status).toBe(200);
    d = await since(t.gid, sinceOf(afterDelete.bills));
    expect(mergeDelta(d, afterDelete.bills)).toBeNull(); // restored bill isn't in that copy
  });

  it("a bad `since` is ignored (full page with summary); the delta is still one request and needs membership", async () => {
    const t = await trip("d5", 1);
    for (const s of ["yesterday", "2026-10-01", "2026-10-01T00:00:00Z' OR 1=1", ""]) {
      const r = await call(ME, "GET", `/api/groups/${t.gid}/full?since=${encodeURIComponent(s)}`);
      expect(r.status, s).toBe(200);
      expect(r.json.summary, s).toBeDefined();
      expect(r.json.stamps, s).toBeUndefined();
      expect(r.json.bills.length, s).toBe(1);
    }
    expect((await call("stranger@x.io", "GET", `/api/groups/${t.gid}/full?since=2026-01-01T00:00:00.000Z`)).status).toBe(403);
  });

  it("a server answer without stamps (older Worker) is used as is", async () => {
    const t = await trip("d6", 1);
    const f = await full(t.gid);
    expect(mergeDelta(f, [] as Bill[])).toEqual(f);
  });
});

describe("X-Share-Who", () => {
  it("a short tag per person on API answers: stable, different per person, not the email", async () => {
    const a1 = (await call("who-a@x.io", "GET", "/api/me")).headers.get("X-Share-Who");
    const a2 = (await call("who-a@x.io", "GET", "/api/me/groups")).headers.get("X-Share-Who");
    const b = (await call("who-b@x.io", "GET", "/api/me")).headers.get("X-Share-Who");
    expect(a1).toMatch(/^[0-9a-f]{16}$/);
    expect(a2).toBe(a1);
    expect(b).not.toBe(a1);
    expect(a1).not.toContain("who-a");
  });

  it("no identity → no tag; non-API pages → no tag", async () => {
    expect((await call("<b>junk</b>", "GET", "/api/me")).headers.get("X-Share-Who")).toBeNull();
    expect((await call("who-a@x.io", "GET", "/")).headers.get("X-Share-Who")).toBeNull();
  });
});
