import { exports } from "cloudflare:workers";
import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { runBackup } from "../../src/backup";
import { scheduledMaintenance } from "../../src/routes";
import { TRIP_LIMIT } from "../../src/lib/limits";

// Security audit run-1, leads 6–11 (ISSUES #70–#75): all six held on local workerd / D1 / R2 (2026-12-04).
// Leads 9, 10, 11 fixed in 0.12.4, lead 7 in 0.12.7 (backup streams: test/integration/backup-stream.test.ts),
// leads 6 and 8 in 0.12.9. These keep them fixed.

async function call(who: string, method: string, path: string, body?: unknown, raw?: string) {
  const headers: Record<string, string> = { "Cf-Access-Authenticated-User-Email": who };
  if (body !== undefined || raw !== undefined) headers["Content-Type"] = "application/json";
  const res = await exports.default.fetch(new Request(`http://example.com${path}`, { method, headers, body: raw ?? (body === undefined ? undefined : JSON.stringify(body)) }));
  const text = await res.text();
  let json: any;
  try { json = text ? JSON.parse(text) : undefined; } catch { json = text; }
  return { status: res.status, json, timing: res.headers.get("Server-Timing") };
}

async function trip(who: string, name: string, members: string[]) {
  const r = await call(who, "POST", "/api/groups", { name, currency: "THB", members });
  expect(r.status).toBe(201);
  return { gid: r.json.group.id as string, ids: (r.json.members as { id: string }[]).map((m) => m.id) };
}

describe("lead 6 (fixed 0.12.9): move/merge carried source creators' / commenters' emails into the target trip", () => {
  it("a bill made and commented on by someone no longer linked loses their email on a move; linked people keep theirs", async () => {
    const M = "l6m@x.io", SAM = "l6sam@x.io", X = "l6x@x.io";
    const mine = await trip(M, "Mine6", ["M", "Sam"]);
    const [mM, mSam] = mine.ids;
    expect((await call(M, "PATCH", `/api/groups/${mine.gid}/members/${mSam}`, { email: SAM })).status).toBe(200);
    const b = await call(SAM, "POST", `/api/groups/${mine.gid}/bills`, { description: "Taxi", amount: 1000, paidBy: mSam, date: "2026-10-01", category: "transport", split: { mode: "equal", members: [mM, mSam] } });
    expect(b.status).toBe(201);
    const bid = b.json.bill.id as string;
    expect((await call(SAM, "POST", `/api/groups/${mine.gid}/bills/${bid}/comments`, { body: "hi" })).status).toBe(201);
    expect((await call(M, "POST", `/api/groups/${mine.gid}/bills/${bid}/comments`, { body: "mine" })).status).toBe(201);
    // Sam unlinks themself (allowed: own person). Since 0.12.2 a linked Sam would block the move (others_linked).
    expect((await call(SAM, "PATCH", `/api/groups/${mine.gid}/members/${mSam}`, { email: null })).status).toBe(200);

    const theirs = await trip(X, "Theirs6", ["X", "M"]);
    expect((await call(X, "PATCH", `/api/groups/${theirs.gid}/members/${theirs.ids[1]}`, { email: M })).status).toBe(200);
    const mv = await call(M, "POST", `/api/groups/${mine.gid}/bills/${bid}/move`, { targetGroupId: theirs.gid, addMissingMembers: true });
    expect(mv.status).toBe(200);

    const seen = await call(X, "GET", `/api/groups/${theirs.gid}`);
    const moved = seen.json.bills.find((x: { id: string }) => x.id === bid);
    const comments = (await call(X, "GET", `/api/groups/${theirs.gid}/bills/${bid}/comments`)).json.comments;
    console.log("lead 6:", { createdBy: moved.createdBy, commentActor: comments[0]?.actor });
    // Before 0.12.9 X (never in Mine) read Sam's sign-in email here. M is linked in Theirs: M's stays.
    expect(moved.createdBy).toBeNull();
    expect(comments.map((x: { body: string; actor: string | null }) => [x.body, x.actor])).toEqual([["hi", null], ["mine", M]]);
    expect(JSON.stringify(seen.json)).not.toContain(SAM);
  });
});

