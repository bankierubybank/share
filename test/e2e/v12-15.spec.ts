import { test, expect } from "./fixtures";
import { addEqualBill, createGroup, fill, openAddBill, openDetails, uniq } from "./helpers";
import type { Page } from "@playwright/test";

// 0.12.15 (UX review): typed work isn't lost (#1, #4), Back closes a dialog first (#2), Share offers an invite (#3).

const discard = (page: Page) => page.getByTestId("confirm-dialog");
/** "Keep editing": the dialog under it takes input again once the question is gone, and Back is the dialog's again. */
async function keepEditing(page: Page) {
  await page.getByTestId("confirm-cancel").click();
  await expect(discard(page)).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => (history.state as { overlay?: number } | null)?.overlay ?? 0)).toBeGreaterThan(0);
}

test("a half-typed bill asks before it's thrown away; an untouched one just closes", async ({ page }) => {
  await createGroup(page, `Keep ${uniq()}`, ["Ann", "Ben"]);
  await openAddBill(page);
  await page.getByTestId("bill-cancel").click();
  await expect(page.getByTestId("bill-dialog")).toHaveCount(0);
  await expect(discard(page)).toHaveCount(0);

  await openAddBill(page);
  await fill(page, "bill-amount", "120");
  await fill(page, "bill-description", "Taxi");
  for (const close of [() => page.getByTestId("bill-cancel").click(), () => page.keyboard.press("Escape")]) {
    await close();
    await expect(discard(page)).toHaveAttribute("data-ready", "1");
    await keepEditing(page);
    await expect(page.getByTestId("bill-description").locator("input")).toHaveValue("Taxi");
  }
  await page.getByTestId("bill-cancel").click();
  await page.getByTestId("confirm-ok").click();
  await expect(page.getByTestId("bill-dialog")).toHaveCount(0);
  await expect(page.getByTestId("bill-item")).toHaveCount(0);
});

test("editing a bill and changing nothing closes without asking", async ({ page }) => {
  await createGroup(page, `Same ${uniq()}`, ["Ann", "Ben"]);
  await addEqualBill(page, "Lunch", "100", "Ann");
  await page.getByTestId("bill-item").filter({ hasText: "Lunch" }).first().click();
  await expect(page.getByTestId("bill-dialog")).toHaveAttribute("data-ready", "1");
  await page.getByTestId("bill-cancel").click();
  await expect(page.getByTestId("bill-dialog")).toHaveCount(0);
  await expect(discard(page)).toHaveCount(0);
});

test("Back closes the bill dialog, not the trip", async ({ page }) => {
  await page.goto("/");
  await createGroup(page, `Back ${uniq()}`, ["Ann", "Ben"]);
  const trip = page.url();
  await openAddBill(page);
  await page.goBack();
  await expect(page.getByTestId("bill-dialog")).toHaveCount(0);
  expect(page.url()).toBe(trip);

  await openAddBill(page);
  await fill(page, "bill-description", "Fuel");
  await page.goBack();
  await expect(discard(page)).toHaveAttribute("data-ready", "1");
  await keepEditing(page);
  await expect(page.getByTestId("bill-description").locator("input")).toHaveValue("Fuel");
  expect(page.url()).toBe(trip);
  await page.goBack(); // asks again: Back still belongs to the dialog
  await page.getByTestId("confirm-ok").click();
  await expect(page.getByTestId("bill-dialog")).toHaveCount(0);
  expect(page.url()).toBe(trip);

  await page.goBack(); // now it leaves the trip
  await expect(page.getByTestId("trip-search").or(page.getByTestId("group-name")).first()).toBeVisible();
});

test("Save still works and the trip's history stays one step per page", async ({ page }) => {
  await createGroup(page, `Hist ${uniq()}`, ["Ann", "Ben"]);
  const trip = page.url();
  await addEqualBill(page, "Water", "40", "Ann");
  await addEqualBill(page, "Bread", "60", "Ben");
  expect(page.url()).toBe(trip);
  await page.goBack();
  await expect(page).not.toHaveURL(trip);
});

test("trip details have their own dialog; Settings no longer drops typed changes", async ({ page }) => {
  await createGroup(page, `Det ${uniq()}`, ["Ann", "Ben"], "THB");
  await openDetails(page);
  await fill(page, "edit-group-name", "Renamed");
  await page.keyboard.press("Escape");
  await expect(discard(page)).toHaveAttribute("data-ready", "1");
  await keepEditing(page);
  await fill(page, "edit-group-budget", "900");
  await page.getByTestId("edit-group-save").click();
  await expect(page.getByTestId("group-title")).toHaveText("Renamed");
  await expect(page.getByTestId("budget-text")).toContainText("฿900.00");

  await page.getByTestId("group-more").click();
  await page.getByTestId("group-settings").click();
  await expect(page.getByTestId("settings-dialog")).toHaveAttribute("data-ready", "1");
  await expect(page.getByTestId("settings-dialog").getByTestId("edit-group-name")).toHaveCount(0);
  await expect(page.getByTestId("settings-details-summary")).toContainText("THB");
  await page.getByTestId("settings-details").click();
  await expect(page.getByTestId("details-dialog")).toHaveAttribute("data-ready", "1");
  await expect(page.getByTestId("edit-group-name").locator("input")).toHaveValue("Renamed");
});

test("Share offers an invite link for new people and the trip link for the others", async ({ page }) => {
  await page.addInitScript(() => {
    const w = window as unknown as { shared: ShareData[] };
    w.shared = [];
    (navigator as Navigator & { share: unknown }).share = async (d: ShareData) => { w.shared.push(d); };
  });
  await createGroup(page, `Share ${uniq()}`, ["Ann", "Ben"]);
  await page.getByTestId("share-link").click();
  await expect(page.getByTestId("share-dialog")).toHaveAttribute("data-ready", "1");
  await page.getByTestId("share-invite-create").click();
  await expect(page.getByTestId("share-invite-url")).toContainText("/join/");
  await page.getByTestId("share-invite").click();
  await expect(page.getByTestId("share-dialog")).toHaveCount(0);
  const shared = () => page.evaluate(() => (window as unknown as { shared: ShareData[] }).shared.map((s) => s.url ?? ""));
  await expect.poll(async () => (await shared())[0]).toContain("/join/");

  // The People tab knows the link now; a second Share reuses it instead of replacing it.
  await page.getByTestId("share-link").click();
  await expect(page.getByTestId("share-invite")).toBeVisible();
  await page.getByTestId("share-trip-link").click();
  await expect.poll(async () => (await shared())[1]).toMatch(/\/g\/[A-Za-z0-9_-]{22}$/);

  await expect(page.getByTestId("share-dialog")).toHaveCount(0);
  // After a reload the token is gone: making another link says it replaces the old one.
  await page.reload();
  await page.getByTestId("share-link").click();
  await expect(page.getByTestId("share-invite-replaces")).toBeVisible();
});
