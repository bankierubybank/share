import { contextAs, expect, test } from "./fixtures";
import { addEqualBill, createGroup, saveBill, settleButton, showPanel, uniq } from "./helpers";

// v0.12.19: "Received" on payments; sort as an icon; Remind caption; a colour per person.

const remote = !/^https?:\/\/(localhost|127\.0\.0\.1)(:|\/|$)/.test(process.env.TARGET_URL ?? "http://localhost:8787");

test("received: recorded by the receiver = confirmed; undo asks again in the header; one tap confirms", async ({ page }) => {
  await createGroup(page, `Recv ${uniq()}`, ["Ann", "Ben"], "THB"); // I'm Ann
  await addEqualBill(page, "Dinner", "100", "Ann");
  await (await settleButton(page)).click();
  await expect(page.getByTestId("bill-dialog")).toHaveAttribute("data-ready", "1");
  await saveBill(page);
  await expect(page.getByTestId("my-net")).toHaveText("You're all settled up");
  await showPanel(page, "bills");
  const row = page.getByTestId("bill-item").filter({ hasText: "Payment" });
  await expect(row).toContainText("Received");
  await expect(page.getByTestId("hero-received")).toHaveCount(0);

  await expect(row).not.toHaveAttribute("data-saving", "1");
  await row.click();
  await expect(page.getByTestId("bill-dialog")).toHaveAttribute("data-ready", "1");
  await expect(page.getByTestId("received-box")).toContainText("Ann confirmed it arrived");
  await page.getByTestId("received-undo").click();
  await expect(page.getByTestId("received-yes")).toBeVisible();
  await page.getByTestId("bill-cancel").click();
  await expect(page.getByTestId("bill-dialog")).toHaveCount(0);

  await expect(row).toContainText("Not confirmed yet");
  await expect(page.getByTestId("hero-received")).toContainText(/Ben paid you .*50\.00\. Did it arrive\?/);
  await page.getByTestId("hero-received-yes").click();
  await expect(page.getByTestId("hero-received")).toHaveCount(0);
  await expect(row).toContainText("Received");
  await expect(page.getByTestId("my-net")).toHaveText("You're all settled up");
});

test("received: the payer waits, the person paid is asked", async ({ page, browser, baseURL }) => {
  test.skip(remote, "needs a second identity (local only)");
  const gid = await createGroup(page, `Wait ${uniq()}`, ["Ann", "Ben"], "THB");
  const email = `ben-${uniq()}@example.com`;
  await page.evaluate(async ([g, ben]) => {
    const send = (method: string, path: string, body: unknown) => fetch(`/api/groups/${g}${path}`, { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    const ids = (await fetch(`/api/groups/${g}`).then((r) => r.json())).members.map((m: { id: string }) => m.id);
    await send("PATCH", `/members/${ids[1]}`, { email: ben });
    await send("POST", "/bills", { kind: "payment", description: "Payment", amount: 5000, paidBy: ids[0], date: "2026-12-24", split: { mode: "equal", members: [ids[1]] } });
  }, [gid, email] as const);
  await page.reload();
  await expect(page.getByTestId("hero-received")).toHaveCount(0);
  await page.getByTestId("bill-item").click();
  await expect(page.getByTestId("bill-dialog")).toHaveAttribute("data-ready", "1");
  await expect(page.getByTestId("received-box")).toHaveText(/Waiting for Ben to confirm it arrived/);
  await expect(page.getByTestId("received-yes")).toHaveCount(0);

  const ctx = await contextAs(browser, baseURL!, email);
  const ben = await ctx.newPage();
  await ben.goto(`/g/${gid}`);
  await ben.getByTestId("hero-received-yes").click();
  await expect(ben.getByTestId("bill-item")).toContainText("Received");
  await ctx.close();
  await page.getByTestId("bill-cancel").click();
  await page.reload();
  await expect(page.getByTestId("bill-item")).toContainText("Received");
});

test("Remind says what it does; people have their own colour", async ({ page }) => {
  await createGroup(page, `Look ${uniq()}`, ["Ann", "Bank", "Ben"], "THB");
  await addEqualBill(page, "Dinner", "90", "Ann");
  await expect(page.getByTestId("hero-remind").first()).toHaveText(/Remind/);
  await showPanel(page, "members");
  const colour = (name: string) => page.getByTestId("member-item").filter({ hasText: name }).locator(".avatar").evaluate((e) => getComputedStyle(e).backgroundColor);
  expect(await colour("Bank")).not.toBe(await colour("Ben"));
});

test("home: sort is an icon on the same line as search", async ({ page }) => {
  const tag = uniq();
  for (const n of ["B", "D", "A", "C", "E"]) await createGroup(page, `${n} ${tag}`, ["Ann"]);
  await page.goto("/");
  await expect(page.getByTestId("trip-sort")).toHaveAttribute("title", /^Sort: /);
  // Home swaps in the server's list when it arrives: measured in that moment, a box is null. Then measure again.
  await expect(async () => {
    const [search, sort] = [await page.getByTestId("trip-search").boundingBox(), await page.getByTestId("trip-sort").boundingBox()];
    expect(search && sort).not.toBeNull();
    expect(sort!.y).toBeGreaterThanOrEqual(search!.y);
    expect(sort!.y + sort!.height).toBeLessThanOrEqual(search!.y + search!.height + 1);
  }).toPass({ timeout: 10_000 });
  await page.getByTestId("trip-sort").click();
  await expect(page.getByTestId("trip-sort-recent")).toBeVisible();
  await page.getByTestId("trip-sort-name").click();
  await expect(page.getByTestId("trip-sort")).toHaveAttribute("title", "Sort: Name");
});
