// Reads bills from another app's CSV file (0.13.0). Pure: no DOM, no network. views/import.ts shows the result.
//
// - Splitwise ("Export as spreadsheet"): Date, Description, Category, Cost, Currency, then one column per person holding
//   what they paid minus their share. Recognised by its shape, not its words: the header follows the account's language.
// - Share's own export (export.ts): one column per person holding their share, plus "Paid by".
// - Anything else (KittySplit's Excel file saved as CSV, a hand-made sheet): the user says which column is which.
import { parseBill } from "../../src/lib/validate";
import { splitEqual } from "../../src/lib/money";
import { allocate, convertAmount } from "../../src/lib/split";
import type { BillInput, Category } from "./api";
import { fractionDigits } from "./money";

export type Role = "date" | "description" | "amount" | "paidBy" | "sharedBy" | "currency" | "category";
export type Mapping = Partial<Record<Role, number>>;
export type SkipReason = "amount" | "date" | "person" | "sum" | "alone";

export interface FileBill {
  /** Row number in the file, 1-based as a spreadsheet shows it. */
  line: number;
  kind: "expense" | "payment";
  date: string;
  description: string;
  category: Category;
  currency: string;
  /** Minor units of `currency`. */
  amount: number;
  /** Per person, in the order of `people`: what they paid and what their share is. Each adds up to `amount`. */
  paid: number[];
  owed: number[];
}

export interface Imported {
  format: "splitwise" | "share" | "other";
  people: string[];
  bills: FileBill[];
  skipped: { line: number; text: string; reason: SkipReason }[];
  /** Splitwise says only what each person got or owes per bill: with several payers, who paid how much is worked out. */
  guessedPayers: number;
  /** The file's own final balance per currency, to check ours against (null: the file has none). */
  totals: Map<string, number[]>;
  /** Minor units per currency by which rows were rounded in the file: our balances may differ by this much. */
  slack: Map<string, number>;
}

// ---------- text → cells ----------

/** Excel saves "CSV" in the computer's old code page (Thai: windows-874) unless told otherwise. */
export function decodeFile(bytes: Uint8Array, thai: boolean): string {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder("utf-16le").decode(bytes);
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder(thai ? "windows-874" : "windows-1252").decode(bytes);
  }
}

/** Cells of every line (quotes, line breaks inside quotes). The separator is whichever the first lines use most. */
export function parseCsv(text: string): string[][] {
  const src = text.replace(/^\uFEFF/, "");
  const head = src.slice(0, 2000).replace(/"[^"]*"/g, "");
  const count = (c: string) => head.split(c).length;
  const sep = [",", ";", "\t"].reduce((a, b) => (count(b) > count(a) ? b : a));
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  const endCell = () => { row.push(cell.trim()); cell = ""; };
  const endRow = () => { endCell(); rows.push(row); row = []; };
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (quoted) {
      if (ch !== '"') cell += ch;
      else if (src[i + 1] === '"') { cell += '"'; i++; }
      else quoted = false;
    } else if (ch === '"' && !cell.trim()) { quoted = true; cell = ""; }
    else if (ch === sep) endCell();
    else if (ch === "\n") endRow();
    else if (ch !== "\r") cell += ch;
  }
  if (cell || row.length) endRow();
  return rows;
}

