import { describe, expect, it } from "vitest";
import type { Bill, Group, Member } from "../../../web/src/api";
import { billsToCsv } from "../../../web/src/export";
import {
  checkTotals, columnsOf, decodeFile, detect, netOf, packs, parseCsv, readAmount, readBills, readDate, toBillInput, type Imported,
} from "../../../web/src/import-csv";
import { summarize } from "../../../src/lib/summary";

// Layout as described for real Splitwise exports (header, blank line, rows, blank line, "Total balance" without a cost).
const SPLITWISE = `Date,Description,Category,Cost,Currency,Ann,Ben,Cat

2026-05-16,"Hotel, 2 nights",Hotel,300.00,THB,200.00,-100.00,-100.00
2026-05-17,Dinner,Dining out,100.00,THB,-33.33,66.67,-33.34
2026-05-17,Ben paid Ann,Payment,50.00,THB,-50.00,50.00,0.00
2026-05-18,Two paid,General,90.00,THB,20.00,10.00,-30.00
2026-05-18,Own coffee,General,40.00,THB,0.00,0.00,0.00

2026-05-19,Total balance, , ,THB,136.67,26.67,-163.34
`;
const read = (text: string, cur = "THB", map?: Parameters<typeof readBills>[2]) => readBills(parseCsv(text), cur, map);
const sums = (im: Imported) => im.bills.every((b) => b.paid.reduce((a, x) => a + x, 0) === b.amount && b.owed.reduce((a, x) => a + x, 0) === b.amount);

describe("Splitwise", () => {
  const im = read(SPLITWISE);

  it("reads people, bills, categories and payments", () => {
    expect(im.format).toBe("splitwise");
    expect(im.people).toEqual(["Ann", "Ben", "Cat"]);
    expect(im.bills.map((b) => [b.line, b.kind, b.date, b.description, b.category, b.amount])).toEqual([
      [3, "expense", "2026-05-16", "Hotel, 2 nights", "lodging", 30000],
      [4, "expense", "2026-05-17", "Dinner", "food", 10000],
      [5, "payment", "2026-05-17", "Ben paid Ann", "other", 5000],
      [6, "expense", "2026-05-18", "Two paid", "other", 9000],
    ]);
    expect(im.bills[0]).toMatchObject({ paid: [30000, 0, 0], owed: [10000, 10000, 10000] });
    expect(im.bills[1]).toMatchObject({ paid: [0, 10000, 0], owed: [3333, 3333, 3334] });
    expect(sums(im)).toBe(true);
  });

  it("works out several payers without changing anyone's balance, and says so", () => {
    expect(im.guessedPayers).toBe(1);
    expect(im.bills[3].paid.map((p, k) => p - im.bills[3].owed[k])).toEqual([2000, 1000, -3000]);
  });

  it("leaves out what moves no money, and still comes to the file's own balances", () => {
    expect(im.skipped).toEqual([{ line: 7, text: "Own coffee", reason: "alone" }]);
    expect(netOf(im, "THB")).toEqual([13667, 2667, -16334]);
    expect(checkTotals(im)).toEqual([]);
  });

  it("names whoever's balance differs from the file", () => {
    const bad = read(SPLITWISE.replace("THB,136.67", "THB,140.00"));
    expect(checkTotals(bad)).toEqual([{ name: "Ann", currency: "THB", file: 14000, ours: 13667 }]);
  });

  it("is recognised in other languages, with ; and decimal commas", () => {
    const de = read("Datum;Beschreibung;Kategorie;Kosten;Währung;Ann;Ben\n\n2026-05-16;Miete;Miete;1.200,50;EUR;600,25;-600,25\n2026-05-17;Ben;Zahlung;600,25;EUR;-600,25;600,25\n\n2026-05-18;Gesamtsaldo;;;EUR;0,00;0,00\n", "EUR");
    expect(de.format).toBe("splitwise");
    expect(de.bills.map((b) => [b.kind, b.amount])).toEqual([["expense", 120050], ["payment", 60025]]);
    expect(checkTotals(de)).toEqual([]);
  });

  it("evens out rows that are a cent off, and refuses rows that are far off", () => {
    const r = read("Date,Description,Category,Cost,Currency,Ann,Ben,Cat\n2026-01-01,A,General,10.00,USD,6.67,-3.33,-3.33\n2026-01-01,B,General,10.00,USD,9.00,-3.33,-3.33\n2026-01-02,Total balance,,,USD,6.67,-3.33,-3.33");
    expect(sums(r)).toBe(true);
    expect(r.bills).toHaveLength(1);
    expect(r.skipped).toEqual([{ line: 3, text: "B", reason: "sum" }]);
    expect(checkTotals(r)).toEqual([]);
  });

  it("keeps currencies apart and converts with the given rate", () => {
    const r = read("Date,Description,Category,Cost,Currency,Ann,Ben\n2026-01-01,Taxi,Taxi,300.00,THB,150.00,-150.00\n2026-01-01,Visa,General,10.01,USD,5.01,-5.01\n");
    const usd = toBillInput(r.bills[1], ["a", "b"], "THB", "36.25");
    expect(usd).toMatchObject({ amount: 36286, fx: { currency: "USD", amount: 1001, rate: "36.25" }, paidBy: "a" });
    expect(() => toBillInput(r.bills[1], ["a", "b"], "THB")).toThrow();
  });

  it("two people with the same name stay two people", () => {
    expect(read("Date,Description,Category,Cost,Currency,Alex,alex\n2026-01-01,A,General,2.00,USD,1.00,-1.00").people).toEqual(["Alex", "alex 2"]);
  });
});

