import { test, expect } from "./fixtures";
import { addEqualBill, createGroup, uniq } from "./helpers";
import type { Page } from "@playwright/test";

// 0.12.11 (ISSUES #52): Sign out wipes this browser's copies of my trips; another person signing in here does too;
// a save reloads only what changed.
const remote = !/^https?:\/\/(localhost|127\.0\.0\.1)(:|\/|$)/.test(process.env.TARGET_URL ?? "http://localhost:8787");

const shareKeys = (page: Page) =>
  page.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith("share.")).sort());

/** The Access logout page is never really opened (it would end the test's session): answered here instead. */
async function catchLogout(page: Page) {
  const hits: string[] = [];
  await page.route("**/cdn-cgi/access/logout", (route) => {
    hits.push(route.request().url());
    return route.fulfill({ status: 200, contentType: "text/html", body: "<p data-testid=logged-out>bye</p>" });
  });
  return hits;
}

test("sign out from home: copies of my trips are gone, preferences stay, then the Access logout", async ({ page }) => {
  const name = `Out ${uniq()}`;
  await createGroup(page, name, ["Ann", "Ben"]);
  await addEqualBill(page, "Taxi", "300", "Ann");
  await page.evaluate(() => localStorage.setItem("share.theme", "dark"));
  await page.goto("/");
  await expect(page.getByTestId("recent-groups")).toContainText(name);
  const before = await shareKeys(page);
  expect(before).toContain("share.recentGroups");
  expect(before.some((k) => k.startsWith("share.page:"))).toBe(true);

  const hits = await catchLogout(page);
  await page.getByTestId("sign-out").click();
  await expect(page.getByTestId("logged-out")).toBeVisible();
  expect(hits).toHaveLength(1);
  const after = await shareKeys(page);
  expect(after.filter((k) => !["share.theme", "share.lang", "share.lastCurrency", "share.tripSort", "share.tipsDismissed", "share.pollMs"].includes(k))).toEqual([]);
  expect(after).toContain("share.theme");
});

// 0.12.15: on iPhone the Add bill button sat above the ⋮ menu and caught the tap on "Sign out" (menu one item longer).
test("sign out from the trip menu asks first when changes made offline haven't been sent", async ({ page }) => {
  await createGroup(page, `Unsent ${uniq()}`, ["Ann", "Ben"]);
  const gid = new URL(page.url()).pathname.split("/").pop()!;
  await page.evaluate((g) => localStorage.setItem(`share.outbox:${g}`, JSON.stringify([{ ref: "x" }, { ref: "y" }])), gid);
  const hits = await catchLogout(page);

  await page.getByTestId("group-more").click();
  await page.getByTestId("menu-sign-out").click();
  const dialog = page.getByTestId("confirm-dialog");
  await expect(dialog).toHaveAttribute("data-ready", "1");
  await expect(dialog).toContainText("2 changes not sent yet");
  await page.getByTestId("confirm-cancel").click();
  await expect(dialog).toHaveCount(0);
  expect(hits).toHaveLength(0);
  expect(await shareKeys(page)).toContain(`share.outbox:${gid}`);

  await page.getByTestId("group-more").click();
  await page.getByTestId("menu-sign-out").click();
  await expect(dialog).toHaveAttribute("data-ready", "1");
  await page.getByTestId("confirm-ok").click();
  await expect(page.getByTestId("logged-out")).toBeVisible();
  expect(await shareKeys(page)).not.toContain(`share.outbox:${gid}`);
});

test("another person signs in on this browser: the last person's trips vanish from home", async ({ browser, baseURL }) => {
  test.skip(remote, "needs two identities (dev header); prod has one service token");
  const ann = `ann-${uniq()}@x.io`;
  let who = ann;
  const ctx = await browser.newContext({ baseURL });
  const origin = new URL(baseURL!).origin;
  await ctx.route((url) => url.protocol.startsWith("http") && url.origin === origin,
    (route) => route.continue({ headers: { ...route.request().headers(), "cf-access-authenticated-user-email": who } }));
  const page = await ctx.newPage();
  const name = `Ann's ${uniq()}`;
  let gid = "";
  try {
    await createGroup(page, name, ["Ann", "Ben"]);
    gid = new URL(page.url()).pathname.split("/").pop()!;
    await page.goto("/");
    await expect(page.getByTestId("recent-groups")).toContainText(name);
    expect(await page.evaluate(() => localStorage.getItem("share.who"))).toMatch(/^[0-9a-f]{16}$/);

    who = `bob-${uniq()}@x.io`;
    await page.reload();
    await expect(page.getByTestId("recent-groups")).toHaveCount(0);
    await expect(page.locator("body")).not.toContainText(name);
    expect((await shareKeys(page)).filter((k) => k.includes(gid))).toEqual([]);
  } finally {
    // ctx.request doesn't go through ctx.route (ISSUES #42): the identity header goes in explicitly.
    if (gid) await ctx.request.delete(`/api/groups/${gid}?forever=1`, { headers: { "cf-access-authenticated-user-email": ann } }).catch(() => undefined);
    await ctx.close();
  }
});

test("a save reloads only what changed (…/full?since=), and the totals still add up", async ({ page }) => {
  await createGroup(page, `Delta ${uniq()}`, ["Ann", "Ben"]);
  await addEqualBill(page, "Lunch", "400", "Ann");
  const loads: string[] = [];
  page.on("request", (r) => { if (/\/api\/groups\/[^/]+\/full/.test(r.url())) loads.push(new URL(r.url()).search); });
  await addEqualBill(page, "Dinner", "600", "Ben");
  await expect.poll(() => loads.some((s) => s.startsWith("?since="))).toBe(true);
  await expect(page.getByTestId("bill-item").filter({ hasText: "Dinner" })).toHaveCount(1);
  await expect(page.getByTestId("bill-item").filter({ hasText: "Lunch" })).toHaveCount(1);
  await expect(page.getByTestId("total-spent").filter({ visible: true }).first()).toContainText("1,000");
});
