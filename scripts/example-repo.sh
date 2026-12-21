#!/usr/bin/env bash
# Create a git repo from an example app with one branch per scenario, ready for `prwitness verify`.
#
#   scripts/example-repo.sh [dest]                      (default: .dev/events-app)
#   EXAMPLE=sveltekit scripts/example-repo.sh [dest]    (default: .dev/sveltekit)
#
# EXAMPLE is a folder under examples/: events-app (Next.js, default), express, react-vite, vue-vite, nuxt, sveltekit.
# Every example has the n-plus-one branch. events-app also has:
#   main            the clean app
#   n-plus-one      one query per event + a 150 ms delay (PRWitness should flag both)
#   protected-flow  slows down event-detail, which the example intent protects
#   slow-hydration  same HTML on the home page, but 150 ms of client work before it is interactive
#   empty-list      a filter bug leaves the events list empty (shown as the empty state, not as fast content)
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
EXAMPLE="${EXAMPLE:-events-app}"
SRC="$ROOT/examples/$EXAMPLE"
DEST="${1:-$ROOT/.dev/$EXAMPLE}"
CLI="$ROOT/packages/prwitness/dist/cli.js"

[ -f "$CLI" ] || { echo "build the CLI first: npm run build" >&2; exit 1; }
[ -d "$SRC" ] || { echo "no example named $EXAMPLE in examples/" >&2; exit 1; }
rm -rf "$DEST"
mkdir -p "$DEST"
cp -R "$SRC/." "$DEST/"
rm -rf "$DEST/scenarios" "$DEST/node_modules" "$DEST"/{.next,dist,.nuxt,.output,.svelte-kit,build}

export GIT_AUTHOR_NAME="PRWitness example" GIT_AUTHOR_EMAIL="example@localhost"
export GIT_COMMITTER_NAME="$GIT_AUTHOR_NAME" GIT_COMMITTER_EMAIL="$GIT_AUTHOR_EMAIL"
cd "$DEST"
git init -q -b main
git add -A
git commit -qm "Events example app ($EXAMPLE)"

for patch in "$SRC"/scenarios/*.patch; do
  name="$(basename "$patch" .patch)"
  git checkout -q -b "$name" main
  git apply "$patch"
  git commit -qam "Scenario: $name"
done
git checkout -q main

# Install the agent skills for this machine (config is already committed).
node "$CLI" init >/dev/null
echo "example repo ready: $DEST"
echo "branches: $(git branch --format='%(refname:short)' | tr '\n' ' ')"
