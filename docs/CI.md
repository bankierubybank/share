# CI / CD (#18)

Status (2026-10-30): **`ci` is live** — it runs on every push to `main` and every PR (v0.11: 452 passed).
**`deploy` is not:** the repo has no Actions secrets yet, so after each green `ci` it fails at its first Cloudflare
step (nothing is deployed; it shows as skipped when `ci` was cancelled). Until step 3 below is done, releases
are deployed from the Mac.

**Since 0.12.17 `ci` on the pull request is the full gate** (split over parallel jobs: `checks`, `server` and one per browser; `local-gate` is green only when all are; 8 min on the first run, 20–25 before): branch → PR → `ci` green →
`npm run deploy` and `npm run test:prod` from the Mac → merge. The Mac runs only quick checks before pushing; other work
there had made whole runs time out. `npm run ship` still does everything locally if GitHub is down.

Actions are pinned by commit SHA (version in a comment); `.github/dependabot.yml` opens weekly update PRs (Actions,
and npm minor/patch grouped). They run `ci` only — no secrets — and merge only by hand.

## What runs

| Workflow | Trigger | Does | Secrets |
|----------|---------|------|---------|
| `ci.yml` | every push to `main`, every PR | `npm run test:local`: typecheck → unit → build → integration → `wrangler dev` → system / security / E2E (chromium, firefox, webkit, mobile-chrome, mobile-safari) | none (local Worker + local D1) |
| `deploy.yml` | `ci` succeeded on `main` (or "Run workflow" by hand) | prod D1 export → R2 `share-backups/predeploy/` · `npm run deploy` (build + remote migrations + `wrangler deploy`) · `npm run test:prod` · on failure `wrangler rollback` | `CLOUDFLARE_API_TOKEN`, `CF_ACCESS_CLIENT_ID`, `CF_ACCESS_CLIENT_SECRET` |

Same rules as `CLAUDE.md` → Workflow: never deploy unless `ci` is green; prod tests failing → roll back (the Worker only —
migrations stay, so they must be backwards-compatible). Deploys never run in parallel (`concurrency: deploy-prod`).

`checks` runs what used to be manual (2026-12-23): `npm audit --audit-level=high` (a new high or critical advisory fails
`ci` even if the change didn't cause it: update the package first) and `npm run db:verify`.

**Browsers** come from `scripts/ci-browsers.sh`. WebKit also needs ~140 MB of Linux packages: `ci` keeps them in a weekly
cache (`apt-webkit-…`; apt still checks each file against Ubuntu's signed index). A try that takes over 5 minutes is
stopped and repeated without the Azure mirror; the whole step may take 18 minutes at most (ISSUES #100).

**Docs-only changes** (`docs/**`, `*.md`) skip the tests: a push to `main` with only docs doesn't start `ci` (so nor
`deploy`); on a pull request the tests are skipped when everything in it is docs, or when the newest push added only docs
on top of a commit whose `local-gate` was green (`scripts/ci-docs-only.sh`; anything unclear runs the tests).
`local-gate` still reports, because `main` requires it.

**`main` is protected (2026-12-24):** a commit gets onto `main` only if its own `local-gate` is green, for admins too; no
force pushes, no deleting the branch. So everything goes through a pull request, docs-only changes as well (the tests
are skipped, it takes about a minute). Merge as before: `git merge --ff-only <branch>` on `main`, then push, once the
pull request's last commit is green. GitHub Actions down and a fix can't wait: Settings → Branches → `main` → untick
*Do not allow bypassing the above settings*, push, tick it again.

## Uptime and alerts (0.12.13)

`uptime.yml` asks GitHub for a run of `scripts/uptime.mjs` four times an hour. **GitHub treats schedules as best effort
and drops most of them**: with one start an hour only 4 of about 44 ran (2026-12-15 to 17), with gaps of 5–19 h. Four
starts should shorten the gaps, not guarantee them: an alert can still come hours late. For a dependable check, point an
outside uptime monitor (needs an account, owner) at the site and expect the 302 to the Access sign-in. How often it
really runs: `gh run list --workflow uptime`. During an outage every run that starts sends an email (up to 4 an hour).
A failed run = GitHub emails the owner
(github.com → Settings → Notifications → Actions: email on, "only failed workflows" is enough).

| Check | Needs the token | Reported |
|-------|-----------------|----------|
| Site answers and sends signed-out visitors to the Access sign-in | no | every run until fixed |
| `/api/status` answers; the database answers | yes | every run until fixed |
| A nightly job step failed | yes | once per failed night |
| Nightly job overdue (> 26 h) | yes | once a day |
| Unexpected error (500) | yes | once; several between two runs count as one |

Without the two secrets only the first row is checked and the run shows a warning. To turn on the rest (owner):

1. Zero Trust → Access → Service Auth → *Create service token* `share-uptime` (not `share-tests`: that one skips rate
   limits). It is linked to no trip, so it can't read any.
2. The Share application → policy: Action **Service Auth**, Include **Service Token = share-uptime**.
3. GitHub → Settings → Secrets and variables → Actions: `UPTIME_CLIENT_ID`, `UPTIME_CLIENT_SECRET`.
4. Actions → uptime → *Run workflow*: it should say "database, nightly job and errors: nothing new".

When the token expires, the check fails with "service token refused". GitHub turns scheduled workflows off after 60 days
without repo activity (it emails first). The logs are public: the script prints step names, route shapes and times only.

## One-time setup (owner)

1. Create the repo `share` — public is fine (no secrets in history; prod access = Cloudflare Access + trip
   membership). Public-repo rules the workflows already follow: `deploy` runs only for CI on a push to this repo's
   `main` (never a fork PR, even one from a branch named `main`); no prod artifacts are uploaded (Playwright traces
   hold the Access service-token headers); CI on PRs has no secrets. Keep it that way: never `pull_request_target`,
   never upload prod test output, never put a real trip link (`/g/…`, `/v/…`) in the repo.
   Settings → Actions → General: *Require approval for all outside collaborators* for fork PR runs.
2. ✅ Done 2026-10-28: `origin` = https://github.com/bankierubybank/share, `main` pushed (commit emails rewritten to
   the personal address before the first push).
3. Settings → Secrets and variables → Actions → *New repository secret*:
   - `CLOUDFLARE_API_TOKEN` — a **new** token just for CI (don't reuse `.env`'s): Account → Workers Scripts:Edit,
     D1:Edit, Workers R2 Storage:Edit; limited to account `d20bca6d…`.
   - `CF_ACCESS_CLIENT_ID` / `CF_ACCESS_CLIENT_SECRET` — the `share-tests` service token (rotate it first: ISSUES #9).
4. Settings → Environments → `production` → optionally *Required reviewers* (you) to approve each deploy.
5. ✅ Done 2026-12-24: `main` is protected, `local-gate` required (see Docs-only changes above).