/** "1,234.50", "1.234,50", "-50", "฿ 20" → minor units; null if it isn't a number the currency can hold. */
export function readAmount(text: string, currency: string): number | null {
  let s = text.replace(/[^\d.,()\-−]/g, "").replace(/−/g, "-");
  if (/\p{L}/u.test(text.replace(/^\s*[A-Z]{3}\b|\b[A-Z]{3}\s*$/, "").replace(/^\s*(บาท|kr\.?|Rp|RM|S|NT|HK|A|US)\s*|\s*(บาท|kr\.?)\s*$/, ""))) return null;
  const neg = /^-|^\(.*\)$/.test(s);
  s = s.replace(/[()-]/g, "");
  const dot = s.lastIndexOf(".");
  const comma = s.lastIndexOf(",");
  // Both: the later one is the decimal mark. One kind only: a thousands mark if it splits off groups of three
  // (a comma), or appears more than once; else the decimal mark.
  let dec = "";
  if (dot >= 0 && comma >= 0) dec = dot > comma ? "." : ",";
  else if (dot >= 0) dec = s.indexOf(".") === dot ? "." : "";
  else if (comma >= 0) dec = /^\d{1,3}(,\d{3})+$/.test(s) ? "" : ",";
  const [whole, frac = ""] = dec ? s.split(dec) : [s];
  if (/[.,]/.test(whole) && !/^\d{1,3}([.,]\d{2,3})*[.,]\d{3}$/.test(whole)) return null; // groups of three (or two: 1,00,000)
  const w = whole.replace(/[.,]/g, "");
  const d = fractionDigits(currency);
  if (!/^\d*$/.test(w) || !/^\d*$/.test(frac) || !(w + frac) || /[1-9]/.test(frac.slice(d))) return null;
  const n = Number(w || "0") * 10 ** d + Number(frac.slice(0, d).padEnd(d, "0") || "0");
  return Number.isSafeInteger(n) ? (neg && n ? -n : n) : null;
}

type DayOrder = "dmy" | "mdy";

/** 3/4/2026: which part is the day? Decided by the whole column; day first if nothing tells. */
function dayOrder(cells: string[]): DayOrder {
  for (const c of cells) {
    const m = /^(\d{1,2})[/.-](\d{1,2})[/.-]\d{2,4}\b/.exec(c);
    if (m && +m[1] > 12) return "dmy";
    if (m && +m[2] > 12) return "mdy";
  }
  return "dmy";
}

