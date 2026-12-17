#!/usr/bin/env node
// Outside check of prod (0.12.13), run by .github/workflows/uptime.yml as often as GitHub starts it (docs/CI.md). A failed run = GitHub emails the owner.
//
//   node scripts/uptime.mjs
//
// Always:            the site answers, and signed-out visitors are sent to the Cloudflare Access sign-in.
// With a token:      GET /api/status → database answers, nightly job ran and every step passed, no unexpected error.
//   UPTIME_CLIENT_ID / UPTIME_CLIENT_SECRET = an Access service token made just for this (docs/CI.md → Uptime).
//
// Each problem is reported once, not on every run: only when it began after the previous check (SINCE, or the previous
// run of this workflow, asked from GitHub). An outage fails every run; an overdue nightly job repeats once a day.
// The repo's logs are public: prints only step names, route shapes and times.
import { pathToFileURL } from "node:url";

const HOUR = 3_600_000;
const JOB_OVERDUE = 26 * HOUR; // nightly, plus 2 h of slack

/** Problems in a /api/status answer that began after `since`. Pure: unit-tested in test/unit/uptime.test.ts. */
export function problems(status, since, now) {
  const out = [];
  if (!status.db) out.push("the database doesn't answer");
  const { job, lastError } = status;
  // Never ran: counted from the job's time of day (00:17 UTC), so it repeats daily like any overdue job.
  const last = job ? Date.parse(job.at) : Date.UTC(1970, 0, 1, 0, 17);
  const late = now - (last + JOB_OVERDUE);
  if (late >= 0 && now - (late % (24 * HOUR)) > since)
    out.push(`the nightly job is overdue (last run: ${job ? job.at : "never recorded"})`);
  if (job?.failed.length && last > since) out.push(`nightly job steps failed: ${job.failed.join(", ")} (${job.at})`);
  if (lastError && Date.parse(lastError.at) > since)
    out.push(`unexpected error: ${lastError.method} ${lastError.route} (${lastError.at})`);
  return out;
}

/** Start of the last run that really checked: a cancelled or skipped run counts as completed but looked at nothing. */
export function lastCheck(runs) {
  const run = runs.find((r) => r.conclusion === "success" || r.conclusion === "failure"); // newest first
  return run ? Date.parse(run.run_started_at) : null;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Up to 3 tries, so one dropped connection doesn't send an email. */
async function tryFetch(url, headers, good) {
  let why = "";
  for (let i = 0; i < 3; i++) {
    if (i) await sleep(Number(process.env.RETRY_MS ?? 20_000));
    try {
      const res = await fetch(url, { headers, redirect: "manual", signal: AbortSignal.timeout(20_000) });
      if (good(res)) return { res };
      why = `answered ${res.status}`;
    } catch (e) {
      why = `no answer (${e.name})`;
    }
  }
  return { why };
}

async function previousCheck(now) {
  if (process.env.SINCE) return Date.parse(process.env.SINCE);
  const { GITHUB_REPOSITORY: repo, GH_TOKEN: token } = process.env;
  if (repo && token) {
    const res = await fetch(`https://api.github.com/repos/${repo}/actions/workflows/uptime.yml/runs?status=completed&per_page=30`, {
      headers: { Authorization: `Bearer ${token}`, Accept: "application/vnd.github+json" },
    });
    if (res.ok) {
      const last = lastCheck((await res.json()).workflow_runs ?? []);
      if (last) return last;
    } else console.log(`could not ask GitHub for the previous run (${res.status}); looking back 24 h`);
  }
  return now - 24 * HOUR;
}

async function main() {
  const base = process.env.PROD_URL ?? "https://share.bankierubybank.workers.dev";
  const found = [];

  const edge = await tryFetch(`${base}/`, {}, (r) => r.status === 302 && /\.cloudflareaccess\.com\//.test(r.headers.get("location") ?? ""));
  if (edge.res) console.log("ok    site answers and asks signed-out visitors to sign in");
  else found.push(`signed-out visit to the site: ${edge.why}, expected the Cloudflare Access sign-in`);

  const { UPTIME_CLIENT_ID: id, UPTIME_CLIENT_SECRET: secret } = process.env;
  if (!id || !secret) {
    console.log("::warning::UPTIME_CLIENT_ID / UPTIME_CLIENT_SECRET are not set: only the sign-in page is checked (docs/CI.md → Uptime)");
  } else {
    const now = Date.now();
    const { res, why } = await tryFetch(`${base}/api/status`, { "CF-Access-Client-Id": id, "CF-Access-Client-Secret": secret }, (r) => r.status === 200);
    if (!res) found.push(`/api/status: ${why}${why === "answered 302" ? " (service token refused: expired, or missing from the Access policy?)" : ""}`);
    else {
      const since = await previousCheck(now);
      const bad = problems(await res.json(), since, now);
      found.push(...bad);
      if (!bad.length) console.log(`ok    database, nightly job and errors: nothing new since ${new Date(since).toISOString()}`);
    }
  }

  for (const p of found) console.log(`::error::${p}`);
  return found.length ? 1 : 0;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) process.exitCode = await main();
