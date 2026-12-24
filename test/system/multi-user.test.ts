import { afterAll, describe, expect, it } from "vitest";
import { mergeDelta, sinceOf } from "../../src/lib/delta";
import { api, BASE_URL, cleanupGroups } from "../helpers/http";

// Many people in one trip, all busy in the same moment, each signed in as themselves. Local only: prod takes the
// identity from the Access sign-in, and tests have one token there.
// Bigger run by hand: MU_USERS=50 MU_BILLS=10 npm run test:system -- multi-user
const local = /^https?:\/\/(localhost|127\.0\.0\.1)(:|\/|$)/.test(BASE_URL);
const USERS = Number(process.env.MU_USERS ?? 12);
const BILLS = Number(process.env.MU_BILLS ?? 4);

type Json = any; // eslint-disable-line @typescript-eslint/no-explicit-any
const run = Math.random().toString(36).slice(2, 8);
const pick = (n: number) => Math.floor(Math.random() * n);
const times: Record<string, number[]> = {};

/** A request as `who`, timed under `label`. */
async function as(who: string, method: string, path: string, body?: unknown, label?: string) {
  const t0 = performance.now();
  const r = await api(method, path, body, { "Cf-Access-Authenticated-User-Email": who });
  if (label) (times[label] ??= []).push(performance.now() - t0);
  return r;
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
const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);

afterAll(async () => {
  // The trips belong to these people, not to the default test sign-in: to the bin as the first person.
  for (const t of made) await as(t.mail[0], "DELETE", t.root);
  await cleanupGroups();
});
const made: { mail: string[]; root: string }[] = [];
const newTrip = async (n: number, tag: string) => {
  const t = await trip(n, tag);
  made.push(t);
  return t;
};

describe.skipIf(!local)("many people in one trip", () => {
  it(`${USERS} people add ${BILLS} bills each while watching: nothing lost, doubled or miscounted`, async () => {
    const t = await newTrip(USERS, "load");
    const sent: { ref: string; amount: number; paidBy: string; desc: string }[] = [];
    const bad: string[] = [];
    let fullReloads = 0;

    const pages = await Promise.all(t.mail.map(async (who, u) => {
      let page: Json = (await as(who, "GET", `${t.root}/full`)).json;
      /** What the app does when the trip changed: only the changes, or all of it when they don't add up. */
      const refresh = async () => {
        const r = await as(who, "GET", `${t.root}/full?since=${encodeURIComponent(sinceOf(page.bills))}`, undefined, "refresh");
        if (r.status !== 200) return void bad.push(`refresh ${r.status} ${r.text}`);
        const merged = mergeDelta(r.json, page.bills);
        if (!merged) fullReloads++;
        page = merged ?? (await as(who, "GET", `${t.root}/full`)).json;
      };
      for (let k = 0; k < BILLS; k++) {
        const members = [...new Set([t.ids[u], ...Array.from({ length: 1 + pick(USERS) }, () => t.ids[pick(USERS)])])];
        const b = { ref: crypto.randomUUID(), amount: 100 + pick(1_000_000), paidBy: t.ids[pick(USERS)], desc: `u${u} b${k}` };
        sent.push(b);
        const r = await as(who, "POST", `${t.root}/bills`, bill(b.paidBy, members, b.amount, b.desc, { clientRef: b.ref }), "add bill");
        if (r.status !== 201) bad.push(`add ${r.status} ${r.text}`);
        const v = await as(who, "GET", `${t.root}/version`, undefined, "version");
        if (v.json?.v !== page.version) await refresh();
        // Own bill shows at once, whatever the others do.
        if (!page.bills.some((x: Json) => x.description === b.desc)) bad.push(`${b.desc}: own bill missing after refresh`);
      }
      await new Promise((r) => setTimeout(r, 200));
      return { refresh, get: () => page };
    }));
    expect(bad).toEqual([]);

    const end = (await as(t.mail[0], "GET", `${t.root}/full`)).json;
    expect(end.bills.map((b: Json) => [b.description, b.amount]).sort()).toEqual(sent.map((b) => [b.desc, b.amount]).sort());
    for (const b of end.bills) expect([sum(b.shares.map((s: Json) => s.amount)), sum(b.payers.map((s: Json) => s.amount))]).toEqual([b.amount, b.amount]);

    // Balances, counted here from what was sent and what each bill says people owe.
    const net = new Map(t.ids.map((id) => [id, 0]));
    for (const b of sent) net.set(b.paidBy, net.get(b.paidBy)! + b.amount);
    for (const b of end.bills) for (const s of b.shares) net.set(s.memberId, net.get(s.memberId)! - s.amount);
    expect(sum([...net.values()])).toBe(0);
    const text = JSON.stringify(end.summary);
    expect(Object.fromEntries(end.summary.balances.map((b: Json) => [b.memberId, b.net])), text.slice(0, 300)).toEqual(Object.fromEntries(net));

    // After one more look, every person's screen shows the same trip.
    await Promise.all(pages.map((p) => p.refresh()));
    for (const p of pages) {
      expect(p.get().bills).toEqual(end.bills);
      expect(p.get().summary).toEqual(end.summary);
    }

    const row = ([k, xs]: [string, number[]]) => {
      const s = [...xs].sort((a, b) => a - b);
      const q = (f: number) => Math.round(s[Math.min(s.length - 1, Math.floor(s.length * f))]);
      return `${k}: ${s.length} requests, median ${q(0.5)} ms, p95 ${q(0.95)} ms, slowest ${q(1)} ms`;
    };
    console.log([`${USERS} people, ${sent.length} bills, ${fullReloads} full reloads`, ...Object.entries(times).map(row)].join("\n"));
  }, 300_000);
});
