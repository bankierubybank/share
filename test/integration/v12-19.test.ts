import { exports } from "cloudflare:workers";
import { afterAll, describe, expect, it } from "vitest";
import { message, pushDeps } from "../../src/routes-v11";

// v0.12.19: the person who was paid confirms that a payment arrived.

async function call(who: string, method: string, path: string, body?: unknown) {
  const headers: Record<string, string> = { "Cf-Access-Authenticated-User-Email": who };
  if (body !== undefined) headers["Content-Type"] = "application/json";
  const res = await exports.default.fetch(new Request(`http://example.com${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) }));
  const text = await res.text();
  return { status: res.status, json: text ? JSON.parse(text) : undefined };
}

/** Ann, Ben and Cat, all linked; Ann paid 900 for everyone. */
async function trip(tag: string) {
  const mail = ["ann", "ben", "cat"].map((n) => `${n}-${tag}@x.io`);
  const r = await call(mail[0], "POST", "/api/groups", { name: "Recv", currency: "THB", members: ["Ann", "Ben", "Cat"] });
  const root = `/api/groups/${r.json.group.id}`;
  const ids = (r.json.members as { id: string }[]).map((m) => m.id);
  for (const i of [1, 2]) await call(mail[0], "PATCH", `${root}/members/${ids[i]}`, { email: mail[i] });
  await call(mail[0], "POST", `${root}/bills`, { description: "Hotel", amount: 90000, paidBy: ids[0], date: "2026-12-20", split: { mode: "equal", members: ids } });
  const pay = (from: number, to: number, extra = {}) => ({ kind: "payment", description: "Payment", amount: 30000, paidBy: ids[from], date: "2026-12-21", split: { mode: "equal", members: [ids[to]] }, ...extra });
  return { mail, root, ids, pay, gid: r.json.group.id as string };
}

describe("received", () => {
  it("only the receiver confirms and takes back; balances stay; logged; the page's delta and version see it", async () => {
    const t = await trip("r1");
    const [ann, ben, cat] = t.mail;
    const b = (await call(ben, "POST", `${t.root}/bills`, t.pay(1, 0))).json.bill;
    expect(b.receivedAt).toBeNull();
    const url = `${t.root}/bills/${b.id}/received`;
    for (const who of [ben, cat]) {
      const r = await call(who, "POST", url, {});
      expect([r.status, r.json.error.code]).toEqual([403, "not_receiver"]);
    }
    const before = (await call(ann, "GET", `${t.root}/full`)).json;
    await new Promise((r) => setTimeout(r, 5));
    const ok = await call(ann, "POST", url, {});
    expect(ok.status).toBe(200);
    expect(ok.json.bill.receivedAt).toMatch(/^\d{4}-/);
    const after = (await call(ben, "GET", `${t.root}/full`)).json;
    expect(after.summary).toEqual(before.summary);
    expect(after.version).not.toBe(before.version);
    expect(after.activity[0]).toMatchObject({ action: "payment.received", detail: { amount: 30000 } });
    const delta = (await call(ben, "GET", `${t.root}/full?since=${b.updatedAt}`)).json;
    expect(delta.bills.map((x: { id: string; receivedAt: string }) => [x.id, x.receivedAt])).toEqual([[b.id, ok.json.bill.receivedAt]]);

    // Again: same answer, nothing new logged.
    expect((await call(ann, "POST", url, {})).json.bill.receivedAt).toBe(ok.json.bill.receivedAt);
    expect((await call(ann, "GET", `${t.root}/activity`)).json.activity.filter((a: { action: string }) => a.action === "payment.received")).toHaveLength(1);
    expect((await call(ben, "DELETE", url)).status).toBe(403);
    expect((await call(ann, "DELETE", url)).json.bill.receivedAt).toBeNull();
    expect((await call(ann, "GET", `${t.root}/activity`)).json.activity[0].action).toBe("payment.unreceived");
  });

  it("recorded by the receiver = confirmed; an edit keeps it only while amount, payer and receiver stay", async () => {
    const t = await trip("r2");
    const [ann, ben] = t.mail;
    const mine = (await call(ann, "POST", `${t.root}/bills`, t.pay(1, 0))).json.bill;
    expect(mine.receivedAt).not.toBeNull();
    const put = async (who: string, body: unknown) => (await call(who, "PUT", `${t.root}/bills/${mine.id}`, body)).json.bill.receivedAt;
    expect(await put(ben, t.pay(1, 0, { description: "By bank", date: "2026-12-22" }))).toBe(mine.receivedAt);
    expect(await put(ben, t.pay(1, 0, { amount: 50000 }))).toBeNull();
    expect(await put(ann, t.pay(1, 0, { amount: 50000, description: "Note" }))).toBeNull(); // only a note: says nothing about the money
    expect(await put(ann, t.pay(1, 0, { amount: 40000 }))).not.toBeNull();
    expect(await put(ben, t.pay(1, 2, { amount: 40000 }))).toBeNull(); // now paid to Cat
    await call(t.mail[2], "POST", `${t.root}/bills/${mine.id}/received`, {});
    expect(await put(ben, { description: "Lunch", amount: 40000, paidBy: t.ids[1], date: "2026-12-22", split: { mode: "equal", members: [t.ids[2]] } })).toBeNull(); // an expense now
  });

  it("not for expenses, deleted bills, other trips or archived trips", async () => {
    const t = await trip("r3");
    const other = await trip("r3b");
    const [ann, ben] = t.mail;
    const hotel = (await call(ann, "GET", t.root)).json.bills[0].id;
    expect((await call(ann, "POST", `${t.root}/bills/${hotel}/received`, {})).status).toBe(409);
    const b = (await call(ben, "POST", `${t.root}/bills`, t.pay(1, 0))).json.bill.id;
    expect((await call(other.mail[0], "POST", `${other.root}/bills/${b}/received`, {})).status).toBe(404);
    expect((await call(other.mail[0], "POST", `${t.root}/bills/${b}/received`, {})).status).toBe(403);
    expect((await call(ann, "POST", `${t.root}/bills/nope/received`, {})).status).toBe(404);
    await call(ann, "PATCH", t.root, { archived: true });
    expect((await call(ann, "POST", `${t.root}/bills/${b}/received`, {})).status).toBe(409);
    await call(ann, "PATCH", t.root, { archived: false });
    await call(ann, "DELETE", `${t.root}/bills/${b}`);
    expect((await call(ann, "POST", `${t.root}/bills/${b}/received`, {})).status).toBe(404);
  });
});

describe("received: the payer hears about it", () => {
  const sent: string[] = [];
  const realFetch = pushDeps.fetch;
  afterAll(() => {
    pushDeps.fetch = realFetch;
  });

  it("only the payer, once", async () => {
    pushDeps.fetch = async (url) => {
      sent.push(url);
      return new Response(null, { status: 201 });
    };
    const t = await trip("r4");
    const b64u = (b: Uint8Array) => btoa(String.fromCharCode(...b)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
    for (const who of t.mail) {
      const pair = (await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"])) as CryptoKeyPair;
      const keys = { p256dh: b64u(new Uint8Array((await crypto.subtle.exportKey("raw", pair.publicKey)) as ArrayBuffer)), auth: b64u(crypto.getRandomValues(new Uint8Array(16))) };
      expect((await call(who, "POST", "/api/me/push", { endpoint: `https://fcm.googleapis.com/fcm/send/${who.split("@")[0]}`, keys })).status).toBe(201);
    }
    const quiet = async () => {
      for (let i = 0; i < 50 && !sent.length; i++) await new Promise((r) => setTimeout(r, 20));
      await new Promise((r) => setTimeout(r, 60));
      return sent.splice(0).map((u) => u.split("/").pop()).sort();
    };
    const b = (await call(t.mail[1], "POST", `${t.root}/bills`, t.pay(1, 0))).json.bill.id;
    expect(await quiet()).toEqual(["ann-r4", "cat-r4"]);
    await call(t.mail[0], "POST", `${t.root}/bills/${b}/received`, {});
    expect(await quiet()).toEqual(["ben-r4"]);
    await call(t.mail[0], "POST", `${t.root}/bills/${b}/received`, {});
    expect(await quiet()).toEqual([]);
  });

  it("wording", () => {
    const e = { kind: "received" as const, who: "Ann", amount: 30000, currency: "THB" };
    expect(message("en", "Trip", e)).toEqual({ title: "Trip", body: "Ann received your ฿300.00" });
    expect(message("th", "Trip", e).body).toBe("Ann ได้รับเงิน ฿300.00 จากคุณแล้ว");
  });
});
