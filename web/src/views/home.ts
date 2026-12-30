import "@material/web/menu/menu.js";
import "@material/web/menu/menu-item.js";
import { api, ApiError, type MyGroup, type Overview } from "../api";
import { formatDay } from "../dates";
import { clear, h, icon, snackbar } from "../dom";
import { CURRENCIES, defaultCurrency, formatMoney, rememberCurrency } from "../money";
import { forgetGroup, pinnedTrips, recentGroups, setTripSort, togglePin, tripSort, type RecentGroup, type TripSort } from "../store";
import { afterPress } from "../press";
import { navigate } from "../router";
import { themeButton } from "../theme";
import { askSignOut } from "../session";
import { installButton } from "../pwa";
import { detachPullToRefresh } from "../gestures";
import { dispatch } from "../router";
import { lang, locale, setLang, t } from "../i18n";

type TextField = HTMLElement & { value: string; error: boolean; errorText: string; reportValidity(): boolean };

/** Server trips (linked to me) first; this-device-only ones (e.g. not claimed yet) after, marked. */
type Trip = { id: string; name: string; currency: string; archived?: boolean; memberName?: string; local?: boolean };
let lastMine: MyGroup[] | null = null; // last server answer: avoids a flash of the local list on re-render
let lastOverview: Overview | null = null; // my position per trip + spending by month (v0.8)

function mergeTrips(mine: MyGroup[] | null, local: RecentGroup[]): Trip[] {
  if (!mine) return local;
  const ids = new Set(mine.map((g) => g.id));
  return [...mine, ...local.filter((g) => !ids.has(g.id)).map((g) => ({ ...g, local: true }))];
}

