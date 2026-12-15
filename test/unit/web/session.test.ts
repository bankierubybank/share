import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { IDENTITY_CHANGED, noteWho, unsentCount, wipeLocalData, WHO_KEY } from "../../../web/src/session";

// 0.12.11 (ISSUES #52): per-person local data goes on sign-out or when another person signs in on this browser.

function storage() {
  const m = new Map<string, string>();
  return {
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => void m.set(k, String(v)),
    removeItem: (k: string) => void m.delete(k),
    clear: () => m.clear(),
    key: (i: number) => [...m.keys()][i] ?? null,
    get length() { return m.size; },
    dump: () => Object.fromEntries(m),
  };
}

let local: ReturnType<typeof storage>;
let session: ReturnType<typeof storage>;
let events: string[];

beforeEach(() => {
  local = storage();
  session = storage();
  events = [];
  vi.stubGlobal("localStorage", local);
  vi.stubGlobal("sessionStorage", session);
  vi.stubGlobal("window", { dispatchEvent: (e: Event) => void events.push(e.type) });
  const outbox = [{ ref: "r1" }, { ref: "r2" }];
  for (const [k, v] of Object.entries({
    "share.recentGroups": "[{\"id\":\"secret-trip-id\"}]", "share.page:abc": "{}", "share.outbox:abc": JSON.stringify(outbox),
    "share.outbox:def": JSON.stringify([{ ref: "r3" }]), "share.pins": "[\"abc\"]", "share.lastPayer:abc": "m1",
    "share.theme": "dark", "share.lang": "th", "share.lastCurrency": "JPY", "share.tripSort": "name",
    "share.tipsDismissed": "1", "share.pollMs": "5000", "other.app": "x",
  })) local.setItem(k, v);
  session.setItem("share.viewAs:abc", "m2");
});
afterEach(() => vi.unstubAllGlobals());

const prefs = { "share.theme": "dark", "share.lang": "th", "share.lastCurrency": "JPY", "share.tripSort": "name", "share.tipsDismissed": "1", "share.pollMs": "5000", "other.app": "x" };

describe("wipeLocalData", () => {
  it("removes trips, offline copies, unsent bills, pins, last payer, view-as; keeps browser preferences and other apps' keys", () => {
    wipeLocalData();
    expect(local.dump()).toEqual(prefs);
    expect(session.dump()).toEqual({});
  });
});

describe("unsentCount", () => {
  it("counts queued changes across trips", () => expect(unsentCount()).toBe(3));
});

describe("noteWho", () => {
  it("first tag: adopted, nothing wiped (data from before 0.12.11 stays)", () => {
    noteWho("aaaa");
    expect(local.getItem(WHO_KEY)).toBe("aaaa");
    expect(local.getItem("share.recentGroups")).not.toBeNull();
    expect(events).toEqual([]);
  });

  it("same person again: nothing happens", () => {
    local.setItem(WHO_KEY, "aaaa");
    noteWho("aaaa");
    expect(local.getItem("share.page:abc")).toBe("{}");
    expect(events).toEqual([]);
  });

  it("someone else: the last person's data is wiped, the new tag stored, the page told to redraw", () => {
    local.setItem(WHO_KEY, "aaaa");
    noteWho("bbbb");
    expect(local.dump()).toEqual({ ...prefs, [WHO_KEY]: "bbbb" });
    expect(session.dump()).toEqual({});
    expect(events).toEqual([IDENTITY_CHANGED]);
  });
});
