import type { Browser, Page } from "@playwright/test";
import { contextAs, expect, test } from "./fixtures";
import { addEqualBill, createGroup, field, fill, saveBill, uniq } from "./helpers";

// Several people with the trip open on their own screens, all adding bills in the same moment.

const remote = !/^https?:\/\/(localhost|127\.0\.0\.1)(:|\/|$)/.test(process.env.TARGET_URL ?? "http://localhost:8787");

/** A trip with these people, each linked to an email; `page` is the first. Returns a signed-in screen per other person. */
async function together(page: Page, browser: Browser, baseURL: string, names: string[]) {
  const gid = await createGroup(page, `Many ${uniq()}`, names, "THB");
  const mails = names.map((n) => `${n.toLowerCase()}-${uniq()}@example.com`);
  await page.evaluate(async ([g, mail]) => {
    const ids = (await fetch(`/api/groups/${g}`).then((r) => r.json())).members.map((m: { id: string }) => m.id);
    for (let i = 1; i < ids.length; i++)
      await fetch(`/api/groups/${g}/members/${ids[i]}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email: mail[i] }) });
  }, [gid, mails] as const);
  await page.reload();
  const ctxs = await Promise.all(mails.slice(1).map((m) => contextAs(browser, baseURL, m)));
  const others = await Promise.all(ctxs.map((c) => c.newPage()));
  return { gid, others, close: () => Promise.all(ctxs.map((c) => c.close())) };
}

test("four people add bills together; every screen ends up with all of them and the same total", async ({ page, browser, baseURL }) => {
  test.skip(remote, "needs several identities (local only)");
  test.setTimeout(120_000);
  const names = ["Ann", "Ben", "Cat", "Dan"];
  const { gid, others, close } = await together(page, browser, baseURL!, names);
  const screens: Page[] = [page, ...others];
  await Promise.all(screens.slice(1).map((p) => p.goto(`/g/${gid}`)));

  await Promise.all(screens.map(async (p, i) => {
    for (const k of [1, 2, 3]) await addEqualBill(p, `${names[i]} ${k}`, String(100 * (i + 1)), names[i]);
  }));

  // Nobody reloads: each screen picks up the others' bills by itself (it looks every 15 s).
  for (const p of screens) {
    await expect(p.getByTestId("bill-item")).toHaveCount(12, { timeout: 40_000 });
    for (const n of names) for (const k of [1, 2, 3]) await expect(p.getByTestId("bill-item").filter({ hasText: `${n} ${k}` })).toHaveCount(1);
  }
  const server = await page.evaluate((g) => fetch(`/api/groups/${g}/full`).then((r) => r.json()), gid);
  expect(server.summary.total).toBe(3 * (100 + 200 + 300 + 400) * 100);
  await close();
});

test("two people edit the same bill: the second one's typing is kept and laid over the first one's change", async ({ page, browser, baseURL }) => {
  test.skip(remote, "needs several identities (local only)");
  test.setTimeout(120_000);
  const { gid, others: [ben], close } = await together(page, browser, baseURL!, ["Ann", "Ben"]);
  await addEqualBill(page, "Dinner", "100", "Ann");
  await ben.goto(`/g/${gid}`);
  const ready = (p: Page) => expect(p.getByTestId("bill-dialog")).toHaveAttribute("data-ready", "1");
  const row = page.getByTestId("bill-item");
  const openBoth = async () => {
    for (const p of [page, ben]) {
      await p.getByTestId("bill-item").click();
      await ready(p);
    }
  };
  await openBoth();
  await fill(ben, "bill-amount", "250");
  await saveBill(ben);

  // Different fields: both changes are in the form; saving keeps both.
  await fill(page, "bill-description", "Late dinner");
  await page.getByTestId("bill-save").click();
  await expect(page.getByTestId("clash-note")).toContainText("Someone else changed this bill");
  await ready(page);
  await expect(page.getByTestId("clash-note").locator("li")).toHaveCount(0);
  await expect(field(page, "bill-description")).toHaveValue("Late dinner");
  await expect(field(page, "bill-amount")).toHaveValue("250.00");
  await saveBill(page);
  await expect(row).toContainText("Late dinner");
  await expect(row).toContainText("250");

  // The same field: mine is filled in, theirs is shown; leaving asks first and keeps theirs.
  await expect(ben.getByTestId("bill-item")).toContainText("Late dinner", { timeout: 40_000 });
  await openBoth();
  await fill(ben, "bill-amount", "260");
  await saveBill(ben);
  await fill(page, "bill-amount", "300");
  await page.getByTestId("bill-save").click();
  await expect(page.getByTestId("clash-amount")).toContainText("260");
  await ready(page);
  await expect(field(page, "bill-amount")).toHaveValue("300.00");
  await page.getByTestId("bill-cancel").click();
  await page.getByTestId("confirm-ok").click();
  await expect(page.getByTestId("bill-dialog")).toHaveCount(0);
  await expect(row).toContainText("260");

  // Deleted by the other one while this one is editing: mine can come back as a new bill.
  await row.click();
  await ready(page);
  await ben.evaluate(async (g) => {
    const b = (await fetch(`/api/groups/${g}`).then((r) => r.json())).bills[0];
    await fetch(`/api/groups/${g}/bills/${b.id}`, { method: "DELETE" });
  }, gid);
  await fill(page, "bill-amount", "320");
  await saveBill(page);
  await expect(page.locator(".snackbar")).toContainText("Someone else just deleted “Late dinner”");
  await expect(row).toHaveCount(0);
  await page.locator(".snackbar").getByRole("button", { name: "Add again" }).click();
  await ready(page);
  await saveBill(page);
  await expect(row).toContainText("320");
  await close();
});

test("editing your own bill twice in a row is never mistaken for someone else's change", async ({ page }) => {
  await createGroup(page, `Twice ${uniq()}`, ["Ann", "Ben"], "THB");
  await addEqualBill(page, "Lunch", "100", "Ann");
  // The refresh after each save is held back, so the row still is the page's own copy when it's opened again.
  await page.route("**/full?since=*", async (route) => { await new Promise((r) => setTimeout(r, 1500)); await route.continue(); });
  for (const amount of ["200", "300", "400"]) {
    const saved = page.waitForResponse((r) => r.request().method() === "PUT");
    await page.getByTestId("bill-item").click();
    await expect(page.getByTestId("bill-dialog")).toHaveAttribute("data-ready", "1");
    await fill(page, "bill-amount", amount);
    await saveBill(page);
    expect((await saved).status()).toBe(200);
  }
  await expect(page.getByTestId("bill-item")).toContainText("400");
});
