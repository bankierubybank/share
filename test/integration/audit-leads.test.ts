import { exports } from "cloudflare:workers";
import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { pushDeps } from "../../src/routes-v11";

// Security audit run-1 (0.12.2): leads 1–4 were confirmed locally, then fixed; these keep them fixed.
// Lead 5 (two unlinks at once leave a trip claimable) never reproduced on local D1; kept as a probe.

const A = "audA@x.io";
const B = "audB@x.io";

async function call(who: string, method: string, path: string, body?: unknown) {
  const headers: Record<string, string> = { "Cf-Access-Authenticated-User-Email": who };
  if (body !== undefined) headers["Content-Type"] = "application/json";
  const res = await exports.default.fetch(new Request(`http://example.com${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) }));
  const text = await res.text();
  return { status: res.status, json: text ? JSON.parse(text) : undefined };
}

/** Ann's shared trip; Ben linked and has opened it (email locked). */
async function shared(name = "Shared") {
  const r = await call(A, "POST", "/api/groups", { name, currency: "THB", members: ["Ann", "Ben"] });
  expect(r.status).toBe(201);
  const [ann, ben] = (r.json.members as { id: string }[]).map((m) => m.id);
  const gid = r.json.group.id as string;
  expect((await call(A, "PATCH", `/api/groups/${gid}/members/${ben}`, { email: B })).status).toBe(200);
  expect((await call(B, "GET", `/api/groups/${gid}`)).status).toBe(200);
  return { gid, ann, ben };
}

const bill = (paidBy: string, ids: string[]) => ({ description: "Taxi", amount: 1000, paidBy, date: "2026-10-01", category: "transport", split: { mode: "equal", members: ids } });

async function withReceipt(gid: string, bid: string) {
  const key = `${gid}/${bid}/receipt`;
  await env.RECEIPTS.put(key, "img");
  await env.DB.prepare("UPDATE bills SET receipt_key = ? WHERE id = ?").bind(key, bid).run();
  return key;
}

const billRows = async (bid: string) => (await env.DB.prepare("SELECT COUNT(*) n FROM bills WHERE id = ?").bind(bid).first<{ n: number }>())!.n;

describe("lead 1: merge / move can't take a shared trip's bills away from its people", () => {
  it("merge into a trip the others aren't in → 409 others_linked, nothing moves", async () => {
    const s = await shared("S merge");
    const b = (await call(A, "POST", `/api/groups/${s.gid}/bills`, bill(s.ben, [s.ann, s.ben]))).json.bill;
    const t = (await call(A, "POST", "/api/groups", { name: "T", currency: "THB", members: ["Ann"] })).json.group.id as string;
    const m = await call(A, "POST", `/api/groups/${t}/merge`, { sourceGroupId: s.gid, addMissingMembers: true });
    expect(m.status).toBe(409);
    expect(m.json.error.code).toBe("others_linked");
    expect((await call(B, "GET", `/api/groups/${s.gid}`)).json.bills.map((x: { id: string }) => x.id)).toEqual([b.id]);
    expect((await call(A, "GET", `/api/groups/${t}`)).json.members.map((x: { name: string }) => x.name)).toEqual(["Ann"]); // nobody added
  });

  it("move a bill into a trip the others aren't in → 409; fine once they're linked there too", async () => {
    const s = await shared("S move");
    const b = (await call(A, "POST", `/api/groups/${s.gid}/bills`, bill(s.ben, [s.ann, s.ben]))).json.bill;
    const r = await call(A, "POST", "/api/groups", { name: "T2", currency: "THB", members: ["Ann", "Ben"] });
    const t = r.json.group.id as string;
    const mv = await call(A, "POST", `/api/groups/${s.gid}/bills/${b.id}/move`, { targetGroupId: t, addMissingMembers: true });
    expect(mv.status).toBe(409);
    expect(mv.json.error.code).toBe("others_linked");
    expect(await billRows(b.id)).toBe(1);
    await call(A, "PATCH", `/api/groups/${t}/members/${r.json.members[1].id}`, { email: B });
    expect((await call(A, "POST", `/api/groups/${s.gid}/bills/${b.id}/move`, { targetGroupId: t, addMissingMembers: true })).status).toBe(200);
  });
});

describe("lead 2: binning someone's bills doesn't let you remove them and wipe the trip", () => {
  it("a person who has opened the trip can't be removed by others → 403 member_locked; bills stay restorable", async () => {
    const s = await shared("Lead2");
    const b1 = (await call(A, "POST", `/api/groups/${s.gid}/bills`, bill(s.ben, [s.ann, s.ben]))).json.bill;
    const key = await withReceipt(s.gid, b1.id);
    expect((await call(A, "DELETE", `/api/groups/${s.gid}/bills/${b1.id}`)).status).toBe(204);
    const r = await call(A, "DELETE", `/api/groups/${s.gid}/members/${s.ben}`);
    expect(r.status).toBe(403);
    expect(r.json.error.code).toBe("member_locked");
    expect(await env.RECEIPTS.get(key)).not.toBeNull();
    expect((await call(A, "POST", `/api/groups/${s.gid}/bills/${b1.id}/restore`, {})).status).toBe(200);
    expect((await call(A, "DELETE", `/api/groups/${s.gid}?forever=1`)).status).toBe(409);
  });

  it("I can still remove my own person, and others can remove someone who never opened the trip", async () => {
    const r = await call(A, "POST", "/api/groups", { name: "Lead2c", currency: "THB", members: ["Ann", "Dan"] });
    const gid = r.json.group.id as string;
    const dan = r.json.members[1].id as string;
    await call(A, "PATCH", `/api/groups/${gid}/members/${dan}`, { email: "audDan@x.io" }); // linked, never opened
    expect((await call(A, "DELETE", `/api/groups/${gid}/members/${dan}`)).status).toBe(204);
    const s = await shared("Lead2d");
    expect((await call(B, "DELETE", `/api/groups/${s.gid}/members/${s.ben}`)).status).toBe(204);
  });
});

describe("lead 3: someone else's PromptPay is theirs once they've joined", () => {
  it("Ann can't re-point Ben's PromptPay (403 promptpay_locked); same value or Ben himself is fine", async () => {
    const s = await shared("Lead3");
    expect((await call(B, "PATCH", `/api/groups/${s.gid}/members/${s.ben}`, { promptpay: "0899999999" })).status).toBe(200);
    const r = await call(A, "PATCH", `/api/groups/${s.gid}/members/${s.ben}`, { promptpay: "0812345678" });
    expect(r.status).toBe(403);
    expect(r.json.error.code).toBe("promptpay_locked");
    expect((await call(A, "PATCH", `/api/groups/${s.gid}/members/${s.ben}`, { promptpay: null })).status).toBe(403);
    // The edit dialog always sends promptpay: renaming Ben with it unchanged still works.
    expect((await call(A, "PATCH", `/api/groups/${s.gid}/members/${s.ben}`, { name: "Benny", promptpay: "0899999999" })).status).toBe(200);
    const ben = (await call(B, "GET", `/api/groups/${s.gid}`)).json.members.find((m: { id: string }) => m.id === s.ben);
    expect(ben.promptpay).toBe("0899999999");
    expect((await call(B, "PATCH", `/api/groups/${s.gid}/members/${s.ben}`, { promptpay: "0811111111" })).status).toBe(200);
    // Not joined yet → anyone may still fill it in (the usual "add a friend with their PromptPay").
    const r2 = await call(A, "POST", "/api/groups", { name: "Lead3b", currency: "THB", members: ["Ann", "Eve"] });
    expect((await call(A, "PATCH", `/api/groups/${r2.json.group.id}/members/${r2.json.members[1].id}`, { promptpay: "0812345678" })).status).toBe(200);
  });
});

describe("lead 4: one 'added you' push per trip and person", () => {
  it("toggling the email sends nothing more", async () => {
    const sent: string[] = [];
    const realFetch = pushDeps.fetch;
    pushDeps.fetch = async (url) => {
      sent.push(url);
      return new Response(null, { status: 201 });
    };
    try {
      const pair = (await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"])) as CryptoKeyPair;
      const raw = new Uint8Array((await crypto.subtle.exportKey("raw", pair.publicKey)) as ArrayBuffer);
      const b64u = (b: Uint8Array) => btoa(String.fromCharCode(...b)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
      const victim = "audVictim@x.io";
      const endpoint = "https://fcm.googleapis.com/fcm/send/aud-victim";
      expect((await call(victim, "POST", "/api/me/push", { endpoint, keys: { p256dh: b64u(raw), auth: b64u(crypto.getRandomValues(new Uint8Array(16))) } })).status).toBe(201);
      const settle = async (n: number) => {
        for (let i = 0; i < 50 && sent.length < n; i++) await new Promise((r) => setTimeout(r, 20));
        await new Promise((r) => setTimeout(r, 50));
      };

      const r = await call(A, "POST", "/api/groups", { name: "Pay now", currency: "THB", members: ["Ann"] });
      const gid = r.json.group.id as string;
      const mid = (await call(A, "POST", `/api/groups/${gid}/members`, { name: "Victim", email: victim })).json.member.id as string;
      await settle(1);
      expect(sent).toEqual([endpoint]); // the first one still goes
      for (let i = 0; i < 3; i++) {
        await call(A, "PATCH", `/api/groups/${gid}/members/${mid}`, { email: null });
        await call(A, "PATCH", `/api/groups/${gid}/members/${mid}`, { email: victim });
      }
      // Remove + re-add while not yet joined: still nothing more.
      await call(A, "PATCH", `/api/groups/${gid}/members/${mid}`, { email: null });
      expect((await call(A, "DELETE", `/api/groups/${gid}/members/${mid}`)).status).toBe(204);
      expect((await call(A, "POST", `/api/groups/${gid}/members`, { name: "Victim", email: victim })).status).toBe(201);
      await settle(2);
      expect(sent).toEqual([endpoint]);
      // A different trip is a different notice.
      const r2 = await call(A, "POST", "/api/groups", { name: "Other", currency: "THB", members: ["Ann"] });
      await call(A, "POST", `/api/groups/${r2.json.group.id}/members`, { name: "Victim", email: victim });
      await settle(2);
      expect(sent.length).toBe(2);
    } finally {
      pushDeps.fetch = realFetch;
    }
  });
});

describe("lead 5: zero-link race makes a used trip claimable", () => {
  const linked = async (gid: string) => (await env.DB.prepare("SELECT COUNT(*) n FROM members WHERE group_id = ? AND email IS NOT NULL").bind(gid).first<{ n: number }>())!.n;

  it("both last members leave at once", async () => {
    let zero = 0;
    for (let i = 0; i < 10; i++) {
      const s = await shared(`Race ${i}`);
      const [ra, rb] = await Promise.all([call(A, "POST", `/api/groups/${s.gid}/leave`, {}), call(B, "POST", `/api/groups/${s.gid}/leave`, {})]);
      if ((await linked(s.gid)) === 0) {
        zero++;
        expect([ra.status, rb.status]).toEqual([204, 204]);
        const probe = await call("audStranger@x.io", "GET", `/api/groups/${s.gid}`);
        expect(probe.json.error.code).toBe("claim_required");
        expect((await call("audStranger@x.io", "POST", `/api/groups/${s.gid}/me`, { memberId: s.ann })).status).toBe(200);
      }
    }
    console.log(`lead 5 (leave + leave): ${zero}/10 trips reached zero links`);
  });

  it("Ann removes Ben while leaving herself", async () => {
    let zero = 0;
    for (let i = 0; i < 10; i++) {
      const s = await shared(`Race2 ${i}`);
      await Promise.all([call(A, "DELETE", `/api/groups/${s.gid}/members/${s.ben}`), call(A, "POST", `/api/groups/${s.gid}/leave`, {})]);
      if ((await linked(s.gid)) === 0) zero++;
    }
    console.log(`lead 5 (delete + leave): ${zero}/10 trips reached zero links`);
  });
});
