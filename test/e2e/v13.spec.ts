import AxeBuilder from "@axe-core/playwright";
import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures";
import { addEqualBill, createGroup, field, fill, pickOption, saveBill, showPanel, uniq } from "./helpers";

// v0.13.0: a new trip from another app's CSV file.

const SPLITWISE = `Date,Description,Category,Cost,Currency,Ann,Ben,Cat

2026-05-16,"Hotel, 2 nights",Hotel,300.00,THB,200.00,-100.00,-100.00
2026-05-17,Dinner,Dining out,100.00,THB,-33.33,66.67,-33.34
2026-05-17,Visa,General,10.00,USD,5.00,-5.00,0.00
2026-05-17,Ben paid Ann,Payment,50.00,THB,-50.00,50.00,0.00
2026-05-18,Own coffee,General,40.00,THB,0.00,0.00,0.00

2026-05-19,Total balance, , ,THB,116.67,16.67,-133.34
2026-05-19,Total balance, , ,USD,5.00,-5.00,0.00
`;

async function open(page: Page, name: string, text: string | Buffer) {
  await page.goto("/");
  await page.getByTestId("import-open").click();
  await expect(page.getByTestId("import-dialog")).toHaveAttribute("data-ready", "1");
  await page.getByTestId("import-file").setInputFiles({ name, mimeType: "text/csv", buffer: Buffer.from(text as string) });
}
const imported = async (page: Page) => {
  await expect(page).toHaveURL(/\/g\/[A-Za-z0-9_-]{22}$/, { timeout: 30_000 });
  return page.evaluate(() => fetch(`/api/groups/${location.pathname.split("/")[2]}/full`).then((r) => r.json()));
};

test("Splitwise file: checked against its own balances, then a trip with the same balances", async ({ page }) => {
  await open(page, `lisbon-${uniq()}_2026-05-19_export.csv`, SPLITWISE);
  await expect(page.getByTestId("import-match")).toBeVisible();
  await expect(page.getByTestId("import-summary")).toContainText("4 bills");
  await expect(page.getByTestId("import-skipped")).toContainText("1 row can't be imported");
  await expect(page.getByTestId("import-columns")).toHaveCount(0);
  await expect(field(page, "import-name")).toHaveValue(/^lisbon \w+$/);

  await page.getByTestId("import-skipped").locator("summary").click();
  await expect(page.getByTestId("import-skipped")).toContainText("Row 7, Own coffee");
  const axe = await new AxeBuilder({ page }).include("[data-testid=import-dialog]").analyze();
  expect(axe.violations.map((v) => [v.id, v.nodes.map((n) => n.target)])).toEqual([]);

  // Who you are and the exchange rate have to be given; nothing is made before that.
  await page.getByTestId("import-go").click();
  await expect(page.getByTestId("import-me")).toHaveJSProperty("error", true);
  await pickOption(page, "import-me", "Ben");
  await page.getByTestId("import-go").click();
  await expect(page.getByTestId("import-rate-USD")).toHaveJSProperty("error", true);
  await fill(page, "import-rate-USD", "36");
  await page.getByTestId("import-go").click();

  const p = await imported(page);
  expect(p.bills).toHaveLength(4);
  const net = Object.fromEntries(p.members.map((m: { id: string; name: string }) => [m.name, p.summary.balances.find((b: { memberId: string }) => b.memberId === m.id).net]));
  expect(net).toEqual({ Ann: 11667 + 18000, Ben: 1667 - 18000, Cat: -13334 });
  expect(p.members.find((m: { id: string }) => m.id === p.me).name).toBe("Ben");
  await expect(page.getByTestId("bill-item")).toHaveCount(4);
  await showPanel(page, "activity");
  await expect(page.getByText("Imported 4 bills from a file")).toBeVisible();
});

