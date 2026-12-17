import { test, expect } from "./fixtures";
import { addEqualBill, createGroup, showPanel, uniq } from "./helpers";

// 0.12.14 (UI review #15): who did it is a name, not a sign-in email.
const remote = !/^https?:\/\/(localhost|127\.0\.0\.1)(:|\/|$)/.test(process.env.TARGET_URL ?? "http://localhost:8787");

test("history and 'Added by' show the person's name, not their email", async ({ page }) => {
  test.skip(remote, "needs an email identity (dev identity); prod tests sign in with a service token");
  const email = "dev@example.com"; // the default dev identity: linked to the first person
  await createGroup(page, `Who ${uniq()}`, ["Ann", "Ben"]);
  await addEqualBill(page, "Lunch", "100", "Ann");

  await page.getByTestId("bill-item").filter({ hasText: "Lunch" }).first().click();
  await expect(page.getByTestId("bill-dialog")).toHaveAttribute("data-ready", "1");
  await expect(page.getByTestId("bill-created-by")).toContainText("Ann");
  await expect(page.getByTestId("bill-created-by")).not.toContainText(email);
  await page.getByTestId("bill-cancel").click();

  await showPanel(page, "activity");
  await expect(page.getByTestId("activity-item").filter({ hasText: "Lunch" }).first()).toContainText("Ann · ");
  await expect(page.getByTestId("activity-list")).not.toContainText(email);
});
