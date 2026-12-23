import type { Page } from "@playwright/test";
import { contextAs, expect, test } from "./fixtures";
import { addEqualBill, createGroup, showPanel, uniq } from "./helpers";

// v0.12.17: confirm before joining as someone, errors in the page's language, UI polish (UX review #7, #8, #10–#15).
const remote = !/^https?:\/\/(localhost|127\.0\.0\.1)(:|\/|$)/.test(process.env.TARGET_URL ?? "http://localhost:8787");

async function confirm(page: Page, button: "confirm-ok" | "confirm-cancel") {
  await expect(page.getByTestId("confirm-dialog")).toHaveAttribute("data-ready", "1");
  await page.getByTestId(button).click();
  await expect(page.getByTestId("confirm-dialog")).toHaveCount(0);
}

test("joining asks first: Cancel links nobody, yes opens the trip", async ({ page, browser, baseURL }) => {
  test.skip(remote, "needs a second identity: local only");
  const name = `Confirm ${uniq()}`;
  const gid = await createGroup(page, name, ["Ann", "Ben"]);
  await showPanel(page, "members");
  const section = page.getByTestId("invite-section");
  await expect(section).toHaveAttribute("data-ready", "1");
  await section.getByTestId("invite-create").click();
  const path = new URL((await section.getByTestId("invite-url").textContent())!.trim()).pathname;

  const ctx = await contextAs(browser, baseURL!, `ben-${uniq()}@example.com`);
  const ben = await ctx.newPage();
  let joins = 0;
  ben.on("request", (r) => { if (r.method() === "POST" && r.url().includes("/join/")) joins++; });
  await ben.goto(path);
  await ben.getByTestId("join-member-Ben").click();
  await expect(ben.getByTestId("confirm-dialog")).toContainText("Join as Ben?");
  await expect(ben.getByTestId("confirm-dialog")).toContainText(name);
  await confirm(ben, "confirm-cancel");
  expect(joins).toBe(0);
  await expect(ben.getByTestId("join-view")).toBeVisible();

  await ben.getByTestId("join-member-Ben").click();
  await confirm(ben, "confirm-ok");
  await expect(ben).toHaveURL(new RegExp(`/g/${gid}$`));
  await expect(ben.getByTestId("group-title")).toHaveText(name);
  await ctx.close();
});

test("a trip nobody is linked to asks before you pick yourself", async ({ page }) => {
  const gid = await createGroup(page, `Claim ${uniq()}`, ["Ann", "Ben"]);
  await page.route(`**/api/groups/${gid}/full*`, (r) =>
    r.fulfill({ status: 403, json: { error: { code: "claim_required", message: "pick who you are", members: [{ id: "m1", name: "Ann" }] } } }));
  let claims = 0;
  await page.route(`**/api/groups/${gid}/me`, (r) => { claims++; return r.fulfill({ json: { me: "m1" } }); });
  await page.goto(`/g/${gid}`);
  await page.getByTestId("claim-Ann").click();
  await confirm(page, "confirm-cancel");
  expect(claims).toBe(0);
  await page.getByTestId("claim-Ann").click();
  await confirm(page, "confirm-ok");
  await expect.poll(() => claims).toBe(1);
});

test("a refused change is explained in Thai on the Thai page", async ({ page }) => {
  await createGroup(page, `Thai ${uniq()}`, ["Ann", "Ben"]);
  await addEqualBill(page, "Tea", "100", "Ann");
  await page.evaluate(() => localStorage.setItem("share.lang", "th"));
  await page.reload();
  await expect(page.getByTestId("bill-item")).toHaveCount(1); // showPanel looks for the tabs only once
  await showPanel(page, "members");
  await page.getByTestId("remove-member-Ben").click();
  await confirm(page, "confirm-ok");
  await expect(page.locator("#snackbar")).toContainText("คนนี้ยังอยู่ในบิล");
});

test("an empty trip says \"No bills yet\" once; long bill names keep their amount in the stats", async ({ page }) => {
  await createGroup(page, `Polish ${uniq()}`, ["Ann", "Ben"], "THB");
  await expect(page.getByTestId("bills-empty")).toBeVisible();
  await expect(page.getByText(/No bills yet/).filter({ visible: true })).toHaveCount(1);

  await addEqualBill(page, "Seafood dinner by the beach with everyone", "1234.50", "Ann");
  await showPanel(page, "summary");
  const value = page.getByTestId("stat-biggest").locator(".md-typescale-title-medium");
  await expect(value).toContainText("1,234.50");
  expect(await value.evaluate((el) => el.scrollWidth <= el.clientWidth && getComputedStyle(el).textOverflow !== "ellipsis")).toBe(true);
});

test("home: trip name and currency boxes line up; the language button's name starts with its text", async ({ page }) => {
  await page.goto("/");
  const y = async (id: string) => (await page.getByTestId(id).filter({ visible: true }).first().boundingBox())!;
  const [name, cur] = [await y("group-name"), await y("group-currency")];
  if (cur.x > name.x + 10) expect(Math.abs(name.y - cur.y)).toBeLessThanOrEqual(1);
  else expect(Math.abs(name.x - cur.x)).toBeLessThanOrEqual(1);
  await expect(page.getByRole("button", { name: /^ภาษาไทย/ })).toBeVisible();
});

test("the ⋮ menu offers keyboard shortcuts only on wider screens", async ({ page }) => {
  await createGroup(page, `Menu ${uniq()}`, ["Ann", "Ben"]);
  await page.getByTestId("group-more").click();
  await expect(page.getByTestId("trip-details")).toBeVisible();
  await expect(page.getByTestId("shortcuts-help")).toHaveCount(page.viewportSize()!.width >= 600 ? 1 : 0);
});

test("home: Sign out with unsent changes asks first, even when no trip was opened", async ({ page }) => {
  await page.goto("/");
  await page.evaluate(() => localStorage.setItem("share.outbox:none", "[{}]"));
  await page.reload();
  await page.getByTestId("sign-out").click();
  await confirm(page, "confirm-cancel");
  await expect(page).toHaveURL(/\/$/);
  expect(await page.evaluate(() => localStorage.getItem("share.outbox:none"))).toBe("[{}]");
});

test("home: a tap on a trip still opens it when the fresh list arrives mid-tap", async ({ page }) => {
  const name = `Tap ${uniq()}`;
  const gid = await createGroup(page, name, ["Ann", "Ben"]);
  await page.getByTestId("nav-home").click();
  const row = page.getByTestId("trip-mine").filter({ hasText: name });
  await expect(row).toBeVisible();
  await row.click();
  await addEqualBill(page, "Tea", "100", "Ann"); // changes what home shows for this trip

  let release = () => {};
  const held = new Promise<void>((r) => { release = r; });
  await page.route("**/api/me/overview", async (r) => { await held; await r.continue(); });
  await page.getByTestId("nav-home").click();
  await expect(row).toBeVisible();
  const box = (await row.boundingBox())!;
  await page.mouse.move(box.x + 90, box.y + box.height / 2);
  await page.mouse.down();
  const answer = page.waitForResponse("**/api/me/overview");
  release();
  await (await answer).finished();
  await page.waitForTimeout(300); // the swap would come now
  await page.mouse.up();
  await expect(page).toHaveURL(new RegExp(`/g/${gid}$`));
});
