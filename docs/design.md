# PRWitness

> Your agent wrote the code. PRWitness shows what it actually changed.

**Status** — Working locally as of December 18, 2026: the CLI, skills, example app and tests are in this repository. Not yet published to npm. See the [roadmap](roadmap.md).

**Short description (GitHub)** — Open-source, zero-cost verification for AI-written pull requests: run both versions, diff real behavior, check it against intent.

**Previous names** — BenchSage (its performance measurement idea is now part of PRWitness), then ProofPR, renamed on December 18, 2026 because an existing AI pull-request tool already uses that name (npm `proof-pr`).

[Roadmap](roadmap.md) · [Spike results](spike-2026-12.md)

---

## 1. PRWitness in one sentence

PRWitness **actually runs** the code of a pull request on the old version (base) and the new version (head). It measures what changed in the app's **behavior**: time (ms), network requests, database queries and errors. Then it checks those changes against **what the PR was meant to do**, and reports them with evidence.

Today a reviewer reads the code but doesn't run it. An agent says "tests pass", but it may have written or edited those tests itself. PRWitness closes that gap.

## 2. Glossary

| Term              | Meaning                                                                                                                                |
| ----------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| **base**          | The code before the PR, usually the `main` branch                                                                                      |
| **head**          | The new code in the PR                                                                                                                 |
| **worktree**      | A git feature that opens a second working folder from the same repo. base and head run side by side without interfering                |
| **flow**          | A measured user scenario. Example: "open the events list page, wait until the first row appears"                                       |
| **probe**         | A plugin that measures one thing: time, network, SQL, console, screen                                                                  |
| **noise band**    | The natural difference you get even when the same code runs twice. Example: ±20 ms. A difference inside the band counts as "no change" |
| **intent**        | A short YAML file that says what the PR should change and what it must not change                                                      |
| **N+1 query**     | One database query per row in a list. A common cause of slowness                                                                       |
| **risk tier**     | How much attention a change needs: low, medium, high                                                                                   |
| **evidence pack** | The JSON record of every measurement taken for one PR                                                                                  |
| **skill**         | A `SKILL.md` file that tells an agent how to do a task. Claude Code, Codex and others read it                                          |

## 3. Why now?

Going into 2027, the bottleneck in software is no longer writing code. It is verifying the code that gets written.

