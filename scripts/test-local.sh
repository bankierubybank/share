#!/usr/bin/env bash
# Local gate: typecheck → unit → build → integration → (wrangler dev) system/security/E2E-compat.
set -euo pipefail
cd "$(dirname "$0")/.."

PORT=${PORT:-8787}  # override if 8787 is taken
export TARGET_URL="http://localhost:$PORT"
# Same five projects as CI. Firefox was left out until Playwright 1.65 (ISSUES #1, fixed 2026-12-07).
COMPAT_PROJECTS=${COMPAT_PROJECTS:-"chromium firefox webkit mobile-chrome mobile-safari"}

step() { printf '\n\033[1;36m▶ %s\033[0m\n' "$*"; }

# PART=all (default) runs everything; CI splits it over parallel jobs: PART=server (all but E2E) and PART=e2e.
PART=${PART:-all}
case "$PART" in all|server|e2e) ;; *) echo "PART must be all, server or e2e"; exit 1;; esac

if [ "$PART" != e2e ]; then
  step "typecheck";   npm run -s typecheck
  step "unit";        npm run -s test:unit
fi
step "build";       npm run -s build
if [ "$PART" != e2e ]; then step "integration"; npm run -s test:integration; fi
step "migrate local D1"; npx wrangler d1 migrations apply share-db --local >/dev/null

STARTED=""
if ! curl -sf "$TARGET_URL/api/health" >/dev/null; then
  step "start wrangler dev"
  # DEV_IDENTITY=1: identity from the Cf-Access-Authenticated-User-Email header (tests act as several people).
  # --local + SCAN_FAKE=1: no remote bindings (Workers AI needs an account; CI has none) — receipt scans are canned.
  # TRIP_LIMIT: the test identity keeps the trips of every earlier run, so the per-sign-in trip cap (ISSUES #72) is raised.
  npx wrangler dev --local --port "$PORT" --var DEV_IDENTITY:1 --var SCAN_FAKE:1 --var TRIP_LIMIT:1000000 >.wrangler-dev.log 2>&1 &
  STARTED=$!
  trap '[ -n "$STARTED" ] && kill $STARTED 2>/dev/null || true' EXIT
  for _ in $(seq 1 60); do curl -sf "$TARGET_URL/api/health" >/dev/null && break; sleep 1; done
fi

if [ "$PART" != e2e ]; then
  step "system";   npm run -s test:system
  step "security"; npm run -s test:security
fi
if [ "$PART" != server ]; then
args=(); for p in $COMPAT_PROJECTS; do args+=(--project="$p"); done
step "e2e + compatibility ($COMPAT_PROJECTS)"; npx playwright test "${args[@]}"
fi
if [ "$PART" != e2e ]; then step "rate limits (last: spends this identity's link budget)"; npm run -s test:ratelimit; fi

printf '\n\033[1;32m✔ local tests passed\033[0m\n'