describe("lead 7 (fixed 0.12.7): how big one bill gets — the backup used to hold the whole database in memory", () => {
  it("one maxed itemized bill: stored size and the bills one 128 MB isolate could back up", async () => {
    const W = "l7@x.io";
    const names = Array.from({ length: 50 }, (_, i) => `P${String(i).padStart(2, "0")}`);
    const t = await trip(W, "Big7", names);
    // Largest itemized body that fits the 32 KiB cap: 100 items, 120-char names, as many people per item as fit.
    const make = (per: number) => ({ description: "Big".padEnd(120, "y"), paidBy: t.ids[0], date: "2026-10-01", category: "food", split: { mode: "itemized", items: Array.from({ length: 100 }, (_, i) => ({ description: `${i}`.padEnd(120, "x"), amount: 100, members: t.ids.slice(0, per) })) } });
    const size = (b: unknown) => new TextEncoder().encode(JSON.stringify(b)).length;
    let per = 1;
    while (per < 50 && size(make(per + 1)) <= 32 * 1024) per++;
    const body = make(per);
    const bytes = size(body);
    const r = await call(W, "POST", `/api/groups/${t.gid}/bills`, body);
    expect(r.status).toBe(201);
    const row = await env.DB.prepare("SELECT length(split_json) n FROM bills WHERE id = ?").bind(r.json.bill.id).first<{ n: number }>();
    const before = (await runBackup(env)).rows;
    // JSON of the whole dump + gzip buffer: at least ~2× the text is held at once.
    const perBill = row!.n + 400; // + shares / payers / columns
    console.log("lead 7:", { requestBytes: bytes, splitJson: row!.n, billsPer128MB_at2x: Math.floor((128 * 1024 * 1024) / (2 * perBill)), billsPerTrip: 5000, backupRows: before });
    expect(row!.n).toBeGreaterThan(20_000); // ~25–30 KB a bill: ~2 600 such bills (a half-full trip) already reach 128 MB
  });
});

describe("lead 6 (fixed 0.12.9): merge", () => {
  it("merging drops the emails of people not linked in the target, keeps the others; the target's own bills untouched", async () => {
    const M = "l6bm@x.io", SAM = "l6bsam@x.io", X = "l6bx@x.io", GONE = "l6bgone@x.io";
    const src = await trip(M, "Src6", ["M", "Sam"]);
    expect((await call(M, "PATCH", `/api/groups/${src.gid}/members/${src.ids[1]}`, { email: SAM })).status).toBe(200);
    const sb = (await call(SAM, "POST", `/api/groups/${src.gid}/bills`, { description: "Boat", amount: 600, paidBy: src.ids[1], date: "2026-10-02", category: "transport", split: { mode: "equal", members: src.ids } })).json.bill.id;
    const mb = (await call(M, "POST", `/api/groups/${src.gid}/bills`, { description: "Food", amount: 400, paidBy: src.ids[0], date: "2026-10-02", category: "food", split: { mode: "equal", members: src.ids } })).json.bill.id;
    expect((await call(SAM, "POST", `/api/groups/${src.gid}/bills/${mb}/comments`, { body: "yum" })).status).toBe(201);
    expect((await call(SAM, "PATCH", `/api/groups/${src.gid}/members/${src.ids[1]}`, { email: null })).status).toBe(200);

    const dst = await trip(X, "Dst6", ["X", "M", "Gone"]);
    expect((await call(X, "PATCH", `/api/groups/${dst.gid}/members/${dst.ids[1]}`, { email: M })).status).toBe(200);
    expect((await call(X, "PATCH", `/api/groups/${dst.gid}/members/${dst.ids[2]}`, { email: GONE })).status).toBe(200);
    const own = (await call(GONE, "POST", `/api/groups/${dst.gid}/bills`, { description: "Own", amount: 300, paidBy: dst.ids[2], date: "2026-10-03", category: "food", split: { mode: "equal", members: dst.ids } })).json.bill.id;
    expect((await call(GONE, "PATCH", `/api/groups/${dst.gid}/members/${dst.ids[2]}`, { email: null })).status).toBe(200);

    const mg = await call(M, "POST", `/api/groups/${dst.gid}/merge`, { sourceGroupId: src.gid, addMissingMembers: true });
    expect(mg.status).toBe(200);
    const seen = (await call(X, "GET", `/api/groups/${dst.gid}`)).json;
    const by = (id: string) => seen.bills.find((x: { id: string }) => x.id === id).createdBy;
    expect([by(sb), by(mb)]).toEqual([null, M]);
    expect(by(own)).toBe(GONE); // the target's own history is not this merge's business
    const comments = (await call(X, "GET", `/api/groups/${dst.gid}/bills/${mb}/comments`)).json.comments;
    expect(comments.map((x: { actor: string | null }) => x.actor)).toEqual([null]);
  });
});

