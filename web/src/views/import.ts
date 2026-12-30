// Import a trip from another app's CSV file (0.13.0): choose the file → check what was read → a new trip.
// The file is read here, in the browser; only the resulting bills are sent. To add them to a trip that exists:
// import, then merge (Settings → Merge), which matches people by name.
import { api, ApiError, type BillInput } from "../api";
import { formatDay } from "../dates";
import { cancelDialog, guardUnsaved, openDialog, type MdDialog } from "../dialogs";
import { clear, h, icon, snackbar } from "../dom";
import { lang, locale, t, tn, type TKey } from "../i18n";
import {
  checkTotals, columnsOf, currenciesOf, decodeFile, detect, packs, parseCsv, readBills, toBillInput, type Imported, type Mapping, type Role,
} from "../import-csv";
import { CURRENCIES, defaultCurrency, formatMoney, rememberCurrency } from "../money";
import { navigate } from "../router";
import { LIMITS } from "../../../src/lib/validate";
import { RATE_RE } from "../../../src/lib/split";

type Field = HTMLElement & { value: string; error: boolean; errorText: string; focus(): void };
type Button = HTMLElement & { disabled: boolean };

const MAX_BYTES = 5 * 1024 * 1024;
const REQUIRED: Role[] = ["date", "description", "amount", "paidBy"];
const OPTIONAL: Role[] = ["sharedBy", "currency", "category"];