describe("random Splitwise files", () => {
  it("every balance is kept to the cent", () => {
    let seed = 7;
    const rnd = (n: number) => ((seed = (seed * 1103515245 + 12345) % 2147483648) % n);
    for (let round = 0; round < 60; round++) {
      const n = 2 + rnd(6);
      const total = Array(n).fill(0);
      const lines = Array.from({ length: 20 }, () => {
        const cost = 1 + rnd(500000);
        const weigh = () => { const w = Array.from({ length: n }, () => rnd(4)); if (!w.some(Boolean)) w[0] = 1; const s = w.reduce((a, b) => a + b); const p = w.map((x) => Math.floor((cost * x) / s)); p[w.findIndex(Boolean)] += cost - p.reduce((a, b) => a + b); return p; };
        const paid = weigh(), owed = weigh();
        const net = paid.map((p, k) => p - owed[k]);
        net.forEach((x, k) => (total[k] += x));
        return `2026-02-03,x,General,${(cost / 100).toFixed(2)},USD,${net.map((x) => (x / 100).toFixed(2)).join(",")}`;
      });
      const im = read(["Date,Description,Category,Cost,Currency," + total.map((_, k) => `P${k}`).join(","), ...lines].join("\n"), "USD");
      expect(sums(im)).toBe(true);
      expect(im.skipped.every((s) => s.reason === "alone")).toBe(true);
      const ids = im.people.map((_, k) => `m${k}`);
      const bills = im.bills.map((b) => toBillInput(b, ids, "USD"));
      const res = summarize(ids, bills.map((b) => ({
        kind: b.kind, amount: b.amount!, category: "other", payers: b.payers ?? [{ memberId: b.paidBy!, amount: b.amount! }],
        shares: b.split.mode === "exact" ? b.split.shares : equal(b.amount!, (b.split as { members: string[] }).members),
      })) as never);
      expect(ids.map((id) => res.balances.find((x) => x.memberId === id)!.net)).toEqual(total);
    }
  });
});
const equal = (amount: number, ids: string[]) => ids.map((memberId, i) => ({ memberId, amount: Math.floor(amount / ids.length) + (i < amount % ids.length ? 1 : 0) }));

describe("Share's own export", () => {
  it("comes back as it was", () => {
    const group = { id: "g", name: "Trip", currency: "THB" } as Group;
    const members = [{ id: "a", name: "=Ann" }, { id: "b", name: "Ben" }] as Member[];
    const b = (over: object) => ({ kind: "expense", date: "2026-01-02", category: "food", description: "Dinner, late", amount: 15000, paidBy: "a", payers: [{ memberId: "a", amount: 15000 }], shares: [{ memberId: "a", amount: 7500 }, { memberId: "b", amount: 7500 }], ...over }) as Bill;
    const bills = [b({}), b({ kind: "payment", description: "-", paidBy: "b", payers: [{ memberId: "b", amount: 15000 }], shares: [{ memberId: "a", amount: 15000 }] }),
      b({ payers: [{ memberId: "a", amount: 5000 }, { memberId: "b", amount: 10000 }] })];
    const summary = summarize(["a", "b"], bills as never) as never;
    const im = read(billsToCsv({ group, members, bills, summary }), "USD");
    expect(im.format).toBe("share");
    expect(im.people).toEqual(["=Ann", "Ben"]);
    expect(im.bills.map((x) => [x.kind, x.currency, x.category, x.description, x.paid, x.owed])).toEqual([
      ["expense", "THB", "food", "Dinner, late", [15000, 0], [7500, 7500]],
      ["payment", "THB", "other", "-", [0, 15000], [15000, 0]],
      ["expense", "THB", "food", "Dinner, late", [5000, 10000], [7500, 7500]],
    ]);
    expect(checkTotals(im)).toEqual([]);
  });
});

