import { env } from "cloudflare:workers";
import { createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import worker from "../../src/index";

// Several people act on the same thing in the same moment. The local database answers in under a millisecond, so such
// requests would hardly overlap here; `slowDb` adds the wait that every database call has on prod.

type Json = any; // eslint-disable-line @typescript-eslint/no-explicit-any
const run = Math.random().toString(36).slice(2, 8);
const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);
const wait = () => new Promise((r) => setTimeout(r, 5 + Math.random() * 25));

function slowDb(db: D1Database): D1Database {
  const real = new WeakMap<object, D1PreparedStatement>();
  const slow = (st: D1PreparedStatement): D1PreparedStatement => {
    const w = {
      bind: (...a: unknown[]) => slow(st.bind(...a)),
      first: async (...a: []) => (await wait(), st.first(...a)),
      all: async () => (await wait(), st.all()),
      run: async () => (await wait(), st.run()),
      raw: async (...a: []) => (await wait(), st.raw(...a)),
    } as unknown as D1PreparedStatement;
    real.set(w, st);
    return w;
  };
  return {
    prepare: (q: string) => slow(db.prepare(q)),
    batch: async (xs: D1PreparedStatement[]) => (await wait(), db.batch(xs.map((x) => real.get(x) ?? x))),
  } as unknown as D1Database;
}

async function as(who: string, method: string, path: string, body?: unknown) {
  const headers: Record<string, string> = { "Cf-Access-Authenticated-User-Email": who };
  if (body !== undefined) headers["Content-Type"] = "application/json";
  const ctx = createExecutionContext();
  const req = new Request(`http://example.com${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const res = await worker.fetch!(req as Json, { ...env, DB: slowDb((env as Json).DB) } as Json, ctx);
  const text = await res.text();
  await waitOnExecutionContext(ctx);
  return { status: res.status, text, json: (text ? JSON.parse(text) : undefined) as Json };
}

/** A trip with `n` people, every one linked to their own sign-in. */
async function trip(n: number, tag: string) {
  const mail = Array.from({ length: n }, (_, i) => `mu${i}-${tag}-${run}@example.com`);
  const r = await as(mail[0], "POST", "/api/groups", { name: `Multi ${tag}`, currency: "THB", members: mail.map((_, i) => `P${i}`) });
  expect(r.status, r.text).toBe(201);
  const root = `/api/groups/${r.json.group.id}`;
  const ids = (r.json.members as { id: string }[]).map((m) => m.id);
  for (let i = 1; i < n; i++) expect((await as(mail[0], "PATCH", `${root}/members/${ids[i]}`, { email: mail[i] })).status).toBe(200);
  return { mail, root, ids };
}

const bill = (paidBy: string, members: string[], amount: number, description: string, extra = {}) =>
  ({ description, amount, paidBy, date: "2026-12-24", split: { mode: "equal", members }, ...extra });

// The added delay makes these slow on a busy machine (over the default 5 s).
describe("many people, same moment", { timeout: 60_000 }, () => {
  it("the same bill sent many times (bad network) is saved once", async () => {
    const t = await trip(3, "retry");
    const body = bill(t.ids[0], t.ids, 90000, "Once", { clientRef: crypto.randomUUID() });
    const rs = await Promise.all(Array.from({ length: 15 }, () => as(t.mail[0], "POST", `${t.root}/bills`, body)));
    expect(new Set(rs.map((r) => r.json.bill?.id)).size).toBe(1);
    expect(rs.filter((r) => r.status === 201)).toHaveLength(1);
    expect((await as(t.mail[1], "GET", t.root)).json.bills).toHaveLength(1);
  });

  it("everyone edits one bill in the same moment: the result is one person's edit, whole", async () => {
    const t = await trip(8, "edit");
    const id = (await as(t.mail[0], "POST", `${t.root}/bills`, bill(t.ids[0], t.ids, 80000, "Start"))).json.bill.id;
    const edits = t.mail.map((_, i) => bill(t.ids[i], t.ids.slice(0, i + 1), 10007 * (i + 1), `Edit ${i}`));
    const rs = await Promise.all(edits.map((e, i) => as(t.mail[i], "PUT", `${t.root}/bills/${id}`, e)));
    expect(rs.map((r) => r.status)).toEqual(rs.map(() => 200));
    const b = (await as(t.mail[0], "GET", t.root)).json.bills[0];
    const won = edits[Number(b.description.split(" ")[1])];
    expect([b.amount, b.payers, b.shares.map((s: Json) => s.memberId).sort()]).toEqual([won.amount, [{ memberId: won.paidBy, amount: won.amount }], [...won.split.members].sort()]);
    expect(sum(b.shares.map((s: Json) => s.amount))).toBe(b.amount);
  });

  it("edits based on the same version (ifUpdatedAt): one wins, the others hear about it", async () => {
    const t = await trip(8, "stale");
    for (let round = 0; round < 5; round++) {
      const b = (await as(t.mail[0], "POST", `${t.root}/bills`, bill(t.ids[0], t.ids, 80000, "Start"))).json.bill;
      const rs = await Promise.all(t.mail.map((who, i) => as(who, "PUT", `${t.root}/bills/${b.id}`, bill(t.ids[i], t.ids, 1000 + i, `Edit ${i}`, { ifUpdatedAt: b.updatedAt }))));
      expect(rs.map((r) => r.status).sort()).toEqual([200, ...Array(7).fill(409)]);
    }
  });

  it("one deletes a bill while others edit it: no edit claims to be saved without a bill", async () => {
    const t = await trip(5, "del");
    for (let round = 0; round < 8; round++) {
      const id = (await as(t.mail[0], "POST", `${t.root}/bills`, bill(t.ids[0], t.ids, 50000, "Start"))).json.bill.id;
      const rs = await Promise.all(t.mail.map((who, i) =>
        i === 2 ? as(who, "DELETE", `${t.root}/bills/${id}`) : as(who, "PUT", `${t.root}/bills/${id}`, bill(t.ids[i], t.ids, 1000 + i, `Edit ${i}`))));
      expect(rs[2].status).toBe(204);
      for (const r of rs.filter((_, i) => i !== 2)) {
        if (r.status === 200) expect(r.json.bill, "200 with no bill").not.toBeNull();
        else expect(r.status, r.text).toBe(404);
      }
      // Nothing was written to the deleted bill: its last log line is the delete.
      const log = (await as(t.mail[0], "GET", `${t.root}/activity`)).json.activity.filter((a: Json) => a.entityId === id);
      expect(log.filter((a: Json) => a.action === "bill.update")).toHaveLength(rs.filter((r) => r.status === 200).length);
    }
  });

  it("a person is removed while bills for them come in: refused one way or the other, never an error", async () => {
    const t = await trip(5, "leave");
    for (let round = 0; round < 8; round++) {
      const add = await as(t.mail[0], "POST", `${t.root}/members`, { name: `Guest ${round}` });
      const guest = add.json.member.id;
      const rs = await Promise.all([
        ...t.mail.map((who, i) => as(who, "POST", `${t.root}/bills`, bill(t.ids[i], [t.ids[i], guest], 1000, `G${round}-${i}`))),
        as(t.mail[1], "DELETE", `${t.root}/members/${guest}`),
      ]);
      expect(rs.map((r) => r.status).filter((s) => s >= 500), rs.map((r) => r.status).join()).toEqual([]);
      const end = (await as(t.mail[0], "GET", t.root)).json;
      const people = new Set(end.members.map((m: Json) => m.id));
      for (const b of end.bills) for (const s of b.shares) expect(people.has(s.memberId)).toBe(true);
    }
  });
});