export function renderHome(root: HTMLElement) {
  detachPullToRefresh(); // the group view's pull-to-refresh must not fire here
  document.title = t("home.title");
  const members: string[] = [];
  // Trip search (v0.12): kept outside the card, which is rebuilt when the server's list arrives — often while
  // someone is already typing (seen on prod: the query was wiped).
  let query = "";

  const nameField = h("md-outlined-text-field", {
    label: t("home.groupName"),
    placeholder: t("home.groupNamePh"),
    required: true,
    maxLength: 60,
    dataset: { testid: "group-name" },
  }) as TextField;

  const currency = h("md-outlined-select", { quick: true, label: t("home.currency"), class: "currency-select", dataset: { testid: "group-currency" } },
    CURRENCIES.map((c) => h("md-select-option", { value: c, selected: c === defaultCurrency() }, h("div", { slot: "headline" }, c))),
  ) as HTMLElement & { value: string };

  const memberField = h("md-outlined-text-field", {
    label: t("member.add"),
    placeholder: t("common.name"),
    supportingText: t("home.youFirst"),
    maxLength: 60,
    dataset: { testid: "member-input" },
    onkeydown: (e: KeyboardEvent) => {
      if (e.key === "Enter") {
        e.preventDefault();
        addMember();
      }
    },
  }) as TextField;
  memberField.append(
    h("md-icon-button", { type: "button", slot: "trailing-icon", "aria-label": t("member.add"), onclick: () => addMember(), dataset: { testid: "member-add" } }, icon("person_add")),
  );

  const chips = h("md-chip-set", { class: "member-chips", dataset: { testid: "member-chips" } });

  function renderChips() {
    clear(
      chips,
      members.map((m, i) =>
        h("md-input-chip", {
          // The first person is the creator: they get linked to it (api.createGroup `me` = 0).
          label: i === 0 ? t("home.youChip", { name: m }) : m,
          dataset: { testid: i === 0 ? "member-chip-you" : "member-chip" },
          onremove: (e: Event) => {
            e.preventDefault();
            members.splice(i, 1);
            renderChips();
          },
        }),
      ),
    );
  }

  function addMember(): boolean {
    const name = memberField.value.trim().replace(/\s+/g, " ");
    memberField.error = false;
    if (!name) return false;
    if (members.some((m) => m.toLowerCase() === name.toLowerCase())) {
      memberField.error = true;
      memberField.errorText = t("home.alreadyAdded");
      return false;
    }
    if (members.length >= 50) {
      memberField.error = true;
      memberField.errorText = t("home.atMost50");
      return false;
    }
    members.push(name);
    memberField.value = "";
    renderChips();
    return true;
  }

  const createBtn = h(
    "md-filled-button",
    { type: "submit", dataset: { testid: "create-group" } },
    icon("group_add", "icon"),
    t("home.createGroup"),
  ) as HTMLElement & { disabled: boolean };

  const form = h(
    "form",
    {
      class: "stack",
      novalidate: true,
      onsubmit: async (e: Event) => {
        e.preventDefault();
        if (memberField.value.trim()) addMember();
        nameField.error = false;
        if (!nameField.value.trim()) {
          nameField.error = true;
          nameField.errorText = t("home.nameRequired");
          nameField.focus();
          return;
        }
        if (!members.length) {
          memberField.error = true;
          memberField.errorText = t("home.addAtLeastOne");
          memberField.focus();
          return;
        }
        createBtn.disabled = true;
        try {
          const { group } = await api.createGroup(nameField.value.trim(), currency.value || "USD", members);
          rememberCurrency(group.currency);
          navigate(`/g/${group.id}`);
        } catch (err) {
          snackbar(err instanceof ApiError ? (err.code === "limit" ? t("home.tripLimit") : err.message) : t("home.createFailed"));
        } finally {
          createBtn.disabled = false;
        }
      },
    },
    h("div", { class: "row wrap name-row" }, nameField, currency),
    memberField,
    chips,
    h("div", { class: "row wrap spread" },
      h("md-text-button", { type: "button", dataset: { testid: "import-open" }, onclick: () => void import("./import").then((m) => m.importDialog()) }, icon("table_view", "icon"), t("import.open")),
      createBtn),
  );

  const line = (g: Trip) =>
    [g.archived ? t("home.archivedLine", { currency: g.currency }) : g.currency, g.memberName && t("home.asName", { name: g.memberName }), g.local && t("home.notLinked")]
      .filter(Boolean).join(" · ");

  /** My net in a trip, at the row's end: "You get ฿1,200" / "You owe ฿300" / "Settled". */
  const position = (g: Trip) => {
    const p = lastOverview?.trips.find((x) => x.groupId === g.id);
    if (!p || !p.bills) return null;
    const amount = formatMoney(Math.abs(p.net), g.currency);
    return h("div", { class: `trip-net md-typescale-label-large tabular ${p.net > 0 ? "pos" : p.net < 0 ? "neg" : ""}`, dataset: { testid: "trip-net" } },
      p.net > 0 ? t("home.netGet", { amount }) : p.net < 0 ? t("home.netOwe", { amount }) : t("home.netSettled"));
  };

  /** My share of expenses per month (#4), newest first; one line per month, currencies side by side. */
  const spendingCard = () => {
    if (!lastOverview || !lastMine?.length) return h("div", { hidden: true });
    const byMonth = new Map<string, string[]>();
    for (const m of lastOverview.months) {
      if (!byMonth.has(m.month)) byMonth.set(m.month, []);
      byMonth.get(m.month)!.push(formatMoney(m.owed, m.currency));
    }
    const thisMonth = new Date().toISOString().slice(0, 7);
    const label = (ym: string) => ym === thisMonth ? t("spend.thisMonth")
      : new Date(`${ym}-01T00:00:00Z`).toLocaleDateString(locale(), { month: "long", year: "numeric", timeZone: "UTC" });
    return h("section", { class: "card spending", dataset: { testid: "spending-card" }, "aria-labelledby": "spend-title" },
      h("h2", { class: "md-typescale-title-medium", id: "spend-title" }, t("spend.title")),
      h("p", { class: "md-typescale-body-small muted" }, t("spend.help")),
      byMonth.size
        ? h("ul", { class: "spend-list" }, [...byMonth].slice(0, 6).map(([ym, amounts]) =>
            h("li", { dataset: { testid: "spending-month" } },
              h("span", { class: "md-typescale-body-large" }, label(ym)),
              h("span", { class: "md-typescale-title-small tabular" }, amounts.join(" · ")))))
        : h("p", { class: "md-typescale-body-medium muted" }, t("spend.none")));
  };

  /** "Your groups" card (or the empty-state card). Rebuilt on its own when the server list arrives, so the form
   *  next to it is never replaced while someone types. */
  const tripsCard = () => {
    const trips = mergeTrips(lastMine, recentGroups());
    // v0.12 (#12): search, sort and pins. Pinned first, archived last; the rest in the chosen order.
    const opened = new Map(recentGroups().map((g) => [g.id, g.openedAt]));
    const net = (id: string) => Math.abs(lastOverview?.trips.find((x) => x.groupId === id)?.net ?? 0);
    let sort: TripSort = tripSort();
    const ordered = () => {
      const pins = pinnedTrips();
      const q = query.trim().toLocaleLowerCase(locale());
      const rank = (g: Trip) => (pins.has(g.id) ? 0 : g.archived ? 2 : 1);
      const key = (a: Trip, b: Trip) =>
        sort === "name" ? a.name.localeCompare(b.name, locale())
        : sort === "balance" ? net(b.id) - net(a.id)
        : (opened.get(b.id) ?? 0) - (opened.get(a.id) ?? 0);
      return trips
        .map((g, i) => ({ g, i }))
        .filter(({ g }) => !q || g.name.toLocaleLowerCase(locale()).includes(q) || (g.memberName ?? "").toLocaleLowerCase(locale()).includes(q))
        .sort((a, b) => rank(a.g) - rank(b.g) || key(a.g, b.g) || a.i - b.i)
        .map(({ g }) => g);
    };
    const recentList = h("md-list", { dataset: { testid: "recent-groups" } });
    const none = h("p", { class: "md-typescale-body-medium muted", hidden: true, dataset: { testid: "trip-search-none" } }, t("home.searchNone"));
    const renderList = () => {
      const list = ordered();
      none.hidden = list.length > 0;
      clear(recentList, ...list.map(row));
    };
    const pinButton = (g: Trip) => {
      const on = pinnedTrips().has(g.id);
      return h("md-icon-button", {
        slot: "end", class: on ? "trip-pin on" : "trip-pin", dataset: { testid: "trip-pin", pinned: on ? "1" : "0" },
        "aria-label": on ? t("home.unpin", { name: g.name }) : t("home.pin", { name: g.name }),
        onclick: (e: Event) => {
          e.preventDefault();
          e.stopPropagation();
          togglePin(g.id);
          renderList();
        },
      }, icon(on ? "star_fill" : "star"));
    };
    const row = (g: Trip) =>
        h(
          "md-list-item",
          { type: "link", href: `/g/${g.id}`, dataset: { testid: g.local ? "trip-local" : lastMine ? "trip-mine" : "trip" }, onclick: (e: Event) => { e.preventDefault(); navigate(`/g/${g.id}`); } },
          h("div", { slot: "headline" }, g.name),
          h("div", { slot: "supporting-text" }, h("div", null, line(g)), !g.local && position(g)),
          icon(g.archived ? "archive" : "groups", "start"),
          // Server trips can't be hidden from the list (you're in them); this-device entries can.
          g.local && h(
            "md-icon-button",
            {
              slot: "end",
              "aria-label": t("home.removeFromList", { name: g.name }),
              onclick: (e: Event) => {
                e.preventDefault();
                e.stopPropagation();
                forgetGroup(g.id);
                renderHome(root);
              },
            },
            icon("close"),
          ),
          pinButton(g),
        );
    renderList();

    const search = h("md-outlined-text-field", {
      type: "search", label: t("home.search"), class: "grow", value: query, dataset: { testid: "trip-search" },
      oninput: (e: Event) => { query = (e.target as HTMLInputElement).value; renderList(); },
    });
    // Sort is an icon next to the search box (0.12.19): as a select it took a row of its own on phones.
    const sortBtn = h("md-icon-button", { id: "trip-sort", "aria-haspopup": "menu", dataset: { testid: "trip-sort" }, onclick: () => (sortMenu.open ? sortMenu.close() : sortMenu.show()) }, icon("sort"));
    const sortMenu = h("md-menu", { anchor: "trip-sort", quick: true, dataset: { testid: "trip-sort-menu" } }) as HTMLElement & { open: boolean; show(): void; close(): void };
    const paintSort = () => {
      const label = `${t("home.sort")}: ${t(`home.sort.${sort}`)}`;
      sortBtn.setAttribute("aria-label", label);
      sortBtn.title = label;
      clear(sortMenu, (["recent", "name", "balance"] as const).map((v) =>
        h("md-menu-item", { type: "button", selected: v === sort, dataset: { testid: `trip-sort-${v}` }, onclick: () => { sort = v; setTripSort(v); paintSort(); renderList(); } },
          h("div", { slot: "headline" }, t(`home.sort.${v}`)), v === sort && icon("check", "end"))));
    };
    paintSort();
    // Controls only once the list is long enough to need them.
    const controls = trips.length >= 5 && h("div", { class: "row trip-controls" }, search, h("span", { class: "menu-anchor" }, sortBtn, sortMenu));

    return trips.length
      ? h("section", { class: "card" }, h("h2", { class: "md-typescale-title-medium" }, t("common.yourGroups")), controls, recentList, none)
      : h(
          "section",
          { class: "card tonal" },
          h("h2", { class: "md-typescale-title-medium" }, t("home.howItWorks")),
          h(
            "ol",
            { class: "how md-typescale-body-medium" },
            h("li", null, t("home.how1")),
            h("li", null, t("home.how2")),
            h("li", null, t("home.how3")),
            h("li", null, t("home.how4")),
          ),
          h("md-filled-tonal-button", {
            dataset: { testid: "try-sample" },
            onclick: async (e: Event) => {
              const btn = e.currentTarget as HTMLElement & { disabled: boolean };
              btn.disabled = true;
              try {
                const { createSampleGroup } = await import("../sample");
                navigate(`/g/${await createSampleGroup()}`);
              } catch (err) {
                snackbar(err instanceof ApiError ? err.message : t("home.sampleFailed"));
                btn.disabled = false;
              }
            },
          }, icon("local_activity", "icon"), t("home.trySample")),
        );
  };
  /** Trips in the bin (v0.10): Restore for anyone in them; Delete forever (two taps) only when I'm alone in it. */
  const binCard = (trips: Awaited<ReturnType<typeof api.deletedTrips>>["trips"]) => {
    if (!trips.length) return h("div", { hidden: true });
    const day = (iso: string) => formatDay(iso, locale(), { weekday: false });
    return h("section", { class: "card bin", dataset: { testid: "bin-card" }, "aria-labelledby": "bin-title" },
      h("h2", { class: "md-typescale-title-medium", id: "bin-title" }, t("bin.title")),
      h("p", { class: "md-typescale-body-small muted" }, t("bin.help")),
      h("ul", { class: "spend-list" }, trips.map((g) => {
        let armed = false;
        const purge: HTMLElement = h("md-text-button", { class: "danger", dataset: { testid: "purge-trip" }, onclick: async () => {
          if (!armed) {
            armed = true;
            purge.textContent = t("bin.purgeConfirm");
            return;
          }
          try {
            await api.deleteGroup(g.id, true);
            snackbar(t("bin.purged", { name: g.name }));
            renderHome(root);
          } catch (e) {
            snackbar(e instanceof Error ? e.message : t("common.deleteFailed"));
          }
        } }, t("bin.purge")) as HTMLElement;
        return h("li", { dataset: { testid: "bin-trip" } },
          h("div", { class: "stack-xs" },
            h("span", { class: "md-typescale-body-large" }, g.name),
            h("span", { class: "md-typescale-body-small muted" }, t("bin.line", { date: day(g.deletedAt), until: day(g.purgeAt) }))),
          h("div", { class: "row" },
            g.alone && purge,
            h("md-outlined-button", { dataset: { testid: "restore-trip" }, onclick: async () => {
              try {
                await api.restoreGroup(g.id);
                snackbar(t("bin.restored", { name: g.name }));
                navigate(`/g/${g.id}`);
              } catch (e) {
                snackbar(e instanceof Error ? e.message : t("common.restoreFailed"));
              }
            } }, t("bin.restore"))));
      })));
  };

  let card = tripsCard();
  let spend = spendingCard();
  let bin: HTMLElement = h("div", { hidden: true });
  const tripsCol = h("div", { class: "stack-lg" }, card, spend, bin);
  // Separate and last: the bin is rarely used and must never hold up the trip list.
  void api.deletedTrips().then(({ trips }) => {
    if (!bin.isConnected) return;
    const next = binCard(trips);
    bin.replaceWith(next);
    bin = next;
  }, () => undefined);
  const formCard = h("section", { class: "card new-trip" }, h("h2", { class: "md-typescale-title-medium" }, t("home.newGroup")), form);
  // Coming back: your trips first. First visit: the form first, "how it works" next to it.
  const returning = mergeTrips(lastMine, recentGroups()).length > 0;
  const hero = h(
    "section",
    { class: `hero ${returning ? "compact" : ""}` },
    h("h1", { class: "md-typescale-display-small" }, t("home.heroTitle")),
    h("p", { class: "md-typescale-body-large muted" }, t("home.heroText")),
  );
  const grid = h("div", { class: "home-grid" }, ...(returning ? [tripsCol, formCard] : [formCard, tripsCol]));

  clear(
    root,
    h(
      "header",
      { class: "top-app-bar" },
      h("div", { class: "brand" }, icon("receipt_long"), h("span", { class: "md-typescale-title-large" }, "Share")),
      h("div", { class: "actions push-right" },
        h("md-text-button", {
          "aria-label": `${t("lang.switchTo")}: ${t("lang.switchAria")}`, title: t("lang.switchAria"), dataset: { testid: "lang-toggle-home" },
          onclick: () => { setLang(lang() === "th" ? "en" : "th"); dispatch(); },
        }, icon("translate", "icon"), t("lang.switchTo")),
        installButton(),
        themeButton(),
        h("md-icon-button", {
          "aria-label": t("auth.signOutHint"), title: t("auth.signOutHint"), dataset: { testid: "sign-out" },
          onclick: () => void askSignOut(),
        }, icon("logout"))),
    ),
    h(
      "main",
      { class: "page home", id: "main" },
      hero,
      grid,
    ),
  );

  // Both answers, then one swap of the list + spending cards (never the form, which may be mid-typing).
  void Promise.allSettled([api.myGroups(), api.overview()]).then(([mine, ov]) => {
    const groups = mine.status === "fulfilled" ? mine.value.groups : lastMine;
    const overview = ov.status === "fulfilled" ? ov.value : lastOverview;
    const changed = JSON.stringify([groups, overview]) !== JSON.stringify([lastMine, lastOverview]);
    lastMine = groups;
    lastOverview = overview;
    if (changed) afterPress(() => {
      if (!card.isConnected) return; // navigated away meanwhile
      const next = tripsCard();
      const typing = !!document.activeElement?.closest("[data-testid=trip-search]");
      card.replaceWith(next);
      if (typing) next.querySelector<HTMLElement>("[data-testid=trip-search]")?.focus();
      card = next;
      const nextSpend = spendingCard();
      spend.replaceWith(nextSpend);
      spend = nextSpend;
      // New device (nothing cached locally): the server says you have trips → trips first, like a return visit.
      // Not if the form is in use (moving it under someone typing would be rude).
      const untouched = !nameField.value && !memberField.value && !members.length && !form.contains(document.activeElement);
      if (groups?.length && grid.firstElementChild === formCard && untouched) {
        grid.prepend(tripsCol);
        hero.classList.add("compact");
      }
    });
  });
}
