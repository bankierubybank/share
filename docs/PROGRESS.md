# Progress

_Last updated: 2026-12-30_

## Status: v0.13.0 (CSV import, edit clashes keep what was typed) live at https://share.bankierubybank.workers.dev (behind Cloudflare Access, version d5f66f8c)

GitHub `ci` 2026-12-30 (PR #18, 8f6fd2e): unit 287, integration 276, system 37, security 123 (+2 prod-only), E2E 705 (+5 skipped) on 5 browsers, rate limit 1 — green.
Prod 2026-12-30 (d5f66f8c): system 36 (+1 local-only), security 116 (+9 local-only), E2E 251 (+33 skipped; Chromium + iPhone), rate limit 1 — green.
CI 2026-12-23 (PR #11, no app change): advisory and migration checks added, docs-only changes skip the tests — all green.

| Area | State |
|------|-------|
| Data model + D1 migration `0001_init` | ✅ |
| API (groups, members, bills, summary, payments) | ✅ |
| Split math (equal w/ remainder, exact) + greedy settlement | ✅ |
| Security headers, CSRF content-type gate, body cap, in-Worker Access JWT (identity) | ✅ |
| Trip membership: only linked people (member email = Access login) see a trip; my-trips list; claim pre-0.4 trips | ✅ v0.4.0 |
| Material 3 SPA: home, group (bills/summary/people), bill dialog, settle-up | ✅ |
| Responsive: phone tabs + full-screen dialog; laptop 2-column | ✅ |
| Tests (current counts: status lines above) | ✅ every release: local gate, then prod; `ci` on GitHub |
| Firefox compat | ✅ GitHub CI (Linux): 55/55 E2E green 2026-10-28 · ✅ local too since 2026-12-07 (Playwright 1.65; ISSUES #1) |
| Deploy to prod (D1 `share-db` fc72d57c…, APAC) | ✅ first 2026-10-23; current version in the status line |
| Prod tests via Access service token (system, security, E2E on Chromium + iPhone, rate limit) | ✅ every release |
| R2 buckets `share-receipts`, `share-backups`; daily scheduled job 00:17 UTC | ✅ |
| Demo trip "Phuket trip" on prod (link kept out of the repo: ids are secrets) | ✅ |
| Access gate: unauthenticated → 302 to bankierubybank.cloudflareaccess.com | ✅ |
| In-Worker Access JWT check (`ACCESS_TEAM_DOMAIN`/`ACCESS_AUD`) | ✅ v0.4.0 (required for membership) |
| Remote git | ✅ https://github.com/bankierubybank/share (public) |

## Pending on owner
- **Turn on notifications (v0.11):** set the Web Push private key once — `npx wrangler secret put VAPID_PRIVATE_KEY` (value in the git-ignored `.tmp/vapid.env`, then delete that file). Until then the Notifications button says it's unavailable.
- **Open "Phuket trip" and pick who you are** (v0.4: pre-0.4 trips are unclaimed; first visitor claims, then only
  linked people can open it). "Khao Sok" was claimed 2026-10-27 as "Bank". Then add the others' emails under People.
- Decide the Access policy for invitees (docs/ACCESS.md → Invite links): an invite link doesn't get anyone past Access.
- **Rotate Access service token `share-tests`** (ISSUES #9). Old token was sent to Google Fonts hosts
  by the E2E setup (fixed in 0.1.1). Low risk; deferred by owner. After rotating: update `.env.test` and
  `TEST_TOKEN_SHA256` in `wrangler.jsonc` (docs/ACCESS.md step 2), deploy, run `npm run test:prod`, mark #9 closed.
- Add the 3 Actions secrets + Settings from `docs/CI.md` (steps 3–5) — checked 2026-10-30: the repo has none yet, so
  `deploy` fails at its first Cloudflare step after each green `ci` (no harm, nothing deployed).
- Checked 2026-10-30: the Worker has no secrets yet (`VAPID_PRIVATE_KEY` above still to do). Re-checked 2026-12-03:
  the GitHub repo still has no Actions secrets.
- Dependabot: all open PRs merged 2026-12-14 — #1 Actions, #7 vitest 5.1.2 (superseded #3), #6 minor/patch group, #8 hono 5 (shipped as 0.12.8). #9 (8 minor/patch updates) merged 2026-12-23, shipped as 0.12.17.
- 0.12.7's streamed backup checked on prod 2026-12-14: `backups/2026-12-14.json.gz` parses, all 11 tables, 274 rows.
  #5 npm minor/patch group merged 2026-12-07 after its CI went green on the 0.12.5 fix; shipped as 0.12.6.
## v0.2 feature status (backlog picks)

| # | Item | State |
|---|------|-------|
| 1 | Delete / archive group | ✅ |
| 2 | Split by shares / percent | ✅ |
| 3 | Multiple payers | ✅ |
| 4 | Itemized bill + service/VAT | ✅ |
| 5 | Multi-currency bills | ✅ (manual rate; last rate remembered) |
| 6 | Receipt photos (R2) | ✅ |
| 7 | Search / filter bills | ✅ |
| 8 | Per-person view | ✅ ("View as") |
| 9 | Categories + chart | ✅ |
| 10 | CSV / PDF export | ✅ (PDF via print) |
| 11 | Activity log | ✅ |
| 12 | Undo delete | ✅ (soft delete, 30-day purge) |
| 13 | PromptPay QR | ✅ (THB groups) |
| 14 | Recurring bills | ✅ (weekly/monthly; daily scheduled run + lazy) |
| 15 | Access identity on activity | ✅ (display only) |
| 17 | Quick add | ✅ |
| 20 | Theme toggle | ✅ |
| 21 | Accessibility pass | ✅ (axe: no serious/critical) |
| 23 | Self-host fonts | ✅ (+ SVG icons; CSP self-only) |
| 25 | Nightly D1 backup to R2 | ✅ (+ restore script) |

## v0.3 feature status (second round)

| # | Item | State |
|---|------|-------|
| 4 | Comments on a bill | ✅ |
| 6 | "Everyone except…" + saved subgroups | ✅ (quick picks) |
| 8 | Partial settle + settle-up history | ✅ |
| 10 | Move bill / merge groups | ✅ |
| 11 | Trip stats | ✅ |
| 12 | Read-only share link | ✅ (/v/<id>) |
| 14 | Thai language | ✅ |
| 16 | Swipe / long-press / pull-to-refresh | ✅ (+ Duplicate button) |
| 17 | Onboarding (sample data + tips) | ✅ |
| 18 | Smaller bundle (lazy chunks) | ✅ home JS −32% |

## v0.5 status (round 3 picks)

| # | Item | State |
|---|------|-------|
| 15 | D1 write latency: fewer round trips, one-request trip page, Smart Placement, Server-Timing | ✅ |
| 13 | Faster saves: optimistic bill add/edit/delete with rollback | ✅ |
| 18 | Git remote + CI | ✅ remote https://github.com/bankierubybank/share (public, pushed 2026-10-28), `ci` runs on push/PR; `deploy` needs owner: secrets |

## v0.6 status (round 3 picks, second batch)

| # | Item | State |
|---|------|-------|
| 1 | Invite link / join | ✅ `/join/<token>`: pick yourself or join as new; hashed token, 14 days, rotate / turn off |
| 16 | Rate limiting | ✅ Workers binding, per identity: 600/min `/api`, 30/min join + view links |
| 21 | Firefox in the matrix | ✅ GitHub CI (Linux) + local `test:local` (since 2026-12-07, ISSUES #1) |

## v0.7 status (UI/UX review)

| Item | State |
|------|-------|
| Trip header: your position + next payments with Settle, on every tab; "View as" inside it | ✅ |
| Phone: slim tips, first bill on the first screen; laptop: two balanced columns | ✅ |
| Narrow currency symbols (฿, $, €); fx amounts keep the code | ✅ |
| Home: your trips first; "trip" wording EN + TH; "Not joined yet"; no premature red error in Add bill | ✅ |

## v0.8 status (backlog picks)

| # | Item | State |
|---|------|-------|
| 3 | Your balance per trip on home | ✅ `GET /api/me/overview` (SQL, one batch, matches each trip's summary) |
| 4 | My spending across trips | ✅ home card: my share per month, per currency |
| 11 | PWA (installable) | ✅ manifest + PNG/maskable icons, assets-only service worker, Install button; offline writes not done |
| 12 | Live refresh | ✅ polls `…/version` every 15 s while visible |
| 22 | Mark as paid | ✅ payment dialog button + QR hint |
| 24 | THB default for Thai users | ✅ last-used currency, else Thai language / Bangkok clock → THB |

## v0.9 status (backlog picks, round 5)

| # | Item | State |
|---|------|-------|
| 4 | Trip budgets | ✅ `groups.budget`; bar in the trip header (amber ≥ 80 %, red over) |
| 6 | Settle-up reminders | ✅ share-sheet / copy message per debtor + "Share with everyone"; no email sending |
| 8 | Offline bill entry | ✅ new bills queue on the device, sync with `clientRef` (retry-safe); trip opens offline from the last copy; edits/deletes too since 0.11 |
| 10 | Summary image | ✅ canvas PNG: preview, download, share |
| 12 | Undo instead of confirm | ✅ bill delete (no confirm), comments (inline undo), subgroups |
| 17 | Firefox bundle cache (ISSUES #43) | ✅ worker precaches on install; green on CI Firefox |

## v0.10 status (code review fixes)

| # | Item | State |
|---|------|-------|
| 1 | Budget vs currency switch | ✅ (ISSUES #47) |
| 2 | Expired sign-in looked like offline | ✅ (ISSUES #48) |
| 3 | Trip bin (30 days) + email locked once opened | ✅ (ISSUES #49, #51) |
| 4 | Comments by the signed-in person | ✅ (ISSUES #50) |
| 5–16 | Rest of the review | open — ISSUES #52 |

## v0.11 status (backlog picks, round 6)

| # | Item | State |
|---|------|-------|
| 2 | Receipt scan (Workers AI) | ✅ Llama 4 Scout, re-validated suggestions, own rate limit |
| 6 | Push notifications | ✅ Web Push/VAPID (own RFC 8291 code), per device, bill + payment by others |
| 7 | Trip dates + spending per day | ✅ header dates, day chart, budget pace |
| 8 | Offline edits/deletes | ✅ queued with `ifUpdatedAt` (409 stale) |
| 9 | Email suggestions | ✅ from my other trips |
| 11 | Keyboard shortcuts | ✅ N / S H ? |
| 12 | Trip categories | ✅ ≤ 20 per trip, 24 icons |
| 13 | Accessibility pass | ✅ 10 more axe checks × 4 browsers; Download link fixed |

## v0.12 status (backlog picks, round 7)

| # | Item | State |
|---|------|-------|
| 4 | Favourite bills | ✅ per trip, ≤ 30, one tap → new bill; stale ones greyed |
| 6 | Leave trip | ✅ not while unsettled or last linked |
| 7 | More push notices | ✅ comments, "added you", "paid you" |
| 10 | Several receipts at once | ✅ up to 10, read in turn (waits on the scan limit), reviewed one by one |
| 12 | Home search / sort / pin | ✅ 5+ trips; remembered per browser |
| 21 | Actions pinned by SHA + Dependabot | ✅ |
| 22 | Prune predeploy backups + activity retention | ✅ 30 days (newest 3 kept) / 2 years |
| 23 | Atomic merge | ✅ one batch, independent of the bill count |
| 24 | Split group.ts | ✅ 1630 → 1365 lines; settings lazy |

## v0.12.1 status (UI/UX review)

| # | Item | State |
|---|------|-------|
| 1 | Per-day chart upside down | ✅ |
| 2 | Sideways scrolling on narrow phones | ✅ (320 / 390 px checked by E2E) |
| 3 | Add bill covered Settle / edit buttons | ✅ Bills tab only on phones |
| 5 | Home names squeezed by the balance | ✅ balance under the name |
| 6 | Copy from before private trips | ✅ |
| 7 | Phone header too tall on every tab | ✅ 2 + "more" on Bills; short header elsewhere |
| 8 | "Who pays whom" twice | ✅ |
| 13 | "Spent" meant "paid" | ✅ |

Review leftovers (not picked): ~~bill-dialog split chip scrolled out of view (4)~~ (0.12.13), ~~two per-day numbers + truncated
biggest bill (9)~~ (0.12.16, 0.12.17), ~~Settings as one long dialog (10)~~ (0.12.15), ~~short laptop bill dialog (11)~~ (0.12.13), ~~sort as an icon (12)~~ (0.12.19),
~~"group" vs "trip" wording (14)~~ (0.12.17), ~~names instead of emails in history (15)~~ (0.12.14), ~~bell label (16), avatar colours (17)~~ (0.12.19),
~~confirm on the join page (18), empty-trip double message (19)~~ (0.12.17), ~~year in bill dates (20)~~ (0.12.12), ~~notifications help (21)~~ (0.12.19).

## v0.12.2 status (security audit run 1)

Audit: 0 confirmed (source-only), 11 leads. Leads 1–4 confirmed locally and fixed (ISSUES #64–#67); lead 5 not
reproduced (#68). Leads 6–11 not looked at yet (#68). Report: `~/security-audit-skill/share/run-1/`.

## v0.12.11 status (backlog picks)

| # | Item | State |
|---|------|-------|
| 1 | Clear offline copy / recents on sign-out | ✅ Sign out (home + trip menu) + wipe when another person signs in (`X-Share-Who`) |
| 2 | Partial refetch after saves | ✅ `/full?since=`: changed bills + stamps, full load on any mismatch |

## v0.12.12 status (backlog picks)

| # | Item | State |
|---|------|-------|
| 3 | Restore drill | ✅ `npm run db:drill`; passed on prod's 2026-12-15 backup (328 rows, 11 tables) |
| 8 | Year in bill dates (review #20) | ✅ only when not this year |

## v0.12.13 status (backlog picks)

| # | Item | State |
|---|------|-------|
| 4 | Error alerts + uptime check | ✅ `uptime.yml` (best effort, not hourly: ISSUES #85); sign-in page check works now, ⏳ the rest waits for the owner's `share-uptime` token (docs/CI.md → Uptime) |
| 6 | Bill dialog: split chip in view, laptop height (review #4, #11) | ✅ |

## v0.12.14 status (backlog picks)

| # | Item | State |
|---|------|-------|
| 1 | Uptime check runs too rarely | ✅ four starts an hour, docs corrected; ⏳ watch how often GitHub really runs it (ISSUES #85) |
| 2 | `semver` advisory (dev only) | ✅ 7.8.6, `npm audit` clean |
| 3 | Names instead of emails in history (review #15) | ✅ also "Added by" and comments |

## v0.12.15 status (UX review 2026-12-20)

| # | Item | State |
|---|------|-------|
| 1 | Half-typed bill lost on Cancel / Escape | ✅ "Discard changes?" |
| 2 | Phone Back left the trip, bill form left open | ✅ Back closes the dialog first |
| 3 | Share sent a link new people can't open | ✅ Share dialog: invite link or trip link |
| 4 | Settings dropped typed changes | ✅ trip details in their own dialog |

Not picked from that review: ~~compact header on phones (5)~~ (0.12.18), ~~day average counts future days (6)~~ (0.12.16), ~~English
server errors in Thai (7), confirm on joining (8)~~ (0.12.17), ~~empty bill flags only the description (9)~~ (0.12.16), ~~polish (10–15)~~ (0.12.17).

## v0.12.17 status (UX review 2026-12-20, small items; includes 0.12.16)

| # | Item | State |
|---|------|-------|
| 6 | Day average counted days still to come | ✅ |
| 7 | English server errors on the Thai page | ✅ `web/src/server-text.ts` |
| 8 | Joining as someone without a question | ✅ also on unclaimed trips |
| 9 | Empty bill marked only the description | ✅ |
| 10–15 | Polish | ✅ |

## v0.12.18 status

| Item | State |
|------|-------|
| Compact trip header on phones (UX review #5) | ✅ first bill 727 → 549 px |
| Search only from 10 bills | ✅ / opens it on shorter trips |
| Copy trip | ✅ access for the others is opt-in |

## v0.12.19 status

| Item | State |
|------|-------|
| "Received" confirmation on payments | ✅ migration 0013; only the person who was paid |
| Review leftovers 12, 16, 17, 21 (sort icon, bell caption, colours, notifications text) | ✅ that review is done |

## v0.12.20 status

| Item | State |
|------|-------|
| Multi-user simulation (up to 50 people, 500 bills) | ✅ `test/system/multi-user.test.ts`; bigger by hand: `MU_USERS=50 MU_BILLS=10` |
| Four same-moment problems it found (ISSUES #92–#95) | ✅ |

## v0.13.0 status

| Item | State |
|------|-------|
| Import a trip from Splitwise / Share / any CSV with one bill per row | ✅ no migration; a real KittySplit file is still untried (ISSUES #98) |
| Edit clash keeps what the second person typed (online and offline) | ✅ |

## Next ideas (backlog)
- Not picked yet: live FX rates, trip kitty (shared cash pot), weekly
  "you owe" push, quick text entry (AI), bill-dialog
  suggestions, undo for more actions, join-flow tips, staging env, Durable
  Object per trip.
- Tech debt from the 0.10 review: all done (ISSUES #52, 0.12.11).
- If writes are still slow after 0.5: D1 read replication (Sessions API) only helps reads; next step would be a
  Durable Object per trip (writes local to the object).