/** → YYYY-MM-DD. Reads year-first and day/month/year dates, and Buddhist years (2569). */
export function readDate(text: string, order: DayOrder = "dmy"): string | null {
  const iso = /^(\d{4})[/.-](\d{1,2})[/.-](\d{1,2})(?!\d)/.exec(text);
  const loc = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4}|\d{2})(?!\d)/.exec(text);
  let y: number, m: number, d: number;
  if (iso) [y, m, d] = [+iso[1], +iso[2], +iso[3]];
  else if (loc) {
    [d, m] = order === "dmy" ? [+loc[1], +loc[2]] : [+loc[2], +loc[1]];
    y = loc[3].length === 2 ? 2000 + +loc[3] : +loc[3];
  } else return null;
  if (y > 2400) y -= 543;
  const out = `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
  const t = new Date(`${out}T00:00:00Z`);
  return !Number.isNaN(t.getTime()) && t.toISOString().slice(0, 10) === out && y >= 1990 && y <= 2100 ? out : null;
}

// Splitwise's English names, Share's own, and common words; the rest is "other".
const CATEGORY_WORDS: [RegExp, Category][] = [
  [/^groceries|supermarket|ของใช้|ของสด/i, "groceries"],
  [/dining|food|drink|liquor|restaurant|meal|อาหาร/i, "food"],
  [/hotel|lodging|^rent$|mortgage|accommodation|ที่พัก/i, "lodging"],
  [/transport|taxi|\bbus\b|train|^car$|parking|plane|flight|gas\/fuel|fuel|bicycle|เดินทาง/i, "transport"],
  [/electricity|heat|water|tv\/phone|internet|trash|cleaning|utilit|ค่าน้ำ|ค่าไฟ/i, "utilities"],
  [/movie|music|sport|game|entertainment|activit|กิจกรรม/i, "activities"],
  [/shopping|clothing|gift|electronics|furniture|household|ช้อป/i, "shopping"],
];
const readCategory = (s: string): Category => CATEGORY_WORDS.find(([re]) => re.test(s))?.[1] ?? "other";
/** Splitwise's category for money handed over, in the languages it is offered in. */
const PAYMENT = /^(payment|zahlung|paiement|pago|pagamento|betaling|betalning|การชำระเงิน|支払い|お支払い|付款|支付|결제|pembayaran|płatność|platba|оплата|платёж)$/i;

/** Names as the server will store them: tidy, ≤ 60 characters, no two the same. */
function uniqueNames(raw: string[]): string[] {
  const seen = new Set<string>();
  return raw.map((r) => {
    const base = plain(r).replace(/[\u0000-\u001f\u007f]/g, "").replace(/\s+/g, " ").trim().slice(0, 56) || "?";
    let name = base;
    for (let n = 2; seen.has(name.toLowerCase()); n++) name = `${base} ${n}`;
    seen.add(name.toLowerCase());
    return name;
  });
}

/** Undoes export.ts → safeText: a quote put before text that a spreadsheet would run as a formula. */
const plain = (s: string) => (/^'[=+\-@\t\r]/.test(s) ? s.slice(1) : s);
const tidyText = (s: string, fallback: string) => plain(s).replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, 120).trim() || fallback;
const isCurrency = (s: string | undefined): s is string => /^[A-Z]{3}$/.test(s ?? "");
const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);

// ---------- what kind of file ----------

const isSplitwiseRow = (r: string[]) =>
  r.length >= 6 && (!!readDate(r[0]) || !r[3]) && isCurrency(r[4]) && r.slice(5).every((x) => x === "" || readAmount(x, "USD") !== null || readAmount(x, r[4]) !== null);

/** The first line with 6+ filled cells whose next filled lines look like Splitwise's. -1 = not Splitwise. */
function splitwiseHeader(rows: string[][]): number {
  const h = rows.findIndex((r) => r.filter(Boolean).length >= 6);
  if (h < 0 || isSplitwiseRow(rows[h])) return -1;
  const next = rows.slice(h + 1).filter((r) => r.some(Boolean));
  return next.length && next.slice(0, 20).every(isSplitwiseRow) ? h : -1;
}

const SHARE_HEADER = ["Date", "Type", "Category", "Description", "Amount", "Currency", "Paid by"];
const isShare = (rows: string[][]) => SHARE_HEADER.every((x, i) => rows[0]?.[i] === x);

/** For the "which column is what" step: the header, and a first guess from its words. */
export function columnsOf(rows: string[][]): { header: number; names: string[]; guess: Mapping } {
  const header = Math.max(0, rows.findIndex((r) => r.filter(Boolean).length >= 3));
  const names = rows[header] ?? [];
  const words: [Role, RegExp][] = [
    ["date", /date|datum|fecha|วันที่|^when$/i],
    ["paidBy", /paid by|payer|who paid|paid$|^by$|^from$|bezahlt|ผู้จ่าย|คนจ่าย|ใครจ่าย/i],
    ["sharedBy", /shared|split|participants?|for whom|^for$|beteiligt|ผู้ร่วมหาร|หารกับ|คนหาร/i],
    ["currency", /currency|währung|สกุลเงิน/i],
    ["amount", /amount|cost|price|total|sum|betrag|importe|จำนวนเงิน|ราคา|ยอด/i],
    ["category", /categor|kategorie|หมวด/i],
    ["description", /description|title|what|expense|purpose|name|item|note|beschreibung|รายการ|รายละเอียด/i],
  ];
  const guess: Mapping = {};
  for (const [role, re] of words) {
    const i = names.findIndex((n, k) => re.test(n) && !Object.values(guess).includes(k));
    if (i >= 0) guess[role] = i;
  }
  return { header, names, guess };
}

export const detect = (rows: string[][]): Imported["format"] =>
  isShare(rows) ? "share" : splitwiseHeader(rows) >= 0 ? "splitwise" : "other";

/** Reads the whole file. `fallback` = the currency of rows that name none. `mapping` is needed for format "other". */
export function readBills(rows: string[][], fallback: string, mapping?: Mapping): Imported {
  const format = detect(rows);
  if (format === "splitwise") return readSplitwise(rows, splitwiseHeader(rows));
  if (format === "share") {
    const end = rows.findIndex((r) => !r.some(Boolean));
    const out = readColumns(rows, 0, { date: 0, category: 2, description: 3, amount: 4, currency: 5, paidBy: 6 }, fallback, end < 0 ? rows.length : end, 1);
    // The export ends with its own balances: Member, Paid, Share, Net.
    const at = rows.findIndex((r) => r[0] === "Balances" && r.filter(Boolean).length === 1);
    const cur = rows[1]?.[5];
    if (at > 0 && isCurrency(cur)) {
      const net = out.people.map(() => 0);
      for (const r of rows.slice(at + 2)) {
        if (!r[0]) break;
        const i = out.people.indexOf(plain(r[0]));
        if (i >= 0) net[i] = readAmount(r[3] ?? "", cur) ?? 0;
      }
      out.totals.set(cur, net);
    }
    return { ...out, format };
  }
  const { header } = columnsOf(rows);
  return readColumns(rows, header, mapping ?? {}, fallback, rows.length);
}

const empty = (format: Imported["format"], people: string[]): Imported =>
  ({ format, people, bills: [], skipped: [], guessedPayers: 0, totals: new Map(), slack: new Map() });

function readSplitwise(rows: string[][], header: number): Imported {
  const width = rows[header].length;
  const out = empty("splitwise", uniqueNames(rows[header].slice(5)));
  rows.forEach((r, i) => {
    if (i <= header || !r.some(Boolean)) return;
    const [rawDate, text, cat, cost, currency] = r;
    const net = Array.from({ length: width - 5 }, (_, k) => readAmount(r[5 + k] || "0", currency));
    const skip = (reason: SkipReason) => void out.skipped.push({ line: i + 1, text: tidyText(text, "?"), reason });
    // The last line ("Total balance") has no cost: the balances our result must come to.
    if (!cost) {
      if (net.every((n) => n !== null)) out.totals.set(currency, net as number[]);
      return;
    }
    const amount = readAmount(cost, currency);
    const date = readDate(rawDate);
    if (!date) return skip("date");
    if (amount === null || amount <= 0 || net.some((n) => n === null)) return skip("amount");
    const nets = net as number[];
    // Splitwise rounds each person on its own: a row can be a few of the smallest coins off.
    const off = sum(nets);
    if (Math.abs(off) > nets.length) return skip("sum");
    if (nets.every((n) => n === 0)) return skip("alone"); // everyone paid exactly their own share: nobody owes anything
    if (off) {
      const biggest = nets.reduce((a, n, k) => (off > 0 ? n > nets[a] : n < nets[a]) ? k : a, 0);
      nets[biggest] -= off;
      out.slack.set(currency, (out.slack.get(currency) ?? 0) + Math.abs(off));
    }
    const up = nets.map((n) => Math.max(n, 0));
    const rest = amount - sum(up);
    if (rest < 0) return skip("sum");
    // Who got money back paid; what they paid beyond that was their own share. With one payer this is exact.
    const own = allocate(rest, up);
    const payers = up.filter(Boolean).length;
    const payment = PAYMENT.test(cat) && rest === 0 && payers === 1 && nets.filter((n) => n < 0).length === 1;
    if (payers > 1) out.guessedPayers++;
    out.bills.push({
      line: i + 1, kind: payment ? "payment" : "expense", date, description: tidyText(text, tidyText(cat, "?")), category: payment ? "other" : readCategory(cat),
      currency, amount, paid: up.map((n, k) => n + own[k]), owed: nets.map((n, k) => own[k] + Math.max(-n, 0)),
    });
  });
  return out;
}

const EVERYONE = /^(all|everyone|everybody|alle|ทุกคน|)$/i;
const splitNames = (s: string) => s.split(/[,;/&+|\n]|\band\b|และ/).map((x) => plain(x.trim())).filter(Boolean);

/** One row = one bill, columns named by `map`. `typeCol`: Share's own Expense / Payment column. */
function readColumns(rows: string[][], header: number, map: Mapping, fallback: string, end: number, typeCol?: number): Imported {
  const out = empty("other", []);
  if (map.amount === undefined || map.paidBy === undefined) return out;
  const cell = (r: string[], role: Role) => (map[role] === undefined ? "" : r[map[role]!] ?? "");
  const body = rows.map((r, i) => ({ r, i })).filter(({ r, i }) => i > header && i < end && r.some(Boolean));

  // "Ann" or, from Share's export, "Ann 50.00; Ben 100.00".
  const payersOf = (r: string[], cur: string) => {
    const s = plain(cell(r, "paidBy"));
    const parts = s.split(/;\s*/).map((p) => /^(.+)\s([\d.,]+)$/.exec(p));
    return parts.length > 1 && parts.every(Boolean) ? parts.map((m) => ({ name: m![1].trim(), amount: readAmount(m![2], cur) })) : [{ name: s, amount: null }];
  };
  const curOf = (r: string[]) => { const c = cell(r, "currency").toUpperCase(); return isCurrency(c) ? c : fallback; };

  const order = dayOrder(body.map(({ r }) => cell(r, "date")));

  // People: columns named like a payer hold shares, and so does every other left-over column of numbers.
  const used = new Set(Object.values(map));
  const payerNames = new Set(body.flatMap(({ r }) => payersOf(r, curOf(r)).map((p) => p.name.toLowerCase())).filter(Boolean));
  let cols = (rows[header] ?? []).map((name, k) => ({ name, k })).filter(({ name, k }) =>
    name && !used.has(k) && k !== typeCol && body.every(({ r }) => !r[k] || readAmount(r[k], curOf(r)) !== null));
  if (typeCol === undefined && !cols.some((c) => payerNames.has(plain(c.name).toLowerCase()))) cols = [];
  const names = cols.map((c) => plain(c.name));
  const add = (n: string) => { if (n && !names.some((x) => x.toLowerCase() === n.toLowerCase())) names.push(n); };
  for (const { r } of body) {
    if (readAmount(cell(r, "amount"), curOf(r)) === null || !readDate(cell(r, "date"), order)) continue; // "Total" under the table is nobody
    payersOf(r, curOf(r)).forEach((p) => add(p.name));
    if (!EVERYONE.test(cell(r, "sharedBy"))) splitNames(cell(r, "sharedBy")).forEach(add);
  }
  out.people = uniqueNames(names);
  const index = (n: string) => names.findIndex((x) => x.toLowerCase() === n.toLowerCase());

  for (const { r, i } of body) {
    const currency = curOf(r);
    const text = tidyText(cell(r, "description"), tidyText(cell(r, "category"), "?"));
    const skip = (reason: SkipReason) => void out.skipped.push({ line: i + 1, text, reason });
    const amount = readAmount(cell(r, "amount"), currency);
    if (amount === null || amount <= 0) { skip("amount"); continue; }
    const date = readDate(cell(r, "date"), order);
    if (!date) { skip("date"); continue; }
    const paid = names.map(() => 0);
    const payers = payersOf(r, currency);
    if (payers.some((p) => index(p.name) < 0)) { skip("person"); continue; }
    for (const p of payers) paid[index(p.name)] += p.amount ?? amount;
    let owed: number[];
    if (cols.length) {
      owed = names.map((_, k) => (k < cols.length ? readAmount(r[cols[k].k] || "0", currency) ?? 0 : 0));
    } else {
      const who = EVERYONE.test(cell(r, "sharedBy")) ? names.map((_, k) => k) : [...new Set(splitNames(cell(r, "sharedBy")).map(index))];
      const parts = splitEqual(amount, who.map(String));
      owed = names.map((_, k) => parts.find((p) => p.memberId === String(k))?.amount ?? 0);
    }
    if (sum(owed) !== amount || sum(paid) !== amount || owed.some((n) => n < 0)) { skip("sum"); continue; }
    const payment = typeCol !== undefined && r[typeCol] === "Payment" && owed.filter(Boolean).length === 1 && payers.length === 1;
    out.bills.push({ line: i + 1, kind: payment ? "payment" : "expense", date, description: text, category: payment ? "other" : readCategory(cell(r, "category")), currency, amount, paid, owed });
  }
  return out;
}

// ---------- → the trip ----------

/** Net per person in one currency: paid minus share. */
export function netOf(im: Imported, currency: string): number[] {
  const net = im.people.map(() => 0);
  for (const b of im.bills) if (b.currency === currency) b.paid.forEach((p, k) => (net[k] += p - b.owed[k]));
  return net;
}

/** Do our balances come to the file's own? Lists whoever differs; null when the file states none. */
export function checkTotals(im: Imported): { name: string; currency: string; file: number; ours: number }[] | null {
  if (!im.totals.size) return null;
  return [...im.totals].flatMap(([currency, file]) => {
    const ours = netOf(im, currency);
    const slack = im.slack.get(currency) ?? 0;
    return im.people.flatMap((name, k) => (Math.abs(file[k] - ours[k]) > slack ? [{ name, currency, file: file[k], ours: ours[k] }] : []));
  });
}

export const currenciesOf = (im: Imported): string[] => {
  const n = new Map<string, number>();
  for (const b of im.bills) n.set(b.currency, (n.get(b.currency) ?? 0) + 1);
  return [...n].sort((a, b) => b[1] - a[1]).map(([c]) => c);
};

/**
 * A bill body for the API, checked by the server's own validator (throws ValidationError, e.g. when an amount becomes
 * 0 in the trip's currency). `ids` = the member ids in the order of `people`; `rate` = trip currency per 1 of the bill's.
 */
export function toBillInput(b: FileBill, ids: string[], tripCurrency: string, rate?: string): BillInput {
  let { amount, paid, owed } = b;
  const extra: Partial<BillInput> = {};
  if (b.currency !== tripCurrency) {
    amount = convertAmount(b.amount, fractionDigits(b.currency), fractionDigits(tripCurrency), rate ?? "");
    if (amount > 0) {
      paid = allocate(amount, b.paid);
      owed = allocate(amount, b.owed);
    }
    extra.fx = { currency: b.currency, amount: b.amount, rate: rate ?? "" };
  }
  const of = (xs: number[]) => xs.flatMap((n, k) => (n > 0 ? [{ memberId: ids[k], amount: n }] : []));
  const shares = of(owed);
  const payers = of(paid);
  // An equal split stays one (easier to edit later), but only if it gives the very same shares.
  const equal = splitEqual(amount, shares.map((s) => s.memberId)).every((s, k) => s.amount === shares[k].amount);
  const body: BillInput = {
    kind: b.kind, description: b.description, amount, date: b.date, category: b.category, ...extra,
    ...(payers.length > 1 ? { payers } : { paidBy: payers[0]?.memberId }),
    split: equal ? { mode: "equal", members: shares.map((s) => s.memberId) } : { mode: "exact", shares },
  };
  parseBill(body, new Set(ids), tripCurrency);
  return body;
}

/** Packs for POST …/import: at most `count` bills and `bytes` of JSON each (the server takes 100 and 32 KiB). */
export function packs<T>(items: T[], count = 100, bytes = 30_000): T[][] {
  const out: T[][] = [];
  let size = Infinity;
  for (const it of items) {
    const n = new TextEncoder().encode(JSON.stringify(it)).length + 1;
    if (size + n > bytes || out[out.length - 1].length >= count) { out.push([]); size = 20; }
    out[out.length - 1].push(it);
    size += n;
  }
  return out;
}
