import { describe, expect, it } from "vitest";
import type { Bill } from "../../../web/src/api";
import { mergeEdit } from "../../../web/src/merge-edit";

const bill = (over: Partial<Bill> = {}): Bill => ({
  id: "1", kind: "expense", description: "Dinner", amount: 10000, paidBy: "a", payers: [{ memberId: "a", amount: 10000 }], date: "2026-01-02", category: "food",
  splitMode: "equal", split: { mode: "equal", members: ["a", "b"] }, shares: [{ memberId: "a", amount: 5000 }, { memberId: "b", amount: 5000 }], fx: null,
  hasReceipt: false, recurrenceId: null, receivedAt: null, createdBy: null, createdAt: "1", updatedAt: "1", commentCount: 0, ...over,
});
const amount = (n: number): Partial<Bill> => ({ amount: n, payers: [{ memberId: "a", amount: n }] });

describe("mergeEdit", () => {
  it("different fields: both changes, no clash", () => {
    const m = mergeEdit(bill(), bill({ description: "Late dinner" }), bill({ ...amount(25000), updatedAt: "2" }));
    expect(m.bill).toMatchObject({ description: "Late dinner", amount: 25000, updatedAt: "2" });
    expect([m.changed, m.clash]).toEqual([["description"], []]);
  });
  it("same field: mine is filled in, theirs is a clash", () => {
    const m = mergeEdit(bill(), bill({ ...amount(300), date: "2026-01-03" }), bill(amount(25000)));
    expect(m.bill).toMatchObject({ amount: 300, date: "2026-01-03" });
    expect([m.changed, m.clash]).toEqual([["amount", "date"], ["amount"]]);
  });
  it("the same change twice: nothing left to save", () => {
    expect(mergeEdit(bill(), bill(amount(300)), bill(amount(300))).changed).toEqual([]);
  });
  it("the order of people is not a change", () => {
    const m = mergeEdit(bill(), bill({ split: { mode: "equal", members: ["b", "a"] }, description: "X" }), bill());
    expect(m.changed).toEqual(["description"]);
  });
  it("an itemized bill's amount follows its items", () => {
    const items = bill({ ...amount(7000), splitMode: "itemized", split: { mode: "itemized", items: [{ description: "x", amount: 7000, members: ["a"] }], serviceBp: 0, taxBp: 0 } });
    const mineItems = mergeEdit(bill(), items, bill(amount(25000)));
    expect([mineItems.bill.amount, mineItems.bill.split.mode]).toEqual([7000, "itemized"]);
    const theirItems = mergeEdit(bill(), bill(amount(300)), items);
    expect([theirItems.bill.amount, theirItems.bill.split.mode]).toEqual([300, "equal"]);
  });
  it("a payment's receiver", () => {
    const pay = (to: string) => bill({ kind: "payment", split: { mode: "equal", members: [to] }, shares: [{ memberId: to, amount: 10000 }] });
    expect(mergeEdit(pay("b"), pay("c"), { ...pay("b"), description: "Bank" }).bill).toMatchObject({ description: "Bank", shares: [{ memberId: "c" }] });
  });
});