describe("lead 8 (fixed 0.12.9): trips per sign-in are capped", () => {
  const create = (who: string, name = "T8") => call(who, "POST", "/api/groups", { name, currency: "THB", members: ["A"] });
  /** Trips `who` created, made directly (no members needed: the cap only counts groups.created_by). */
  const seed = (who: string, n: number, tag: string) =>
    env.DB.batch(Array.from({ length: n }, (_, i) =>
      env.DB.prepare("INSERT INTO groups (id, name, currency, created_by) VALUES (?, 'seed', 'THB', ?)").bind(`${tag}${String(i).padStart(4, "0")}aaaaaaaaaaaaaaaa`.slice(0, 22), who)));

  it("records the creator; the 200th trip is fine, the 201st is 409 limit; the bin counts; deleting for good frees a place", async () => {
    const W = "l8@x.io";
    const first = await create(W);
    expect(first.status).toBe(201);
    expect((await env.DB.prepare("SELECT created_by FROM groups WHERE id = ?").bind(first.json.group.id).first<{ created_by: string }>())!.created_by).toBe(W);
    await seed(W, TRIP_LIMIT - 2, "l8s");
    expect((await create(W)).status).toBe(201); // number 200
    const over = await create(W);
    expect(over.status).toBe(409);
    expect(over.json.error.code).toBe("limit");
    expect((await create("l8other@x.io")).status).toBe(201); // per sign-in, not global

    expect((await call(W, "DELETE", `/api/groups/${first.json.group.id}`)).status).toBe(204); // → bin
    expect((await create(W)).status).toBe(409);
    expect((await call(W, "DELETE", `/api/groups/${first.json.group.id}?forever=1`)).status).toBe(204);
    expect((await create(W)).status).toBe(201);
  }, 30_000);

  it("two creates at once for the last place: exactly one gets it", async () => {
    const W = "l8race@x.io";
    await seed(W, TRIP_LIMIT - 1, "l8r");
    const codes = (await Promise.all([create(W, "R1"), create(W, "R2"), create(W, "R3")])).map((r) => r.status).sort();
    expect(codes).toEqual([201, 409, 409]);
    expect((await env.DB.prepare("SELECT COUNT(*) AS n FROM groups WHERE created_by = ?").bind(W).first<{ n: number }>())!.n).toBe(TRIP_LIMIT);
  }, 30_000);
});

describe("lead 9 (fixed 0.12.4): /api/me/overview cost grows with trips other people link me to", () => {
  it("victim linked to N trips by someone else: overview has no cap and its db time grows", async () => {
    const ATT = "l9att@x.io", VIC = "l9vic@x.io";
    const timings: Record<number, { trips: number; dbMs: number }> = {};
    let linked = 0;
    for (const target of [10, 40]) {
      while (linked < target) {
        const t = await trip(ATT, `T9 ${linked}`, ["Att", "Vic"]);
        expect((await call(ATT, "PATCH", `/api/groups/${t.gid}/members/${t.ids[1]}`, { email: VIC })).status).toBe(200); // no consent asked
        const stmts = [];
        for (let i = 0; i < 100; i++) {
          const bid = `b9${linked}x${i}`;
          stmts.push(env.DB.prepare("INSERT INTO bills (id, group_id, kind, description, amount, paid_by, date, split_mode) VALUES (?, ?, 'expense', 'x', 200, ?, '2026-10-01', 'equal')").bind(bid, t.gid, t.ids[0]));
          stmts.push(env.DB.prepare("INSERT INTO bill_shares (bill_id, member_id, amount) VALUES (?, ?, 100), (?, ?, 100)").bind(bid, t.ids[0], bid, t.ids[1]));
        }
        await env.DB.batch(stmts);
        linked++;
      }
      const r = await call(VIC, "GET", "/api/me/overview");
      expect(r.status).toBe(200);
      const dur = Number(/db;dur=([\d.]+)/.exec(r.timing ?? "")?.[1] ?? NaN);
      timings[target] = { trips: r.json.trips.length, dbMs: dur };
    }
    const plan = await env.DB.prepare(`EXPLAIN QUERY PLAN WITH me AS (SELECT m.id AS mid, m.group_id AS gid FROM members m JOIN groups g ON g.id = m.group_id WHERE m.email = ?1 AND g.deleted_at IS NULL),
      live AS (SELECT b.id, b.group_id, b.kind, b.amount FROM bills b JOIN me ON b.group_id = me.gid WHERE b.deleted_at IS NULL)
      SELECT me.gid, (SELECT COALESCE(SUM(amount), 0) FROM live WHERE group_id = me.gid) FROM me`).bind(VIC).all().catch((e) => ({ results: [String(e)] }));
    console.log("lead 9:", JSON.stringify(timings), JSON.stringify(plan.results).slice(0, 600));
    expect(timings[40].trips).toBe(40); // grows linearly (indexed); capped at 200 below
  }, 30_000); // heavy: many rows / 1001 R2 objects; slower under the full gate

  it("overview stops at the newest 200 linked trips, like the my-trips list", async () => {
    const VIC = "l9cap@x.io";
    const stmts = [];
    for (let i = 0; i < 205; i++) {
      const created = `2026-01-01T00:00:${String(i % 60).padStart(2, "0")}.${String(i).padStart(3, "0")}Z`;
      stmts.push(env.DB.prepare("INSERT INTO groups (id, name, currency, created_at) VALUES (?, 'x', 'THB', ?)").bind(`l9g${i}`, created));
      stmts.push(env.DB.prepare("INSERT INTO members (id, group_id, name, email, position) VALUES (?, ?, 'Vic', ?, 0)").bind(`l9m${i}`, `l9g${i}`, VIC));
    }
    await env.DB.batch(stmts);
    const r = await call(VIC, "GET", "/api/me/overview");
    expect(r.status).toBe(200);
    expect(r.json.trips).toHaveLength(200);
    expect((await call(VIC, "GET", "/api/me/groups")).json.groups).toHaveLength(200);
  }, 30_000); // heavy: many rows / 1001 R2 objects; slower under the full gate
});

