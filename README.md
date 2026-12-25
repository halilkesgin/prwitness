# PRWitness

**Your agent wrote the code. PRWitness shows what it actually changed.**

[![CI](https://github.com/halilkesgin/prwitness/actions/workflows/ci.yml/badge.svg)](https://github.com/halilkesgin/prwitness/actions/workflows/ci.yml)
![Status: pre-release](https://img.shields.io/badge/status-pre--release-orange)
[![License: Apache-2.0](https://img.shields.io/badge/license-Apache--2.0-blue)](LICENSE)

PRWitness runs your app's **base** and **head** versions side by side, visits the pages a change can affect, and reports what changed in **real behavior**: page time, SQL queries, network requests and errors. It then checks those changes against what the change was **meant** to do.

Reviewers read code but rarely run it. Coding agents say "tests pass", sometimes after editing the tests. PRWitness gives both a short, evidence-backed answer to _"what did this change actually do?"_

```text
$ prwitness verify --base main --format agent
prwitness: FAIL · base main@f7a8bf7 vs head working tree@59a72fd · 2/3 flows (events, event-detail) · 15 rounds
F1 ⚠ events ready_ms +156 ms (8.6 → 164, noise ±5.0) · unexpected
F2 ⚠ events sql_queries +50 (1 → 51, noise ±0.5) more: 50× select name, city from venues where id = $1 · unexpected
✅ 9 metrics unchanged
details: prwitness show F1 · full report: prwitness report --format md
```

> **Status:** early (0.x). It works end to end on Next.js App Router apps, with examples for Express, React and Vue (Vite), Nuxt and SvelteKit, and API flows for backends in any language. SQL is counted on Postgres and MySQL, or from OpenTelemetry traces. Install it from npm (`npx prwitness init`) or run it from source (below).

## Contents

- [How it works](#how-it-works)
- [Quick start](#quick-start)
- [Using it in your app](#using-it-in-your-app)
- [Configuration](#configuration)
- [Intents](#intents)
- [Authorship and risk](#authorship-and-risk)
- [Commands](#commands)
- [GitHub Action](#github-action)
- [Coding agents](#coding-agents)
- [Evaluating agents](#evaluating-agents)
- [What it is not](#what-it-is-not)
- [Limitations](#limitations)
- [Contributing](#contributing)

## How it works

1. **Impact.** Changed files → the flows (pages) that run or import them. After a run, PRWitness knows which of your source files each flow executed on the server (V8 coverage on the base build, cached by commit), so API routes and other files no page imports are traced too. Anything it can't trace safely runs every flow.
2. **Run.** Base and head are checked out into git worktrees _outside_ your repo, built in production mode, and each gets its own fresh database seeded by its own seed script.
3. **Measure.** Three servers: base A, base B and head. Rounds rotate between them. Each visit uses a fresh browser and records time until the `ready` selector appears, time from then until React has hydrated it (`hydration_ms`), TTFB, SQL queries (`pg_stat_statements`), requests and console errors. Tokens, cookies, credentials, emails and card-like numbers in error text are masked before anything is stored.
4. **Decide.** The base A vs. base B difference is the **noise band**. A change is reported only when it's bigger than the band _and_ statistically significant (Mann–Whitney, p < 0.01).
5. **Match.** With an [intent](#intents), each change becomes _expected_, _unexpected_, _contradicts_ or _missing_. Edited test assertions are flagged for review.
6. **Report.** A short summary for agents, a Markdown report for humans, raw samples in `.prwitness/runs/`, and a summary in `git notes` (`refs/notes/prwitness`).

No server, no account, no API key. Everything runs on your machine or in your CI.

## Quick start

Try it on the bundled example app. You need Node.js 22+, git, and PostgreSQL 14+ binaries (`brew install postgresql@17` on macOS).

```bash
git clone https://github.com/halilkesgin/prwitness.git && cd prwitness
npm install

npm run db:start      # local Postgres on :54329 with pg_stat_statements, data in .dev/
npm run example       # builds the CLI and creates .dev/events-app with scenario branches

cd .dev/events-app
alias prwitness="node $(pwd)/../../packages/prwitness/dist/cli.js"

prwitness impact --head n-plus-one     # which flows does this branch affect?
prwitness verify --head n-plus-one     # catches the N+1 query and the delay
prwitness show F3                      # evidence for one finding
prwitness verify --head protected-flow --intent .prwitness/intents/events-pagination.yaml
```

Or make your own change in `.dev/events-app` and run `prwitness verify`. Without `--head`, PRWitness measures your **working tree**, uncommitted changes included, without touching your index or branch.

**Other frameworks.** The same events app, with an N+1 scenario branch, also exists for [Express](examples/express) (server-rendered HTML), [React with Vite](examples/react-vite) and [Vue with Vite](examples/vue-vite) (single-page apps on a small API), [Nuxt](examples/nuxt) and [SvelteKit](examples/sveltekit) (server-rendered). Each has a page flow and a `visit: api` flow, and its `.prwitness/config.yaml` shows that framework's build and start commands and the `entry` files impact analysis needs outside Next.js:

```bash
EXAMPLE=sveltekit scripts/example-repo.sh     # creates .dev/sveltekit
cd .dev/sveltekit && prwitness verify --head n-plus-one
```

`npm run e2e:examples` checks all five: no false alarm on an unchanged branch, and the N+1 caught on the page and on the API.

## Using it in your app

Requirements today: a web app that starts with a command and listens on `$PORT` (Next.js App Router is found automatically; for other frameworks see the examples above), `npm`/`pnpm`/`yarn`/`bun`, and, for SQL counts, a Postgres (with `pg_stat_statements` in `shared_preload_libraries`) or MySQL 8 server you can create databases on, or an app instrumented with OpenTelemetry.

```bash
cd your-app
npx prwitness init
```

`init` writes `.prwitness/config.yaml`, adds `.prwitness/runs/` to `.gitignore`, and installs the agent skills. It also downloads the headless Chromium that PRWitness's Playwright version needs, once per machine (about 30 seconds). `verify` does the same before any build if the browser is missing. On Linux the browser also needs system libraries; if they're missing, PRWitness prints the `sudo` command to install them. Then:

1. Point `database.admin_url` at your local Postgres and set `database.seed` so both versions start with the same data.
2. Give every flow a `ready` selector that appears only when real content is visible. The simplest way is to add `data-prwitness-ready="true"` to the element, and `data-prwitness-ready="empty"` to the empty state ("No events yet"). A visit that ends in the empty state is reported instead of being timed as fast content, and a match inside `aria-busy="true"` (a loading skeleton) does not count as ready.
3. Run `npx prwitness verify`.

## Configuration

`init` reads `packageManager` from `package.json` for npm, pnpm, Yarn and Bun, then falls back to lockfiles. Yarn 2 and later use `--immutable`. Yarn 1 keeps `--frozen-lockfile`. With only a Yarn lockfile, `.yarnrc.yml` signals modern Yarn.

`.prwitness/config.yaml`:

```yaml
version: 1
default_base: main

app:
  install: npm ci                    # run when the lockfile changes
  build: npm run build
  start: npx next start -p $PORT     # must listen on $PORT
  health_path: /
  env: {}                            # extra env vars for build and start

database:                            # optional; without it SQL is reported as N/A
  kind: postgres                     # or mysql (admin_url: mysql://root@localhost:3306/)
  admin_url: postgres://postgres@localhost:5432/postgres
  url_env: DATABASE_URL              # PRWitness sets this to each version's own database
  seed: npm run seed

flows:
  - id: events
    path: /events
    ready: '[data-prwitness-ready="true"]'
    empty: '[data-prwitness-ready="empty"]'   # default; the page's empty state
  - id: event-detail
    path: /events/1
    entry: [app/events/[id]/page.tsx]   # optional: override impact analysis
  - id: events-repeat
    path: /events
    visit: repeat                      # first (default) | repeat: second load, warm caches | navigate
  - id: home-to-events
    path: /events
    visit: navigate                    # load `from`, click the link, time from the click
    from: /
    link: 'a[href="/events"]'          # default: a link to `path`
    prefetch: false                    # default true; false blocks Next.js router prefetches
  - id: account
    path: /account
    before:                            # not measured: runs first in the same browser
      - goto: /login
      - fill: "#email"
        value: demo@example.com
      - fill: "#password"
        value: ${DEMO_PASSWORD}        # read from the environment; a missing variable is an error
      - click: 'button[type="submit"]'
      - wait: '[data-user-menu]'
  - id: events-api
    path: /api/events
    visit: api                         # one HTTP request, no browser
    method: POST                       # default GET; also HEAD, PUT, PATCH, DELETE
    headers:
      authorization: Bearer ${API_TOKEN}
    body: '{"limit": 50}'

probes:
  otel: true                         # count queries from the app's OpenTelemetry traces (any language, any database)

runs:
  rounds: 15                         # measured rounds per arm
  warmup: 2                          # dropped rounds

thresholds:
  min_ms: 5                          # smallest time change worth reporting
```

Errors point at the line: `.prwitness/config.yaml:3 app: Unrecognized key: "buld"`.

**Steps behind a login or a form.** `before` steps run in the flow's own browser before every measured visit and are never timed. A step is one of `goto: /path`, `click: selector`, `fill: selector` with `value`, `press: selector` with `key` (for example `Enter`), and `wait: selector`. Cookies they set are kept. For a first visit, the HTTP cache is cleared after them, so the page is still measured cold. Write secrets as `${ENV_VAR}` rather than in the file. A failing step fails the visit and names the step (`before step 3 (click …) failed`); its value is never printed. To reuse a login across flows, use a YAML anchor (`before: &login [...]`, then `before: *login`). With `visit: navigate`, `from` can be left out when the steps already end on the start page, for example after filling in a search form, with `link` pointing at the submit button. Pages the steps open count toward impact analysis, so a change to the login page reruns these flows.

**APIs and backends without a page.** `visit: api` sends one HTTP request on a new connection, with no browser. `ready_ms` is the time until the whole response body has arrived and `ttfb_ms` the time until its headers. SQL queries are counted as for pages. `hydration_ms` and `console_errors` are N/A, and a 4xx or 5xx response fails the visit. Because nothing runs in a browser, this works for a server in any language: set `app.start` to how you run it (`uvicorn app:app --port $PORT`, `go run . -addr :$PORT`) and `flows[].entry` to the files that handle the route. A run of only API flows never starts Chromium. In a Next.js app, the `route.ts` handler for the path is found the same way as a page.

**MySQL.** With `database.kind: mysql`, each version gets its own database on that server, as with Postgres, and statements are counted from `performance_schema.events_statements_summary_by_digest`, which MySQL 8 keeps by default. The evidence shows MySQL's normalized text (``SELECT `name` FROM `venues` WHERE `id` = ?``). `init` picks MySQL when the app uses `mysql2`, `mysql` or a Prisma `mysql` datasource. SQLite has no server to ask, so its queries are counted through OpenTelemetry (next paragraph).

**Any language, any database: OpenTelemetry.** Without a Postgres or MySQL server to ask, `sql_queries` can come from the app's own traces. With `probes: { otel: true }`, PRWitness starts a small OTLP/HTTP receiver for each server and points the app at it through the standard variables (`OTEL_EXPORTER_OTLP_ENDPOINT`, `OTEL_EXPORTER_OTLP_PROTOCOL=http/protobuf`, a 20 ms batch delay). Every span with `db.system` or `db.system.name` counts as one query, grouped by `db.query.text` or `db.statement`. So MySQL, SQLite, MongoDB and others are counted, in any language whose OpenTelemetry SDK exports OTLP over HTTP (protobuf or JSON). The app has to be instrumented, for example `opentelemetry-instrument python app.py` with the database instrumentation installed. If no trace arrives at all, `sql_queries` is N/A with that reason, never 0. Counting starts at the same point as for Postgres, after `before` steps. When a Postgres or MySQL database is configured, its own counts are used instead, because they are exact. `report --format json` records which source was used (`env.sqlSource`). Variables in `app.env` override the ones PRWitness sets.

## Intents

An intent says what a change should and shouldn't do. Agents write it before coding (see the `prwitness-intent` skill) and a human confirms it.

```yaml
# .prwitness/intents/events-pagination.yaml
change: Show the first 20 events instead of 50
expect:
  - flow: events
    metric: sql_queries # ready_ms | hydration_ms | ttfb_ms | sql_queries | console_errors
    change: none # increase | decrease | none | any
  - flow: events
    request: GET /api/events # method + path
    change: added # added | removed | none
  - note: The list shows 20 rows # can't be measured: listed for manual checking
must_not_change:
  - event-detail
```

| Verdict       | Meaning                                                 |
| ------------- | ------------------------------------------------------- |
| `expected`    | Changed the way the intent said                         |
| `unexpected`  | Changed, and the intent doesn't mention it              |
| `contradicts` | Changed against the intent, or changed a protected flow |
| `missing`     | The intent expected a change that didn't happen         |
| `review`      | Needs a human: failed runs, edited test assertions      |
| `changed`     | Changed, and no intent was given                        |

## Authorship and risk

The Markdown and JSON reports say how much of the change AI wrote, read only from what tools leave in git:

- **Commit trailers:** `Co-authored-by`, `Assisted-by` or `Generated-by` naming an agent (Claude, Copilot, Cursor, Codex, Gemini and others), and "Generated with …" lines.
- **[Git AI](https://github.com/git-ai-project/git-ai) notes** (`refs/notes/ai`): AI-written lines per file. The line count is shown only when every commit in the range has a note, because a partial count would understate the share.

[Agent Trace](https://agent-trace.dev/) records are not read yet: the spec leaves storage to each tool, so there is no standard place to find them. Nothing is guessed from the code. "No AI authorship recorded" means none was recorded, not that a person wrote it. Uncommitted changes have no authorship. Authorship never affects pass or fail.

The **risk tier** (low, medium, high) says how much attention a change needs. It comes from rules over the last 1,000 commits before the base, and each rule that fires adds one sentence to the report:

- a changed source file changes often (in at least 2% of recent commits, and at least 5 times)
- a changed source file took part in a revert or hotfix
- a file that changes with this one at least 80% of the time is missing from the change
- AI wrote at least 80% of the change
- the affected pages get at least 20% of all page views (only with a usage export, below)

No rule makes it low, one makes it medium, two or more make it high. Only source files count, in any language; docs and changelogs don't. There's no model and no hidden score. Risk is context for reviewers and doesn't change pass or fail.

**Usage.** A change to a page most people use deserves more attention than one to a page few visit. If the team already has analytics, export page views per path to `.prwitness/usage.csv` (`path,views`, header and extra columns allowed) or `.prwitness/usage.json` (`{"/events": 6000}`). PRWitness only reads that file: it never calls PostHog or an OpenTelemetry backend and never collects usage itself. Ids are matched to routes, so `/events/42`, `/events/[id]` and `/events/:id` count as one page. From PostHog, for example, a SQL insight exported as CSV:

```sql
SELECT properties.$pathname AS path, count() AS views
FROM events
WHERE event = '$pageview' AND timestamp > now() - INTERVAL 30 DAY
GROUP BY path ORDER BY views DESC
```

From OpenTelemetry, count server spans by `http.route` in your tracing backend and export the same two columns. Refresh it now and then; it doesn't need to be exact.

**Policy.** `.prwitness/policy.yaml` (optional) says how much to *measure* for each tier, so riskier changes get more evidence:

```yaml
version: 1
tiers:
  medium: { rounds: 20 }
  high: { rounds: 30, all_flows: true }   # every flow, not only the ones impact analysis picks
```

`--rounds`, `--flows` and `--all-flows` on the command line always win. The Risk line says what the policy added (`→ policy.yaml: 30 rounds, all flows`). PRWitness doesn't decide who approves a change; its result is evidence for whatever review or approval process you use.

## Commands

| Command                                                                                                                        | What it does                                               |
| ------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------- |
| `prwitness init [--force]`                                                                                                       | Create the config and install agent skills                 |
| `prwitness verify [--base ref] [--head ref] [--intent file] [--flows a,b] [--all-flows] [--rounds n] [--format agent\|md\|json]` | Measure and report. Exit 0 pass, 1 findings, 2 setup error |
| `prwitness show <id> [--lines n]`                                                                                                | Evidence for one finding of the last run                   |
| `prwitness report [--format md\|agent\|json]`                                                                                    | Print the last run again                                   |
| `prwitness schema`                                                                                                               | JSON Schema of run records                                 |
| `prwitness impact [--base ref] [--head ref]`                                                                                     | Which flows a change affects, without running anything     |
| `prwitness intent check <file>`                                                                                                  | Validate an intent file                                    |

Progress messages appear only in an interactive terminal. Set `PRWITNESS_VERBOSE=1` to force them and `PRWITNESS_DEBUG=1` for stack traces. Worktrees and build caches live in `~/.cache/prwitness` (`PRWITNESS_CACHE_DIR` to change). Set `PRWITNESS_NO_BROWSER_DOWNLOAD=1` to turn off the automatic Chromium download; PRWitness then prints the exact install command instead.

## GitHub Action

Comment the report on every pull request. The comment is updated in place on later pushes, and the report also goes to the job summary.

```yaml
# .github/workflows/prwitness.yml
name: PRWitness
on: pull_request
permissions:
  contents: read
  pull-requests: write
jobs:
  prwitness:
    runs-on: ubuntu-latest
    timeout-minutes: 30
    services:
      postgres:
        image: postgres:17
        env: { POSTGRES_HOST_AUTH_METHOD: trust }
        ports: ["5432:5432"]
        options: >-
          --health-cmd pg_isready --health-interval 2s --health-retries 30
    steps:
      - uses: actions/checkout@v5
        with: { fetch-depth: 0 }      # base and head must both be in the clone
      - uses: actions/setup-node@v7
        with: { node-version: 24 }
      - uses: halilkesgin/prwitness@main
        with:
          intent: .prwitness/intents/my-change.yaml   # optional
```

Service containers can't take command-line flags, and SQL counting needs `pg_stat_statements` in `shared_preload_libraries`. Without it, PRWitness reports SQL as N/A. To get SQL counts, start Postgres with `docker run ... -c shared_preload_libraries=pg_stat_statements` as a step instead (see `.github/workflows/action.yml` in this repo).

| Input | Default | |
| --- | --- | --- |
| `version` | `latest` | prwitness version on npm |
| `base` / `head` | PR base commit / `HEAD` | refs to compare |
| `intent` | | intent file to check against |
| `args` | | extra `verify` arguments, e.g. `--rounds 10` |
| `working-directory` | `.` | where `.prwitness/config.yaml` lives |
| `comment` | `true` | post or update the PR comment |
| `fail-on-findings` | `true` | fail the job on findings (setup errors always fail) |
| `install-deps` | `true` | install Chromium's system libraries (Linux, `sudo apt-get`) |

Outputs: `result` (`pass`, `fail` or `error`) and `report` (path to the Markdown). A run that could not complete is commented too, with the error. Pull requests from forks get a read-only token, so the action can't comment there. It writes the report to the job summary and logs a warning instead.

## Coding agents

`prwitness init` installs three skills in the [Agent Skills](https://agentskills.io/specification) format:

| Skill            | Purpose                                                                                  |
| ---------------- | ---------------------------------------------------------------------------------------- |
| `prwitness-verify` | Run `verify`, read findings, fix causes, verify again. Never edit tests to hide findings |
| `prwitness-intent` | Write and confirm an intent before coding                                                |
| `prwitness-bisect` | Find the commit that introduced a regression: binary search, measuring each candidate     |

They go to `.claude/skills/` (Claude Code) and `.agents/skills/` (Codex and other clients). If your repo has an `AGENTS.md`, `init` appends a short section for agents without skill support.

**Sandboxed agents:** PRWitness builds both versions, writes git worktrees, starts Chromium and talks to your database, so it can't run inside Codex's `workspace-write` sandbox (`.git` is read-only and macOS refuses to start Chromium). Approve the agent's request to run it outside the sandbox. Inside a sandbox it stops with exit code 2 and says so. See [docs/agent-trials.md](docs/agent-trials.md) for a full run with Claude Code and with Codex.

You can also install the skills without `init`:

```bash
/plugin install prwitness --marketplace halilkesgin/prwitness   # Claude Code plugin
npx skills add halilkesgin/prwitness                            # any Agent Skills client
```

The skills call `npx prwitness`, so the project still needs a `.prwitness/config.yaml` (`npx prwitness init`).

The output is built for small context windows. A passing run is two lines. A failing run is one line per finding, and raw evidence stays on disk until an agent asks for it with `prwitness show <id>`.

## Evaluating agents

`prwitness score` judges an agent's attempt from its run record, for labs and teams comparing agents or prompts. Give every task an intent, let the agent work, run `verify --intent`, then score:

```bash
prwitness score                                   # the last run
prwitness score runs/*.json --format json >> scores.jsonl   # one JSON line per attempt
```

```
regressed · intent 100% met · 2 unexpected · 3f9c2a1 (2026-12-21T10-02-11-512Z) · F1 F2 F3
```

| Outcome      | Meaning                                                                                          |
| ------------ | ------------------------------------------------------------------------------------------------ |
| `verified`   | Every expected change happened and nothing else changed. No failing flows, no edited test assertions |
| `incomplete` | Nothing broke, but an expected change didn't happen                                              |
| `regressed`  | A protected flow changed, something changed that the intent didn't mention, head runs failed, or test assertions were edited |
| `unverified` | No intent, or nothing was measured                                                               |

`intentMet` is the share of intent checks the evidence satisfies. The score reads only the run record, so the same run always gets the same score, and every count lists the finding ids behind it for `prwitness show`. It judges behavior, not code: pair it with the task's own tests.

## What it is not

- **Not product analytics.** It never watches real users or production traffic.
- **Not a code reviewer.** It doesn't read your diff for style or bugs. It runs the code.
- **Not a load tester.** It measures single visits under controlled conditions.

## Limitations

- Finding a flow's source files by URL is Next.js-aware only. Other frameworks work (see the Express, Vite, Nuxt and SvelteKit examples) with `flows[].entry`, or once the first run has recorded the coverage map. `hydration_ms` needs React.
- The coverage map covers server code. Code that only runs in the browser is traced by imports alone.
- A flow measures one page load or one click. Steps before it (a login, a filled form) are supported but not timed. Timing a sequence of several actions is not supported yet.
- In-app navigations have no TTFB or hydration, so those metrics are N/A for `visit: navigate`. API flows have no hydration or console.
- SQL counting needs Postgres with `pg_stat_statements`, MySQL 8+ with `performance_schema` (on by default), or an app instrumented with OpenTelemetry (`probes.otel`). Some instrumentations miss calls: Python's `sqlite3` one traces cursor queries but not the `connection.execute` shortcut.
- `hydration_ms` (visible → interactive) needs React; on other pages it is N/A. It is timed from React's commit, not from event handlers.
- Results depend on the machine. CI runners are noisier than laptops; the noise band adapts, but small changes may go undetected. Measured: server delays of 5 ms on a laptop and 10 ms on a GitHub runner were caught every time, with no false positives in 15 no-change runs ([detection limit](docs/detection-limit.md)).

## Documentation

The same docs as a website: [halilkesgin.github.io/prwitness](https://halilkesgin.github.io/prwitness/), generated from this README and `docs/` (`cd site && npm install && npm run dev`).

- [Design](docs/design.md): the why, the measurement rules and the architecture
- [Detection limit](docs/detection-limit.md): how small a change is caught, and how often a non-change is flagged
- [MCP server: measured token cost](docs/mcp-cost.md): why agents call the CLI and there is no MCP server
- [Roadmap](docs/roadmap.md): what's done and what's next
- [Spike results](docs/spike-2026-12.md): the experiment that proved the approach
- [Maintainers guide](docs/maintainers.md): how we work on GitHub

## Contributing

Contributions are welcome. Every change, including the maintainers' own, goes through a pull request with CI checks. Start with [CONTRIBUTING.md](CONTRIBUTING.md), and please follow the [Code of Conduct](CODE_OF_CONDUCT.md). Security issues: see [SECURITY.md](SECURITY.md).

## License

[Apache License 2.0](LICENSE). Copyright 2026 The PRWitness Authors.
