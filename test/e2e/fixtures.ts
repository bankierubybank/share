import { test as base, expect, type Browser } from "@playwright/test";

// Cloudflare Access service token is attached ONLY to requests for the app's own origin.
// Never use `extraHTTPHeaders` for it: that sends the secret to every host (e.g. Google Fonts).
// Groups created during a test are deleted afterwards so prod runs don't accumulate data.
export const test = base.extend({
  context: async ({ context, baseURL }, use) => {
    const id = process.env.CF_ACCESS_CLIENT_ID;
    const secret = process.env.CF_ACCESS_CLIENT_SECRET;
    const accessHeaders: Record<string, string> = id && secret ? { "cf-access-client-id": id, "cf-access-client-secret": secret } : {};
    const origin = baseURL ? new URL(baseURL).origin : "";
    if (id && secret && baseURL) {
      await context.route(
        // http(s) only: blob: URLs share the page origin, and routing them breaks downloads.
        (url) => url.protocol.startsWith("http") && url.origin === origin,
        (route) => route.continue({ headers: { ...route.request().headers(), ...accessHeaders } }),
      );
    }
    const created: string[] = [];
    context.on("response", async (res) => {
      const req = res.request();
      if (req.method() === "POST" && res.status() === 201 && /^\/api\/groups(\/[^/]+\/copy)?$/.test(new URL(res.url()).pathname)) {
        const gid = (await res.json().catch(() => null))?.group?.id;
        if (typeof gid === "string") created.push(gid);
      }
    });
    await use(context);
    for (const gid of created) {
      // 404 = the test already deleted it. 409 = a second person is linked: to the bin instead (emptied after 30 days).
      // A cleanup call that gets no answer (seen once on prod, ISSUES #81) is tried again, then reported, not waited for.
      const del = (query: string) => context.request.delete(`${origin}/api/groups/${gid}${query}`, { headers: accessHeaders, timeout: 15_000 });
      try {
        const res = await del("?forever=1").catch(() => del("?forever=1"));
        const last = res.status() === 409 ? await del("") : res;
        if (!last.ok() && last.status() !== 404) console.warn(`cleanup: a test trip was not deleted (${last.status()})`);
      } catch {
        console.warn("cleanup: a test trip was not deleted (no answer)");
      }
    }
  },
});

/**
 * Local only (wrangler dev --var DEV_IDENTITY:1): a second browser user signed in as `email` — the dev identity
 * is read from the Cf-Access-Authenticated-User-Email header. Prod ignores that header (identity = Access JWT).
 */
export async function contextAs(browser: Browser, baseURL: string, email: string) {
  const ctx = await browser.newContext({ baseURL });
  const origin = new URL(baseURL).origin;
  await ctx.route(
    (url) => url.protocol.startsWith("http") && url.origin === origin,
    (route) => route.continue({ headers: { ...route.request().headers(), "cf-access-authenticated-user-email": email } }),
  );
  return ctx;
}

export { expect };
