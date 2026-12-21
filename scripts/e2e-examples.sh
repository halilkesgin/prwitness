#!/usr/bin/env bash
# End-to-end test of the framework examples: for each, PRWitness passes when nothing changed and catches the
# planted N+1 query on the page and on the JSON endpoint behind it.
#
#   scripts/e2e-examples.sh [example...]     (default: express react-vite vue-vite nuxt sveltekit)
#
# Needs Postgres with pg_stat_statements on localhost:54329 (scripts/dev-postgres.sh start, or the CI container).
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
CLI="node $ROOT/packages/prwitness/dist/cli.js"
ROUNDS="${PRWITNESS_E2E_ROUNDS:-5}"
EXAMPLES=("$@")
[ ${#EXAMPLES[@]} -gt 0 ] || EXAMPLES=(express react-vite vue-vite nuxt sveltekit)
failures=0

expect() { # expect <repo> <name> <expected exit> <grep pattern> -- <prwitness args...>
  local repo="$1" name="$2" want="$3" pattern="$4"; shift 5
  local out code=0
  out="$(cd "$repo" && $CLI "$@" 2>&1)" || code=$?
  if [ "$code" = "$want" ] && grep -qE "$pattern" <<<"$out"; then
    echo "✓ $name"
  else
    echo "✗ $name (exit $code, wanted $want; pattern: $pattern)"
    sed 's/^/    /' <<<"$out"
    failures=$((failures + 1))
  fi
}

for example in "${EXAMPLES[@]}"; do
  repo="$ROOT/.dev/e2e-$example"
  EXAMPLE="$example" "$ROOT/scripts/example-repo.sh" "$repo" >/dev/null
  expect "$repo" "$example: no change passes"      0 '^prwitness: PASS'                 -- verify --head main --all-flows --rounds "$ROUNDS"
  expect "$repo" "$example: impact finds the flows" 0 'flows: events, events-api'       -- impact --head n-plus-one
  expect "$repo" "$example: N+1 on the page"        1 'events sql_queries \+50'         -- verify --head n-plus-one --rounds "$ROUNDS"
  expect "$repo" "$example: N+1 on the API"         0 'events-api sql_queries \+50'     -- report --format agent
done

[ "$failures" = 0 ] && echo "e2e examples: all passed" || { echo "e2e examples: $failures failed"; exit 1; }
