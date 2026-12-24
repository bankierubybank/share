import type { Browser, Page } from "@playwright/test";
import { contextAs, expect, test } from "./fixtures";
import { addEqualBill, createGroup, fill, saveBill, uniq } from "./helpers";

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

test("two people edit the same bill: the second is told, sees the first one's change, and can edit again", async ({ page, browser, baseURL }) => {
  test.skip(remote, "needs several identities (local only)");
  test.setTimeout(90_000);
  const { gid, others: [ben], close } = await together(page, browser, baseURL!, ["Ann", "Ben"]);
  await addEqualBill(page, "Dinner", "100", "Ann");
  await ben.goto(`/g/${gid}`);
  const ready = (p: Page) => expect(p.getByTestId("bill-dialog")).toHaveAttribute("data-ready", "1");
  for (const p of [page, ben]) {
    await p.getByTestId("bill-item").click();
    await ready(p);
  }
  await fill(ben, "bill-amount", "250");
  await saveBill(ben);
  await expect(ben.getByTestId("bill-item")).not.toHaveAttribute("data-saving", "1");
  await expect(ben.getByTestId("bill-item")).toContainText("250");

  await fill(page, "bill-description", "Late dinner");
  await saveBill(page);
  await expect(page.locator(".snackbar")).toContainText("Someone else just changed “Late dinner”");
  await expect(page.getByTestId("bill-item")).toContainText("Dinner");
  await expect(page.getByTestId("bill-item")).toContainText("250");
  await page.locator(".snackbar").getByRole("button", { name: "Edit" }).click();
  await ready(page);
  await fill(page, "bill-description", "Late dinner");
  await saveBill(page);
  await expect(page.getByTestId("bill-item")).toContainText("Late dinner");
  await expect(page.getByTestId("bill-item")).toContainText("250");

  // Deleted by the other one while this one is editing.
  await expect(page.getByTestId("bill-item")).not.toHaveAttribute("data-saving", "1");
  await page.getByTestId("bill-item").click();
  await ready(page);
  await ben.evaluate(async (g) => {
    const b = (await fetch(`/api/groups/${g}`).then((r) => r.json())).bills[0];
    await fetch(`/api/groups/${g}/bills/${b.id}`, { method: "DELETE" });
  }, gid);
  await fill(page, "bill-amount", "300");
  await saveBill(page);
  await expect(page.locator(".snackbar")).toContainText("Someone else just deleted “Late dinner”");
  await expect(page.getByTestId("bill-item")).toHaveCount(0);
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
