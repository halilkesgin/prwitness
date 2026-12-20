# Changelog

All notable changes to PRWitness are documented here. Versions follow [Semantic Versioning](https://semver.org/). New entries come from [changesets](https://github.com/changesets/changesets) in `.changeset/` when a release is versioned.

## 0.3.0

### Minor Changes

- 233a879: Authorship in reports: run records get a `provenance` field, and the Markdown report gets an **Authorship** line. It shows how many commits AI wrote and which agents, read from commit trailers (`Co-authored-by` and similar) and Git AI notes (`refs/notes/ai`, with added-line counts when every commit has a note). Agent Trace isn't read, because its spec defines no storage location. Authorship never changes the result.
- 749753d: `prwitness-bisect` skill: finds the commit that introduced a runtime regression. The agent confirms the finding on the bad ref, binary-searches the commits in between with `prwitness verify --flows <flow>` against the original good ref, so its build is reused, skips commits that can't be built, and reports the commit with its measured change. `init` installs it with the other skills.
- f710111: Flow steps: `before` runs unmeasured browser steps (`goto`, `click`, `fill` + `value`, `press` + `key`, `wait`) ahead of each visit, so pages behind a login or a form can be measured. Cookies are kept and a first visit still gets a cold HTTP cache. Values can come from `${ENV_VAR}`, and a missing variable is a config error with its line. A failing step fails the visit and names the step without printing its value. Pages the steps open count toward impact analysis. `visit: navigate` can leave out `from` when the steps end on the start page. The example app has a login and an `account` flow.
- 8c00707: `.prwitness/policy.yaml` sets how much evidence to measure per risk tier: `rounds` and `all_flows` for `low`, `medium` and `high`. Riskier changes get more rounds or every flow instead of only the ones impact analysis picks. Command-line flags still win, mistakes are reported with `file:line`, and the report's Risk line says what the policy added.
- 6762987: Risk tiers: run records get a `risk` field (`low`, `medium` or `high`, with one sentence per reason), and the Markdown report gets a **Risk** line. The rules read the last 1,000 commits before the base: a changed source file changes often, took part in a revert or hotfix, or usually changes with a file that is missing from this change, or AI wrote at least 80% of the change. Only source files count, in any language. Risk is context and never changes the result.

### Patch Changes

- 15bb8bf: Fix: removing the coverage map's temporary files could fail the whole run with `ENOTEMPTY`, because a stopped server was still writing coverage as it exited. PRWitness now retries the removal, and a leftover temporary directory never fails the run.

## 0.2.0

### Minor Changes

- d1978d3: Download Chromium automatically on first use. `init` and `verify` install the headless Chromium build that PRWitness's own Playwright needs, so `npx playwright install chromium` is no longer a setup step. `verify` now checks the browser before building, so a missing or broken browser fails in seconds instead of after the builds. Install commands in error messages are pinned to the bundled Playwright version, and missing Linux system libraries get their own message. Set `PRWITNESS_NO_BROWSER_DOWNLOAD=1` to turn the download off.
- e9887bb: GitHub Action (`uses: halilkesgin/prwitness@main`) that runs `prwitness verify` on a pull request and comments the Markdown report, updated in place on later pushes. A run that could not complete is commented with its error. Inputs for the version, base, head, intent, extra arguments and working directory. Outputs `result` and `report`.

## 0.1.0

### Minor Changes

- 4c53e61: Coverage-based impact map: when a run builds a base it hasn't seen, PRWitness also records which source files each flow executes on the server (`NODE_V8_COVERAGE` and `v8.takeCoverage()`, traced back through the build's source maps, one fresh server per flow). Later runs against that base use it together with the import graph, so a change to an API route or another file no page imports no longer runs every flow. `prwitness impact` uses it too.
- 4c53e61: Flow `visit` types: `repeat` (a second load in the same browser, warm caches) and `navigate` (load `from`, click `link`, time from the click to content, with `prefetch: false` to block Next.js router prefetches). Impact analysis counts the start page too. The example app has one of each.
- 4c53e61: `scripts/detection-limit.sh` and a manual **Detection limit** workflow measure how small a planted delay is caught. Laptop results in `docs/detection-limit.md`: 5 ms caught 5/5, no false positives in 10 no-change runs.
- 4c53e61: JSON Schema for run records: `prwitness schema`, and `schema/run.schema.json` in the package. The TypeScript types are inferred from the same Zod schema, so they can't drift.
- 4c53e61: Claude Code plugin and marketplace manifests (`/plugin install prwitness --marketplace halilkesgin/prwitness`), and the skills install with `npx skills add halilkesgin/prwitness`.
- 4c53e61: Empty and loading states: a visit that ends in the flow's `empty` state (default `[data-prwitness-ready="empty"]`) is reported as such instead of timing out or being timed as content, and a `ready` match inside `aria-busy="true"` does not count. New `empty-list` example scenario.
- 4c53e61: `hydration_ms` metric: time from the ready element appearing to React committing it hydrated, so client-side work that delays interactivity is caught even when content shows up on time. N/A on pages without React. New `slow-hydration` example scenario.
- 4c53e61: Run records include each version's lockfile hash (`base.lockHash`, `head.lockHash`) and the PostgreSQL server version (`env.postgres`). The Markdown report footer names the PostgreSQL version.
- 4c53e61: The skills call `npx prwitness` directly and take the base from `default_base`, so they work without `init` rewriting them.
- 4c53e61: Console and page error text is masked before it is stored: tokens, cookies, credentials in URLs, secret key/value pairs, emails, card-like numbers and long opaque keys.

### Patch Changes

- 4c53e61: The CLI ships as one bundled file built with tsdown: the npm package has 8 files instead of over 30.
- cbc762f: Clearer setup errors inside agent sandboxes: a read-only `.git` and a Chromium that is installed but cannot start now say so and suggest running outside the sandbox, instead of suggesting `npx playwright install`. The verify skill tells agents to ask for that rather than replace verification with manual checks.

## 0.1.0-alpha.1 — 2026-12-18

Not published to npm; the next publish includes these changes.

### Changed

- README: install in your own app with `npx prwitness@next init` instead of a local checkout.
- CI: `actions/setup-node` v7 and `actions/upload-artifact` v7.

## 0.1.0-alpha.0 — 2026-12-18

First preview release, published to npm under the `next` tag.

### Added

- `prwitness verify`: runs base and head (default: the working tree) in git worktrees, measures page time, TTFB, SQL queries, network requests and console errors, and reports changes beyond the noise band.
- Noise band from two independent base servers (A/B) plus a Mann–Whitney significance check.
- Impact analysis for Next.js App Router: changed files → affected flows via the import graph, conservative fallback to all flows.
- Intent files with `expected` / `unexpected` / `contradicts` / `missing` verdicts and `must_not_change` flows.
- Detection of edited test assertions.
- `prwitness init`, `show`, `report`, `impact` and `intent check` commands.
- Agent output format within a token budget, Markdown report, JSON run records and `git notes` summaries.
- Agent Skills: `prwitness-verify` and `prwitness-intent`.
- Example Next.js + Postgres app with scenario patches, and an end-to-end test.
