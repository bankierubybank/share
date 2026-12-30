import { exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";

// v0.13.0: bills from another app's file.

async function call(who: string, method: string, path: string, body?: unknown) {
  const headers: Record<string, string> = { "Cf-Access-Authenticated-User-Email": who };
  if (body !== undefined) headers["Content-Type"] = "application/json";
  const res = await exports.default.fetch(new Request(`http://example.com${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) }));
  const text = await res.text();
  return { status: res.status, json: text ? JSON.parse(text) : undefined };
}
async function trip(tag: string, names = ["Ann", "Ben", "Cat"]) {
  const me = `imp-${tag}@x.io`;
  const r = await call(me, "POST", "/api/groups", { name: "Import", currency: "THB", members: names });
  return { me, root: `/api/groups/${r.json.group.id}`, ids: (r.json.members as { id: string }[]).map((m) => m.id) };
}
let n = 0;
const ref = () => `ref-${++n}-abcdefgh`;

describe("POST /import", () => {
  it("adds every kind of bill, in file order, with one history entry; balances add up", async () => {
    const t = await trip("all");
    const [a, b, c] = t.ids;
    const bills = [
      { description: "Hotel", amount: 30000, paidBy: a, date: "2024-05-16", category: "lodging", split: { mode: "equal", members: t.ids }, clientRef: ref() },
      { description: "Dinner", amount: 10000, payers: [{ memberId: a, amount: 4000 }, { memberId: b, amount: 6000 }], date: "2024-05-16", split: { mode: "exact", shares: [{ memberId: b, amount: 1 }, { memberId: c, amount: 9999 }] }, clientRef: ref() },
      { description: "Visa", amount: 36286, fx: { currency: "USD", amount: 1001, rate: "36.25" }, paidBy: b, date: "2024-05-15", split: { mode: "equal", members: [a, b] }, clientRef: ref() },
      { kind: "payment", description: "Ben paid Ann", amount: 5000, paidBy: b, date: "2024-05-17", split: { mode: "equal", members: [a] }, clientRef: ref() },
    ];
    const r = await call(t.me, "POST", `${t.root}/import`, { bills });
    expect([r.status, r.json]).toEqual([201, { created: 4 }]);
    const page = (await call(t.me, "GET", `${t.root}/full`)).json;
    expect(page.bills.map((x: { description: string }) => x.description)).toEqual(["Ben paid Ann", "Dinner", "Hotel", "Visa"]);
    expect(page.bills[1]).toMatchObject({ amount: 10000, payers: bills[1].payers, shares: (bills[1].split as { shares: unknown }).shares, splitMode: "exact", createdBy: t.me });
    expect(page.bills[3]).toMatchObject({ fx: bills[2].fx, amount: 36286 });
    expect(page.bills[0].receivedAt).not.toBeNull(); // paid to me
    expect(page.bills[0].createdAt.slice(0, 10)).toBe("2024-05-17");
    expect(page.activity.map((x: { action: string }) => x.action)).toEqual(["bill.import", "group.create"]);
    expect(page.activity[0].detail).toEqual({ bills: 4 });
    expect(page.summary.balances.reduce((s: number, x: { net: number }) => s + x.net, 0)).toBe(0);
    expect(page.summary.total).toBe(30000 + 10000 + 36286);
    // They are ordinary bills from here on.
    const edit = await call(t.me, "PUT", `${t.root}/bills/${page.bills[2].id}`, { ...bills[0], amount: 60000, ifUpdatedAt: page.bills[2].updatedAt });
    expect([edit.status, edit.json.bill?.amount]).toEqual([200, 60000]);
  });

  it("the same pack again adds nothing; a half-known pack adds the rest; both at once never double", async () => {
    const t = await trip("again");
    const mk = () => ({ description: "X", amount: 100, paidBy: t.ids[0], date: "2024-01-01", split: { mode: "equal", members: t.ids }, clientRef: ref() });
    const one = Array.from({ length: 60 }, mk);
    expect((await call(t.me, "POST", `${t.root}/import`, { bills: one })).json).toEqual({ created: 60 });
    expect(await call(t.me, "POST", `${t.root}/import`, { bills: one })).toEqual({ status: 200, json: { created: 0 } });
    expect((await call(t.me, "POST", `${t.root}/import`, { bills: [...one.slice(0, 5), mk(), mk()] })).json).toEqual({ created: 2 });
    const two = Array.from({ length: 30 }, mk);
    const rs = await Promise.all([1, 2, 3].map(() => call(t.me, "POST", `${t.root}/import`, { bills: two })));
    for (const r of rs) expect([200, 201, 409]).toContain(r.status);
    expect((await call(t.me, "GET", t.root)).json.bills).toHaveLength(92);
  });

  it("one bad bill: nothing is added, and the answer says which", async () => {
    const t = await trip("bad");
    const other = await trip("bad2");
    const ok = () => ({ description: "X", amount: 100, paidBy: t.ids[0], date: "2024-01-01", split: { mode: "equal", members: t.ids }, clientRef: ref() });
    const same = ok();
    for (const [bills, msg] of [
      [[ok(), { ...ok(), amount: 0 }], /^bill 2: amount/],
      [[ok(), ok(), { ...ok(), paidBy: other.ids[0] }], /^bill 3: paidBy/],
      [[{ ...ok(), clientRef: undefined }], /^bill 1: clientRef/],
      [[same, same], /^bill 2: clientRef/],
      [[], /non-empty/],
      ["x", /non-empty/],
      [Array.from({ length: 101 }, () => 1), /at most 100/],
    ] as const) {
      const r = await call(t.me, "POST", `${t.root}/import`, { bills });
      expect(r.status).toBe(400);
      expect(r.json.error.message).toMatch(msg);
    }
    expect((await call(t.me, "GET", t.root)).json.bills).toHaveLength(0);
  });

  it("only for people in the trip, and not while it's archived", async () => {
    const t = await trip("who");
    const bills = [{ description: "X", amount: 100, paidBy: t.ids[0], date: "2024-01-01", split: { mode: "equal", members: t.ids }, clientRef: ref() }];
    expect((await call("stranger@x.io", "POST", `${t.root}/import`, { bills })).status).toBe(403);
    await call(t.me, "PATCH", t.root, { archived: true });
    expect((await call(t.me, "POST", `${t.root}/import`, { bills })).json.error.code).toBe("archived");
  });
});
