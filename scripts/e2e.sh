#!/usr/bin/env bash
# End-to-end test: build the CLI, create the example repo, and check that PRWitness
#   - passes when nothing changed, and records which files each flow runs (coverage map),
#   - catches the N+1 query and the delay, also on a repeat visit, an in-app navigation, a page behind a login
#     and a JSON endpoint measured without a browser,
#   - flags a change to a flow the intent protects,
#   - catches slower hydration when the HTML is unchanged,
#   - tells an empty list apart from real content.
# Needs Postgres with pg_stat_statements on localhost:54329 (scripts/dev-postgres.sh start, or the CI container).
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
REPO="$ROOT/.dev/e2e-events-app"
CLI="node $ROOT/packages/prwitness/dist/cli.js"
ROUNDS="${PRWITNESS_E2E_ROUNDS:-10}"
failures=0

expect() { # expect <name> <expected exit> <grep pattern> -- <prwitness args...>
  local name="$1" want="$2" pattern="$3"; shift 4
  local out code=0
  out="$(cd "$REPO" && $CLI "$@" 2>&1)" || code=$?
  if [ "$code" = "$want" ] && grep -qE "$pattern" <<<"$out"; then
    echo "✓ $name"
  else
    echo "✗ $name (exit $code, wanted $want; pattern: $pattern)"
    sed 's/^/    /' <<<"$out"
    failures=$((failures + 1))
  fi
}

"$ROOT/scripts/example-repo.sh" "$REPO" >/dev/null

expect "no change passes"            0 '^prwitness: PASS'                                   -- verify --head main --all-flows --rounds "$ROUNDS"
expect "impact maps lib/events.ts"   0 'flows: events, event-detail'                      -- impact --head n-plus-one
# The first verify recorded which files each flow runs on main; impact now uses it.
expect "coverage map is recorded"    0 '\(coverage map and import graph\)' -- impact --head n-plus-one
expect "N+1 and delay are caught"    1 'events sql_queries \+50.*venues'                  -- verify --head n-plus-one --rounds "$ROUNDS"
expect "report reprints last run"     0 'events ready_ms \+1[0-9]{2}'                      -- report --format agent
expect "in-app navigation is timed"  0 'home-to-events ready_ms \+1[0-9]{2}'               -- report --format agent
# The account page is behind a login: its before steps sign in, so the N+1 shows up there too (10 events).
expect "signed-in flow is measured"  0 'account sql_queries \+10'                          -- report --format agent
# The JSON endpoint is measured without a browser: same N+1 (50 events).
expect "API flow is measured"        0 'events-api sql_queries \+50'                      -- report --format agent
expect "protected flow contradicts"  1 'event-detail ready_ms .* contradicts'             -- verify --head protected-flow --intent .prwitness/intents/events-pagination.yaml --rounds "$ROUNDS"
# An evaluation scores that attempt: it changed a flow the intent protects.
expect "score judges the attempt"    0 '^regressed · .*contradicting'                     -- score
# Finding IDs depend on which metrics changed, so look the SQL finding up instead of assuming its number.
sql_id="$(cd "$REPO" && $CLI report --format agent | awk '/sql_queries/ { print $1; exit }')"
expect "show explains a finding"     0 'sqlAdded'                                         -- show "${sql_id:-F0}"
expect "slow hydration is caught"    1 'home hydration_ms \+1[0-9]{2}'                    -- verify --head slow-hydration --rounds "$ROUNDS"
expect "empty list is not content"    1 'events .*showed the empty state'                -- verify --head empty-list --flows events --rounds 5
expect "bad intent is a setup error" 2 'Unrecognized key'                                 -- verify --intent package.json
# A policy can ask for more evidence: here even a low-risk change with no code changes runs every flow.
printf 'version: 1\ntiers:\n  low: { all_flows: true }\n' > "$REPO/.prwitness/policy.yaml"
expect "policy adds evidence"        0 'reason: policy.yaml: risk low'                     -- verify --head main --rounds "$ROUNDS" --format md
rm "$REPO/.prwitness/policy.yaml"
# Page views exported from analytics weigh risk: the events page gets most of them.
printf 'path,views\n/events,8000\n/,2000\n' > "$REPO/.prwitness/usage.csv"
expect "usage weighs risk"           1 'Risk.*80% of page views'                           -- verify --head n-plus-one --flows events --rounds 5 --format md
rm "$REPO/.prwitness/usage.csv"

[ "$failures" = 0 ] && echo "e2e: all passed" || { echo "e2e: $failures failed"; exit 1; }
