import { test, expect } from "./fixtures";
import { addEqualBill, createGroup, fill, openAddBill, openDetails, showPanel, uniq } from "./helpers";

// 0.12.16 (UX review): an empty bill marks every missing field (#9); the day average skips days to come (#6).

test("saving an empty bill marks the amount and the description, and focuses the amount", async ({ page }) => {
  await createGroup(page, `Empty ${uniq()}`, ["Ann", "Ben"]);
  await openAddBill(page);
  await page.getByTestId("bill-save").click();
  await expect(page.getByTestId("bill-amount")).toHaveJSProperty("error", true);
  await expect(page.getByTestId("bill-description")).toHaveJSProperty("error", true);
  await expect(page.getByTestId("bill-amount")).toBeFocused();
  // Only the description missing: only it is marked.
  await fill(page, "bill-amount", "50");
  await page.getByTestId("bill-save").click();
  await expect(page.getByTestId("bill-amount")).toHaveJSProperty("error", false);
  await expect(page.getByTestId("bill-description")).toHaveJSProperty("error", true);
  await expect(page.getByTestId("bill-description")).toBeFocused();
});

test("the per-day average and Per day agree, and leave out days still to come", async ({ page }) => {
  await createGroup(page, `Avg ${uniq()}`, ["Ann", "Ben"], "THB");
  const d = (offset: number) => new Date(Date.now() + offset * 86_400_000).toLocaleDateString("sv-SE");
  await openDetails(page);
  await fill(page, "edit-group-start", d(-1));
  await fill(page, "edit-group-end", d(5));
  await page.getByTestId("edit-group-save").click();
  await expect(page.getByTestId("trip-dates")).toBeVisible();
  await addEqualBill(page, "Hotel", "400", "Ann"); // dated today: day 2 of 7
  await showPanel(page, "summary");
  await expect(page.getByTestId("day-avg")).toContainText("฿200.00"); // 400 over 2 days, not 7
  await expect(page.getByTestId("stat-per-day")).toContainText("฿200.00");
  await expect(page.getByTestId("day-chart")).toHaveCount(1); // Trip stats no longer has a second one
});

test("a page load started while a dialog closes isn't cancelled by the dialog's own history step", async ({ page }) => {
  await createGroup(page, `Leave ${uniq()}`, ["Ann", "Ben"]);
  // Slow enough to still be loading when the closing animation ends (that's when history.back() used to come).
  await page.route("**/api/health", async (r) => {
    await new Promise((done) => setTimeout(done, 1500));
    await r.fulfill({ contentType: "text/html", body: "<h1>left</h1>" });
  });
  await page.getByTestId("share-link").click();
  await expect(page.getByTestId("share-dialog")).toHaveAttribute("data-ready", "1");
  await page.evaluate(() => {
    document.querySelector<HTMLElement & { close(): void }>("[data-testid=share-dialog]")!.close();
    setTimeout(() => location.assign("/api/health"), 50);
  });
  await expect(page).toHaveURL(/\/api\/health$/);
});