export async function importDialog(): Promise<void> {
  let rows: string[][] = [];
  let mapping: Mapping = {};
  let tripName = "";
  let currency = defaultCurrency();
  let me = "";
  const rates = new Map<string, string>();
  let file: Imported | null = null;

  // Once started: the trip, and which bills are still to send. Kept for "try again" (each bill has its own key).
  let gid: string | null = null;
  let left: (BillInput & { clientRef: string })[][] = [];
  let total = 0;
  let running: Promise<void> | null = null;
  let stopped = false;
  let finished = false;

  const input = h("input", {
    type: "file", accept: ".csv,text/csv,text/plain", class: "visually-hidden", "aria-label": t("import.choose"), dataset: { testid: "import-file" },
  }) as HTMLInputElement;
  const pick = h("md-outlined-button", { type: "button", dataset: { testid: "import-choose" }, onclick: () => input.click() }) as Button;
  const body = h("div", { class: "stack", dataset: { testid: "import-body" } });
  const result = h("div", { class: "stack", dataset: { testid: "import-result" } });
  const problem = h("div", { class: "form-error md-typescale-body-medium", role: "alert", dataset: { testid: "import-error" } });
  const status = h("div", { class: "md-typescale-body-medium", role: "status", "aria-live": "polite", dataset: { testid: "import-status" } });
  const go = h("md-filled-button", { type: "button", disabled: true, dataset: { testid: "import-go" }, onclick: () => void start() }, t("import.go")) as Button;
  const pickLabel = (key: TKey) => clear(pick, icon("table_view", "icon"), t(key));
  pickLabel("import.choose");

  input.addEventListener("change", async () => {
    const f = input.files?.[0];
    input.value = "";
    if (!f) return;
    problem.textContent = "";
    file = null;
    clear(body);
    clear(result);
    go.disabled = true;
    pickLabel("import.another");
    if (f.size > MAX_BYTES) return void (problem.textContent = t("import.tooBig"));
    const bytes = new Uint8Array(await f.arrayBuffer());
    if ((bytes[0] === 0x50 && bytes[1] === 0x4b) || (bytes[0] === 0xd0 && bytes[1] === 0xcf)) return void (problem.textContent = t("import.excel"));
    rows = parseCsv(decodeFile(bytes, lang() === "th"));
    // Splitwise names the file after the group: "lisbon-trip_2026-05-01_export.csv".
    tripName = f.name.replace(/\.[^.]*$/, "").replace(/_?\d{4}-\d{2}-\d{2}_?export$|[_-]export$/i, "").replace(/[-_]+/g, " ").trim().slice(0, 60);
    me = "";
    rates.clear();
    mapping = detect(rows) === "other" ? columnsOf(rows).guess : {};
    if (rows.filter((r) => r.filter(Boolean).length >= 3).length < 2) return void (problem.textContent = t("import.unreadable"));
    const main = currenciesOf(readBills(rows, currency, mapping))[0];
    if (main) currency = main;
    renderForm();
  });

  const option = (value: string, label: string, selected: boolean) => h("md-select-option", { value, selected }, h("div", { slot: "headline" }, label));

  /** The parts that depend on the file only; everything under it (people, rates, checks) is `renderResult`. */
  function renderForm() {
    const isOther = detect(rows) === "other";
    const { header, names } = columnsOf(rows);
    const sample = rows.slice(header + 1).find((r) => r.some(Boolean)) ?? [];
    const column = (role: Role) =>
      h("md-outlined-select", {
        quick: true, label: t(`import.col.${role}`), dataset: { testid: `import-col-${role}` },
        onchange: (e: Event) => {
          const v = (e.target as Field).value;
          mapping = { ...mapping, [role]: v === "" ? undefined : Number(v) };
          renderResult();
        },
      },
        option("", t(role === "sharedBy" ? "import.col.everyone" : "import.col.none"), mapping[role] === undefined),
        names.map((n, i) => n && option(String(i), n, mapping[role] === i)));
    clear(body,
      h("div", { class: "row wrap" },
        h("div", { class: "grow" }, h("md-outlined-text-field", {
          label: t("home.groupName"), value: tripName, maxLength: 60, required: true, style: "width:100%", dataset: { testid: "import-name" },
          oninput: (e: Event) => { tripName = (e.target as Field).value; },
        })),
        h("div", { class: "grow" }, h("md-outlined-select", {
          quick: true, label: t("home.currency"), dataset: { testid: "import-currency" },
          onchange: (e: Event) => { currency = (e.target as Field).value; renderResult(); },
        }, [...new Set([currency, ...CURRENCIES])].map((c) => option(c, c, c === currency))))),
      isOther && h("section", { class: "stack-sm", dataset: { testid: "import-columns" } },
        h("h3", { class: "md-typescale-title-small" }, t("import.columns")),
        h("p", { class: "md-typescale-body-small muted" }, t("import.columnsHelp", { sample: sample.filter(Boolean).join(" · ").slice(0, 160) })),
        h("div", { class: "row wrap" }, [...REQUIRED, ...OPTIONAL].map((r) => h("div", { class: "grow" }, column(r))))));
    renderResult();
  }

  function renderResult() {
    problem.textContent = "";
    file = readBills(rows, currency, mapping);
    go.disabled = !file.bills.length;
    if (!file.bills.length) {
      clear(result);
      problem.textContent = REQUIRED.every((r) => mapping[r] !== undefined) || detect(rows) !== "other" ? t("import.unreadable") : "";
      return;
    }
    const im = file;
    if (!im.people.includes(me)) me = "";
    const day = (d: string) => formatDay(d, locale(), { weekday: false });
    const dates = im.bills.map((b) => b.date).sort();
    const others = currenciesOf(im).filter((c) => c !== currency);
    const wrong = checkTotals(im);
    clear(result,
      h("md-outlined-select", {
        quick: true, label: t("import.me"), required: true, dataset: { testid: "import-me" },
        onchange: (e: Event) => { me = (e.target as Field).value; (e.target as Field).error = false; },
      }, im.people.map((p) => option(p, p, p === me))),
      others.map((c) => h("md-outlined-text-field", {
        label: t("import.rate", { from: c, to: currency }), inputMode: "decimal", value: rates.get(c) ?? "", dataset: { testid: `import-rate-${c}` },
        oninput: (e: Event) => { rates.set(c, (e.target as Field).value.trim()); (e.target as Field).error = false; },
      })),
      h("div", { class: "stack-xs md-typescale-body-medium", dataset: { testid: "import-summary" } },
        h("div", null, `${tn("import.bills", im.bills.length)} · ${t("import.dates", { from: day(dates[0]), to: day(dates[dates.length - 1]) })}`),
        currenciesOf(im).map((c) => h("div", { class: "tabular" }, formatMoney(im.bills.reduce((a, b) => a + (b.currency === c && b.kind === "expense" ? b.amount : 0), 0), c, others.length ? "code" : "narrowSymbol"))),
        h("div", { class: "muted" }, t("import.people", { names: im.people.join(", ") }))),
      wrong && (wrong.length
        ? h("div", { class: "clash-note stack-xs md-typescale-body-medium", dataset: { testid: "import-mismatch" } }, h("div", null, t("import.mismatch")),
            h("ul", null, wrong.map((w) => h("li", null, t("import.mismatchRow", { name: w.name, ours: formatMoney(w.ours, w.currency), file: formatMoney(w.file, w.currency) })))))
        : h("div", { class: "row md-typescale-body-medium", dataset: { testid: "import-match" } }, icon("check_circle"), h("span", null, t("import.match")))),
      im.guessedPayers > 0 && h("p", { class: "md-typescale-body-small muted", dataset: { testid: "import-guessed" } }, tn("import.guessed", im.guessedPayers)),
      skippedList(im.skipped.map((s) => ({ ...s, why: t(`import.why.${s.reason}`) }))));
  }

  const skippedList = (list: { line: number; text: string; why: string }[]) => list.length > 0 &&
    h("details", { dataset: { testid: "import-skipped" } }, h("summary", { class: "md-typescale-title-small" }, tn("import.skipped", list.length)),
      h("ul", { class: "import-list md-typescale-body-small" }, list.map((s) => h("li", null, t("import.skipRow", s)))));

  const field = (id: string) => result.querySelector<Field>(`[data-testid="${id}"]`) ?? body.querySelector<Field>(`[data-testid="${id}"]`)!;
  function refuse(id: string, text: string) {
    const f = field(id);
    f.error = true;
    f.errorText = text;
    f.focus();
  }

  /** Everything is checked, by the server's own rules, before the trip is made: a bad file leaves nothing behind. */
  async function start() {
    if (running || !file) return;
    problem.textContent = "";
    if (!gid) {
      const im = file;
      if (!tripName.trim()) return refuse("import-name", t("import.nameRequired"));
      if (!me) return refuse("import-me", t("import.meRequired"));
      const missing = currenciesOf(im).find((c) => c !== currency && !(RATE_RE.test(rates.get(c) ?? "") && Number(rates.get(c)) > 0));
      if (missing) return refuse(`import-rate-${missing}`, t("import.rateRequired"));
      if (im.people.length > LIMITS.membersPerGroup) return void (problem.textContent = t("import.tooManyPeople", { n: im.people.length, max: LIMITS.membersPerGroup }));
      if (im.bills.length > LIMITS.billsPerGroup) return void (problem.textContent = t("import.tooManyBills", { n: im.bills.length, max: LIMITS.billsPerGroup }));
      // A few baht in a strong currency can round to 0: said now, not dropped quietly.
      const trial = im.people.map((_, i) => `p${i}`);
      const tiny = im.bills.filter((b) => { try { toBillInput(b, trial, currency, rates.get(b.currency)); return false; } catch { return true; } });
      if (tiny.length) {
        file = { ...im, bills: im.bills.filter((b) => !tiny.includes(b)) };
        go.disabled = !file.bills.length;
        const list = skippedList(tiny.map((b) => ({ line: b.line, text: b.description, why: t("import.why.tiny", { currency }) })));
        if (list) { (list as HTMLDetailsElement).open = true; result.append(list); list.scrollIntoView({ block: "nearest" }); }
        return; // the next tap imports the rest
      }
    }
    running = run();
    await running;
    running = null;
  }

  async function run() {
    go.disabled = pick.disabled = true;
    body.inert = result.inert = true;
    const done = () => total - left.reduce((a, p) => a + p.length, 0);
    try {
      if (!gid) {
        const im = file!;
        status.textContent = t("import.busy", { done: 0, total: im.bills.length });
        const made = await api.createGroup(tripName.trim(), currency, im.people, im.people.indexOf(me));
        gid = made.group.id;
        const ids = im.people.map((p) => made.members.find((m) => m.name === p)!.id);
        left = packs(im.bills.map((b) => ({ ...toBillInput(b, ids, currency, rates.get(b.currency)), clientRef: crypto.randomUUID() })));
        total = im.bills.length;
      }
      while (left.length && !stopped) {
        status.textContent = t("import.busy", { done: done(), total });
        await api.importBills(gid, left[0]);
        left.shift();
      }
      if (stopped) return;
      finished = true;
      rememberCurrency(currency);
      await d.close("ok");
    } catch (e) {
      const msg = e instanceof ApiError ? e.message : t("common.somethingWrong");
      status.textContent = "";
      problem.textContent = gid ? t("import.failed", { done: done(), total, msg: /[.!?]$/.test(msg) ? msg : `${msg}.` }) : msg;
      go.disabled = false;
      if (!gid) { pick.disabled = false; body.inert = result.inert = false; }
      clear(go, gid ? t("common.tryAgain") : t("import.go"));
    }
  }

  const d = h("md-dialog", { class: "bill-dialog", dataset: { testid: "import-dialog" } },
    h("div", { slot: "headline" }, t("import.title")),
    h("div", { slot: "content", class: "stack" },
      h("div", { class: "stack-xs md-typescale-body-small muted" }, h("p", null, t("import.help")), h("p", null, t("import.howSplitwise")), h("p", null, t("import.howOther"))),
      h("div", { class: "row" }, input, pick), body, result, status, problem),
    h("div", { slot: "actions" },
      h("md-text-button", { type: "button", dataset: { testid: "import-cancel" }, onclick: () => void cancelDialog(d) }, t("common.cancel")), go)) as MdDialog;
  // Cancelling half way asks first, then removes the half-made trip.
  guardUnsaved(d, () => !finished && (!!running || !!gid));
  await openDialog(d);

  if (finished) {
    navigate(`/g/${gid}`);
    snackbar(`${tn("import.done", total)}. ${t("import.invite")}`);
    return;
  }
  stopped = true;
  await running;
  if (gid) await api.deleteGroup(gid, true).catch(() => snackbar(t("common.deleteFailed")));
}