- AI writes 42% of committed code, projected to reach 65% in 2027. 96% of developers don't fully trust AI code, but only 48% always check it. ([Sonar](https://www.sonarsource.com/company/press-releases/sonar-data-reveals-critical-verification-gap-in-ai-coding/))
- 89% of organizations have had an AI-related production incident. Only 45% of engineering leaders can trace AI activity to code changes. ([Qodo](https://www.qodo.ai/blog/state-of-ai-code-quality-report-2026/))
- Agents open PRs faster than senior engineers can review them. Risk-based approvals are expected to become standard in 2027. ([DEV](https://dev.to/simon_knight/the-code-is-written-now-comes-the-hard-part-four-sdlc-predictions-for-2027-26c4), [Lumenalta](https://lumenalta.com/labs/2026-changed-how-we-build-software-2027-will-change-how-we-engineer))
- AI labs have started measuring how agents struggle with long-running, evolving codebases and how they can game tests. ([arXiv](https://arxiv.org/html/2606.05608v1), [SWE-Marathon](https://arxiv.org/pdf/2606.07682))

Note: some of these surveys come from companies that sell review tools, so they may overstate the problem. The direction is consistent, though.

## 4. What PRWitness does and doesn't do

| Does                                                                              | Doesn't                                                                     |
| --------------------------------------------------------------------------------- | --------------------------------------------------------------------------- |
| Runs the base and head versions of a PR on your machine or in CI                  | Watch your real users. It is not product analytics like Mixpanel or PostHog |
| Measures time, network, SQL, error and screen differences in synthetic test flows | Collect production traffic or store personal data                           |
| Matches the differences against the PR's intent                                   | Fix the code. Your agent does the fixing                                    |
| Finds the flows affected by the changed files and runs only those                 | Need a server, an account or a paid API                                     |
| Uses a policy file to decide how much evidence each risk tier needs               | Promise speedups it hasn't measured                                         |

**Optional** — If a team already uses OpenTelemetry or PostHog, PRWitness reads an export of page views per path (`.prwitness/usage.csv`) to answer "are the pages this change reaches used often?" The answer feeds the risk tier. PRWitness only reads the file, never calls those services and never collects usage.

## 5. How it works

```text
1. Intent     Before coding, the agent writes intent.yaml. The developer approves it.
2. Code       The agent makes the change.
3. Impact     Changed files → the flows that use those files.
4. Run        base and head start in separate worktrees, in production mode.
              Flows run alternately. base runs twice (noise measurement).
5. Diff       Time, network, SQL, console and screen are compared. Noise is removed.
6. Match      Each difference is checked against intent: expected / unexpected / missing.
7. Risk       A risk tier is computed from git history. The policy sets the evidence needed.
8. Report     The evidence pack is written to git notes. The agent reads a short summary;
              the developer sees a Markdown table or a PR comment.
```

### From a changed file to the affected flows

Running every flow on every PR is slow, so PRWitness runs only the affected ones.

- **Coverage map** — the first time a run builds a base, PRWitness records which source files each flow executes on the server: `NODE_V8_COVERAGE` plus `v8.takeCoverage()` through a small `--require` hook, traced back through the build's source maps. Each flow gets a fresh server, because module-level code runs once per process. The map is cached by commit SHA. Browser coverage is not recorded yet: production client bundles ship without source maps.
- **Import graph** — PRWitness also follows the import chain from each flow's page. A file affects a flow if either method links them, so the coverage map only adds precision; it never drops a flow the import graph finds.

## 6. Example: `events.ts` changed

The numbers are made up.

### Step 1 — Impact analysis

```text
events.ts changed
  → used by flows: events-list, event-detail, checkout
  → not used by:   blocked-users, settings   (skipped)
```

### Step 2 — Run

The 3 affected flows run 15 rounds each on base and head, in production mode, alternating. First visit and repeat visit are measured separately.

### Step 3 — What the agent sees (about 10 lines)

```text
prwitness: events.ts affects 3 flows · 15 runs each · noise ±20 ms
F1 ⚠ events-list first visit +310 ms (1,240 → 1,550 ms) — unexpected
F2 ⚠ events-list SQL queries 4 → 54 (N+1 in getEvents) — unexpected
F3 ✅ event-detail no change (±12 ms, within noise)
F4 ✅ checkout request /api/events/:id unchanged
F5 🔎 events.test.ts expected value edited by agent
FAIL risk=medium · details: prwitness show F1
```

### Step 4 — What the developer sees

| Flow                           | base (median) | head (median) |         Change | Noise band | Verdict         |
| ------------------------------ | ------------: | ------------: | -------------: | ---------: | --------------- |
| Events list, first visit       |      1,240 ms |      1,550 ms | +310 ms (+25%) |     ±20 ms | ⚠️ Slower       |
| Events list, repeat visit      |        380 ms |        395 ms |         +15 ms |     ±18 ms | ✅ Within noise |
| Event detail                   |        640 ms |        652 ms |         +12 ms |     ±15 ms | ✅ No change    |
| Events list SQL query count    |             4 |            54 |            +50 |          0 | ⚠️ N+1          |
| Network requests (events list) |             6 |             6 |              0 |          — | ✅              |
| Console errors                 |             0 |             0 |              0 |          — | ✅              |

**Likely cause** — `getEvents()` now calls `getVenue()` inside a loop for every event (`events.ts:42`), so there is one query per event. About 280 of the 310 ms comes from those queries.

### Step 5 — Optional function benchmark (V1)

If `events.ts` contains pure functions, PRWitness can also benchmark them directly on base and head:

| Function                      |    base |    head |       Change |
| ----------------------------- | ------: | ------: | -----------: |
| `groupByDate` (1,000 events)  | 0.42 ms | 0.44 ms | Within noise |
| `formatEvents` (1,000 events) |  1.1 ms |  3.8 ms |     ⚠️ +245% |

### Step 6 — Closing the loop

The agent reads the details of `F2`, batches the `getVenue` calls into a single query and runs PRWitness again. The report turns green and the evidence pack is attached to the PR.

## 7. Intent

The agent writes this file from plain language and the developer only approves it. The CLI checks the checkable rules deterministically. Items that can't become a rule are marked "verify manually" and never count as passed.

```yaml
# .prwitness/intents/events-pagination.yaml
change: Add pagination of 20 to the events list
flows: [events-list]
expect:
  - ui: "the list shows at most 20 rows on first load"
  - network: "GET /api/events gains a page parameter"
  - perf: "first direct visit time does not increase"
must_not_change:
  - "event detail and checkout flows"
  - "network requests on other routes"
```

The intent file is optional for small PRs. Without one, PRWitness reports the differences but doesn't classify them as expected or unexpected.

## 8. Risk and policy

The **risk tier** comes from git history using explainable rules, with no model or API:

- How often the touched files change
- Files that change together. Example: "when `events.ts` changes, `venues.ts` changes too, 80% of the time"
- Past reverts and hotfixes
- The share of lines written by AI, read from Agent Trace, Git AI notes or commit trailers

The **policy** sets which evidence each risk tier requires:

```yaml
# .prwitness/policy.yaml
tiers:
  low: { require: [flows] }
  medium: { require: [flows, network, intent_match] }
  high: { require: [flows, network, sql, perf, intent_match], human_approval: true }
rules:
  - paths: ["auth/**", "billing/**"]
    min_tier: high
  - ai_line_ratio_above: 0.8
    raise_tier: 1
```

## 9. Measurement rules

Inherited from BenchSage. These are what make the reports trustworthy.

| Scenario           | Start and end                                                               | Conditions                                           |
| ------------------ | --------------------------------------------------------------------------- | ---------------------------------------------------- |
| First direct visit | From navigation start until the page is usable                              | New browser context, same test account, server ready |
| Repeat visit       | From a new full-page navigation to the same URL until the same ready signal | Same browser context, one completed visit before it  |
| In-app navigation  | From clicking the link until the target page is usable                      | Prefetch on and off as separate experiments          |

- The **ready signal** is the moment real content is visible and interactive. A loading skeleton doesn't count. An empty list is a separate scenario.
- Build time, server startup and CLI startup are **never** counted in page time.
- base and head run **alternately**. Warm-up rounds are kept separate.
- base runs **twice**. The base-vs-base difference gives the noise band.
- Every run records the commit, lockfile, browser, OS, hardware, dataset and cache state. Mismatched environments are never compared without a warning.
- Reports show the median, spread, and successful and failed round counts. If there are too few samples, P95 is left out and the report says so. Timeouts are never hidden.
- Change (%) = (new − old) / old × 100. If the old value is zero, only the absolute difference is given.
- A metric that can't be measured is reported as **N/A with a reason**.
- Cookies, access tokens and personal data never enter the records. Noisy fields like UUIDs and timestamps are masked.

## 10. Components

| Component    | Job                                                                                  |
| ------------ | ------------------------------------------------------------------------------------ |
| `intent`     | Intent schema and checker                                                            |
| `runner`     | Opening worktrees, building, starting servers, timeouts and cleanup                  |
| `impact`     | Finding the flows affected by changed files: coverage map and import graph           |
| `probes`     | Time, network, SQL, console, screen. Each probe declares the metrics it supports     |
| `diff`       | Noise band, base vs. head difference, field masking                                  |
| `risk`       | Risk tier from git history                                                           |
| `provenance` | Reading AI authorship records (Agent Trace, Git AI, commit trailers)                 |
| `policy`     | Checking the evidence required for each risk tier                                    |
| `store`      | Saving the evidence pack under `refs/notes/prwitness` and `.prwitness/runs/`             |
| `report`     | Short agent output, Markdown, GitHub PR comment. All from the same JSON              |
| `skills`     | `verify-change` (main skill), `write-intent`, `explain-finding`, `bisect-regression` |

## 11. Token budget

**Principle** — The deterministic CLI does the heavy work. Only a short summary that affects decisions enters the agent's context. Raw evidence stays on disk and is fetched by ID.

| Decision                                                                               | Why it saves tokens                                                             |
| -------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| `--format agent` prints at most about 40 lines, one line per finding with an ID (`F3`) | Logs, HAR files, DOM and screenshots never enter the context                    |
| Details on demand: `prwitness show F3`                                                   | The agent reads only the finding it's investigating                             |
| All green means one line and exit code 0                                               | No report to read on a passing PR                                               |
| Only the affected flows run                                                            | Fewer findings, shorter output, less waiting                                    |
| No MCP server. The agent calls the CLI through the shell ([measured](mcp-cost.md))      | MCP tool schemas load into every session. A CLI costs nothing until it's called |
| Short `SKILL.md`, details under `references/`                                          | Only the name and description load at startup                                   |
| base results cached by commit SHA                                                      | The same base never runs twice                                                  |
| Short, actionable errors: `intent.yaml:7 unknown field 'netwrk'`                       | No stack traces to read                                                         |

**Target** — tool output for a typical PR's verification loop stays under 5,000 tokens. Not measured yet; it will be enforced as an upper bound in tests.

## 12. Installation

Two pieces get installed: the **CLI** (an npm package) and the **skills** (`SKILL.md` folders). The skills are written once, in the open [Agent Skills](https://agentskills.io/specification) format.

### Recommended

```bash
npx prwitness init
```

`init` does the following:

1. Detects the project: framework, package manager, database.
2. Detects which agents are present: `.claude/`, `.agents/`, `.codex/`, `.cursor/`, `.gemini/` and installed CLIs.
3. Writes the skills into the right folders and lists the files it wrote.
4. Writes a sample `policy.yaml` and a first flow draft under `.prwitness/`.
5. Optionally adds a GitHub Action file.

### Per agent

| Agent                                 | Installing the skills                                                                                                                                             |
| ------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Many agents at once                   | `npx skills add <org>/prwitness` ([npx skills](https://agenticskills.io/learn/npx-skills-cli))                                                                      |
| Claude Code                           | `/plugin marketplace add <org>/prwitness`, then `/plugin install`. Manually: `.claude/skills/` ([docs](https://code.claude.com/docs/en/discover-plugins))           |
| Codex                                 | `.agents/skills/` in the repo, `~/.agents/skills/` for personal skills. It does not read `.claude/skills` ([source](https://www.testmuai.com/blog/codex-skills/)) |
| Cursor, Gemini CLI, Copilot, OpenCode | Sources conflict. Each one gets tested by hand before release                                                                                                     |
| Antigravity                           | `SKILL.md` support not confirmed. Fallback: `AGENTS.md`                                                                                                           |
| Any tool without skill support        | A short note in `AGENTS.md`: "run `npx prwitness verify --format agent`"                                                                                            |

Agent folder paths change often, so `init` keeps them in one table and CI runs an install test for each agent.

### CLI

- Try it: `npx prwitness@latest verify`
- Keep it: `pnpm add -D prwitness`. The version is pinned in `package.json`.
- First run: `init` (or `verify`, before any build) downloads the headless Chromium that the bundled Playwright needs, with that Playwright's own installer so the build always matches. Only the headless shell is installed.

## 13. Tech stack

Criteria: zero cost, few dependencies, fast `npx` startup, tools the target audience already knows.

| Layer                      | Choice                                                                                                       | Why                                                                               |
| -------------------------- | ------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------- |
| Language and runtime       | TypeScript strict, Node.js 22 and 24 LTS                                                                     | The target audience uses the same language                                        |
| Monorepo                   | npm workspaces (one `prwitness` package for now)                                                               | No extra tool for contributors. Split into packages when a second adapter arrives |
| CLI                        | Commander.js                                                                                                 | Small and stable                                                                  |
| Schemas                    | Zod, with JSON Schema generated from it                                                                      | One source of truth for intent, policy and the evidence pack                      |
| YAML                       | `yaml` package                                                                                               | Error messages with line numbers                                                  |
| Processes                  | Execa                                                                                                        | Builds, servers, timeouts, cleanup                                                |
| Git                        | The git CLI: `worktree`, `notes`, `log`, `diff`                                                              | No extra library needed                                                           |
| Browser, network, coverage | Playwright and CDP (Chromium)                                                                                | Flow, DOM, screen, network, console and coverage in one tool                      |
| Server coverage            | `NODE_V8_COVERAGE`                                                                                           | Built into Node.js                                                                |
| Timing                     | Performance API                                                                                              | In-app marks                                                                      |
| SQL                        | Test Postgres in Docker with `log_statement` or `pg_stat_statements`. Alternative: Prisma or Drizzle logging | Query counts without touching app code                                            |
| Function benchmarks (V1)   | Tinybench                                                                                                    | Small, no dependencies                                                            |
| Storage                    | `refs/notes/prwitness` and `.prwitness/runs/*.json`                                                              | No server, travels with the repo                                                  |
| Skills                     | `SKILL.md`, Claude Code plugin manifest                                                                      | One source, thin packaging                                                        |
| CI                         | Our own GitHub Action                                                                                        | Free on public repos                                                              |
| Tests and quality          | Vitest, Biome                                                                                                | Fast, one tool each                                                               |
| Build and release          | tsdown, Changesets, npm Trusted Publishing                                                                   | Fast startup, secure publishing                                                   |

**Deliberately left out** — no MCP server, database server, web dashboard, LLM API or Rust in the MVP. Each gets added only when a measured need shows up.

## 14. Zero cost

| Item                | Solution                                                                                                                           | Cost                                                 |
| ------------------- | ---------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------- |
| LLM                 | The project has no API key. The user's own agent does the interpreting. The CLI is deterministic                                   | $0                                                   |
| Server and database | None. git notes and local JSON                                                                                                     | $0                                                   |
| CI                  | Standard GitHub Actions runners are free on public repos ([GitHub](https://docs.github.com/en/actions/concepts/billing-and-usage)) | $0. On private repos the minutes quota is the user's |
| Distribution        | Public npm and GitHub packages                                                                                                     | $0                                                   |
| Website             | Free static hosting, to be checked before launch                                                                                   | $0 target                                            |
| Domain              | Optional                                                                                                                           | Yearly fee                                           |

**License** — Apache-2.0: patent protection and reassuring for companies.

## 15. Competitors and what's different

| Category                  | Examples                                                                                                                                                                                                                                                                                                                                    | What's missing                                                                 |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| AI code review            | CodeRabbit, Greptile, Qodo / PR-Agent. About $24–30 per developer per month ([comparison](https://dev.to/pyor/greptile-vs-coderabbit-pricing-benchmarks-fit-46n))                                                                                                                                                                           | Doesn't run the code or prove behavior                                         |
| Static quality            | Sonar                                                                                                                                                                                                                                                                                                                                       | Doesn't look at runtime                                                        |
| Visual regression         | Chromatic, Percy, Argos, Playwright snapshots ([list](https://argos-ci.com/blog/best-visual-regression-testing-tools))                                                                                                                                                                                                                      | Screen only. No network, data, timing or intent                                |
| Traffic record and replay | [Keploy](https://github.com/keploy/keploy)                                                                                                                                                                                                                                                                                                  | No user flows or intent, Linux-focused                                         |
| Response comparison       | Twitter's [Diffy](https://blog.x.com/engineering/en_us/a/2015/diffy-testing-services-without-writing-tests) (archived)                                                                                                                                                                                                                      | Service responses only, unmaintained                                           |
| Behavior diff             | [RealDiff](https://github.com/issacnitin/RealDiff), [BeTell](https://github.com/smythi93/BeTell), [TwinRun](https://github.com/lakshanmuruganandam/twinrun), [BehavDiff](https://github.com/mk1shan/behavdiff), [TraceDelta](https://github.com/ArinF1/TraceDelta), [RippleDiff](https://github.com/canyoupleasecreateanaccount/RippleDiff) | Mostly function- or test-level, mostly Python, experimental. No intent or risk |
| Risk scoring              | [Meta DRS](https://engineering.fb.com/2025/08/06/developer-tools/diff-risk-score-drs-ai-risk-aware-software-development-meta/), [DRS-OSS](https://arxiv.org/html/2511.21964v2)                                                                                                                                                              | Produces predictions, not evidence                                             |
| AI provenance             | [Agent Trace, Git AI](https://starlog.is/articles/ai-agents/cursor-agent-trace)                                                                                                                                                                                                                                                             | Doesn't say whether the code is correct                                        |

**Honest conclusion** — "behavior diff" on its own is not original. PRWitness's difference is **the combination**:

1. Measurement at the user-flow level (browser, network, SQL, timing)
2. Matching the differences against **intent**
3. Automatically finding the flows affected by changed files
4. Evidence required **by risk**
5. Low token use for agents

The same engine could later become an evaluation tool for AI labs: "Did the agent really change the behavior correctly, or did it just make the tests pass?"

## 16. Roadmap

| Stage     | Scope                                                                                                                                                                                                                                  |
| --------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Spike** | Prove the risky part: two worktrees, one flow, network and SQL diff, base-vs-base noise                                                                                                                                                |
| **MVP**   | Next.js and Postgres. Flow, network, console, timing and SQL probes. Impact analysis, intent matching, short agent output, Markdown report, git notes, `verify-change` skill, `init`                                                   |
| **V1**    | GitHub Action and PR comment. Risk, policy and reading AI authorship. Function benchmarks. `bisect-regression` skill ("when did this break?"). Flagging agents that edit test expectations. Claude Code, Codex and Cursor verification |
| **V2**    | OpenTelemetry probe, browserless API mode. React, Vue, Express, Nuxt, SvelteKit examples. Optional OTel and PostHog reading. Evaluation mode for labs                                                                                  |
| **Later** | On demand: iOS (XCTest), Android (Macrobenchmark), Python, Go. Rust acceleration if needed                                                                                                                                             |

Detailed schedule: [roadmap.md](roadmap.md)

## 17. Risks

| Risk                                 | Mitigation                                                                               |
| ------------------------------------ | ---------------------------------------------------------------------------------------- |
| Setup is hard: app, seed data, login | `init` detects the project and drafts flows. One framework first                         |
| Noisy diffs kill trust               | base-vs-base runs, field masking, hiding sub-threshold changes while showing their count |
| The intent file feels like a chore   | The agent writes it, a human approves it. Optional on small PRs                          |
| CI gets slower                       | Only affected flows run. Short mode for low risk                                         |
| Competing tools grow                 | Focus on flow level, intent and risk. Function-level tools could later become probes     |
| Sensitive data leaks into records    | Masking tests in the MVP                                                                 |
| Agent folder paths change            | Paths in one table, install tests in CI                                                  |

## 18. Open questions

1. **Name** — PRWitness. On December 18, 2026, npm `prwitness` (no lookalike names), GitHub `prwitness`, `prwitness.com` and `prwitness.dev` were all free (official registry RDAP), and a web search found no tool with that name. A formal trademark search is still to do.
2. **First user** — Recommended: a solo developer building with Next.js and using Claude Code or Codex. That means CLI first, GitHub Action later.
3. **Databases** — When to support databases other than Postgres?
4. **Labs** — Offer the evaluation mode early or later?
