import { exports } from "cloudflare:workers";
import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";

// v0.12.18: copy a trip — same people and setup, no bills; others get in only when asked for.

async function call(who: string, method: string, path: string, body?: unknown) {
  const headers: Record<string, string> = { "Cf-Access-Authenticated-User-Email": who };
  if (body !== undefined) headers["Content-Type"] = "application/json";
  const res = await exports.default.fetch(new Request(`http://example.com${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) }));
  const text = await res.text();
  return { status: res.status, json: text ? JSON.parse(text) : undefined, text };
}

/** Ann (owner), Ben (linked, PromptPay) and Cat (no email), with a category, two subgroups, favourites and a bill. */
async function source(tag: string) {
  const [ann, ben] = [`ann-${tag}@x.io`, `ben-${tag}@x.io`];
  const r = await call(ann, "POST", "/api/groups", { name: "Source", currency: "JPY", members: ["Ann", "Ben", "Cat"] });
  const root = `/api/groups/${r.json.group.id}`;
  const ids = (r.json.members as { id: string }[]).map((m) => m.id);
  expect((await call(ann, "PATCH", `${root}/members/${ids[1]}`, { email: ben, promptpay: "0812345678" })).status).toBe(200);
  const cat = (await call(ann, "POST", `${root}/categories`, { name: "Diving", icon: "beach_access" })).json.category;
  await call(ann, "POST", `${root}/subgroups`, { name: "Zed", memberIds: [ids[0], ids[2]] });
  await call(ann, "POST", `${root}/subgroups`, { name: "Alpha", memberIds: [ids[1]] });
  const bill = { description: "Boat", amount: 9000, paidBy: ids[1], category: `c:${cat.id}`, split: { mode: "shares", weights: [{ memberId: ids[1], weight: 2 }, { memberId: ids[2], weight: 1 }] } };
  expect((await call(ann, "POST", `${root}/templates`, { name: "Boat", bill })).status).toBe(201);
  expect((await call(ann, "POST", `${root}/bills`, { ...bill, date: "2026-12-20" })).status).toBe(201);
  await call(ann, "PATCH", root, { budget: 50000, startDate: "2026-12-20", endDate: "2026-12-22" });
  return { ann, ben, root, ids, gid: r.json.group.id as string, catId: cat.id as string };
}

describe("copy trip", () => {
  it("same people, currency, categories, subgroups and favourites, with new ids; no bills, budget, dates or trace", async () => {
    const s = await source("copy1");
    const r = await call(s.ann, "POST", `${s.root}/copy`, { name: " Next  trip " });
    expect(r.status, r.text).toBe(201);
    expect(r.json.group).toMatchObject({ name: "Next trip", currency: "JPY", budget: null, startDate: null, endDate: null, archived: false });
    const { text, json: p } = await call(s.ann, "GET", `/api/groups/${r.json.group.id}/full`);
    const [a, b, c] = p.members;
    expect(p.members.map((m: { name: string; email: string | null; promptpay: string | null }) => [m.name, m.email, m.promptpay]))
      .toEqual([["Ann", s.ann, null], ["Ben", null, "0812345678"], ["Cat", null, null]]);
    expect(p.me).toBe(a.id);
    expect(r.json.me).toBe(a.id);
    expect(p.bills).toEqual([]);
    expect(p.categories).toMatchObject([{ name: "Diving", icon: "beach_access" }]);
    expect(p.subgroups.map((x: { name: string; memberIds: string[] }) => [x.name, x.memberIds])).toEqual([["Zed", [a.id, c.id]], ["Alpha", [b.id]]]);
    expect(p.templates).toMatchObject([{ name: "Boat", bill: { amount: 9000, paidBy: b.id, category: `c:${p.categories[0].id}`, splitMode: "shares" } }]);
    expect(p.activity.map((x: { action: string }) => x.action)).toEqual(["group.create"]);
    // Ids are secrets: nothing from the source trip in the copy, and nothing about the copy in the source.
    for (const id of [s.gid, ...s.ids, s.catId]) expect(text).not.toContain(id);
    expect((await call(s.ann, "GET", `${s.root}/full`)).text).not.toContain(r.json.group.id);
    expect((await call(s.ben, "GET", `/api/groups/${r.json.group.id}`)).status).toBe(403);
  });

  it("keepAccess: the others can open it, not yet 'joined', and get one notice about the new trip", async () => {
    const s = await source("copy2");
    // Ben makes the copy: he is linked as Ben, not as the first person.
    const r = await call(s.ben, "POST", `${s.root}/copy`, { name: "With you", keepAccess: true });
    expect(r.status, r.text).toBe(201);
    const root = `/api/groups/${r.json.group.id}`;
    expect(r.json.members.map((m: { email: string | null }) => m.email)).toEqual([s.ann, s.ben, null]);
    expect(r.json.me).toBe(r.json.members[1].id);
    const seen = await env.DB.prepare("SELECT name, seen_at IS NOT NULL AS seen FROM members WHERE group_id = ? ORDER BY position").bind(r.json.group.id).all();
    expect(seen.results).toEqual([{ name: "Ann", seen: 0 }, { name: "Ben", seen: 1 }, { name: "Cat", seen: 0 }]);
    const notices = await env.DB.prepare("SELECT identity FROM added_notices WHERE group_id = ?").bind(r.json.group.id).all();
    expect(notices.results).toEqual([{ identity: s.ann }]);
    expect((await call(s.ann, "GET", root)).json.me).toBe(r.json.members[0].id);
  });

  it("an archived trip can be copied (and stays archived); a deleted one can't; a stale favourite is left out", async () => {
    const s = await source("copy3");
    const extra = (await call(s.ann, "POST", `${s.root}/members`, { name: "Dan" })).json.member.id;
    await call(s.ann, "POST", `${s.root}/templates`, { name: "Dan's", bill: { description: "X", amount: 100, paidBy: extra, category: "other", split: { mode: "equal", members: [extra] } } });
    expect((await call(s.ann, "DELETE", `${s.root}/members/${extra}`)).status).toBe(204);
    await call(s.ann, "PATCH", s.root, { archived: true });
    const r = await call(s.ann, "POST", `${s.root}/copy`, { name: "Again" });
    expect(r.status, r.text).toBe(201);
    const p = (await call(s.ann, "GET", `/api/groups/${r.json.group.id}/full`)).json;
    expect(p.templates.map((x: { name: string }) => x.name)).toEqual(["Boat"]);
    expect((await call(s.ann, "GET", s.root)).json.group.archived).toBe(true);
    await call(s.ann, "DELETE", s.root);
    expect((await call(s.ann, "POST", `${s.root}/copy`, { name: "Again" })).status).toBe(410);
  });

  it("only people in the trip; validated; counts towards the trip limit", async () => {
    const s = await source("copy4");
    expect((await call("stranger-copy@x.io", "POST", `${s.root}/copy`, { name: "Mine" })).status).toBe(403);
    for (const bad of [{}, { name: "" }, { name: "x".repeat(61) }, { name: "X", keepAccess: "yes" }, []])
      expect((await call(s.ann, "POST", `${s.root}/copy`, bad)).status, JSON.stringify(bad)).toBe(400);
    const have = (await env.DB.prepare("SELECT COUNT(*) n FROM groups WHERE created_by = ?").bind(s.ann).first<{ n: number }>())!.n;
    expect(have).toBe(1);
    await env.DB.batch(Array.from({ length: 199 }, (_, i) =>
      env.DB.prepare("INSERT INTO groups (id, name, currency, created_by) VALUES (?, 'filler', 'THB', ?)").bind(`copylimit${String(i).padStart(13, "0")}`, s.ann)));
    const r = await call(s.ann, "POST", `${s.root}/copy`, { name: "One too many", keepAccess: true });
    expect(r.status).toBe(409);
    expect(r.json.error.code).toBe("limit");
  });
});
