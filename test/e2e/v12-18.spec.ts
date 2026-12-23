import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures";
import { addEqualBill, createGroup, fill, showPanel, uniq } from "./helpers";

// v0.12.18: compact trip header on phones, search only on longer trips, copy a trip.

const bills = (page: Page, gid: string, n: number) => page.evaluate(async ([g, count]) => {
  const send = async (method: string, path: string, body: unknown) => {
    const r = await fetch(`/api/groups/${g}${path}`, { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    if (!r.ok) throw new Error(`${path}: ${r.status}`);
  };
  const ids = (await fetch(`/api/groups/${g}`).then((r) => r.json())).members.map((m: { id: string }) => m.id);
  await send("PATCH", "", { budget: 2000000 });
  for (let i = 0; i < (count as number); i++)
    await send("POST", "/bills", { description: `Bill ${i}`, amount: 30000, date: "2026-12-20", category: i % 2 ? "food" : "transport", paidBy: ids[0], split: { mode: "equal", members: ids } });
}, [gid, n] as const);

test("phones: the first bill is on the first screen; search from 10 bills, or with /", async ({ page }) => {
  const gid = await createGroup(page, `Compact ${uniq()}`, ["Ann", "Ben", "Cat"], "THB");
  await bills(page, gid, 9);
  await page.reload();
  await expect(page.getByTestId("bill-item")).toHaveCount(9);
  await expect(page.getByTestId("bill-search")).toHaveCount(0);
  if ((page.viewportSize()?.width ?? 1280) < 960) {
    const box = (await page.getByTestId("bill-item").first().boundingBox())!;
    expect(box.y + box.height).toBeLessThan(page.viewportSize()!.height);
    // What I paid moved to Summary.
    await expect(page.locator(".hero-paid")).toBeHidden();
    await showPanel(page, "summary");
    await expect(page.locator(".hero-paid")).toBeVisible();
    await showPanel(page, "bills");
  }
  await page.keyboard.press("/");
  await expect(page.getByTestId("bill-search")).toBeVisible();
  await page.keyboard.type("Bill 3");
  await expect(page.getByTestId("bill-item")).toHaveCount(1);

  await bills(page, gid, 1);
  await page.reload();
  await expect(page.getByTestId("bill-item")).toHaveCount(10);
  await expect(page.getByTestId("bill-search")).toBeVisible();
});

test("copy trip: same people, no bills, opens the new trip", async ({ page }) => {
  const name = `Copy ${uniq()}`;
  const gid = await createGroup(page, name, ["Ann", "Ben"], "THB");
  await addEqualBill(page, "Dinner", "100", "Ann");
  await page.getByTestId("group-more").click();
  await page.getByTestId("group-settings").click();
  await expect(page.getByTestId("settings-dialog")).toHaveAttribute("data-ready", "1");
  await page.getByTestId("copy-trip").click();
  await expect(page.getByTestId("copy-dialog")).toHaveAttribute("data-ready", "1");
  await expect(page.getByTestId("copy-name").locator("input")).toHaveValue(`${name} (copy)`);
  await expect(page.getByTestId("copy-access")).toHaveCount(0); // nobody else has an email here
  await fill(page, "copy-name", "");
  await page.getByTestId("copy-create").click();
  await expect(page.getByTestId("copy-dialog")).toContainText("Give the trip a name");
  await fill(page, "copy-name", `${name} two`);
  await page.getByTestId("copy-create").click();
  await expect(page.getByTestId("group-title")).toHaveText(`${name} two`);
  await expect(page.getByTestId("bills-empty")).toBeVisible();
  const copy = new URL(page.url()).pathname.split("/").pop()!;
  expect(copy).not.toBe(gid);
  await showPanel(page, "members");
  await expect(page.locator(".panel-members")).toContainText("Ben");
  // Back returns to the trip it was copied from.
  await page.goBack();
  await expect(page.getByTestId("group-title")).toHaveText(name);
});

test("copy trip: letting the others in is a choice, off by default", async ({ page }) => {
  const gid = await createGroup(page, `CopyAll ${uniq()}`, ["Ann", "Ben"], "THB");
  const status = await page.evaluate(async ([g, email]) => {
    const ben = (await fetch(`/api/groups/${g}`).then((r) => r.json())).members[1].id;
    return (await fetch(`/api/groups/${g}/members/${ben}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email }) })).status;
  }, [gid, `ben-${uniq()}@example.com`] as const);
  expect(status).toBe(200);
  await page.reload();
  await page.getByTestId("group-more").click();
  await page.getByTestId("group-settings").click();
  await expect(page.getByTestId("settings-dialog")).toHaveAttribute("data-ready", "1");
  await page.getByTestId("copy-trip").click();
  await expect(page.getByTestId("copy-dialog")).toHaveAttribute("data-ready", "1");
  await expect(page.getByTestId("copy-access")).toHaveJSProperty("checked", false);
  await expect(page.getByTestId("copy-dialog")).toContainText("Ben will see it in their trips");
  await page.getByRole("button", { name: "Cancel" }).click();
  await expect(page.getByTestId("copy-dialog")).toHaveCount(0);
});