describe("lead 10 (fixed 0.12.4): R2 deletes of more than 1000 receipt keys", () => {
  // Local R2 takes any number of keys; prod's binding takes ≤ 1000 per delete() (R2 Workers API reference).
  // This bucket wrapper behaves like prod so the nightly bin step can be watched.
  const prodLike = (b: R2Bucket): R2Bucket => new Proxy(b, {
    get(t, k) {
      if (k === "delete") return async (keys: string | string[]) => {
        if (Array.isArray(keys) && keys.length > 1000) throw new Error(`delete() got ${keys.length} keys (max 1000)`);
        return t.delete(keys);
      };
      const v = Reflect.get(t, k);
      return typeof v === "function" ? v.bind(t) : v;
    },
  });

  it("a binned trip with 1001 receipts expires: trip and all 1001 receipts gone", async () => {
    const W = "l10@x.io";
    const t = await trip(W, "R10", ["A"]);
    const stmts = [];
    for (let i = 0; i < 1001; i++) {
      stmts.push(env.DB.prepare("INSERT INTO bills (id, group_id, kind, description, amount, paid_by, date, split_mode, receipt_key) VALUES (?, ?, 'expense', 'x', 100, ?, '2026-10-01', 'equal', ?)").bind(`r10b${i}`, t.gid, t.ids[0], `${t.gid}/r10b${i}/k`));
    }
    stmts.push(env.DB.prepare("UPDATE groups SET deleted_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-31 days') WHERE id = ?").bind(t.gid));
    await env.DB.batch(stmts);
    for (let i = 0; i < 1001; i += 50) await Promise.all(Array.from({ length: Math.min(50, 1001 - i) }, (_, j) => env.RECEIPTS.put(`${t.gid}/r10b${i + j}/k`, "x")));
    const err = await scheduledMaintenance({ ...env, RECEIPTS: prodLike(env.RECEIPTS) } as Env).then(() => null, (e: Error) => e.message);
    const gone = !(await env.DB.prepare("SELECT 1 FROM groups WHERE id = ?").bind(t.gid).first());
    let left = 0, cursor: string | undefined;
    do {
      const page = await env.RECEIPTS.list({ prefix: `${t.gid}/`, cursor });
      left += page.objects.length;
      cursor = page.truncated ? page.cursor : undefined;
    } while (cursor);
    console.log("lead 10:", { err, tripGone: gone, objectsLeft: left });
    // Before 0.12.4 the bin step failed after the D1 delete and left all 1001 objects with nothing pointing at them.
    expect({ gone, left }).toEqual({ gone: true, left: 0 });
    expect(err ?? "").not.toContain("bin");
  }, 30_000); // heavy: many rows / 1001 R2 objects; slower under the full gate
});

describe("lead 11 (fixed 0.12.4): DELETE /api/me/push reads an uncapped body", () => {
  it("a 64 KiB body (twice the 32 KiB cap) is refused; a normal one still works", async () => {
    const raw = JSON.stringify({ endpoint: "https://fcm.googleapis.com/fcm/send/abc", pad: "a".repeat(64 * 1024) });
    const r = await call("l11@x.io", "DELETE", "/api/me/push", undefined, raw);
    console.log("lead 11:", r.status);
    expect(r.status).toBe(413);
    const ok = await call("l11@x.io", "DELETE", "/api/me/push", { endpoint: "https://fcm.googleapis.com/fcm/send/abc" });
    expect(ok.status).toBe(204);
  });
});
