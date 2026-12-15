import { test, expect } from "./fixtures";
import { createGroup, fill, openAddBill, pickOption, saveBill, uniq } from "./helpers";

// 0.12.13 (UI review #4, #11): the selected split stays in view, and the bill dialog uses a laptop's height.

test("editing an itemized bill shows its selected split chip", async ({ page }) => {
  await createGroup(page, `Chip ${uniq()}`, ["Ann", "Ben"]);
  await openAddBill(page);
  await fill(page, "bill-description", "Menu");
  await pickOption(page, "bill-paid-by", "Ann");
  await page.getByTestId("mode-itemized").click();
  await fill(page, "item-desc-0", "Soup");
  await fill(page, "item-amount-0", "100");
  await saveBill(page);

  await page.getByTestId("bill-item").filter({ hasText: "Menu" }).first().click();
  await expect(page.getByTestId("bill-dialog")).toHaveAttribute("data-ready", "1");
  await expect(page.getByTestId("mode-itemized")).toHaveAttribute("selected", "");
  await expect.poll(() => page.getByTestId("mode-chips").evaluate((row) => {
    const r = row.getBoundingClientRect();
    const c = row.querySelector('[data-testid="mode-itemized"]')!.getBoundingClientRect();
    return c.left >= r.left - 1 && c.right <= r.right + 1;
  })).toBe(true);
});

test("bill dialog is taller than Material's 560px on a laptop and fits the window", async ({ page, isMobile }) => {
  test.skip(isMobile, "phones: full-screen dialog");
  await createGroup(page, `Tall ${uniq()}`, ["Ann", "Ben", "Cat", "Dan"]);
  for (const height of [800, 600]) {
    await page.setViewportSize({ width: 1280, height });
    await openAddBill(page);
    const box = await page.getByTestId("bill-dialog").evaluate((d) => {
      const r = d.shadowRoot!.querySelector("dialog")!.getBoundingClientRect(); // the host has no box of its own
      return { top: r.top, bottom: r.bottom, height: r.height };
    });
    expect(box.top).toBeGreaterThanOrEqual(0);
    expect(box.bottom).toBeLessThanOrEqual(height);
    if (height === 800) expect(box.height).toBeGreaterThan(600);
    await expect(page.getByTestId("bill-save")).toBeInViewport();
    await page.getByTestId("bill-cancel").click();
    await expect(page.getByTestId("bill-dialog")).toHaveCount(0);
  }
});