describe("any other file", () => {
  it("guesses the columns, takes everyone or the named people, and lists what it can't use", () => {
    const text = "My kitty\n\nWho paid,What,How much,Amount,When,Shared by\nAnn,Taxi,x,\"1,200\",13/05/2569,\nBen,Food,x,99.50,14/5/2569,\"Ann, Cat\"\nTotal,,,1299.50,,\n,Lost,x,5,14/5/2569,\n";
    const rows = parseCsv(text);
    expect(detect(rows)).toBe("other");
    const { guess, header } = columnsOf(rows);
    expect([header, guess]).toEqual([2, { date: 4, paidBy: 0, sharedBy: 5, amount: 3, description: 1 }]);
    const im = readBills(rows, "THB", guess);
    expect(im.bills.map((b) => [b.date, b.description, b.amount])).toEqual([["2026-05-13", "Taxi", 120000], ["2026-05-14", "Food", 9950]]);
    expect(im.people.slice(0, 2)).toEqual(["Ann", "Ben"]);
    expect(im.skipped.map((s) => s.reason)).toEqual(["date", "person"]);
    expect(im.people).not.toContain("Total");
  });

  it("reads one column of shares per person", () => {
    const im = readBills(parseCsv("Date,Title,Amount,Paid by,Ann,Ben,Cat\n2026-01-01,A,30,Ann,10,20,\n2026-01-01,B,30,Ben,10,10,5"), "USD", { date: 0, description: 1, amount: 2, paidBy: 3 });
    expect(im.people).toEqual(["Ann", "Ben", "Cat"]);
    expect(im.bills[0].owed).toEqual([1000, 2000, 0]);
    expect(im.skipped).toEqual([{ line: 3, text: "B", reason: "sum" }]);
  });
});

describe("pieces", () => {
  it("cells: quotes, breaks inside quotes, tabs, BOM", () => {
    expect(parseCsv('\uFEFFa,"b ""x"", c"\r\n"l1\nl2",d')).toEqual([["a", 'b "x", c'], ["l1\nl2", "d"]]);
    expect(parseCsv("a\tb\n1,5\t2")).toEqual([["a", "b"], ["1,5", "2"]]);
  });
  it.each([["1,234.50", 123450], ["1.234,50", 123450], ["1,234", 123400], ["12,5", 1250], ["-50", -5000], ["(3.10)", -310], ["฿20", 2000], ["USD 7", 700], ["0.00", 0], ["1.2345", null], ["", null], ["12 people", null], ["1.2.3,4,5", null]])("amount %s", (s, n) => {
    expect(readAmount(s, "THB")).toBe(n);
  });
  it("amounts in a currency without cents", () => {
    expect([readAmount("1,000", "JPY"), readAmount("1000.00", "JPY"), readAmount("10.5", "JPY")]).toEqual([1000, 1000, null]);
  });
  it("dates", () => {
    expect([readDate("2026-05-03T10:00"), readDate("3/5/2026"), readDate("5/3/2026", "mdy"), readDate("3.5.26"), readDate("31/2/2026"), readDate("soon")])
      .toEqual(["2026-05-03", "2026-05-03", "2026-05-03", "2026-05-03", null, null]);
  });
  it("month-first dates are told by a day over 12", () => {
    const im = read("Date,Title,Amount,Paid by\n5/3/2026,A,1,Ann\n5/20/2026,B,1,Ben", "USD", { date: 0, description: 1, amount: 2, paidBy: 3 });
    expect(im.bills.map((b) => b.date)).toEqual(["2026-05-03", "2026-05-20"]);
  });
  it("old Thai Excel files", () => {
    expect(decodeFile(new Uint8Array([0xa1, 0xd2, 0xe1, 0xbf]), true)).toBe("กาแฟ");
    expect(decodeFile(new TextEncoder().encode("กาแฟ"), false)).toBe("กาแฟ");
  });
  it("packs stay under the server's limits, in bytes", () => {
    const out = packs(Array.from({ length: 250 }, (_, i) => ({ i, d: "ก".repeat(120) })));
    expect(out.flat()).toHaveLength(250);
    for (const p of out) expect(new TextEncoder().encode(JSON.stringify({ bills: p })).length).toBeLessThan(32 * 1024);
    expect(packs(Array(250).fill(1)).map((p) => p.length)).toEqual([100, 100, 50]);
  });
});
