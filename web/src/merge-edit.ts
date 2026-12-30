// Two people edited one bill (0.13.0): the second one's changes are laid over the first one's, field by field, and
// shown for a last look. Pure.
import type { Bill } from "./api";

export type EditField = "amount" | "description" | "date" | "category" | "paidBy" | "split";

const value: Record<EditField, (b: Bill) => unknown> = {
  amount: (b) => [b.amount, b.fx?.currency, b.fx?.amount, b.fx?.rate],
  description: (b) => b.description,
  date: (b) => b.date,
  category: (b) => b.category,
  // One payer paid the whole amount: a new amount alone is not a new payer.
  paidBy: (b) => (b.payers.length > 1 ? b.payers.map((p) => [p.memberId, p.amount]).sort() : b.paidBy),
  split: (b) => splitValue(b),
};

/** Order of people never matters; for "exact" the entries of 0 don't either. */
function splitValue({ split: s }: Bill): unknown {
  switch (s.mode) {
    case "equal": return ["equal", [...s.members].sort()];
    case "exact": return ["exact", s.shares.filter((x) => x.amount).map((x) => [x.memberId, x.amount]).sort()];
    case "shares": return ["shares", s.weights.filter((x) => x.weight).map((x) => [x.memberId, x.weight]).sort()];
    case "percent": return ["percent", s.percents.filter((x) => x.bp).map((x) => [x.memberId, x.bp]).sort()];
    case "itemized": return ["itemized", s.items.map((x) => [x.description, x.amount, [...x.members].sort()]), s.serviceBp ?? 0, s.taxBp ?? 0];
  }
}

const same = (f: EditField, a: Bill, b: Bill) => JSON.stringify(value[f](a)) === JSON.stringify(value[f](b));
const FIELDS = Object.keys(value) as EditField[];

/**
 * `from` = the bill as I opened it, `mine` = what I saved, `theirs` = the bill now.
 * `bill`: theirs with my changes on top. It may not add up (I changed the amount, they typed exact shares): the form
 * says so. `changed`: what I changed that still differs from theirs; empty = nothing left to save.
 * `clash`: those of them the other person changed too.
 */
export function mergeEdit(from: Bill, mine: Bill, theirs: Bill): { bill: Bill; changed: EditField[]; clash: EditField[] } {
  const take = new Set(FIELDS.filter((f) => !same(f, from, mine) && !same(f, mine, theirs)));
  const clash = [...take].filter((f) => !same(f, from, theirs));
  // An itemized bill's amount comes from its items: amount and split go together.
  const splitFrom = take.has("split") ? mine : theirs;
  if ((take.has("amount") || take.has("split")) && (splitFrom.split.mode === "itemized" || (take.has("amount") && mine.split.mode === "itemized"))) {
    for (const f of ["amount", "split"] as const) if (!same(f, mine, theirs)) take.add(f);
  }
  const pick = (f: EditField) => (take.has(f) ? mine : theirs);
  const a = pick("amount"), s = pick("split"), p = pick("paidBy");
  return {
    bill: {
      ...theirs,
      description: pick("description").description, date: pick("date").date, category: pick("category").category,
      amount: a.amount, fx: a.fx, splitMode: s.splitMode, split: s.split, shares: s.shares, paidBy: p.paidBy, payers: p.payers,
    },
    changed: FIELDS.filter((f) => take.has(f)),
    clash,
  };
}