test("any other CSV: columns are guessed and can be changed; an Excel file is refused with a hint", async ({ page }) => {
  await open(page, "kitty.xlsx", "PK\u0003\u0004rest");
  await expect(page.getByTestId("import-error")).toContainText("Excel");
  await page.getByTestId("import-file").setInputFiles({ name: `Kitty ${uniq()}.csv`, mimeType: "text/csv",
    buffer: Buffer.from("When;Who;Purpose;Amount\n13/05/2026;Ann;Taxi;12,50\n14/05/2026;Ben;Food;30\nTotal;;;42,50\n") });
  await expect(page.getByTestId("import-columns")).toBeVisible();
  await expect(page.getByTestId("import-me")).toHaveCount(0); // "Who" alone isn't clear enough to guess
  await pickOption(page, "import-col-paidBy", "Who");
  await expect(page.getByTestId("import-summary")).toContainText("2 bills");
  await expect(page.getByTestId("import-summary")).toContainText("Ann, Ben");
  await pickOption(page, "import-currency", "EUR");
  await pickOption(page, "import-me", "Ann");
  await page.getByTestId("import-go").click();
  const p = await imported(page);
  expect(p.group.currency).toBe("EUR");
  expect(p.bills.map((b: { description: string; amount: number; date: string }) => [b.description, b.amount, b.date])).toEqual([["Food", 3000, "2026-05-14"], ["Taxi", 1250, "2026-05-13"]]);
});

test("a big file goes in packs; a pack that fails is tried again without doubles; cancelling removes the trip", async ({ page }) => {
  test.setTimeout(90_000);
  const lines = Array.from({ length: 240 }, (_, i) => `2026-05-16,Bill ${i},General,2.00,THB,1.00,-1.00`);
  const csv = `Date,Description,Category,Cost,Currency,Ann,Ben\n${lines.join("\n")}\n2026-05-19,Total balance,,,THB,240.00,-240.00\n`;
  let calls = 0;
  await page.route("**/api/groups/*/import", async (route) => {
    calls++;
    if (calls === 2) { // it arrives, but the answer is lost
      await route.fetch();
      return route.abort();
    }
    await route.fallback();
  });
  await open(page, `Big ${uniq()}.csv`, csv);
  await pickOption(page, "import-me", "Ann");
  await page.getByTestId("import-go").click();
  await expect(page.getByTestId("import-error")).toContainText("of 240");
  await page.getByTestId("import-go").click();
  const p = await imported(page);
  expect(p.bills).toHaveLength(240);
  expect(p.summary.total).toBe(48000);

  let gid = "";
  page.on("response", async (r) => { if (r.request().method() === "POST" && r.status() === 201 && /\/api\/groups$/.test(r.url())) gid = (await r.json()).group.id; });
  await page.unroute("**/api/groups/*/import");
  await page.route("**/api/groups/*/import", (route) => route.abort());
  await open(page, `Half ${uniq()}.csv`, csv);
  await pickOption(page, "import-me", "Ann");
  await page.getByTestId("import-go").click();
  await expect(page.getByTestId("import-error")).toContainText("Stopped after 0 of 240");
  const gone = page.waitForResponse((r) => r.request().method() === "DELETE");
  await page.getByTestId("import-cancel").click();
  await page.getByTestId("confirm-ok").click();
  expect((await gone).status()).toBe(204);
  await expect(page.getByTestId("import-dialog")).toHaveCount(0);
  expect(await page.evaluate((g) => fetch(`/api/groups/${g}`).then((r) => r.status), gid)).toBe(404);
});

test("an offline edit that lost to someone else's comes back in the form with what was typed", async ({ page, context }) => {
  await createGroup(page, `OffClash ${uniq()}`, ["Ann", "Ben"], "THB");
  await addEqualBill(page, "Taxi", "100", "Ann");
  await page.getByTestId("bill-item").click();
  await expect(page.getByTestId("bill-dialog")).toHaveAttribute("data-ready", "1");
  // Meanwhile, from another device: the amount changes. Then this one loses its connection and saves.
  const status = await page.evaluate(async () => {
    const root = `/api/groups/${location.pathname.split("/")[2]}`;
    const b = (await fetch(root).then((r) => r.json())).bills[0];
    const body = { description: b.description, amount: 26000, date: b.date, paidBy: b.paidBy, split: b.split };
    return (await fetch(`${root}/bills/${b.id}`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) })).status;
  });
  expect(status).toBe(200);
  await context.setOffline(true);
  await fill(page, "bill-description", "Night taxi");
  await page.getByTestId("bill-save").click();
  await expect(page.getByTestId("bill-queued")).toBeVisible();
  await context.setOffline(false);
  await expect(page.getByTestId("clash-note")).toBeVisible({ timeout: 60_000 });
  await expect(page.getByTestId("bill-dialog")).toHaveAttribute("data-ready", "1");
  await expect(field(page, "bill-description")).toHaveValue("Night taxi");
  await expect(field(page, "bill-amount")).toHaveValue("260.00");
  await saveBill(page);
  await expect(page.getByTestId("bill-item")).toContainText("Night taxi");
  await expect(page.getByTestId("bill-item")).toContainText("260");
});
